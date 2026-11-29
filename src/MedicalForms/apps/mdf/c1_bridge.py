"""Staff-only Django endpoints bridging MedicalForms directly to 1C OData (READ-ONLY).

Configuration via .env (never committed):
- C1_ODATA_URL: e.g. http://<host>:<port>/md_angio_01/odata/standard.odata
- C1_ODATA_USER / C1_ODATA_PASSWORD (optional): clinic-wide read-only service account.
  If omitted, each logged-in doctor signs into 1C once per session (credentials are
  stored encrypted in their Django session using SECRET_KEY).
"""
from __future__ import annotations

import json
import re

from django.conf import settings
from django.core.cache import cache
from django.http import JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from .c1_client import C1ODataError, C1ReadOnlyClient, open_creds, seal_creds
from .c1_labs import fetch_patient_lab_dynamics

SESSION_KEY = 'c1_odata_creds'
_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def _odata_url() -> str:
    return str(getattr(settings, 'C1_ODATA_URL', '') or '').strip().rstrip('/')


def _service_creds() -> tuple[str, str]:
    user = str(getattr(settings, 'C1_ODATA_USER', '') or '').strip()
    pwd = str(getattr(settings, 'C1_ODATA_PASSWORD', '') or '')
    return user, pwd


def _resolve_creds(request) -> tuple[str, str, str]:
    """Return (username, password, mode) where mode is 'service', 'session', or 'none'."""
    svc_user, svc_pwd = _service_creds()
    if svc_user:
        return svc_user, svc_pwd, 'service'
    sealed = request.session.get(SESSION_KEY)
    if sealed:
        creds = open_creds(sealed, settings.SECRET_KEY)
        if creds and creds[0]:
            return creds[0], creds[1], 'session'
    return '', '', 'none'


def _make_client(request) -> tuple[C1ReadOnlyClient | None, str]:
    url = _odata_url()
    if not url:
        return None, 'disabled'
    user, pwd, mode = _resolve_creds(request)
    if not user:
        return None, 'unauthenticated'
    client = C1ReadOnlyClient(
        url,
        user,
        pwd,
        timeout=18,
        cache_getter=cache.get,
        cache_setter=cache.set,
    )
    return client, mode


def _require_staff(request) -> JsonResponse | None:
    if not request.user.is_authenticated:
        return JsonResponse({'error': 'ავტორიზაცია აუცილებელია'}, status=401)
    return None


@never_cache
@require_GET
def ping(request):
    """Check whether direct server-side 1C integration is enabled and authenticated."""
    unauth = _require_staff(request)
    if unauth:
        return unauth
    url = _odata_url()
    if not url:
        return JsonResponse({'ok': True, 'enabled': False, 'authenticated': False, 'mode': 'off'})
    user, _, mode = _resolve_creds(request)
    return JsonResponse({
        'ok': True,
        'enabled': True,
        'authenticated': bool(user),
        'mode': mode,
        'username': user,
    })


@never_cache
@require_POST
def login_1c(request):
    """Verify doctor's 1C credentials against OData and store encrypted in session."""
    unauth = _require_staff(request)
    if unauth:
        return unauth
    url = _odata_url()
    if not url:
        return JsonResponse({'error': '1C სერვერი არ არის კონფიგურირებული'}, status=503)
    try:
        body = json.loads((request.body or b'{}').decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({'error': 'არასწორი მოთხოვნა'}, status=400)
    username = str(body.get('username') or '').strip()
    password = str(body.get('password') or '')
    if not username:
        return JsonResponse({'error': 'შეიყვანეთ 1C მომხმარებლის სახელი'}, status=400)

    client = C1ReadOnlyClient(url, username, password, timeout=15)
    try:
        info = client.verify_connection()
    except C1ODataError as exc:
        status = 401 if exc.status == 401 else 502
        return JsonResponse({'error': exc.message}, status=status)

    request.session[SESSION_KEY] = seal_creds(username, password, settings.SECRET_KEY)
    return JsonResponse({'ok': True, 'username': username, 'session': info})


@never_cache
@require_POST
def logout_1c(request):
    """Clear session-stored 1C credentials."""
    unauth = _require_staff(request)
    if unauth:
        return unauth
    request.session.pop(SESSION_KEY, None)
    return JsonResponse({'ok': True})


@never_cache
@require_GET
def search(request):
    """Search active 1C inpatients first, then full 1C patient catalog."""
    unauth = _require_staff(request)
    if unauth:
        return unauth
    client, state = _make_client(request)
    if client is None:
        code = 503 if state == 'disabled' else 401
        return JsonResponse({'error': '1C სესია არ არის აქტიური'}, status=code)
    q = (request.GET.get('q') or '')[:120]
    try:
        items = client.bridge_search_patients(q)
        return JsonResponse({'items': items})
    except C1ODataError as exc:
        if exc.status == 401 and state == 'session':
            request.session.pop(SESSION_KEY, None)
        return JsonResponse({'error': exc.message}, status=401 if exc.status == 401 else 502)


@never_cache
@require_GET
def patient(request):
    """Fetch a single 1C patient's flat autofill profile."""
    unauth = _require_staff(request)
    if unauth:
        return unauth
    client, state = _make_client(request)
    if client is None:
        code = 503 if state == 'disabled' else 401
        return JsonResponse({'error': '1C სესია არ არის აქტიური'}, status=code)
    pkey = (request.GET.get('patient_key') or '').strip()
    ckey = (request.GET.get('card_key') or '').strip()
    if not _GUID_RE.match(pkey):
        return JsonResponse({'error': 'არასწორი patient_key'}, status=400)
    if ckey and not _GUID_RE.match(ckey):
        return JsonResponse({'error': 'არასწორი card_key'}, status=400)
    try:
        data = client.bridge_get_patient_profile(pkey, card_key=ckey)
        return JsonResponse(data)
    except C1ODataError as exc:
        if exc.status == 401 and state == 'session':
            request.session.pop(SESSION_KEY, None)
        return JsonResponse({'error': exc.message}, status=401 if exc.status == 401 else 502)


@never_cache
@require_GET
def labs(request):
    """Fetch chronological lab analyses & dynamics for a patient's inpatient stay."""
    unauth = _require_staff(request)
    if unauth:
        return unauth
    client, state = _make_client(request)
    if client is None:
        code = 503 if state == 'disabled' else 401
        return JsonResponse({'error': '1C სესია არ არის აქტიური'}, status=code)
    pkey = (request.GET.get('patient_key') or '').strip()
    ckey = (request.GET.get('card_key') or '').strip()
    cnum = (request.GET.get('card_number') or '').strip()[:60]
    pname = (request.GET.get('patient_name') or '').strip()[:120]
    if pkey and not _GUID_RE.match(pkey):
        return JsonResponse({'error': 'არასწორი patient_key'}, status=400)
    if ckey and not _GUID_RE.match(ckey):
        return JsonResponse({'error': 'არასწორი card_key'}, status=400)
    if not (pkey or cnum or pname):
        return JsonResponse({'error': 'ჯერ აირჩიეთ პაციენტი ან შეავსეთ სახელი/ბარათის ნომერი'}, status=400)
    try:
        data = fetch_patient_lab_dynamics(
            client, patient_key=pkey, card_key=ckey, card_number=cnum, patient_name=pname,
        )
        return JsonResponse(data)
    except C1ODataError as exc:
        if exc.status == 401 and state == 'session':
            request.session.pop(SESSION_KEY, None)
        return JsonResponse({'error': exc.message}, status=401 if exc.status == 401 else 502)
