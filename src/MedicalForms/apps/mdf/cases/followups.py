"""Follow-up visit views: control Doppler, duplex of treated segments, and clinic after a procedure."""
import datetime

from django.contrib import messages
from django.contrib.auth.mixins import LoginRequiredMixin
from django.http import HttpResponseRedirect
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.utils import timezone
from django.views import generic

from .. import followup
from ..board import clean_text
from ..models import CaseProcedure, FollowUpVisit
from ..staging.catalog import SEGMENT_SHORT
from .staging_views import LIMBS

NUMBERS = (('abi', 0, 3), ('tbi', 0, 2), ('ap', 0, 400), ('tp', 0, 300))


def _parse_date(value, fallback):
    try:
        day = datetime.date.fromisoformat(str(value))
    except ValueError:
        return fallback
    return day if day <= timezone.localdate() else fallback


class FollowUpFormView(LoginRequiredMixin, generic.View):
    """New visit (cases/procedure/<proc_pk>/visit/new/) or edit (cases/visit/<visit_pk>/edit/)."""
    template_name = 'mdf/cases/followup_form.html'

    def _objects(self, proc_pk=None, visit_pk=None):
        if visit_pk is not None:
            visit = get_object_or_404(FollowUpVisit.objects.select_related('procedure__case'), pk=visit_pk)
            return visit.procedure, visit
        return get_object_or_404(CaseProcedure.objects.select_related('case'), pk=proc_pk), None

    def _rows(self, proc, visit):
        segs = followup.treated_segments(proc.devices)
        saved = {r['seg']: r for r in (visit.duplex if visit else [])}
        return [{'seg': s, 'name': SEGMENT_SHORT.get(s, s), **{k: saved.get(s, {}).get(k) for k in ('psv', 'psvr', 'patency')}}
                for s in segs]

    def get(self, request, proc_pk=None, visit_pk=None):
        proc, visit = self._objects(proc_pk, visit_pk)
        if visit is None:
            today = timezone.localdate()
            kind = request.GET.get('kind')
            if kind not in {k for k, _ in FollowUpVisit.Kind.choices}:
                kind = followup.suggest_kind(proc.performed_on, today)
            visit = FollowUpVisit(procedure=proc, visited_on=today, kind=kind)
        return render(request, self.template_name, {
            'proc': proc, 'case': proc.case, 'visit': visit, 'side_name': dict(LIMBS).get(proc.side, ''),
            'rows': self._rows(proc, visit if visit.pk else None),
            'kinds': FollowUpVisit.Kind.choices, 'reinterventions': FollowUpVisit.Reintervention.choices,
            'patency': followup.PATENCY, 'rutherford': followup.RUTHERFORD, 'wound': followup.WOUND,
            'dopplers': followup.doppler_options(proc.case, proc.side),
            'today': timezone.localdate(),
        })

    def post(self, request, proc_pk=None, visit_pk=None):
        proc, visit = self._objects(proc_pk, visit_pk)
        if visit is None:
            visit = FollowUpVisit(procedure=proc, created_by=request.user)
        post = request.POST
        visit.visited_on = _parse_date(post.get('visited_on'), visit.visited_on or timezone.localdate())
        if visit.visited_on < proc.performed_on:
            visit.visited_on = proc.performed_on
        kinds = {k for k, _ in FollowUpVisit.Kind.choices}
        visit.kind = post.get('kind') if post.get('kind') in kinds else followup.suggest_kind(proc.performed_on, visit.visited_on)
        for name, low, high in NUMBERS:
            setattr(visit, name, followup.clean_float(post.get(name), low, high))
        segs = followup.treated_segments(proc.devices)
        visit.duplex = followup.clean_duplex(
            [{'seg': s, 'psv': post.get(f'psv_{s}'), 'psvr': post.get(f'psvr_{s}'), 'patency': post.get(f'pat_{s}')}
             for s in segs], segs)
        visit.rutherford = followup.clean_int(post.get('rutherford'), 0, 6)
        visit.wound = followup.clean_int(post.get('wound'), 0, 3)
        visit.walking_m = followup.clean_int(post.get('walking_m'), 0, 100000)
        reint = {k for k, _ in FollowUpVisit.Reintervention.choices}
        visit.reintervention = post.get('reintervention') if post.get('reintervention') in reint else ''
        visit.note = clean_text(post.get('note'), 2000)
        visit.updated_by = request.user
        visit.save()
        messages.success(request, f'ვიზიტი ({visit.get_kind_display()}, {visit.visited_on:%d.%m.%Y}) შენახულია.')
        return HttpResponseRedirect(reverse('case', args=[proc.case_id]) + f'#proc-{proc.pk}')


def followup_badge(today=None):
    """How many running follow-ups are overdue or due within two weeks (for the cases tab)."""
    today = today or timezone.localdate()
    rows = followup.due_list(CaseProcedure.objects.prefetch_related('visits'), today, horizon_days=0)
    return sum(1 for r in rows if r['slot']['status'] in ('overdue', 'due'))


class FollowUpDueView(LoginRequiredMixin, generic.TemplateView):
    """Whose follow-up visit is overdue or coming up (cases/followup/)."""
    template_name = 'mdf/cases/followup_list.html'

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        today = timezone.localdate()
        everything = self.request.GET.get('all') == '1'
        rows = followup.due_list(
            CaseProcedure.objects.select_related('case', 'operator').prefetch_related('visits'), today,
            everything=everything)
        for row in rows:
            row['side_name'] = dict(LIMBS).get(row['p'].side, '')
            row['days'] = (row['slot']['due'] - today).days
            row['late'] = -row['days']
            row['last'] = max(row['p'].visits.all(), key=lambda v: (v.visited_on, v.pk), default=None)
        from django.db.models import Count

        from ..models import Case
        counts = dict(Case.objects.values_list('status').annotate(n=Count('id')))
        ctx.update({'rows': rows, 'everything': everything, 'today': today,
                    'tabs': [(key, label, counts.get(key, 0)) for key, label in Case.Status.choices],
                    'followup_n': followup_badge(today),
                    'n_overdue': sum(1 for r in rows if r['slot']['status'] == 'overdue')})
        return ctx


class FollowUpDeleteView(LoginRequiredMixin, generic.View):
    def post(self, request, visit_pk):
        visit = get_object_or_404(FollowUpVisit.objects.select_related('procedure'), pk=visit_pk)
        proc = visit.procedure
        visit.delete()
        messages.success(request, 'ვიზიტი წაიშალა.')
        return HttpResponseRedirect(reverse('case', args=[proc.case_id]) + f'#proc-{proc.pk}')
