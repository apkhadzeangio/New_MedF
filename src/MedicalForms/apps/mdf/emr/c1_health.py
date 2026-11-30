"""1C OData reachability probe and Local-First HIS fallback catalogs when 1C is offline."""
from __future__ import annotations

import hashlib
import urllib.error
import urllib.request
from typing import Any

from django.core.cache import cache

from ..models.board import BoardPatient
from ..models.emr_hospital import EmrAdmissionMovement, EmrPatientRegistry
from .schemas import DOCUMENT_SCHEMAS

FALLBACK_DEPARTMENTS: tuple[dict[str, Any], ...] = (
    {'ref_key': 'd0000001-0000-0000-0000-000000000001', 'name': 'სისხლძარღვთა ქირურგია (ანგიოქირურგია)', 'display_name': 'სისხლძარღვთა ქირურგია (ანგიოქირურგია)', 'active': True},
    {'ref_key': 'd0000002-0000-0000-0000-000000000002', 'name': 'ანგიოლოგია', 'display_name': 'ანგიოლოგია', 'active': True},
    {'ref_key': 'd0000003-0000-0000-0000-000000000003', 'name': 'კარდიოქირურგია', 'display_name': 'კარდიოქირურგია', 'active': True},
    {'ref_key': 'd0000004-0000-0000-0000-000000000004', 'name': 'კარდიოლოგია', 'display_name': 'კარდიოლოგია', 'active': True},
    {'ref_key': 'd0000005-0000-0000-0000-000000000005', 'name': 'რენტგენოენდოვასკულური ქირურგია (კათლაბი)', 'display_name': 'რენტგენოენდოვასკულური ქირურგია (კათლაბი)', 'active': True},
    {'ref_key': 'd0000006-0000-0000-0000-000000000006', 'name': 'რეანიმაცია და ინტენსიური თერაპია', 'display_name': 'რეანიმაცია და ინტენსიური თერაპია', 'active': True},
    {'ref_key': 'd0000007-0000-0000-0000-000000000007', 'name': 'მიმღები და გადაუდებელი დახმარება', 'display_name': 'მიმღები და გადაუდებელი დახმარება', 'active': True},
)

