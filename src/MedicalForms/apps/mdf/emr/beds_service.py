"""Stage III Hospital Patient Registration, Visual Ward/Bed Map, and Inpatient ADT Movements."""
from __future__ import annotations

import datetime
import re
from typing import Any

from django.core.cache import cache
from django.db.models import Q
from django.utils import timezone

from ..c1_client import C1ODataError, C1ReadOnlyClient, _calc_age
from ..c1_emr import emr_departments_list, emr_get_inpatients, emr_search_patients
from ..models.emr_hospital import EmrAdmissionMovement, EmrPatientRegistry
from . import c1_fetch_all, clean_c1_str as _clean_str

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def _parse_date_opt(val: Any) -> datetime.date | None:
    s = str(val or '').strip()[:10]
    if not s:
        return None
    try:
        return datetime.date.fromisoformat(s)
    except ValueError:
        return None


def register_or_update_patient(payload: dict[str, Any], user: Any = None) -> EmrPatientRegistry:
    """Create or update a patient in `EmrPatientRegistry` (deduplicating by 11-digit `person_id`)."""
    pid = str(payload.get('person_id') or '').strip()[:20]
    pname = str(payload.get('patient_name') or '').strip()[:160]
    if not pname:
        raise ValueError('მიუთითეთ პაციენტის გვარი და სახელი')

    rec = None
    if pid and len(pid) == 11 and pid.isdigit():
        rec = EmrPatientRegistry.objects.filter(person_id=pid).first()
    if rec is None:
        rec = EmrPatientRegistry(registered_by=user if getattr(user, 'is_authenticated', False) else None)

    rec.person_id = pid
    rec.patient_name = pname
    bdate = _parse_date_opt(payload.get('birth_date'))
    if bdate:
        rec.birth_date = bdate
    rec.gender = str(payload.get('gender') if 'gender' in payload else rec.gender).strip()[:16]
    rec.phone = str(payload.get('phone') if 'phone' in payload else rec.phone).strip()[:64]
    rec.address = str(payload.get('address') if 'address' in payload else rec.address).strip()[:255]
    rec.workplace = str(payload.get('workplace') if 'workplace' in payload else rec.workplace).strip()[:160]
    rec.blood_group = str(payload.get('blood_group') if 'blood_group' in payload else rec.blood_group).strip()[:32]
    rec.allergies = str(payload.get('allergies') if 'allergies' in payload else rec.allergies).strip()[:255]

    pkey = str(payload.get('c1_patient_key') or rec.c1_patient_key or '').strip()
    ckey = str(payload.get('c1_card_key') or rec.c1_card_key or '').strip()
    rec.c1_patient_key = pkey if _GUID_RE.match(pkey) else ''
    rec.c1_card_key = ckey if _GUID_RE.match(ckey) else ''

    cnum = str(payload.get('card_number') or rec.card_number or '').strip()[:64]
    rec.sync_status = 'queued' if not rec.c1_patient_key else 'synced'
    rec.save()
    if not cnum:
        yr = timezone.localtime(timezone.now()).strftime('%y')
        rec.card_number = f'HIS-{rec.id:04d}/{yr}'
        rec.save(update_fields=['card_number', 'updated_at'])
    else:
        rec.card_number = cnum
        rec.save(update_fields=['card_number', 'updated_at'])
    return rec


