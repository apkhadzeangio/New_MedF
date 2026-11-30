"""Django views & JSON APIs for Stage II-B, III & IV Hospital Information System (HIS) modules."""
from __future__ import annotations

import datetime
import json
import re
import uuid as uuid_mod
from typing import Any

from django.contrib.auth.decorators import login_required
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from ..c1_bridge import _client_or_error, _resolve_creds
from ..c1_client import _calc_age
from ..models import NivForm
from ..models.emr_hospital import EmrAdmissionMovement, EmrOutpatientVisit, EmrPatientRegistry
from ..models.emr_orders import EmrInpatientMedOrder, EmrServiceOrder
from .beds_service import get_hospital_bed_map, record_adt_movement, register_or_update_patient
from .operations_service import (
    get_ehr_and_sync_hub,
    get_operations_journal,
    get_outpatient_queue,
    run_batch_outbox_sync,
)
from .orders_service import (
    generate_terralab_barcode,
    get_patient_mar_overview,
    get_patient_orders_overview,
    search_medical_services,
    serialize_service_order,
    sync_service_order_to_1c,
)
from .schemas import CLINIC_OFFICIAL_NAME
from .views import _parse_doc_datetime, _user_display, list_local_docs_for_patient

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def _json_body(request: HttpRequest) -> dict[str, Any] | None:
    try:
        data = json.loads(request.body.decode('utf-8') or '{}')
        return data if isinstance(data, dict) else None
    except (ValueError, UnicodeDecodeError):
        return None


def _order_print_url(order_uuid: uuid_mod.UUID) -> str:
    return reverse('emr-order-print', kwargs={'order_uuid': order_uuid})


@never_cache
@login_required
@require_GET
def his_services_search(request: HttpRequest) -> JsonResponse:
    q = (request.GET.get('q') or '').strip()[:120]
    client, _, _ = _client_or_error(request)
    return JsonResponse({'items': search_medical_services(client, q)})


@never_cache
@login_required
@require_GET
def his_patient_orders(request: HttpRequest) -> JsonResponse:
    pkey = (request.GET.get('patient_key') or '').strip()
    pid = (request.GET.get('person_id') or '').strip()
    ckey = (request.GET.get('card_key') or '').strip()
    client, _, _ = _client_or_error(request)
    return JsonResponse(get_patient_orders_overview(
        client, patient_key=pkey, person_id=pid, card_key=ckey, print_url_fn=_order_print_url,
    ))


@never_cache
@login_required
@require_POST
def his_order_create(request: HttpRequest) -> JsonResponse:
    body = _json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)
    pname = str(body.get('patient_name') or '').strip()[:160]
    raw_items = body.get('items')
    if not pname or not isinstance(raw_items, list) or not raw_items:
        return JsonResponse({'error': 'მიუთითეთ პაციენტი და მინიმუმ ერთი კვლევა / მომსახურება'}, status=400)

    clean_items = []
    for it in raw_items[:40]:
        if isinstance(it, dict) and str(it.get('name') or '').strip():
            clean_items.append({
                'code': str(it.get('code') or '').strip()[:32],
                'name': str(it.get('name') or '').strip()[:240],
                'nomenclature_key': str(it.get('nomenclature_key') or '').strip()[:36],
                'specimen': str(it.get('specimen') or '').strip()[:80],
                'cito': bool(it.get('cito') or body.get('cito')),
                'status': 'ordered',
            })
    if not clean_items:
        return JsonResponse({'error': 'მომსახურებების სია ცარიელია'}, status=400)

    okind = str(body.get('order_kind') or 'lab').strip()
    if okind not in {c[0] for c in EmrServiceOrder.OrderKind.choices}:
        okind = 'lab'
    pkey = str(body.get('c1_patient_key') or '').strip()
    ckey = str(body.get('c1_card_key') or '').strip()
    to_terra = bool(body.get('send_to_terralab', okind == 'lab'))

    order = EmrServiceOrder.objects.create(
        order_kind=okind,
        cito=bool(body.get('cito')),
        send_to_terralab=to_terra,
        person_id=str(body.get('person_id') or '').strip()[:20],
        patient_name=pname,
        birth_date=str(body.get('birth_date') or '').strip()[:32],
        card_number=str(body.get('card_number') or '').strip()[:64],
        department_name=str(body.get('department_name') or '').strip()[:160],
        c1_patient_key=pkey if _GUID_RE.match(pkey) else '',
        c1_card_key=ckey if _GUID_RE.match(ckey) else '',
        diagnosis_code=str(body.get('diagnosis_code') or '').strip()[:32],
        diagnosis_text=str(body.get('diagnosis_text') or '').strip()[:255],
        clinical_note=str(body.get('clinical_note') or '').strip()[:255],
        items=clean_items,
        ordered_by=request.user,
    )
    if okind == 'lab' and to_terra:
        order.barcode = generate_terralab_barcode(order.id)
        order.save(update_fields=['barcode', 'updated_at'])

    c1_u, c1_p, _ = _resolve_creds(request)
    sync_res = sync_service_order_to_1c(order, c1_username=c1_u, c1_password=c1_p)
    return JsonResponse({
        'ok': True,
        'order': serialize_service_order(order, print_url=_order_print_url(order.uuid)),
        'sync': sync_res,
    })


