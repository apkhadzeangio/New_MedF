"""Stage II-B Service/Lab (TerraLab) Orders & Inpatient Medication Sheet (MAR / ЛВН) service."""
from __future__ import annotations

import re
import uuid as uuid_mod
from typing import Any

from django.core.cache import cache
from django.db.models import Q
from django.utils import timezone

from ..c1_client import C1ODataError, C1ReadOnlyClient
from ..models.emr_orders import EmrInpatientMedOrder, EmrServiceOrder
from . import c1_fetch_all, clean_c1_str as _clean_str
from .c1_writer import _send_json_request, c1_write_config

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
_ZERO_GUID = '00000000-0000-0000-0000-000000000000'

CLINICAL_ORDER_SETS: list[dict[str, Any]] = [
    {
        'id': 'preop_vascular',
        'label': 'წინასაოპერაციო სტანდარტული პაკეტი (სისხლძარღვთა)',
        'order_kind': 'lab',
        'send_to_terralab': True,
        'items': [
            {'code': 'BL.6', 'name': 'სისხლის საერთო ანალიზი (CBC)', 'specimen': 'EDTA სისხლი'},
            {'code': 'CG.7', 'name': 'კოაგულოგრამა (PT, INR, APTT, ფიბრინოგენი)', 'specimen': 'ციტრატული პლაზმა'},
            {'code': 'BL.7.9', 'name': 'კრეატინინი სისხლში', 'specimen': 'შრატი'},
            {'code': 'BL.7.1', 'name': 'გლუკოზა სისხლში', 'specimen': 'შრატი'},
            {'code': 'BL.11', 'name': 'ელექტროლიტები (K+, Na+, Ca++)', 'specimen': 'შრატი'},
            {'code': 'IM.1', 'name': 'სისხლის ჯგუფი და რეზუს-ფაქტორი (ABO/Rh)', 'specimen': 'EDTA სისხლი'},
            {'code': 'INF.4', 'name': 'სწრაფი ტესტები: HBsAg, Anti-HCV, HIV, RW', 'specimen': 'შრატი'},
        ],
    },
    {
        'id': 'postop_control',
        'label': 'პოსტოპერაციული კონტროლი (I დღე)',
        'order_kind': 'lab',
        'send_to_terralab': True,
        'items': [
            {'code': 'BL.6', 'name': 'სისხლის საერთო ანალიზი (CBC)', 'specimen': 'EDTA სისხლი'},
            {'code': 'CG.2', 'name': 'პროთრომბინი / INR / APTT', 'specimen': 'ციტრატული პლაზმა'},
            {'code': 'BL.7.9', 'name': 'კრეატინინი სისხლში', 'specimen': 'შრატი'},
            {'code': 'BL.11', 'name': 'ელექტროლიტები (K+, Na+)', 'specimen': 'შრატი'},
        ],
    },
    {
        'id': 'cathlab_control',
        'label': 'კათლაბის / ანგიოპლასტიკის შემდგომი კონტროლი',
        'order_kind': 'lab',
        'send_to_terralab': True,
        'items': [
            {'code': 'BL.6', 'name': 'სისხლის საერთო ანალიზი (CBC)', 'specimen': 'EDTA სისხლი'},
            {'code': 'BL.7.9', 'name': 'კრეატინინი (კონტრასტ-ნეფროპათიის კონტროლი)', 'specimen': 'შრატი'},
        ],
    },
    {
        'id': 'vascular_imaging',
        'label': 'სისხლძარღვთა ინსტრუმენტული კვლევები',
        'order_kind': 'imaging',
        'send_to_terralab': False,
        'items': [
            {'code': 'DUP.1', 'name': 'კიდურების მაგისტრალური სისხლძარღვების დუპლექს-სკანირება', 'specimen': ''},
            {'code': 'ECHO.1', 'name': 'ტრანსთორაკალური ექოკარდიოსკოპია', 'specimen': ''},
            {'code': 'ECG.1', 'name': 'ელექტროკარდიოგრაფია (12 განხრა)', 'specimen': ''},
        ],
    },
]

