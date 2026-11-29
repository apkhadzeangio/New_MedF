"""1C ambulatory + inpatient Doppler (Hadeco Smart-XT PDF) dynamics (strictly READ-ONLY).

Finds every medical document of a patient in 1C whose template looks like a Doppler
study, downloads the attached Smart-XT PDF from `Catalog_Файлы`, reads it with the
existing `doppler.py` parser (ABI/TBI, pressures, peak velocities) and builds
chronological comparison panels in the same shape as the lab dynamics table.
"""
from __future__ import annotations

import base64
import datetime
import io
import re
from typing import Any

try:
    from . import doppler
    from .c1_client import C1ODataError, C1ReadOnlyClient, EMPTY_DATE, EMPTY_GUID
    from .c1_doppler_docs import template_doppler_panels
    from .c1_labs import _compute_trend, _resolve_patient_and_card
except ImportError:  # pragma: no cover - standalone unittest
    import doppler  # type: ignore[no-redef]
    from c1_client import C1ODataError, C1ReadOnlyClient, EMPTY_DATE, EMPTY_GUID  # type: ignore[no-redef]
    from c1_doppler_docs import template_doppler_panels  # type: ignore[no-redef]
    from c1_labs import _compute_trend, _resolve_patient_and_card  # type: ignore[no-redef]

DOPPLER_KEYWORDS = (
    'დოპლერ', 'doppler', 'допплер', 'доплер', 'abi', 'tbi', 'smart', 'ნაკად',
    'კოჭ-მხრის', 'лодыжечно', 'артерий нижних',
)
MAX_PDFS = 12
SIDE_NAMES = {'R': 'მარჯვ.', 'L': 'მარცხ.'}
INDEX_ROWS = (('abi_pt', 'ABI (PT)', '1.00 – 1.40'), ('abi_dp', 'ABI (DP)', '1.00 – 1.40'), ('tbi', 'TBI', '> 0.70'))
PRESSURE_ROWS = (('arm', 'მხრის წნევა'), ('pt', 'კოჭი — PT'), ('dp', 'ტერფი — DP'), ('toe', 'დიდი თითი'))
_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def is_guid(value: str) -> bool:
    return bool(value and _GUID_RE.match(value))


def _doc_date(d: dict[str, Any]) -> str:
    dt = str(d.get('бит_ДатаВШаблоне') or '')
    if not dt or dt.startswith('0001-01-01') or dt == EMPTY_DATE:
        dt = str(d.get('Date') or '')
    return dt


def _patient_documents(client: C1ReadOnlyClient, patient_key: str) -> list[dict[str, Any]]:
    docs = client.get_json(
        'Document_МедицинскийДокумент',
        {
            '$filter': f"Пациент_Key eq guid'{patient_key}' and DeletionMark eq false",
            '$select': 'Ref_Key,Date,бит_ДатаВШаблоне,ШаблонМедицинскогоДокумента_Key,МедицинскаяКарта_Key',
            '$top': '800',
        },
    ).get('value', [])
    tpl_names = client.fetch_names_by_keys(
        'Catalog_ШаблоныМедицинскихДокументов',
        [d.get('ШаблонМедицинскогоДокумента_Key', '') for d in docs],
    )
    out = []
    for d in docs:
        rk = d.get('Ref_Key', '')
        if not rk:
            continue
        out.append({
            'doc_key': rk,
            'iso': _doc_date(d),
            'template': tpl_names.get(d.get('ШаблонМедицинскогоДокумента_Key', ''), ''),
            'card_key': d.get('МедицинскаяКарта_Key', ''),
        })
    out.sort(key=lambda x: x['iso'], reverse=True)
    return out


FILE_SELECT = (
    'Ref_Key,Description,ВладелецФайла,ВладелецФайла_Type,ТекущаяВерсия_Key,'
    'ТекущаяВерсияРасширение,ТекущаяВерсияРазмер,ТекущаяВерсияТом_Key,ДатаСоздания'
)
OWNER_DIALECTS = (
    lambda k, t: f"ВладелецФайла eq cast(guid'{k}', '{t}')",
    lambda k, t: f"ВладелецФайла eq '{k}'",
    lambda k, t: f"ВладелецФайла eq guid'{k}'",
)
IMAGE_EXTS = ('pdf', 'png', 'jpg', 'jpeg')


