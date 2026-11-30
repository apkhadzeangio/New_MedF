"""Read-only 1C OData catalog readers for Stage II authoring (NCSP, Ready Phrases, Staff)."""
from __future__ import annotations

from typing import Any

from django.core.cache import cache

from ..c1_client import C1ReadOnlyClient
from . import c1_fetch_all, clean_c1_str as _clean_str

_CACHE_TTL = 1800  # 30 minutes for reference catalogs


def _load_ncsp_catalog(client: C1ReadOnlyClient) -> list[dict[str, str]]:
    ck = f'c1_emr_ncsp_v1:{client.base_url}'
    cached = cache.get(ck)
    if cached is not None:
        return cached
    rows = c1_fetch_all(
        client,
        'Catalog_исNSCP',
        {
            '$select': 'Ref_Key,Code,Description,IsFolder,DeletionMark',
            '$filter': 'DeletionMark eq false and IsFolder eq false',
        },
        page_size=1000,
        max_pages=25,
        timeout=25,
    )
    items: list[dict[str, str]] = []
    for r in rows:
        code = _clean_str(r.get('Code'))
        name = _clean_str(r.get('Description'))
        if code or name:
            items.append({
                'ref_key': _clean_str(r.get('Ref_Key')),
                'code': code,
                'name': name,
            })
    items.sort(key=lambda x: (x['code'], x['name']))
    cache.set(ck, items, _CACHE_TTL)
    return items


def search_ncsp(client: C1ReadOnlyClient, query: str = '', limit: int = 40) -> list[dict[str, str]]:
    """Search surgical/endovascular NCSP procedure codes from 1C `Catalog_исNSCP`."""
    items = _load_ncsp_catalog(client)
    q = (query or '').strip().lower()
    if not q:
        # Highlight vascular/cardiac NCSP prefixes (P = peripheral vessels, F = heart/aorta) first
        vascular = [it for it in items if it['code'].upper().startswith(('P', 'F'))]
        return (vascular or items)[:limit]
    exact_prefix: list[dict[str, str]] = []
    substring: list[dict[str, str]] = []
    for it in items:
        c_low = it['code'].lower()
        n_low = it['name'].lower()
        if c_low.startswith(q):
            exact_prefix.append(it)
        elif q in c_low or q in n_low:
            substring.append(it)
        if len(exact_prefix) >= limit:
            break
    return (exact_prefix + substring)[:limit]


def _load_ready_phrases(client: C1ReadOnlyClient) -> list[dict[str, str]]:
    ck = f'c1_emr_phrases_v1:{client.base_url}'
    cached = cache.get(ck)
    if cached is not None:
        return cached
    rows = c1_fetch_all(
        client,
        'Catalog_ГотовыеФразы',
        {
            '$select': 'Ref_Key,Code,Description,ПривязкаКПолю,Принадлежность_Key,Тело,IsFolder,DeletionMark',
            '$filter': 'DeletionMark eq false and IsFolder eq false',
        },
        page_size=500,
        max_pages=10,
        timeout=20,
    )
    items: list[dict[str, str]] = []
    for r in rows:
        body = _clean_str(r.get('Тело'))
        title = _clean_str(r.get('Description'))
        if not body and not title:
            continue
        items.append({
            'ref_key': _clean_str(r.get('Ref_Key')),
            'title': title or body[:60],
            'field_hint': _clean_str(r.get('ПривязкаКПолю')),
            'template_key': _clean_str(r.get('Принадлежность_Key')),
            'body': body or title,
        })
    cache.set(ck, items, _CACHE_TTL)
    return items


def search_ready_phrases(
    client: C1ReadOnlyClient,
    query: str = '',
    template_key: str = '',
    limit: int = 50,
) -> list[dict[str, str]]:
    """Search doctor ready-phrases (`Catalog_ГотовыеФразы`) from 1C."""
    items = _load_ready_phrases(client)
    q = (query or '').strip().lower()
    tk = (template_key or '').strip()
    out: list[dict[str, str]] = []
    for it in items:
        if tk and it['template_key'] and it['template_key'] != tk:
            continue
        if q and q not in it['title'].lower() and q not in it['body'].lower() and q not in it['field_hint'].lower():
            continue
        out.append(it)
        if len(out) >= limit:
            break
    return out
