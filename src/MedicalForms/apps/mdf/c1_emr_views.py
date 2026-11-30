"""Django views for the Phase-1 1C Clinical EMR Portal inside `ramaz.ge` (`/1c/`)."""
from __future__ import annotations

import re

from django.contrib.auth.decorators import login_required
from django.http import JsonResponse
from django.shortcuts import render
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
    emr_search_patients,
)
from .emr.beds_service import search_combined_patients
from .emr.c1_writer import c1_write_config
from .emr.parity_service import attach_post_comments
from .emr.views import list_local_docs_for_patient
from .models.emr_hospital import EmrAdmissionMovement

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


@never_cache
@login_required
@require_GET
def emr_portal(request):
    """Render the full 1C Inpatient Post + Electronic Medical Record portal inside `ramaz.ge`."""
    url = _odata_url()
    c1_user, _, c1_mode = _resolve_creds(request)
    wcfg = c1_write_config()
    return render(request, 'mdf/c1_emr.html', {
        'c1_configured': bool(url),
        'c1_authenticated': bool(url and c1_user),
        'c1_username': c1_user,
        'c1_mode': c1_mode,
        'c1_write_enabled': wcfg['enabled'],
        'c1_write_mode': wcfg['mode'],
    })


@never_cache
@require_GET
def emr_lookups(request) -> JsonResponse:
    client, state, err = _client_or_error(request)
    if err:
        return err
    try:
        return JsonResponse({'departments': emr_departments_list(client)})
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_inpatients(request) -> JsonResponse:
    client, state, err = _client_or_error(request)
    if err:
        return err
    dept = (request.GET.get('department_key') or '').strip()
    if dept and not _GUID_RE.match(dept):
        return JsonResponse({'error': 'არასწორი department_key'}, status=400)
    ptab = (request.GET.get('post_tab') or 'active').strip()
    if ptab not in ('active', 'transferred', 'discharged'):
        ptab = 'active'
    try:
        res = emr_get_inpatients(client, department_key=dept, post_tab=ptab)
    except C1ODataError as exc:
        if ptab != 'active':
            return _odata_error_response(request, exc, state)
        res = {'items': []}

    if ptab in ('active', 'discharged'):
        is_act = ptab == 'active'
        lqs = EmrAdmissionMovement.objects.filter(is_active_stay=is_act)
        if not is_act:
            lqs = EmrAdmissionMovement.objects.filter(movement_type='discharge')
        if dept:
            lqs = lqs.filter(c1_department_key=dept)
        c1_items = res.get('items') or []
        local_pkeys = set()
        local_rows = []
        for m in lqs.order_by('-event_at')[:100]:
            if m.c1_patient_key:
                local_pkeys.add(m.c1_patient_key)
            local_rows.append({
                'patient_key': m.c1_patient_key,
                'card_key': m.c1_card_key,
                'patient_name': m.patient_name,
                'person_id': m.person_id,
                'card_number': m.card_number,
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
    client, state, err = _client_or_error(request)
    if err and client is None:
        return JsonResponse({'items': search_combined_patients(None, q)})
    try:
        return JsonResponse({'items': search_combined_patients(client, q)})
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_patient_overview(request) -> JsonResponse:
    client, state, err = _client_or_error(request)
    if err:
        return err
    pkey = (request.GET.get('patient_key') or '').strip()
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
    client, state, err = _client_or_error(request)
    if err:
        return err
    q = (request.GET.get('q') or '').strip()[:120]
    try:
        return JsonResponse({'items': emr_get_templates(client, search=q)})
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_template_detail(request) -> JsonResponse:
    client, state, err = _client_or_error(request)
    if err:
        return err
    tkey = (request.GET.get('template_key') or '').strip()
    if not _GUID_RE.match(tkey):
        return JsonResponse({'error': 'არასწორი template_key'}, status=400)
    try:
        return JsonResponse(emr_get_template_detail(client, tkey))
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def emr_icd10_search(request) -> JsonResponse:
    client, state, err = _client_or_error(request)
    if err:
        return err
    q = (request.GET.get('q') or '').strip()[:120]
    try:
        return JsonResponse({'items': emr_search_icd10(client, q)})
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)
