"""1C Lab Dynamics aggregation for hospitalized patients (strictly READ-ONLY).

Fetches all lab indicators for a patient's inpatient card from 1C
(`InformationRegister_ПоказателиЗдоровья_RecordType` + `Document_МедицинскийДокумент`),
groups runs by clinical panel (CBC, Coagulogram, Biochemistry/Electrolytes, Urine,
Other, plus unified All), computes numeric trends (up/down/stable + delta + %),
and returns a compact matrix ready for chronological display.
"""
from __future__ import annotations

import datetime
import re
from typing import Any

try:
    from .c1_client import C1ODataError, C1ReadOnlyClient, EMPTY_DATE, EMPTY_GUID
except ImportError:  # pragma: no cover - standalone unittest
    from c1_client import C1ODataError, C1ReadOnlyClient, EMPTY_DATE, EMPTY_GUID  # type: ignore[no-redef]

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')

PANEL_DEFS: list[tuple[str, str, tuple[str, ...]]] = [
    ('cbc', 'სისხლის საერთო', (
        'სისხლის საერთო', 'სისხლის ანალიზი', 'ლეიკოციტ', 'ჰემოგრამ', 'cbc', 'общий анализ крови', 'оак',
    )),
    ('coag', 'კოაგულოგრამა', (
        'კოაგულოგრამ', 'პროთრომბინ', 'inr', 'aptt', 'pt/', 'd-დიმერ', 'd-dimer', 'ფიბრინოგენ', 'коагулограм',
    )),
    ('biochem', 'ბიოქიმია / ელექტროლიტები', (
        'კალიუმ', 'ნატრიუმ', 'ქლორ', 'კალციუმ', 'მაგნიუმ', 'კრეატინინ', 'შარდოვან', 'გლუკოზ',
        'ბილირუბინ', 'ალტ', 'ასტ', 'alt', 'ast', 'crea', 'urea', 'gluc', 'crp', 'ც-რეაქტ', 'ტროპონინ',
        'bnp', 'ალბუმინ', 'ცილა', 'ამილაზ', 'ლიპაზ', 'ლაქტატ', 'ქოლესტერ', 'ტრიგლიც', 'ელექტროლიტ',
        'ბიოქიმ', 'გაზებ', 'abg', 'k+', 'na+', 'ggt', 'alp', 'ldh', 'фермент', 'биохим',
    )),
    ('urine', 'შარდის ანალიზი', ('შარდის', 'urine', 'анализ мочи')),
]

HIGH_FLAGS = {'H', 'HH', 'HIGH', '↑', '>', '+'}
LOW_FLAGS = {'L', 'LL', 'LOW', '↓', '<', '-'}
ABN_FLAGS = {'A', '*', '!', 'ABNORMAL', 'CRIT', 'CRITICAL'}
MERGE_WINDOW_SECONDS = 90 * 60


def _parse_dt(iso: str) -> datetime.datetime | None:
    if not iso or iso.startswith('0001-01-01'):
        return None
    m = re.match(r'^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?', iso)
    if not m:
        return None
    return datetime.datetime(
        int(m.group(1)), int(m.group(2)), int(m.group(3)),
        int(m.group(4)), int(m.group(5)), int(m.group(6) or 0),
    )


def _parse_num(raw: str) -> float | None:
    s = (raw or '').strip().replace(',', '.')
    if not s:
        return None
    m = re.match(r'^[<>≤≥]?\s*([+-]?\d+(?:\.\d+)?)$', s)
    if not m:
        return None
    try:
        return float(m.group(1))
    except ValueError:
        return None


def _classify_panel(template_name: str, indicator_names: list[str]) -> str:
    hay = (template_name or '').lower()
    for pid, _, keywords in PANEL_DEFS:
        if any(kw in hay for kw in keywords):
            return pid
    ind_hay = ' '.join(indicator_names).lower()
    if any(k in ind_hay for k in ('wbc', 'hgb', 'ჰემოგლობინ', 'ლეიკოციტ', 'თრომბოციტ', 'ერითროციტ', 'rbc', 'plt')):
        return 'cbc'
    if any(k in ind_hay for k in ('inr', 'aptt', 'პროთრომბინ', 'ფიბრინოგენ', 'd-dimer', 'd-დიმერ')):
        return 'coag'
    for pid, _, keywords in PANEL_DEFS:
        if pid in ('biochem', 'urine') and any(kw in ind_hay for kw in keywords):
            return pid
    return 'other'