def _query_files_for_owners(
    client: C1ReadOnlyClient, keys: list[str], type_name: str, diag: dict[str, Any],
) -> list[dict[str, Any]]:
    """Files owned by the given objects; auto-detects the composite-owner filter syntax."""
    cache_key = f'c1:{client._scope_id}:owner_dialect'
    cached = client._cache_get(cache_key) if client._cache_get else None
    order = list(range(len(OWNER_DIALECTS)))
    if isinstance(cached, int) and cached in order:
        order.remove(cached)
        order.insert(0, cached)
    rows: list[dict[str, Any]] = []
    for i in range(0, len(keys), 6):
        chunk = keys[i:i + 6]
        for idx in order:
            filt = ' or '.join(OWNER_DIALECTS[idx](k, type_name) for k in chunk)
            try:
                rows.extend(client.get_json(
                    'Catalog_Файлы',
                    {'$filter': f'({filt}) and DeletionMark eq false', '$select': FILE_SELECT, '$top': '80'},
                ).get('value', []))
                if client._cache_set:
                    client._cache_set(cache_key, idx, 86400)
                order = [idx] + [o for o in order if o != idx]
                break
            except C1ODataError as exc:
                diag.setdefault('errors', [])
                if len(diag['errors']) < 3:
                    diag['errors'].append(exc.message[:200])
                if exc.status not in (400, 500, 501):
                    raise
    return rows


def _attached_files(
    client: C1ReadOnlyClient, owners: list[tuple[str, str]], diag: dict[str, Any],
) -> list[dict[str, Any]]:
    """owners: [(guid, 'Document_МедицинскийДокумент' | 'Catalog_МедицинскиеКарты' | 'Catalog_Картотека')]."""
    by_type: dict[str, list[str]] = {}
    for key, type_name in owners:
        if key and key != EMPTY_GUID:
            by_type.setdefault(type_name, []).append(key)
    files: list[dict[str, Any]] = []
    seen: set[str] = set()
    for type_name, keys in by_type.items():
        for f in _query_files_for_owners(client, sorted(set(keys)), type_name, diag):
            vk = f.get('ТекущаяВерсия_Key', '')
            if not vk or vk == EMPTY_GUID or vk in seen:
                continue
            seen.add(vk)
            ext = str(f.get('ТекущаяВерсияРасширение') or '').lower().lstrip('.')
            on_volume = bool(f.get('ТекущаяВерсияТом_Key')) and f.get('ТекущаяВерсияТом_Key') != EMPTY_GUID
            entry = {
                'owner': str(f.get('ВладелецФайла') or ''),
                'owner_type': str(f.get('ВладелецФайла_Type') or type_name).replace('StandardODATA.', ''),
                'version_key': vk,
                'name': f.get('Description', '') or 'file',
                'ext': ext,
                'size': f.get('ТекущаяВерсияРазмер') or 0,
                'created': str(f.get('ДатаСоздания') or ''),
                'on_volume': on_volume,
            }
            files.append(entry)
    diag['files_total'] = len(files)
    diag['files'] = [
        {k: f[k] for k in ('name', 'ext', 'owner_type', 'created', 'on_volume')} for f in files[:25]
    ]
    return [f for f in files if f['ext'] in IMAGE_EXTS]


def fetch_file_bytes(client: C1ReadOnlyClient, version_key: str) -> bytes:
    """Read an attached file's binary from 1C (Catalog_ВерсииФайлов or ХранимыеФайлыВерсий)."""
    try:
        ver = client.get_json(
            f"Catalog_ВерсииФайлов(guid'{version_key}')",
            {'$select': 'Ref_Key,ФайлХранилище_Base64Data'},
        )
        if ver.get('ФайлХранилище_Base64Data'):
            return base64.b64decode(ver['ФайлХранилище_Base64Data'])
    except C1ODataError:
        pass
    try:
        reg = client.get_json(
            'InformationRegister_ХранимыеФайлыВерсий',
            {
                '$filter': f"ВерсияФайла_Key eq guid'{version_key}'",
                '$select': 'ВерсияФайла_Key,ХранимыйФайл_Base64Data',
                '$top': '1',
            },
        ).get('value', [])
        if reg and reg[0].get('ХранимыйФайл_Base64Data'):
            return base64.b64decode(reg[0]['ХранимыйФайл_Base64Data'])
    except C1ODataError:
        pass
    return b''


def parse_doppler_bytes(raw: bytes) -> dict[str, Any] | None:
    """Smart-XT PDF/PNG -> parsed data, or None when it is not a Smart-XT report."""
    if not raw:
        return None
    try:
        if raw[:5] == b'%PDF-':
            image = doppler.image_from_pdf(raw)
        else:
            from PIL import Image
            image = Image.open(io.BytesIO(raw)).convert('RGB')
        return doppler.parse(image)
    except doppler.DopplerError:
        return None
    except Exception:  # noqa: BLE001 - never let a bad file break the page
        return None


