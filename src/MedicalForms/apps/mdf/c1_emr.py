"""Read-only 1C Clinical EMR service layer for `ramaz.ge` (Phase 1 Hospital Portal).

Provides:
- Inpatient Post (active / transferred / discharged by department)
- Global 1C patient search (11-digit personal ID, card number, RAM-indexed catalog)
- Full Electronic Medical Record (all cards + 1C folder hierarchy + CDA documents + Form 066/u)
- ШМД medical templates & ICD-10 catalog lookup
"""
from __future__ import annotations

import datetime
import re
from typing import Any

from .c1_cda_rich import decode_c1_document
from .c1_client import EMPTY_DATE, EMPTY_GUID, C1ODataError, C1ReadOnlyClient, _calc_age

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def _days_ago_iso(days: int) -> str:
    return (datetime.datetime.now() - datetime.timedelta(days=days)).strftime('%Y-%m-%dT00:00:00')


def _build_template_folders(tpl_items: list[dict[str, Any]]) -> dict[str, dict[str, str]]:
    by_key = {t.get('Ref_Key', ''): t for t in tpl_items if t.get('Ref_Key')}
    out: dict[str, dict[str, str]] = {}
    for rk, item in by_key.items():
        if item.get('IsFolder'):
            continue
        chain: list[str] = []
        cur = item.get('Parent_Key', '')
        guard = 0
        while cur and cur != EMPTY_GUID and cur in by_key and guard < 10:
            p_obj = by_key[cur]
            nm = str(p_obj.get('Description') or '').strip()
            if nm:
                chain.append(nm)
            cur = p_obj.get('Parent_Key', '')
            guard += 1
        out[rk] = {
            'root': chain[-1] if chain else '2. სამედიცინო დოკუმენტები',
            'sub': chain[0] if len(chain) > 1 else '',
        }
    return out


def emr_get_lookups(client: C1ReadOnlyClient) -> dict[str, Any]:
    """Load and cache 1C hospital reference catalogs + ШМД folder hierarchy (10m TTL)."""
    def _load() -> dict[str, Any]:
        specs = (
            ('departments', 'Catalog_СтруктураПредприятия', 'Ref_Key,Description,СокращенноеНаименование,Актуальность,DeletionMark', '1000'),
            ('wards', 'Catalog_Палаты', 'Ref_Key,Description,Палата,Отделение_Key', '1000'),
            ('card_types', 'Catalog_ТипыМедицинскихКарт', 'Ref_Key,Description,УсловияОказанияПомощи', '500'),
            ('history_statuses', 'Catalog_бит_СтатусыИсторииГоспитализации', 'Ref_Key,Description', '200'),
            ('templates', 'Catalog_ШаблоныМедицинскихДокументов', 'Ref_Key,Description,Parent_Key,ТипШаблона,бит_Форма100,Актуальность,IsFolder,исПодразделение_Key,DeletionMark', '5000'),
            ('users', 'Catalog_Пользователи', 'Ref_Key,Description,Недействителен', '5000'),
            ('employees', 'Catalog_Сотрудники', 'Ref_Key,Description,Подразделение_Key,Актуальность', '5000'),
        )
        lookups: dict[str, Any] = {}
        for name, entity, select, top in specs:
            mp: dict[str, str] = {}
            items: list[dict[str, Any]] = []
            try:
                for row in client.get_json(entity, {'$select': select, '$top': top}).get('value', []):
                    rk = row.get('Ref_Key', '')
                    if rk:
                        mp[rk] = str(row.get('Description') or '')
                        items.append(row)
            except C1ODataError as exc:
                if name == 'departments' and exc.status in (0, 401):
                    raise
            lookups[name] = mp
            lookups[f'{name}_items'] = items
        lookups['template_folders'] = _build_template_folders(lookups.get('templates_items', []))
        return lookups

    return client._cached('emr_lookups', 600, _load)


def emr_departments_list(client: C1ReadOnlyClient) -> list[dict[str, Any]]:
    lookups = emr_get_lookups(client)
    depts = [
        {
            'ref_key': d.get('Ref_Key', ''),
            'name': str(d.get('Description') or ''),
            'short_name': str(d.get('СокращенноеНаименование') or ''),
            'active': bool(d.get('Актуальность', True)),
        }
        for d in lookups.get('departments_items', [])
        if not d.get('DeletionMark') and d.get('Description')
    ]
    active = [d for d in depts if d['active']]
    if active:
        depts = active
    counts: dict[str, int] = {}
    for d in depts:
        counts[d['name']] = counts.get(d['name'], 0) + 1
    seen: dict[str, int] = {}
    for d in depts:
        if counts[d['name']] > 1:
            seen[d['name']] = seen.get(d['name'], 0) + 1
            sfx = d['short_name'] if (d['short_name'] and d['short_name'] != d['name']) else f"#{seen[d['name']]}"
            d['display_name'] = f"{d['name']} ({sfx})"
        else:
            d['display_name'] = d['name']
    depts.sort(key=lambda x: x['display_name'])
    return depts