VASCULAR_DRUG_PRESETS: list[dict[str, str]] = [
    {'drug_name': 'ჰეპარინი ნატრიუმი', 'dose': '5000 სე', 'route': 's/c', 'frequency': '3x დღეში', 'instructions': 'APTT კონტროლით'},
    {'drug_name': 'ენოქსაპარინი (კლექსანი)', 'dose': '0.4 მლ (4000 anti-Xa)', 'route': 's/c', 'frequency': '1x დღეში', 'instructions': 'თრომბოპროფილაქტიკა'},
    {'drug_name': 'აცეტილსალიცილის მჟავა (კარდიომაგნილი)', 'dose': '100 მგ', 'route': 'p/o', 'frequency': '1x დღეში', 'instructions': 'ჭამის შემდეგ'},
    {'drug_name': 'კლოპიდოგრელი', 'dose': '75 მგ', 'route': 'p/o', 'frequency': '1x დღეში', 'instructions': 'დილით'},
    {'drug_name': 'ატორვასტატინი', 'dose': '40 მგ', 'route': 'p/o', 'frequency': 'საღამოს', 'instructions': 'ლიპიდური პროფილის კონტროლით'},
    {'drug_name': 'რივაროქსაბანი (ქსარელტო)', 'dose': '2.5 მგ', 'route': 'p/o', 'frequency': '2x დღეში', 'instructions': 'ასპირინთან კომბინაციაში'},
    {'drug_name': 'ცეფაზოლინი', 'dose': '1.0 გ', 'route': 'i/v', 'frequency': '3x დღეში', 'instructions': 'პერიოპერაციული პროფილაქტიკა'},
    {'drug_name': 'პანტოპრაზოლი', 'dose': '40 მგ', 'route': 'i/v', 'frequency': '1x დღეში', 'instructions': 'დილით უზმოზე'},
]


def generate_terralab_barcode(order_id: int) -> str:
    """Generate deterministic clinic/TerraLab specimen barcode `TL-YYMMDD-NNNN`."""
    stamp = timezone.localtime(timezone.now()).strftime('%y%m%d')
    return f'TL-{stamp}-{order_id:04d}'


def _load_nomenclature_catalog(client: C1ReadOnlyClient) -> list[dict[str, str]]:
    ck = f'c1_emr_nomen_v1:{client.base_url}'
    cached = cache.get(ck)
    if cached is not None:
        return cached
    rows = c1_fetch_all(
        client,
        'Catalog_Номенклатура',
        {
            '$select': 'Ref_Key,Code,Description,IsFolder,DeletionMark',
            '$filter': 'DeletionMark eq false and IsFolder eq false',
        },
        page_size=1000,
        max_pages=15,
        timeout=20,
    )
    items = [
        {
            'nomenclature_key': _clean_str(r.get('Ref_Key')),
            'code': _clean_str(r.get('Code')),
            'name': _clean_str(r.get('Description')),
        }
        for r in rows if _clean_str(r.get('Description'))
    ]
    cache.set(ck, items, 1800)
    return items


def search_medical_services(client: C1ReadOnlyClient | None, query: str = '', limit: int = 35) -> list[dict[str, str]]:
    """Search medical/lab services across built-in items and 1C `Catalog_Номенклатура`."""
    q = (query or '').strip().lower()
    builtin: list[dict[str, str]] = []
    seen: set[str] = set()
    for oset in CLINICAL_ORDER_SETS:
        for it in oset['items']:
            key = it['name'].lower()
            if key not in seen and (not q or q in key or q in it['code'].lower()):
                seen.add(key)
                builtin.append({'nomenclature_key': '', 'code': it['code'], 'name': it['name'], 'specimen': it.get('specimen', '')})

    if client is None:
        return builtin[:limit]
    try:
        c1_items = _load_nomenclature_catalog(client)
    except C1ODataError:
        return builtin[:limit]

    out = list(builtin)
    for it in c1_items:
        if len(out) >= limit:
            break
        if q and q not in it['name'].lower() and q not in it['code'].lower():
            continue
        if it['name'].lower() not in seen:
            seen.add(it['name'].lower())
            out.append({**it, 'specimen': ''})
    return out[:limit]


