"""Stage IV Surgical Operations Journal, Outpatient Queue, MoH EHR (066/u) Audit & 1C Sync Outbox Hub."""
from __future__ import annotations

import datetime
from typing import Any

from django.urls import reverse
from django.utils import timezone

from ..c1_client import C1ODataError, C1ReadOnlyClient
from ..models import CaseProcedure
from ..models.emr import EmrDocument
from ..models.emr_hospital import EmrAdmissionMovement, EmrOutpatientVisit, EmrPatientRegistry
from ..models.emr_orders import EmrServiceOrder
from . import c1_fetch_all, clean_c1_str as _clean_str
from .c1_writer import c1_write_config, sync_emr_document_to_1c
from .orders_service import sync_service_order_to_1c


def _fetch_c1_operations(client: C1ReadOnlyClient | None, days: int = 60) -> list[dict[str, Any]]:
    if client is None:
        return []
    since = (datetime.datetime.now() - datetime.timedelta(days=days)).strftime('%Y-%m-%dT00:00:00')
    try:
        rows = c1_fetch_all(
            client,
            'InformationRegister_ЖурналОпераций',
            {
                '$select': 'Period,Пациент_Key,МедицинскаяКарта_Key,Операция_Key,Хирург_Key,Анестезия',
                '$filter': f"Period ge datetime'{since}'",
            },
            page_size=200,
            max_pages=2,
            timeout=15,
        )
    except C1ODataError:
        return []
    if not rows:
        return []
    op_keys = [_clean_str(r.get('Операция_Key')) for r in rows if _clean_str(r.get('Операция_Key'))]
    pat_keys = [_clean_str(r.get('Пациент_Key')) for r in rows if _clean_str(r.get('Пациент_Key'))]
    doc_keys = [_clean_str(r.get('Хирург_Key')) for r in rows if _clean_str(r.get('Хирург_Key'))]
    op_map = client.fetch_names_by_keys('Catalog_ОперативныеВмешательства', op_keys) if op_keys else {}
    pat_map = client.fetch_names_by_keys('Catalog_Картотека', pat_keys) if pat_keys else {}
    doc_map = client.fetch_names_by_keys('Catalog_Сотрудники', doc_keys) if doc_keys else {}
    return [
        {
            'source': '1C ჟურნალი',
            'date': _clean_str(r.get('Period')),
            'patient_name': pat_map.get(_clean_str(r.get('Пациент_Key')), '1C პაციენტი'),
            'patient_key': _clean_str(r.get('Пациент_Key')),
            'card_key': _clean_str(r.get('МедицинскаяКарта_Key')),
            'operation_name': op_map.get(_clean_str(r.get('Операция_Key')), 'ქირურგიული ოპერაცია'),
            'ncsp_codes': [],
            'surgeon': doc_map.get(_clean_str(r.get('Хирург_Key')), ''),
            'anesthesia': _clean_str(r.get('Анестезия')),
            'print_url': '',
        }
        for r in rows
    ]


