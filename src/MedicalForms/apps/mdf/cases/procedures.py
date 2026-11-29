"""Cath-lab procedure record views: balloons and stents on the limb's artery map."""
import datetime
import json

from django.contrib import messages
from django.contrib.auth.mixins import LoginRequiredMixin
from django.http import Http404, HttpResponseRedirect, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.utils import timezone
from django.views import generic

from .. import cathlab, followup, followup_charts, staging
from ..board import clean_text, doctors, person_name
from ..models import Case, CaseProcedure
from .staging_views import LIMBS


def procedure_views(case):
    """[{p, side_name, rows, am, operator, visits, slots, running}] for the case page, oldest first."""
    out = []
    today = timezone.localdate()
    procs = list(case.procedures.select_related('operator').prefetch_related('visits').all())
    running = {p.pk for p in followup.open_procedures(procs)}
    for proc in procs:
        visits = list(proc.visits.all())
        am = cathlab.procedure_map(case, proc.side, proc.devices)
        if am['proc']['focus']:
            am['view'] = am['proc']['focus']
        out.append({
            'p': proc,
            'side_name': dict(LIMBS).get(proc.side, ''),
            'operator': person_name(proc.operator),
            'rows': cathlab.devices_view(proc.devices),
            'am': am,
            'visits': [followup.visit_view(v) for v in visits],
            'running': proc.pk in running,
            'slots': followup.schedule(proc, visits, today) if proc.pk in running else [],
            'hemo_chart': followup_charts.hemo_chart(case, proc, visits),
            'psvr_chart': followup_charts.psvr_chart(proc, visits),
            'timeline': followup_charts.device_timeline(proc, visits) if visits else [],
            'tl_id': f'tl-{proc.pk}',
        })
    return out


def _parse_date(value, fallback):
    try:
        day = datetime.date.fromisoformat(str(value))
    except ValueError:
        return fallback
    return day if day <= timezone.localdate() else fallback


class ProcedureFormView(LoginRequiredMixin, generic.View):
    """New (cases/<pk>/procedure/<side>/new/) or existing (cases/procedure/<id>/edit/) procedure."""
    template_name = 'mdf/cases/procedure_form.html'

    def _objects(self, pk=None, side=None, proc_pk=None):
        if proc_pk is not None:
            proc = get_object_or_404(CaseProcedure.objects.select_related('case'), pk=proc_pk)
            return proc.case, proc, proc.side
        case = get_object_or_404(Case, pk=pk)
        if side not in dict(LIMBS):
            raise Http404
        return case, None, side

    def _context(self, case, proc, side, values):
        return {
            'case': case, 'proc': proc, 'side': side, 'side_name': dict(LIMBS)[side],
            'values': values,
            'am': cathlab.procedure_map(case, side, values['devices']),
            'interactive': True,
            'rows': cathlab.devices_view(values['devices']),
            'doctors': doctors(),
            'zoom_zones': staging.zoom_zones(),
            'catalog': {
                'kinds': cathlab.KINDS,
                'balloon': cathlab.BALLOON_SUBTYPES,
                'stent': cathlab.STENT_TYPES,
                'deploy': cathlab.DEPLOY,
                'short': cathlab.SHORT,
                'segments': cathlab.SEGMENT_SHORT,
            },
            'today': timezone.localdate(),
        }

    def get(self, request, pk=None, side=None, proc_pk=None):
        case, proc, side = self._objects(pk, side, proc_pk)
        if proc:
            values = {'performed_on': proc.performed_on, 'operator': proc.operator_id,
                      'devices': cathlab.clean_devices(proc.devices), 'note': proc.note,
                      'followup_closed': proc.followup_closed}
        else:
            values = {'performed_on': timezone.localdate(), 'operator': request.user.pk,
                      'devices': [], 'note': '', 'followup_closed': False}
        return render(request, self.template_name, self._context(case, proc, side, values))

    def post(self, request, pk=None, side=None, proc_pk=None):
        case, proc, side = self._objects(pk, side, proc_pk)
        try:
            raw_devices = json.loads(request.POST.get('devices') or '[]')
        except ValueError:
            raw_devices = []
        devices = cathlab.clean_devices(raw_devices)
        if request.headers.get('x-requested-with') == 'XMLHttpRequest' and request.POST.get('preview'):
            ctx = {'am': cathlab.procedure_map(case, side, devices), 'interactive': True,
                   'side_name': dict(LIMBS)[side], 'rows': cathlab.devices_view(devices)}
            return JsonResponse({
                'map_html': render(request, 'mdf/cases/_artery_map.html', ctx).content.decode(),
                'legend_html': render(request, 'mdf/cases/_procedure_legend.html', ctx).content.decode(),
                'focus': ctx['am']['proc']['focus'],
            })

        operator_ids = {pk for pk, _ in doctors()}
        try:
            operator_id = int(request.POST.get('operator') or 0)
        except ValueError:
            operator_id = 0
        if proc is None:
            proc = CaseProcedure(case=case, side=side, created_by=request.user)
        proc.performed_on = _parse_date(request.POST.get('performed_on'), proc.performed_on or timezone.localdate())
        proc.operator_id = operator_id if operator_id in operator_ids else None
        proc.devices = devices
        proc.note = clean_text(request.POST.get('note'), 2000)
        proc.followup_closed = 'followup_closed' in request.POST
        proc.updated_by = request.user
        proc.save()
        missing = sum(1 for d in devices if not d['segments'])
        if missing:
            messages.warning(request, f'{missing} მოწყობილობას სეგმენტი არ აქვს მონიშნული — რუკაზე არ ჩანს.')
        messages.success(request, f'{dict(LIMBS)[side]} კიდურის ინტერვენცია შენახულია.')
        return HttpResponseRedirect(reverse('case', args=[case.pk]) + '#procedures')


class ProcedureDeleteView(LoginRequiredMixin, generic.View):
    def post(self, request, proc_pk):
        proc = get_object_or_404(CaseProcedure, pk=proc_pk)
        case_pk = proc.case_id
        visits = proc.visits.count()
        if visits:
            messages.error(request, f'ოქმს {visits} follow-up ვიზიტი აქვს — ჯერ ისინი წაშალეთ.')
            return HttpResponseRedirect(reverse('case-procedure-edit', args=[proc.pk]))
        proc.delete()
        messages.success(request, 'ინტერვენციის ოქმი წაიშალა.')
        return HttpResponseRedirect(reverse('case', args=[case_pk]) + '#procedures')