def _fetch_birth_dates(client: C1ReadOnlyClient, pkeys: list[str]) -> dict[str, str]:
    uniq = [k for k in dict.fromkeys(pkeys) if k and k != EMPTY_GUID]
    latest: dict[str, tuple[str, str]] = {}
    for i in range(0, len(uniq), 12):
        chunk = uniq[i:i + 12]
        filt = ' or '.join(f"Пациент_Key eq guid'{k}'" for k in chunk)
        try:
            rows = client.get_json(
                'InformationRegister_ДанныеПациентов_RecordType',
                {'$filter': filt, '$select': 'Period,Пациент_Key,ДатаРождения', '$top': '100'},
            ).get('value', [])
            for r in rows:
                pk, bd, per = r.get('Пациент_Key', ''), str(r.get('ДатаРождения') or ''), str(r.get('Period') or '')
                if pk and bd and bd != EMPTY_DATE and (pk not in latest or per >= latest[pk][0]):
                    latest[pk] = (per, bd)
        except C1ODataError:
            pass
    return {pk: v[1] for pk, v in latest.items()}


def _fetch_cards_full(client: C1ReadOnlyClient, card_keys: list[str]) -> dict[str, dict[str, Any]]:
    uniq = [k for k in dict.fromkeys(card_keys) if k and k != EMPTY_GUID]
    out: dict[str, dict[str, Any]] = {}
    for i in range(0, len(uniq), 25):
        chunk = uniq[i:i + 25]
        filt = ' or '.join(f"Ref_Key eq guid'{k}'" for k in chunk)
        try:
            rows = client.get_json(
                'Catalog_МедицинскиеКарты',
                {'$filter': filt, '$select': 'Ref_Key,Description,НомерКартыПредставление,Дата,ДатаЗакрытия,Пациент_Key'},
            ).get('value', [])
            for r in rows:
                if r.get('Ref_Key'):
                    out[r['Ref_Key']] = r
        except C1ODataError:
            pass
    return out


def _fetch_post_movements(client: C1ReadOnlyClient, dept_key: str, post_tab: str) -> list[dict[str, Any]]:
    cols = 'Period,Пациент_Key,МедицинскаяКарта_Key,Подразделение_Key,ПредыдущееПодразделение_Key,Палата_Key,ТипДвижения'
    if post_tab == 'transferred':
        for days in (45, 180):
            flt = [f"Period ge datetime'{_days_ago_iso(days)}'"]
            if dept_key and _GUID_RE.match(dept_key):
                flt.append(f"ПредыдущееПодразделение_Key eq guid'{dept_key}'")
            rows = client.get_json(
                'InformationRegister_ДвижениеПациентовВСтационаре_RecordType',
                {'$filter': ' and '.join(flt), '$orderby': 'Period desc', '$select': cols, '$top': '1000'},
            ).get('value', [])
            cand = [
                r for r in rows
                if r.get('ПредыдущееПодразделение_Key') not in ('', None, EMPTY_GUID, r.get('Подразделение_Key'))
            ]
            if cand or days == 180:
                return cand
        return []

    def _load_slice() -> list[dict[str, Any]]:
        try:
            return client.get_json(
                'InformationRegister_ДвижениеПациентовВСтационаре/SliceLast()',
                {'$select': cols},
            ).get('value', [])
        except C1ODataError:
            movs = client.get_json(
                'InformationRegister_ДвижениеПациентовВСтационаре_RecordType',
                {'$filter': f"Period ge datetime'{_days_ago_iso(180)}'", '$orderby': 'Period desc', '$select': cols, '$top': '2500'},
            ).get('value', [])
            movs.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
            seen_k: set[str] = set()
            dedup = []
            for r in movs:
                uk = r.get('МедицинскаяКарта_Key') or r.get('Пациент_Key') or ''
                if uk and uk not in seen_k:
                    seen_k.add(uk)
                    dedup.append(r)
            return dedup

    all_rows = client._cached('emr_inpatient_slice_last', 45, _load_slice)
    if dept_key and _GUID_RE.match(dept_key):
        return [dict(r) for r in all_rows if r.get('Подразделение_Key') == dept_key]
    return [dict(r) for r in all_rows]


def emr_get_inpatients(client: C1ReadOnlyClient, department_key: str = '', post_tab: str = 'active') -> dict[str, Any]:
    """Return Inpatient Post rows for `active`, `transferred`, or `discharged` tab."""
    lookups = emr_get_lookups(client)
    raw_rows = _fetch_post_movements(client, department_key, post_tab)
    discharged_kw = ('выпис', 'выбыл', 'смерт', 'отказ', 'გაწერ')
    raw_rows.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
    pre = []
    seen_stay: set[str] = set()
    for r in raw_rows:
        is_dis = any(m in str(r.get('ТипДвижения') or '').lower() for m in discharged_kw)
        if post_tab == 'active' and is_dis:
            continue
        if post_tab != 'transferred':
            stay_k = r.get('МедицинскаяКарта_Key') or r.get('Пациент_Key') or ''
            if stay_k:
                if stay_k in seen_stay:
                    continue
                seen_stay.add(stay_k)
        r['_is_dis'] = is_dis
        pre.append(r)
    pre = pre[:1000]

    cards_map = _fetch_cards_full(client, [r.get('МедицинскаяКарта_Key', '') for r in pre])
    final = []
    for r in pre:
        card = cards_map.get(r.get('МедицинскаяКарта_Key', ''), {})
        close_dt = '' if (not card.get('ДатаЗакрытия') or card.get('ДатаЗакрытия') == EMPTY_DATE) else str(card.get('ДатаЗакрытия'))
        closed = bool(r.get('_is_dis') or close_dt)
        if (post_tab == 'active' and closed) or (post_tab == 'discharged' and not closed):
            continue
        r['_close_dt'] = close_dt
        r['_closed'] = closed
        final.append(r)

    final = final[:600]
    pkeys = [r.get('Пациент_Key', '') for r in final]
    ckeys = [r.get('МедицинскаяКарта_Key', '') for r in final]
    pnames = client.fetch_names_by_keys('Catalog_Картотека', pkeys)
    att_map = client._fetch_attending_doctors(ckeys)
    bmap = _fetch_birth_dates(client, pkeys)

    items = []
    for r in final:
        pk, ck = r.get('Пациент_Key', ''), r.get('МедицинскаяКарта_Key', '')
        card, bd = cards_map.get(ck, {}), bmap.get(pk, '')
        items.append({
            'patient_key': pk,
            'patient_name': pnames.get(pk, '—'),
            'age': _calc_age(bd),
            'birth_date': bd,
            'card_key': ck,
            'card_number': card.get('НомерКартыПредставление') or card.get('Description') or '',
            'card_open_date': card.get('Дата', ''),
            'card_close_date': r.get('_close_dt', ''),
            'department_name': lookups['departments'].get(r.get('Подразделение_Key', ''), ''),
            'prev_department_name': lookups['departments'].get(r.get('ПредыдущееПодразделение_Key', ''), ''),
            'ward_name': lookups['wards'].get(r.get('Палата_Key', ''), ''),
            'attending_doctor': att_map.get(ck, ''),
            'period': r.get('Period', ''),
            'is_discharged': r.get('_closed', False),
        })
    return {'post_tab': post_tab, 'count': len(items), 'items': items}


