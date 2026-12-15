"""Autocomplete APIs, NIV-300-9/a PDF export, prescription templates, nosology analysis, and backups."""
import gzip
import io
import json
import os
import tempfile
from typing import Any
from urllib.parse import quote

from django.conf import settings
from django.contrib import messages
from django.contrib.auth.mixins import LoginRequiredMixin
from django.core import serializers
from django.core.cache import caches
from django.core.management import call_command
from django.db.models import Case, F, IntegerField, Value, When
from django.http import FileResponse, Http404, HttpRequest, HttpResponse, HttpResponseRedirect, JsonResponse
from django.shortcuts import get_object_or_404
from django.urls import reverse
from django.utils import timezone
from django.utils.http import url_has_allowed_host_and_scheme
from django.views import generic
from django_docxtpl import DocxTemplateView

from . import analysis
from .backends import ModelFilterBackend
from .enums import RadialPulse, Symbols, YesNo
from .models import ROW_COUNT, Medicine, NivForm, Note, PrescriptionTemplate
from .utils import clean_template_rows

# How many suggestions the autocomplete returns at most.
AUTOCOMPLETE_LIMIT = 30


class BaseAPIView(LoginRequiredMixin, generic.View):
    queryset = None
    fields = ('name',)

    def get_queryset(self):
        q = str(self.request.GET.get('q', '')).strip()
        if not q:
            return self.queryset.none()
        qs = ModelFilterBackend.filter_queryset(self.request, self.queryset)
        # Names that *start* with the typed text are shown first.
        return qs.annotate(
            _rank=Case(
                When(name__istartswith=q, then=Value(0)),
                default=Value(1),
                output_field=IntegerField(),
            )
        ).order_by('_rank', 'name')[:AUTOCOMPLETE_LIMIT]

    def get(self, request, *args, **kwargs):
        qs = self.get_queryset()
        if len(self.fields) == 1:
            data = list(qs.values_list(self.fields[0], flat=True))
        else:
            data = list(qs.values_list(*self.fields))
        return JsonResponse(data, safe=False)


class MedicineAPIView(BaseAPIView):
    queryset = Medicine.objects.filter(is_active=True)
    fields = ('name', 'note')


class NoteAPIView(BaseAPIView):
    queryset = Note.objects.filter(is_active=True)


class SofficeLock:
    """A file lock around LibreOffice (no-op where file locks are unavailable)."""
    path = os.path.join(tempfile.gettempdir(), 'medf-soffice.lock')

    def __enter__(self):
        self.fh = open(self.path, 'a')
        try:
            import fcntl
            fcntl.flock(self.fh, fcntl.LOCK_EX)
        except (ImportError, OSError):
            pass
        return self

    def __exit__(self, *exc):
        try:
            import fcntl
            fcntl.flock(self.fh, fcntl.LOCK_UN)
        except (ImportError, OSError):
            pass
        self.fh.close()


