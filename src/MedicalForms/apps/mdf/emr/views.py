"""Django views & JSON APIs for Stage II Clinical EMR authoring, signing, A4 print, and 1C sync."""
from __future__ import annotations

import json
import re
import uuid as uuid_mod
from datetime import datetime
from typing import Any

from django.contrib.auth.decorators import login_required
from django.db.models import Q
from django.http import Http404, HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from ..c1_bridge import _client_or_error, _resolve_creds
from ..c1_cda_rich import parse_clinical_xml
from ..c1_client import C1ODataError
from ..models.emr import EmrDocument, EmrDocumentRevision
from .autofill import build_smart_autofill
from .c1_catalogs import search_ncsp, search_ready_phrases
from .c1_writer import c1_write_config, sync_emr_document_to_1c
from .cda_builder import build_clinical_document_1c_xml
from .schemas import (
    CLINIC_OFFICIAL_NAME,
    DOCUMENT_SCHEMAS,
    normalize_structured_data,
    render_document_blocks_and_text,
    schemas_catalog_payload,
)

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def _user_display(user: Any) -> str:
    if not user or not getattr(user, 'is_authenticated', False):
        return ''
    full = (getattr(user, 'get_full_name', lambda: '')() or '').strip()
    return full or getattr(user, 'username', '')


def _clean_codes(items: Any, max_items: int = 25) -> list[dict[str, str]]:
    if not isinstance(items, list):
        return []
    out: list[dict[str, str]] = []
    for raw in items[:max_items]:
        if not isinstance(raw, dict):
            continue
        code = str(raw.get('code') or '').strip()[:32]
        name = str(raw.get('name') or '').strip()[:300]
        ref_key = str(raw.get('ref_key') or '').strip()[:36]
        role = str(raw.get('role') or '').strip()[:40]
        if code or name:
            out.append({'code': code, 'name': name, 'ref_key': ref_key, 'role': role})
    return out


def _parse_doc_datetime(val: Any) -> datetime:
    s = str(val or '').strip()
    if s:
        for fmt in ('%Y-%m-%dT%H:%M', '%Y-%m-%dT%H:%M:%S', '%Y-%m-%d %H:%M', '%Y-%m-%d'):
            try:
                dt = datetime.strptime(s[:19], fmt)
                return timezone.make_aware(dt) if timezone.is_naive(dt) else dt
            except ValueError:
                continue
    return timezone.now()


def serialize_tree_item(doc: EmrDocument) -> dict[str, Any]:
    """Serialize an `EmrDocument` as a row compatible with `/1c/`'s document folder tree."""
    author_name = doc.attending_doctor_name or _user_display(doc.author)
    return {
        'ref_key': f'local:{doc.uuid}',
        'local_uuid': str(doc.uuid),
        'is_local': True,
        'c1_meddoc_key': doc.c1_meddoc_key,
        'doc_type': doc.doc_type,
        'doc_type_label': doc.get_doc_type_display(),
        'number': f'EMR-{doc.id}',
        'date': timezone.localtime(doc.doc_date).strftime('%Y-%m-%dT%H:%M:%S'),
        'template_date': timezone.localtime(doc.doc_date).strftime('%Y-%m-%dT%H:%M:%S'),
        'posted': doc.status == EmrDocument.Status.SIGNED,
        'doc_status': 'Готов' if doc.status == EmrDocument.Status.SIGNED else 'НеГотов',
        'status': doc.status,
        'status_label': doc.get_status_display(),
        'sync_status': doc.sync_status,
        'sync_label': doc.get_sync_status_display(),
        'template_name': doc.title,
        'folder_name': doc.folder_name or '2. სამედიცინო დოკუმენტები',
        'author': author_name,
        'card_key': doc.c1_card_key,
        'card_number': doc.card_number,
        'revision_number': doc.revision_number,
        'print_url': reverse('emr-doc-print', kwargs={'doc_uuid': doc.uuid}),
    }


def list_local_docs_for_patient(
    *,
    patient_key: str = '',
    person_id: str = '',
    card_key: str = '',
) -> list[dict[str, Any]]:
    """Query non-cancelled local `EmrDocument` items matching a 1C patient or 11-digit personal ID."""
    q = Q()
    if patient_key and _GUID_RE.match(patient_key):
        q |= Q(c1_patient_key=patient_key)
    if person_id and len(person_id) == 11 and person_id.isdigit():
        q |= Q(person_id=person_id)
    if not q:
        return []
    qs = EmrDocument.objects.exclude(status=EmrDocument.Status.CANCELLED).filter(q).select_related('author', 'signed_by')
    if card_key and card_key != 'all' and _GUID_RE.match(card_key):
        qs = qs.filter(Q(c1_card_key=card_key) | Q(c1_card_key=''))
    return [serialize_tree_item(d) for d in qs.order_by('-doc_date', '-id')[:200]]


