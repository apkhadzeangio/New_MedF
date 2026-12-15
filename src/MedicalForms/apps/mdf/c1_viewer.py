"""ramaz.ge/1c/ — the 1C patient screen (c1viewer/, a separate Node service) behind the site login.

The Node service listens only on 127.0.0.1 and has no login of its own, so every request goes
through this view: a signed-in user is required, the service's local-only `/internal/` routes are
never forwarded, and the only POST allowed is the template preview (it writes nothing to 1C).
"""
import re
import urllib.error
import urllib.request

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.http import HttpResponse
from django.shortcuts import render
from django.utils.encoding import escape_uri_path
from django.views.decorators.csrf import csrf_exempt

_POST_ALLOWED = re.compile(r'^api/presets/[^/]+/render$')
_PASS_HEADERS = ('Content-Type', 'Cache-Control')
_MAX_BODY = 2 * 1024 * 1024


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
    if request.method == 'POST':
        if not _POST_ALLOWED.match(rest):
            return HttpResponse(status=405)
        body = request.body[:_MAX_BODY]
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
