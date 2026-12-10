"""Staff accounts from the site itself: add a person (name, photo, password, role), edit, switch off.

Only a doctor (or a superuser / staff user) may manage accounts. A nurse account cannot
approve pre-op patients (see preop.views.parsers.is_doctor_user).
"""
from django import forms
from django.contrib import messages
from django.contrib.auth import get_user_model
from django.contrib.auth.mixins import LoginRequiredMixin
from django.contrib.auth.models import Group
from django.http import HttpResponseForbidden, HttpResponseRedirect
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.views import generic

from .models import StaffProfile
from .utils import resize_photo

DOCTORS_GROUP = 'ექიმები'   # same group as the setup_staff command (medicines list in /admin/)


def can_manage_staff(user):
    if not user.is_authenticated:
        return False
    if user.is_superuser or user.is_staff:
        return True
    profile = getattr(user, 'profile', None)
    try:
        return bool(profile and profile.is_doctor)
    except StaffProfile.DoesNotExist:
        return False


class StaffForm(forms.Form):
    display_name = forms.CharField(label='სახელი (შესვლის გვერდზე)', max_length=50)
    full_name = forms.CharField(label='სახელი და გვარი (ბლანკებისთვის)', max_length=150, required=False)
    username = forms.CharField(label='მომხმარებლის სახელი (შესასვლელად)', max_length=150, required=False)
    password = forms.CharField(label='პაროლი', max_length=128, required=False, strip=False)
    role = forms.ChoiceField(label='როლი', choices=StaffProfile.Role.choices)
    photo = forms.ImageField(label='ფოტო', required=False)
    show_on_login = forms.BooleanField(label='ჩანს შესვლის გვერდზე', required=False)
    is_active = forms.BooleanField(label='ანგარიში აქტიურია', required=False)
    order = forms.IntegerField(label='რიგითობა', min_value=0, max_value=999, required=False)

    def __init__(self, *args, instance=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.instance = instance
        if instance is None:
            self.fields['username'].required = True
            self.fields['password'].required = True
        else:
            self.fields['username'].disabled = True
            self.fields['password'].label = 'ახალი პაროლი (ცარიელი = არ იცვლება)'

    def clean_username(self):
        username = (self.cleaned_data.get('username') or '').strip()
        if self.instance is not None:
            return self.instance.user.username
        validator = get_user_model().username_validator
        try:
            validator(username)
        except forms.ValidationError:
            raise forms.ValidationError('მხოლოდ ასოები, ციფრები და @ . + - _ (ჰარის გარეშე).') from None
        if get_user_model().objects.filter(username__iexact=username).exists():
            raise forms.ValidationError('ეს მომხმარებლის სახელი უკვე დაკავებულია.')
        return username

    def clean_photo(self):
        photo = self.cleaned_data.get('photo')
        if photo and photo.size > 10 * 1024 * 1024:
            raise forms.ValidationError('ფოტო ძალიან დიდია (მაქს. 10 MB).')
        return photo


def _initial(profile):
    return {
        'display_name': profile.display_name, 'full_name': profile.full_name,
        'username': profile.user.username, 'role': profile.role, 'show_on_login': profile.show_on_login,
        'is_active': profile.user.is_active, 'order': profile.order,
    }


def _save(form, profile=None):
    data = form.cleaned_data
    User = get_user_model()
    if profile is None:
        user = User.objects.create_user(username=data['username'], password=data['password'])
        profile = StaffProfile(user=user)
    else:
        user = profile.user
        if data['password']:
            user.set_password(data['password'])
    user.is_active = data['is_active'] if form.instance is not None else True
    user.save()
    profile.display_name = data['display_name'].strip()
    profile.full_name = (data.get('full_name') or '').strip()
    profile.role = data['role']
    profile.show_on_login = data['show_on_login'] if form.instance is not None else True
    if data.get('order') is not None:
        profile.order = data['order']
    profile.save()
    group, _ = Group.objects.get_or_create(name=DOCTORS_GROUP)
    if profile.is_doctor:
        user.groups.add(group)
    else:
        user.groups.remove(group)
    photo = data.get('photo')
    if photo:
        if profile.photo:
            profile.photo.delete(save=False)
        profile.photo.save(f'{user.username}.jpg', resize_photo(photo))
    return profile


class _StaffAccess(LoginRequiredMixin):
    def dispatch(self, request, *args, **kwargs):
        if request.user.is_authenticated and not can_manage_staff(request.user):
            return HttpResponseForbidden('თანამშრომლების მართვა მხოლოდ ექიმს შეუძლია.')
        return super().dispatch(request, *args, **kwargs)


class StaffListView(_StaffAccess, generic.TemplateView):
    template_name = 'mdf/staff_list.html'

    def get_context_data(self, **kwargs):
        ctx = super().get_context_data(**kwargs)
        ctx['profiles'] = StaffProfile.objects.select_related('user').order_by('-user__is_active', 'order', 'display_name')
        return ctx


class StaffFormView(_StaffAccess, generic.View):
    template_name = 'mdf/staff_form.html'

    def _render(self, request, form, profile):
        return render(request, self.template_name, {'form': form, 'profile': profile})

    def get(self, request, pk=None):
        profile = get_object_or_404(StaffProfile.objects.select_related('user'), pk=pk) if pk else None
        initial = _initial(profile) if profile else {'role': StaffProfile.Role.DOCTOR, 'show_on_login': True,
                                                     'is_active': True}
        return self._render(request, StaffForm(initial=initial, instance=profile), profile)

    def post(self, request, pk=None):
        profile = get_object_or_404(StaffProfile.objects.select_related('user'), pk=pk) if pk else None
        form = StaffForm(request.POST, request.FILES, instance=profile,
                         initial=_initial(profile) if profile else None)
        if not form.is_valid():
            return self._render(request, form, profile)
        if profile is not None and profile.user_id == request.user.pk and not form.cleaned_data['is_active']:
            form.add_error('is_active', 'საკუთარ ანგარიშს ვერ გამორთავთ.')
            return self._render(request, form, profile)
        saved = _save(form, profile)
        messages.success(request, f'{saved.display_name} — შენახულია.')
        return HttpResponseRedirect(reverse('staff'))