def _detect_flag(raw_flag: str, num: float | None, vmin: str, vmax: str) -> str:
    fu = (raw_flag or '').strip().upper()
    if fu in HIGH_FLAGS:
        return 'H'
    if fu in LOW_FLAGS:
        return 'L'
    if fu in ABN_FLAGS:
        return 'A'
    if num is not None:
        lo = _parse_num(vmin)
        hi = _parse_num(vmax)
        if hi is not None and num > hi:
            return 'H'
        if lo is not None and num < lo:
            return 'L'
    return ''


def _compute_trend(cells: list[dict[str, Any] | None]) -> dict[str, Any] | None:
    pts: list[tuple[int, float]] = []
    for idx, cell in enumerate(cells):
        if cell is not None and cell.get('num') is not None:
            pts.append((idx, float(cell['num'])))
    if len(pts) < 2:
        return None
    prev_val = pts[-2][1]
    last_val = pts[-1][1]
    first_val = pts[0][1]
    delta = round(last_val - prev_val, 3)
    pct = round((delta / abs(prev_val)) * 100, 1) if prev_val != 0 else None
    if abs(delta) < 1e-6:
        direction = 'same'
    elif delta > 0:
        direction = 'up'
    else:
        direction = 'down'
    return {
        'direction': direction,
        'delta': delta,
        'pct': pct,
        'prev': prev_val,
        'last': last_val,
        'first': first_val,
        'points': [v for _, v in pts],
    }


def _resolve_patient_and_card(
    client: C1ReadOnlyClient,
    patient_key: str,
    card_key: str,
    card_number: str,
    patient_name: str,
    person_id: str = '',
) -> tuple[str, str, str, str]:
    """Resolve patient_key, card_key, patient_name, card_number when opened from saved NIV."""
    pk = (patient_key or '').strip()
    ck = (card_key or '').strip()
    pname = (patient_name or '').strip()
    cnum = (card_number or '').strip()

    # Personal ID is unique — most reliable when the form is already filled
    if not pk and re.sub(r'\D', '', person_id or ''):
        try:
            by_pid = client.find_patients_by_person_id(person_id)
        except C1ODataError:
            by_pid = []
        if by_pid:
            pk = by_pid[0]['patient_key']
            pname = by_pid[0].get('patient_name') or pname

    if not pk and (cnum or pname):
        hits = client.bridge_search_patients(cnum or pname)
        if not hits and cnum and pname:
            hits = client.bridge_search_patients(pname)
        if hits:
            pk = hits[0].get('patient_key', '')
            ck = ck or hits[0].get('card_key', '')
            pname = hits[0].get('patient_name', '') or pname
            cnum = hits[0].get('card_number', '') or cnum

    if pk and not pname:
        try:
            pat = client.get_json(f"Catalog_Картотека(guid'{pk}')", {'$select': 'Ref_Key,Description'})
            pname = str(pat.get('Description') or '').strip()
        except C1ODataError:
            pass

    if pk and not ck:
        try:
            cards = client.get_json(
                'Catalog_МедицинскиеКарты',
                {
                    '$filter': f"Пациент_Key eq guid'{pk}' and DeletionMark eq false",
                    '$select': 'Ref_Key,Description,НомерКартыПредставление,Дата,ДатаЗакрытия',
                    '$top': '30',
                },
            ).get('value', [])
            cards.sort(key=lambda x: str(x.get('Дата') or ''), reverse=True)
            chosen = None
            if cnum:
                chosen = next(
                    (c for c in cards if cnum in str(c.get('НомерКартыПредставление') or c.get('Description') or '')),
                    None,
                )
            if chosen is None and cards:
                chosen = next((c for c in cards if c.get('ДатаЗакрытия') == EMPTY_DATE), cards[0])
            if chosen:
                ck = chosen.get('Ref_Key', '')
                cnum = str(chosen.get('НомерКартыПредставление') or chosen.get('Description') or '').strip() or cnum
        except C1ODataError:
            pass

    return pk, ck, pname, cnum


def _fetch_register_rows(client: C1ReadOnlyClient, patient_key: str, card_key: str) -> list[dict[str, Any]]:
    select_cols = (
        'Recorder,Period,Active,ВидРезультата_Key,ЕдиницаИзмерения_Key,'
        'ЗначениеПоказателяЗдоровья,ЗначениеПоказателяЗдоровья_Type,'
        'ЗначениеПоказателяЗдоровьяМинимум,ЗначениеПоказателяЗдоровьяМаксимум,'
        'Флаг,НомерПП,НеВыводитьНаПечать'
    )
    filt = f"Пациент_Key eq guid'{patient_key}'"
    if card_key:
        filt += f" and МедицинскаяКарта_Key eq guid'{card_key}'"
    rows = client.get_json(
        'InformationRegister_ПоказателиЗдоровья_RecordType',
        {'$filter': filt, '$select': select_cols, '$top': '1000'},
    ).get('value', [])
    if not rows and card_key:
        rows = client.get_json(
            'InformationRegister_ПоказателиЗдоровья_RecordType',
            {'$filter': f"Пациент_Key eq guid'{patient_key}'", '$select': select_cols, '$top': '1000'},
        ).get('value', [])
    return [r for r in rows if r.get('Active', True) is not False and not r.get('НеВыводитьНаПечать')]


