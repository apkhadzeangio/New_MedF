"""Stage II Inpatient & Clinical EMR authoring package (`apps.mdf.emr`)."""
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