def _fetch_c1_patient_orders(client: C1ReadOnlyClient | None, patient_key: str, card_key: str) -> list[dict[str, Any]]:
    if client is None or not _GUID_RE.match(patient_key or ''):
        return []
    flt = f"DeletionMark eq false and Пациент_Key eq guid'{patient_key}'"
    if card_key and card_key != 'all' and _GUID_RE.match(card_key):
        flt += f" and МедицинскаяКарта_Key eq guid'{card_key}'"
    try:
        rows = c1_fetch_all(
            client,
            'Document_ЗаказПациента',
            {
                '$select': 'Ref_Key,Number,Date,Posted,бит_ОтправлятьВТерру,НаправительныйДиагноз,МедицинскиеУслуги',
                '$filter': flt,
                '$orderby': 'Date desc',
            },
            page_size=50,
            max_pages=2,
            timeout=12,
        )
    except C1ODataError:
        return []

    nom_keys = [
        _clean_str(sv.get('Номенклатура_Key'))
        for r in rows for sv in (r.get('МедицинскиеУслуги') or [])
        if _clean_str(sv.get('Номенклатура_Key'))
    ]
    nom_map = client.fetch_names_by_keys('Catalog_Номенклатура', nom_keys) if nom_keys else {}
    out: list[dict[str, Any]] = []
    for r in rows:
        svcs = r.get('МедицинскиеУслуги') or []
        items = [
            {
                'code': '',
                'name': nom_map.get(_clean_str(s.get('Номенклатура_Key')), 'მომსახურება'),
                'cito': bool(s.get('ЦИТО')),
                'status': _clean_str(s.get('ИсходныйСтатус')) or ('შესრულებულია' if r.get('Posted') else 'დანიშნულია'),
            }
            for s in svcs
        ]
        out.append({
            'id_key': _clean_str(r.get('Ref_Key')),
            'is_local': False,
            'number': _clean_str(r.get('Number')),
            'ordered_at': _clean_str(r.get('Date')),
            'order_kind_label': '1C შეკვეთა',
            'status_label': 'გატარებულია' if r.get('Posted') else 'შავი ვერსია',
            'sync_label': '1C ბაზა',
            'cito': any(i['cito'] for i in items),
            'send_to_terralab': bool(r.get('бит_ОтправлятьВТерру')),
            'barcode': '',
            'diagnosis': _clean_str(r.get('НаправительныйДиагноз')),
            'items': items,
            'print_url': '',
        })
    return out


def serialize_service_order(order: EmrServiceOrder, print_url: str = '') -> dict[str, Any]:
    return {
        'id_key': f'local:{order.uuid}',
        'local_uuid': str(order.uuid),
        'is_local': True,
        'number': f'ORD-{order.id}',
        'ordered_at': timezone.localtime(order.ordered_at).strftime('%Y-%m-%dT%H:%M:%S'),
        'order_kind': order.order_kind,
        'order_kind_label': order.get_order_kind_display(),
        'status': order.status,
        'status_label': order.get_status_display(),
        'sync_status': order.sync_status,
        'sync_label': order.get_sync_status_display(),
        'cito': order.cito,
        'send_to_terralab': order.send_to_terralab,
        'barcode': order.barcode,
        'diagnosis': ' '.join(x for x in (order.diagnosis_code, order.diagnosis_text) if x),
        'clinical_note': order.clinical_note,
        'items': order.items or [],
        'print_url': print_url,
    }