def _serialize_full_doc(doc: EmrDocument) -> dict[str, Any]:
    blocks, plain_text = render_document_blocks_and_text(
        doc.doc_type, doc.title, doc.structured_data, doc.icd10_codes, doc.ncsp_codes,
    )
    cda_xml = build_clinical_document_1c_xml(doc)
    parsed = parse_clinical_xml(cda_xml)
    revs = [
        {
            'revision_number': r.revision_number,
            'status': r.status,
            'action': r.action,
            'reason': r.reason,
            'changed_by': _user_display(r.changed_by),
            'changed_at': timezone.localtime(r.changed_at).strftime('%d.%m.%Y %H:%M'),
        }
        for r in doc.revisions.select_related('changed_by').all()[:20]
    ]
    logs = [
        {
            'mode': lg.mode,
            'ok': lg.ok,
            'http_status': lg.http_status,
            'detail': lg.detail,
            'created_at': timezone.localtime(lg.created_at).strftime('%d.%m.%Y %H:%M'),
        }
        for lg in doc.sync_logs.all()[:10]
    ]
    return {
        **serialize_tree_item(doc),
        'patient_name': doc.patient_name,
        'person_id': doc.person_id,
        'birth_date': doc.birth_date,
        'gender': doc.gender,
        'c1_patient_key': doc.c1_patient_key,
        'c1_card_key': doc.c1_card_key,
        'c1_template_key': doc.c1_template_key,
        'department_name': doc.department_name,
        'attending_doctor_name': doc.attending_doctor_name,
        'doc_date_input': timezone.localtime(doc.doc_date).strftime('%Y-%m-%dT%H:%M'),
        'icd10_codes': doc.icd10_codes or [],
        'ncsp_codes': doc.ncsp_codes or [],
        'structured_data': normalize_structured_data(doc.doc_type, doc.structured_data),
        'clean_blocks': blocks,
        'sheet_html': parsed.get('sheet_html', ''),
        'plain_text': plain_text,
        'signed_by': _user_display(doc.signed_by),
        'signed_at': timezone.localtime(doc.signed_at).strftime('%d.%m.%Y %H:%M') if doc.signed_at else '',
        'revisions': revs,
        'sync_logs': logs,
    }


def _record_revision(doc: EmrDocument, user: Any, action: str, reason: str = '') -> None:
    EmrDocumentRevision.objects.create(
        document=doc,
        revision_number=doc.revision_number,
        status=doc.status,
        action=action,
        structured_data=doc.structured_data,
        icd10_codes=doc.icd10_codes,
        ncsp_codes=doc.ncsp_codes,
        rendered_text=doc.rendered_text,
        reason=reason[:255],
        changed_by=user if getattr(user, 'is_authenticated', False) else None,
    )


@never_cache
@login_required
@require_GET
def emr_schemas_view(request: HttpRequest) -> JsonResponse:
    data = schemas_catalog_payload()
    data['write_config'] = c1_write_config()
    data['current_doctor'] = _user_display(request.user)
    return JsonResponse(data)


@never_cache
@login_required
@require_GET
def emr_local_docs_view(request: HttpRequest) -> JsonResponse:
    pkey = (request.GET.get('patient_key') or '').strip()
    pid = (request.GET.get('person_id') or '').strip()
    ckey = (request.GET.get('card_key') or '').strip()
    return JsonResponse({
        'items': list_local_docs_for_patient(patient_key=pkey, person_id=pid, card_key=ckey),
        'write_config': c1_write_config(),
    })


@never_cache
@login_required
@require_GET
def emr_ncsp_view(request: HttpRequest) -> JsonResponse:
    q = (request.GET.get('q') or '').strip()[:120]
    client, _, err = _client_or_error(request)
    if err or client is None:
        return JsonResponse({'items': []})
    try:
        return JsonResponse({'items': search_ncsp(client, q)})
    except C1ODataError:
        return JsonResponse({'items': []})


@never_cache
@login_required
@require_GET
def emr_phrases_view(request: HttpRequest) -> JsonResponse:
    q = (request.GET.get('q') or '').strip()[:120]
    tkey = (request.GET.get('template_key') or '').strip()[:36]
    client, _, err = _client_or_error(request)
    if err or client is None:
        return JsonResponse({'items': []})
    try:
        return JsonResponse({'items': search_ready_phrases(client, query=q, template_key=tkey)})
    except C1ODataError:
        return JsonResponse({'items': []})