@never_cache
@login_required
@require_POST
def his_order_status(request: HttpRequest, order_uuid: uuid_mod.UUID) -> JsonResponse:
    order = get_object_or_404(EmrServiceOrder, uuid=order_uuid)
    body = _json_body(request) or {}
    new_st = str(body.get('status') or '').strip()
    if new_st not in {c[0] for c in EmrServiceOrder.Status.choices}:
        return JsonResponse({'error': 'არასწორი სტატუსი'}, status=400)
    order.status = new_st
    order.save(update_fields=['status', 'updated_at'])
    return JsonResponse({'ok': True, 'order': serialize_service_order(order, print_url=_order_print_url(order.uuid))})


@never_cache
@login_required
@require_GET
def his_order_print(request: HttpRequest, order_uuid: uuid_mod.UUID) -> HttpResponse:
    order = get_object_or_404(EmrServiceOrder.objects.select_related('ordered_by'), uuid=order_uuid)
    specimens = sorted({str(i.get('specimen') or '').strip() for i in (order.items or []) if i.get('specimen')})
    return render(request, 'mdf/emr_order_print.html', {
        'clinic_name': CLINIC_OFFICIAL_NAME,
        'order': order,
        'specimens': specimens,
        'doctor_name': _user_display(order.ordered_by),
    })


@never_cache
@login_required
@require_GET
def his_patient_mar(request: HttpRequest) -> JsonResponse:
    pkey = (request.GET.get('patient_key') or '').strip()
    pid = (request.GET.get('person_id') or '').strip()
    ckey = (request.GET.get('card_key') or '').strip()
    client, _, _ = _client_or_error(request)
    return JsonResponse(get_patient_mar_overview(client, patient_key=pkey, person_id=pid, card_key=ckey))


def _import_mar_from_niv(body: dict[str, Any], user: Any) -> int:
    pid = str(body.get('person_id') or '').strip()
    pname = str(body.get('patient_name') or '').strip()
    niv = (
        NivForm.objects.filter(person_id=pid).order_by('-id').first()
        if (pid and len(pid) == 11)
        else NivForm.objects.filter(patient_name__iexact=pname).order_by('-id').first()
    )
    if niv is None:
        return 0
    pkey = str(body.get('c1_patient_key') or '').strip()
    ckey = str(body.get('c1_card_key') or '').strip()
    added = 0
    for idx in range(1, 17):
        drug = str(getattr(niv, f'm{idx}', '') or '').strip()
        sig = str(getattr(niv, f'n{idx}', '') or '').strip()
        if drug:
            EmrInpatientMedOrder.objects.create(
                person_id=pid[:20],
                patient_name=pname[:160] or (niv.patient_name or 'პაციენტი'),
                card_number=str(body.get('card_number') or niv.card_number or '')[:64],
                department_name=str(body.get('department_name') or niv.department or '')[:160],
                c1_patient_key=pkey if _GUID_RE.match(pkey) else '',
                c1_card_key=ckey if _GUID_RE.match(ckey) else '',
                drug_name=drug[:200],
                frequency=sig[:80] or 'დანიშნულებისამებრ',
                prescribed_by=user,
            )
            added += 1
    return added