def get_operations_journal(client: C1ReadOnlyClient | None, query: str = '') -> dict[str, Any]:
    """Return unified surgical & endovascular operations log across EMR protocols, CathLab, and 1C."""
    items: list[dict[str, Any]] = []
    op_docs = EmrDocument.objects.exclude(status=EmrDocument.Status.CANCELLED).filter(
        doc_type=EmrDocument.DocType.OPERATIVE_REPORT,
    ).order_by('-doc_date', '-id')[:150]
    for d in op_docs:
        sd = d.structured_data or {}
        items.append({
            'source': 'ramaz.ge ოქმი',
            'local_uuid': str(d.uuid),
            'date': timezone.localtime(d.doc_date).strftime('%Y-%m-%dT%H:%M:%S'),
            'patient_name': d.patient_name,
            'patient_key': d.c1_patient_key,
            'card_key': d.c1_card_key,
            'card_number': d.card_number,
            'operation_name': sd.get('operation_name') or d.title,
            'ncsp_codes': [c.get('code', '') for c in (d.ncsp_codes or []) if isinstance(c, dict) and c.get('code')],
            'surgeon': sd.get('surgeon') or d.attending_doctor_name,
            'anesthesia': sd.get('anesthesia') or '',
            'complications': sd.get('complications') or '',
            'status_label': d.get_status_display(),
            'print_url': reverse('emr-doc-print', kwargs={'doc_uuid': d.uuid}),
        })

    for cp in CaseProcedure.objects.select_related('case', 'operator').order_by('-performed_on', '-id')[:100]:
        devs = ', '.join(
            ' '.join(str(x.get(k) or '') for k in ('kind', 'segment', 'size')).strip()
            for x in (cp.devices or []) if isinstance(x, dict)
        )
        items.append({
            'source': 'კათლაბი (Case)',
            'date': cp.performed_on.isoformat() if cp.performed_on else '',
            'patient_name': cp.case.patient_name,
            'patient_key': '',
            'card_key': '',
            'card_number': '',
            'operation_name': f'ენდოვასკულური ინტერვენცია ({cp.get_side_display()})' + (f' — {devs}' if devs else ''),
            'ncsp_codes': [],
            'surgeon': (cp.operator.get_full_name() or cp.operator.username) if cp.operator else '',
            'anesthesia': 'ადგილობრივი',
            'complications': '',
            'status_label': 'ჩატარებულია',
            'print_url': '',
        })

    items.extend(_fetch_c1_operations(client))
    q = (query or '').strip().lower()
    if q:
        items = [
            it for it in items
            if q in ' '.join([
                it.get('patient_name', ''),
                it.get('operation_name', ''),
                it.get('surgeon', ''),
                ' '.join(it.get('ncsp_codes') or []),
            ]).lower()
        ]
    items.sort(key=lambda x: str(x.get('date') or ''), reverse=True)
    return {'total': len(items), 'items': items[:200]}


def get_outpatient_queue(client: C1ReadOnlyClient | None, date_str: str = '') -> dict[str, Any]:
    """Return outpatient / polyclinic visits for `date_str` (defaults to today)."""
    try:
        day = datetime.date.fromisoformat(date_str[:10]) if date_str else timezone.localdate()
    except ValueError:
        day = timezone.localdate()

    visits = EmrOutpatientVisit.objects.filter(scheduled_at__date=day).order_by('scheduled_at', 'id')
    local_rows = [
        {
            'uuid': str(v.uuid),
            'is_local': True,
            'time': timezone.localtime(v.scheduled_at).strftime('%H:%M'),
            'scheduled_at': timezone.localtime(v.scheduled_at).strftime('%Y-%m-%dT%H:%M'),
            'visit_kind': v.visit_kind,
            'status': v.status,
            'status_label': v.get_status_display(),
            'patient_name': v.patient_name,
            'person_id': v.person_id,
            'phone': v.phone,
            'patient_key': v.c1_patient_key,
            'card_key': v.c1_card_key,
            'doctor_name': v.doctor_name,
            'cabinet': v.cabinet,
            'reason': v.reason,
        }
        for v in visits
    ]
    c1_rows: list[dict[str, Any]] = []
    if client is not None:
        d_start = f'{day.isoformat()}T00:00:00'
        d_end = f'{day.isoformat()}T23:59:59'
        try:
            raw = c1_fetch_all(
                client,
                'Document_ТалонАмбулаторногоПациента',
                {
                    '$select': 'Ref_Key,Number,Date,Posted,Специалист_Key,МестоОбслуживания',
                    '$filter': f"DeletionMark eq false and Date ge datetime'{d_start}' and Date le datetime'{d_end}'",
                },
                page_size=100,
                max_pages=2,
                timeout=10,
            )
            sp_keys = [_clean_str(r.get('Специалист_Key')) for r in raw if _clean_str(r.get('Специалист_Key'))]
            sp_map = client.fetch_names_by_keys('Catalog_Сотрудники', sp_keys) if sp_keys else {}
            for r in raw:
                dt = _clean_str(r.get('Date'))
                c1_rows.append({
                    'uuid': '',
                    'is_local': False,
                    'time': dt[11:16] if len(dt) >= 16 else '',
                    'scheduled_at': dt,
                    'visit_kind': f"1C ტალონი № {_clean_str(r.get('Number'))}",
                    'status': 'completed' if r.get('Posted') else 'scheduled',
                    'status_label': 'დასრულდა (1C)' if r.get('Posted') else 'ჩაწერილია (1C)',
                    'patient_name': '1C ამბულატორიული ვიზიტი',
                    'person_id': '',
                    'phone': '',
                    'patient_key': '',
                    'card_key': '',
                    'doctor_name': sp_map.get(_clean_str(r.get('Специалист_Key')), ''),
                    'cabinet': _clean_str(r.get('МестоОбслуживания')),
                    'reason': '',
                })
        except C1ODataError:
            pass

    return {'date': day.isoformat(), 'items': local_rows + c1_rows}


