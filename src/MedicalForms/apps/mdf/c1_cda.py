"""Compact, safe reader for 1C `ClinicalDocument1C` bodies (READ-ONLY helper).

1C stores a filled medical-document template as a spreadsheet-like XML table,
often double-wrapped: `<String>&lt;ClinicalDocument1C&gt;...</String>`.
This module unwraps it and returns the table grid (cell text + column span),
plus a plain-text and an escaped HTML rendering for display.
"""
from __future__ import annotations

import base64
import html
import io
import re
import xml.etree.ElementTree as ET
import zipfile
import zlib
from typing import Any


def _tag(el: ET.Element) -> str:
    return el.tag.rsplit('}', 1)[-1].lower() if isinstance(el.tag, str) else ''


def _decode_text(raw: bytes) -> str:
    for enc in ('utf-8-sig', 'utf-16'):
        try:
            text = raw.decode(enc)
        except UnicodeDecodeError:
            continue
        if '<' in text:
            return text
    return ''


def _candidates(raw: bytes) -> list[bytes]:
    out = [raw]
    for data, wbits in ((raw, 15), (raw, -15), (raw, 31), (raw[8:], -15)):
        try:
            out.append(zlib.decompress(data, wbits))
        except (zlib.error, ValueError):
            pass
    if raw[:2] == b'PK':
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                names = sorted(zf.namelist(), key=lambda n: zf.getinfo(n).file_size, reverse=True)
                out.extend(zf.read(n) for n in names[:3])
        except (zipfile.BadZipFile, OSError):
            pass
    return out


def unwrap_xml(text: str) -> str:
    t = (text or '').strip()
    m = re.search(r'<String[^>]*>(.*)</String>', t, re.S)
    if m:
        t = html.unescape(m.group(1)).strip()
    return t


def decode_body(b64: str) -> str:
    """Base64 body from 1C -> ClinicalDocument XML text ('' if unreadable)."""
    try:
        raw = base64.b64decode(b64 or '')
    except (ValueError, TypeError):
        return ''
    for cand in _candidates(raw):
        text = _decode_text(cand)
        if text and ('ClinicalDocument' in text or '<table' in text.lower() or '&lt;' in text):
            return unwrap_xml(text)
    return ''


def _cell_text(td: ET.Element) -> str:
    for br in td.iter():
        if _tag(br) == 'br':
            br.tail = '\n' + (br.tail or '')
    text = ''.join(td.itertext())
    lines = [re.sub(r'[ \t\u00a0]+', ' ', ln).strip() for ln in text.split('\n')]
    return '\n'.join(ln for ln in lines if ln)


def extract_tables(xml_text: str) -> list[list[list[dict[str, Any]]]]:
    """-> tables -> rows -> cells {'text', 'start', 'span'} (only rows with content)."""
    if not xml_text:
        return []
    try:
        root = ET.fromstring(re.sub(r'^<\?xml[^>]*\?>', '', xml_text.strip()))
    except ET.ParseError:
        return []
    tables = [el for el in root.iter() if _tag(el) == 'table']
    out = []
    for tbl in tables:
        rows = []
        for tr in (el for el in tbl.iter() if _tag(el) == 'tr'):
            col = 0
            cells = []
            for td in tr:
                if _tag(td) not in ('td', 'th'):
                    continue
                span_raw = td.attrib.get('colspan', '1')
                span = max(1, min(int(span_raw), 80)) if span_raw.isdigit() else 1
                text = _cell_text(td)
                if text:
                    cells.append({'text': text, 'start': col, 'span': span})
                col += span
            if cells:
                rows.append(cells)
        if rows:
            out.append(rows)
    return out


def tables_to_html(tables: list[list[list[dict[str, Any]]]]) -> str:
    parts = []
    for rows in tables:
        trs = []
        for cells in rows:
            tds = ''.join(
                f'<td colspan="{c["span"]}">{html.escape(c["text"]).replace(chr(10), "<br>")}</td>' for c in cells
            )
            trs.append(f'<tr>{tds}</tr>')
        parts.append('<table>' + ''.join(trs) + '</table>')
    return '\n'.join(parts)
