"""Async JSON & confirmation POST endpoints for Pre-op 1C lab prefill.

Endpoints:
- GET  /preop/<pk>/c1-labs/         -> preview or candidate picker (read-only, <=6s timeout, 5m cache)
- POST /preop/<pk>/c1-labs/attach/  -> nurse explicitly attaches a candidate 1C patient key
- POST /preop/<pk>/c1-labs/apply/   -> nurse confirms ("შევსება") ticked lab fields + writes audit log
"""
from __future__ import annotations

import json
from typing import Any

from django.contrib.admin.models import CHANGE, LogEntry
from django.contrib.auth.decorators import login_required
from django.contrib.contenttypes.models import ContentType
from django.core.cache import cache
from django.db import transaction
from django.http import JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from ...board import person_name
from ...c1_bridge import SESSION_KEY, _odata_url, _resolve_creds
from ...c1_client import C1ODataError, C1ReadOnlyClient
from ...models import PreopLabImport, PreopPatient
from .. import evaluate
from ..c1_import import (
    C1_PREOP_TIMEOUT,
    CALM_UNAVAILABLE_MSG,
    MAPPING_BY_FIELD,
    PreopC1Client,
    _GUID_RE,
    build_import_rows,
    enrich_candidates,
    fetch_latest_c1_indicators,
    match_or_pick_patient,
)
from ..constants import _PREOP_MUTATION_LOCK, INACTIVE_CASE_OUTCOMES, _sqlite_acquire_write_lock
from ..utils import _date, merged_studies
from .parsers import _invalidate_approval_if_needed, _parse_s1_numbers_and_dates
from .patient import _sync_med_hold_after_mutation


def _make_preop_client(request) -> tuple[C1ReadOnlyClient | None, str]:
    url = _odata_url()
    if not url:
        return None, 'disabled'
    user, pwd, mode = _resolve_creds(request)
    if not user:
        return None, 'unauthenticated'
    client = PreopC1Client(
        url, user, pwd,
        timeout=C1_PREOP_TIMEOUT,
        cache_getter=cache.get,
        cache_setter=cache.set,
    )
    return client, mode


def _bridge_context(patient: PreopPatient) -> dict[str, Any]:
    ev = evaluate(patient)
    s_cur = ev['s']
    saved_key = patient.c1_patient_key
    if saved_key and s_cur.get('c1_bound_person_id') and ev.get('person_id') and s_cur.get('c1_bound_person_id') != ev.get('person_id'):
        saved_key = ''
    return {
        'person_id': ev.get('person_id') or '',
        'saved_c1_key': saved_key,
        'patient_name': patient.patient_name,
        'required_fields': list(ev['s1_required_fields']),
        'current_studies': {k: s_cur.get(k) for k in ev['s1_required_fields']},
        'already_imported': bool(s_cur.get('c1_lab_sources')),
    }


def _unavailable_json(patient: PreopPatient | None = None) -> JsonResponse:
    out: dict[str, Any] = {'ok': False, 'unavailable': True, 'message': CALM_UNAVAILABLE_MSG}
    if patient is not None:
        out['bridge_context'] = _bridge_context(patient)
    return JsonResponse(out)


@never_cache
@login_required
@require_GET
def preop_c1_labs_preview(request, pk: int) -> JsonResponse:
    """Async XHR preview: match by 11-digit personal ID (or show candidate picker) and return required labs."""
    patient = get_object_or_404(PreopPatient, pk=pk)
    client, state = _make_preop_client(request)
    if client is None:
        if state == 'disabled':
            return JsonResponse({'ok': False, 'disabled': True, 'bridge_context': _bridge_context(patient)})
        return JsonResponse({
            'ok': False, 'unauthenticated': True,
            'message': 'შედით 1C-ში ანალიზების წამოსაღებად',
            'bridge_context': _bridge_context(patient),
        })

    q_search = (request.GET.get('q') or '').strip()[:120]
    force_pick = request.GET.get('pick') == '1'
    try:
        if q_search:
            hits = client.bridge_search_patients(q_search)
            return JsonResponse({
                'ok': True, 'matched': False, 'reason': 'manual_search',
                'candidates': enrich_candidates(client, hits[:15]), 'rows': [],
            })

        ev = evaluate(patient)
        s_cur = ev['s']
        saved_key = patient.c1_patient_key
        if saved_key and s_cur.get('c1_bound_person_id') and ev.get('person_id') and s_cur.get('c1_bound_person_id') != ev.get('person_id'):
            saved_key = ''
        resolution = match_or_pick_patient(
            client, person_id=ev.get('person_id') or '',
            saved_c1_key=saved_key, patient_name=patient.patient_name, force_pick=force_pick,
        )
        if not resolution['matched']:
            return JsonResponse({
                'ok': True, 'matched': False, 'reason': resolution['reason'],
                'candidates': resolution['candidates'], 'rows': [],
            })

        latest = fetch_latest_c1_indicators(client, resolution['patient_key'])
        rows = build_import_rows(ev['s1_required_fields'], latest, s_cur, timezone.localdate())
        return JsonResponse({
            'ok': True,
            'matched': True,
            'reason': resolution['reason'],
            'patient': resolution['patient'],
            'rows': rows,
            'found_count': sum(1 for r in rows if r['found'] and r['can_tick']),
            'fresh_empty_count': sum(1 for r in rows if r['pre_ticked']),
            'already_imported': bool(s_cur.get('c1_lab_sources')),
        })
    except C1ODataError as exc:
        if exc.status == 401 and state == 'session':
            request.session.pop(SESSION_KEY, None)
            return JsonResponse({
                'ok': False, 'unauthenticated': True, 'message': exc.message,
                'bridge_context': _bridge_context(patient),
            })
        return _unavailable_json(patient)