@never_cache
@login_required
@require_POST
def his_mar_add(request: HttpRequest) -> JsonResponse:
    body = _json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)
    if body.get('import_from_niv'):
        cnt = _import_mar_from_niv(body, request.user)
        return JsonResponse({'ok': True, 'imported_count': cnt})

    drug = str(body.get('drug_name') or '').strip()[:200]
    pname = str(body.get('patient_name') or '').strip()[:160]
    if not drug or not pname:
        return JsonResponse({'error': 'მიუთითეთ პაციენტი და მედიკამენტის დასახელება'}, status=400)
    pkey = str(body.get('c1_patient_key') or '').strip()
    ckey = str(body.get('c1_card_key') or '').strip()
    med = EmrInpatientMedOrder.objects.create(
        person_id=str(body.get('person_id') or '').strip()[:20],
        patient_name=pname,
        card_number=str(body.get('card_number') or '').strip()[:64],
        department_name=str(body.get('department_name') or '').strip()[:160],
        c1_patient_key=pkey if _GUID_RE.match(pkey) else '',
        c1_card_key=ckey if _GUID_RE.match(ckey) else '',
        drug_name=drug,
        dose=str(body.get('dose') or '').strip()[:80],
        route=str(body.get('route') or 'p/o').strip()[:40],
        frequency=str(body.get('frequency') or '1x დღეში').strip()[:80],
        instructions=str(body.get('instructions') or '').strip()[:255],
        prescribed_by=request.user,
    )
    return JsonResponse({'ok': True, 'med_uuid': str(med.uuid)})


@never_cache
@login_required
@require_POST
def his_mar_administer(request: HttpRequest, med_uuid: uuid_mod.UUID) -> JsonResponse:
    med = get_object_or_404(EmrInpatientMedOrder, uuid=med_uuid)
    body = _json_body(request) or {}
    admins = list(med.administrations or [])
    admins.insert(0, {
        'at': timezone.localtime(timezone.now()).strftime('%d.%m.%Y %H:%M'),
        'by': _user_display(request.user),
        'note': str(body.get('note') or '').strip()[:120],
    })
    med.administrations = admins[:50]
    med.save(update_fields=['administrations', 'updated_at'])
    return JsonResponse({'ok': True, 'administrations': med.administrations})


@never_cache
@login_required
@require_POST
def his_mar_stop(request: HttpRequest, med_uuid: uuid_mod.UUID) -> JsonResponse:
    med = get_object_or_404(EmrInpatientMedOrder, uuid=med_uuid)
    med.status = EmrInpatientMedOrder.Status.STOPPED
    med.stopped_by = request.user
    med.stopped_at = timezone.now()
    med.end_date = timezone.localdate()
    med.save(update_fields=['status', 'stopped_by', 'stopped_at', 'end_date', 'updated_at'])
    return JsonResponse({'ok': True})


@never_cache
@login_required
@require_GET
def his_beds_map(request: HttpRequest) -> JsonResponse:
    dept = (request.GET.get('department_key') or '').strip()
    if dept and not _GUID_RE.match(dept):
        return JsonResponse({'error': 'არასწორი department_key'}, status=400)
    client, _, _ = _client_or_error(request)
    return JsonResponse(get_hospital_bed_map(client, department_key=dept))


@never_cache
@login_required
@require_POST
def his_patient_register(request: HttpRequest) -> JsonResponse:
    body = _json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)
    try:
        rec = register_or_update_patient(body, user=request.user)
    except ValueError as exc:
        return JsonResponse({'error': str(exc)}, status=400)
    return JsonResponse({
        'ok': True,
        'patient_key': rec.c1_patient_key or f'local-pat:{rec.uuid}',
        'local_uuid': str(rec.uuid),
        'patient_name': rec.patient_name,
        'person_id': rec.person_id,
        'card_number': rec.card_number,
    })


@never_cache
@login_required
@require_GET
def his_local_patient_overview(request: HttpRequest, reg_uuid: uuid_mod.UUID) -> JsonResponse:
    """Standalone EMR overview for a locally registered patient (works 100% without 1C!)."""
    rec = get_object_or_404(EmrPatientRegistry, uuid=reg_uuid)
    bdate = rec.birth_date.isoformat() if rec.birth_date else ''
    local_docs = list_local_docs_for_patient(patient_key=rec.c1_patient_key, person_id=rec.person_id)
    movs = EmrAdmissionMovement.objects.filter(
        person_id=rec.person_id if rec.person_id else '__none__',
    ) | EmrAdmissionMovement.objects.filter(patient_name__iexact=rec.patient_name)
    hosps = [
        {
            'number': m.card_number or f'ADT-{m.id}',
            'date': timezone.localtime(m.event_at).strftime('%Y-%m-%dT%H:%M:%S'),
            'department': m.department_name,
            'diagnosis': ' '.join(x for x in (m.diagnosis_code, m.diagnosis_text) if x),
            'complaints': m.comment,
        }
        for m in movs.filter(movement_type='admission').order_by('-event_at')[:10]
    ]
    discharges = [
        {
            'number': m.card_number or f'ADT-{m.id}',
            'date': timezone.localtime(m.event_at).strftime('%Y-%m-%dT%H:%M:%S'),
            'diagnosis': ' '.join(x for x in (m.diagnosis_code, m.diagnosis_text) if x),
        }
        for m in movs.filter(movement_type='discharge').order_by('-event_at')[:10]
    ]
    return JsonResponse({
        'is_standalone_local': True,
        'patient': {
            'ref_key': f'local-pat:{rec.uuid}',
            'name': rec.patient_name,
            'person_id': rec.person_id,
            'birth_date': bdate,
            'age': _calc_age(bdate) if bdate else None,
            'gender': rec.gender,
            'phone': rec.phone,
            'address': rec.address,
            'blood_group': rec.blood_group,
            'allergies': rec.allergies,
        },
        'cards': [{'ref_key': '', 'number': rec.card_number, 'date': rec.created_at.strftime('%Y-%m-%d'), 'type_name': 'HIS ბარათი'}],
        'active_card_key': '',
        'medical_documents': local_docs,
        'local_documents': local_docs,
        'forms_066': [],
        'hospitalizations': hosps,
        'discharges': discharges,
    })