def search_combined_patients(client: C1ReadOnlyClient | None, query: str) -> list[dict[str, Any]]:
    """Search both local `EmrPatientRegistry` and 1C `Catalog_Картотека`, deduplicated."""
    q = (query or '').strip()
    local_hits: list[dict[str, Any]] = []
    seen_pids: set[str] = set()
    seen_pkeys: set[str] = set()
    if q:
        qs = EmrPatientRegistry.objects.filter(
            Q(person_id__icontains=q) | Q(patient_name__icontains=q) | Q(card_number__icontains=q)
        ).order_by('-id')[:30]
        for r in qs:
            if r.person_id:
                seen_pids.add(r.person_id)
            if r.c1_patient_key:
                seen_pkeys.add(r.c1_patient_key)
            local_hits.append({
                'patient_key': r.c1_patient_key or f'local-pat:{r.uuid}',
                'local_registry_uuid': str(r.uuid),
                'is_local_patient': not bool(r.c1_patient_key),
                'patient_name': r.patient_name,
                'person_id': r.person_id,
                'card_key': r.c1_card_key,
                'card_number': r.card_number,
                'age': _calc_age(r.birth_date.isoformat()) if r.birth_date else None,
                'birth_date': r.birth_date.isoformat() if r.birth_date else '',
                'gender': r.gender,
                'phone': r.phone,
                'department_name': 'ლოკალური რეესტრი (HIS)',
            })

    c1_hits: list[dict[str, Any]] = []
    if client is not None and q:
        try:
            for it in emr_search_patients(client, q):
                pk = str(it.get('patient_key') or '')
                pid = str(it.get('person_id') or '')
                if (pk and pk in seen_pkeys) or (pid and pid in seen_pids):
                    continue
                c1_hits.append(it)
        except C1ODataError:
            pass
    return local_hits + c1_hits


def record_adt_movement(payload: dict[str, Any], user: Any = None) -> EmrAdmissionMovement:
    """Record an Admission, Transfer, Doctor Change, or Discharge movement and maintain active stay flags."""
    mtype = str(payload.get('movement_type') or 'admission').strip()
    valid_types = {c[0] for c in EmrAdmissionMovement.MovementType.choices}
    if mtype not in valid_types:
        mtype = 'admission'
    pname = str(payload.get('patient_name') or '').strip()[:160]
    if not pname:
        raise ValueError('მიუთითეთ პაციენტის სახელი და გვარი')

    pid = str(payload.get('person_id') or '').strip()[:20]
    pkey = str(payload.get('c1_patient_key') or '').strip()
    pkey = pkey if _GUID_RE.match(pkey) else ''
    ckey = str(payload.get('c1_card_key') or '').strip()
    ckey = ckey if _GUID_RE.match(ckey) else ''

    # Clear prior active stay flags for this patient when transferring, changing doctor, or discharging
    match_q = Q()
    if pkey:
        match_q |= Q(c1_patient_key=pkey)
    if pid and len(pid) == 11:
        match_q |= Q(person_id=pid)
    if not match_q:
        match_q = Q(patient_name__iexact=pname)
    EmrAdmissionMovement.objects.filter(match_q, is_active_stay=True).update(is_active_stay=False)

    is_active = mtype != EmrAdmissionMovement.MovementType.DISCHARGE
    mov = EmrAdmissionMovement.objects.create(
        movement_type=mtype,
        person_id=pid,
        patient_name=pname,
        card_number=str(payload.get('card_number') or '').strip()[:64],
        c1_patient_key=pkey,
        c1_card_key=ckey,
        c1_department_key=str(payload.get('c1_department_key') or '').strip()[:36],
        department_name=str(payload.get('department_name') or '').strip()[:160],
        c1_ward_key=str(payload.get('c1_ward_key') or '').strip()[:36],
        ward_name=str(payload.get('ward_name') or '').strip()[:80],
        c1_bed_key=str(payload.get('c1_bed_key') or '').strip()[:36],
        bed_name=str(payload.get('bed_name') or '').strip()[:80],
        attending_doctor_name=str(payload.get('attending_doctor_name') or '').strip()[:160],
        admission_kind=str(payload.get('admission_kind') or 'გეგმიური').strip()[:64],
        financing_source=str(payload.get('financing_source') or 'საყოველთაო ჯანდაცვა').strip()[:80],
        case_number=str(payload.get('case_number') or '').strip()[:64],
        diagnosis_code=str(payload.get('diagnosis_code') or '').strip()[:32],
        diagnosis_text=str(payload.get('diagnosis_text') or '').strip()[:255],
        discharge_outcome=str(payload.get('discharge_outcome') or '').strip()[:80],
        comment=str(payload.get('comment') or '').strip()[:255],
        is_active_stay=is_active,
        sync_status='queued',
        recorded_by=user if getattr(user, 'is_authenticated', False) else None,
    )
    return mov