@never_cache
@login_required
@require_POST
def preop_c1_labs_attach(request, pk: int) -> JsonResponse:
    """Explicitly bind a nurse-selected 1C patient GUID to `PreopPatient.c1_patient_key` (no labs written)."""
    patient = get_object_or_404(PreopPatient, pk=pk)
    try:
        body = json.loads((request.body or b'{}').decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({'ok': False, 'error': 'არასწორი მოთხოვნა'}, status=400)
    pkey = str(body.get('patient_key') or '').strip()
    if not _GUID_RE.match(pkey):
        return JsonResponse({'ok': False, 'error': 'არასწორი 1C პაციენტის გასაღები'}, status=400)

    with _PREOP_MUTATION_LOCK, transaction.atomic():
        _sqlite_acquire_write_lock(patient.pk)
        patient = PreopPatient.objects.select_for_update().get(pk=patient.pk)
        if patient.archived:
            return JsonResponse({'ok': False, 'error': 'დაარქივებული ბარათი დაბლოკილია'}, status=400)
        s = merged_studies(patient)
        s['c1_bound_person_id'] = evaluate(patient).get('person_id') or ''
        patient.c1_patient_key = pkey
        patient.studies = s
        patient.updated_by = request.user
        patient.save(update_fields=['c1_patient_key', 'studies', 'updated_at', 'updated_by'])
    return JsonResponse({'ok': True, 'patient_key': pkey})


def _write_audit_records(patient: PreopPatient, user, pkey: str, audit_fields: dict, chosen_labs_date) -> None:
    PreopLabImport.objects.create(
        patient=patient,
        c1_patient_key=pkey,
        fields_imported=audit_fields,
        labs_date=chosen_labs_date,
        imported_by=user,
    )
    ct = ContentType.objects.get_for_model(PreopPatient)
    summary = ', '.join(f"{k}={v['value']} ({v['result_date']})" for k, v in audit_fields.items())
    LogEntry.objects.create(
        user_id=user.pk,
        content_type_id=ct.pk,
        object_id=str(patient.pk),
        object_repr=str(patient)[:200],
        action_flag=CHANGE,
        change_message=f'1C ანალიზების იმპორტი: {summary}',
    )


def _commit_ticked_labs(
    patient_pk: int, user, resolved_pkey: str, latest: dict[str, dict[str, Any]], ticked: list[str],
) -> tuple[dict[str, Any] | None, JsonResponse | None]:
    with _PREOP_MUTATION_LOCK, transaction.atomic():
        _sqlite_acquire_write_lock(patient_pk)
        patient = PreopPatient.objects.select_for_update().get(pk=patient_pk)
        s = merged_studies(patient)
        if patient.archived or (s.get('case_outcome_status') or 'scheduled') in INACTIVE_CASE_OUTCOMES:
            return None, JsonResponse({'ok': False, 'error': 'არააქტიურ ან დაარქივებულ ბარათზე ჩაწერა დაბლოკილია'}, status=400)

        today = timezone.localdate()
        ev_before = evaluate(patient, today=today)
        rows = build_import_rows(ev_before['s1_required_fields'], latest, s, today)
        row_by_field = {r['field']: r for r in rows if r['can_tick'] and r['converted_value'] is not None}
        chosen_rows = [row_by_field[f] for f in ticked if f in row_by_field]
        if not chosen_rows:
            return None, JsonResponse({'ok': False, 'error': 'არჩეული ველები ვერ შეივსო (ერთეული გაურკვეველია ან მონაცემი აკლია)'}, status=400)

        post_dict: dict[str, str] = {}
        sources = dict(s.get('c1_lab_sources') or {})
        audit_fields: dict[str, Any] = {}
        who, now_iso = person_name(user), timezone.localtime().strftime('%Y-%m-%d %H:%M')
        dates_picked = []

        for r in chosen_rows:
            fld = r['field']
            prev_val = s.get(fld)
            post_dict[fld] = str(r['converted_value'])
            for ex_k, ex_v in MAPPING_BY_FIELD[fld].extra_studies:
                post_dict[ex_k] = ex_v
            dt_obj = _date(r['result_date'])
            if dt_obj and dt_obj <= today:
                dates_picked.append(dt_obj)
            sources[fld] = {'source': '1C', 'result_date': r['result_date'], 'date_short': r['date_short'], 'imported_by': who, 'imported_at': now_iso}
            audit_fields[fld] = {
                'source': '1C', 'value': r['converted_value'], 'unit': r['expected_unit'],
                'raw_value': r.get('raw_value', ''), 'raw_unit': r.get('raw_unit', ''),
                'result_date': r['result_date'], 'previous_value': prev_val, 'imported_by': who, 'imported_at': now_iso,
            }

        chosen_labs_date = min(dates_picked) if dates_picked else None
        if chosen_labs_date is not None:
            post_dict['labs_date'] = chosen_labs_date.isoformat()

        _parse_s1_numbers_and_dates(post_dict, s, today)
        s['c1_lab_sources'] = sources
        s['c1_bound_person_id'] = ev_before.get('person_id') or ''
        if not patient.started_on:
            patient.started_on = patient.visit_date or today
        patient.c1_patient_key, patient.studies, patient.updated_by = resolved_pkey, s, user
        uf = ['c1_patient_key', 'studies', 'started_on', 'updated_at', 'updated_by']
        _invalidate_approval_if_needed(patient, uf, clear_anamnesis=True)
        patient.save(update_fields=list(dict.fromkeys(uf)))
        _sync_med_hold_after_mutation(patient, ev_before, evaluate(patient, today=today))
        _write_audit_records(patient, user, resolved_pkey, audit_fields, chosen_labs_date)
        return {
            'ok': True,
            'filled_fields': list(audit_fields.keys()),
            'labs_date': chosen_labs_date.isoformat() if chosen_labs_date else (s.get('labs_date') or ''),
            'sources': {k: sources[k] for k in audit_fields},
        }, None


def _sanitize_bridge_latest(raw: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    clean: dict[str, dict[str, Any]] = {}
    for k, v in raw.items():
        if str(k) in MAPPING_BY_FIELD and isinstance(v, dict):
            clean[str(k)] = {
                'c1_name': str(v.get('c1_name') or v.get('indicator_name') or '')[:160],
                'raw_value': str(v.get('raw_value') or '')[:64],
                'raw_unit': str(v.get('raw_unit') or '')[:64],
                'period': str(v.get('period') or v.get('result_date') or '')[:32],
            }
    return clean


@never_cache
@login_required
@require_POST
def preop_c1_labs_apply(request, pk: int) -> JsonResponse:
    """Write ONLY nurse-ticked 1C lab values into `PreopPatient.studies` and record full audit provenance."""
    patient = get_object_or_404(PreopPatient, pk=pk)
    try:
        body = json.loads((request.body or b'{}').decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({'ok': False, 'error': 'არასწორი მოთხოვნა'}, status=400)

    ticked_raw = body.get('fields')
    ticked = [str(f) for f in (ticked_raw or []) if str(f) in MAPPING_BY_FIELD] if isinstance(ticked_raw, list) else []
    if not ticked:
        return JsonResponse({'ok': False, 'error': 'მონიშნეთ მინიმუმ ერთი ანალიზი შესავსებად'}, status=400)
    posted_pkey = str(body.get('patient_key') or '').strip()
    bridge_latest = _sanitize_bridge_latest(body.get('bridge_latest'))

    client, state = _make_preop_client(request)
    if client is None:
        if bridge_latest and _GUID_RE.match(posted_pkey):
            payload, err = _commit_ticked_labs(patient.pk, request.user, posted_pkey, bridge_latest, ticked)
            return err if err is not None else JsonResponse(payload)
        return JsonResponse({'ok': False, 'error': CALM_UNAVAILABLE_MSG}, status=503 if state == 'disabled' else 401)

    try:
        ev_preview = evaluate(patient)
        s_prev = ev_preview['s']
        saved_key = patient.c1_patient_key
        if saved_key and s_prev.get('c1_bound_person_id') and ev_preview.get('person_id') and s_prev.get('c1_bound_person_id') != ev_preview.get('person_id'):
            saved_key = ''
        if saved_key:
            resolved_pkey = saved_key
        else:
            res = match_or_pick_patient(client, ev_preview.get('person_id') or '', '', patient.patient_name)
            if not res['matched'] or (posted_pkey and posted_pkey != res['patient_key']):
                return JsonResponse({'ok': False, 'error': 'ჯერ დაადასტურეთ პაციენტი სიიდან'}, status=400)
            resolved_pkey = res['patient_key']
        latest = fetch_latest_c1_indicators(client, resolved_pkey)
    except C1ODataError as exc:
        if exc.status == 401 and state == 'session':
            request.session.pop(SESSION_KEY, None)
        if bridge_latest and _GUID_RE.match(posted_pkey):
            payload, err = _commit_ticked_labs(patient.pk, request.user, posted_pkey, bridge_latest, ticked)
            return err if err is not None else JsonResponse(payload)
        return _unavailable_json(patient)

    payload, err = _commit_ticked_labs(patient.pk, request.user, resolved_pkey, latest, ticked)
    return err if err is not None else JsonResponse(payload)
