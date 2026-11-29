"""Doppler studies written as 1C medical-document templates (no PDF attached).

Reads each Doppler document body (Catalog_CDAДокументы / fallbacks), turns the
template's tables into named measurements ("მარჯვენა · CFA — PSV" -> "85 სმ/წმ"),
adds any structured ПоказателиЗдоровья values, and builds chronological panels in
the same shape as the lab dynamics table (strictly READ-ONLY).
"""
from __future__ import annotations

import re
from typing import Any

try:
    from .c1_cda import decode_body, extract_tables
    from .c1_client import C1ODataError, C1ReadOnlyClient, EMPTY_GUID
    from .c1_labs import _compute_trend
except ImportError:  # pragma: no cover - standalone unittest
    from c1_cda import decode_body, extract_tables  # type: ignore[no-redef]
    from c1_client import C1ODataError, C1ReadOnlyClient, EMPTY_GUID  # type: ignore[no-redef]
    from c1_labs import _compute_trend  # type: ignore[no-redef]

MAX_DOCS = 15
SKIP_LABELS = (
    'სახელი', 'გვარი', 'პაციენტ', 'თარიღ', 'ექიმი', 'ექიმის', 'ასაკ', 'ბარათ', 'ისტორი',
    'დაბადებ', 'პირადი', 'მისამართ', 'ტელეფ', 'ხელმოწ', 'განყოფილ', 'ფორმა n', 'ფორმა №',
)
NUM_RE = re.compile(
    r'^[<>~≈]?\s*(\d+(?:[.,]\d+)?)\s*(%|სმ/წმ|სმ/წ|cm/s|მმ|mm|mmhg|მმ\.?\s*ვწ\.?\s*სვ\.?|მ/წმ)?\.?$',
    re.I,
)
ALERT_RE = re.compile(r'ოკლუზ|დახშ|occlu|ფილტრაცი|არ ვიზუალ|კრიტიკ', re.I)


def _clean(text: str) -> str:
    return re.sub(r'\s+', ' ', text or '').strip().rstrip(':').strip()


def _skip(label: str) -> bool:
    low = label.lower()
    return not low or any(s in low for s in SKIP_LABELS)


def _num(value: str) -> tuple[float | None, str]:
    m = NUM_RE.match((value or '').strip())
    if not m:
        return None, ''
    try:
        return float(m.group(1).replace(',', '.')), (m.group(2) or '')
    except ValueError:
        return None, ''


def _header_for(header: list[dict[str, Any]], start: int) -> str:
    for h in header:
        if h['start'] <= start < h['start'] + h['span']:
            return h['label']
    return ''


