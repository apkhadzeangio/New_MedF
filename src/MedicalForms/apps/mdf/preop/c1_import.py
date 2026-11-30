"""Read-only 1C lab import layer for Pre-op Stage-1 required labs.

Keeps the frozen clinical engine (`evaluate()`) completely untouched:
- Matches 1C patients strictly by 11-digit Georgian personal number (`person_id`),
  returning a candidate picker whenever personal ID is missing, absent in 1C, or duplicated.
- Uses ONE explicit mapping table (`LAB_MAPPING_TABLE`) with explicit unit conversions
  and zero fuzzy/substring guessing.
- Never writes values without explicit nurse confirmation.
"""
from __future__ import annotations

import datetime
import re
from dataclasses import dataclass
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal, InvalidOperation
from typing import Any, Callable

from ..c1_client import EMPTY_DATE, EMPTY_GUID, C1ODataError, C1ReadOnlyClient
from .registry import rule_value
from .utils import parse_plt_k, parse_wbc_k

C1_PREOP_TIMEOUT = 6
C1_PREOP_CACHE_TTL = 300


class PreopC1Client(C1ReadOnlyClient):
    """Read-only 1C client strictly capping every OData HTTP call to <= 6 seconds."""

    def get_json(self, resource: str, params: dict[str, str] | None = None, timeout: int | None = None) -> dict[str, Any]:
        eff = min(int(timeout or C1_PREOP_TIMEOUT), C1_PREOP_TIMEOUT)
        return super().get_json(resource, params=params, timeout=eff)

CALM_UNAVAILABLE_MSG = '1C ახლა მიუწვდომელია — სცადეთ მოგვიანებით'
UNKNOWN_UNIT_MSG = 'ერთეული გაურკვეველია — შეავსეთ ხელით'
STALE_LABEL = 'ვადაგასულია'

_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
_NUM_RE = re.compile(r'^[+-]?\d+(?:[.,]\d+)?$')


def _norm_key(text: str) -> str:
    return re.sub(r'\s+', ' ', (text or '').strip().lower().replace('μ', 'µ'))


def _clean_float(val: Decimal | float, digits: int = 2) -> float | int:
    f = round(float(val), digits)
    iv = int(round(f))
    return iv if abs(f - iv) < 1e-9 else f


def convert_hb(val: Decimal, unit_norm: str, to_unit: str = 'g/L') -> float | int | None:
    """Explicit Hb conversion between g/L and g/dL."""
    in_gl = unit_norm in ('g/l', 'გ/ლ', 'г/л')
    in_gdl = unit_norm in ('g/dl', 'გ/დლ', 'г/дл')
    if not (in_gl or in_gdl):
        return None
    gl = val if in_gl else (val * Decimal('10'))
    out = gl if to_unit == 'g/L' else (gl / Decimal('10'))
    return _clean_float(out, 2 if to_unit == 'g/dL' else 1)


def convert_creatinine(val: Decimal, unit_norm: str, to_unit: str = 'µmol/L') -> float | int | None:
    """Explicit serum creatinine conversion between µmol/L and mg/dL (factor 88.4)."""
    factor = Decimal(str(rule_value('SCORE_RENAL_CKDEPI_CG')['umol_factor']))
    in_umol = unit_norm in ('µmol/l', 'umol/l', 'mcmol/l', 'მკმოლ/ლ', 'мкмоль/л')
    in_mgdl = unit_norm in ('mg/dl', 'მგ/დლ', 'мг/дл')
    if not (in_umol or in_mgdl):
        return None
    umol = val if in_umol else (val * factor)
    out = umol if to_unit == 'µmol/L' else (umol / factor)
    return _clean_float(out, 2 if to_unit == 'mg/dL' else 1)


