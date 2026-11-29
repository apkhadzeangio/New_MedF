"""Control Doppler and follow-up visits after a cath-lab procedure.

No restenosis thresholds are applied on purpose: PSV / PSVR are recorded as numbers and the
doctor marks each treated segment as patent, restenosed or occluded.
"""
from .staging.catalog import SEGMENT_ORDER, SEGMENT_SHORT

PATENCY = (
    ('patent', 'გამავალი'),
    ('restenosis', 'რესტენოზი'),
    ('occlusion', 'ოკლუზია'),
)
RUTHERFORD = (
    (0, '0 — ასიმპტომური'),
    (1, '1 — მსუბუქი კლოდიკაცია'),
    (2, '2 — ზომიერი კლოდიკაცია'),
    (3, '3 — მძიმე კლოდიკაცია'),
    (4, '4 — ტკივილი მოსვენებისას'),
    (5, '5 — მცირე ქსოვილოვანი დანაკარგი'),
    (6, '6 — ვრცელი ქსოვილოვანი დანაკარგი'),
)
WOUND = (
    (0, 'W0 — ჭრილობა არ არის'),
    (1, 'W1 — მცირე, ზედაპირული'),
    (2, 'W2 — ღრმა (მყესი / სახსარი / ძვალი)'),
    (3, 'W3 — ვრცელი, ღრმა'),
)
# Days after the procedure -> which planned visit it most likely is
_KIND_BY_DAYS = ((30, 'control'), (60, 'm1'), (135, 'm3'), (270, 'm6'), (450, 'm12'))


def _number(value, low, high, digits=None):
    try:
        num = float(str(value).replace(',', '.'))
    except (TypeError, ValueError):
        return None
    if not low <= num <= high:
        return None
    return round(num, digits) if digits else int(round(num))


def clean_float(value, low, high, digits=2):
    return _number(value, low, high, digits)


def clean_int(value, low, high):
    return _number(value, low, high)


def treated_segments(devices):
    """Every segment a balloon or stent touched, proximal -> distal."""
    keys = {s for d in devices or () if isinstance(d, dict) for s in d.get('segments') or () if s in SEGMENT_ORDER}
    return sorted(keys, key=SEGMENT_ORDER.get)


def clean_duplex(rows, allowed):
    """Duplex rows for the treated segments only, in map order; empty rows dropped."""
    patency = {k for k, _ in PATENCY}
    by_seg = {}
    for row in rows or ():
        if not isinstance(row, dict) or row.get('seg') not in allowed:
            continue
        item = {
            'seg': row['seg'],
            'psv': clean_int(row.get('psv'), 0, 1000),
            'psvr': clean_float(row.get('psvr'), 0, 20),
            'patency': row.get('patency') if row.get('patency') in patency else '',
        }
        if item['psv'] is not None or item['psvr'] is not None or item['patency']:
            by_seg[item['seg']] = item
    return [by_seg[s] for s in allowed if s in by_seg]


def suggest_kind(procedure_date, visit_date):
    days = (visit_date - procedure_date).days
    for limit, kind in _KIND_BY_DAYS:
        if days <= limit:
            return kind
    return 'annual'


def visit_view(visit):
    """Display-ready dict of one visit for the case page."""
    from . import doppler

    patency = dict(PATENCY)
    duplex = [{
        'seg': SEGMENT_SHORT.get(r['seg'], r['seg']),
        'psv': r.get('psv'), 'psvr': r.get('psvr'),
        'patency': r.get('patency') or '', 'patency_label': patency.get(r.get('patency') or '', ''),
    } for r in visit.duplex or ()]
    return {
        'v': visit,
        'abi_css': doppler.abi_class(visit.abi)[0],
        'tbi_css': doppler.tbi_class(visit.tbi)[0],
        'duplex': duplex,
        'rutherford': dict(RUTHERFORD).get(visit.rutherford, ''),
        'wound': f'W{visit.wound}' if visit.wound is not None else '',
        'worst': next((p for p in ('occlusion', 'restenosis', 'patent') if any(r['patency'] == p for r in duplex)), ''),
    }


def doppler_options(case, side):
    """The case's Doppler studies with this limb's numbers, to prefill a visit."""
    from .staging import doppler_measurements

    out = []
    for study in case.dopplers.all().order_by('-performed_on', '-pk'):
        m = doppler_measurements(study.data, side)
        if m:
            out.append({'pk': study.pk, 'date': study.performed_on, **{k: m.get(k) for k in ('abi', 'tbi', 'ap', 'tp')}})
    return out
