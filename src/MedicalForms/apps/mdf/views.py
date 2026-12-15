"""Auth, profile photo, and NIV-300-9/a prescription views (template/analysis/backup re-exported)."""
import json
import logging

from django.contrib import messages
from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.mixins import LoginRequiredMixin
from django.db.models import Q
from django.forms import model_to_dict
from django.http import HttpResponseRedirect, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.urls import reverse, reverse_lazy
from django.utils import timezone
from django.utils.http import url_has_allowed_host_and_scheme
from django.views import generic

from .forms import LoginForm, NivFormForm, PhotoForm
from .mixins import GetObjectMixin, LoginRedirectMixin
from .models import ROW_COUNT, NivForm, PrescriptionTemplate, StaffProfile
from .quick_prefill import niv_prefill_qs, prefill_niv_from_get
from .template_views import (
    AUTOCOMPLETE_LIMIT, BACKUP_MODELS, BackupDownloadView, BaseAPIView, MedicineAPIView,
    NivDocumentView, NosologyAnalysisView, NoteAPIView, SofficeLock, TemplateDeleteView,
    TemplateFromAnalysisView, TemplateFromPrescriptionView, TemplateListView,
    TemplateRenameView, TemplateSaveView, TemplateUsedView, _save_template, write_backup,
)
from .utils import resize_photo, validate_take_medicine

logger = logging.getLogger(__name__)


def csrf_failure(request, reason=''):
    """Shown instead of Django's English "CSRF verification failed" page."""
    logger.warning('CSRF failure on %s: %s', request.path, reason)
    return render(request, 'mdf/csrf-failure.html', status=403)


# --------------------------------------------------------------------------
# Login / logout / profile photo
# --------------------------------------------------------------------------

class LoginView(LoginRedirectMixin, generic.FormView):
    """Login page: pick your photo/name, type the password."""
    template_name = 'mdf/login.html'
    form_class = LoginForm
    success_url = reverse_lazy('niv-cover')

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        ctx['next'] = self.request.GET.get('next', self.request.POST.get('next', ''))
        ctx['profiles'] = (StaffProfile.objects.filter(show_on_login=True, user__is_active=True)
                           .select_related('user'))
        return ctx

    def form_invalid(self, form):
        return self.render_to_response(self.get_context_data(
            form=form, message='აირჩიეთ სახელი და შეიყვანეთ პაროლი.'
        ))

    def form_valid(self, form):
        user = authenticate(
            self.request,
            username=form.cleaned_data['username'],
            password=form.cleaned_data['password'],
        )
        if not user:
            return self.render_to_response(self.get_context_data(
                form=form, message='პაროლი არასწორია.'
            ))
        login(self.request, user)  # session lasts SESSION_COOKIE_AGE (stays logged in)

        next_page = form.cleaned_data['next']
        if next_page and next_page != reverse('logout') and url_has_allowed_host_and_scheme(
            next_page, allowed_hosts={self.request.get_host()},
            require_https=self.request.is_secure(),
        ):
            return HttpResponseRedirect(next_page)
        return super().form_valid(form)


class LogoutView(LoginRequiredMixin, generic.View):
    """Logs out on POST only (the menu button). A plain link or another site
    can't log anyone out; an old bookmark to /logout/ shows a confirm button."""

    def get(self, request, *args, **kwargs):
        return render(request, 'mdf/logout.html')

    def post(self, request, *args, **kwargs):
        logout(request)
        return HttpResponseRedirect('/')


class PhotoView(LoginRequiredMixin, generic.FormView):
    """Each person can set their own login-page photo."""
    template_name = 'mdf/photo.html'
    form_class = PhotoForm
    success_url = reverse_lazy('niv-cover')

    def get_profile(self):
        user = self.request.user
        profile, _ = StaffProfile.objects.get_or_create(
            user=user, defaults={'display_name': user.get_full_name() or user.username}
        )
        return profile

    def get_initial(self):
        return {'full_name': self.get_profile().full_name}

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        ctx['profile'] = self.get_profile()
        return ctx

    def form_valid(self, form):
        profile = self.get_profile()
        profile.full_name = form.cleaned_data.get('full_name', '').strip()
        profile.save(update_fields=['full_name'])
        photo = form.cleaned_data.get('photo')
        if photo:
            if profile.photo:
                profile.photo.delete(save=False)
            profile.photo.save(f'{profile.user.username}.jpg', resize_photo(photo))
        messages.success(self.request, 'პროფილი შენახულია.')
        return super().form_valid(form)


# --------------------------------------------------------------------------
# Prescription (front side of NIV-300-9/a)
# --------------------------------------------------------------------------

def templates_for_page():
    return [
        {'id': t.pk, 'name': t.name, 'rows': t.rows}
        for t in PrescriptionTemplate.objects.order_by('-use_count', 'name')
    ]


