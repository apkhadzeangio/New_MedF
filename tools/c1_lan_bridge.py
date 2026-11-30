"""Pure-stdlib Clinic LAN 1C Bridge (`127.0.0.1:8787` -> `10.10.1.180`, STRICT READ-ONLY).

Allows `https://ramaz.ge` (forms, Pre-op Stage-1 labs, and `/1c/` HIS portal) to read
hospital 1C OData directly over the clinic LAN (`10.10.1.180`) even when external
router port-forwarding (`81.16.249.115:1789`) is closed.

Security guarantees:
- Binds strictly to `127.0.0.1` (loopback only — unreachable from other LAN hosts).
- Enforces strict Origin allowlist (`https://ramaz.ge` + localhost dev) + Chromium PNA.
- Stores 1C credentials ONLY in RAM (never written to disk, never sent to `ramaz.ge`).
- Zero patient names/IDs/query strings in logs.
"""
from __future__ import annotations

import datetime
import hashlib
import hmac
import html
import json
import math
import os
import pathlib
import re
import secrets
import sys
import threading
import time
import types
import urllib.parse
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal, InvalidOperation
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
MEDF_SRC = REPO_ROOT / 'src' / 'MedicalForms'
if str(MEDF_SRC) not in sys.path:
    sys.path.insert(0, str(MEDF_SRC))


def _install_stdlib_preop_shim() -> None:
    """Allow importing `apps.mdf.preop.c1_import` even on bare Python without Django."""
    if 'apps.mdf.preop.c1_import' in sys.modules:
        return
    preop_dir = MEDF_SRC / 'apps' / 'mdf' / 'preop'
    pkg = types.ModuleType('apps.mdf.preop')
    pkg.__path__ = [str(preop_dir)]
    sys.modules.setdefault('apps.mdf.preop', pkg)

    num_re = re.compile(r'^[+-]?(?:\d+\.?\d*|\.\d+)$')

    def _fin_dec(val: Any) -> Decimal | None:
        if val is None or val == '' or isinstance(val, (bool, list, tuple, dict, set)):
            return None
        s_val = str(val).strip().replace(',', '.')
        if len(s_val) > 40 or not num_re.match(s_val):
            return None
        try:
            d = Decimal(s_val)
        except InvalidOperation:
            return None
        return d if (d.is_finite() and abs(d) <= Decimal('1e18')) else None

    def parse_plt_k(raw: Any, allow_negative_zero: bool = False) -> int | float | None:
        from apps.mdf.preop.registry import rule_value
        d = _fin_dec(raw)
        if d is None:
            return None
        if d < Decimal('1'):
            return 0 if allow_negative_zero else None
        u = rule_value('LAB_UNIT_AUTO_CONVERSION')
        if d > Decimal('2000000'):
            return None
        ambig_lo, ul_ge = Decimal(str(u['plt_ambig_lo'])), Decimal(str(u['plt_ul_ge']))
        if ambig_lo < d < ul_ge:
            return None
        if d >= ul_ge:
            d = d / Decimal('1000')
        if d < Decimal('1') or d > ambig_lo:
            return None
        q = d.quantize(Decimal('0.1'), rounding=ROUND_FLOOR)
        return int(q) if q == int(q) else float(q)

    def parse_wbc_k(raw: Any) -> int | float | None:
        from apps.mdf.preop.registry import rule_value
        d = _fin_dec(raw)
        if d is None or d < Decimal('0.1') or d > Decimal('150000'):
            return None
        u = rule_value('LAB_UNIT_AUTO_CONVERSION')
        coag = rule_value('LAB_WBC_PLT_COAG')
        ul_ge = Decimal(str(u['wbc_ul_ge']))
        if d >= ul_ge:
            d = d / Decimal('1000')
        if d < Decimal('0.1') or d > ul_ge:
            return None
        lo_b, hi_b = Decimal(str(coag['wbc_lo'])), Decimal(str(coag['wbc_hi']))
        if d < lo_b:
            q = d.quantize(Decimal('0.01'), rounding=ROUND_FLOOR)
        elif d > hi_b:
            q = d.quantize(Decimal('0.01'), rounding=ROUND_CEILING)
        else:
            q = d.quantize(Decimal('0.01'))
        return int(q) if q == int(q) else float(q)

    ut = types.ModuleType('apps.mdf.preop.utils')
    ut.parse_plt_k = parse_plt_k  # type: ignore[attr-defined]
    ut.parse_wbc_k = parse_wbc_k  # type: ignore[attr-defined]
    sys.modules.setdefault('apps.mdf.preop.utils', ut)