def emr_search_patients(client: C1ReadOnlyClient, query: str) -> list[dict[str, Any]]:
    """Search 1C patients by 11-digit personal ID, card number, or RAM-indexed full name."""
    hits = client.search_patients(query)[:100]
    if not hits:
        return []
    pkeys = [h['patient_key'] for h in hits if h.get('patient_key')]
    bmap = _fetch_birth_dates(client, pkeys)
    out = []
    for h in hits:
        pk = h.get('patient_key', '')
        bd = bmap.get(pk, '')
        out.append({
            'patient_key': pk,
            'patient_name': h.get('patient_name', ''),
            'age': _calc_age(bd),
            'birth_date': bd,
            'card_key': h.get('card_key', ''),
            'card_number': h.get('card_number', ''),
            'department_name': '',
            'ward_name': '',
            'attending_doctor': '',
            'period': '',
        })
    return out


def _fetch_doc_statuses(client: C1ReadOnlyClient, doc_keys: list[str]) -> dict[str, str]:
    uniq = [k for k in dict.fromkeys(doc_keys) if k and k != EMPTY_GUID]
    out: dict[str, str] = {}
    for i in range(0, len(uniq), 15):
        chunk = uniq[i:i + 15]
        filt = ' or '.join(f"МедицинскийДокумент_Key eq guid'{k}'" for k in chunk)
        try:
            rows = client.get_json(
                'InformationRegister_СтатусыМедицинскихДокументов',
                {'$filter': filt, '$select': 'МедицинскийДокумент_Key,СтатусТелаДокумента'},
            ).get('value', [])
            for r in rows:
                if r.get('МедицинскийДокумент_Key'):
                    out[r['МедицинскийДокумент_Key']] = str(r.get('СтатусТелаДокумента') or '')
        except C1ODataError:
            pass
    return out


def _fetch_meddocs_for_overview(
    client: C1ReadOnlyClient, patient_key: str, active_card: str, lookups: dict[str, Any], card_num_by_key: dict[str, str],
) -> list[dict[str, Any]]:
    md_filter = f"Пациент_Key eq guid'{patient_key}' and DeletionMark eq false"
    if active_card and active_card != 'all':
        md_filter += f" and МедицинскаяКарта_Key eq guid'{active_card}'"
    raw_docs = client.get_json(
        'Document_МедицинскийДокумент',
        {
            '$filter': md_filter,
            '$orderby': 'Date desc',
            '$top': '800',
            '$select': (
                'Ref_Key,Number,Date,Posted,МедицинскаяКарта_Key,ШаблонМедицинскогоДокумента_Key,'
                'CDAДокумент_Key,Ответственный_Key,бит_Автор_Key,бит_Примечание,'
                'бит_НоменклатурныеГруппыУслуг,бит_ДатаВШаблоне'
            ),
        },
    ).get('value', [])
    tpl_map, tpl_folders, user_map = lookups['templates'], lookups['template_folders'], lookups['users']
    missing_tpls = [
        d.get('ШаблонМедицинскогоДокумента_Key', '') for d in raw_docs
        if d.get('ШаблонМедицинскогоДокумента_Key') not in ('', None, EMPTY_GUID) and d['ШаблонМедицинскогоДокумента_Key'] not in tpl_map
    ]
    extra_tpls = client.fetch_names_by_keys('Catalog_ШаблоныМедицинскихДокументов', missing_tpls) if missing_tpls else {}
    status_map = _fetch_doc_statuses(client, [d.get('Ref_Key', '') for d in raw_docs])

    out = []
    for d in raw_docs:
        rk, tk = d.get('Ref_Key', ''), d.get('ШаблонМедицинскогоДокумента_Key', '')
        ak = d.get('бит_Автор_Key') or d.get('Ответственный_Key') or ''
        finfo = tpl_folders.get(tk, {'root': '2. სამედიცინო დოკუმენტები', 'sub': ''})
        tname = tpl_map.get(tk) or extra_tpls.get(tk) or 'სამედიცინო დოკუმენტი'
        root_folder = '1. მომსახურებების დანიშვნა' if ('მომსახურებების დანიშვნა' in tname and not finfo['root'].startswith('1.')) else finfo['root']
        ck = d.get('МедицинскаяКарта_Key', '')
        out.append({
            'ref_key': rk,
            'number': d.get('Number', ''),
            'date': d.get('Date', ''),
            'template_date': '' if d.get('бит_ДатаВШаблоне') == EMPTY_DATE else d.get('бит_ДатаВШаблоне', ''),
            'posted': bool(d.get('Posted')),
            'doc_status': status_map.get(rk, ''),
            'card_key': ck,
            'card_number': card_num_by_key.get(ck, ''),
            'template_key': tk,
            'template_name': tname,
            'folder_name': root_folder,
            'subfolder_name': finfo['sub'],
            'service_group': d.get('бит_НоменклатурныеГруппыУслуг', ''),
            'author': user_map.get(ak, ''),
        })
    out.sort(key=lambda x: str(x.get('template_date') or x.get('date') or ''))
    return out