def validate_form066_completeness(doc: EmrDocument) -> list[str]:
    """Validate Georgian Ministry of Health EHR (`066/უ` / `IV-100/ა`) mandatory fields before submission."""
    issues: list[str] = []
    if not (doc.person_id and len(doc.person_id) == 11 and doc.person_id.isdigit()):
        issues.append('აკლია 11-ნიშნა პირადი ნომერი')
    if not doc.icd10_codes:
        issues.append('არ არის მითითებული ICD-10 კოდი')
    sd = doc.structured_data or {}
    if doc.doc_type == EmrDocument.DocType.FORM_066:
        if not str(sd.get('admission_date') or '').strip():
            issues.append('აკლია შემოსვლის თარიღი')
        if not str(sd.get('clinical_final_diagnosis') or '').strip():
            issues.append('აკლია კლინიკური დასკვნითი დიაგნოზი')
    elif doc.doc_type == EmrDocument.DocType.FORM_100:
        if not str(sd.get('final_diagnosis') or '').strip():
            issues.append('აკლია მე-8 პუნქტი (დასკვნითი დიაგნოზი)')
        if not str(sd.get('recommendations') or '').strip():
            issues.append('აკლია მე-16 პუნქტი (რეკომენდაციები)')
    return issues


def _fetch_c1_moh_exchange_log(client: C1ReadOnlyClient | None) -> list[dict[str, Any]]:
    if client is None:
        return []
    try:
        rows = c1_fetch_all(
            client,
            'InformationRegister_бит_ИсторияОбменаМинздрав',
            {'$select': 'Period,EHRID,УспешнаяОтправка,ОтветСодержитОшибки,ТекстОшибки', '$top': '30'},
            page_size=30,
            max_pages=1,
            timeout=10,
        )
    except C1ODataError:
        return []
    out = [
        {
            'period': _clean_str(r.get('Period')),
            'ehrid': _clean_str(r.get('EHRID')),
            'ok': bool(r.get('УспешнаяОтправка')) and not bool(r.get('ОтветСодержитОшибки')),
            'error_text': _clean_str(r.get('ТекстОшибки'))[:200],
        }
        for r in rows
    ]
    out.sort(key=lambda x: x['period'], reverse=True)
    return out[:25]


