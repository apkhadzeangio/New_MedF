"""Strictly READ-ONLY (GET-only) 1C:Enterprise 8.3 OData v3 client for MedicalForms.

Pure Python stdlib (no extra pip dependencies):
- Never sends POST/PATCH/PUT/DELETE to 1C.
- Never sends $orderby or $skip (unsupported by 1C OData — sorted in Python).
- Handles UTF-8 Basic Auth for Georgian usernames and multi-word name search.
"""
from __future__ import annotations

import base64
import datetime
import hashlib
import hmac
import json
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

EMPTY_GUID = '00000000-0000-0000-0000-000000000000'
EMPTY_DATE = '0001-01-01T00:00:00'

# In-process patient name index (1C rejects server-side string filters on this build).
_PATIENT_INDEX: dict[str, tuple[float, list[tuple[str, str, str]]]] = {}
_INDEX_LOCK = threading.Lock()
INDEX_TTL = 30 * 60


class C1ODataError(Exception):
    """Structured error from 1C OData HTTP calls."""

    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.message = message
        self.status = status


def _calc_age(birth_iso: str) -> int | None:
    if not birth_iso or birth_iso.startswith('0001-01-01'):
        return None
    m = re.match(r'^(\d{4})-(\d{2})-(\d{2})', birth_iso)
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    today = datetime.date.today()
    age = today.year - y - ((today.month, today.day) < (mo, d))
    return age if 0 <= age <= 130 else None


def _fmt_ddmmyyyy(iso: str) -> str:
    if not iso or iso.startswith('0001-01-01'):
        return ''
    m = re.match(r'^(\d{4})-(\d{2})-(\d{2})', iso)
    return f'{m.group(3)}.{m.group(2)}.{m.group(1)}' if m else ''


def _short_bed(ward: str) -> str:
    m = re.search(r'(\d+)', ward or '')
    return str(int(m.group(1))) if m else (ward or '')


def _derive_keys(secret: str, nonce: bytes) -> tuple[bytes, bytes]:
    raw = hashlib.pbkdf2_hmac('sha256', secret.encode('utf-8'), nonce, 10_000, dklen=64)
    return raw[:32], raw[32:]


def _keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        blk = hashlib.sha256(enc_key + nonce + counter.to_bytes(4, 'big')).digest()
        out.extend(blk)
        counter += 1
    return bytes(out[:length])


def seal_creds(username: str, password: str, secret: str) -> str:
    """Encrypt 1C credentials for session storage using Encrypt-then-MAC (stdlib only)."""
    plain = json.dumps({'u': username, 'p': password}, ensure_ascii=False).encode('utf-8')
    nonce = secrets.token_bytes(16)
    enc_key, mac_key = _derive_keys(secret, nonce)
    stream = _keystream(enc_key, nonce, len(plain))
    ct = bytes(a ^ b for a, b in zip(plain, stream))
    tag = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(nonce + tag + ct).decode('ascii')


def open_creds(token: str, secret: str) -> tuple[str, str] | None:
    """Decrypt and verify session-stored 1C credentials; returns None if invalid."""
    if not token:
        return None
    try:
        blob = base64.urlsafe_b64decode(token.encode('ascii'))
        if len(blob) < 49:
            return None
        nonce, tag, ct = blob[:16], blob[16:48], blob[48:]
        enc_key, mac_key = _derive_keys(secret, nonce)
        expected = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
        if not hmac.compare_digest(tag, expected):
            return None
        stream = _keystream(enc_key, nonce, len(ct))
        plain = bytes(a ^ b for a, b in zip(ct, stream))
        obj = json.loads(plain.decode('utf-8'))
        return str(obj.get('u') or ''), str(obj.get('p') or '')
    except Exception:
        return None