def convert_glucose(val: Decimal, unit_norm: str, to_unit: str = 'mmol/L') -> float | int | None:
    """Explicit glucose conversion between mmol/L and mg/dL (factor 18)."""
    in_mmol = unit_norm in ('mmol/l', 'მმოლ/ლ', 'ммоль/л')
    in_mgdl = unit_norm in ('mg/dl', 'მგ/დლ', 'мг/дл')
    if not (in_mmol or in_mgdl):
        return None
    if to_unit == 'mg/dL':
        mgdl = val * Decimal('18') if in_mmol else val
        return _clean_float(mgdl, 1)
    if in_mmol:
        return _clean_float(val, 2)
    gly = rule_value('GLY_GLUCOSE_HBA1C')
    d = val / Decimal('18')
    if d < Decimal(str(gly['gl_red_lo'])):
        q = d.quantize(Decimal('0.01'), rounding=ROUND_FLOOR)
    elif d > Decimal(str(gly['gl_hba1c'])):
        q = d.quantize(Decimal('0.01'), rounding=ROUND_CEILING)
    else:
        q = d.quantize(Decimal('0.01'))
    return _clean_float(q, 2)


def _conv_plt(val: Decimal, unit_norm: str) -> float | int | None:
    k_units = (
        '10^9/l', '10*9/l', '×10^9/l', 'x10^9/l', '10⁹/l', '×10⁹/l',
        '10^3/ul', '10^3/µl', '10*3/ul', '10³/µl', 'k/ul', 'k/µl',
        '10^9/ლ', '×10^9/ლ', 'ათასი/მკლ', '10^9/л', 'тыс/мкл', 'тыс./мкл',
    )
    ul_units = ('/ul', '/µl', '1/ul', '1/µl', 'cells/ul', '/მკლ', '1/მკლ', '/мкл')
    if unit_norm in k_units:
        return parse_plt_k(str(val))
    if unit_norm in ul_units:
        return parse_plt_k(str(val / Decimal('1000')))
    return None


def _conv_wbc(val: Decimal, unit_norm: str) -> float | int | None:
    k_units = (
        '10^9/l', '10*9/l', '×10^9/l', 'x10^9/l', '10⁹/l', '×10⁹/l',
        '10^3/ul', '10^3/µl', '10*3/ul', '10³/µl', 'k/ul', 'k/µl',
        '10^9/ლ', '×10^9/ლ', 'ათასი/მკლ', '10^9/л', 'тыс/мкл', 'тыс./мкл',
    )
    ul_units = ('/ul', '/µl', '1/ul', '1/µl', 'cells/ul', '/მკლ', '1/მკლ', '/мкл')
    if unit_norm in k_units:
        return parse_wbc_k(str(val))
    if unit_norm in ul_units:
        return parse_wbc_k(str(val / Decimal('1000')))
    return None


def _conv_same(digits: int, allowed: tuple[str, ...]) -> Callable[[Decimal, str], float | int | None]:
    def _fn(val: Decimal, unit_norm: str) -> float | int | None:
        return _clean_float(val, digits) if unit_norm in allowed else None
    return _fn


def _conv_fib(val: Decimal, unit_norm: str) -> float | int | None:
    if unit_norm in ('g/l', 'გ/ლ', 'г/л'):
        return _clean_float(val, 2)
    if unit_norm in ('mg/dl', 'მგ/დლ', 'мг/дл'):
        return _clean_float(val / Decimal('100'), 2)
    return None


def _conv_alb(val: Decimal, unit_norm: str) -> float | int | None:
    if unit_norm in ('g/l', 'გ/ლ', 'г/л'):
        return _clean_float(val, 1)
    if unit_norm in ('g/dl', 'გ/დლ', 'г/дл'):
        return _clean_float(val * Decimal('10'), 1)
    return None


def _conv_ctn(val: Decimal, unit_norm: str) -> float | int | None:
    if unit_norm in ('ng/l', 'ნგ/ლ', 'нг/л', 'pg/ml', 'პგ/მლ', 'пг/мл'):
        return _clean_float(val, 1)
    if unit_norm in ('ng/ml', 'ნგ/მლ', 'нг/мл', 'ug/l', 'µg/l', 'მკგ/ლ', 'мкг/л'):
        return _clean_float(val * Decimal('1000'), 1)
    return None