FALLBACK_ICD10: tuple[tuple[str, str], ...] = (
    ('I70.0', 'აორტის ათეროსკლეროზი'),
    ('I70.2', 'კიდურების არტერიების ათეროსკლეროზი (PAD / CLTI)'),
    ('I70.20', 'ქვემო კიდურების არტერიების ათეროსკლეროზი გარდამავალი კოჭლობით'),
    ('I70.21', 'ქვემო კიდურების არტერიების ათეროსკლეროზი მოსვენების ტკივილით'),
    ('I70.22', 'ქვემო კიდურების არტერიების ათეროსკლეროზი წყლულით'),
    ('I70.23', 'ქვემო კიდურების არტერიების ათეროსკლეროზი განგრენით'),
    ('I70.8', 'სხვა არტერიების ათეროსკლეროზი'),
    ('I71.0', 'აორტის განშრევებადი ანევრიზმა (დისექცია)'),
    ('I71.1', 'გულმკერდის აორტის ანევრიზმა, რუპტურით'),
    ('I71.2', 'გულმკერდის აორტის ანევრიზმა, რუპტურის გარეშე'),
    ('I71.3', 'მუცლის აორტის ანევრიზმა, რუპტურით'),
    ('I71.4', 'მუცლის აორტის ანევრიზმა, რუპტურის გარეშე (AAA)'),
    ('I71.6', 'თორაკოაბდომინური აორტის ანევრიზმა, რუპტურის გარეშე'),
    ('I72.0', 'საძილე არტერიის ანევრიზმა და დისექცია'),
    ('I72.3', 'თეძოს არტერიის ანევრიზმა'),
    ('I72.4', 'ქვემო კიდურის არტერიის ანევრიზმა (მუხლქვეშა / ბარძაყის)'),
    ('I73.1', 'მაობლიტირებელი თრომბანგიიტი (ბიურგერის დაავადება)'),
    ('I73.9', 'პერიფერიული სისხლძარღვების დაავადება, დაუზუსტებელი'),
    ('I74.0', 'მუცლის აორტის ემბოლია და თრომბოზი (ლერიშის სინდრომი)'),
    ('I74.2', 'ზემო კიდურების არტერიების ემბოლია და თრომბოზი'),
    ('I74.3', 'ქვემო კიდურების არტერიების ემბოლია და თრომბოზი (მწვავე იშემია)'),
    ('I77.0', 'არტერიოვენური ფისტულა, შეძენილი'),
    ('I77.1', 'არტერიის სტრიქტურა / რესტენოზი'),
    ('I65.2', 'საძილე არტერიის ოკლუზია და სტენოზი (კაროტიდული სტენოზი)'),
    ('I65.0', 'ხერხემლის არტერიის ოკლუზია და სტენოზი'),
    ('I63.9', 'თავის ტვინის ინფარქტი, დაუზუსტებელი'),
    ('G45.9', 'გარდამავალი ცერებრული იშემიური შეტევა (TIA)'),
    ('I80.1', 'ბარძაყის ვენის ფლებოთრომბოზი (DVT)'),
    ('I80.2', 'ქვემო კიდურების სხვა ღრმა ვენების ფლებოთრომბოზი (DVT)'),
    ('I82.8', 'სხვა დაზუსტებული ვენების ემბოლია და თრომბოზი'),
    ('I83.0', 'ქვემო კიდურების ვარიკოზული ვენები წყლულით'),
    ('I83.2', 'ქვემო კიდურების ვარიკოზული ვენები წყლულითა და ანთებით'),
    ('I83.9', 'ქვემო კიდურების ვარიკოზული ვენები წყლულისა და ანთების გარეშე'),
    ('I87.2', 'ვენური უკმარისობა (ქრონიკული) (პერიფერიული)'),
    ('I26.9', 'ფილტვის არტერიის თრომბოემბოლია (PE)'),
    ('I20.0', 'არასტაბილური სტენოკარდია'),
    ('I20.8', 'სტენოკარდიის სხვა ფორმები'),
    ('I21.9', 'მიოკარდიუმის მწვავე ინფარქტი'),
    ('I25.1', 'გულის ათეროსკლეროზული დაავადება (CAD)'),
    ('I25.2', 'გადატანილი მიოკარდიუმის ინფარქტი'),
    ('I10', 'ესენციური (პირველადი) არტერიული ჰიპერტენზია'),
    ('I48.9', 'წინაგულთა ფიბრილაცია და თრთოლვა'),
    ('I50.0', 'გულის შეგუბებითი უკმარისობა (CHF)'),
    ('E11.5', 'შაქრიანი დიაბეტი ტიპი 2 პერიფერიული ანგიოპათიით / დიაბეტური ტერფი'),
    ('E11.9', 'შაქრიანი დიაბეტი ტიპი 2 გართულებების გარეშე'),
    ('E78.5', 'ჰიპერლიპიდემია / დისლიპიდემია'),
    ('N18.3', 'თირკმლის ქრონიკული დაავადება, სტადია 3 (CKD 3)'),
    ('N18.5', 'თირკმლის ქრონიკული დაავადება, სტადია 5 (დიალიზი)'),
    ('Z95.1', 'აორტოკორონარული შუნტის არსებობა (CABG)'),
    ('Z95.5', 'კორონარული ანგიოპლასტიკის იმპლანტის და ტრანსპლანტატის არსებობა'),
    ('Z95.8', 'სხვა გულ-სისხლძარღვოვანი იმპლანტის და პროთეზის არსებობა'),
)


