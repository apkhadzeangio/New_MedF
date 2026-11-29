"""Cath-lab procedure records: balloons and stents placed on the limb's artery map.

A procedure is stored apart from the limb's angiographic map (``Case.staging``) on purpose:
the map stays the pre-procedure angiography and the devices are drawn over it as a separate
layer. Nothing here changes the staging data, so GLASS / WIfI / PLAN are not affected.
"""
from .staging.catalog import (
    ANGIOPLASTY_SUBTYPES,
    SEGMENT_KEYS,
    SEGMENT_ORDER,
    SEGMENT_SHORT,
    STENT_SUBTYPES,
)

MAX_DEVICES = 20
MAX_MODEL = 80

KINDS = (('balloon', 'ბალონი'), ('stent', 'სტენტი'))
BALLOON_SUBTYPES = ANGIOPLASTY_SUBTYPES
STENT_TYPES = STENT_SUBTYPES
DEPLOY = (
    ('', '—'),
    ('self', 'თვითგაშლადი'),
    ('balloon', 'ბალონზე გაშლადი'),
)
SHORT = {
    'balloon': {'poba': 'POBA', 'dcb': 'DCB', 'scoring': 'Scoring/Cutting',
                'atherectomy': 'ათერექტომია', 'unspecified': 'ბალონი'},
    'stent': {'bms': 'BMS', 'interwoven': 'Supera', 'des': 'DES',
              'covered': 'სტენტ-გრაფტი', 'unspecified': 'სტენტი'},
}
SUBTYPES = {
    'balloon': {k for k, _ in BALLOON_SUBTYPES},
    'stent': {k for k, _ in STENT_TYPES},
}
# Where the n-th badge on the same vessel segment sits (fraction of the segment's length)
_BADGE_SLOTS = (0.5, 0.28, 0.72, 0.15, 0.85)


def _number(value, low, high, step=None):
    try:
        num = float(str(value).replace(',', '.'))
    except (TypeError, ValueError):
        return None
    if not low <= num <= high:
        return None
    if step:
        num = round(num / step) * step
    return int(num) if float(num).is_integer() else round(num, 2)


def _segments(raw):
    if not isinstance(raw, (list, tuple)):
        return []
    keys = {k for k in raw if isinstance(k, str) and k in SEGMENT_KEYS}
    return sorted(keys, key=SEGMENT_ORDER.get)


def clean_device(raw):
    """One device dict from the form -> canonical dict, or None when it is not a device."""
    if not isinstance(raw, dict):
        return None
    kind = raw.get('kind')
    if kind not in SUBTYPES:
        return None
    subtype = raw.get('subtype') if raw.get('subtype') in SUBTYPES[kind] else 'unspecified'
    model = ' '.join(str(raw.get('model') or '').split())[:MAX_MODEL]
    device = {
        'kind': kind,
        'subtype': subtype,
        'diameter': _number(raw.get('diameter'), 1, 30, step=0.25),
        'length': _number(raw.get('length'), 5, 400, step=1),
        'segments': _segments(raw.get('segments')),
        'model': model,
    }
    if kind == 'balloon':
        device['pressure'] = _number(raw.get('pressure'), 1, 40, step=1)
    else:
        device['deploy'] = raw.get('deploy') if raw.get('deploy') in {k for k, _ in DEPLOY} else ''
    return device


def clean_devices(raw):
    """The device list in the order the operator used them (max MAX_DEVICES)."""
    if not isinstance(raw, (list, tuple)):
        return []
    out = []
    for item in raw:
        device = clean_device(item)
        if device:
            out.append(device)
        if len(out) == MAX_DEVICES:
            break
    return out


def _fmt(num):
    return f'{num:g}'.replace('.', ',') if isinstance(num, float) else str(num)


def device_label(device):
    """'DES 5×80 მმ' / 'DCB 5×120 მმ · 8 atm'."""
    text = SHORT[device['kind']].get(device['subtype'], '')
    size = ''
    if device.get('diameter') is not None and device.get('length') is not None:
        size = f'{_fmt(device["diameter"])}×{device["length"]} მმ'
    elif device.get('diameter') is not None:
        size = f'Ø {_fmt(device["diameter"])} მმ'
    elif device.get('length') is not None:
        size = f'{device["length"]} მმ'
    if size:
        text = f'{text} {size}'
    if device.get('pressure') is not None:
        text += f' · {device["pressure"]} atm'
    return text