def board_prefill(request):
    """A new, unsaved prescription with patient data from ?preop=, ?board=, or read-only GET params."""
    from .enums import RadialPulse
    from .models import BoardPatient, PreopPatient
    from .preop import (
        _clean_person_id,
        _fmt_ka_date,
        _num,
        calc_bmi,
        resolve_board_patient,
        resolve_preop_for_board,
    )

    def _niv_kwargs_from_preop(pre):
        from .preop.meds_freetext import _positive_clauses_text

        q = pre.questionnaire if isinstance(pre.questionnaire, dict) else {}
        s = pre.studies if isinstance(pre.studies, dict) else {}
        has_allergy = bool(
            q.get('allergy_iodine') or q.get('allergy_other')
            or q.get('ven_lidocaine_allergy') or q.get('allergy_chips')
            or _positive_clauses_text(q.get('allergy_text') or '')
        )
        # On NIV-300-9/a, `neuro` means 'მღვიძარე, ორიენტირებული' (alert & oriented)
        has_neuro = not bool(q.get('cea_disabling_stroke'))
        hba1c_v = _num(s.get('hba1c'), lo=3, hi=25)
        has_dm = bool(q.get('dm') or q.get('dm_insulin') or q.get('metformin') or (hba1c_v is not None and hba1c_v >= 6.5))
        bmi_val = calc_bmi(s.get('weight_kg'), s.get('height_cm'))
        if s.get('irregular_hr') or s.get('ecg') == 'afib_controlled':
            rad_pulse = RadialPulse.NON_REGULAR
        elif s.get('hr') is not None or s.get('ecg') == 'normal':
            rad_pulse = RadialPulse.REGULAR
        else:
            rad_pulse = ''
        return {
            'person_id': _clean_person_id(s.get('person_id')),
            'dob': _fmt_ka_date(s.get('birth_date')),
            'bmi_score': str(bmi_val) if bmi_val is not None else '',
            'diabetes': has_dm,
            'allergy': has_allergy,
            'neuro': has_neuro,
            'radial_pulse': rad_pulse,
        }

    if request.GET.get('preop', '').isdigit():
        p = PreopPatient.objects.filter(pk=int(request.GET['preop'])).first()
        if p:
            bp = resolve_board_patient(p)
            extra = _niv_kwargs_from_preop(p)
            return NivForm(
                title=p.patient_name,
                patient_name=p.patient_name,
                chamber_number=bp.bed if bp else '',
                diagnosis=p.diagnosis_text,
                **extra,
            )
    try:
        p = BoardPatient.objects.get(pk=int(request.GET.get('board', '')))
    except (TypeError, ValueError, BoardPatient.DoesNotExist):
        return prefill_niv_from_get(request)
    pre = resolve_preop_for_board(p)
    if pre:
        extra = _niv_kwargs_from_preop(pre)
        return NivForm(
            title=p.name,
            patient_name=p.name,
            chamber_number=p.bed,
            diagnosis=p.diagnosis or pre.diagnosis_text,
            **extra,
        )
    return NivForm(title=p.name, patient_name=p.name, chamber_number=p.bed, diagnosis=p.diagnosis)


class NivFormCoverView(LoginRequiredMixin, GetObjectMixin, generic.TemplateView):
    template_name = 'mdf/niv.html'

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        ctx['niv'] = self.get_object()
        if not ctx['niv']:
            ctx['niv'] = self.get_object(kwarg='as')
            ctx['can_update'] = False
        else:
            ctx['can_update'] = True
        if not ctx['niv']:
            ctx['niv'] = board_prefill(self.request)
        ctx['rx_templates'] = templates_for_page()
        from .quotes import quote_of_the_day, today_panel
        ctx['quote'] = quote_of_the_day()
        ctx['today_panel'] = today_panel()
        ctx['apply_template'] = self.request.GET.get('tpl', '')
        return ctx


def _row_columns():
    columns = ['id', 'title']
    for i in range(1, ROW_COUNT + 1):
        columns += [f'm{i}', f'n{i}']
    return columns


class NivTemplateListView(LoginRequiredMixin, generic.ListView):
    """List of all prescriptions (everyone sees everyone's)."""
    model = NivForm
    template_name = 'mdf/niv-templates.html'
    paginate_by = 50

    def get_search_term(self):
        return self.request.POST.get(
            'q', self.request.GET.get('q', '')
        ).strip()

    def get_queryset(self):
        qs = NivForm.objects.only(*_row_columns(), 'diagnosis', 'doe', 'patient_name', 'card_number').order_by('-id')
        q = self.get_search_term()
        if q:
            qs = qs.filter(
                Q(title__icontains=q) | Q(doe__icontains=q) |
                Q(patient_name__icontains=q) | Q(department__icontains=q) |
                Q(card_number__icontains=q) | Q(chamber_number__icontains=q) |
                Q(diagnosis__icontains=q) | Q(person_id__icontains=q)
            )
        return qs

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        ctx['q'] = self.get_search_term()
        ctx['new_niv_qs'] = niv_prefill_qs(self.request)
        return ctx

    def paginate_queryset(self, queryset, page_size):
        # An out-of-range ?page= shows the last page instead of a 404 error.
        paginator = self.get_paginator(queryset, page_size)
        page = paginator.get_page(self.request.GET.get('page'))
        return paginator, page, page.object_list, page.has_other_pages()

    def post(self, request, *args, **kwargs):
        self.object_list = self.get_queryset()
        return self.render_to_response(self.get_context_data())

    def get_template_names(self):
        if self.request.method == 'POST':
            return ['mdf/niv-form-search.html']
        return ['mdf/niv-templates.html']