def _fetch_card_episodes(client: C1ReadOnlyClient, patient_key: str, card_key: str, dept_map: dict[str, str]) -> tuple[list, list, list]:
    scope_flt = (
        f"Пациент_Key eq guid'{patient_key}' and DeletionMark eq false"
        if (not card_key or card_key == 'all')
        else f"МедицинскаяКарта_Key eq guid'{card_key}' and DeletionMark eq false"
    )
    forms_066, hosps, discharges = [], [], []
    try:
        rows = client.get_json(
            'Document_Форма066у',
            {
                '$filter': scope_flt, '$top': '30',
                '$select': 'Ref_Key,Number,Date,Posted,ДатаПоступления,ДатаВыписки,бит_НомерИстории,бит_НомерКейса,бит_EHRID,бит_КлиническийДиагноз,ДиагнозКлиническийЗаключительныйПроизвольно',
            },
        ).get('value', [])
        for f in rows:
            forms_066.append({
                'ref_key': f.get('Ref_Key', ''), 'number': f.get('Number', ''), 'date': f.get('Date', ''),
                'history_number': f.get('бит_НомерИстории', ''), 'case_number': f.get('бит_НомерКейса', ''),
                'ehr_id': f.get('бит_EHRID', ''),
                'clinical_diagnosis': f.get('бит_КлиническийДиагноз') or f.get('ДиагнозКлиническийЗаключительныйПроизвольно') or '',
            })
        forms_066.sort(key=lambda x: str(x.get('date') or ''), reverse=True)
    except C1ODataError:
        pass
    try:
        hrows = client.get_json(
            'Document_Госпитализация',
            {'$filter': scope_flt, '$top': '30', '$select': 'Ref_Key,Number,Date,ДатаГоспитализации,ПодразделениеПриемник_Key,бит_НомерКейса,бит_Жалобы,исДиагнозПриПоступленииПроизвольно'},
        ).get('value', [])
        for h in hrows:
            hosps.append({
                'ref_key': h.get('Ref_Key', ''), 'number': h.get('Number', ''),
                'date': h.get('ДатаГоспитализации') or h.get('Date', ''),
                'department': dept_map.get(h.get('ПодразделениеПриемник_Key', ''), ''),
                'case_number': h.get('бит_НомерКейса', ''), 'complaints': h.get('бит_Жалобы', ''),
                'diagnosis': h.get('исДиагнозПриПоступленииПроизвольно', ''),
            })
        hosps.sort(key=lambda x: str(x.get('date') or ''), reverse=True)
    except C1ODataError:
        pass
    try:
        drows = client.get_json(
            'Document_ВыпискаИзСтационара',
            {'$filter': scope_flt, '$top': '30', '$select': 'Ref_Key,Number,Date,ДатаВыписки,бит_КлиническийДиагноз,ДиагнозКлиническийЗаключительныйПроизвольно,Комментарий'},
        ).get('value', [])
        for ds in drows:
            discharges.append({
                'ref_key': ds.get('Ref_Key', ''), 'number': ds.get('Number', ''),
                'date': ds.get('ДатаВыписки') or ds.get('Date', ''),
                'diagnosis': ds.get('бит_КлиническийДиагноз') or ds.get('ДиагнозКлиническийЗаключительныйПроизвольно') or '',
                'comment': ds.get('Комментарий', ''),
            })
        discharges.sort(key=lambda x: str(x.get('date') or ''), reverse=True)
    except C1ODataError:
        pass
    return forms_066, hosps, discharges