class NivDocumentView(LoginRequiredMixin, DocxTemplateView):
    # NOTE: the printed form (MDFNew.docx) is the officially approved layout.
    # Do not change the template or the context keys below.
    template_name = 'MDFNew.docx'
    filename = "MDF"
    output_format = 'pdf'

    def get(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
        key = self._cache_key()
        pdf = caches['pdf'].get(key) if key else None
        if pdf is None:
            # LibreOffice converts one document at a time: with several server
            # processes (own server) two prints at once would disturb each other.
            with SofficeLock():
                response = super().get(request, *args, **kwargs)
            pdf = response.content
            if key and len(pdf) < 3 * 1024 * 1024:
                caches['pdf'].set(key, pdf)
        response = HttpResponse(pdf, content_type='application/pdf')
        response['Content-Disposition'] = f'inline; filename="{self.filename}.pdf"'
        return response

    def _cache_key(self):
        """Same prescription, same saved version, same form file -> the same PDF."""
        for param in ('t', 'as'):
            niv = self._find(self.request.GET.get(param, self.request.POST.get(param))).only('pk', 'updated_at').first()
            if niv:
                try:
                    form_file = os.path.getmtime(os.path.join(settings.DOCXTPL_TEMPLATE_DIR, self.template_name))
                except OSError:
                    return None
                return f'niv-pdf:{niv.pk}:{niv.version}:{form_file:.0f}'
        return None

    @staticmethod
    def _find(value):
        try:
            return NivForm.objects.filter(id=int(value))
        except (TypeError, ValueError):
            return NivForm.objects.none()

    def get_context_data(self, **kwargs) -> dict:
        niv = self._find(self.request.GET.get('t', self.request.POST.get('t')))
        if not niv.exists():
            niv = self._find(self.request.GET.get('as', self.request.POST.get('as')))
        if not niv.exists():
            raise Http404('დანიშნულება ვერ მოიძებნა.')
        data = serializers.serialize("json", niv)
        data = json.loads(data)[0]['fields']
        data.pop('updated_at', None)          # bookkeeping only: the printed form's keys stay as they were
        data.pop('updated_by', None)
        for i in range(1, ROW_COUNT + 1):
            row = data[f'r{i}']
            if not isinstance(row, dict):
                row = data[f'r{i}'] = {}
            for d in ('d1', 'd2', 'd3'):
                if d not in row:
                    row[d] = {}

        data['allergy'] = self.get_yes_no(data['allergy'])
        data['diabetes'] = self.get_yes_no(data['diabetes'])
        data['neuro'] = self.get_yes_no(data['neuro'])
        data['radial_pulse'] = self.get_radial_pulse(data['radial_pulse'])
        return data

    @staticmethod
    def get_yes_no(value) -> str:
        if value:
            return f'{Symbols.CHECKED.value} {YesNo.YES} {Symbols.UNCHECKED.value} {YesNo.NO}'
        return f'{Symbols.UNCHECKED.value} {YesNo.YES} {Symbols.UNCHECKED.value} {YesNo.NO}'

    @staticmethod
    def get_radial_pulse(value) -> str:
        txt = ''
        for pulse in RadialPulse:
            if pulse == value:
                txt += f' {Symbols.CHECKED.value} {pulse}'
            else:
                txt += f' {Symbols.UNCHECKED.value} {pulse}'
        return txt.strip()


# --------------------------------------------------------------------------
# Templates (reusable medicine sets)
# --------------------------------------------------------------------------

def _save_template(request, name, rows, overwrite=False):
    """Create or (with overwrite) update a template. Returns (template, error)."""
    name = (name or '').strip()[:150]
    rows = clean_template_rows(rows)
    if not name:
        return None, 'შაბლონის სახელი აუცილებელია.'
    if not any(row['m'] for row in rows):
        return None, 'შაბლონში არ არის არცერთი მედიკამენტი.'
    existing = PrescriptionTemplate.objects.filter(name__iexact=name).first()
    if existing and not overwrite:
        return existing, 'exists'
    if existing:
        existing.rows = rows
        existing.save(update_fields=['rows', 'updated_at'])
        return existing, None
    tpl = PrescriptionTemplate.objects.create(
        name=name, rows=rows,
        created_by=request.user if request.user.is_authenticated else None,
    )
    return tpl, None


class TemplateListView(LoginRequiredMixin, generic.ListView):
    model = PrescriptionTemplate
    template_name = 'mdf/rx-templates.html'

    def get_queryset(self):
        qs = PrescriptionTemplate.objects.select_related('created_by').order_by('-use_count', 'name')
        q = self.request.GET.get('q', '').strip().lower()
        if q:
            qs = [t for t in qs if q in t.name.lower()
                  or any(q in m.lower() for m in t.medicines)]
        return qs

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        ctx['q'] = self.request.GET.get('q', '').strip()
        return ctx


class TemplateSaveView(LoginRequiredMixin, generic.View):
    """POST JSON {name, rows, overwrite} -> save template (from the prescription page)."""
    http_method_names = ['post']

    def post(self, request, *args, **kwargs):
        try:
            payload = json.loads(request.body or b'{}')
        except ValueError:
            return JsonResponse({'error': 'bad json'}, status=400)
        tpl, error = _save_template(request, payload.get('name'), payload.get('rows'),
                                    overwrite=bool(payload.get('overwrite')))
        if error == 'exists':
            return JsonResponse({'exists': True, 'error': 'ასეთი შაბლონი უკვე არსებობს.'}, status=409)
        if error:
            return JsonResponse({'error': error}, status=400)
        return JsonResponse({'id': tpl.pk, 'name': tpl.name})


class TemplateFromPrescriptionView(LoginRequiredMixin, generic.View):
    """Copy the medicines/hours of an existing prescription into a template."""
    http_method_names = ['post']

    def post(self, request, pk, *args, **kwargs):
        niv = get_object_or_404(NivForm, pk=pk)
        name = request.POST.get('name') or niv.title
        tpl, error = _save_template(request, name, niv.rows_data(),
                                    overwrite=request.POST.get('overwrite') == '1')
        if error == 'exists':
            messages.warning(request, f'შაბლონი „{tpl.name}“ უკვე არსებობს — აირჩიეთ სხვა სახელი.')
        elif error:
            messages.error(request, error)
        else:
            messages.success(request, f'შაბლონი „{tpl.name}“ შეიქმნა.')
        back = request.POST.get('next') or reverse('rx-templates')
        if not url_has_allowed_host_and_scheme(back, allowed_hosts={request.get_host()}):
            back = reverse('rx-templates')
        return HttpResponseRedirect(back)


class TemplateRenameView(LoginRequiredMixin, generic.View):
    http_method_names = ['post']

    def post(self, request, pk, *args, **kwargs):
        tpl = get_object_or_404(PrescriptionTemplate, pk=pk)
        name = (request.POST.get('name') or '').strip()[:150]
        if not name:
            messages.error(request, 'სახელი ცარიელია.')
        elif PrescriptionTemplate.objects.filter(name__iexact=name).exclude(pk=pk).exists():
            messages.error(request, f'შაბლონი „{name}“ უკვე არსებობს.')
        else:
            tpl.name = name
            tpl.save(update_fields=['name', 'updated_at'])
            messages.success(request, 'სახელი შეიცვალა.')
        return HttpResponseRedirect(reverse('rx-templates'))


class TemplateDeleteView(LoginRequiredMixin, generic.View):
    http_method_names = ['post']

    def post(self, request, pk, *args, **kwargs):
        tpl = get_object_or_404(PrescriptionTemplate, pk=pk)
        tpl.delete()
        messages.success(request, f'შაბლონი „{tpl.name}“ წაიშალა.')
        return HttpResponseRedirect(reverse('rx-templates'))


class TemplateUsedView(LoginRequiredMixin, generic.View):
    """Called by the page when a template is applied (for "most used" sorting)."""
    http_method_names = ['post']

    def post(self, request, pk, *args, **kwargs):
        PrescriptionTemplate.objects.filter(pk=pk).update(use_count=F('use_count') + 1)
        return JsonResponse({'ok': True})


class NosologyAnalysisView(LoginRequiredMixin, generic.TemplateView):
    """Which medicines are prescribed for which nosology (by the written diagnosis)."""
    template_name = 'mdf/rx-analysis.html'

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        get = self.request.GET
        mode = get.get('by', 'terms')
        if mode not in analysis.MODES:
            mode = 'terms'
        search = get.get('s', '').strip()
        nosology = get.get('q', '').strip()
        match_in = get.get('in', 'diagnosis')
        if match_in not in ('diagnosis', 'title', 'both'):
            match_in = 'diagnosis'
        ctx.update({
            'mode': mode, 'modes': analysis.MODES, 'search': search,
            'q': nosology, 'match_in': match_in,
            'total_prescriptions': NivForm.objects.count(),
        })
        # list on the left, the chosen nosology on the right (the first one by default)
        groups, groups_total = analysis.overview(mode, search)
        max_count = groups[0]['count'] if groups else 1
        for group in groups:
            group['width'] = round(100 * group['count'] / max_count)
        label = get.get('l', '').strip()
        if not nosology and groups:
            nosology, label, match_in = groups[0]['key'], groups[0]['label'], 'diagnosis'
        ctx.update({'groups': groups, 'groups_total': groups_total, 'q': nosology, 'match_in': match_in})
        if nosology:
            total, medicines = analysis.medicines_for(nosology, match_in)
            label = label or nosology
            ctx.update({'matched': total, 'medicines': medicines, 'label': label,
                        'suggested_name': label[:150]})
        return ctx


class TemplateFromAnalysisView(LoginRequiredMixin, generic.View):
    """Create a template from the medicines ticked on the analysis page."""
    http_method_names = ['post']

    def post(self, request, *args, **kwargs):
        nosology = request.POST.get('q', '').strip()
        match_in = request.POST.get('in', 'diagnosis')
        chosen = set(request.POST.getlist('med'))
        _, medicines = analysis.medicines_for(nosology, match_in)
        selected = [m for m in medicines if m['key'] in chosen]
        back = (f"{reverse('rx-analysis')}?q={quote(nosology)}&in={quote(match_in)}"
                f"&l={quote(request.POST.get('l', ''))}")
        if not selected:
            messages.error(request, 'მონიშნეთ მინიმუმ ერთი მედიკამენტი.')
            return HttpResponseRedirect(back)
        tpl, error = _save_template(request, request.POST.get('name'),
                                    analysis.template_rows(selected),
                                    overwrite=request.POST.get('overwrite') == '1')
        if error == 'exists':
            messages.warning(request, f'შაბლონი „{tpl.name}“ უკვე არსებობს — აირჩიეთ სხვა სახელი '
                                      f'ან მონიშნეთ „ჩანაცვლება“.')
            return HttpResponseRedirect(back)
        if error:
            messages.error(request, error)
            return HttpResponseRedirect(back)
        messages.success(request, f'შაბლონი „{tpl.name}“ შეიქმნა ({len(selected)} მედიკამენტი).')
        return HttpResponseRedirect(reverse('rx-templates'))


# --------------------------------------------------------------------------
# Backup download
# --------------------------------------------------------------------------

BACKUP_MODELS = [
    'auth.user', 'mdf.staffprofile',
    'mdf.medicine', 'mdf.note', 'mdf.nivform', 'mdf.prescriptiontemplate',
    'mdf.boardpatient', 'mdf.boardentry',
    'mdf.consentform',
    'mdf.rosterperson', 'mdf.rosterday', 'mdf.rosterlog',
    'mdf.quote',
    'mdf.case', 'mdf.casephoto', 'mdf.dopplerstudy', 'mdf.caseprocedure', 'mdf.followupvisit',   # their files are in PRIVATE_MEDIA_ROOT (not in this file)
    'mdf.preoppatient', 'mdf.preopfile',               # preoperative records (files in PRIVATE_MEDIA_ROOT)
    'mdf.dutynote',             # the old duty notes (read-only history)
]
# Not backed up on purpose: duty reports (must disappear after a month),
# "seen" marks of the board and small site facts (both rebuild themselves).


def write_backup(stream):
    """Write a gzip-compressed JSON dump of all clinic data to ``stream``."""
    with gzip.GzipFile(fileobj=stream, mode='wb') as gz:
        text = io.TextIOWrapper(gz, encoding='utf-8')
        call_command('dumpdata', *BACKUP_MODELS, indent=1, stdout=text)
        text.flush()
        text.detach()


class BackupDownloadView(LoginRequiredMixin, generic.View):

    def get(self, request, *args, **kwargs):
        # a temporary file, not memory: the copy grows with the years
        fh = tempfile.TemporaryFile()
        write_backup(fh)
        fh.seek(0)
        from .models import SiteState
        SiteState.touch('backup_downloaded')
        stamp = timezone.localtime().strftime('%Y-%m-%d_%H%M')
        return FileResponse(fh, as_attachment=True, filename=f'medf-backup-{stamp}.json.gz',
                            content_type='application/gzip')
