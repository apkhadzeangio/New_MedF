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
import threading
import uuid

from django.conf import settings
from django.core.cache import cache
from django.http import HttpResponse, JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from .c1_client import C1ODataError, C1ReadOnlyClient, open_creds, seal_creds
from .c1_doppler import collect_for_import, fetch_file_bytes, fetch_patient_dopplers, is_guid, study_date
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
    """Check whether direct server-side 1C integration is enabled, reachable, and authenticated."""
    unauth = _require_staff(request)
    if unauth:
        return unauth
    url = _odata_url()
    want_probe = request.GET.get('probe') == '1'
    if not url:
        out = {'ok': True, 'enabled': False, 'authenticated': False, 'mode': 'off'}
        if want_probe:
            out['reachable'] = False
            out['portal_enabled'] = bool(getattr(settings, 'C1_PORTAL_ENABLED', False))
        return JsonResponse(out)
    user, _, mode = _resolve_creds(request)
    payload = {
        'ok': True,
        'enabled': True,
        'authenticated': bool(user),
        'mode': mode,
        'username': user,
    }
    if want_probe:
        from .emr.c1_health import probe_c1_odata
        probe = probe_c1_odata(url)
        payload['reachable'] = bool(probe.get('reachable'))
        if not payload['reachable']:
            payload['unreachable_reason'] = str(probe.get('reason') or '')
    return JsonResponse(payload)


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
    # Pre-load the patient name index in the background so the first search is instant
    threading.Thread(target=client.warm_patient_index, daemon=True).start()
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
    pid = re.sub(r'\D', '', request.GET.get('person_id') or '')[:11]
    if pkey and not _GUID_RE.match(pkey):
        return JsonResponse({'error': 'არასწორი patient_key'}, status=400)
    if ckey and not _GUID_RE.match(ckey):
        return JsonResponse({'error': 'არასწორი card_key'}, status=400)
    if not (pkey or cnum or pname or pid):
        return JsonResponse({'error': 'ჯერ აირჩიეთ პაციენტი ან შეავსეთ სახელი/ბარათის ნომერი'}, status=400)
    try:
        data = fetch_patient_lab_dynamics(
            client, patient_key=pkey, card_key=ckey, card_number=cnum, patient_name=pname, person_id=pid,
        )
        return JsonResponse(data)
    except C1ODataError as exc:
        if exc.status == 401 and state == 'session':
            request.session.pop(SESSION_KEY, None)
        return JsonResponse({'error': exc.message}, status=401 if exc.status == 401 else 502)


def _client_or_error(request):
    """Return (client, state, None) or (None, state, JsonResponse error)."""
    unauth = _require_staff(request)
    if unauth:
        return None, 'none', unauth
    client, state = _make_client(request)
    if client is None:
        code = 503 if state == 'disabled' else 401
        return None, state, JsonResponse({'error': '1C სესია არ არის აქტიური'}, status=code)
    return client, state, None


def _odata_error_response(request, exc: C1ODataError, state: str) -> JsonResponse:
    if exc.status == 401 and state == 'session':
        request.session.pop(SESSION_KEY, None)
    return JsonResponse({'error': exc.message}, status=401 if exc.status == 401 else 502)


@never_cache
@require_GET
def dopplers(request):
    """All Smart-XT Doppler studies of a patient (ambulatory + inpatient) with dynamics."""
    client, state, err = _client_or_error(request)
    if err:
        return err
    pkey = (request.GET.get('patient_key') or '').strip()
    cnum = (request.GET.get('card_number') or '').strip()[:60]
    pname = (request.GET.get('patient_name') or '').strip()[:120]
    pid = re.sub(r'\D', '', request.GET.get('person_id') or '')[:11]
    if pkey and not is_guid(pkey):
        return JsonResponse({'error': 'არასწორი patient_key'}, status=400)
    if not (pkey or cnum or pname or pid):
        return JsonResponse({'error': 'ჯერ აირჩიეთ პაციენტი'}, status=400)
    try:
        return JsonResponse(fetch_patient_dopplers(
            client, patient_key=pkey, card_number=cnum, patient_name=pname, person_id=pid,
        ))
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)