def _fetch_doc_templates(client: C1ReadOnlyClient, recorder_keys: list[str]) -> dict[str, tuple[str, str]]:
    """Map Recorder GUID -> (template_name, doc_date)."""
    uniq = sorted({k for k in recorder_keys if k and k != EMPTY_GUID and _GUID_RE.match(k)})
    docs: dict[str, tuple[str, str]] = {}
    tpl_keys: list[str] = []
    for i in range(0, len(uniq), 15):
        chunk = uniq[i:i + 15]
        filt = ' or '.join(f"Ref_Key eq guid'{k}'" for k in chunk)
        try:
            vals = client.get_json(
                'Document_МедицинскийДокумент',
                {'$filter': filt, '$select': 'Ref_Key,Date,бит_ДатаВШаблоне,ШаблонМедицинскогоДокумента_Key'},
            ).get('value', [])
        except C1ODataError:
            continue
        for d in vals:
            rk = d.get('Ref_Key', '')
            tk = d.get('ШаблонМедицинскогоДокумента_Key', '')
            dt = d.get('бит_ДатаВШаблоне') or d.get('Date') or ''
            if dt == EMPTY_DATE:
                dt = d.get('Date') or ''
            if rk:
                docs[rk] = (tk, str(dt))
                if tk and tk != EMPTY_GUID:
                    tpl_keys.append(tk)
    tpl_names = client.fetch_names_by_keys('Catalog_ШаблоныМедицинскихДокументов', tpl_keys)
    return {rk: (tpl_names.get(tk, ''), dt) for rk, (tk, dt) in docs.items()}


def _build_panel_matrix(runs: list[dict[str, Any]]) -> dict[str, Any]:
    """Assemble chronological columns + indicator rows + trends for a set of lab runs."""
    runs_sorted = sorted(runs, key=lambda r: r['iso'])
    columns: list[dict[str, Any]] = []
    for run in runs_sorted:
        run_dt = _parse_dt(run['iso'])
        run_inds = {m['ind_key'] for m in run['items']}
        merged = False
        if columns and run_dt is not None:
            prev = columns[-1]
            prev_dt = prev['_dt']
            if prev_dt is not None and abs((run_dt - prev_dt).total_seconds()) <= MERGE_WINDOW_SECONDS:
                if not (prev['_inds'] & run_inds):
                    prev['_inds'] |= run_inds
                    prev['_items'].extend(run['items'])
                    if run['template'] and run['template'] not in prev['templates']:
                        prev['templates'].append(run['template'])
                    merged = True
        if not merged:
            dt_obj = run_dt
            columns.append({
                'iso': run['iso'],
                'date_short': dt_obj.strftime('%d.%m') if dt_obj else run['iso'][:10],
                'time_short': dt_obj.strftime('%H:%M') if dt_obj else '',
                'full_label': dt_obj.strftime('%d.%m.%Y %H:%M') if dt_obj else run['iso'],
                'templates': [run['template']] if run['template'] else [],
                '_dt': dt_obj,
                '_inds': set(run_inds),
                '_items': list(run['items']),
            })

    row_meta: dict[str, dict[str, Any]] = {}
    for col_idx, col in enumerate(columns):
        for it in col['_items']:
            ik = it['ind_key']
            if ik not in row_meta:
                row_meta[ik] = {
                    'key': ik,
                    'name': it['name'],
                    'unit': it['unit'],
                    'norm': it['norm'],
                    'order': it['order'],
                    'cells': [None] * len(columns),
                    'has_abnormal': False,
                }
            rm = row_meta[ik]
            if not rm['unit'] and it['unit']:
                rm['unit'] = it['unit']
            if not rm['norm'] and it['norm']:
                rm['norm'] = it['norm']
            rm['cells'][col_idx] = {'value': it['value'], 'num': it['num'], 'flag': it['flag']}
            if it['flag']:
                rm['has_abnormal'] = True

    rows = sorted(row_meta.values(), key=lambda r: (r['order'], r['name']))
    for r in rows:
        r['trend'] = _compute_trend(r['cells'])
    clean_cols = [
        {'iso': c['iso'], 'date_short': c['date_short'], 'time_short': c['time_short'],
         'full_label': c['full_label'], 'templates': c['templates']}
        for c in columns
    ]
    return {'columns': clean_cols, 'rows': rows, 'run_count': len(runs_sorted)}