def prescription_title(data, instance=None):
    """Internal name of a prescription = the patient's name (or diagnosis)."""
    for field in ('patient_name', 'diagnosis'):
        value = ' '.join((data.get(field) or '').split())
        if value:
            return value[:255]
    if instance and instance.title:
        return instance.title
    return f'დანიშნულება {timezone.localtime():%d.%m.%Y %H:%M}'


class NivTemplateCreateView(LoginRequiredMixin, GetObjectMixin, generic.View):
    """Save a prescription (new, update, or "Save As" copy)."""
    http_method_names = ['post']

    def post(self, request, *args, **kwargs):
        data = request.POST.copy()
        validated_data, _ = validate_take_medicine(data)
        data.update(validated_data)

        action = request.POST.get('action')
        instance = self.get_object()
        # no separate name: the prescription is known by the patient (and diagnosis)
        data['title'] = prescription_title(data, instance)

        conflict = None
        sent_version = request.POST.get('v')
        if instance and action != 'save_as' and sent_version and sent_version != instance.version:
            # someone else saved it after this page was opened: keep both, overwrite nothing
            conflict = instance
            action = 'save_as'

        if instance and action == 'save_as':
            # "Save As": create a copy with the edits, leave the original as it was.
            for name, value in model_to_dict(instance).items():
                if name == 'id' or name in data or value in (None, False):
                    continue
                data[name] = json.dumps(value) if isinstance(value, (dict, list)) else value
            form = NivFormForm(data=data)
        elif instance:
            form = NivFormForm(instance=instance, data=data)
        else:
            form = NivFormForm(data=data)

        if not form.is_valid():
            logger.warning('NivForm save failed: %s', form.errors.as_json())
            for field, errors in form.errors.items():
                label = form.fields[field].label if field in form.fields else field
                messages.error(request, f'{label}: {" ".join(errors)}')
            messages.error(request, 'დანიშნულება ვერ შეინახა. გაასწორეთ შეცდომა და სცადეთ თავიდან.')
            back = reverse('niv-cover')
            if instance:
                back = f'{back}?t={instance.pk}'
            return HttpResponseRedirect(back)

        instance = form.save(commit=False)
        instance.updated_by = request.user
        instance.save()
        cover = reverse('niv-cover')
        if conflict:
            from .board import person_name
            if conflict.updated_by_id == request.user.pk:
                who = 'თქვენ, სხვა ფანჯარაში'
            else:
                who = person_name(conflict.updated_by) or 'სხვა მომხმარებელი'
            when = f', {timezone.localtime(conflict.updated_at):%H:%M}' if conflict.updated_at else ''
            messages.warning(request, f'სანამ ეს დანიშნულება ღია გქონდათ, ის შეიცვალა ({who}{when}). '
                                      'ის ვერსია უცვლელად დარჩა, თქვენი კი შეინახა ცალკე ასლად (ახლა ის არის გახსნილი). '
                                      'შეადარეთ ორივე და ზედმეტი წაშალეთ.')
            return HttpResponseRedirect(f'{cover}?t={instance.pk}')
        messages.success(request, f'დანიშნულება „{instance.title}“ შენახულია.')

        if action == 'save_and_new':
            return HttpResponseRedirect(cover)
        if action == 'save_as':
            return HttpResponseRedirect(reverse('niv-templates'))
        return HttpResponseRedirect(f'{cover}?t={instance.pk}')


class NivTemplateDeleteView(LoginRequiredMixin, generic.View):
    http_method_names = ['post', 'delete']
    success_url = reverse_lazy('niv-templates')

    def post(self, request, *args, **kwargs):
        obj = get_object_or_404(NivForm, **kwargs)
        title = obj.title
        obj.delete()
        logger.info('NivForm %s (%s) deleted by %s', kwargs.get('pk'), title, request.user)
        if request.headers.get('x-requested-with') == 'XMLHttpRequest':
            return JsonResponse({'deleted': True})
        messages.success(request, f'დანიშნულება „{title}“ წაიშალა.')
        return HttpResponseRedirect(self.success_url)

    delete = post


__all__ = [
    'AUTOCOMPLETE_LIMIT', 'BACKUP_MODELS', 'BackupDownloadView', 'BaseAPIView', 'LoginView', 'LogoutView',
    'MedicineAPIView', 'NivDocumentView', 'NivFormCoverView', 'NivTemplateCreateView', 'NivTemplateDeleteView',
    'NivTemplateListView', 'NosologyAnalysisView', 'NoteAPIView', 'PhotoView', 'SofficeLock',
    'TemplateDeleteView', 'TemplateFromAnalysisView', 'TemplateFromPrescriptionView', 'TemplateListView',
    'TemplateRenameView', 'TemplateSaveView', 'TemplateUsedView', '_save_template', 'board_prefill',
    'csrf_failure', 'prescription_title', 'templates_for_page', 'write_backup',
]