def _load_c1_wards_and_beds(client: C1ReadOnlyClient) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, str]]]]:
    ck = f'c1_emr_wards_v1:{client.base_url}'
    cached = cache.get(ck)
    if cached is not None:
        return cached
    wards = c1_fetch_all(
        client,
        'Catalog_Палаты',
        {'$select': 'Ref_Key,Code,Description,Отделение_Key,Палата,Этаж,DeletionMark', '$filter': 'DeletionMark eq false'},
        page_size=500,
        max_pages=4,
        timeout=15,
    )
    placements = c1_fetch_all(
        client,
        'InformationRegister_РазмещениеКоекВПалатах_RecordType',
        {'$select': 'Active,Койка_Key,Палата_Key,Подразделение_Key', '$filter': 'Active eq true'},
        page_size=1000,
        max_pages=4,
        timeout=15,
    )
    bed_keys = [_clean_str(p.get('Койка_Key')) for p in placements if _clean_str(p.get('Койка_Key'))]
    bed_names = client.fetch_names_by_keys('Catalog_ПаспортКоечногоФонда', bed_keys) if bed_keys else {}
    by_ward: dict[str, list[dict[str, str]]] = {}
    for p in placements:
        wk = _clean_str(p.get('Палата_Key'))
        bk = _clean_str(p.get('Койка_Key'))
        if wk and bk:
            by_ward.setdefault(wk, []).append({'bed_key': bk, 'bed_name': bed_names.get(bk, 'საწოლი')})
    res = (wards, by_ward)
    cache.set(ck, res, 1800)
    return res


def _merge_ward_map(
    c1_wards: list[dict[str, Any]],
    beds_by_ward: dict[str, list[dict[str, str]]],
    dept_map: dict[str, str],
    occupants: list[dict[str, Any]],
    department_key: str,
) -> list[dict[str, Any]]:
    occ_by_ward: dict[str, list[dict[str, Any]]] = {}
    for occ in occupants:
        wlabel = (occ.get('ward_name') or 'განუსაზღვრელი პალატა').strip()
        occ_by_ward.setdefault(wlabel.lower(), []).append(occ)

    ward_cards: list[dict[str, Any]] = []
    seen_ward_labels: set[str] = set()
    for w in c1_wards:
        dkey = _clean_str(w.get('Отделение_Key'))
        if department_key and dkey != department_key:
            continue
        wk = _clean_str(w.get('Ref_Key'))
        wname = _clean_str(w.get('Description') or w.get('Палата')) or 'პალატა'
        seen_ward_labels.add(wname.lower())
        occs = occ_by_ward.get(wname.lower(), [])
        c1_beds = beds_by_ward.get(wk, [])
        capacity = max(len(c1_beds), len(occs), 1)
        ward_cards.append({
            'ward_key': wk,
            'ward_name': wname,
            'department_key': dkey,
            'department_name': dept_map.get(dkey, ''),
            'floor': w.get('Этаж') or '',
            'capacity': capacity,
            'occupied': len(occs),
            'free': max(capacity - len(occs), 0),
            'patients': occs,
        })

    for wlow, occs in occ_by_ward.items():
        if wlow in seen_ward_labels:
            continue
        ward_cards.append({
            'ward_key': '',
            'ward_name': occs[0].get('ward_name') or 'პალატა',
            'department_key': department_key,
            'department_name': occs[0].get('department_name') or '',
            'floor': '',
            'capacity': len(occs),
            'occupied': len(occs),
            'free': 0,
            'patients': occs,
        })
    ward_cards.sort(key=lambda x: (x['department_name'], x['ward_name']))
    return ward_cards