def fetch_patient_lab_dynamics(
    client: C1ReadOnlyClient,
    patient_key: str = '',
    card_key: str = '',
    card_number: str = '',
    patient_name: str = '',
    person_id: str = '',
) -> dict[str, Any]:
    """Fetch and structure all lab analyses dynamics for one patient/card."""
    pk, ck, pname, cnum = _resolve_patient_and_card(client, patient_key, card_key, card_number, patient_name, person_id)
    if not pk:
        return {'found': False, 'patient_name': pname, 'card_number': cnum, 'panels': [], 'total_runs': 0}

    raw_rows = _fetch_register_rows(client, pk, ck)
    if not raw_rows:
        return {'found': True, 'patient_key': pk, 'card_key': ck, 'patient_name': pname,
                'card_number': cnum, 'panels': [], 'total_runs': 0}

    ind_map = client.fetch_names_by_keys(
        'ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья',
        [r.get('ВидРезультата_Key', '') for r in raw_rows],
    )
    unit_map = client.fetch_names_by_keys(
        'Catalog_ЕдиницыИзмеренияПоказателей',
        [r.get('ЕдиницаИзмерения_Key', '') for r in raw_rows],
    )
    val_ref_keys = [
        str(r.get('ЗначениеПоказателяЗдоровья') or '')
        for r in raw_rows
        if 'ЗначенияПоказателейЗдоровья' in str(r.get('ЗначениеПоказателяЗдоровья_Type') or '')
    ]
    val_ref_map = client.fetch_names_by_keys('Catalog_ЗначенияПоказателейЗдоровья', val_ref_keys) if val_ref_keys else {}
    doc_info = _fetch_doc_templates(client, [str(r.get('Recorder') or '') for r in raw_rows])

    runs_by_rec: dict[str, dict[str, Any]] = {}
    for row in raw_rows:
        rec = str(row.get('Recorder') or '') or str(row.get('Period') or '')
        tpl_name, doc_dt = doc_info.get(rec, ('', ''))
        iso = str(row.get('Period') or doc_dt or '')
        ik = row.get('ВидРезультата_Key', '')
        raw_val = str(row.get('ЗначениеПоказателяЗдоровья') or '').strip()
        if not ik or not raw_val:
            continue
        vtype = str(row.get('ЗначениеПоказателяЗдоровья_Type') or '')
        disp = val_ref_map.get(raw_val, raw_val) if 'ЗначенияПоказателейЗдоровья' in vtype else raw_val
        if 'Catalog_' in vtype and disp == raw_val and len(raw_val) == 36:
            continue
        vmin = str(row.get('ЗначениеПоказателяЗдоровьяМинимум') or '').strip()
        vmax = str(row.get('ЗначениеПоказателяЗдоровьяМаксимум') or '').strip()
        norm = f'{vmin} – {vmax}'.strip(' –') if (vmin or vmax) else ''
        num = _parse_num(disp)
        flag = _detect_flag(str(row.get('Флаг') or ''), num, vmin, vmax)
        run = runs_by_rec.setdefault(rec, {'recorder': rec, 'iso': iso, 'template': tpl_name, 'items': []})
        run['items'].append({
            'ind_key': ik,
            'name': ind_map.get(ik, '') or 'მაჩვენებელი',
            'unit': unit_map.get(row.get('ЕдиницаИзмерения_Key', ''), ''),
            'norm': norm,
            'value': disp,
            'num': num,
            'flag': flag,
            'order': int(row.get('НомерПП') or 999),
        })

    grouped: dict[str, list[dict[str, Any]]] = {pid: [] for pid, _, _ in PANEL_DEFS}
    grouped['other'] = []
    all_runs = list(runs_by_rec.values())
    for run in all_runs:
        pid = _classify_panel(run['template'], [it['name'] for it in run['items']])
        grouped[pid].append(run)

    panel_labels = {pid: label for pid, label, _ in PANEL_DEFS}
    panel_labels['other'] = 'სხვა ანალიზები'
    panels: list[dict[str, Any]] = []
    for pid in [p for p, _, _ in PANEL_DEFS] + ['other']:
        if grouped[pid]:
            mat = _build_panel_matrix(grouped[pid])
            panels.append({'id': pid, 'label': panel_labels[pid], **mat})
    if all_runs:
        mat_all = _build_panel_matrix(all_runs)
        panels.append({'id': 'all', 'label': 'ყველა ანალიზი', **mat_all})

    return {
        'found': True,
        'patient_key': pk,
        'card_key': ck,
        'patient_name': pname,
        'card_number': cnum,
        'total_runs': len(all_runs),
        'panels': panels,
    }
