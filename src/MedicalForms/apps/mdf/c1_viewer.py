"""ramaz.ge/1c/ — the 1C patient screen (c1viewer/, a separate Node service) behind two logins.

The Node service listens only on 127.0.0.1 and has no login of its own, so every request goes
through this view: a signed-in site user is required, and then the user's own 1C account
(checked against 1C once, at /1c-login/; the password is not kept). The service's local-only
`/internal/` routes are never forwarded, and the only POSTs allowed are the template preview
and the upload of lab results saved from 1C, whose stamp / facsimile images the service keeps
on this server for printing (neither writes anything to 1C). Data itself is read by the service with its shared read-only account.
"""
import logging
import re
import time
import urllib.error
import urllib.request
from urllib.parse import quote

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.core.cache import cache
from django.http import HttpResponse, JsonResponse
from django.shortcuts import redirect, render
from django.utils.encoding import escape_uri_path
from django.utils.http import url_has_allowed_host_and_scheme
from django.views.decorators.csrf import csrf_exempt

_POST_ALLOWED = re.compile(r'^(api/presets/[^/]+/render|api/print/lab-assets/import)$')
# The lab stamp and staff signatures printed on every lab sheet: only administrators replace them.
_STAFF_ONLY_POST = re.compile(r'^api/print/lab-assets/import$')
_PASS_HEADERS = ('Content-Type', 'Cache-Control')
_MAX_BODY = 2 * 1024 * 1024

SESSION_KEY = 'c1_viewer_login'      # {'user': <1C user name>, 'at': <unix time>}
LOGIN_HOURS = 12                     # a 1C login lasts one working shift
MAX_FAILS = 5                        # wrong 1C passwords per site user ...
FAIL_WINDOW = 15 * 60                # ... within 15 minutes, then a pause

log = logging.getLogger('mdf.c1viewer')


def c1_user(request):
    """The verified 1C user name for this session, or '' (none yet, or older than LOGIN_HOURS)."""
    data = request.session.get(SESSION_KEY) or {}
    if data.get('user') and time.time() - float(data.get('at') or 0) < LOGIN_HOURS * 3600:
        return data['user']
    return ''


def _fails_key(request):
    return f'c1v-login-fails:{request.user.pk}'


def _verify(username, password):
    """('', None) when 1C accepts the account, else (error text, http status)."""
    from .c1_bridge import _odata_url
    from .c1_client import C1ODataError, C1ReadOnlyClient

    url = _odata_url()
    if not url:
        return '1C სერვერი საიტზე არ არის მითითებული (C1_ODATA_URL)', 503
    try:
        C1ReadOnlyClient(url, username, password, timeout=15).verify_connection()
    except C1ODataError as exc:
        if exc.status == 401:
            return 'მომხმარებელი ან პაროლი არასწორია', 401
        return f'1C არ პასუხობს: {exc.message}', 502
    return '', None


@login_required
def login_view(request):
    """/1c-login/ — the user's own 1C account opens the 1C screen."""
    nxt = request.POST.get('next') or request.GET.get('next') or '/1c/'
    if not nxt.startswith('/1c/') or not url_has_allowed_host_and_scheme(nxt, allowed_hosts={request.get_host()}):
        nxt = '/1c/'
    error, username = '', ''
    if request.method == 'POST':
        username = (request.POST.get('username') or '').strip()
        password = request.POST.get('password') or ''
        fails = cache.get(_fails_key(request), 0)
        if fails >= MAX_FAILS:
            error = 'ძალიან ბევრი არასწორი მცდელობა. სცადეთ 15 წუთში.'
        elif not username or not password:
            error = 'შეიყვანეთ 1C-ის მომხმარებელი და პაროლი'
        else:
            error, _status = _verify(username, password)
            if not error:
                cache.delete(_fails_key(request))
                request.session[SESSION_KEY] = {'user': username, 'at': time.time()}
                log.info('1C screen login: site user %s as 1C user %s', request.user.username, username)
                return redirect(nxt)
            if _status == 401:
                cache.set(_fails_key(request), fails + 1, FAIL_WINDOW)
                log.warning('1C screen login failed: site user %s as 1C user %s',
                            request.user.username, username)
    return render(request, 'mdf/c1_login.html', {
        'error': error, 'username': username, 'next': nxt,
    }, status=429 if error.startswith('ძალიან') else 200)


@login_required
def logout_view(request):
    """/1c-logout/ — forget the 1C login (the site login stays) and what the screen kept in the browser."""
    request.session.pop(SESSION_KEY, None)
    return render(request, 'mdf/c1_logout.html')


def _upstream():
    return getattr(settings, 'C1_VIEWER_URL', 'http://127.0.0.1:3001').rstrip('/')


def _unavailable(request, rest):
    if rest.startswith('api/'):
        return HttpResponse(
            '{"error": "1C ეკრანის სერვისი ამჟამად გამორთულია"}',
            status=503, content_type='application/json; charset=utf-8',
        )
    return render(request, 'mdf/c1_viewer_down.html', status=503)


@csrf_exempt
@login_required
def proxy(request, rest=''):
    if rest.startswith('internal') or '..' in rest:
        return HttpResponse(status=404)
    if not c1_user(request) and not rest.startswith('assets/'):
        if rest.startswith('api/'):
            return JsonResponse({'error': 'საჭიროა 1C-ში შესვლა — განაახლეთ გვერდი'}, status=401)
        return redirect('/1c-login/?next=' + quote(request.get_full_path(), safe='/'))
    if request.method == 'POST':
        if not _POST_ALLOWED.match(rest):
            return HttpResponse(status=405)
        if _STAFF_ONLY_POST.match(rest) and not (request.user.is_staff or request.user.is_superuser):
            return JsonResponse({'error': 'ბეჭდისა და ხელმოწერების ატვირთვა მხოლოდ ადმინისტრატორს შეუძლია'}, status=403)
        if len(request.body) > _MAX_BODY:
            return JsonResponse({'error': 'ფაილი ძალიან დიდია'}, status=413)
        body = request.body
    elif request.method in ('GET', 'HEAD'):
        body = None
    else:
        return HttpResponse(status=405)

    # Re-encode the path exactly as the browser sent it (ids may contain %-escaped characters).
    raw = escape_uri_path(request.path_info)
    sub = raw.split('/1c/', 1)[1] if '/1c/' in raw else ''
    url = f'{_upstream()}/{sub}'
    if request.META.get('QUERY_STRING'):
        url += '?' + request.META['QUERY_STRING']
    headers = {'Accept': request.headers.get('Accept', '*/*')}
    if body is not None:
        headers['Content-Type'] = request.headers.get('Content-Type', 'application/json')
    req = urllib.request.Request(url, data=body, headers=headers, method=request.method)
    timeout = getattr(settings, 'C1_VIEWER_TIMEOUT', 30)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 (fixed local URL)
            status, data, rh = resp.status, resp.read(), resp.headers
    except urllib.error.HTTPError as exc:
        status, data, rh = exc.code, exc.read(), exc.headers
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        return _unavailable(request, rest)

    out = HttpResponse(data, status=status)
    for name in _PASS_HEADERS:
        if rh.get(name):
            out[name] = rh[name]
    if not rest.startswith('assets/'):
        out['Cache-Control'] = 'no-store, private'  # patient data: never kept by browsers or proxies
    return out
