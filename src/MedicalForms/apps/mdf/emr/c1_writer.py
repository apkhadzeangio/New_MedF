"""Strictly gated 1C write-back adapter (`C1_WRITE_ENABLED=False` by default).

Supports two write transports once hospital IT provides a dedicated 1C test database:
1. `http_service`: Clean JSON POST to a lightweight 1C `.cfe` HTTP-service (`/hs/medf/v1/meddoc`).
2. `odata`: Direct 1C Standard OData v3 POST/PATCH (`Catalog_CDAДокументы` + `Document_МедицинскийДокумент`
   + `InformationRegister_СтатусыМедицинскихДокументов`).

Never logs patient PII. When `C1_WRITE_ENABLED` is False, zero network calls are made.
"""
from __future__ import annotations

import base64
import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from django.conf import settings
from django.utils import timezone

from ..models.emr import EmrDocument, EmrSyncLog
from .cda_builder import build_clinical_document_1c_xml, encode_cda_base64_wrapper

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
_ZERO_GUID = '00000000-0000-0000-0000-000000000000'
_WRITE_TIMEOUT_S = 10


def c1_write_config() -> dict[str, Any]:
    """Return current 1C write-back configuration state."""
    enabled = bool(getattr(settings, 'C1_WRITE_ENABLED', False))
    mode = str(getattr(settings, 'C1_WRITE_MODE', 'off') or 'off').strip().lower()
    if mode not in ('http_service', 'odata'):
        mode = 'off'
    return {
        'enabled': enabled and mode != 'off',
        'mode': mode if enabled else 'off',
        'http_service_url': str(getattr(settings, 'C1_HTTP_SERVICE_URL', '') or '').strip(),
        'odata_url': str(getattr(settings, 'C1_ODATA_URL', '') or '').strip().rstrip('/'),
    }


def _valid_guid(val: str | None) -> str:
    s = (val or '').strip()
    return s if (_GUID_RE.match(s) and s != _ZERO_GUID) else ''


def _auth_header(username: str, password: str) -> str:
    raw = f'{username}:{password}'.encode('utf-8')
    return 'Basic ' + base64.b64encode(raw).decode('ascii')


def _send_json_request(
    url: str,
    method: str,
    payload: dict[str, Any],
    username: str,
    password: str,
) -> tuple[int, dict[str, Any]]:
    body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'MedicalForms-1C-EMR-Writer/2.0',
    }
    if username:
        headers['Authorization'] = _auth_header(username, password)
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=_WRITE_TIMEOUT_S) as resp:  # noqa: S310
            status = int(getattr(resp, 'status', 200))
            raw = resp.read().decode('utf-8', errors='replace')
            return status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as exc:
        return int(exc.code), {'error_code': f'HTTP {exc.code}'}
    except (urllib.error.URLError, TimeoutError, OSError):
        return 0, {'error_code': 'NETWORK_ERROR'}


def build_http_service_payload(doc: EmrDocument) -> dict[str, Any]:
    """Build JSON payload for the 1C `.cfe` HTTP-service (`/hs/medf/v1/meddoc`)."""
    cda_xml = build_clinical_document_1c_xml(doc)
    return {
        'uuid': str(doc.uuid),
        'doc_type': doc.doc_type,
        'status': 'Готов' if doc.status == EmrDocument.Status.SIGNED else 'НеГотов',
        'posted': doc.status == EmrDocument.Status.SIGNED,
        'patient_key': _valid_guid(doc.c1_patient_key),
        'card_key': _valid_guid(doc.c1_card_key),
        'template_key': _valid_guid(doc.c1_template_key),
        'existing_meddoc_key': _valid_guid(doc.c1_meddoc_key),
        'existing_cda_key': _valid_guid(doc.c1_cda_key),
        'title': doc.title,
        'doc_date': doc.doc_date.strftime('%Y-%m-%dT%H:%M:%S'),
        'department_name': doc.department_name,
        'attending_doctor_name': doc.attending_doctor_name,
        'icd10_codes': doc.icd10_codes or [],
        'ncsp_codes': doc.ncsp_codes or [],
        'structured_data': doc.structured_data or {},
        'cda_xml': cda_xml,
        'cda_base64': encode_cda_base64_wrapper(cda_xml),
    }


