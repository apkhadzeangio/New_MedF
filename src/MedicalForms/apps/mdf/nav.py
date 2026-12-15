"""Role-based navigation context builder for the site header (`header.html`)."""
from django.urls import reverse

from .models import StaffProfile

NAV_ITEMS = {
    'c1-viewer': '1C კლინიკა',
    'board': 'პაციენტების დაფა',
    'preop': 'წინასაოპერაციო',
    'cases': 'ქეისები',
    'niv-cover': 'ახალი დანიშნულება',
    'niv-templates': 'დანიშნულებები',
    'blood-order': 'სისხლის შეკვეთა',
    'consent-list': 'თანხმობა',
    'roster': 'განრიგი',
    'rx-templates': 'შაბლონები',
    'rx-analysis': 'ნოზოლოგიების ანალიზი',
}

DOCTOR_PRIMARY = ('c1-viewer', 'board', 'preop', 'cases', 'niv-cover', 'niv-templates')
DOCTOR_MORE = ('blood-order', 'consent-list', 'roster', 'rx-templates', 'rx-analysis')

NURSE_PRIMARY = ('preop', 'board', 'niv-templates', 'blood-order', 'consent-list', 'c1-viewer')
NURSE_MORE = ('niv-cover', 'cases', 'roster', 'rx-templates', 'rx-analysis')

_PREFIX_MATCH = {
    'c1-viewer': 'c1',
    'board': 'board',
    'preop': 'preop',
    'cases': 'case',
    'consent-list': 'consent',
    'roster': 'roster',
}


def _is_active(key, url_name, request):
    if not url_name:
        return False
    if key == 'niv-cover':
        return url_name == 'niv-cover' and not request.GET.get('t')
    prefix = _PREFIX_MATCH.get(key)
    if prefix:
        return url_name.startswith(prefix)
    return url_name == key


def _make_item(key, url_name, request):
    return {
        'url_name': key,
        'href': reverse(key),
        'label': NAV_ITEMS[key],
        'active': _is_active(key, url_name, request),
    }


def _resolve_role_label(user, role):
    if user and getattr(user, 'is_authenticated', False):
        if getattr(user, 'is_superuser', False) or getattr(user, 'is_staff', False):
            return 'ადმინისტრატორი'
    if role == StaffProfile.Role.NURSE:
        return 'ექთანი'
    if role == StaffProfile.Role.DOCTOR:
        return 'ექიმი'
    return 'პერსონალი'


def build_nav_context(request, c1_enabled):
    """Return primary/more navigation lists and role badge label for ``header.html``."""
    user = getattr(request, 'user', None)
    is_auth = bool(user and getattr(user, 'is_authenticated', False))
    role = (
        StaffProfile.objects.filter(user_id=user.pk).values_list('role', flat=True).first()
        if is_auth else None
    )
    is_nurse = (role == StaffProfile.Role.NURSE)
    url_name = getattr(getattr(request, 'resolver_match', None), 'url_name', '') or ''

    primary_keys = NURSE_PRIMARY if is_nurse else DOCTOR_PRIMARY
    more_keys = NURSE_MORE if is_nurse else DOCTOR_MORE

    primary = [
        _make_item(key, url_name, request)
        for key in primary_keys
        if key != 'c1-viewer' or c1_enabled
    ]
    more = [_make_item(key, url_name, request) for key in more_keys]

    return {
        'nav_primary': primary,
        'nav_more': more,
        'nav_more_active': any(item['active'] for item in more),
        'user_role_label': _resolve_role_label(user, role),
    }