def _conv_ldl(val: Decimal, unit_norm: str) -> float | int | None:
    if unit_norm in ('mmol/l', 'მმოლ/ლ', 'ммоль/л'):
        return _clean_float(val, 2)
    if unit_norm in ('mg/dl', 'მგ/დლ', 'мг/дл'):
        return _clean_float(val / Decimal('38.67'), 2)
    return None


@dataclass(frozen=True)
class LabMappingRow:
    field: str
    label_ka: str
    expected_unit: str
    c1_names: tuple[str, ...]
    converter: Callable[[Decimal, str], float | int | None]
    extra_studies: tuple[tuple[str, str], ...] = ()


# ONE explicit mapping table: 1C indicator name(s) -> pre-op field -> expected unit -> explicit converter.
LAB_MAPPING_TABLE: tuple[LabMappingRow, ...] = (
    LabMappingRow(
        field='hb',
        label_ka='ჰემოგლობინი (Hb)',
        expected_unit='g/L',
        c1_names=(
            'hgb', 'hb', 'hemoglobin', 'ჰემოგლობინი', 'ჰემოგლობინი (hgb)',
            'ჰემოგლობინი (hb)', 'hgb (ჰემოგლობინი)', 'гемоглобин', 'гемоглобин (hgb)',
        ),
        converter=lambda v, u: convert_hb(v, u, 'g/L'),
    ),
    LabMappingRow(
        field='plt',
        label_ka='თრომბოციტები (PLT)',
        expected_unit='×10⁹/L',
        c1_names=(
            'plt', 'platelets', 'თრომბოციტები', 'თრომბოციტები (plt)',
            'plt (თრომბოციტები)', 'тромбоциты', 'тромбоциты (plt)',
        ),
        converter=_conv_plt,
    ),
    LabMappingRow(
        field='wbc',
        label_ka='ლეიკოციტები (WBC)',
        expected_unit='×10⁹/L',
        c1_names=(
            'wbc', 'leukocytes', 'ლეიკოციტები', 'ლეიკოციტები (wbc)',
            'wbc (ლეიკოციტები)', 'лейкоциты', 'лейкоциты (wbc)',
        ),
        converter=_conv_wbc,
    ),
    LabMappingRow(
        field='inr',
        label_ka='INR',
        expected_unit='INR',
        c1_names=(
            'inr', 'pt/inr', 'მნო', 'საერთაშორისო ნორმალიზებული ფარდობა',
            'საერთაშორისო ნორმალიზებული შეფარდება', 'საერთაშორისო ნორმალიზებული ფარდობა (inr)',
            'inr (მნო)', 'мно', 'мно (inr)',
        ),
        converter=_conv_same(2, ('inr', 'მნო', 'мно', 'ratio', 'ერთ', 'ერთ.', 'უერთეულო', 'ед', 'ед.')),
    ),
    LabMappingRow(
        field='fibrinogen',
        label_ka='ფიბრინოგენი',
        expected_unit='g/L',
        c1_names=('fibr', 'fib', 'fibrinogen', 'ფიბრინოგენი', 'ფიბრინოგენი (fibr)', 'ფიბრინოგენი (fib)', 'фибриноген'),
        converter=_conv_fib,
    ),
    LabMappingRow(
        field='creat',
        label_ka='კრეატინინი',
        expected_unit='µmol/L',
        c1_names=(
            'crea', 'creatinine', 'cr', 'კრეატინინი', 'კრეატინინი (crea)',
            'კრეატინინი სისხლში', 'კრეატინინი სისხლში (crea)', 'креатинин', 'креатинин (crea)',
        ),
        converter=lambda v, u: convert_creatinine(v, u, 'µmol/L'),
        extra_studies=(('creat_unit', 'umol'),),
    ),
    LabMappingRow(
        field='glucose',
        label_ka='გლუკოზა',
        expected_unit='mmol/L',
        c1_names=(
            'glu', 'gluc', 'glucose', 'gluc fasting', 'გლუკოზა', 'გლუკოზა (glu)',
            'გლუკოზა (gluc)', 'გლუკოზა უზმოდ', 'გლუკოზა უზმოდ (gluc fasting)',
            'გლუკოზა სისხლში', 'глюкоза', 'глюкоза (glu)',
        ),
        converter=lambda v, u: convert_glucose(v, u, 'mmol/L'),
    ),
    LabMappingRow(
        field='k',
        label_ka='კალიუმი (K⁺)',
        expected_unit='mmol/L',
        c1_names=(
            'k', 'k+', 'potassium', 'კალიუმი', 'კალიუმი (k+)', 'კალიუმი (k)',
            'კალიუმი სისხლში', 'კალიუმი სისხლში (k+)', 'калий', 'калий (k+)',
        ),
        converter=_conv_same(2, ('mmol/l', 'მმოლ/ლ', 'ммоль/л', 'meq/l', 'მეკვ/ლ', 'мэкв/л')),
    ),
    LabMappingRow(
        field='na',
        label_ka='ნატრიუმი (Na⁺)',
        expected_unit='mmol/L',
        c1_names=(
            'na', 'na+', 'sodium', 'ნატრიუმი', 'ნატრიუმი (na+)', 'ნატრიუმი (na)',
            'ნატრიუმი სისხლში', 'ნატრიუმი სისხლში (na+)', 'натрий', 'натрий (na+)',
        ),
        converter=_conv_same(1, ('mmol/l', 'მმოლ/ლ', 'ммоль/л', 'meq/l', 'მეკვ/ლ', 'мэкв/л')),
    ),
    LabMappingRow(
        field='hba1c',
        label_ka='HbA1c',
        expected_unit='%',
        c1_names=(
            'hba1c', 'a1c', 'გლიკირებული ჰემოგლობინი',
            'გლიკირებული ჰემოგლობინი (hba1c)', 'гликированный гемоглобин',
        ),
        converter=_conv_same(2, ('%',)),
    ),
    LabMappingRow(
        field='albumin',
        label_ka='ალბუმინი',
        expected_unit='g/L',
        c1_names=('alb', 'albumin', 'ალბუმინი', 'ალბუმინი (alb)', 'альбумин'),
        converter=_conv_alb,
    ),
    LabMappingRow(
        field='nt_probnp',
        label_ka='NT-proBNP',
        expected_unit='pg/mL',
        c1_names=('nt-probnp', 'ntprobnp', 'pro-bnp', 'probnp', 'ნტ-პრობნპ', 'nt-probnp (პრო-ბნპ)'),
        converter=_conv_same(1, ('pg/ml', 'პგ/მლ', 'пг/мл', 'ng/l', 'ნგ/ლ', 'нг/л')),
    ),
    LabMappingRow(
        field='hs_ctn',
        label_ka='hs-cTn ტროპონინი',
        expected_unit='ng/L',
        c1_names=('hs-ctn', 'hs-ctnt', 'hs-ctni', 'troponin i', 'troponin t', 'ტროპონინი', 'тропонин'),
        converter=_conv_ctn,
    ),
    LabMappingRow(
        field='ferritin',
        label_ka='ფერიტინი',
        expected_unit='ng/mL',
        c1_names=('ferr', 'ferritin', 'ფერიტინი', 'ფერიტინი (ferr)', 'ферритин'),
        converter=_conv_same(1, ('ng/ml', 'ნგ/მლ', 'нг/мл', 'ug/l', 'µg/l', 'მკგ/ლ', 'мкг/л')),
    ),
    LabMappingRow(
        field='tsat',
        label_ka='TSAT',
        expected_unit='%',
        c1_names=('tsat', 'ტრანსფერინის სატურაცია', 'რკინის სატურაცია', 'რკინის სატურაცია (tsat)'),
        converter=_conv_same(1, ('%',)),
    ),
    LabMappingRow(
        field='ldl',
        label_ka='LDL-ქოლესტერინი',
        expected_unit='mmol/L',
        c1_names=('ldl', 'ldl-c', 'ldl cholesterol', 'დსლ ქოლესტერინი', 'ldl-ქოლესტერინი', 'лпнп'),
        converter=_conv_ldl,
    ),
    LabMappingRow(
        field='urine_wbc',
        label_ka='შარდში ლეიკოციტები',
        expected_unit='/მხ.არ',
        c1_names=(
            'შარდის ლეიკოციტები', 'ლეიკოციტები შარდში', 'ლეიკოციტები (შარდი)',
            'urine wbc', 'wbc (urine)', 'лейкоциты в моче',
        ),
        converter=_conv_same(1, ('მხ/არ', '/მხ.არ', 'მხ.არ', 'ხ/ა', 'hpf', '/hpf', 'в п/зр', 'п/зр')),
    ),
)