@never_cache
@require_GET
def file_view(request):
    """Stream an attached 1C file (e.g. original Doppler PDF) to logged-in staff."""
    client, state, err = _client_or_error(request)
    if err:
        return err
    vkey = (request.GET.get('version_key') or '').strip()
    if not is_guid(vkey):
        return JsonResponse({'error': 'არასწორი version_key'}, status=400)
    try:
        raw = fetch_file_bytes(client, vkey)
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)
    if not raw:
        return JsonResponse({'error': 'ფაილი ვერ მოიძებნა'}, status=404)
    ctype = 'application/pdf' if raw[:5] == b'%PDF-' else 'image/png'
    resp = HttpResponse(raw, content_type=ctype)
    resp['Content-Disposition'] = 'inline; filename="doppler.' + ('pdf' if ctype == 'application/pdf' else 'png') + '"'
    resp['Cache-Control'] = 'private, max-age=600'
    return resp


@never_cache
@require_POST
def case_doppler_import(request, pk):
    """Import every 1C Smart-XT Doppler of the chosen patient into a MedicalForms case."""
    from django.core.files.base import ContentFile
    from django.shortcuts import get_object_or_404
    from django.utils import timezone

    from .models import Case, DopplerStudy

    client, state, err = _client_or_error(request)
    if err:
        return err
    case = get_object_or_404(Case, pk=pk)
    try:
        body = json.loads((request.body or b'{}').decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({'error': 'არასწორი მოთხოვნა'}, status=400)
    pkey = str(body.get('patient_key') or '').strip()
    if not is_guid(pkey):
        return JsonResponse({'error': 'ჯერ აირჩიეთ პაციენტი 1C-ის ძებნიდან'}, status=400)
    try:
        studies = collect_for_import(client, pkey)
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)
    if not studies:
        return JsonResponse({'ok': True, 'created': 0, 'skipped': 0, 'found': 0})

    existing = {str((d.data or {}).get('c1_version_key') or '') for d in case.dopplers.all()}
    today = timezone.localdate()
    created = skipped = 0
    for s in studies:
        if s['version_key'] in existing:
            skipped += 1
            continue
        data = dict(s['data'])
        data['c1_version_key'] = s['version_key']
        data['source'] = '1C'
        performed = study_date(s['iso']) or today
        study = DopplerStudy(case=case, performed_on=min(performed, today), data=data, created_by=request.user)
        ext = 'pdf' if s['raw'][:5] == b'%PDF-' else 'png'
        study.file.save(f'{uuid.uuid4().hex}.{ext}', ContentFile(s['raw']), save=False)
        study.save()
        created += 1
    if created:
        Case.objects.filter(pk=case.pk).update(updated_at=timezone.now(), updated_by=request.user)
    return JsonResponse({'ok': True, 'created': created, 'skipped': skipped, 'found': len(studies)})


@never_cache
@require_GET
def doc_view(request):
    """Readable view of one 1C medical document (e.g. a Doppler template) for staff."""
    from django.utils.html import escape

    from .c1_cda import tables_to_html
    from .c1_doppler_docs import doc_tables

    client, state, err = _client_or_error(request)
    if err:
        return err
    dkey = (request.GET.get('doc_key') or '').strip()
    if not is_guid(dkey):
        return JsonResponse({'error': 'არასწორი doc_key'}, status=400)
    try:
        tables = doc_tables(client, dkey)
    except C1ODataError as exc:
        return _odata_error_response(request, exc, state)
    body = tables_to_html(tables) or '<p>დოკუმენტის შიგთავსი 1C-დან ვერ წავიკითხე.</p>'
    title = escape(request.GET.get('title') or '1C დოკუმენტი')
    page = (
        '<!doctype html><html lang="ka"><head><meta charset="utf-8"><title>' + title + '</title>'
        '<style>body{font-family:"Noto Sans Georgian",sans-serif;margin:24px;color:#1B2437}'
        'table{border-collapse:collapse;width:100%;margin-bottom:16px}'
        'td{border:1px solid #D5D9E3;padding:5px 8px;font-size:13.5px;vertical-align:top}'
        '@media print{body{margin:0}}</style></head><body><h3>' + title + '</h3>' + body + '</body></html>'
    )
    resp = HttpResponse(page, content_type='text/html; charset=utf-8')
    resp['Cache-Control'] = 'private, no-store'
    resp['X-Frame-Options'] = 'SAMEORIGIN'
    return resp