@never_cache
@login_required
@require_POST
def his_adt_record(request: HttpRequest) -> JsonResponse:
    body = _json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)
    try:
        mov = record_adt_movement(body, user=request.user)
    except ValueError as exc:
        return JsonResponse({'error': str(exc)}, status=400)
    return JsonResponse({
        'ok': True,
        'movement': {
            'uuid': str(mov.uuid),
            'movement_type': mov.movement_type,
            'movement_label': mov.get_movement_type_display(),
            'patient_name': mov.patient_name,
            'ward_name': mov.ward_name,
            'is_active_stay': mov.is_active_stay,
        },
    })


@never_cache
@login_required
@require_GET
def his_operations_journal(request: HttpRequest) -> JsonResponse:
    q = (request.GET.get('q') or '').strip()[:120]
    client, _, _ = _client_or_error(request)
    return JsonResponse(get_operations_journal(client, query=q))


@never_cache
@login_required
@require_GET
def his_outpatient_list(request: HttpRequest) -> JsonResponse:
    dt = (request.GET.get('date') or '').strip()[:10]
    client, _, _ = _client_or_error(request)
    return JsonResponse(get_outpatient_queue(client, date_str=dt))


@never_cache
@login_required
@require_POST
def his_outpatient_save(request: HttpRequest) -> JsonResponse:
    body = _json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)
    raw_uuid = str(body.get('uuid') or '').strip()
    if raw_uuid:
        visit = get_object_or_404(EmrOutpatientVisit, uuid=uuid_mod.UUID(raw_uuid))
        new_st = str(body.get('status') or '').strip()
        if new_st in {c[0] for c in EmrOutpatientVisit.Status.choices}:
            visit.status = new_st
            visit.save(update_fields=['status'])
        return JsonResponse({'ok': True, 'uuid': str(visit.uuid), 'status': visit.status})

    pname = str(body.get('patient_name') or '').strip()[:160]
    if not pname:
        return JsonResponse({'error': 'მიუთითეთ პაციენტის გვარი და სახელი'}, status=400)
    pkey = str(body.get('c1_patient_key') or '').strip()
    ckey = str(body.get('c1_card_key') or '').strip()
    visit = EmrOutpatientVisit.objects.create(
        scheduled_at=_parse_doc_datetime(body.get('scheduled_at') or datetime.datetime.now().strftime('%Y-%m-%dT%H:%M')),
        visit_kind=str(body.get('visit_kind') or 'ანგიოქირურგის კონსულტაცია').strip()[:120],
        person_id=str(body.get('person_id') or '').strip()[:20],
        patient_name=pname,
        phone=str(body.get('phone') or '').strip()[:64],
        c1_patient_key=pkey if _GUID_RE.match(pkey) else '',
        c1_card_key=ckey if _GUID_RE.match(ckey) else '',
        doctor_name=(str(body.get('doctor_name') or '').strip() or _user_display(request.user))[:160],
        cabinet=str(body.get('cabinet') or '').strip()[:64],
        reason=str(body.get('reason') or '').strip()[:255],
        created_by=request.user,
    )
    return JsonResponse({'ok': True, 'uuid': str(visit.uuid)})


@never_cache
@login_required
@require_GET
def his_ehr_hub(request: HttpRequest) -> JsonResponse:
    client, _, _ = _client_or_error(request)
    return JsonResponse(get_ehr_and_sync_hub(client))


@never_cache
@login_required
@require_POST
def his_ehr_sync_batch(request: HttpRequest) -> JsonResponse:
    c1_u, c1_p, _ = _resolve_creds(request)
    return JsonResponse(run_batch_outbox_sync(user=request.user, c1_username=c1_u, c1_password=c1_p))