def get_hospital_bed_map(client: C1ReadOnlyClient | None, department_key: str = '') -> dict[str, Any]:
    """Return live visual Ward & Bed occupancy map combining 1C inpatient post + local ADT stays."""
    dept_map: dict[str, str] = {}
    c1_wards: list[dict[str, Any]] = []
    beds_by_ward: dict[str, list[dict[str, str]]] = {}
    c1_inpatients: list[dict[str, Any]] = []

    if client is not None:
        try:
            dept_map = {d['ref_key']: (d.get('display_name') or d['name']) for d in emr_departments_list(client)}
            c1_wards, beds_by_ward = _load_c1_wards_and_beds(client)
            c1_inpatients = emr_get_inpatients(client, department_key=department_key, post_tab='active').get('items', [])
        except C1ODataError:
            pass

    local_qs = EmrAdmissionMovement.objects.filter(is_active_stay=True)
    if department_key:
        local_qs = local_qs.filter(c1_department_key=department_key)
    local_stays = list(local_qs.order_by('-event_at')[:200])
    overridden_pkeys = {m.c1_patient_key for m in local_stays if m.c1_patient_key}

    occupants: list[dict[str, Any]] = []
    for m in local_stays:
        occupants.append({
            'is_local': True,
            'movement_uuid': str(m.uuid),
            'patient_key': m.c1_patient_key,
            'card_key': m.c1_card_key,
            'patient_name': m.patient_name,
            'person_id': m.person_id,
            'card_number': m.card_number,
            'ward_name': m.ward_name or 'პალატა —',
            'bed_name': m.bed_name,
            'department_name': m.department_name,
            'attending_doctor': m.attending_doctor_name,
            'admitted_at': timezone.localtime(m.event_at).strftime('%Y-%m-%dT%H:%M:%S'),
            'diagnosis': ' '.join(x for x in (m.diagnosis_code, m.diagnosis_text) if x),
        })
    for r in c1_inpatients:
        if r.get('patient_key') and r['patient_key'] in overridden_pkeys:
            continue
        occupants.append({
            'is_local': False,
            'patient_key': r.get('patient_key', ''),
            'card_key': r.get('card_key', ''),
            'patient_name': r.get('patient_name', ''),
            'person_id': '',
            'card_number': r.get('card_number', ''),
            'ward_name': r.get('ward_name') or 'პალატა —',
            'bed_name': '',
            'department_name': r.get('department_name', ''),
            'attending_doctor': r.get('attending_doctor', ''),
            'admitted_at': r.get('period') or r.get('card_open_date') or '',
            'diagnosis': '',
        })

    wards = _merge_ward_map(c1_wards, beds_by_ward, dept_map, occupants, department_key)
    total_cap = sum(w['capacity'] for w in wards)
    total_occ = sum(w['occupied'] for w in wards)
    recent_adt = [
        {
            'uuid': str(m.uuid),
            'movement_type': m.movement_type,
            'movement_label': m.get_movement_type_display(),
            'event_at': timezone.localtime(m.event_at).strftime('%d.%m.%Y %H:%M'),
            'patient_name': m.patient_name,
            'card_number': m.card_number,
            'department_name': m.department_name,
            'ward_name': m.ward_name,
            'bed_name': m.bed_name,
            'attending_doctor_name': m.attending_doctor_name,
            'sync_status': m.sync_status,
        }
        for m in EmrAdmissionMovement.objects.order_by('-event_at', '-id')[:40]
    ]
    return {
        'summary': {
            'total_wards': len(wards),
            'total_beds': total_cap,
            'occupied_beds': total_occ,
            'free_beds': max(total_cap - total_occ, 0),
            'occupancy_pct': round((total_occ / total_cap) * 100, 1) if total_cap else 0.0,
        },
        'wards': wards,
        'recent_movements': recent_adt,
    }