def get_patient_orders_overview(
    client: C1ReadOnlyClient | None,
    *,
    patient_key: str = '',
    person_id: str = '',
    card_key: str = '',
    print_url_fn: Any = None,
) -> dict[str, Any]:
    """Return merged local + 1C diagnostic/TerraLab service orders for a patient."""
    q = Q()
    if patient_key and _GUID_RE.match(patient_key):
        q |= Q(c1_patient_key=patient_key)
    if person_id and len(person_id) == 11 and person_id.isdigit():
        q |= Q(person_id=person_id)
    local_rows: list[dict[str, Any]] = []
    synced_keys: set[str] = set()
    if q:
        qs = EmrServiceOrder.objects.exclude(status=EmrServiceOrder.Status.CANCELLED).filter(q)
        if card_key and card_key != 'all' and _GUID_RE.match(card_key):
            qs = qs.filter(Q(c1_card_key=card_key) | Q(c1_card_key=''))
        for o in qs.order_by('-ordered_at', '-id')[:100]:
            if o.c1_order_key:
                synced_keys.add(o.c1_order_key)
            purl = print_url_fn(o.uuid) if print_url_fn else ''
            local_rows.append(serialize_service_order(o, print_url=purl))

    c1_rows = [r for r in _fetch_c1_patient_orders(client, patient_key, card_key) if r['id_key'] not in synced_keys]
    return {
        'orders': local_rows + c1_rows,
        'order_sets': CLINICAL_ORDER_SETS,
        'write_config': c1_write_config(),
    }


def build_c1_order_odata_payload(order: EmrServiceOrder) -> dict[str, Any]:
    """Build 1C `Document_ЗаказПациента` OData payload with `бит_ОтправлятьВТерру` support."""
    iso_dt = timezone.localtime(order.ordered_at).strftime('%Y-%m-%dT%H:%M:%S')
    rows = []
    for idx, it in enumerate(order.items or [], start=1):
        if not isinstance(it, dict):
            continue
        nkey = str(it.get('nomenclature_key') or '').strip()
        rows.append({
            'LineNumber': idx,
            'Номенклатура_Key': nkey if _GUID_RE.match(nkey) else _ZERO_GUID,
            'УникальныйИдентификаторУслуги': str(uuid_mod.uuid4()),
            'ЦИТО': bool(it.get('cito') or order.cito),
            'ЗапланированноеВремя': iso_dt,
        })
    return {
        'Date': iso_dt,
        'Posted': True,
        'Пациент_Key': order.c1_patient_key if _GUID_RE.match(order.c1_patient_key) else _ZERO_GUID,
        'МедицинскаяКарта_Key': order.c1_card_key if _GUID_RE.match(order.c1_card_key) else _ZERO_GUID,
        'НаправительныйДиагноз': ' '.join(x for x in (order.diagnosis_code, order.diagnosis_text) if x)[:240],
        'бит_ОтправлятьВТерру': bool(order.send_to_terralab and order.order_kind == EmrServiceOrder.OrderKind.LAB),
        'МедицинскиеУслуги': rows,
    }


def sync_service_order_to_1c(order: EmrServiceOrder, c1_username: str = '', c1_password: str = '') -> dict[str, Any]:
    """Queue locally when `C1_WRITE_ENABLED=False`; POST to 1C sandbox when enabled."""
    cfg = c1_write_config()
    if not cfg['enabled']:
        order.sync_status = EmrServiceOrder.SyncStatus.QUEUED
        order.save(update_fields=['sync_status', 'updated_at'])
        return {'ok': False, 'queued': True, 'sync_status': order.sync_status, 'message': '1C ჩაწერა გამორთულია — შეკვეთა შენახულია რიგში.'}

    payload = build_c1_order_odata_payload(order)
    if cfg['mode'] == 'http_service' and cfg['http_service_url']:
        url = cfg['http_service_url'].rsplit('/', 1)[0] + '/order'
        st, data = _send_json_request(url, 'POST', {'uuid': str(order.uuid), 'barcode': order.barcode, **payload}, c1_username, c1_password)
    else:
        url = f"{cfg['odata_url']}/Document_%D0%97%D0%B0%D0%BA%D0%B0%D0%B7%D0%9F%D0%B0%D1%86%D0%B8%D0%B5%D0%BD%D1%82%D0%B0?$format=json"
        st, data = _send_json_request(url, 'POST', payload, c1_username, c1_password)

    ok = 200 <= st < 300
    if ok:
        okey = str(data.get('order_key') or data.get('Ref_Key') or '').strip()
        if _GUID_RE.match(okey):
            order.c1_order_key = okey
        order.sync_status = EmrServiceOrder.SyncStatus.SYNCED
    else:
        order.sync_status = EmrServiceOrder.SyncStatus.SYNC_ERROR
    order.save(update_fields=['c1_order_key', 'sync_status', 'updated_at'])
    return {'ok': ok, 'queued': False, 'sync_status': order.sync_status}