MAPPING_BY_FIELD: dict[str, LabMappingRow] = {r.field: r for r in LAB_MAPPING_TABLE}
_NAME_TO_ROW: dict[str, LabMappingRow] = {
    _norm_key(alias): row for row in LAB_MAPPING_TABLE for alias in row.c1_names
}


def _parse_strict_decimal(raw: str) -> Decimal | None:
    s = (raw or '').strip().replace(',', '.')
    if not _NUM_RE.match(s):
        return None
    try:
        d = Decimal(s)
    except InvalidOperation:
        return None
    return d if d.is_finite() else None


def _iso_to_date(iso: str) -> datetime.date | None:
    if not iso or iso.startswith('0001-01-01'):
        return None
    m = re.match(r'^(\d{4})-(\d{2})-(\d{2})', iso)
    if not m:
        return None
    try:
        return datetime.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def enrich_candidates(client: C1ReadOnlyClient, items: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Attach date of birth (`dob`) and latest `card_number` to candidate 1C patient records."""
    pkeys = [str(it.get('patient_key') or '') for it in items if _GUID_RE.match(str(it.get('patient_key') or ''))]
    if not pkeys:
        return []
    uniq = list(dict.fromkeys(pkeys))[:20]
    dob_map: dict[str, tuple[str, str]] = {}
    card_map: dict[str, tuple[str, str]] = {}
    for i in range(0, len(uniq), 10):
        chunk = uniq[i:i + 10]
        filt = ' or '.join(f"Пациент_Key eq guid'{k}'" for k in chunk)
        try:
            drows = client.get_json(
                'InformationRegister_ДанныеПациентов_RecordType',
                {'$filter': filt, '$select': 'Period,Пациент_Key,ДатаРождения', '$top': '60'},
                timeout=C1_PREOP_TIMEOUT,
            ).get('value', [])
            for r in drows:
                pk, bd, per = r.get('Пациент_Key', ''), str(r.get('ДатаРождения') or ''), str(r.get('Period') or '')
                if pk and bd and bd != EMPTY_DATE and (pk not in dob_map or per >= dob_map[pk][0]):
                    dob_map[pk] = (per, bd)
        except C1ODataError:
            pass
        try:
            crows = client.get_json(
                'Catalog_МедицинскиеКарты',
                {'$filter': f'({filt}) and DeletionMark eq false', '$select': 'Пациент_Key,НомерКартыПредставление,Description,Дата', '$top': '80'},
                timeout=C1_PREOP_TIMEOUT,
            ).get('value', [])
            for c in crows:
                pk, dt = c.get('Пациент_Key', ''), str(c.get('Дата') or '')
                num = str(c.get('НомерКартыПредставление') or c.get('Description') or '').strip()
                if pk and num and (pk not in card_map or dt >= card_map[pk][0]):
                    card_map[pk] = (dt, num)
        except C1ODataError:
            pass
    by_pk = {str(it.get('patient_key')): it for it in items}
    out = []
    for pk in uniq:
        src = by_pk.get(pk, {})
        bd_dt = _iso_to_date(dob_map.get(pk, ('', ''))[1])
        out.append({
            'patient_key': pk,
            'patient_name': str(src.get('patient_name') or ''),
            'dob': bd_dt.strftime('%d.%m.%Y') if bd_dt else '',
            'card_number': str(src.get('card_number') or card_map.get(pk, ('', ''))[1] or ''),
        })
    return out


def match_or_pick_patient(
    client: C1ReadOnlyClient,
    person_id: str,
    saved_c1_key: str,
    patient_name: str,
    force_pick: bool = False,
) -> dict[str, Any]:
    """Safety-first patient resolution: exact 11-digit personal ID only, never name auto-attach."""
    clean_saved = (saved_c1_key or '').strip()
    if clean_saved and _GUID_RE.match(clean_saved) and not force_pick:
        names = client.fetch_names_by_keys('Catalog_Картотека', [clean_saved])
        cands = enrich_candidates(client, [{'patient_key': clean_saved, 'patient_name': names.get(clean_saved, '')}])
        return {
            'matched': True,
            'patient_key': clean_saved,
            'patient': cands[0] if cands else {'patient_key': clean_saved, 'patient_name': names.get(clean_saved, ''), 'dob': '', 'card_number': ''},
            'candidates': [],
            'reason': 'saved_key',
        }

    pid = re.sub(r'\D', '', person_id or '')
    if len(pid) == 11 and not force_pick:
        hits = client.find_patients_by_person_id(pid)
        if len(hits) == 1:
            cands = enrich_candidates(client, hits)
            return {
                'matched': True,
                'patient_key': hits[0]['patient_key'],
                'patient': cands[0] if cands else hits[0],
                'candidates': [],
                'reason': 'person_id_exact',
            }
        if len(hits) > 1:
            return {
                'matched': False,
                'patient_key': '',
                'patient': None,
                'candidates': enrich_candidates(client, hits),
                'reason': 'duplicate_person_id',
            }

    # Missing personal ID, force_pick, or 0 matches by personal ID -> show candidate picker (never auto-attach!)
    raw_cands = client.bridge_search_patients(patient_name or '') if (patient_name or '').strip() else []
    reason = 'no_person_id' if len(pid) != 11 else ('force_pick' if force_pick else 'person_id_not_found')
    return {
        'matched': False,
        'patient_key': '',
        'patient': None,
        'candidates': enrich_candidates(client, raw_cands[:15]),
        'reason': reason,
    }


def fetch_latest_c1_indicators(client: C1ReadOnlyClient, patient_key: str) -> dict[str, dict[str, Any]]:
    """Fetch newest 1C lab result per mapped field for `patient_key` (cached 5 minutes)."""
    def _load() -> dict[str, dict[str, Any]]:
        select_cols = (
            'Period,Active,ВидРезультата_Key,ЕдиницаИзмерения_Key,'
            'ЗначениеПоказателяЗдоровья,ЗначениеПоказателяЗдоровья_Type,НеВыводитьНаПечать'
        )
        rows = client.get_json(
            'InformationRegister_ПоказателиЗдоровья_RecordType',
            {'$filter': f"Пациент_Key eq guid'{patient_key}'", '$select': select_cols, '$top': '1000'},
            timeout=C1_PREOP_TIMEOUT,
        ).get('value', [])
        active = [r for r in rows if r.get('Active', True) is not False and not r.get('НеВыводитьНаПечать')]
        if not active:
            return {}
        ind_map = client.fetch_names_by_keys(
            'ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья',
            [r.get('ВидРезультата_Key', '') for r in active],
        )
        unit_map = client.fetch_names_by_keys(
            'Catalog_ЕдиницыИзмеренияПоказателей',
            [r.get('ЕдиницаИзмерения_Key', '') for r in active],
        )
        active.sort(key=lambda r: str(r.get('Period') or ''), reverse=True)
        latest: dict[str, dict[str, Any]] = {}
        for r in active:
            ik = r.get('ВидРезультата_Key', '')
            ind_name = (ind_map.get(ik, '') or '').strip()
            row_spec = _NAME_TO_ROW.get(_norm_key(ind_name))
            if row_spec is None or row_spec.field in latest:
                continue
            raw_val = str(r.get('ЗначениеПоказателяЗдоровья') or '').strip()
            if not raw_val or 'Catalog_' in str(r.get('ЗначениеПоказателяЗдоровья_Type') or ''):
                continue
            uk = r.get('ЕдиницаИзмерения_Key', '')
            raw_unit = (unit_map.get(uk, '') or '').strip() if (uk and uk != EMPTY_GUID) else ''
            latest[row_spec.field] = {
                'c1_name': ind_name,
                'raw_value': raw_val,
                'raw_unit': raw_unit,
                'period': str(r.get('Period') or ''),
            }
        return latest

    return client._cached(f'preop_labs:{patient_key}', C1_PREOP_CACHE_TTL, _load)


def _format_current_value(field: str, studies: dict[str, Any]) -> tuple[str, bool]:
    val = studies.get(field)
    if val is None or str(val).strip() == '':
        return '', False
    if field == 'creat':
        u = studies.get('creat_unit') or ''
        u_lbl = {'umol': 'µmol/L', 'mgdl': 'mg/dL'}.get(u, '')
        return (f'{val} {u_lbl}'.strip(), True)
    spec = MAPPING_BY_FIELD.get(field)
    return (f'{val} {spec.expected_unit}'.strip() if spec else str(val), True)


def build_import_rows(
    required_fields: list[str],
    latest_c1: dict[str, dict[str, Any]],
    studies: dict[str, Any],
    today: datetime.date,
) -> list[dict[str, Any]]:
    """Build confirmation table rows strictly for pathway's Stage-1 required lab fields."""
    stale_limit = int(rule_value('INF_STALE_LABS_DAYS'))
    seen: set[str] = set()
    rows_out: list[dict[str, Any]] = []
    for fld in required_fields:
        if fld in seen or fld not in MAPPING_BY_FIELD:
            continue
        seen.add(fld)
        spec = MAPPING_BY_FIELD[fld]
        cur_disp, has_cur = _format_current_value(fld, studies)
        hit = latest_c1.get(fld)
        if not hit:
            rows_out.append({
                'field': fld,
                'label': spec.label_ka,
                'expected_unit': spec.expected_unit,
                'found': False,
                'can_tick': False,
                'pre_ticked': False,
                'is_stale': False,
                'unit_unknown': False,
                'status_note': '1C-ში არ მოიძებნა',
                'raw_display': '—',
                'converted_value': None,
                'converted_display': '',
                'result_date': '',
                'date_short': '',
                'date_ka': '',
                'current_display': cur_disp or '—',
                'has_current': has_cur,
            })
            continue

        res_dt = _iso_to_date(hit['period'])
        is_stale = bool(res_dt and (today - res_dt).days > stale_limit)
        dec_val = _parse_strict_decimal(hit['raw_value'])
        unit_norm = _norm_key(hit['raw_unit'])
        converted = (
            spec.converter(dec_val, unit_norm)
            if (dec_val is not None and unit_norm)
            else None
        )
        unit_unknown = converted is None
        can_tick = bool(not unit_unknown and res_dt is not None and res_dt <= today)
        pre_ticked = bool(can_tick and (not is_stale) and (not has_cur))
        status_note = UNKNOWN_UNIT_MSG if unit_unknown else (STALE_LABEL if is_stale else '')
        raw_disp = f"{hit['raw_value']} {hit['raw_unit']}".strip()
        conv_disp = f'{converted} {spec.expected_unit}' if converted is not None else ''
        rows_out.append({
            'field': fld,
            'label': spec.label_ka,
            'expected_unit': spec.expected_unit,
            'c1_name': hit['c1_name'],
            'found': True,
            'can_tick': can_tick,
            'pre_ticked': pre_ticked,
            'is_stale': is_stale,
            'unit_unknown': unit_unknown,
            'status_note': status_note,
            'raw_value': hit['raw_value'],
            'raw_unit': hit['raw_unit'],
            'raw_display': raw_disp,
            'converted_value': converted,
            'converted_display': conv_disp,
            'result_date': res_dt.isoformat() if res_dt else '',
            'date_short': res_dt.strftime('%d.%m') if res_dt else '',
            'date_ka': res_dt.strftime('%d.%m.%Y') if res_dt else '',
            'current_display': cur_disp or '—',
            'has_current': has_cur,
        })
    return rows_out