def build_odata_payloads(doc: EmrDocument) -> dict[str, dict[str, Any]]:
    """Build 1C Standard OData v3 write payloads (`Catalog_CDAДокументы` + `Document_МедицинскийДокумент`)."""
    cda_xml = build_clinical_document_1c_xml(doc)
    cda_b64 = encode_cda_base64_wrapper(cda_xml)
    iso_dt = doc.doc_date.strftime('%Y-%m-%dT%H:%M:%S')

    cda_payload: dict[str, Any] = {
        'Description': f'{doc.title[:110]} ({doc.doc_date:%d.%m.%Y})',
        'ТелоДокумента_Base64Data': cda_b64,
        'ТелоДокумента_Type': 'application/octet-stream',
    }
    meddoc_payload: dict[str, Any] = {
        'Date': iso_dt,
        'Posted': doc.status == EmrDocument.Status.SIGNED,
        'Пациент_Key': _valid_guid(doc.c1_patient_key) or _ZERO_GUID,
        'МедицинскаяКарта_Key': _valid_guid(doc.c1_card_key) or _ZERO_GUID,
        'бит_ДатаСоздания': iso_dt,
        'бит_ДатаВШаблоне': iso_dt,
        'бит_Примечание': f'ramaz.ge EMR #{str(doc.uuid)[:8]} · {doc.title[:100]}',
    }
    if _valid_guid(doc.c1_template_key):
        meddoc_payload['ШаблонМедицинскогоДокумента_Key'] = _valid_guid(doc.c1_template_key)

    icd_rows = [
        {'LineNumber': idx, 'ICD10_Key': _valid_guid(it.get('ref_key'))}
        for idx, it in enumerate(doc.icd10_codes or [], start=1)
        if isinstance(it, dict) and _valid_guid(it.get('ref_key'))
    ]
    if icd_rows:
        meddoc_payload['бит_Диагнозы'] = icd_rows

    status_payload: dict[str, Any] = {
        'УслугиНеВыполнены': False,
        'СтатусТелаДокумента': 'Готов' if doc.status == EmrDocument.Status.SIGNED else 'НеГотов',
    }
    return {'cda': cda_payload, 'meddoc': meddoc_payload, 'status': status_payload}


def _sync_via_http_service(
    doc: EmrDocument,
    service_url: str,
    username: str,
    password: str,
) -> tuple[bool, int, str, str, str]:
    if not service_url:
        return False, 0, '', '', 'C1_HTTP_SERVICE_URL არ არის მითითებული'
    status, data = _send_json_request(service_url, 'POST', build_http_service_payload(doc), username, password)
    if 200 <= status < 300 and data.get('ok', True):
        mkey = _valid_guid(str(data.get('meddoc_key') or data.get('Ref_Key') or '')) or doc.c1_meddoc_key
        ckey = _valid_guid(str(data.get('cda_key') or '')) or doc.c1_cda_key
        return True, status, mkey, ckey, 'სინქრონიზებულია 1C HTTP-სერვისით'
    return False, status, '', '', f"1C HTTP-სერვისის შეცდომა ({data.get('error_code') or status})"