_install_stdlib_preop_shim()

from apps.mdf.c1_cda import tables_to_html  # noqa: E402
from apps.mdf.c1_client import C1ODataError, C1ReadOnlyClient  # noqa: E402
from apps.mdf.c1_doppler import fetch_file_bytes, fetch_patient_dopplers, is_guid  # noqa: E402
from apps.mdf.c1_doppler_docs import doc_tables  # noqa: E402
from apps.mdf.c1_emr import (  # noqa: E402
    emr_departments_list,
    emr_get_form066_detail,
    emr_get_inpatients,
    emr_get_meddoc_detail,
    emr_get_patient_overview,
    emr_get_template_detail,
    emr_get_templates,
    emr_search_icd10,
    emr_search_patients,
)
from apps.mdf.c1_labs import fetch_patient_lab_dynamics  # noqa: E402
from apps.mdf.preop.c1_import import (  # noqa: E402
    PreopC1Client,
    build_import_rows,
    enrich_candidates,
    fetch_latest_c1_indicators,
    match_or_pick_patient,
)

DEFAULT_ODATA_URL = os.environ.get('C1_LAN_ODATA_URL', 'http://10.10.1.180/md_angio_01/odata/standard.odata').strip().rstrip('/')
HOST = '127.0.0.1'
PORT = int(os.environ.get('C1_LAN_BRIDGE_PORT', '8787'))
ALLOWED_ORIGINS = {'https://ramaz.ge', 'https://www.ramaz.ge', 'http://ramaz.ge', 'http://www.ramaz.ge'}
_GUID_RE = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')

_MEM_CACHE: dict[str, tuple[float, Any]] = {}
_CACHE_LOCK = threading.Lock()
_SESSIONS: dict[str, tuple[C1ReadOnlyClient, str, str]] = {}  # tok -> (client, username, pwd)
_VIEW_KEYS: dict[str, str] = {}  # view_key -> tok
_SESSIONS_LOCK = threading.Lock()
_BRIDGE_SECRET = secrets.token_bytes(32)


def _cache_get(key: str) -> Any:
    now = time.monotonic()
    with _CACHE_LOCK:
        hit = _MEM_CACHE.get(key)
        if not hit:
            return None
        if hit[0] < now:
            _MEM_CACHE.pop(key, None)
            return None
        return hit[1]


def _cache_set(key: str, val: Any, ttl: int = 300) -> None:
    with _CACHE_LOCK:
        if len(_MEM_CACHE) > 800:
            _MEM_CACHE.clear()
        _MEM_CACHE[key] = (time.monotonic() + max(int(ttl or 60), 5), val)


def _derive_view_key(tok: str) -> str:
    return hmac.new(_BRIDGE_SECRET, tok.encode('utf-8'), hashlib.sha256).hexdigest()[:32]


def _allowed_origin(origin: str | None) -> str | None:
    if not origin:
        return None
    o = origin.strip().rstrip('/')
    if o in ALLOWED_ORIGINS or o.startswith(('http://127.0.0.1:', 'http://localhost:')) or o in ('http://127.0.0.1', 'http://localhost'):
        return o
    return None


class LanBridgeHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt: str, *args: Any) -> None:
        path_only = self.path.split('?', 1)[0]
        sys.stderr.write(f'[C1-LAN-Bridge] {self.command} {path_only}\n')

    def _cors_headers(self) -> dict[str, str]:
        allowed = _allowed_origin(self.headers.get('Origin'))
        if not allowed:
            return {}
        hdrs = {
            'Access-Control-Allow-Origin': allowed,
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-Session-Token',
            'Access-Control-Allow-Private-Network': 'true',
            'Vary': 'Origin',
        }
        return hdrs

    def _reject_bad_origin(self) -> bool:
        origin = self.headers.get('Origin')
        if origin and not _allowed_origin(origin):
            self._send_json(HTTPStatus.FORBIDDEN, {'error': 'Origin not allowed'})
            return True
        return False

    def do_OPTIONS(self) -> None:
        self.close_connection = True
        if self._reject_bad_origin():
            return
        self.send_response(HTTPStatus.NO_CONTENT)
        for k, v in self._cors_headers().items():
            self.send_header(k, v)
        self.send_header('Access-Control-Max-Age', '600')
        self.send_header('Content-Length', '0')
        self.send_header('Connection', 'close')
        self.end_headers()

    def _send_json(self, status: int, payload: Any) -> None:
        self.close_connection = True
        raw = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        for k, v in self._cors_headers().items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0 or length > 2_000_000:
            return {}
        return json.loads(self.rfile.read(length).decode('utf-8'))

    def _resolve_session(self, qs: dict[str, list[str]] | None = None, allow_vk: bool = False) -> tuple[C1ReadOnlyClient, str, str] | None:
        tok = (self.headers.get('X-Session-Token') or '').strip()
        if not tok and allow_vk and qs:
            vk = (qs.get('vk') or [''])[0].strip()
            with _SESSIONS_LOCK:
                tok = _VIEW_KEYS.get(vk, '')
        if not tok:
            return None
        with _SESSIONS_LOCK:
            return _SESSIONS.get(tok)

    def do_POST(self) -> None:
        if self._reject_bad_origin():
            return
        path = urllib.parse.urlparse(self.path).path.rstrip('/')

        if path == '/api/login':
            try:
                body = self._read_json()
                base_url = str(body.get('base_url') or DEFAULT_ODATA_URL).strip().rstrip('/')
                username = str(body.get('username') or '').strip()
                password = str(body.get('password') or '')
                if not username:
                    self._send_json(HTTPStatus.BAD_REQUEST, {'error': 'შეიყვანეთ 1C მომხმარებლის სახელი'})
                    return
                client = C1ReadOnlyClient(base_url, username, password, timeout=18, cache_getter=_cache_get, cache_setter=_cache_set)
                info = client.verify_connection()
                tok = secrets.token_urlsafe(32)
                vk = _derive_view_key(tok)
                with _SESSIONS_LOCK:
                    _SESSIONS[tok] = (client, username, password)
                    _VIEW_KEYS[vk] = tok
                threading.Thread(target=client.warm_patient_index, daemon=True).start()
                self._send_json(HTTPStatus.OK, {'ok': True, 'token': tok, 'view_key': vk, 'username': username, 'session': info})
            except C1ODataError as exc:
                self._send_json(HTTPStatus.UNAUTHORIZED if exc.status == 401 else HTTPStatus.BAD_GATEWAY, {'error': exc.message})
            except Exception:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {'error': 'ლოკალური ხიდის შეცდომა'})
            return

        if path == '/api/logout':
            tok = (self.headers.get('X-Session-Token') or '').strip()
            if tok:
                with _SESSIONS_LOCK:
                    _SESSIONS.pop(tok, None)
                    _VIEW_KEYS.pop(_derive_view_key(tok), None)
            self._send_json(HTTPStatus.OK, {'ok': True})
            return

        if path == '/api/bridge/preop-labs':
            sess = self._resolve_session()
            if not sess:
                self._send_json(HTTPStatus.UNAUTHORIZED, {'error': '1C სესია არ არის აქტიური'})
                return
            base_client, uname, pwd = sess
            preop_client = PreopC1Client(base_client.base_url, uname, pwd, timeout=6, cache_getter=_cache_get, cache_setter=_cache_set)
            try:
                body = self._read_json()
                q_s = str(body.get('q') or '').strip()[:120]
                if q_s:
                    hits = preop_client.bridge_search_patients(q_s)
                    self._send_json(HTTPStatus.OK, {'ok': True, 'matched': False, 'reason': 'manual_search', 'candidates': enrich_candidates(preop_client, hits[:15]), 'rows': []})
                    return
                res = match_or_pick_patient(
                    preop_client,
                    person_id=str(body.get('person_id') or ''),
                    saved_c1_key=str(body.get('saved_c1_key') or ''),
                    patient_name=str(body.get('patient_name') or ''),
                    force_pick=bool(body.get('force_pick')),
                )
                if not res['matched']:
                    self._send_json(HTTPStatus.OK, {'ok': True, 'matched': False, 'reason': res['reason'], 'candidates': res['candidates'], 'rows': []})
                    return
                latest = fetch_latest_c1_indicators(preop_client, res['patient_key'])
                req_fields = [str(f) for f in (body.get('required_fields') or [])]
                cur_studies = body.get('current_studies') if isinstance(body.get('current_studies'), dict) else {}
                rows = build_import_rows(req_fields, latest, cur_studies, datetime.date.today())
                self._send_json(HTTPStatus.OK, {
                    'ok': True, 'matched': True, 'reason': res['reason'], 'patient': res['patient'],
                    'rows': rows, 'latest': latest,
                    'found_count': sum(1 for r in rows if r['found'] and r['can_tick']),
                    'fresh_empty_count': sum(1 for r in rows if r['pre_ticked']),
                    'already_imported': bool(body.get('already_imported')),
                })
            except C1ODataError as exc:
                self._send_json(HTTPStatus.UNAUTHORIZED if exc.status == 401 else HTTPStatus.BAD_GATEWAY, {'ok': False, 'unavailable': True, 'message': exc.message})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {'error': 'Unknown endpoint'})

    def do_GET(self) -> None:
        if self._reject_bad_origin():
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path.rstrip('/') or '/'
        qs = urllib.parse.parse_qs(parsed.query)
        q1 = lambda k, d='': (qs.get(k) or [d])[0]

        if path in ('/', '/api/health', '/api/bridge/ping'):
            sess = self._resolve_session(qs)
            tok = (self.headers.get('X-Session-Token') or '').strip()
            self._send_json(HTTPStatus.OK, {
                'ok': True,
                'mode': 'READ_ONLY',
                'default_url': DEFAULT_ODATA_URL,
                'authenticated': sess is not None,
                'username': sess[1] if sess else '',
                'view_key': _derive_view_key(tok) if (sess and tok) else '',
            })
            return

        allow_vk = path in ('/api/bridge/file', '/api/bridge/doc')
        sess = self._resolve_session(qs, allow_vk=allow_vk)
        if not sess:
            self._send_json(HTTPStatus.UNAUTHORIZED, {'error': '1C სესია არ არის აქტიური — შედით 1C-ში'})
            return
        client = sess[0]

        try:
            if path == '/api/bridge/search':
                self._send_json(HTTPStatus.OK, {'items': client.bridge_search_patients(q1('q')[:120])})
                return
            if path == '/api/bridge/patient':
                pkey, ckey = q1('patient_key').strip(), q1('card_key').strip()
                if not _GUID_RE.match(pkey):
                    self._send_json(HTTPStatus.BAD_REQUEST, {'error': 'არასწორი patient_key'})
                    return
                self._send_json(HTTPStatus.OK, client.bridge_get_patient_profile(pkey, card_key=ckey))
                return
            if path == '/api/bridge/labs':
                self._send_json(HTTPStatus.OK, fetch_patient_lab_dynamics(
                    client, patient_key=q1('patient_key').strip(), card_key=q1('card_key').strip(),
                    card_number=q1('card_number').strip()[:60], patient_name=q1('patient_name').strip()[:120],
                    person_id=re.sub(r'\D', '', q1('person_id'))[:11],
                ))
                return
            if path == '/api/bridge/dopplers':
                self._send_json(HTTPStatus.OK, fetch_patient_dopplers(
                    client, patient_key=q1('patient_key').strip(), card_number=q1('card_number').strip()[:60],
                    patient_name=q1('patient_name').strip()[:120], person_id=re.sub(r'\D', '', q1('person_id'))[:11],
                ))
                return
            if path == '/api/bridge/file':
                vkey = q1('version_key').strip()
                if not is_guid(vkey):
                    self._send_json(HTTPStatus.BAD_REQUEST, {'error': 'არასწორი version_key'})
                    return
                raw = fetch_file_bytes(client, vkey)
                if not raw:
                    self._send_json(HTTPStatus.NOT_FOUND, {'error': 'ფაილი ვერ მოიძებნა'})
                    return
                ctype = 'application/pdf' if raw[:5] == b'%PDF-' else 'image/png'
                self.send_response(HTTPStatus.OK)
                self.send_header('Content-Type', ctype)
                self.send_header('Content-Length', str(len(raw)))
                self.send_header('Content-Disposition', 'inline; filename="c1_attachment.' + ('pdf' if ctype == 'application/pdf' else 'png') + '"')
                self.end_headers()
                self.wfile.write(raw)
                return
            if path == '/api/bridge/doc':
                dkey = q1('doc_key').strip()
                if not is_guid(dkey):
                    self._send_json(HTTPStatus.BAD_REQUEST, {'error': 'არასწორი doc_key'})
                    return
                body_html = tables_to_html(doc_tables(client, dkey)) or '<p>დოკუმენტის შიგთავსი ვერ წაიკითხა.</p>'
                title = html.escape(q1('title') or '1C დოკუმენტი')
                page = (
                    '<!doctype html><html lang="ka"><head><meta charset="utf-8"><title>' + title + '</title>'
                    '<style>body{font-family:"Noto Sans Georgian",sans-serif;margin:24px;color:#1B2437}'
                    'table{border-collapse:collapse;width:100%;margin-bottom:16px}'
                    'td{border:1px solid #D5D9E3;padding:5px 8px;font-size:13.5px;vertical-align:top}</style>'
                    '</head><body><h3>' + title + '</h3>' + body_html + '</body></html>'
                ).encode('utf-8')
                self.send_response(HTTPStatus.OK)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(page)))
                self.end_headers()
                self.wfile.write(page)
                return

            # `/1c/` Clinical EMR Portal endpoints
            if path == '/api/emr/lookups':
                self._send_json(HTTPStatus.OK, {'departments': emr_departments_list(client)})
                return
            if path == '/api/emr/inpatients':
                ptab = q1('post_tab', 'active').strip()
                dept = q1('department_key').strip()
                self._send_json(HTTPStatus.OK, emr_get_inpatients(client, department_key=dept, post_tab=ptab))
                return
            if path == '/api/emr/patients':
                self._send_json(HTTPStatus.OK, {'items': emr_search_patients(client, q1('q')[:120])})
                return
            if path == '/api/emr/patient':
                self._send_json(HTTPStatus.OK, emr_get_patient_overview(client, q1('patient_key').strip(), selected_card_key=q1('card_key').strip()))
                return
            if path == '/api/emr/meddoc':
                self._send_json(HTTPStatus.OK, emr_get_meddoc_detail(client, q1('doc_key').strip()))
                return
            if path == '/api/emr/form066':
                self._send_json(HTTPStatus.OK, emr_get_form066_detail(client, q1('doc_key').strip()))
                return
            if path == '/api/emr/templates':
                self._send_json(HTTPStatus.OK, {'items': emr_get_templates(client, search=q1('q')[:120])})
                return
            if path == '/api/emr/template':
                self._send_json(HTTPStatus.OK, emr_get_template_detail(client, q1('template_key').strip()))
                return
            if path == '/api/emr/icd10':
                self._send_json(HTTPStatus.OK, {'items': emr_search_icd10(client, q1('q')[:120])})
                return
        except C1ODataError as exc:
            self._send_json(HTTPStatus.UNAUTHORIZED if exc.status == 401 else HTTPStatus.BAD_GATEWAY, {'error': exc.message})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {'error': 'Unknown endpoint'})


def main() -> None:
    httpd = ThreadingHTTPServer((HOST, PORT), LanBridgeHandler)
    sys.stdout.write(f'1C Clinic LAN Bridge active on http://{HOST}:{PORT} -> {DEFAULT_ODATA_URL} (READ-ONLY)\n')
    sys.stdout.flush()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == '__main__':
    main()