@never_cache
@login_required
@require_GET
def emr_autofill_view(request: HttpRequest) -> JsonResponse:
    dtype = (request.GET.get('doc_type') or 'daily_note').strip()
    pkey = (request.GET.get('patient_key') or '').strip()
    ckey = (request.GET.get('card_key') or '').strip()
    pid = (request.GET.get('person_id') or '').strip()
    pname = (request.GET.get('patient_name') or '').strip()[:160]
    client, _, _ = _client_or_error(request)
    return JsonResponse(build_smart_autofill(
        client, doc_type=dtype, patient_key=pkey, card_key=ckey, person_id=pid, patient_name=pname,
    ))


def _load_json_body(request: HttpRequest) -> dict[str, Any] | None:
    try:
        data = json.loads(request.body.decode('utf-8') or '{}')
        return data if isinstance(data, dict) else None
    except (ValueError, UnicodeDecodeError):
        return None


def _apply_payload_to_doc(doc: EmrDocument, body: dict[str, Any], request: HttpRequest) -> None:
    dtype = str(body.get('doc_type') or doc.doc_type or 'daily_note').strip()
    if dtype not in DOCUMENT_SCHEMAS:
        dtype = 'daily_note'
    spec = DOCUMENT_SCHEMAS[dtype]
    doc.doc_type = dtype
    doc.title = (str(body.get('title') or '').strip() or spec['default_title'])[:200]
    doc.folder_name = (str(body.get('folder_name') or '').strip() or spec['folder_name'])[:160]
    doc.patient_name = (str(body.get('patient_name') or doc.patient_name or '').strip() or 'უცნობი პაციენტი')[:160]
    doc.person_id = str(body.get('person_id') if 'person_id' in body else doc.person_id).strip()[:20]
    doc.birth_date = str(body.get('birth_date') if 'birth_date' in body else doc.birth_date).strip()[:32]
    doc.gender = str(body.get('gender') if 'gender' in body else doc.gender).strip()[:24]
    doc.card_number = str(body.get('card_number') if 'card_number' in body else doc.card_number).strip()[:64]

    pkey = str(body.get('c1_patient_key') if 'c1_patient_key' in body else doc.c1_patient_key).strip()
    ckey = str(body.get('c1_card_key') if 'c1_card_key' in body else doc.c1_card_key).strip()
    tkey = str(body.get('c1_template_key') if 'c1_template_key' in body else doc.c1_template_key).strip()
    doc.c1_patient_key = pkey if _GUID_RE.match(pkey) else ''
    doc.c1_card_key = ckey if _GUID_RE.match(ckey) else ''
    doc.c1_template_key = tkey if _GUID_RE.match(tkey) else ''

    if body.get('doc_date'):
        doc.doc_date = _parse_doc_datetime(body.get('doc_date'))
    doc.department_name = str(body.get('department_name') if 'department_name' in body else doc.department_name).strip()[:160]
    doc.attending_doctor_name = (
        str(body.get('attending_doctor_name') if 'attending_doctor_name' in body else doc.attending_doctor_name).strip()
        or _user_display(request.user)
    )[:160]

    doc.icd10_codes = _clean_codes(body.get('icd10_codes', doc.icd10_codes))
    doc.ncsp_codes = _clean_codes(body.get('ncsp_codes', doc.ncsp_codes))
    doc.structured_data = normalize_structured_data(dtype, body.get('structured_data', doc.structured_data))
    _, plain = render_document_blocks_and_text(dtype, doc.title, doc.structured_data, doc.icd10_codes, doc.ncsp_codes)
    doc.rendered_text = plain


@never_cache
@login_required
@require_POST
def emr_doc_save(request: HttpRequest) -> JsonResponse:
    body = _load_json_body(request)
    if body is None:
        return JsonResponse({'error': 'არასწორი JSON მონაცემები'}, status=400)

    raw_uuid = str(body.get('uuid') or '').strip()
    is_new = not raw_uuid
    if is_new:
        pname = str(body.get('patient_name') or '').strip()
        if not pname:
            return JsonResponse({'error': 'მიუთითეთ პაციენტის სახელი და გვარი'}, status=400)
        doc = EmrDocument(author=request.user)
    else:
        try:
            parsed_u = uuid_mod.UUID(raw_uuid)
        except ValueError:
            return JsonResponse({'error': 'არასწორი დოკუმენტის იდენტიფიკატორი'}, status=400)
        doc = get_object_or_404(EmrDocument, uuid=parsed_u)
        if doc.status == EmrDocument.Status.SIGNED:
            return JsonResponse(
                {'error': 'დოკუმენტი უკვე დადასტურებულია — ჩასასწორებლად გახსენით ახალი რევიზია.'},
                status=409,
            )

    _apply_payload_to_doc(doc, body, request)
    doc.save()
    _record_revision(doc, request.user, 'create' if is_new else 'save', str(body.get('reason') or ''))
    return JsonResponse({'ok': True, 'document': _serialize_full_doc(doc)})