def get_ehr_and_sync_hub(client: C1ReadOnlyClient | None) -> dict[str, Any]:
    """Return MoH EHR readiness audit + unified 1C hybrid Sync Outbox queue."""
    ehr_docs = EmrDocument.objects.exclude(status=EmrDocument.Status.CANCELLED).filter(
        doc_type__in=[EmrDocument.DocType.FORM_066, EmrDocument.DocType.FORM_100],
    ).order_by('-doc_date', '-id')[:60]
    ehr_checks = []
    for d in ehr_docs:
        missing = validate_form066_completeness(d)
        ehr_checks.append({
            'uuid': str(d.uuid),
            'doc_type_label': d.get_doc_type_display(),
            'patient_name': d.patient_name,
            'person_id': d.person_id,
            'card_number': d.card_number,
            'status_label': d.get_status_display(),
            'ready_for_moh': len(missing) == 0 and d.status == EmrDocument.Status.SIGNED,
            'issues': missing,
            'print_url': reverse('emr-doc-print', kwargs={'doc_uuid': d.uuid}),
        })

    pending_docs = EmrDocument.objects.filter(
        status=EmrDocument.Status.SIGNED,
        sync_status__in=['local_only', 'queued', 'sync_error'],
    ).count()
    pending_orders = EmrServiceOrder.objects.exclude(status=EmrServiceOrder.Status.CANCELLED).filter(
        sync_status__in=['local_only', 'queued', 'sync_error'],
    ).count()
    pending_adt = EmrAdmissionMovement.objects.filter(sync_status__in=['local_only', 'queued', 'sync_error']).count()
    pending_patients = EmrPatientRegistry.objects.filter(sync_status__in=['local_only', 'queued', 'sync_error']).count()

    queue_preview = [
        {
            'kind': 'დოკუმენტი',
            'uuid': str(d.uuid),
            'title': f'{d.title} — {d.patient_name}',
            'date': timezone.localtime(d.doc_date).strftime('%d.%m.%Y %H:%M'),
            'sync_status': d.get_sync_status_display(),
        }
        for d in EmrDocument.objects.filter(
            status=EmrDocument.Status.SIGNED,
            sync_status__in=['local_only', 'queued', 'sync_error'],
        ).order_by('-doc_date')[:25]
    ] + [
        {
            'kind': 'შეკვეთა / TerraLab',
            'uuid': str(o.uuid),
            'title': f'{o.get_order_kind_display()} ({o.barcode or "—"}) — {o.patient_name}',
            'date': timezone.localtime(o.ordered_at).strftime('%d.%m.%Y %H:%M'),
            'sync_status': o.get_sync_status_display(),
        }
        for o in EmrServiceOrder.objects.exclude(status=EmrServiceOrder.Status.CANCELLED).filter(
            sync_status__in=['local_only', 'queued', 'sync_error'],
        ).order_by('-ordered_at')[:25]
    ]

    return {
        'write_config': c1_write_config(),
        'counts': {
            'documents': pending_docs,
            'orders': pending_orders,
            'adt_movements': pending_adt,
            'patients': pending_patients,
            'total_pending': pending_docs + pending_orders + pending_adt + pending_patients,
        },
        'queue_items': queue_preview,
        'ehr_audit': ehr_checks,
        'moh_c1_log': _fetch_c1_moh_exchange_log(client),
    }


def run_batch_outbox_sync(user: Any = None, c1_username: str = '', c1_password: str = '') -> dict[str, Any]:
    """Process up to 20 signed documents & orders in the outbox (queues safely if `C1_WRITE_ENABLED=False`)."""
    docs = list(EmrDocument.objects.filter(
        status=EmrDocument.Status.SIGNED,
        sync_status__in=['local_only', 'queued', 'sync_error'],
    ).order_by('id')[:10])
    orders = list(EmrServiceOrder.objects.exclude(status=EmrServiceOrder.Status.CANCELLED).filter(
        sync_status__in=['local_only', 'queued', 'sync_error'],
    ).order_by('id')[:10])

    synced = queued = errors = 0
    for d in docs:
        r = sync_emr_document_to_1c(d, user=user, c1_username=c1_username, c1_password=c1_password)
        if r.get('ok'):
            synced += 1
        elif r.get('queued'):
            queued += 1
        else:
            errors += 1
    for o in orders:
        r = sync_service_order_to_1c(o, c1_username=c1_username, c1_password=c1_password)
        if r.get('ok'):
            synced += 1
        elif r.get('queued'):
            queued += 1
        else:
            errors += 1
    return {
        'processed': len(docs) + len(orders),
        'synced': synced,
        'queued': queued,
        'errors': errors,
        'write_enabled': c1_write_config()['enabled'],
    }