def probe_c1_odata(url: str, timeout: float = 2.5) -> dict[str, Any]:
    """Check TCP/HTTP reachability of `C1_ODATA_URL` (HTTP 200/401/403 all mean alive)."""
    clean = str(url or '').strip().rstrip('/')
    if not clean:
        return {'reachable': False, 'reason': '1C მისამართი არ არის მითითებული'}
    ckey = 'c1_reach:' + hashlib.sha256(clean.encode('utf-8')).hexdigest()[:16]
    cached = cache.get(ckey)
    if isinstance(cached, dict):
        return cached

    target = f'{clean}/?$format=json'
    req = urllib.request.Request(target, method='GET', headers={'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            ok = int(getattr(resp, 'status', 200)) < 500
            out = {'reachable': ok, 'reason': '' if ok else '1C სერვერის შეცდომა'}
    except urllib.error.HTTPError as exc:
        # HTTP 401/403 from 1C OData proves the 1C HTTP server IS online and responding!
        ok = exc.code in (200, 400, 401, 403, 404)
        out = {'reachable': ok, 'reason': '' if ok else f'HTTP {exc.code}'}
    except (urllib.error.URLError, TimeoutError, OSError):
        out = {
            'reachable': False,
            'reason': '1C სერვერთან გარე კავშირი მიუწვდომელია (პორტი დახურულია ან ქსელი გათიშულია)',
        }
    cache.set(ckey, out, 20 if out['reachable'] else 10)
    return out


def fallback_departments() -> list[dict[str, Any]]:
    return [dict(d) for d in FALLBACK_DEPARTMENTS]


def search_fallback_icd10(query: str) -> list[dict[str, str]]:
    q = str(query or '').strip().lower()
    out: list[dict[str, str]] = []
    for idx, (code, name) in enumerate(FALLBACK_ICD10, start=1):
        if not q or q in code.lower() or q in name.lower():
            out.append({
                'ref_key': f'c0000000-0000-0000-0000-{idx:012d}',
                'code': code,
                'name': name,
            })
    return out[:40]


def fallback_templates(query: str = '') -> list[dict[str, Any]]:
    q = str(query or '').strip().lower()
    items: list[dict[str, Any]] = []
    for idx, spec in enumerate(DOCUMENT_SCHEMAS.values(), start=1):
        title = str(spec.get('default_title') or spec.get('label') or '')
        folder = str(spec.get('folder_name') or '2. სამედიცინო დოკუმენტები')
        dtype = str(spec.get('doc_type') or '')
        if q and q not in title.lower() and q not in folder.lower():
            continue
        items.append({
            'ref_key': f'f0000000-0000-0000-0000-{idx:012d}',
            'code': f'LOC-{idx:03d}',
            'name': title,
            'folder': folder,
            'is_form100': dtype == 'form_100',
            'doc_type': dtype,
        })
    return items


def fallback_template_detail(template_key: str) -> dict[str, Any]:
    for idx, spec in enumerate(DOCUMENT_SCHEMAS.values(), start=1):
        ref = f'f0000000-0000-0000-0000-{idx:012d}'
        if ref == template_key:
            dtype = str(spec.get('doc_type') or '')
            title = str(spec.get('default_title') or spec.get('label') or '')
            phrases = [
                {'Description': str(fld.get('label') or ''), 'Тело': str(fld.get('default') or fld.get('label') or '')}
                for fld in (spec.get('fields') or [])
            ]
            return {
                'ref_key': ref,
                'code': f'LOC-{idx:03d}',
                'name': title,
                'type': 'ramaz.ge HIS შაბლონი',
                'filename': f'{dtype}.xml',
                'phrases': phrases,
            }
    return {'ref_key': template_key, 'code': '', 'name': 'შაბლონი', 'type': '', 'filename': '', 'phrases': []}


def build_local_post_rows(post_tab: str = 'active', department_key: str = '') -> list[dict[str, Any]]:
    """Return local HIS ADT movements + active `BoardPatient` rows when 1C is offline or merged."""
    rows: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    reg_by_pid = {
        r.person_id: r.uuid
        for r in EmrPatientRegistry.objects.exclude(person_id='').only('uuid', 'person_id')[:300]
    }
    if post_tab in ('active', 'discharged'):
        is_act = post_tab == 'active'
        lqs = EmrAdmissionMovement.objects.filter(is_active_stay=is_act) if is_act else EmrAdmissionMovement.objects.filter(movement_type='discharge')
        if department_key and not department_key.startswith('d000000'):
            lqs = lqs.filter(c1_department_key=department_key)
        for m in lqs.order_by('-event_at')[:100]:
            reg_uuid = reg_by_pid.get(m.person_id) if m.person_id else None
            pkey = m.c1_patient_key or (f'local-pat:{reg_uuid}' if reg_uuid else f'local-adt:{m.id}')
            seen_names.add(m.patient_name.strip().lower())
            rows.append({
                'patient_key': pkey,
                'card_key': m.c1_card_key,
                'patient_name': m.patient_name,
                'person_id': m.person_id,
                'card_number': m.card_number or f'ADT-{m.id}',
                'age': None,
                'attending_doctor': m.attending_doctor_name,
                'ward_name': m.ward_name,
                'period': m.event_at.strftime('%Y-%m-%dT%H:%M:%S'),
                'department_name': m.department_name or 'HIS სტაციონარი',
                'is_local_adt': True,
            })

    if post_tab == 'active':
        bqs = BoardPatient.objects.select_related('doctor').filter(discharged_at__isnull=True).order_by('unit', 'bed', 'name')[:100]
        for bp in bqs:
            if bp.name.strip().lower() in seen_names:
                continue
            doc_name = ''
            if bp.doctor:
                doc_name = (bp.doctor.get_full_name() or bp.doctor.username or '').strip()
            rows.append({
                'patient_key': f'local-board:{bp.id}',
                'card_key': '',
                'patient_name': bp.name,
                'person_id': '',
                'card_number': f'B-{bp.id}',
                'age': None,
                'attending_doctor': doc_name,
                'ward_name': bp.bed,
                'period': bp.admitted_at.strftime('%Y-%m-%dT%H:%M:%S') if bp.admitted_at else '',
                'department_name': 'რეანიმაცია' if bp.unit == BoardPatient.ICU else 'სტაციონარი (დაფა)',
                'is_local_board': True,
            })
    return rows
