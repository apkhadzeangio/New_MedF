"""Django views for the 1C Clinical EMR & Hybrid HIS Portal inside `ramaz.ge` (`/1c/`)."""
from __future__ import annotations

import re
from typing import Any

from django.contrib.auth.decorators import login_required
from django.http import Http404, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET

from .c1_bridge import _client_or_error, _odata_error_response, _odata_url, _resolve_creds
from .c1_client import C1ODataError
from .c1_emr import (
    emr_departments_list,
    emr_get_form066_detail,
    emr_get_inpatients,
    emr_get_meddoc_detail,
    emr_get_patient_overview,
    emr_get_template_detail,
    emr_get_templates,
    emr_search_icd10,
)
from .emr.beds_service import search_combined_patients
from .emr.c1_health import (
    build_local_post_rows,
    fallback_departments,
    fallback_template_detail,
    fallback_templates,
    search_fallback_icd10,
)
from .emr.c1_writer import c1_write_config
from .emr.parity_service import attach_post_comments
from .emr.views import list_local_docs_for_patient
from .models.board import BoardPatient
from .models.emr_hospital import EmrAdmissionMovement

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def _is_local_mode(request) -> bool:
    return request.user.is_authenticated and request.GET.get('local') == '1'


def _can_fallback(request, state: str) -> bool:
    return request.user.is_authenticated and state == 'disabled'


@never_cache
@login_required
@require_GET
def emr_portal(request):
    """Render the full 1C Inpatient Post + Electronic Medical Record portal inside `ramaz.ge`."""
    url = _odata_url()
    c1_user, _, c1_mode = _resolve_creds(request)
    wcfg = c1_write_config()
    doc_name = (request.user.get_full_name() or request.user.username or '').strip()
    return render(request, 'mdf/c1_emr.html', {
        'c1_configured': bool(url),
        'c1_authenticated': bool(url and c1_user),
        'c1_username': c1_user,
        'doctor_username': doc_name,
        'c1_mode': c1_mode,
        'c1_write_enabled': wcfg['enabled'],
        'c1_write_mode': wcfg['mode'],
    })


@never_cache
@require_GET
def emr_lookups(request) -> JsonResponse:
    if _is_local_mode(request):
        return JsonResponse({'departments': fallback_departments(), 'c1_offline': True})
    client, state, err = _client_or_error(request)
    if err:
        if _can_fallback(request, state):
            return JsonResponse({'departments': fallback_departments(), 'c1_offline': True})
        return err
    try:
        depts = emr_departments_list(client)
        if not depts:
            return JsonResponse({'departments': fallback_departments(), 'c1_offline': True})
        return JsonResponse({'departments': depts})
    except C1ODataError as exc:
        if exc.status != 401:
            return JsonResponse({'departments': fallback_departments(), 'c1_offline': True, 'warning': exc.message})
        return _odata_error_response(request, exc, state)


def _offline_inpatients_json(ptab: str, dept: str, warning: str = '') -> JsonResponse:
    items = attach_post_comments(build_local_post_rows(post_tab=ptab, department_key=dept))
    out: dict[str, Any] = {'items': items, 'count': len(items), 'c1_offline': True}
    if warning:
        out['warning'] = warning
    return JsonResponse(out)


