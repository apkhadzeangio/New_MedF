"""1C Full-Parity Hospital Services: Post Comments, Vitals Flowsheet, Execution Control, Batch Print & Statistics."""
from __future__ import annotations

from collections import Counter
import datetime
import re
import uuid as uuid_mod
from typing import Any

from django.db.models import Q
from django.urls import reverse
from django.utils import timezone

from ..c1_client import C1ODataError, C1ReadOnlyClient
from ..c1_emr import emr_get_meddoc_detail
from ..models import PreopPatient
from ..models.emr import EmrDocument
from ..models.emr_hospital import EmrAdmissionMovement, EmrPostComment, EmrVitalSign
from ..models.emr_orders import EmrServiceOrder
from . import c1_fetch_all, clean_c1_str as _clean_str
from .schemas import render_document_blocks_and_text

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def post_ref_key(row: dict[str, Any]) -> str:
    """Stable lookup key for an inpatient post row (`card_key` -> `patient_key` -> `card_number`)."""
    return str(row.get('card_key') or row.get('patient_key') or row.get('card_number') or row.get('patient_name') or '').strip()[:80]


def attach_post_comments(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Enrich inpatient post rows with `post_comment` (`კომენტარი` column in Bokhua 1C)."""
    refs = [k for r in rows if (k := post_ref_key(r))]
    if not refs:
        return rows
    cmap = {
        c.patient_ref: c.comment
        for c in EmrPostComment.objects.filter(patient_ref__in=refs)
    }
    for r in rows:
        rk = post_ref_key(r)
        r['post_ref'] = rk
        r['post_comment'] = cmap.get(rk, '')
    return rows


def save_post_comment(patient_ref: str, patient_name: str, comment: str, user: Any = None) -> EmrPostComment:
    ref = (patient_ref or '').strip()[:80]
    if not ref:
        raise ValueError('patient_ref სავალდებულოა')
    obj, _ = EmrPostComment.objects.update_or_create(
        patient_ref=ref,
        defaults={
            'patient_name': (patient_name or '').strip()[:160],
            'comment': (comment or '').strip()[:255],
            'updated_by': user if getattr(user, 'is_authenticated', False) else None,
        },
    )
    return obj


def _num_int(val: Any) -> int | None:
    s = str(val if val is not None else '').strip()
    if not s:
        return None
    try:
        return int(float(s.replace(',', '.')))
    except ValueError:
        return None


def _num_float(val: Any) -> float | None:
    s = str(val if val is not None else '').strip()
    if not s:
        return None
    try:
        return round(float(s.replace(',', '.')), 2)
    except ValueError:
        return None


def record_vital_sign(payload: dict[str, Any], user: Any = None) -> EmrVitalSign:
    pname = str(payload.get('patient_name') or '').strip()[:160]
    if not pname:
        raise ValueError('მიუთითეთ პაციენტის გვარი და სახელი')
    pkey = str(payload.get('c1_patient_key') or '').strip()
    ckey = str(payload.get('c1_card_key') or '').strip()
    return EmrVitalSign.objects.create(
        person_id=str(payload.get('person_id') or '').strip()[:20],
        patient_name=pname,
        card_number=str(payload.get('card_number') or '').strip()[:64],
        department_name=str(payload.get('department_name') or '').strip()[:160],
        c1_patient_key=pkey if _GUID_RE.match(pkey) else '',
        c1_card_key=ckey if _GUID_RE.match(ckey) else '',
        bp_sys=_num_int(payload.get('bp_sys')),
        bp_dia=_num_int(payload.get('bp_dia')),
        hr=_num_int(payload.get('hr')),
        spo2=_num_int(payload.get('spo2')),
        temp_c=_num_float(payload.get('temp_c')),
        resp_rate=_num_int(payload.get('resp_rate')),
        glucose_mmol=_num_float(payload.get('glucose_mmol')),
        diuresis_ml=_num_int(payload.get('diuresis_ml')),
        weight_kg=_num_float(payload.get('weight_kg')),
        note=str(payload.get('note') or '').strip()[:200],
        recorded_by=user if getattr(user, 'is_authenticated', False) else None,
    )


def get_patient_vitals_flowsheet(
    *,
    patient_key: str = '',
    person_id: str = '',
    card_key: str = '',
) -> dict[str, Any]:
    """Return chronological vitals flowsheet (`ფიზიკალური მონაცემები`) merging `EmrVitalSign` + `PreopPatient`."""
    q = Q()
    if patient_key and _GUID_RE.match(patient_key):
        q |= Q(c1_patient_key=patient_key)
    if person_id and len(person_id) == 11 and person_id.isdigit():
        q |= Q(person_id=person_id)
    rows: list[dict[str, Any]] = []
    if q:
        qs = EmrVitalSign.objects.filter(q)
        if card_key and card_key != 'all' and _GUID_RE.match(card_key):
            qs = qs.filter(Q(c1_card_key=card_key) | Q(c1_card_key=''))
        for v in qs.order_by('-measured_at', '-id')[:100]:
            bp = f'{v.bp_sys}/{v.bp_dia}' if (v.bp_sys and v.bp_dia) else ''
            rows.append({
                'uuid': str(v.uuid),
                'source': 'სტაციონარი',
                'measured_at': timezone.localtime(v.measured_at).strftime('%d.%m.%Y %H:%M'),
                'bp': bp,
                'hr': v.hr,
                'spo2': v.spo2,
                'temp_c': v.temp_c,
                'fever': bool(v.temp_c and v.temp_c >= 37.5),
                'resp_rate': v.resp_rate,
                'glucose_mmol': v.glucose_mmol,
                'diuresis_ml': v.diuresis_ml,
                'weight_kg': v.weight_kg,
                'note': v.note,
            })

    preop = None
    if patient_key and _GUID_RE.match(patient_key):
        preop = PreopPatient.objects.filter(c1_patient_key=patient_key).order_by('-id').first()
    if preop is None and person_id and len(person_id) == 11:
        preop = PreopPatient.objects.filter(questionnaire__person_id=person_id).order_by('-id').first()
    if preop and isinstance(preop.studies, dict) and (preop.studies.get('bp_sys') or preop.studies.get('hr')):
        st = preop.studies
        rows.append({
            'uuid': '',
            'source': 'Pre-op შეფასება',
            'measured_at': timezone.localtime(preop.created_at).strftime('%d.%m.%Y %H:%M'),
            'bp': f"{st.get('bp_sys')}/{st.get('bp_dia')}" if (st.get('bp_sys') and st.get('bp_dia')) else '',
            'hr': st.get('hr'),
            'spo2': st.get('spo2'),
            'temp_c': None,
            'fever': False,
            'resp_rate': None,
            'glucose_mmol': st.get('glucose'),
            'diuresis_ml': None,
            'weight_kg': st.get('weight'),
            'note': 'წინასაოპერაციო ვიზიტი',
        })
    return {'items': rows}


def get_execution_control_worklist(
    client: C1ReadOnlyClient | None,
    *,
    status_filter: str = 'pending',
    kind_filter: str = '',
    cito_only: bool = False,
    query: str = '',
) -> dict[str, Any]:
    """Hospital-wide `შესრულების კონტროლი` worklist across ordered labs, imaging, and consultations."""
    qs = EmrServiceOrder.objects.exclude(status=EmrServiceOrder.Status.CANCELLED)
    if status_filter == 'pending':
        qs = qs.filter(status__in=['ordered', 'in_progress'])
    elif status_filter == 'completed':
        qs = qs.filter(status='completed')
    if kind_filter:
        qs = qs.filter(order_kind=kind_filter)
    if cito_only:
        qs = qs.filter(cito=True)

    items: list[dict[str, Any]] = []
    for o in qs.order_by('-cito', '-ordered_at', '-id')[:150]:
        svcs = ', '.join(str(i.get('name') or '') for i in (o.items or []) if isinstance(i, dict))
        items.append({
            'order_uuid': str(o.uuid),
            'is_local': True,
            'number': f'ORD-{o.id}',
            'ordered_at': timezone.localtime(o.ordered_at).strftime('%d.%m.%Y %H:%M'),
            'patient_name': o.patient_name,
            'person_id': o.person_id,
            'card_number': o.card_number,
            'patient_key': o.c1_patient_key,
            'card_key': o.c1_card_key,
            'department_name': o.department_name,
            'order_kind': o.order_kind,
            'order_kind_label': o.get_order_kind_display(),
            'cito': o.cito,
            'barcode': o.barcode,
            'services_summary': svcs,
            'status': o.status,
            'status_label': o.get_status_display(),
            'print_url': reverse('emr-order-print', kwargs={'order_uuid': o.uuid}),
        })

    if client is not None and status_filter != 'completed' and not kind_filter:
        try:
            c1_rows = c1_fetch_all(
                client,
                'InformationRegister_СтатусыУслуг',
                {'$select': 'СтатусУслуги,ЗапланированноеВремя,Пациент_Key,МедицинскаяКарта_Key,Номенклатура_Key,ЦИТО'},
                page_size=60,
                max_pages=1,
                timeout=8,
            )
            pkeys = [_clean_str(r.get('Пациент_Key')) for r in c1_rows if _clean_str(r.get('Пациент_Key'))]
            nkeys = [_clean_str(r.get('Номенклатура_Key')) for r in c1_rows if _clean_str(r.get('Номенклатура_Key'))]
            pmap = client.fetch_names_by_keys('Catalog_Картотека', pkeys) if pkeys else {}
            nmap = client.fetch_names_by_keys('Catalog_Номенклатура', nkeys) if nkeys else {}
            for r in c1_rows[:40]:
                if cito_only and not r.get('ЦИТО'):
                    continue
                items.append({
                    'order_uuid': '',
                    'is_local': False,
                    'number': '1C',
                    'ordered_at': _clean_str(r.get('ЗапланированноеВремя'))[:16].replace('T', ' '),
                    'patient_name': pmap.get(_clean_str(r.get('Пациент_Key')), '1C პაციენტი'),
                    'person_id': '',
                    'card_number': '',
                    'patient_key': _clean_str(r.get('Пациент_Key')),
                    'card_key': _clean_str(r.get('МедицинскаяКарта_Key')),
                    'department_name': '1C სერვისი',
                    'order_kind': 'c1',
                    'order_kind_label': '1C დანიშვნა',
                    'cito': bool(r.get('ЦИТО')),
                    'barcode': '',
                    'services_summary': nmap.get(_clean_str(r.get('Номенклатура_Key')), 'მომსახურება'),
                    'status': 'ordered',
                    'status_label': _clean_str(r.get('СтатусУслуги')) or '1C რიგში',
                    'print_url': '',
                })
        except C1ODataError:
            pass

    q = (query or '').strip().lower()
    if q:
        items = [
            it for it in items
            if q in ' '.join([it['patient_name'], it['person_id'], it['card_number'], it['barcode'], it['services_summary']]).lower()
        ]
    return {'total': len(items), 'items': items}


def collect_batch_print_items(client: C1ReadOnlyClient | None, doc_keys: list[str]) -> list[dict[str, Any]]:
    """Resolve mixed `local:<uuid>` and 1C `meddoc` GUID keys into unified printable chart blocks."""
    pages: list[dict[str, Any]] = []
    for raw_key in doc_keys[:30]:
        dk = (raw_key or '').strip()
        if not dk:
            continue
        if dk.startswith('local:'):
            try:
                u = uuid_mod.UUID(dk[6:])
                doc = EmrDocument.objects.filter(uuid=u).exclude(status=EmrDocument.Status.CANCELLED).first()
            except ValueError:
                doc = None
            if doc is None:
                continue
            blocks, _ = render_document_blocks_and_text(
                doc.doc_type, doc.title, doc.structured_data, doc.icd10_codes, doc.ncsp_codes,
            )
            pages.append({
                'title': doc.title,
                'number': f'EMR-{doc.id} (v{doc.revision_number})',
                'date': timezone.localtime(doc.doc_date).strftime('%d.%m.%Y %H:%M'),
                'patient_name': doc.patient_name,
                'person_id': doc.person_id,
                'card_number': doc.card_number,
                'author': doc.attending_doctor_name,
                'blocks': blocks,
                'sheet_html': '',
            })
        elif client is not None and _GUID_RE.match(dk):
            try:
                d = emr_get_meddoc_detail(client, dk)
                parsed = ((d.get('cda_decoded') or {}).get('parsed_xml') or {})
                pages.append({
                    'title': d.get('template_name') or '1C დოკუმენტი',
                    'number': d.get('number') or '',
                    'date': str(d.get('template_date') or d.get('date') or '')[:16].replace('T', ' '),
                    'patient_name': '',
                    'person_id': '',
                    'card_number': '',
                    'author': d.get('author') or '',
                    'blocks': parsed.get('clean_blocks') or [],
                    'sheet_html': parsed.get('sheet_html') or '',
                })
            except C1ODataError:
                continue
    return pages


def get_hospital_statistics(client: C1ReadOnlyClient | None, days: int = 30) -> dict[str, Any]:
    """Compute Hospital Director & Department KPIs (`სტატისტიკა` module in Bokhua 1C)."""
    since = timezone.now() - datetime.timedelta(days=max(days, 1))
    movs = list(EmrAdmissionMovement.objects.filter(event_at__gte=since))
    docs = list(EmrDocument.objects.exclude(status=EmrDocument.Status.CANCELLED).filter(doc_date__gte=since))
    orders_cnt = EmrServiceOrder.objects.exclude(status=EmrServiceOrder.Status.CANCELLED).filter(ordered_at__gte=since).count()

    admissions = sum(1 for m in movs if m.movement_type == 'admission')
    discharges = sum(1 for m in movs if m.movement_type == 'discharge')
    active_stays = EmrAdmissionMovement.objects.filter(is_active_stay=True).count()
    op_docs = [d for d in docs if d.doc_type in ('operative_report', 'cathlab_report')]

    icd_counter: Counter[str] = Counter()
    ncsp_counter: Counter[str] = Counter()
    fin_counter: Counter[str] = Counter()
    doc_type_counter: Counter[str] = Counter()

    for m in movs:
        if m.movement_type == 'admission' and m.financing_source:
            fin_counter[m.financing_source] += 1
    for d in docs:
        doc_type_counter[d.get_doc_type_display()] += 1
        for ic in (d.icd10_codes or []):
            if isinstance(ic, dict) and ic.get('code'):
                icd_counter[f"{ic['code']} — {ic.get('name', '')}".strip(' —')] += 1
        for nc in (d.ncsp_codes or []):
            if isinstance(nc, dict) and nc.get('code'):
                ncsp_counter[f"{nc['code']} — {nc.get('name', '')}".strip(' —')] += 1

    c1_discharges_30d = 0
    if client is not None:
        try:
            iso_since = since.strftime('%Y-%m-%dT00:00:00')
            c1_dis = c1_fetch_all(
                client,
                'Document_ВыпискаИзСтационара',
                {'$select': 'Ref_Key', '$filter': f"DeletionMark eq false and Date ge datetime'{iso_since}'"},
                page_size=200,
                max_pages=2,
                timeout=10,
            )
            c1_discharges_30d = len(c1_dis)
        except C1ODataError:
            pass

    return {
        'period_days': days,
        'kpis': {
            'admissions': admissions,
            'discharges': discharges + c1_discharges_30d,
            'active_inpatients': active_stays,
            'operations_total': len(op_docs),
            'cathlab_operations': sum(1 for d in op_docs if d.doc_type == 'cathlab_report'),
            'open_operations': sum(1 for d in op_docs if d.doc_type == 'operative_report'),
            'clinical_documents': len(docs),
            'orders_total': orders_cnt,
        },
        'by_doc_type': [{'label': k, 'count': v} for k, v in doc_type_counter.most_common(12)],
        'top_icd10': [{'label': k, 'count': v} for k, v in icd_counter.most_common(10)],
        'top_ncsp': [{'label': k, 'count': v} for k, v in ncsp_counter.most_common(10)],
        'by_financing': [{'label': k, 'count': v} for k, v in fin_counter.most_common(8)],
    }
