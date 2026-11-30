"""Django views for 1C Full-Parity modules: Post Comments, Vitals, Execution Control, Batch Print & Statistics."""
from __future__ import annotations

import csv
import io
import json
from typing import Any

from django.contrib.auth.decorators import login_required
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import render
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from ..c1_bridge import _client_or_error
from .parity_service import (
    collect_batch_print_items,
    get_execution_control_worklist,
    get_hospital_statistics,
    get_patient_vitals_flowsheet,
    record_vital_sign,
    save_post_comment,
)
from .schemas import CLINIC_OFFICIAL_NAME


def _json_body(request: HttpRequest) -> dict[str, Any] | None:
    try:
        data = json.loads(request.body.decode('utf-8') or '{}')
        return data if isinstance(data, dict) else None
    except (ValueError, UnicodeDecodeError):
        return None


@never_cache
@login_required
@require_POST
def his_post_comment_save(request: HttpRequest) -> JsonResponse:
    body = _json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)
    try:
        obj = save_post_comment(
            str(body.get('patient_ref') or ''),
            str(body.get('patient_name') or ''),
            str(body.get('comment') or ''),
            user=request.user,
        )
    except ValueError as exc:
        return JsonResponse({'error': str(exc)}, status=400)
    return JsonResponse({'ok': True, 'patient_ref': obj.patient_ref, 'comment': obj.comment})


@never_cache
@login_required
@require_GET
def his_vitals_list(request: HttpRequest) -> JsonResponse:
    return JsonResponse(get_patient_vitals_flowsheet(
        patient_key=(request.GET.get('patient_key') or '').strip(),
        person_id=(request.GET.get('person_id') or '').strip(),
        card_key=(request.GET.get('card_key') or '').strip(),
    ))


@never_cache
@login_required
@require_POST
def his_vitals_add(request: HttpRequest) -> JsonResponse:
    body = _json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)
    try:
        v = record_vital_sign(body, user=request.user)
    except ValueError as exc:
        return JsonResponse({'error': str(exc)}, status=400)
    return JsonResponse({'ok': True, 'uuid': str(v.uuid)})


@never_cache
@login_required
@require_GET
def his_execution_control(request: HttpRequest) -> JsonResponse:
    client, _, _ = _client_or_error(request)
    st = (request.GET.get('status') or 'pending').strip()
    kind = (request.GET.get('kind') or '').strip()
    cito = (request.GET.get('cito') or '') == '1'
    q = (request.GET.get('q') or '').strip()[:120]
    return JsonResponse(get_execution_control_worklist(
        client, status_filter=st, kind_filter=kind, cito_only=cito, query=q,
    ))


@never_cache
@login_required
@require_GET
def his_statistics_view(request: HttpRequest) -> JsonResponse:
    client, _, _ = _client_or_error(request)
    try:
        days = min(max(int(request.GET.get('days') or 30), 1), 365)
    except ValueError:
        days = 30
    return JsonResponse(get_hospital_statistics(client, days=days))


@never_cache
@login_required
@require_GET
def his_statistics_csv(request: HttpRequest) -> HttpResponse:
    client, _, _ = _client_or_error(request)
    try:
        days = min(max(int(request.GET.get('days') or 30), 1), 365)
    except ValueError:
        days = 30
    stats = get_hospital_statistics(client, days=days)
    buf = io.StringIO()
    buf.write('\ufeff')
    writer = csv.writer(buf)
    writer.writerow(['კატეგორია', 'დასახელება', 'რაოდენობა'])
    for k, v in stats['kpis'].items():
        writer.writerow(['KPI', k, v])
    for row in stats['by_doc_type']:
        writer.writerow(['დოკუმენტის ტიპი', row['label'], row['count']])
    for row in stats['top_icd10']:
        writer.writerow(['ICD-10', row['label'], row['count']])
    for row in stats['top_ncsp']:
        writer.writerow(['NCSP', row['label'], row['count']])
    resp = HttpResponse(buf.getvalue().encode('utf-8'), content_type='text/csv; charset=utf-8')
    resp['Content-Disposition'] = f'attachment; filename="his_statistics_{days}d.csv"'
    return resp


@never_cache
@login_required
@require_GET
def his_batch_print_view(request: HttpRequest) -> HttpResponse:
    raw_keys = (request.GET.get('keys') or '').strip()
    keys = [k.strip() for k in raw_keys.split(',') if k.strip()][:30]
    pname = (request.GET.get('patient_name') or '').strip()[:160]
    cnum = (request.GET.get('card_number') or '').strip()[:64]
    client, _, _ = _client_or_error(request)
    pages = collect_batch_print_items(client, keys)
    return render(request, 'mdf/emr_batch_print.html', {
        'clinic_name': CLINIC_OFFICIAL_NAME,
        'patient_name': pname or (pages[0]['patient_name'] if pages else ''),
        'card_number': cnum or (pages[0]['card_number'] if pages else ''),
        'pages': pages,
    })