def _parsed_for_version(client: C1ReadOnlyClient, version_key: str) -> dict[str, Any] | None:
    cache_key = f'c1:{client._scope_id}:doppler:{version_key}'
    if client._cache_get:
        hit = client._cache_get(cache_key)
        if hit is not None:
            return hit or None
    parsed = parse_doppler_bytes(fetch_file_bytes(client, version_key))
    if client._cache_set:
        client._cache_set(cache_key, parsed or {}, 24 * 3600)
    return parsed


def _is_doppler_text(text: str) -> bool:
    t = (text or '').lower()
    return any(k in t for k in DOPPLER_KEYWORDS)


def _collect_studies(
    client: C1ReadOnlyClient, patient_key: str, docs: list[dict[str, Any]], diag: dict[str, Any],
) -> tuple[list[dict], list[dict]]:
    keyword_docs = [d for d in docs if _is_doppler_text(d['template'])]
    owners: list[tuple[str, str]] = [(patient_key, 'Catalog_Картотека')]
    owners += [(ck, 'Catalog_МедицинскиеКарты') for ck in {d['card_key'] for d in docs if d.get('card_key')}]
    scan_docs = keyword_docs + [d for d in docs[:60] if d not in keyword_docs]
    owners += [(d['doc_key'], 'Document_МедицинскийДокумент') for d in scan_docs]
    diag['docs_total'] = len(docs)
    diag['doppler_docs'] = [f"{d['iso'][:10]} {d['template']}" for d in keyword_docs[:15]]
    templates: dict[str, int] = {}
    for d in docs:
        templates[d['template'] or '—'] = templates.get(d['template'] or '—', 0) + 1
    diag['templates'] = sorted(templates.items(), key=lambda x: -x[1])[:40]

    files = _attached_files(client, owners, diag)
    by_doc = {d['doc_key'].lower(): d for d in docs}
    kw_keys = {d['doc_key'].lower() for d in keyword_docs}
    files.sort(key=lambda f: (
        0 if (f['owner'].lower() in kw_keys or _is_doppler_text(f['name'])) else 1,
        0 if f['ext'] == 'pdf' else 1,
        f['created'],
    ))
    studies: list[dict[str, Any]] = []
    unparsed: list[dict[str, Any]] = []
    for f in files[:MAX_PDFS]:
        doc = by_doc.get(f['owner'].lower(), {})
        parsed = _parsed_for_version(client, f['version_key'])
        entry = {
            'version_key': f['version_key'],
            'doc_key': doc.get('doc_key', ''),
            'iso': doc.get('iso', '') or f['created'],
            'template': doc.get('template', '') or f['name'],
            'file_name': f['name'],
            'on_volume': f['on_volume'],
        }
        if parsed:
            studies.append({**entry, 'data': parsed})
        else:
            unparsed.append(entry)
    studies.sort(key=lambda s: s['iso'])
    return studies, unparsed


def _flag_index(key: str, value: float | None) -> str:
    if value is None:
        return ''
    if key == 'tbi':
        return 'L' if value <= 0.70 else ''
    if value > 1.40:
        return 'H'
    if value < 0.91:
        return 'L'
    return 'A' if value < 1.00 else ''


def _cell(value: Any, flag: str = '') -> dict[str, Any] | None:
    if value is None or value == '':
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return {'value': str(value), 'num': None, 'flag': flag}
    disp = f'{num:.2f}' if isinstance(value, float) and num < 10 else (str(int(num)) if num == int(num) else str(num))
    return {'value': disp, 'num': num, 'flag': flag}


def _row(key: str, name: str, unit: str, norm: str, cells: list, order: int) -> dict[str, Any] | None:
    if not any(cells):
        return None
    return {
        'key': key, 'name': name, 'unit': unit, 'norm': norm, 'order': order,
        'cells': cells, 'has_abnormal': any(c and c.get('flag') for c in cells),
        'trend': _compute_trend(cells),
    }