def _merge_headers(upper: list[dict[str, Any]], lower: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged = []
    for c in lower:
        top = _header_for(upper, c['start'])
        merged.append({'start': c['start'], 'span': c['span'], 'label': f'{top} — {c["label"]}' if top else c['label']})
    return merged


def parse_doppler_tables(tables: list) -> list[tuple[str, str]]:
    """Template tables -> ordered [(parameter name, value text)]."""
    out: list[tuple[str, str]] = []
    for rows in tables:
        section, header, prev_header = '', None, False
        for cells in rows:
            texts = [_clean(c['text']) for c in cells]
            if len(cells) == 1:
                header, prev_header = None, False
                t = cells[0]['text'].strip()
                m = re.match(r'^([^:\n]{2,70}):\s*(.+)$', t, re.S)
                if m and not _skip(_clean(m.group(1))):
                    out.append((_clean(m.group(1)), m.group(2).strip()))
                elif len(t) <= 70 and '\n' not in t:
                    section = _clean(t)
                elif len(t) > 70:
                    out.append((section or 'აღწერა', t))
                continue
            if len(cells) == 2 and (header is None or cells[0]['text'].strip().endswith(':') or cells[1]['span'] > 1):
                header, prev_header = None, False
                if not _skip(texts[0]):
                    name = f'{section} · {texts[0]}' if section and len(section) <= 40 else texts[0]
                    out.append((name, cells[1]['text'].strip()))
                continue
            has_digits = any(re.search(r'\d', t) for t in texts)
            hdr_cells = [{'start': c['start'], 'span': c['span'], 'label': t} for c, t in zip(cells, texts)]
            if header is None and not has_digits:
                header, prev_header = hdr_cells, True
                continue
            if prev_header and not has_digits and len(cells) > len(header):
                header, prev_header = _merge_headers(header, hdr_cells), True
                continue
            prev_header = False
            if header is None:
                header = [{'start': c['start'], 'span': c['span'], 'label': str(i)} for i, c in enumerate(cells)]
            label = texts[0]
            if _skip(label):
                continue
            for c, t in zip(cells[1:], texts[1:]):
                col = _header_for(header, c['start']) or ''
                name = ' · '.join(x for x in (section if len(section) <= 40 else '', label) if x)
                out.append((f'{name} — {col}' if col else name, c['text'].strip()))
    return out


def _doc_cda_keys(client: C1ReadOnlyClient, doc_keys: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for i in range(0, len(doc_keys), 12):
        chunk = doc_keys[i:i + 12]
        filt = ' or '.join(f"Ref_Key eq guid'{k}'" for k in chunk)
        try:
            for d in client.get_json(
                'Document_МедицинскийДокумент', {'$filter': filt, '$select': 'Ref_Key,CDAДокумент_Key'},
            ).get('value', []):
                ck = d.get('CDAДокумент_Key', '')
                if ck and ck != EMPTY_GUID:
                    out[d.get('Ref_Key', '')] = ck
        except C1ODataError:
            continue
    return out


def _body_b64(client: C1ReadOnlyClient, doc_key: str, cda_key: str) -> str:
    attempts = []
    if cda_key:
        attempts.append((f"Catalog_CDAДокументы(guid'{cda_key}')", {'$select': 'Ref_Key,ТелоДокумента_Base64Data'},
                         'ТелоДокумента_Base64Data'))
    attempts.append(('InformationRegister_АвтосохраненныеМедицинскиеДокументы',
                     {'$filter': f"МедицинскийДокумент_Key eq guid'{doc_key}'",
                      '$select': 'МедицинскийДокумент_Key,ТелоМедицинскогоДокумента_Base64Data', '$top': '1'},
                     'ТелоМедицинскогоДокумента_Base64Data'))
    for resource, params, field in attempts:
        try:
            res = client.get_json(resource, params)
        except C1ODataError:
            continue
        row = (res.get('value') or [{}])[0] if 'value' in res else res
        if row.get(field):
            return row[field]
    try:
        svc = client.get_json('InformationRegister_CDAДокументыНазначенныхУслуг', {
            '$filter': f"МедицинскийДокумент_Key eq guid'{doc_key}'", '$select': 'CDAДокумент_Key', '$top': '3',
        }).get('value', [])
        for r in svc:
            ck = r.get('CDAДокумент_Key', '')
            if ck and ck != EMPTY_GUID and ck != cda_key:
                body = client.get_json(f"Catalog_CDAДокументы(guid'{ck}')", {'$select': 'ТелоДокумента_Base64Data'})
                if body.get('ТелоДокумента_Base64Data'):
                    return body['ТелоДокумента_Base64Data']
    except C1ODataError:
        pass
    return ''


def doc_tables(client: C1ReadOnlyClient, doc_key: str, cda_key: str = '') -> list:
    """Parsed table grid of one 1C medical document (cached 24h)."""
    cache_key = f'c1:{client._scope_id}:doctables:{doc_key}'
    if client._cache_get:
        hit = client._cache_get(cache_key)
        if hit is not None:
            return hit
    if not cda_key:
        cda_key = _doc_cda_keys(client, [doc_key]).get(doc_key, '')
    tables = extract_tables(decode_body(_body_b64(client, doc_key, cda_key)))
    if client._cache_set:
        client._cache_set(cache_key, tables, 24 * 3600)
    return tables


def _indicator_values(client: C1ReadOnlyClient, patient_key: str, doc_keys: set[str]) -> dict[str, list]:
    """Structured ПоказателиЗдоровья rows written by the Doppler documents, per document."""
    try:
        rows = client.get_json('InformationRegister_ПоказателиЗдоровья_RecordType', {
            '$filter': f"Пациент_Key eq guid'{patient_key}'",
            '$select': 'Recorder,ВидРезультата_Key,ЕдиницаИзмерения_Key,ЗначениеПоказателяЗдоровья,НомерПП',
            '$top': '2000',
        }).get('value', [])
    except C1ODataError:
        return {}
    rows = [r for r in rows if str(r.get('Recorder') or '').lower() in doc_keys]
    if not rows:
        return {}
    names = client.fetch_names_by_keys('ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья',
                                       [r.get('ВидРезультата_Key', '') for r in rows])
    units = client.fetch_names_by_keys('Catalog_ЕдиницыИзмеренияПоказателей',
                                       [r.get('ЕдиницаИзмерения_Key', '') for r in rows])
    out: dict[str, list] = {}
    for r in sorted(rows, key=lambda x: int(x.get('НомерПП') or 0)):
        nm = names.get(r.get('ВидРезультата_Key', ''), '')
        val = str(r.get('ЗначениеПоказателяЗдоровья') or '').strip()
        if nm and val and len(val) != 36:
            unit = units.get(r.get('ЕдиницаИзмерения_Key', ''), '')
            out.setdefault(str(r['Recorder']).lower(), []).append((nm, f'{val} {unit}'.strip()))
    return out


def _matrix(docs: list[dict[str, Any]], per_doc: list[list[tuple[str, str]]]) -> tuple[list, list]:
    names: list[str] = []
    for params in reversed(per_doc):
        for name, _v in params:
            if name not in names:
                names.append(name)
    num_rows, txt_rows = [], []
    for order, name in enumerate(names):
        cells, unit, numeric = [], '', 0
        for params in per_doc:
            val = next((v for n, v in params if n == name), None)
            if val is None or not val.strip():
                cells.append(None)
                continue
            num, u = _num(val)
            unit = unit or u
            numeric += num is not None
            cells.append({'value': val if len(val) <= 400 else val[:400] + '…', 'num': num,
                          'flag': 'A' if ALERT_RE.search(val) else ''})
        filled = sum(1 for c in cells if c)
        if not filled:
            continue
        row = {'key': f't{order}', 'name': name, 'unit': unit, 'norm': '', 'order': order, 'cells': cells,
               'has_abnormal': any(c and c['flag'] for c in cells)}
        if numeric and numeric * 2 >= filled:
            row['trend'] = _compute_trend(cells)
            num_rows.append(row)
        else:
            row['trend'] = None
            txt_rows.append(row)
    return num_rows, txt_rows


def template_doppler_panels(
    client: C1ReadOnlyClient, patient_key: str, doppler_docs: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], int, int]:
    """-> (panels, docs_with_content, docs_total) for Doppler template documents."""
    docs = sorted(doppler_docs, key=lambda d: d['iso'])[-MAX_DOCS:]
    if not docs:
        return [], 0, 0
    cda_keys = _doc_cda_keys(client, [d['doc_key'] for d in docs])
    indicators = _indicator_values(client, patient_key, {d['doc_key'].lower() for d in docs})
    per_doc, kept = [], []
    for d in docs:
        params = parse_doppler_tables(doc_tables(client, d['doc_key'], cda_keys.get(d['doc_key'], '')))
        params = indicators.get(d['doc_key'].lower(), []) + params
        if params:
            per_doc.append(params)
            kept.append(d)
    if not kept:
        return [], 0, len(docs)
    cols = []
    for d in kept:
        m = re.match(r'^(\d{4})-(\d{2})-(\d{2})', d['iso'] or '')
        short = f'{m.group(3)}.{m.group(2)}.{m.group(1)[2:]}' if m else '—'
        cols.append({'iso': d['iso'], 'date_short': short, 'time_short': '', 'full_label': short,
                     'templates': [d['template']], 'doc_link': d['doc_key']})
    num_rows, txt_rows = _matrix(kept, per_doc)
    panels = []
    if num_rows:
        panels.append({'id': 'tpl_num', 'label': 'დოპლერი — გაზომვები', 'columns': cols, 'rows': num_rows,
                       'run_count': len(kept)})
    if txt_rows:
        panels.append({'id': 'tpl_txt', 'label': 'დოპლერი — აღწერა / დასკვნა', 'columns': cols, 'rows': txt_rows,
                       'run_count': len(kept), 'text_panel': True})
    return panels, len(kept), len(docs)
