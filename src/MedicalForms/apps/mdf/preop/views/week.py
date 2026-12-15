"""Weekly Tweek-style calendar view (create/move actions re-exported from week_actions.py)."""
import datetime

from django.contrib.auth.mixins import LoginRequiredMixin
from django.db.models import Q
from django.utils import timezone
from django.views import generic

from ...board import clean_text, doctors, person_name
from ...models import PreopPatient
from ...quick_prefill import search_preop_all_weeks
from ..constants import (
    MONTHS_SHORT,
    OP_SUBTYPE_GROUPS,
    STATUS_ALERT,
    STATUS_NO_Q,
    STATUS_PROGRESS,
    STATUS_READY,
    WEEKDAYS_KA,
)
from ..nurse_ui import PREOP_UI_NEW, build_nurse_handover_queues, get_preop_ui_mode
from ..utils import _date, _monday_of, _week_title
from .week_actions import PreopCreateView, PreopMoveView


def _compute_week_counts(all_non_archived, today, pathway_filter, outcome_mode, evaluate_fn):
    pw_counts = {
        'all': 0,
        'aaa_infra': 0, 'cea': 0, 'abf': 0,
        'pad_bypass': 0, 'pad_pta': 0, 'venous': 0,
    }
    counts = {'all': 0, STATUS_NO_Q: 0, STATUS_PROGRESS: 0, STATUS_ALERT: 0, STATUS_READY: 0}
    ev_by_id = {}
    active_scheduled_total = 0
    completed_or_cancelled_total = 0

    for p in all_non_archived:
        ev = evaluate_fn(p, today=today)
        ev_by_id[p.pk] = ev
        is_done_case = ev['case_outcome'] != 'scheduled'
        if is_done_case:
            completed_or_cancelled_total += 1
        else:
            active_scheduled_total += 1
        in_mode = is_done_case if outcome_mode == 'done' else (not is_done_case)
        if not in_mode:
            continue
        pw_counts['all'] += 1
        pw_counts[ev['pathway']] = pw_counts.get(ev['pathway'], 0) + 1
        if pathway_filter == 'all' or ev['pathway'] == pathway_filter:
            counts['all'] += 1
            counts[ev['status']] += 1

    return pw_counts, counts, ev_by_id, active_scheduled_total, completed_or_cancelled_total


def _build_calendar_days(monday, today, visible_patients):
    days = []
    for offset in range(7):
        try:
            d = monday + datetime.timedelta(days=offset)
        except OverflowError:
            d = datetime.date.max
        items = [p for p in visible_patients if p.visit_date == d and not p.someday_list]
        days.append({
            'date': d,
            'iso': d.isoformat(),
            'weekday': WEEKDAYS_KA[offset],
            'short_date': f'{d.day} {MONTHS_SHORT[d.month]}',
            'is_today': d == today,
            'patients': items,
            'empty_lines': range(max(0, (2 if offset >= 5 else 3) - len(items))),
        })
    return days


def _find_overdue_patients(all_non_archived, ev_by_id, pathway_filter, monday, sunday):
    # Surface overdue OR off-week acute vascular emergencies (symptomatic AAA pain / crescendo TIA) so nothing hides in next week!
    overdue_patients = []
    for p in all_non_archived:
        ev = ev_by_id[p.pk]
        if ev['case_outcome'] != 'scheduled':
            continue
        if pathway_filter != 'all' and ev['pathway'] != pathway_filter:
            continue
        pw = ev['pathway']
        has_acute_red = bool(
            (pw == 'aaa_infra' and ev['q'].get('aaa_pain'))
            or (pw == 'cea' and ev['q'].get('cea_crescendo'))
            or (pw in ('abf', 'pad_bypass', 'pad_pta') and (
                ev['q'].get('abf_wet_infection') or ev['q'].get('abf_duration') == '< 2 კვირა'
            ))
        )
        off_week_acute = (
            has_acute_red
            and p.someday_list != PreopPatient.SomedayList.HOLD
            and (not p.visit_date or not (monday <= p.visit_date <= sunday))
        )
        if ev['over_target_days'] or off_week_acute:
            p.ev = ev
            overdue_patients.append(p)
    return overdue_patients


def _week_nav_bounds(monday):
    """Return (sunday, prev_week_iso, next_week_iso) safely clamped at Python date bounds."""
    try:
        sunday = monday + datetime.timedelta(days=6)
    except OverflowError:
        sunday = datetime.date.max
    try:
        prev_week = (monday - datetime.timedelta(days=7)).isoformat()
    except OverflowError:
        prev_week = datetime.date.min.isoformat()
    try:
        next_week = (monday + datetime.timedelta(days=7)).isoformat()
    except OverflowError:
        next_week = datetime.date.max.isoformat()
    return sunday, prev_week, next_week