def _sync_via_odata(
    doc: EmrDocument,
    odata_base: str,
    username: str,
    password: str,
) -> tuple[bool, int, str, str, str]:
    if not odata_base:
        return False, 0, '', '', 'C1_ODATA_URL არ არის მითითებული'
    if not _valid_guid(doc.c1_patient_key):
        return False, 0, '', '', '1C პაციენტის გასაღები (c1_patient_key) არ არის მიბმული'

    payloads = build_odata_payloads(doc)
    cda_key = _valid_guid(doc.c1_cda_key)
    if cda_key:
        cda_url = f"{odata_base}/Catalog_CDAДокументы(guid'{cda_key}')?$format=json"
        st1, d1 = _send_json_request(cda_url, 'PATCH', payloads['cda'], username, password)
    else:
        cda_url = f"{odata_base}/{urllib.parse.quote('Catalog_CDAДокументы')}?$format=json"
        st1, d1 = _send_json_request(cda_url, 'POST', payloads['cda'], username, password)
        cda_key = _valid_guid(str(d1.get('Ref_Key') or ''))
    if not (200 <= st1 < 300) or not cda_key:
        return False, st1, '', '', f'Catalog_CDAДокументы ჩაწერა ვერ მოხერხდა (HTTP {st1})'

    med_body = dict(payloads['meddoc'], CDAДокумент_Key=cda_key)
    med_key = _valid_guid(doc.c1_meddoc_key)
    if med_key:
        med_url = f"{odata_base}/{urllib.parse.quote('Document_МедицинскийДокумент')}(guid'{med_key}')?$format=json"
        st2, d2 = _send_json_request(med_url, 'PATCH', med_body, username, password)
    else:
        med_url = f"{odata_base}/{urllib.parse.quote('Document_МедицинскийДокумент')}?$format=json"
        st2, d2 = _send_json_request(med_url, 'POST', med_body, username, password)
        med_key = _valid_guid(str(d2.get('Ref_Key') or ''))
    if not (200 <= st2 < 300) or not med_key:
        return False, st2, '', cda_key, f'Document_МедицинскийДокумент ჩაწერა ვერ მოხერხდა (HTTP {st2})'

    st_body = dict(payloads['status'], МедицинскийДокумент_Key=med_key)
    st_url = f"{odata_base}/{urllib.parse.quote('InformationRegister_СтатусыМедицинскихДокументов')}?$format=json"
    _send_json_request(st_url, 'POST', st_body, username, password)
    return True, st2, med_key, cda_key, 'სინქრონიზებულია 1C OData-თი'


def sync_emr_document_to_1c(
    doc: EmrDocument,
    *,
    user: Any = None,
    c1_username: str = '',
    c1_password: str = '',
) -> dict[str, Any]:
    """Attempt 1C sync if `C1_WRITE_ENABLED=True`, otherwise safely queue locally."""
    cfg = c1_write_config()
    if not cfg['enabled']:
        if doc.status == EmrDocument.Status.SIGNED and doc.sync_status != EmrDocument.SyncStatus.SYNCED:
            doc.sync_status = EmrDocument.SyncStatus.QUEUED
            doc.save(update_fields=['sync_status', 'updated_at'])
        msg = '1C-ში ჩაწერა გამორთულია (C1_WRITE_ENABLED=0) — დოკუმენტი შენახულია ლოკალურად სინქრონიზაციის რიგში.'
        EmrSyncLog.objects.create(document=doc, mode='off', ok=False, http_status=0, detail=msg[:255], triggered_by=user)
        return {'ok': False, 'queued': True, 'sync_status': doc.sync_status, 'message': msg}

    eff_user = c1_username or str(getattr(settings, 'C1_ODATA_USER', '') or '')
    eff_pass = c1_password or str(getattr(settings, 'C1_ODATA_PASSWORD', '') or '')

    if cfg['mode'] == 'http_service':
        ok, code, mkey, ckey, detail = _sync_via_http_service(doc, cfg['http_service_url'], eff_user, eff_pass)
    else:
        ok, code, mkey, ckey, detail = _sync_via_odata(doc, cfg['odata_url'], eff_user, eff_pass)

    if ok:
        doc.c1_meddoc_key = mkey or doc.c1_meddoc_key
        doc.c1_cda_key = ckey or doc.c1_cda_key
        doc.sync_status = EmrDocument.SyncStatus.SYNCED
        doc.synced_at = timezone.now()
        doc.save(update_fields=['c1_meddoc_key', 'c1_cda_key', 'sync_status', 'synced_at', 'updated_at'])
    else:
        doc.sync_status = EmrDocument.SyncStatus.SYNC_ERROR
        doc.save(update_fields=['sync_status', 'updated_at'])

    EmrSyncLog.objects.create(
        document=doc,
        mode=cfg['mode'],
        ok=ok,
        http_status=code,
        c1_meddoc_key=doc.c1_meddoc_key,
        c1_cda_key=doc.c1_cda_key,
        detail=detail[:255],
        triggered_by=user,
    )
    return {
        'ok': ok,
        'queued': False,
        'sync_status': doc.sync_status,
        'c1_meddoc_key': doc.c1_meddoc_key,
        'message': detail,
    }