class C1ReadOnlyClient:
    """Read-only HTTP GET client for 1C:Medicine OData v3."""

    def __init__(
        self,
        base_url: str,
        username: str,
        password: str,
        timeout: int = 18,
        cache_getter: Callable[[str], Any] | None = None,
        cache_setter: Callable[[str, Any, int], None] | None = None,
    ):
        self.base_url = base_url.rstrip('/')
        self.username = username
        self.timeout = timeout
        self._cache_get = cache_getter
        self._cache_set = cache_setter
        raw_auth = f'{username}:{password}'.encode('utf-8')
        self._auth_header = 'Basic ' + base64.b64encode(raw_auth).decode('ascii')
        self._scope_id = hashlib.sha256(self.base_url.encode('utf-8')).hexdigest()[:10]

    def _cached(self, key: str, ttl: int, loader: Callable[[], Any]) -> Any:
        full_key = f'c1:{self._scope_id}:{key}'
        if self._cache_get:
            hit = self._cache_get(full_key)
            if hit is not None:
                return hit
        val = loader()
        if self._cache_set:
            self._cache_set(full_key, val, ttl)
        return val

    def _build_url(self, resource: str, params: dict[str, str] | None = None) -> str:
        res_clean = resource.lstrip('/')
        encoded_path = urllib.parse.quote(res_clean, safe="/()'=-_.~")
        q: dict[str, str] = {'$format': 'json'}
        if params:
            for k, v in params.items():
                if v is not None and v != '' and k.lower() != '$orderby':
                    q[k] = str(v)
        qs = urllib.parse.urlencode(q, quote_via=urllib.parse.quote, safe="()'.,=:/-$*")
        return f'{self.base_url}/{encoded_path}?{qs}'

    def get_json(
        self, resource: str, params: dict[str, str] | None = None, timeout: int | None = None,
    ) -> dict[str, Any]:
        """Execute a strictly GET OData query and return parsed JSON."""
        url = self._build_url(resource, params)
        req = urllib.request.Request(
            url,
            method='GET',
            headers={
                'Authorization': self._auth_header,
                'Accept': 'application/json',
                'User-Agent': 'MedicalForms-1C-Bridge/1.0 (ReadOnly)',
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as resp:
                data = resp.read()
                return json.loads(data.decode('utf-8-sig'))
        except urllib.error.HTTPError as exc:
            detail = ''
            try:
                raw = exc.read().decode('utf-8-sig', errors='replace')
                j = json.loads(raw)
                detail = str(j.get('odata.error', {}).get('message', {}).get('value') or '')[:180]
            except Exception:
                pass
            if exc.code == 401:
                raise C1ODataError('1C ავტორიზაცია ვერ მოხერხდა — შეამოწმეთ მომხმარებელი და პაროლი', 401)
            if exc.code == 403:
                raise C1ODataError('წვდომა აკრძალულია (HTTP 403)', 403)
            ent = resource.split('(', 1)[0]
            msg = f'1C OData HTTP {exc.code} [{ent}]' + (f': {detail}' if detail else '')
            raise C1ODataError(msg, exc.code)
        except urllib.error.URLError as exc:
            raise C1ODataError(f'1C სერვერთან კავშირი ვერ დამყარდა: {exc.reason}', 0)
        except TimeoutError:
            raise C1ODataError('1C სერვერმა დროულად არ უპასუხა', 0)

    def verify_connection(self) -> dict[str, Any]:
        """Verify credentials via a minimal read-only query."""
        res = self.get_json('Catalog_Организации', {'$top': '1', '$select': 'Ref_Key,Description'})
        orgs = res.get('value', [])
        return {
            'ok': True,
            'username': self.username,
            'organization': orgs[0].get('Description', '') if orgs else '',
        }

    def fetch_names_by_keys(
        self, entity: str, keys: list[str], field: str = 'Description', code_field: str | None = None,
    ) -> dict[str, str]:
        """Batch-resolve 1C GUID keys into human-readable display names."""
        uniq = sorted({k for k in keys if k and k != EMPTY_GUID})
        out: dict[str, str] = {}
        select_fields = f'Ref_Key,{field}' + (f',{code_field}' if code_field else '')
        for i in range(0, len(uniq), 15):
            chunk = uniq[i:i + 15]
            filt = ' or '.join(f"Ref_Key eq guid'{k}'" for k in chunk)
            try:
                res = self.get_json(entity, {'$filter': filt, '$select': select_fields})
            except C1ODataError:
                continue
            for item in res.get('value', []):
                rk = item.get('Ref_Key', '')
                name = str(item.get(field) or '').strip()
                if code_field and item.get(code_field):
                    code = str(item[code_field]).strip()
                    out[rk] = f'{code} — {name}' if name else code
                else:
                    out[rk] = name
        return out

    def get_lookups(self) -> dict[str, dict[str, str]]:
        """Load and cache small 1C reference maps (departments, wards)."""
        def _load() -> dict[str, dict[str, str]]:
            def _map(entity: str, top: str = '1000') -> dict[str, str]:
                try:
                    rows = self.get_json(entity, {'$select': 'Ref_Key,Description', '$top': top}).get('value', [])
                    return {r['Ref_Key']: r.get('Description', '') for r in rows if r.get('Ref_Key')}
                except C1ODataError:
                    return {}
            return {
                'departments': _map('Catalog_СтруктураПредприятия'),
                'wards': _map('Catalog_Палаты'),
            }
        return self._cached('lookups', 600, _load)

    def _fetch_cards_map(self, card_keys: list[str]) -> dict[str, dict[str, Any]]:
        uniq = sorted({k for k in card_keys if k and k != EMPTY_GUID})
        out: dict[str, dict[str, Any]] = {}
        for i in range(0, len(uniq), 15):
            chunk = uniq[i:i + 15]
            filt = ' or '.join(f"Ref_Key eq guid'{k}'" for k in chunk)
            try:
                res = self.get_json(
                    'Catalog_МедицинскиеКарты',
                    {'$filter': filt, '$select': 'Ref_Key,Description,НомерКартыПредставление,ДатаЗакрытия'},
                )
            except C1ODataError:
                continue
            for c in res.get('value', []):
                rk = c.get('Ref_Key', '')
                if rk:
                    out[rk] = {
                        'number': c.get('НомерКартыПредставление') or c.get('Description') or '',
                        'close_date': '' if c.get('ДатаЗакрытия') == EMPTY_DATE else (c.get('ДатаЗакрытия') or ''),
                    }
        return out

    def _fetch_attending_doctors(self, card_keys: list[str]) -> dict[str, str]:
        uniq = sorted({k for k in card_keys if k and k != EMPTY_GUID})
        latest: dict[str, tuple[str, str]] = {}
        for i in range(0, len(uniq), 12):
            chunk = uniq[i:i + 12]
            filt = ' or '.join(f"МедицинскаяКарта_Key eq guid'{k}'" for k in chunk)
            try:
                res = self.get_json(
                    'InformationRegister_ЛечащиеВрачи_RecordType',
                    {'$filter': filt, '$select': 'Period,МедицинскаяКарта_Key,ЛечащийВрач_Key', '$top': '120'},
                )
            except C1ODataError:
                continue
            for r in res.get('value', []):
                ck = r.get('МедицинскаяКарта_Key', '')
                per = str(r.get('Period') or '')
                dk = r.get('ЛечащийВрач_Key', '')
                if ck and dk and dk != EMPTY_GUID and (ck not in latest or per > latest[ck][0]):
                    latest[ck] = (per, dk)
        emp_names = self.fetch_names_by_keys('Catalog_Сотрудники', [dk for _, dk in latest.values()])
        return {ck: emp_names.get(dk, '') for ck, (_, dk) in latest.items()}

    def _fetch_raw_inpatient_rows(self) -> list[dict[str, Any]]:
        select_cols = 'Period,Пациент_Key,МедицинскаяКарта_Key,Подразделение_Key,Палата_Key,ТипДвижения'
        try:
            return self.get_json(
                'InformationRegister_ДвижениеПациентовВСтационаре/SliceLast()',
                {'$select': select_cols},
            ).get('value', [])
        except C1ODataError:
            since = (datetime.datetime.now() - datetime.timedelta(days=120)).strftime('%Y-%m-%dT00:00:00')
            movs = self.get_json(
                'InformationRegister_ДвижениеПациентовВСтационаре_RecordType',
                {'$filter': f"Period ge datetime'{since}'", '$orderby': 'Period desc', '$select': select_cols, '$top': '2000'},
            ).get('value', [])
            movs.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
            seen: set[str] = set()
            deduped = []
            for r in movs:
                pk = r.get('Пациент_Key', '')
                if pk and pk not in seen:
                    seen.add(pk)
                    deduped.append(r)
            return deduped

    def get_active_inpatients(self) -> list[dict[str, Any]]:
        """Return currently hospitalized active inpatients (fast, cached 120s)."""
        def _load() -> list[dict[str, Any]]:
            lookups = self.get_lookups()
            raw_rows = self._fetch_raw_inpatient_rows()
            discharged = ('выпис', 'выбыл', 'смерт', 'отказ', 'გაწერ')
            rows = [r for r in raw_rows if not any(m in str(r.get('ТипДвижения') or '').lower() for m in discharged)]
            rows.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
            rows = rows[:600]
            card_map = self._fetch_cards_map([r.get('МедицинскаяКарта_Key', '') for r in rows])
            rows = [r for r in rows if not card_map.get(r.get('МедицинскаяКарта_Key', ''), {}).get('close_date')]
            pnames = self.fetch_names_by_keys('Catalog_Картотека', [r.get('Пациент_Key', '') for r in rows])
            return [
                {
                    'patient_key': r.get('Пациент_Key', ''),
                    'patient_name': pnames.get(r.get('Пациент_Key', ''), ''),
                    'age': None,
                    'card_key': r.get('МедицинскаяКарта_Key', ''),
                    'card_number': card_map.get(r.get('МедицинскаяКарта_Key', ''), {}).get('number', ''),
                    'department_name': lookups['departments'].get(r.get('Подразделение_Key', ''), ''),
                    'ward_name': lookups['wards'].get(r.get('Палата_Key', ''), ''),
                    'attending_doctor': '',
                    'is_active_inpatient': True,
                }
                for r in rows if r.get('Пациент_Key') and pnames.get(r.get('Пациент_Key', ''))
            ]
        return self._cached('active_inpatients', 120, _load)

    def _filter_by_text(
        self, entity: str, field: str, tokens: list[str], select: str, top: str,
    ) -> list[dict[str, Any]]:
        """Auto-detect which string filter dialect this 1C 8.3 build accepts and cache it."""
        dialects = (
            lambda f, t: f"like({f}, '%{t}%') eq true",
            lambda f, t: f"like({f}, '%{t}%')",
            lambda f, t: f"substringof('{t}', {f}) eq true",
            lambda f, t: f"substringof('{t}', {f})",
            lambda f, t: f"startswith({f}, '{t}') eq true",
        )
        cache_key = f'c1:{self._scope_id}:str_dialect'
        cached_idx = self._cache_get(cache_key) if self._cache_get else None
        order = list(range(len(dialects)))
        if isinstance(cached_idx, int) and 0 <= cached_idx < len(dialects):
            order.remove(cached_idx)
            order.insert(0, cached_idx)

        last_err: C1ODataError | None = None
        for idx in order:
            builder = dialects[idx]
            expr = ' and '.join(builder(field, t) for t in tokens)
            try:
                rows = self.get_json(
                    entity,
                    {'$filter': f'DeletionMark eq false and {expr}', '$select': select, '$top': top},
                ).get('value', [])
                if self._cache_set:
                    self._cache_set(cache_key, idx, 86400)
                return rows
            except C1ODataError as exc:
                last_err = exc
                if exc.status != 400:
                    raise
        if last_err is not None:
            raise last_err
        return []

    def find_patients_by_person_id(self, person_id: str) -> list[dict[str, Any]]:
        """Exact lookup by Georgian 11-digit personal ID (ПаспортныеДанныеПациентов.ДокументНомер)."""
        pid = re.sub(r'\D', '', person_id or '')
        if len(pid) != 11:
            return []
        rows = self.get_json(
            'InformationRegister_ПаспортныеДанныеПациентов_RecordType',
            {'$filter': f"ДокументНомер eq '{pid}'", '$select': 'Period,Пациент_Key,ДокументНомер', '$top': '10'},
        ).get('value', [])
        pkeys = list(dict.fromkeys(r.get('Пациент_Key', '') for r in rows if r.get('Пациент_Key')))
        names = self.fetch_names_by_keys('Catalog_Картотека', pkeys)
        return [
            {'patient_key': pk, 'patient_name': names.get(pk, ''), 'card_key': '', 'card_number': '', 'person_id': pid}
            for pk in pkeys if names.get(pk)
        ]

    def _index_key(self) -> str:
        return self._scope_id + ':' + hashlib.sha256(self.username.encode('utf-8')).hexdigest()[:8]

    def patient_index(self) -> list[tuple[str, str, str]]:
        """All 1C patients (Ref_Key, name, lowercase name), loaded once and kept 30 minutes."""
        key = self._index_key()
        ent = _PATIENT_INDEX.get(key)
        if ent and time.time() - ent[0] < INDEX_TTL:
            return ent[1]
        with _INDEX_LOCK:
            ent = _PATIENT_INDEX.get(key)
            if ent and time.time() - ent[0] < INDEX_TTL:
                return ent[1]
            rows = self.get_json(
                'Catalog_Картотека', {'$select': 'Ref_Key,Description,DeletionMark'}, timeout=120,
            ).get('value', [])
            idx = []
            for r in rows:
                name = str(r.get('Description') or '').strip()
                if name and r.get('Ref_Key') and not r.get('DeletionMark'):
                    idx.append((r['Ref_Key'], name, name.lower()))
            _PATIENT_INDEX[key] = (time.time(), idx)
            return idx

    def warm_patient_index(self) -> None:
        try:
            self.patient_index()
        except Exception:  # noqa: BLE001 - background warm-up only
            pass

    def _search_index(self, tokens: list[str], limit: int = 25) -> list[dict[str, Any]]:
        toks = [t.lower() for t in tokens if t]
        if not toks:
            return []
        starts, contains = [], []
        for rk, name, low in self.patient_index():
            if all(t in low for t in toks):
                (starts if low.startswith(toks[0]) else contains).append((rk, name))
                if len(starts) >= limit:
                    break
        hits = (starts + contains)[:limit]
        return [{'patient_key': rk, 'patient_name': nm, 'card_key': '', 'card_number': ''} for rk, nm in hits]

    def _cards_by_number(self, number: str) -> list[dict[str, Any]]:
        num = number.replace("'", "''")
        try:
            return self.get_json(
                'Catalog_МедицинскиеКарты',
                {
                    '$filter': f"НомерКартыПредставление eq '{num}'",
                    '$select': 'Ref_Key,Description,НомерКартыПредставление,Пациент_Key,DeletionMark',
                    '$top': '15',
                },
            ).get('value', [])
        except C1ODataError:
            return self._filter_by_text(
                'Catalog_МедицинскиеКарты', 'НомерКартыПредставление', [num],
                'Ref_Key,Description,НомерКартыПредставление,Пациент_Key', '15',
            )

    def search_patients(self, query: str) -> list[dict[str, Any]]:
        """Search patients: personal ID (exact), card number (exact), names (local index)."""
        q = query.strip()
        if not q:
            return []
        if re.fullmatch(r'\d{11}', q):
            hits = self.find_patients_by_person_id(q)
            if hits:
                return hits
        results: list[dict[str, Any]] = []
        seen: set[str] = set()
        last_err: C1ODataError | None = None

        if any(ch.isdigit() for ch in q):
            try:
                crows = [c for c in self._cards_by_number(q) if not c.get('DeletionMark')]
                pnames = self.fetch_names_by_keys('Catalog_Картотека', [c.get('Пациент_Key', '') for c in crows])
                for c in crows:
                    pk = c.get('Пациент_Key', '')
                    if pk and pk not in seen and pnames.get(pk):
                        seen.add(pk)
                        results.append({
                            'patient_key': pk,
                            'patient_name': pnames.get(pk, ''),
                            'card_key': c.get('Ref_Key', ''),
                            'card_number': c.get('НомерКартыПредставление') or c.get('Description') or '',
                        })
            except C1ODataError as exc:
                last_err = exc

        name_tokens = [t for t in q.split() if not any(ch.isdigit() for ch in t)]
        if name_tokens:
            try:
                for hit in self._search_index(name_tokens):
                    if hit['patient_key'] not in seen:
                        seen.add(hit['patient_key'])
                        results.append(hit)
            except C1ODataError as exc:
                last_err = exc

        if not results and last_err is not None:
            raise last_err
        return results

    def bridge_search_patients(self, query: str = '') -> list[dict[str, Any]]:
        """Combined fast autocomplete: instant catalog search when typing; active inpatients on focus."""
        q = query.strip()
        tokens = [t for t in q.lower().split() if t]
        results: list[dict[str, Any]] = []
        seen: set[str] = set()
        last_err: C1ODataError | None = None

        def _match_inpatients(pool: list[dict[str, Any]]) -> None:
            for item in pool:
                pk = item.get('patient_key', '')
                if not pk or pk in seen:
                    continue
                if tokens:
                    hay = f"{item.get('patient_name', '')} {item.get('card_number', '')} {item.get('ward_name', '')}".lower()
                    if not all(tok in hay for tok in tokens):
                        continue
                seen.add(pk)
                results.append(item)
                if len(results) >= 25:
                    return

        cached_inpatients = self._cache_get(f'c1:{self._scope_id}:active_inpatients') if self._cache_get else None
        checked_inpatients = False
        if not q or cached_inpatients is not None:
            checked_inpatients = True
            try:
                pool = cached_inpatients if cached_inpatients is not None else self.get_active_inpatients()
                _match_inpatients(pool)
                if len(results) >= 25 or not q:
                    return results
            except C1ODataError as exc:
                last_err = exc

        if q and len(results) < 25:
            try:
                for m in self.search_patients(q):
                    pk = m.get('patient_key', '')
                    if pk and pk not in seen:
                        seen.add(pk)
                        results.append({
                            'patient_key': pk,
                            'patient_name': m.get('patient_name', ''),
                            'age': None,
                            'card_key': m.get('card_key', ''),
                            'card_number': m.get('card_number', ''),
                            'department_name': '',
                            'ward_name': '',
                            'attending_doctor': '',
                            'is_active_inpatient': False,
                        })
                        if len(results) >= 25:
                            break
            except C1ODataError as exc:
                last_err = exc

        # Fallback: if catalog search failed or found nothing, also search active inpatients in Python
        if q and not results and not checked_inpatients:
            try:
                _match_inpatients(self.get_active_inpatients())
            except C1ODataError as exc:
                if last_err is None:
                    last_err = exc

        if not results and last_err is not None:
            raise last_err
        return results

    def _fetch_demographics(self, patient_key: str) -> dict[str, Any]:
        try:
            res = self.get_json(
                'InformationRegister_ДанныеПациентов_RecordType',
                {'$filter': f"Пациент_Key eq guid'{patient_key}'", '$top': '15', '$select': 'Period,Фамилия,Имя,Отчество,ДатаРождения,Пол'},
            )
            vals = res.get('value', [])
            vals.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
            return vals[0] if vals else {}
        except C1ODataError:
            return {}

    def _fetch_passport_id(self, patient_key: str) -> str:
        try:
            res = self.get_json(
                'InformationRegister_ПаспортныеДанныеПациентов_RecordType',
                {'$filter': f"Пациент_Key eq guid'{patient_key}'", '$top': '15', '$select': 'Period,ДокументНомер'},
            )
            vals = res.get('value', [])
            vals.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
            for row in vals:
                digits = re.sub(r'\D', '', str(row.get('ДокументНомер') or ''))
                if len(digits) == 11:
                    return digits
            return str(vals[0].get('ДокументНомер') or '').strip() if vals else ''
        except C1ODataError:
            return ''

    def _fetch_phone_and_address(self, patient_key: str) -> tuple[str, str]:
        phone, address = '', ''
        try:
            res = self.get_json(
                'InformationRegister_КонтактнаяИнформацияПациента_RecordType',
                {'$filter': f"Пациент_Key eq guid'{patient_key}'", '$top': '20', '$select': 'Period,Представление,Тип'},
            )
            vals = res.get('value', [])
            vals.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
            for cv in vals:
                pr = str(cv.get('Представление') or '').strip()
                if pr and (len(re.sub(r'\D', '', pr)) >= 7 or 'тел' in str(cv.get('Тип') or '').lower()):
                    phone = pr
                    break
        except C1ODataError:
            pass
        try:
            res = self.get_json(
                'InformationRegister_АдресПациента_RecordType',
                {'$filter': f"Пациент_Key eq guid'{patient_key}'", '$top': '10', '$select': 'Period,Представление'},
            )
            vals = res.get('value', [])
            vals.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
            for av in vals:
                txt = str(av.get('Представление') or '').strip()
                if txt:
                    address = txt
                    break
        except C1ODataError:
            pass
        return phone, address

    def _fetch_card_and_ward(
        self, patient_key: str, card_key: str, lookups: dict[str, dict[str, str]],
    ) -> dict[str, str]:
        cards = self.get_json(
            'Catalog_МедицинскиеКарты',
            {
                '$filter': f"Пациент_Key eq guid'{patient_key}' and DeletionMark eq false",
                '$top': '40',
                '$select': 'Ref_Key,Description,НомерКартыПредставление,Дата,ДатаЗакрытия',
            },
        ).get('value', [])
        cards.sort(key=lambda x: str(x.get('Дата') or ''), reverse=True)
        chosen = next((c for c in cards if card_key and c.get('Ref_Key') == card_key), None)
        if chosen is None and cards:
            chosen = next((c for c in cards if c.get('ДатаЗакрытия') == EMPTY_DATE), cards[0])
        active_key = chosen.get('Ref_Key', '') if chosen else ''
        card_num = str(chosen.get('НомерКартыПредставление') or chosen.get('Description') or '').strip() if chosen else ''
        doe_iso = '' if (not chosen or chosen.get('Дата') == EMPTY_DATE) else str(chosen.get('Дата') or '')
        department, ward = '', ''
        try:
            m_vals = self.get_json(
                'InformationRegister_ДвижениеПациентовВСтационаре_RecordType',
                {'$filter': f"Пациент_Key eq guid'{patient_key}'", '$top': '30', '$select': 'Period,Подразделение_Key,Палата_Key,МедицинскаяКарта_Key'},
            ).get('value', [])
            if active_key:
                c_movs = [m for m in m_vals if m.get('МедицинскаяКарта_Key') == active_key]
                if c_movs:
                    m_vals = c_movs
            if m_vals:
                m_vals.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
                department = lookups['departments'].get(m_vals[0].get('Подразделение_Key', ''), '')
                ward = lookups['wards'].get(m_vals[0].get('Палата_Key', ''), '')
                first_per = str(m_vals[-1].get('Period') or '')
                if first_per and not first_per.startswith('0001-01-01'):
                    doe_iso = first_per
        except C1ODataError:
            pass
        return {'card_key': active_key, 'card_number': card_num, 'doe_iso': doe_iso, 'department': department, 'ward': ward}

    def _fetch_form066_clinical(self, card_key: str) -> dict[str, str]:
        out = {'diagnosis': '', 'comorbidities': '', 'past_history': '', 'complaints': '', 'blood_group': '', 'phone': '', 'doe_iso': ''}
        if not card_key:
            return out
        try:
            vals = self.get_json('Document_Форма066у', {'$filter': f"МедицинскаяКарта_Key eq guid'{card_key}' and DeletionMark eq false", '$top': '5'}).get('value', [])
        except C1ODataError:
            return out
        if not vals:
            return out
        vals.sort(key=lambda x: str(x.get('Date') or ''), reverse=True)
        f = vals[0]
        out['phone'] = str(f.get('бит_Телефон') or '').strip()
        if f.get('ДатаПоступления') and f['ДатаПоступления'] != EMPTY_DATE:
            out['doe_iso'] = str(f['ДатаПоступления'])
        out['complaints'] = str(f.get('бит_Жалобы') or '').strip()
        bg_key = f.get('бит_ГруппаКровиРезус_Key', '')
        if bg_key and bg_key != EMPTY_GUID:
            out['blood_group'] = self.fetch_names_by_keys('Catalog_бит_ЗначенияКлассификаторовМинздрав', [bg_key]).get(bg_key, '')
        icd_keys = [f.get(k, '') for k in ('бит_КлиническийДиагнозКод_Key', 'ДиагнозКлиническийЗаключительный_Key', 'ДиагнозПриемногоОтделения_Key')]
        for sec in ('бит_КлиническиеЗаключительныеДиагнозы', 'СопутствующиеЗаболевания', 'бит_ПеренесенныеЗаболевания'):
            icd_keys.extend(r.get('Диагноз_Key', '') for r in (f.get(sec) or []))
        imap = self.fetch_names_by_keys('Catalog_МКБ10', icd_keys, field='Description', code_field='Code')
        diag = []
        for r in f.get('бит_КлиническиеЗаключительныеДиагнозы') or []:
            t = imap.get(r.get('Диагноз_Key', ''), '') or str(r.get('ДиагнозПроизвольно') or '').strip()
            if t and t not in diag:
                diag.append(t)
        if not diag:
            fb = (str(f.get('бит_КлиническийДиагноз') or '').strip() or imap.get(f.get('бит_КлиническийДиагнозКод_Key', ''), '')
                  or str(f.get('ДиагнозКлиническийЗаключительныйПроизвольно') or '').strip() or str(f.get('ДиагнозПриемногоОтделенияПроизвольно') or '').strip())
            if fb:
                diag.append(fb)
        out['diagnosis'] = '; '.join(diag)
        out['comorbidities'] = '; '.join(dict.fromkeys(
            t for r in (f.get('СопутствующиеЗаболевания') or [])
            if (t := imap.get(r.get('Диагноз_Key', ''), '') or str(r.get('ДиагнозПроизвольно') or '').strip())
        ))
        past = [t for r in (f.get('бит_ПеренесенныеЗаболевания') or []) if (t := imap.get(r.get('Диагноз_Key', ''), '') or str(r.get('Комментарий') or '').strip())]
        past.extend(cm for r in (f.get('бит_ХирургическиеВмешательства') or []) if (cm := str(r.get('Комментарий') or '').strip()))
        out['past_history'] = '; '.join(past)
        return out

    def _fetch_lab_summary(self, patient_key: str, card_key: str) -> str:
        if not card_key:
            return ''
        try:
            vals = self.get_json(
                'InformationRegister_ПоказателиЗдоровья_RecordType',
                {
                    '$filter': f"МедицинскаяКарта_Key eq guid'{card_key}' and Пациент_Key eq guid'{patient_key}'",
                    '$top': '120',
                    '$select': 'Period,ВидРезультата_Key,ЕдиницаИзмерения_Key,ЗначениеПоказателяЗдоровья,ЗначениеПоказателяЗдоровья_Type',
                },
            ).get('value', [])
        except C1ODataError:
            return ''
        vals.sort(key=lambda x: str(x.get('Period') or ''), reverse=True)
        latest: dict[str, dict[str, Any]] = {}
        for lv in vals:
            ik = lv.get('ВидРезультата_Key', '')
            if ik and str(lv.get('ЗначениеПоказателяЗдоровья') or '').strip() and ik not in latest:
                latest[ik] = lv
                if len(latest) >= 25:
                    break
        if not latest:
            return ''
        imap = self.fetch_names_by_keys('ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья', list(latest))
        umap = self.fetch_names_by_keys('Catalog_ЕдиницыИзмеренияПоказателей', [v.get('ЕдиницаИзмерения_Key', '') for v in latest.values()])
        parts = []
        for ik, lv in latest.items():
            nm = imap.get(ik, '')
            val = str(lv.get('ЗначениеПоказателяЗдоровья') or '').strip()
            unit = umap.get(lv.get('ЕдиницаИзмерения_Key', ''), '')
            if nm and val and 'Catalog_' not in str(lv.get('ЗначениеПоказателяЗдоровья_Type') or ''):
                parts.append(f'{nm}: {val}' + (f' {unit}' if unit else ''))
        return '; '.join(parts)

    def bridge_get_patient_profile(self, patient_key: str, card_key: str = '') -> dict[str, Any]:
        """Build flat autofill profile for all MedicalForms patient-entry forms."""
        lookups = self.get_lookups()
        pat = self.get_json(f"Catalog_Картотека(guid'{patient_key}')", {'$select': 'Ref_Key,Description'})
        demo = self._fetch_demographics(patient_key)
        dob_iso = '' if demo.get('ДатаРождения') == EMPTY_DATE else str(demo.get('ДатаРождения') or '')
        raw_gender = str(demo.get('Пол') or '')
        phone, address = self._fetch_phone_and_address(patient_key)
        cw = self._fetch_card_and_ward(patient_key, card_key, lookups)
        active_card = cw['card_key']
        doctor = self._fetch_attending_doctors([active_card]).get(active_card, '') if active_card else ''
        clin = self._fetch_form066_clinical(active_card)
        doe_iso = clin['doe_iso'] or cw['doe_iso']
        phone = phone or clin['phone']
        department, ward = cw['department'], cw['ward']
        diagnosis, complaints = clin['diagnosis'], clin['complaints']
        if active_card and (not diagnosis or not complaints or not department):
            try:
                h_vals = self.get_json(
                    'Document_Госпитализация',
                    {
                        '$filter': f"МедицинскаяКарта_Key eq guid'{active_card}' and DeletionMark eq false",
                        '$top': '5',
                        '$select': 'Date,ПодразделениеПриемник_Key,Палата_Key,бит_Жалобы,исДиагнозПриПоступленииПроизвольно',
                    },
                ).get('value', [])
                if h_vals:
                    h_vals.sort(key=lambda x: str(x.get('Date') or ''), reverse=True)
                    h = h_vals[0]
                    diagnosis = diagnosis or str(h.get('исДиагнозПриПоступленииПроизвольно') or '').strip()
                    complaints = complaints or str(h.get('бит_Жалобы') or '').strip()
                    department = department or lookups['departments'].get(h.get('ПодразделениеПриемник_Key', ''), '')
                    ward = ward or lookups['wards'].get(h.get('Палата_Key', ''), '')
            except C1ODataError:
                pass
        return {
            'patient_key': patient_key,
            'card_key': active_card,
            'patient_name': str(pat.get('Description') or '').strip(),
            'dob': _fmt_ddmmyyyy(dob_iso),
            'dob_iso': dob_iso[:10] if dob_iso else '',
            'age': _calc_age(dob_iso),
            'sex': 'F' if raw_gender == 'Женский' else ('M' if raw_gender == 'Мужской' else ''),
            'person_id': self._fetch_passport_id(patient_key),
            'phone': phone,
            'address': address,
            'card_number': cw['card_number'],
            'doe': _fmt_ddmmyyyy(doe_iso),
            'department': department,
            'ward': ward,
            'bed_short': _short_bed(ward),
            'attending_doctor': doctor,
            'blood_group': clin['blood_group'],
            'diagnosis': diagnosis,
            'comorbidities': clin['comorbidities'],
            'past_history': clin['past_history'],
            'complaints': complaints,
            'lab_summary': self._fetch_lab_summary(patient_key, active_card),
        }
