"""Small server-drawn SVG charts for follow-up: ABI / TBI over time and PSVR per treated segment."""
from .staging.catalog import SEGMENT_SHORT

W, H = 560, 210
PAD_L, PAD_R, PAD_T, PAD_B = 40, 104, 22, 46
SHORT_KIND = {'base': 'ინტ.-მდე', 'control': 'საკ.', 'm1': '1 თვე', 'm3': '3 თვე', 'm6': '6 თვე',
              'm12': '12 თვე', 'annual': 'წლ.', 'unplanned': 'დაუგ.'}
PALETTE = ('#1F5FD6', '#C2410C', '#0F766E', '#7C3AED', '#B42318')


def _fmt(value):
    return f'{value:.2f}'.rstrip('0').rstrip('.').replace('.', ',')


def _axes(points, y_max):
    """Visits evenly spaced in time order (labels never collide); the procedure is day 0."""
    days = sorted({p['day'] for p in points}) or [0]
    plot_w, plot_h = W - PAD_L - PAD_R, H - PAD_T - PAD_B
    inner = 22
    step = (plot_w - 2 * inner) / (len(days) - 1) if len(days) > 1 else 0
    pos = {d: PAD_L + inner + i * step if len(days) > 1 else PAD_L + plot_w / 2 for i, d in enumerate(days)}

    def X(day):
        return round(pos[day], 1)

    def Y(value):
        return round(PAD_T + (1 - min(value, y_max) / y_max) * plot_h, 1)

    before = [d for d in days if d < 0]
    after = [d for d in days if d >= 0]
    if before and after:
        proc_x = (pos[before[-1]] + pos[after[0]]) / 2
    elif after:
        proc_x = PAD_L + inner / 2
    else:
        proc_x = PAD_L + plot_w - inner / 2
    X.proc = round(proc_x, 1)
    return X, Y


def _ticks(points, X):
    """Visit type and date under each point."""
    import datetime

    out, seen = [], set()
    for p in points:
        if p['day'] in seen:
            continue
        seen.add(p['day'])
        out.append({'x': X(p['day']), 'y': H - PAD_B + 16, 'text': SHORT_KIND.get(p['kind'], ''),
                    'date': p['date'].strftime('%d.%m.%y') if isinstance(p.get('date'), datetime.date) else ''})
    return out


def _series(points, key, X, Y, color, name, dashed=False):
    pts = [(X(p['day']), Y(p[key]), p[key]) for p in points if p.get(key) is not None]
    if not pts:
        return None
    return {
        'name': name, 'color': color, 'dashed': dashed,
        'd': 'M' + ' L'.join(f'{x},{y}' for x, y, _ in pts),
        'dots': [{'x': x, 'y': y, 'label': _fmt(v)} for x, y, v in pts],
        'end': {'x': pts[-1][0] + 8, 'y': pts[-1][1] + 4},
    }


def _baseline(case, procedure):
    """ABI / TBI of the newest Doppler study on or before the procedure day (the 'before' point)."""
    from .staging import doppler_measurements

    studies = [s for s in case.dopplers.all() if s.performed_on <= procedure.performed_on]
    if not studies:
        return None
    study = max(studies, key=lambda s: (s.performed_on, s.pk))
    m = doppler_measurements(study.data, procedure.side)
    if m.get('abi') is None and m.get('tbi') is None:
        return None
    return {'day': (study.performed_on - procedure.performed_on).days, 'kind': 'base', 'date': study.performed_on,
            'abi': m.get('abi'), 'tbi': m.get('tbi')}


def hemo_chart(case, procedure, visits):
    """ABI and TBI from before the procedure through every visit, or None."""
    points = [{'day': (v.visited_on - procedure.performed_on).days, 'kind': v.kind, 'date': v.visited_on,
               'abi': v.abi, 'tbi': v.tbi}
              for v in visits if v.abi is not None or v.tbi is not None]
    if not points:
        return None
    base = _baseline(case, procedure)
    if base:
        points.insert(0, base)
    X, Y = _axes(points, 1.4)
    series = [s for s in (_series(points, 'abi', X, Y, PALETTE[0], 'ABI'),
                          _series(points, 'tbi', X, Y, PALETTE[2], 'TBI', dashed=True)) if s]
    grid = [{'y': Y(v), 'label': _fmt(v), 'ref': v == 0.9} for v in (0.5, 0.9, 1.3)]
    return {'w': W, 'h': H, 'series': series, 'grid': grid, 'ticks': _ticks(points, X),
            'x0': PAD_L, 'x1': W - PAD_R + 8, 'y_base': H - PAD_B, 'proc_x': X.proc, 'top': PAD_T}


def psvr_chart(procedure, visits):
    """PSVR of each treated segment through the visits, or None. No thresholds are drawn on purpose."""
    by_seg = {}
    for v in visits:
        day = (v.visited_on - procedure.performed_on).days
        for row in v.duplex or ():
            if row.get('psvr') is not None:
                by_seg.setdefault(row['seg'], []).append({'day': day, 'kind': v.kind, 'date': v.visited_on,
                                                          'psvr': row['psvr']})
    if not by_seg:
        return None
    all_points = sorted((p for pts in by_seg.values() for p in pts), key=lambda p: p['day'])
    y_max = max(3.0, max(p['psvr'] for p in all_points) + 0.5)
    X, Y = _axes(all_points, y_max)
    series = []
    for i, (seg, pts) in enumerate(by_seg.items()):
        s = _series(pts, 'psvr', X, Y, PALETTE[i % len(PALETTE)], SEGMENT_SHORT.get(seg, seg))
        if s:
            series.append(s)
    seen, ticks = set(), []
    for p in all_points:
        if p['day'] not in seen:
            seen.add(p['day'])
            ticks.append(p)
    grid = [{'y': Y(v), 'label': _fmt(v), 'ref': False} for v in (1.0, 2.0, 3.0) if v < y_max]
    return {'w': W, 'h': H, 'series': series, 'grid': grid, 'ticks': _ticks(ticks, X),
            'x0': PAD_L, 'x1': W - PAD_R + 8, 'y_base': H - PAD_B, 'proc_x': X.proc, 'top': PAD_T}


def device_timeline(procedure, visits):
    """[{key, label, status: {device_no: patency}}] for the map's time slider."""
    order = {'occlusion': 3, 'restenosis': 2, 'patent': 1, '': 0}
    out = [{'key': 'proc', 'label': f'ინტერვენცია {procedure.performed_on:%d.%m.%y}', 'status': {}}]
    for v in visits:
        pat = {r['seg']: r.get('patency') or '' for r in v.duplex or ()}
        status = {}
        for no, device in enumerate(procedure.devices or (), start=1):
            marks = [pat.get(s, '') for s in device.get('segments') or ()]
            worst = max(marks, key=order.get, default='')
            if worst:
                status[str(no)] = worst
        out.append({'key': str(v.pk), 'label': f'{SHORT_KIND.get(v.kind, "")} {v.visited_on:%d.%m.%y}', 'status': status})
    return out