def emr_get_patient_overview(client: C1ReadOnlyClient, patient_key: str, selected_card_key: str = '') -> dict[str, Any]:
    """Full EMR overview for a 1C patient across current & historical cards."""
    lookups = emr_get_lookups(client)
    pat = client.get_json(f"Catalog_Картотека(guid'{patient_key}')", {'$select': 'Ref_Key,Description,Code'})
    demo = client._fetch_demographics(patient_key)
    person_id = client._fetch_passport_id(patient_key)
    phone, _ = client._fetch_phone_and_address(patient_key)

    cards_raw = client.get_json(
        'Catalog_МедицинскиеКарты',
        {
            '$filter': f"Пациент_Key eq guid'{patient_key}' and DeletionMark eq false",
            '$top': '100',
            '$select': 'Ref_Key,Description,НомерКартыПредставление,Дата,ДатаЗакрытия,ТипМедицинскойКарты_Key,бит_СтатусИстории_Key',
        },
    ).get('value', [])
    cards = [{
        'ref_key': c.get('Ref_Key', ''),
        'number': c.get('НомерКартыПредставление') or c.get('Description') or '',
        'date': c.get('Дата', ''),
        'close_date': '' if c.get('ДатаЗакрытия') == EMPTY_DATE else c.get('ДатаЗакрытия', ''),
        'type_name': lookups['card_types'].get(c.get('ТипМедицинскойКарты_Key', ''), ''),
        'status_name': lookups['history_statuses'].get(c.get('бит_СтатусИстории_Key', ''), ''),
    } for c in cards_raw]
    cards.sort(key=lambda x: str(x.get('date') or ''), reverse=True)
    card_num_by_key = {c['ref_key']: c['number'] for c in cards if c['ref_key']}

    active_card = selected_card_key or (cards[0]['ref_key'] if cards else '')
    med_docs: list[dict[str, Any]] = []
    try:
        med_docs = _fetch_meddocs_for_overview(client, patient_key, active_card, lookups, card_num_by_key)
    except C1ODataError:
        pass
    forms_066, hosps, discharges = _fetch_card_episodes(client, patient_key, active_card, lookups['departments'])

    bd = '' if demo.get('ДатаРождения') == EMPTY_DATE else str(demo.get('ДатаРождения') or '')
    return {
        'patient': {
            'ref_key': pat.get('Ref_Key', patient_key),
            'name': pat.get('Description', ''),
            'code': pat.get('Code', ''),
            'birth_date': bd,
            'age': _calc_age(bd),
            'gender': demo.get('Пол', ''),
            'person_id': person_id,
            'phone': phone,
        },
        'cards': cards,
        'active_card_key': active_card,
        'medical_documents': med_docs,
        'forms_066': forms_066,
        'hospitalizations': hosps,
        'discharges': discharges,
    }


def _resolve_meddoc_labs(client: C1ReadOnlyClient, doc: dict[str, Any], doc_key: str) -> list[dict[str, Any]]:
    raw_vitals = list(doc.get('ПоказателиЗдоровья') or [])
    if not raw_vitals:
        ck, pk = doc.get('МедицинскаяКарта_Key', ''), doc.get('Пациент_Key', '')
        if ck and ck != EMPTY_GUID and pk and pk != EMPTY_GUID:
            try:
                reg = client.get_json(
                    'InformationRegister_ПоказателиЗдоровья_RecordType',
                    {
                        '$filter': f"МедицинскаяКарта_Key eq guid'{ck}' and Пациент_Key eq guid'{pk}'",
                        '$top': '500',
                        '$select': 'Recorder,ВидРезультата_Key,ЕдиницаИзмерения_Key,ЗначениеПоказателяЗдоровья,ЗначениеПоказателяЗдоровья_Type,ЗначениеПоказателяЗдоровьяМинимум,ЗначениеПоказателяЗдоровьяМаксимум,Флаг,НомерПП',
                    },
                ).get('value', [])
                matched = sorted(
                    (r for r in reg if str(r.get('Recorder') or '').lower() == doc_key.lower()),
                    key=lambda x: int(x.get('НомерПП') or 0),
                )
                raw_vitals = [{
                    'Показатель_Key': r.get('ВидРезультата_Key', ''),
                    'ЕдиницаИзмерения_Key': r.get('ЕдиницаИзмерения_Key', ''),
                    'Значение': r.get('ЗначениеПоказателяЗдоровья', ''),
                    'Значение_Type': r.get('ЗначениеПоказателяЗдоровья_Type', ''),
                    'ЗначениеМинимум': r.get('ЗначениеПоказателяЗдоровьяМинимум', ''),
                    'ЗначениеМаксимум': r.get('ЗначениеПоказателяЗдоровьяМаксимум', ''),
                    'Флаг': r.get('Флаг', ''),
                } for r in matched]
            except C1ODataError:
                pass
    if not raw_vitals:
        return []
    imap = client.fetch_names_by_keys('ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья', [v.get('Показатель_Key', '') for v in raw_vitals])
    umap = client.fetch_names_by_keys('Catalog_ЕдиницыИзмеренияПоказателей', [v.get('ЕдиницаИзмерения_Key', '') for v in raw_vitals])
    vrefs = [str(v.get('Значение') or '') for v in raw_vitals if 'ЗначенияПоказателейЗдоровья' in str(v.get('Значение_Type') or '')]
    vmap = client.fetch_names_by_keys('Catalog_ЗначенияПоказателейЗдоровья', vrefs) if vrefs else {}
    out = []
    for v in raw_vitals:
        rv = str(v.get('Значение') or '').strip()
        disp = vmap.get(rv, rv) if 'ЗначенияПоказателейЗдоровья' in str(v.get('Значение_Type') or '') else rv
        vmin, vmax = str(v.get('ЗначениеМинимум') or '').strip(), str(v.get('ЗначениеМаксимум') or '').strip()
        norm = str(v.get('бит_Норма') or '').strip() or (f'{vmin} – {vmax}'.strip(' –') if (vmin or vmax) else '')
        flg = str(v.get('Флаг') or '').strip()
        abn = bool(v.get('бит_ЕстьОтклонениеОтНормы')) or flg.upper() in ('H', 'L', 'HH', 'LL', 'A', 'HIGH', 'LOW', '↑', '↓')
        out.append({
            'name': imap.get(v.get('Показатель_Key', ''), '') or 'მაჩვენებელი',
            'value': disp, 'unit': umap.get(v.get('ЕдиницаИзмерения_Key', ''), ''),
            'norm': norm, 'flag': flg, 'out_of_range': abn,
        })
    return out


