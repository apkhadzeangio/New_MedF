"""Stage II–IV Inpatient & Clinical EMR / HIS package (`apps.mdf.emr`)."""
from __future__ import annotations

from typing import Any


def clean_c1_str(val: Any) -> str:
    """Normalize 1C string fields, stripping empty placeholders and zero dates."""
    if val is None:
        return ''
    s = str(val).strip()
    if not s or s == '<Не указан>' or s.startswith('0001-01-01'):
        return ''
    return s


def c1_fetch_all(
    client: Any,
    resource: str,
    params: dict[str, str] | None = None,
    *,
    page_size: int = 500,
    max_pages: int = 5,
    timeout: int = 15,
) -> list[dict[str, Any]]:
    """Paginate a read-only 1C OData entity set via `C1ReadOnlyClient.get_json`."""
    base_params = dict(params or {})
    out: list[dict[str, Any]] = []
    for page in range(max_pages):
        q = {
            **base_params,
            '$top': str(page_size),
            '$skip': str(page * page_size),
        }
        res = client.get_json(resource, q, timeout=timeout)
        chunk = res.get('value') if isinstance(res, dict) else []
        if not isinstance(chunk, list) or not chunk:
            break
        out.extend(chunk)
        if len(chunk) < page_size:
            break
    return out