def _fetch_c1_mar_items(client: C1ReadOnlyClient | None, card_key: str) -> list[dict[str, Any]]:
    if client is None or not card_key or card_key == 'all' or not _GUID_RE.match(card_key):
        return []
    try:
        rows = c1_fetch_all(
            client,
            'InformationRegister_ЛистВрачебныхНазначенийСтационар_RecordType',
            {
                '$select': 'Period,Active,Номенклатура_Key,ДействующиеВеществаМНН_Key,РазоваяДозаНазначено,СуточнаяДозаНазначения,Инструкция,ДатаНазначения',
                '$filter': f"Active eq true and МедицинскаяКарта_Key eq guid'{card_key}'",
            },
            page_size=100,
            max_pages=2,
            timeout=10,
        )
    except C1ODataError:
        return []
    nkeys = [_clean_str(r.get('Номенклатура_Key')) for r in rows if _clean_str(r.get('Номенклатура_Key'))]
    nmap = client.fetch_names_by_keys('Catalog_Номенклатура', nkeys) if nkeys else {}
    return [
        {
            'id_key': f"c1-mar-{idx}",
            'is_local': False,
            'drug_name': nmap.get(_clean_str(r.get('Номенклатура_Key')), '1C მედიკამენტი'),
            'dose': str(r.get('РазоваяДозаНазначено') or ''),
            'route': '',
            'frequency': f"დღიური: {r.get('СуточнаяДозаНазначения')}" if r.get('СуточнаяДозаНазначения') else '',
            'instructions': _clean_str(r.get('Инструкция')),
            'start_date': _clean_str(r.get('ДатаНазначения') or r.get('Period'))[:10],
            'status': 'active',
            'status_label': '1C აქტიური',
            'administrations': [],
        }
        for idx, r in enumerate(rows)
    ]


def get_patient_mar_overview(
    client: C1ReadOnlyClient | None,
    *,
    patient_key: str = '',
    person_id: str = '',
    card_key: str = '',
) -> dict[str, Any]:
    """Return merged local + 1C Inpatient Medication Administration Record (MAR / ЛВН)."""
    q = Q()
    if patient_key and _GUID_RE.match(patient_key):
        q |= Q(c1_patient_key=patient_key)
    if person_id and len(person_id) == 11 and person_id.isdigit():
        q |= Q(person_id=person_id)
    local_items: list[dict[str, Any]] = []
    if q:
        qs = EmrInpatientMedOrder.objects.filter(q)
        if card_key and card_key != 'all' and _GUID_RE.match(card_key):
            qs = qs.filter(Q(c1_card_key=card_key) | Q(c1_card_key=''))
        for m in qs.order_by('status', '-start_date', '-id')[:120]:
            local_items.append({
                'id_key': f'local:{m.uuid}',
                'local_uuid': str(m.uuid),
                'is_local': True,
                'drug_name': m.drug_name,
                'dose': m.dose,
                'route': m.route,
                'frequency': m.frequency,
                'instructions': m.instructions,
                'start_date': m.start_date.isoformat() if m.start_date else '',
                'end_date': m.end_date.isoformat() if m.end_date else '',
                'status': m.status,
                'status_label': m.get_status_display(),
                'administrations': m.administrations or [],
            })
    return {
        'medications': local_items + _fetch_c1_mar_items(client, card_key),
        'drug_presets': VASCULAR_DRUG_PRESETS,
    }