def _resolve_meddoc_cda(client: C1ReadOnlyClient, doc: dict[str, Any], doc_key: str) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    def _by_cda_key(ck: str, src: str) -> tuple[dict[str, Any] | None, dict[str, Any]]:
        try:
            obj = client.get_json(f"Catalog_CDAДокументы(guid'{ck}')", {'$select': 'Ref_Key,Description,ТелоДокумента_Base64Data,ТелоДокумента_Type'})
            b64 = obj.get('ТелоДокумента_Base64Data')
            return (decode_c1_document(b64_data=b64) if b64 else None), {'ref_key': ck, 'source': src}
        except C1ODataError as exc:
            return None, {'error': exc.message, 'source': src}

    ck = doc.get('CDAДокумент_Key', '')
    dec, meta = _by_cda_key(ck, 'CDAДокументы') if (ck and ck != EMPTY_GUID) else (None, {})
    if not dec or not dec.get('ok'):
        try:
            srows = client.get_json(
                'InformationRegister_CDAДокументыНазначенныхУслуг',
                {'$filter': f"МедицинскийДокумент_Key eq guid'{doc_key}'", '$select': 'CDAДокумент_Key,ПорядковыйНомер', '$top': '10'},
            ).get('value', [])
            valid = sorted((r for r in srows if r.get('CDAДокумент_Key') not in ('', None, EMPTY_GUID)), key=lambda x: int(x.get('ПорядковыйНомер') or 0))
            if valid:
                dec, meta = _by_cda_key(valid[0]['CDAДокумент_Key'], 'CDAДокументыНазначенныхУслуг')
        except C1ODataError:
            pass
    if not dec or not dec.get('ok'):
        try:
            arows = client.get_json(
                'InformationRegister_АвтосохраненныеМедицинскиеДокументы',
                {'$filter': f"МедицинскийДокумент_Key eq guid'{doc_key}'", '$select': 'ТелоМедицинскогоДокумента_Base64Data', '$top': '1'},
            ).get('value', [])
            if arows and arows[0].get('ТелоМедицинскогоДокумента_Base64Data'):
                dec = decode_c1_document(b64_data=arows[0]['ТелоМедицинскогоДокумента_Base64Data'])
                meta = {'source': 'АвтосохраненныеМедицинскиеДокументы'}
        except C1ODataError:
            pass
    if not dec or not dec.get('ok'):
        try:
            leg = client.get_json(f"Document_МедицинскийДокумент(guid'{doc_key}')", {'$select': 'ТелоМедицинскогоДокумента_удалить_Base64Data'})
            if leg.get('ТелоМедицинскогоДокумента_удалить_Base64Data'):
                dec = decode_c1_document(b64_data=leg['ТелоМедицинскогоДокумента_удалить_Base64Data'])
                meta = {'source': 'ТелоМедицинскогоДокумента'}
        except C1ODataError:
            pass
    return dec, meta


def emr_get_meddoc_detail(client: C1ReadOnlyClient, doc_key: str) -> dict[str, Any]:
    """Fetch complete 1C `Document_МедицинскийДокумент` with CDA body, labs, diagnoses, services & files."""
    lookups = emr_get_lookups(client)
    doc = client.get_json(
        f"Document_МедицинскийДокумент(guid'{doc_key}')",
        {
            '$select': (
                'Ref_Key,Number,Date,Posted,МедицинскаяКарта_Key,Пациент_Key,ШаблонМедицинскогоДокумента_Key,'
                'CDAДокумент_Key,Ответственный_Key,бит_Автор_Key,бит_Примечание,бит_НоменклатурныеГруппыУслуг,'
                'бит_ДатаВШаблоне,ДиагнозыПоМКБ10,бит_Диагнозы,НазначенныеУслуги,ВыполненныеУслуги,ПоказателиЗдоровья'
            ),
        },
    )
    icd_keys = [r.get('МКБ10_Key', '') for r in (doc.get('ДиагнозыПоМКБ10') or [])] + [r.get('ICD10_Key', '') for r in (doc.get('бит_Диагнозы') or [])]
    icd_map = client.fetch_names_by_keys('Catalog_МКБ10', icd_keys, field='Description', code_field='Code')
    diagnoses = [{
        'type': r.get('ТипДиагноза', ''),
        'name': icd_map.get(r.get('МКБ10_Key', ''), ''),
        'description': r.get('исОписаниеДиагноза', ''),
    } for r in (doc.get('ДиагнозыПоМКБ10') or [])]
    diagnoses.extend({'type': '', 'name': icd_map.get(r.get('ICD10_Key', ''), ''), 'description': ''} for r in (doc.get('бит_Диагнозы') or []))

    svc_keys = [r.get('Номенклатура_Key', '') for r in (doc.get('НазначенныеУслуги') or []) + (doc.get('ВыполненныеУслуги') or [])]
    svc_map = client.fetch_names_by_keys('Catalog_Номенклатура', svc_keys) if svc_keys else {}
    appointed = [{'name': svc_map.get(r.get('Номенклатура_Key', ''), ''), 'cito': bool(r.get('ЦИТО')), 'planned_time': '' if r.get('ЗапланированноеВремя') == EMPTY_DATE else r.get('ЗапланированноеВремя', '')} for r in (doc.get('НазначенныеУслуги') or [])]
    performed = [{'name': svc_map.get(r.get('Номенклатура_Key', ''), ''), 'date': '' if r.get('ДатаВыполнения') == EMPTY_DATE else r.get('ДатаВыполнения', '')} for r in (doc.get('ВыполненныеУслуги') or [])]

    attachments = []
    try:
        frows = client.get_json(
            'Catalog_Файлы',
            {'$filter': f"ВладелецФайла eq '{doc_key}' and DeletionMark eq false", '$select': 'Ref_Key,Description,ТекущаяВерсия_Key,ТекущаяВерсияРасширение', '$top': '20'},
        ).get('value', [])
        attachments = [{'version_key': fl.get('ТекущаяВерсия_Key', ''), 'name': fl.get('Description', ''), 'ext': str(fl.get('ТекущаяВерсияРасширение') or '').lower().lstrip('.')} for fl in frows if fl.get('ТекущаяВерсия_Key')]
    except C1ODataError:
        pass

    cda_decoded, cda_meta = _resolve_meddoc_cda(client, doc, doc_key)
    tk = doc.get('ШаблонМедицинскогоДокумента_Key', '')
    tname = lookups['templates'].get(tk) or (client.fetch_names_by_keys('Catalog_ШаблоныМедицинскихДокументов', [tk]).get(tk, '') if (tk and tk != EMPTY_GUID) else '')
    return {
        'ref_key': doc.get('Ref_Key', ''),
        'number': doc.get('Number', ''),
        'date': doc.get('Date', ''),
        'template_date': '' if doc.get('бит_ДатаВШаблоне') == EMPTY_DATE else doc.get('бит_ДатаВШаблоне', ''),
        'posted': bool(doc.get('Posted')),
        'status': _fetch_doc_statuses(client, [doc_key]).get(doc_key, ''),
        'template_name': tname or 'სამედიცინო დოკუმენტი',
        'service_group': doc.get('бит_НоменклатурныеГруппыУслуг', ''),
        'author': lookups['users'].get(doc.get('бит_Автор_Key') or doc.get('Ответственный_Key') or '', ''),
        'diagnoses': diagnoses,
        'lab_results': _resolve_meddoc_labs(client, doc, doc_key),
        'appointed_services': appointed,
        'performed_services': performed,
        'attachments': attachments,
        'cda_meta': cda_meta,
        'cda_decoded': cda_decoded,
    }