def devices_view(devices):
    """Numbered, human-readable rows for the legend under the map."""
    deploy = dict(DEPLOY)
    full = {'balloon': dict(BALLOON_SUBTYPES), 'stent': dict(STENT_TYPES)}
    rows = []
    for no, device in enumerate(clean_devices(devices), start=1):
        details = [full[device['kind']].get(device['subtype'], '')]
        if device.get('deploy'):
            details.append(deploy[device['deploy']])
        if device['model']:
            details.append(device['model'])
        rows.append({
            'no': no,
            'kind': device['kind'],
            'label': device_label(device),
            'segments': ' → '.join(SEGMENT_SHORT.get(s, s) for s in device['segments']),
            'details': ' · '.join(d for d in details if d),
            'missing_segments': not device['segments'],
        })
    return rows


def overlay(devices, side, axis):
    """SVG primitives of the procedure layer for `_artery_map.html` (``am.proc``)."""
    from .artery_map.geometry import _PRECOMPUTED_SAMPLES, GEOM_BY_KEY
    from .artery_map.interventions import _append_balloon_primitives, _append_stent_primitives

    flip = side == 'L'
    X = (lambda x: axis - x) if flip else (lambda x: x)
    stents, balloons, badges = [], [], []
    used = {}
    for no, device in enumerate(clean_devices(devices), start=1):
        segs = [s for s in device['segments'] if s in GEOM_BY_KEY]
        if not segs:
            continue
        if device['kind'] == 'stent':
            before = len(stents)
            _append_stent_primitives({'segments': segs, 'status': 'patent', 'subtype': device['subtype']}, stents)
            for st in stents[before:]:
                st['no'] = no
        else:
            before = len(balloons)
            _append_balloon_primitives({'type': 'angioplasty', 'segments': segs}, balloons)
            for bm in balloons[before:]:
                bm['kind'] = device['subtype']
                bm['no'] = no
        anchor = segs[len(segs) // 2]
        slot = used.get(anchor, 0)
        used[anchor] = slot + 1
        smp = _PRECOMPUTED_SAMPLES[anchor]
        idx = round(_BADGE_SLOTS[slot % len(_BADGE_SLOTS)] * (len(smp) - 1))
        x, y, nx, ny, t = smp[idx]
        _, r0, r1, _, _, _ = GEOM_BY_KEY[anchor]
        reach = (r0 + (r1 - r0) * t) + 30 + 22 * (slot // len(_BADGE_SLOTS))
        bx, by = x + nx * reach, y + ny * reach
        badges.append({
            'no': no, 'kind': device['kind'],
            'x': round(X(bx), 1), 'y': round(by, 1),
            'lx': round(X(x), 1), 'ly': round(y, 1),
        })
    return {'stents': stents, 'balloons': balloons, 'badges': badges, 'focus': _focus(devices)}


def _focus(devices):
    """viewBox around the treated segments (same width as the map's zoom zones), or ''."""
    from .artery_map.geometry import _PRECOMPUTED_SAMPLES, ZOOM_ZONES

    ys = [p[1] for d in clean_devices(devices) for s in d['segments'] if s in _PRECOMPUTED_SAMPLES
          for p in _PRECOMPUTED_SAMPLES[s]]
    if not ys:
        return ''
    full = [float(v) for v in dict((z[0], z[2]) for z in ZOOM_ZONES)['all'].split()]
    top, bottom = min(ys) - 90, max(ys) + 90
    if bottom - top < 460:
        mid = (top + bottom) / 2
        top, bottom = mid - 230, mid + 230
    top = max(top, full[1])
    bottom = min(bottom, full[1] + full[3])
    return f'-46 {top:.0f} 392 {bottom - top:.0f}'


def procedure_map(case, side, devices):
    """The limb's angiographic map with the procedure layer on top."""
    from django.utils import timezone

    from . import staging

    limb = staging.get_limb(case.staging, side, today=timezone.localdate())
    am = staging.map_context(limb.get('segments') or {}, side, limb.get('interventions'))
    am['proc'] = overlay(devices, side, am['axis'])
    am['full_view'] = am['view']
    return am