def _columns(studies: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cols = []
    for s in studies:
        m = re.match(r'^(\d{4})-(\d{2})-(\d{2})', s['iso'] or '')
        date_short = f'{m.group(3)}.{m.group(2)}.{m.group(1)[2:]}' if m else '—'
        cols.append({
            'iso': s['iso'], 'date_short': date_short, 'time_short': '',
            'full_label': date_short, 'templates': [s['template']] if s['template'] else [],
            'link': s['version_key'],
        })
    return cols


def _build_panels(studies: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cols = _columns(studies)
    idx_rows, press_rows, psv_rows = [], [], []
    order = 0
    for side in ('R', 'L'):
        for key, label, norm in INDEX_ROWS:
            vals = [((s['data'].get('indices') or {}).get(side) or {}).get(key) for s in studies]
            r = _row(f'{side}_{key}', f'{SIDE_NAMES[side]} {label}', '', norm,
                     [_cell(v, _flag_index(key, v)) for v in vals], order)
            order += 1
            if r:
                idx_rows.append(r)
        for key, label in PRESSURE_ROWS:
            vals = [((s['data'].get('pressures') or {}).get(side) or {}).get(key) for s in studies]
            cells = [_cell(v, 'L' if key == 'toe' and v is not None and v < 30 else '') for v in vals]
            r = _row(f'{side}_p_{key}', f'{SIDE_NAMES[side]} {label}', 'mmHg', '', cells, order)
            order += 1
            if r:
                press_rows.append(r)
        for site_key, site_label, _en in doppler.SITES:
            vals = []
            for s in studies:
                site = next((x for x in (s['data'].get('sites') or [])
                             if x.get('side') == side and x.get('key') == site_key), None)
                vals.append(site.get('value') if site else None)
            unit = 'mV/V' if site_key == 'toe' else 'cm/s'
            r = _row(f'{side}_v_{site_key}', f'{SIDE_NAMES[side]} {site_label}', unit, '',
                     [_cell(v) for v in vals], order)
            order += 1
            if r:
                psv_rows.append(r)
    panels = []
    for pid, label, rows in (('dop_idx', 'ABI / TBI', idx_rows), ('dop_press', 'წნევები', press_rows),
                             ('dop_psv', 'სიჩქარეები / PPG', psv_rows)):
        if rows:
            panels.append({'id': pid, 'label': label, 'columns': cols, 'rows': rows, 'run_count': len(studies)})
    if panels:
        panels.append({'id': 'dop_all', 'label': 'ყველა მაჩვენებელი', 'columns': cols,
                       'rows': idx_rows + press_rows + psv_rows, 'run_count': len(studies)})
    return panels


def fetch_patient_dopplers(
    client: C1ReadOnlyClient,
    patient_key: str = '',
    card_number: str = '',
    patient_name: str = '',
    person_id: str = '',
) -> dict[str, Any]:
    """All Smart-XT Doppler studies of a patient (all cards incl. ambulatory) with dynamics."""
    pk, _ck, pname, cnum = _resolve_patient_and_card(client, patient_key, '', card_number, patient_name, person_id)
    if not pk:
        return {'found': False, 'patient_name': pname, 'card_number': cnum, 'panels': [], 'total_runs': 0}
    diag: dict[str, Any] = {}
    docs = _patient_documents(client, pk)
    studies, unparsed = _collect_studies(client, pk, docs, diag)
    pdf_docs = {s['doc_key'] for s in studies}
    tpl_docs = [d for d in docs if _is_doppler_text(d['template']) and d['doc_key'] not in pdf_docs]
    tpl_panels, tpl_read, tpl_total = template_doppler_panels(client, pk, tpl_docs)
    diag['template_docs_read'] = f'{tpl_read}/{tpl_total}'
    return {
        'found': True,
        'kind': 'doppler',
        'patient_key': pk,
        'patient_name': pname,
        'card_number': cnum,
        'total_runs': len(studies) + tpl_read,
        'panels': _build_panels(studies) + tpl_panels,
        'diag': diag,
        'studies': [
            {'version_key': s['version_key'], 'iso': s['iso'], 'template': s['template'],
             'warnings': len((s['data'] or {}).get('warnings') or [])}
            for s in studies
        ],
        'unparsed': [
            {'version_key': u['version_key'], 'iso': u['iso'], 'template': u['template'],
             'file_name': u['file_name'], 'on_volume': u['on_volume']}
            for u in unparsed
        ],
    }


def study_date(iso: str) -> datetime.date | None:
    m = re.match(r'^(\d{4})-(\d{2})-(\d{2})', iso or '')
    if not m:
        return None
    try:
        return datetime.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def collect_for_import(client: C1ReadOnlyClient, patient_key: str) -> list[dict[str, Any]]:
    """Parsed studies + raw bytes for saving into a MedicalForms case."""
    studies, _unparsed = _collect_studies(client, patient_key, _patient_documents(client, patient_key), {})
    out = []
    for s in studies:
        raw = fetch_file_bytes(client, s['version_key'])
        if raw:
            out.append({**s, 'raw': raw})
    return out