def emr_get_form066_detail(client: C1ReadOnlyClient, doc_key: str) -> dict[str, Any]:
    """Fetch structured `Document_Форма066у` detail (diagnoses, surgeries, NCSP procedures, meds, recs)."""
    lookups = emr_get_lookups(client)
    emp_map = lookups['employees']
    doc = client.get_json(f"Document_Форма066у(guid'{doc_key}')")

    icd_keys = [doc.get(k, '') for k in ('бит_КлиническийДиагнозКод_Key', 'ДиагнозКлиническийЗаключительный_Key', 'ДиагнозПриемногоОтделения_Key')]
    for sec in ('бит_КлиническиеЗаключительныеДиагнозы', 'СопутствующиеЗаболевания', 'бит_Осложнения'):
        icd_keys.extend(r.get('Диагноз_Key', '') for r in (doc.get(sec) or []))
    icd_map = client.fetch_names_by_keys('Catalog_МКБ10', icd_keys, field='Description', code_field='Code')

    prs = doc.get('бит_ПроцессЛеченияПроцедуры') or []
    ops = doc.get('ХирургическиеОперации') or []
    rec_secs = ('бит_РекИнструментальныеОбследования', 'бит_РекЛабораторныеИсследования', 'бит_РекКонсультацииАмбулатории')
    nom_keys = [r.get('Номенклатура_Key', '') for r in prs] + [r.get('Номенклатура_Key', '') for s in rec_secs for r in (doc.get(s) or [])]
    ncsp_keys = [r.get('NCSP_Key', '') for r in prs]
    cls_keys = [r.get('Статус_Key', '') for r in prs] + [r.get('Специализация_Key', '') for r in prs]
    op_keys = [o.get('Операция_Key', '') for o in ops]
    extra_emp_keys = [r.get('Врач_Key', '') for r in prs if r.get('Врач_Key') not in emp_map] + [o.get('Хирург_Key', '') for o in ops if o.get('Хирург_Key') not in emp_map]

    nom_map = client.fetch_names_by_keys('Catalog_Номенклатура', nom_keys) if nom_keys else {}
    ncsp_map = client.fetch_names_by_keys('Catalog_исNSCP', ncsp_keys, field='Description', code_field='Code') if ncsp_keys else {}
    cls_map = client.fetch_names_by_keys('Catalog_бит_ЗначенияКлассификаторовМинздрав', cls_keys) if cls_keys else {}
    op_map = client.fetch_names_by_keys('Catalog_ОперативныеВмешательства', op_keys) if op_keys else {}
    extra_emps = client.fetch_names_by_keys('Catalog_Сотрудники', extra_emp_keys) if extra_emp_keys else {}

    procedures = [{
        'type': pr.get('Тип', ''),
        'start': '' if pr.get('НачалоПроцедуры') == EMPTY_DATE else pr.get('НачалоПроцедуры', ''),
        'name': nom_map.get(pr.get('Номенклатура_Key', ''), ''),
        'ncsp': ncsp_map.get(pr.get('NCSP_Key', ''), ''),
        'status': cls_map.get(pr.get('Статус_Key', ''), ''),
        'doctor': emp_map.get(pr.get('Врач_Key', '')) or extra_emps.get(pr.get('Врач_Key', ''), ''),
        'result': pr.get('Результат', ''), 'comment': pr.get('Комментарий', ''),
        'meddoc_key': pr.get('МедицинскийДокумент_Key', ''),
    } for pr in prs]
    surgeries = [{
        'start': '' if o.get('ДатаНачалаОперации') == EMPTY_DATE else o.get('ДатаНачалаОперации', ''),
        'name': op_map.get(o.get('Операция_Key', ''), ''),
        'anesthesia': o.get('Анестезия', ''),
        'surgeon': emp_map.get(o.get('Хирург_Key', '')) or extra_emps.get(o.get('Хирург_Key', ''), ''),
    } for o in ops]
    recs = {
        'instrumental': [{'name': nom_map.get(r.get('Номенклатура_Key', ''), '')} for r in (doc.get('бит_РекИнструментальныеОбследования') or [])],
        'lab': [{'name': nom_map.get(r.get('Номенклатура_Key', ''), '') or r.get('Исследование', '')} for r in (doc.get('бит_РекЛабораторныеИсследования') or [])],
        'consultations': [{'name': nom_map.get(r.get('Номенклатура_Key', ''), '')} for r in (doc.get('бит_РекКонсультацииАмбулатории') or [])],
        'other': [{'text': r.get('Рекомендация', '')} for r in (doc.get('бит_РекДругиеРекомендации') or []) if r.get('Рекомендация')],
        'prescriptions': [{'text': r.get('Описание', ''), 'qty': r.get('Количество', '')} for r in (doc.get('бит_РекДругиеНазначения') or [])],
    }
    return {'document': doc, 'icd_map': icd_map, 'procedures': procedures, 'surgeries': surgeries, 'recommendations': recs}