@never_cache
@login_required
@require_GET
def emr_doc_detail(request: HttpRequest, doc_uuid: uuid_mod.UUID) -> JsonResponse:
    doc = get_object_or_404(EmrDocument.objects.select_related('author', 'signed_by'), uuid=doc_uuid)
    return JsonResponse({'ok': True, 'document': _serialize_full_doc(doc)})


@never_cache
@login_required
@require_POST
def emr_doc_sign(request: HttpRequest, doc_uuid: uuid_mod.UUID) -> JsonResponse:
    doc = get_object_or_404(EmrDocument, uuid=doc_uuid)
    body = _load_json_body(request) or {}
    if doc.status != EmrDocument.Status.SIGNED and body.get('structured_data') is not None:
        _apply_payload_to_doc(doc, body, request)

    doc.status = EmrDocument.Status.SIGNED
    doc.signed_by = request.user
    doc.signed_at = timezone.now()
    doc.save()
    _record_revision(doc, request.user, 'sign', str(body.get('reason') or 'დოკუმენტის დადასტურება'))

    sync_res = None
    if body.get('sync_to_1c', True):
        c1_user, c1_pass, _ = _resolve_creds(request)
        sync_res = sync_emr_document_to_1c(doc, user=request.user, c1_username=c1_user, c1_password=c1_pass)
    return JsonResponse({'ok': True, 'document': _serialize_full_doc(doc), 'sync': sync_res})


@never_cache
@login_required
@require_POST
def emr_doc_reopen(request: HttpRequest, doc_uuid: uuid_mod.UUID) -> JsonResponse:
    doc = get_object_or_404(EmrDocument, uuid=doc_uuid)
    body = _load_json_body(request) or {}
    reason = str(body.get('reason') or 'ახალი რევიზიის გახსნა ჩასწორებისთვის').strip()
    doc.status = EmrDocument.Status.DRAFT
    doc.revision_number = doc.revision_number + 1
    if doc.sync_status == EmrDocument.SyncStatus.SYNCED:
        doc.sync_status = EmrDocument.SyncStatus.LOCAL_ONLY
    doc.save(update_fields=['status', 'revision_number', 'sync_status', 'updated_at'])
    _record_revision(doc, request.user, 'reopen', reason)
    return JsonResponse({'ok': True, 'document': _serialize_full_doc(doc)})


@never_cache
@login_required
@require_POST
def emr_doc_sync(request: HttpRequest, doc_uuid: uuid_mod.UUID) -> JsonResponse:
    doc = get_object_or_404(EmrDocument, uuid=doc_uuid)
    c1_user, c1_pass, _ = _resolve_creds(request)
    sync_res = sync_emr_document_to_1c(doc, user=request.user, c1_username=c1_user, c1_password=c1_pass)
    return JsonResponse({'ok': True, 'document': _serialize_full_doc(doc), 'sync': sync_res})


@never_cache
@login_required
@require_GET
def emr_doc_print(request: HttpRequest, doc_uuid: uuid_mod.UUID) -> HttpResponse:
    doc = get_object_or_404(EmrDocument.objects.select_related('author', 'signed_by'), uuid=doc_uuid)
    if doc.status == EmrDocument.Status.CANCELLED:
        raise Http404
    spec = DOCUMENT_SCHEMAS.get(doc.doc_type) or DOCUMENT_SCHEMAS['daily_note']
    data = normalize_structured_data(doc.doc_type, doc.structured_data)
    sections = [
        {'key': f['key'], 'label': f['label'], 'value': data.get(f['key'], ''), 'type': f['type']}
        for f in spec['fields']
        if (data.get(f['key']) or '').strip()
    ]
    doctor_name = doc.attending_doctor_name or _user_display(doc.signed_by) or _user_display(doc.author)
    return render(request, 'mdf/emr_print.html', {
        'clinic_name': CLINIC_OFFICIAL_NAME,
        'doc': doc,
        'spec': spec,
        'data': data,
        'sections': sections,
        'doctor_name': doctor_name,
        'is_form_100': doc.doc_type == EmrDocument.DocType.FORM_100,
        'is_operative': doc.doc_type == EmrDocument.DocType.OPERATIVE_REPORT,
    })