class PreopWeekView(LoginRequiredMixin, generic.TemplateView):
    """Tweek.so-style weekly calendar + Someday lists (or Track B Nurse Workspace when toggled)."""
    template_name = 'mdf/preop/week.html'

    def get_template_names(self):
        if get_preop_ui_mode(self.request) == PREOP_UI_NEW:
            return ['mdf/preop/week_new.html']
        return [self.template_name]

    def get_context_data(self, **kwargs):
        from .. import evaluate

        ctx = super().get_context_data(**kwargs)
        today = timezone.localdate()
        req_day = _date(self.request.GET.get('week')) or today
        monday = _monday_of(req_day)
        sunday, prev_week, next_week = _week_nav_bounds(monday)

        status_filter = self.request.GET.get('status', 'all')
        if status_filter not in ('all', STATUS_NO_Q, STATUS_PROGRESS, STATUS_ALERT, STATUS_READY):
            status_filter = 'all'
        pathway_filter = self.request.GET.get('pathway', 'all')
        if pathway_filter not in ('all', *PreopPatient.Pathway.values):
            pathway_filter = 'all'
        outcome_mode = 'done' if self.request.GET.get('outcome') == 'done' else 'active'
        q = clean_text(self.request.GET.get('q'), 100)

        qs = (
            PreopPatient.objects.filter(archived=False)
            .filter(Q(visit_date__gte=monday, visit_date__lte=sunday) | ~Q(someday_list=''))
            .select_related('surgeon', 'surgeon__profile', 'case')
            .order_by('id')
        )
        if pathway_filter != 'all':
            qs = qs.filter(pathway=pathway_filter)
        if q:
            qs = qs.filter(patient_name__icontains=q)

        all_non_archived = list(
            PreopPatient.objects.filter(archived=False)
            .select_related('surgeon', 'surgeon__profile')
            .order_by('visit_date', 'id')[:500]
        )
        pw_counts, counts, ev_by_id, active_scheduled_total, completed_or_cancelled_total = _compute_week_counts(
            all_non_archived, today, pathway_filter, outcome_mode, evaluate,
        )

        visible_patients = []
        for p in qs:
            p.ev = ev_by_id.get(p.pk) or evaluate(p, today=today)
            is_done_case = p.ev['case_outcome'] != 'scheduled'
            in_mode = is_done_case if outcome_mode == 'done' else (not is_done_case)
            if not in_mode:
                continue
            p.surgeon_name = person_name(p.surgeon)
            if status_filter == 'all' or p.ev['status'] == status_filter:
                visible_patients.append(p)

        days = _build_calendar_days(monday, today, visible_patients)
        someday_cols = [
            {'key': key, 'label': label, 'patients': [p for p in visible_patients if p.someday_list == key]}
            for key, label in PreopPatient.SomedayList.choices[1:]
        ]
        overdue_patients = _find_overdue_patients(all_non_archived, ev_by_id, pathway_filter, monday, sunday)

        ui_mode = get_preop_ui_mode(self.request)
        if ui_mode == PREOP_UI_NEW:
            from ..nurse_ui import REGISTER_PROCEDURE_GROUPS
            ctx['nurse_queues'] = build_nurse_handover_queues(all_non_archived, ev_by_id, today)
            ctx['nw_procedure_groups'] = REGISTER_PROCEDURE_GROUPS
        ctx.update({
            'preop_ui_mode': ui_mode,
            'today': today, 'monday': monday,
            'prev_week': prev_week,
            'next_week': next_week,
            'week_title': _week_title(monday),
            'days_mon_fri': days[:5], 'day_sat': days[5], 'day_sun': days[6],
            'someday_cols': someday_cols,
            'status_filter': status_filter, 'pathway_filter': pathway_filter, 'outcome_mode': outcome_mode,
            'active_scheduled_total': active_scheduled_total,
            'completed_or_cancelled_total': completed_or_cancelled_total,
            'q': q, 'q_matches': search_preop_all_weeks(all_non_archived, ev_by_id, q),
            'doctors': doctors(), 'op_subtype_groups': OP_SUBTYPE_GROUPS,
            'overdue_patients': overdue_patients,
            'pathway_pills': [
                ('all', 'ყველა', pw_counts['all']),
                ('aaa_infra', 'AAA', pw_counts['aaa_infra']),
                ('cea', 'CEA', pw_counts['cea']),
                ('abf', 'ABF', pw_counts['abf']),
                ('pad_bypass', 'პერიფ. შუნტირება', pw_counts['pad_bypass']),
                ('pad_pta', 'PTA / სტენტი', pw_counts['pad_pta']),
                ('venous', 'ვენური (EVLA/ფლებ.)', pw_counts['venous']),
            ],
            'filter_pills': [
                ('all', 'ყველა', counts['all']),
                (STATUS_NO_Q, 'კითხვარი შესავსებია', counts[STATUS_NO_Q]),
                (STATUS_PROGRESS, 'კვლევებშია', counts[STATUS_PROGRESS]),
                (STATUS_ALERT, 'ექიმის ჩართვა', counts[STATUS_ALERT]),
                (STATUS_READY, 'მზადაა ექიმისთვის', counts[STATUS_READY]),
            ],
        })
        return ctx


__all__ = ['PreopCreateView', 'PreopMoveView', 'PreopWeekView']