def emr_get_templates(client: C1ReadOnlyClient, search: str = '') -> list[dict[str, Any]]:
    lookups = emr_get_lookups(client)
    q = (search or '').strip().lower()
    out = []
    for t in lookups.get('templates_items', []):
        if t.get('IsFolder') or t.get('DeletionMark'):
            continue
        desc = str(t.get('Description') or '')
        if q and q not in desc.lower():
            continue
        rk = t.get('Ref_Key', '')
        finfo = lookups['template_folders'].get(rk, {'root': '', 'sub': ''})
        out.append({
            'ref_key': rk, 'name': desc, 'folder': finfo['root'], 'subfolder': finfo['sub'],
            'type': t.get('ТипШаблона', ''), 'is_form100': bool(t.get('бит_Форма100')),
            'active': bool(t.get('Актуальность', True)),
        })
    out.sort(key=lambda x: (not x['active'], x['folder'], x['name']))
    return out


def emr_get_template_detail(client: C1ReadOnlyClient, template_key: str) -> dict[str, Any]:
    tpl = client.get_json(
        f"Catalog_ШаблоныМедицинскихДокументов(guid'{template_key}')",
        {'$select': 'Ref_Key,Description,Code,ТипШаблона,ИмяФайла,бит_Форма100,Шаблон_Base64Data'},
    )
    decoded = decode_c1_document(b64_data=tpl.get('Шаблон_Base64Data')) if tpl.get('Шаблон_Base64Data') else None
    params_rows, phrases = [], []
    try:
        params_rows = client.get_json(
            'InformationRegister_ОписаниеШаблоновМедицинскихДокументов',
            {'$filter': f"ШаблонМедицинскогоДокумента_Key eq guid'{template_key}'", '$top': '200'},
        ).get('value', [])
    except C1ODataError:
        pass
    try:
        rel = client.get_json(
            'InformationRegister_ГотовыеФразыДляШаблоновМедицинскихДокументов',
            {'$filter': f"ШаблонМедицинскогоДокумента_Key eq guid'{template_key}'", '$top': '80'},
        ).get('value', [])
        pkeys = [r.get('ГотоваяФраза_Key', '') for r in rel if r.get('ГотоваяФраза_Key')]
        for i in range(0, len(pkeys), 15):
            chunk = pkeys[i:i + 15]
            filt = ' or '.join(f"Ref_Key eq guid'{k}'" for k in chunk)
            phrases.extend(client.get_json('Catalog_ГотовыеФразы', {'$filter': filt, '$select': 'Ref_Key,Description,ПривязкаКПолю,Тело'}).get('value', []))
    except C1ODataError:
        pass
    return {
        'ref_key': tpl.get('Ref_Key', ''), 'name': tpl.get('Description', ''),
        'code': tpl.get('Code', ''), 'type': tpl.get('ТипШаблона', ''),
        'filename': tpl.get('ИмяФайла', ''), 'is_form100': bool(tpl.get('бит_Форма100')),
        'decoded': decoded, 'parameters': params_rows, 'phrases': phrases,
    }


def emr_search_icd10(client: C1ReadOnlyClient, query: str) -> list[dict[str, Any]]:
    q = (query or '').strip()
    if not q:
        return []
    ql = q.lower()

    def _load_icd() -> list[dict[str, str]]:
        rows = client.get_json(
            'Catalog_МКБ10',
            {'$filter': 'DeletionMark eq false and IsFolder eq false', '$select': 'Ref_Key,Code,Description'},
            timeout=60,
        ).get('value', [])
        return [{'ref_key': r.get('Ref_Key', ''), 'code': str(r.get('Code') or ''), 'name': str(r.get('Description') or '')} for r in rows]

    all_icd = client._cached('icd10_catalog', 3600, _load_icd)
    return [it for it in all_icd if ql in it['code'].lower() or ql in it['name'].lower()][:45]