@never_cache
@require_GET
def emr_inpatients(request) -> JsonResponse:
    dept = (request.GET.get('department_key') or '').strip()
    if dept and not _GUID_RE.match(dept):
        return JsonResponse({'error': 'არასწორი department_key'}, status=400)
    ptab = (request.GET.get('post_tab') or 'active').strip()
    if ptab not in ('active', 'transferred', 'discharged'):
        ptab = 'active'

    if _is_local_mode(request):
        return _offline_inpatients_json(ptab, dept)

    client, state, err = _client_or_error(request)
    if err:
        if _can_fallback(request, state):
            return _offline_inpatients_json(ptab, dept)
        return err
    try:
        res = emr_get_inpatients(client, department_key=dept, post_tab=ptab)
    except C1ODataError as exc:
        if exc.status == 401:
            return _odata_error_response(request, exc, state)
        return _offline_inpatients_json(ptab, dept, warning=exc.message)

    if ptab in ('active', 'discharged'):
        is_act = ptab == 'active'
        lqs = EmrAdmissionMovement.objects.filter(is_active_stay=is_act) if is_act else EmrAdmissionMovement.objects.filter(movement_type='discharge')
        if dept:
            lqs = lqs.filter(c1_department_key=dept)
        c1_items = res.get('items') or []
        local_pkeys = set()
        local_rows = []
        for m in lqs.order_by('-event_at')[:100]:
            if m.c1_patient_key:
                local_pkeys.add(m.c1_patient_key)
            local_rows.append({
                'patient_key': m.c1_patient_key or f'local-adt:{m.id}',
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
        merged_items = local_rows + [r for r in c1_items if r.get('patient_key') not in local_pkeys]
        res['items'] = merged_items
        res['count'] = len(merged_items)
    res['items'] = attach_post_comments(res.get('items') or [])
    return JsonResponse(res)


@never_cache
@login_required
@require_GET
def emr_patients_search(request) -> JsonResponse:
    q = (request.GET.get('q') or '').strip()[:120]
    if _is_local_mode(request):
        return JsonResponse({'items': search_combined_patients(None, q), 'c1_offline': True})
    client, state, err = _client_or_error(request)
    if err and client is None:
        return JsonResponse({'items': search_combined_patients(None, q), 'c1_offline': True})
    try:
        return JsonResponse({'items': search_combined_patients(client, q)})
    except C1ODataError as exc:
        if exc.status != 401:
            return JsonResponse({'items': search_combined_patients(None, q), 'c1_offline': True})
        return _odata_error_response(request, exc, state)


def _local_entity_overview(pkey: str) -> JsonResponse:
    if pkey.startswith('local-adt:'):
        try:
            m = get_object_or_404(EmrAdmissionMovement, pk=int(pkey.split(':', 1)[1]))
        except ValueError as exc:
            raise Http404 from exc
        local_docs = list_local_docs_for_patient(patient_key=m.c1_patient_key, person_id=m.person_id)
        dt_str = timezone.localtime(m.event_at).strftime('%Y-%m-%dT%H:%M:%S')
        cnum = m.card_number or f'ADT-{m.id}'
        return JsonResponse({
            'is_standalone_local': True,
            'patient': {'ref_key': pkey, 'name': m.patient_name, 'person_id': m.person_id, 'birth_date': '', 'age': None, 'gender': '', 'phone': ''},
            'cards': [{'ref_key': f'adt-card-{m.id}', 'number': cnum, 'date': dt_str, 'close_date': '', 'type_name': 'სტაციონარული (HIS)'}],
            'active_card_key': f'adt-card-{m.id}',
            'medical_documents': local_docs,
            'local_documents': local_docs,
            'forms_066': [],
            'hospitalizations': [{'number': cnum, 'date': dt_str, 'department': m.department_name, 'diagnosis': f'{m.diagnosis_code} {m.diagnosis_text}'.strip(), 'complaints': m.comment}],
            'discharges': [],
        })
    try:
        bp = get_object_or_404(BoardPatient, pk=int(pkey.split(':', 1)[1]))
    except ValueError as exc:
        raise Http404 from exc
    dt_str = timezone.localtime(bp.admitted_at).strftime('%Y-%m-%dT%H:%M:%S') if bp.admitted_at else ''
    return JsonResponse({
        'is_standalone_local': True,
        'patient': {'ref_key': pkey, 'name': bp.name, 'person_id': '', 'birth_date': '', 'age': None, 'gender': '', 'phone': ''},
        'cards': [{'ref_key': f'board-card-{bp.id}', 'number': f'B-{bp.id}', 'date': dt_str, 'close_date': '', 'type_name': 'პაციენტების დაფა'}],
        'active_card_key': f'board-card-{bp.id}',
        'medical_documents': [],
        'local_documents': [],
        'forms_066': [],
        'hospitalizations': [{'number': f'B-{bp.id}', 'date': dt_str, 'department': 'რეანიმაცია' if bp.unit == BoardPatient.ICU else 'სტაციონარი', 'diagnosis': bp.diagnosis, 'complaints': ''}],
        'discharges': [],
    })


@never_cache
@require_GET
def emr_patient_overview(request) -> JsonResponse:
    pkey = (request.GET.get('patient_key') or '').strip()
    if pkey.startswith(('local-adt:', 'local-board:')):
        if not request.user.is_authenticated:
            return JsonResponse({'error': 'ავტორიზაცია აუცილებელია'}, status=401)
        return _local_entity_overview(pkey)
    client, state, err = _client_or_error(request)
    if err:
        return err
    ckey = (request.GET.get('card_key') or '').strip()
    if not _GUID_RE.match(pkey):
        return JsonResponse({'error': 'არასწორი patient_key'}, status=400)
    if ckey and ckey != 'all' and not _GUID_RE.match(ckey):
        return JsonResponse({'error': 'არასწორი card_key'}, status=400)
    try:
        data = emr_get_patient_overview(client, pkey, selected_card_key=ckey)
        pid = str((data.get('patient') or {}).get('person_id') or '').strip()
        local_docs = list_local_docs_for_patient(patient_key=pkey, person_id=pid, card_key=data.get('active_card_key') or ckey)
        c1_docs = data.get('medical_documents') or []
        synced_c1_keys = {d['c1_meddoc_key'] for d in local_docs if d.get('c1_meddoc_key')}
        filtered_c1 = [d for d in c1_docs if d.get('ref_key') not in synced_c1_keys]
        merged = sorted(local_docs + filtered_c1, key=lambda x: str(x.get('template_date') or x.get('date') or ''), reverse=True)
        data['medical_documents'] = merged
        data['local_documents'] = local_docs
        return JsonResponse(data)
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@login_required
@require_GET
def emr_local_docs(request) -> JsonResponse:
    """Return local `ramaz.ge` EMR documents & post comments so LAN-bridge mode merges seamlessly."""
    pkey = (request.GET.get('patient_key') or '').strip()
    pid = (request.GET.get('person_id') or '').strip()[:20]
    ckey = (request.GET.get('card_key') or '').strip()
    docs = list_local_docs_for_patient(patient_key=pkey, person_id=pid, card_key=ckey)
    return JsonResponse({'local_documents': docs})


@never_cache
@require_GET
def emr_meddoc_detail(request) -> JsonResponse:
    client, state, err = _client_or_error(request)
    if err:
        return err
    dkey = (request.GET.get('doc_key') or '').strip()
    if not _GUID_RE.match(dkey):
        return JsonResponse({'error': 'არასწორი doc_key'}, status=400)
    try:
        return JsonResponse(emr_get_meddoc_detail(client, dkey))
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_form066_detail(request) -> JsonResponse:
    client, state, err = _client_or_error(request)
    if err:
        return err
    dkey = (request.GET.get('doc_key') or '').strip()
    if not _GUID_RE.match(dkey):
        return JsonResponse({'error': 'არასწორი doc_key'}, status=400)
    try:
        return JsonResponse(emr_get_form066_detail(client, dkey))
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_templates_list(request) -> JsonResponse:
    q = (request.GET.get('q') or '').strip()[:120]
    if _is_local_mode(request):
        return JsonResponse({'items': fallback_templates(q), 'c1_offline': True})
    client, state, err = _client_or_error(request)
    if err:
        if _can_fallback(request, state):
            return JsonResponse({'items': fallback_templates(q), 'c1_offline': True})
        return err
    try:
        items = emr_get_templates(client, search=q)
        if not items and not q:
            return JsonResponse({'items': fallback_templates(q), 'c1_offline': True})
        return JsonResponse({'items': items})
    except C1ODataError as exc:
        if exc.status != 401:
            return JsonResponse({'items': fallback_templates(q), 'c1_offline': True})
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_template_detail(request) -> JsonResponse:
    tkey = (request.GET.get('template_key') or '').strip()
    if not _GUID_RE.match(tkey):
        return JsonResponse({'error': 'არასწორი template_key'}, status=400)
    if tkey.startswith('f0000000-0000-0000-0000-') and request.user.is_authenticated:
        return JsonResponse(fallback_template_detail(tkey))
    client, state, err = _client_or_error(request)
    if err:
        return err
    try:
        return JsonResponse(emr_get_template_detail(client, tkey))
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_icd10_search(request) -> JsonResponse:
    q = (request.GET.get('q') or '').strip()[:120]
    if _is_local_mode(request):
        return JsonResponse({'items': search_fallback_icd10(q), 'c1_offline': True})
    client, state, err = _client_or_error(request)
    if err:
        if request.user.is_authenticated:
            return JsonResponse({'items': search_fallback_icd10(q), 'c1_offline': True})
        return err
    try:
        return JsonResponse({'items': emr_search_icd10(client, q)})
    except C1ODataError as exc:
        if exc.status != 401:
            return JsonResponse({'items': search_fallback_icd10(q), 'c1_offline': True})
        return _odata_error_response(request, exc, state)
