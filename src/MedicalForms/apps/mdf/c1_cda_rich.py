"""Rich clinical & 1C-sheet renderer for 1C `ClinicalDocument1C` and HL7 CDA R2 bodies.

Pure Python stdlib (strictly READ-ONLY):
- Unwraps double-encoded `<String>&lt;ClinicalDocument1C&gt;...</String>`, gzip/zlib/raw-deflate/ZIP.
- Produces `clean_blocks` (headings, key-values, paragraphs, tables), `sheet_html` (sanitized 1C form),
  `plain_text` (copy-ready clinical text), and `full_1c_data` (`<entry1C><Structure>` fields).
"""
from __future__ import annotations

import base64
import gzip
import html
import io
import re
import xml.dom.minidom
import xml.etree.ElementTree as ET
import zipfile
import zlib
from typing import Any


def _strip_ns(tag: str) -> str:
    return tag.split('}', 1)[1] if '}' in tag else tag


def _clean_line(text: str) -> str:
    return re.sub(r'[ \t]+', ' ', text.replace('\xa0', ' ')).strip()


def _try_decode_text(raw: bytes) -> str | None:
    if not raw:
        return ''
    for enc in ('utf-8-sig', 'utf-8', 'utf-16', 'utf-16-le', 'cp1251'):
        try:
            text = raw.decode(enc)
        except UnicodeDecodeError:
            continue
        sample = text[:600]
        if not sample:
            return text
        ctrl = sum(1 for ch in sample if ord(ch) < 32 and ch not in '\r\n\t')
        if ctrl / len(sample) < 0.05:
            return text
    return None


def _try_decompress(raw: bytes) -> tuple[bytes, str] | None:
    if not raw:
        return None
    if raw[:2] == b'\x1f\x8b':
        try:
            return gzip.decompress(raw), 'gzip'
        except OSError:
            pass
    for wbits, name in ((15, 'zlib'), (-15, 'raw-deflate')):
        try:
            out = zlib.decompress(raw, wbits)
            if out:
                return out, name
        except zlib.error:
            pass
    for off in range(1, min(len(raw), 128)):
        chunk = raw[off:]
        if chunk[:2] == b'\x1f\x8b':
            try:
                return gzip.decompress(chunk), f'gzip@{off}'
            except OSError:
                pass
        if chunk[:2] in (b'\x78\x9c', b'\x78\xda', b'\x78\x01', b'\x78\x5e'):
            try:
                return zlib.decompress(chunk), f'zlib@{off}'
            except zlib.error:
                pass
        if chunk[:4] == b'PK\x03\x04':
            return chunk, f'zip@{off}'
    return None


def _pretty_xml(xml_text: str) -> str:
    try:
        dom = xml.dom.minidom.parseString(xml_text.encode('utf-8'))
        return '\n'.join(ln for ln in dom.toprettyxml(indent='  ').splitlines() if ln.strip())
    except Exception:  # noqa: BLE001
        return xml_text


def _render_inline_cell(el: ET.Element) -> tuple[str, str, bool]:
    plain_parts: list[str] = []
    html_parts: list[str] = []
    bold_chars = total_chars = 0

    def emit(txt: str | None, b: bool, it: bool) -> None:
        nonlocal bold_chars, total_chars
        if not txt:
            return
        t = txt.replace('\xa0', ' ')
        if not t.strip():
            if plain_parts and not plain_parts[-1].endswith((' ', '\n')):
                plain_parts.append(' ')
                html_parts.append(' ')
            return
        t_norm = re.sub(r'[ \t]+', ' ', t)
        plain_parts.append(t_norm)
        esc = html.escape(t_norm).replace('\n', '<br/>')
        if b and it:
            html_parts.append(f'<strong><em>{esc}</em></strong>')
        elif b:
            html_parts.append(f'<strong>{esc}</strong>')
        elif it:
            html_parts.append(f'<em>{esc}</em>')
        else:
            html_parts.append(esc)
        n = len(t_norm.strip())
        total_chars += n
        if b:
            bold_chars += n

    def walk(node: ET.Element, in_b: bool = False, in_it: bool = False) -> None:
        tag = _strip_ns(node.tag).lower()
        if tag == 'br':
            plain_parts.append('\n')
            html_parts.append('<br/>')
            return
        if tag == 'rendermultimedia':
            return
        sc = (node.attrib.get('styleCode') or '').lower()
        cb, cit = in_b or ('bold' in sc), in_it or ('italic' in sc)
        emit(node.text, cb, cit)
        for ch in node:
            walk(ch, cb, cit)
            emit(ch.tail, cb, cit)

    walk(el)
    lines = [_clean_line(ln) for ln in ''.join(plain_parts).splitlines()]
    cleaned: list[str] = []
    for ln in lines:
        if ln or (cleaned and cleaned[-1] != ''):
            cleaned.append(ln)
    while cleaned and cleaned[-1] == '':
        cleaned.pop()
    raw_html = re.sub(r'^(?:<br/>\s*)+|(?:\s*<br/>)+$', '', ''.join(html_parts).strip())
    raw_html = re.sub(r'(?:<br/>\s*){3,}', '<br/><br/>', raw_html)
    return '\n'.join(cleaned), raw_html, (total_chars > 0 and (bold_chars / total_chars) >= 0.75)


def _is_label_cell(cell: dict[str, Any]) -> bool:
    t = cell['text']
    return len(t) <= 65 and '\n' not in t and (t.endswith(':') or cell['bold'])


def _flush_pending(pending: list[list[dict[str, Any]]], blocks: list[dict[str, Any]], lines: list[str]) -> None:
    if not pending:
        return
    blocks.append({
        'kind': 'table',
        'rows': [[{'text': c['text'], 'html': c['html'], 'bold': c['bold']} for c in r] for r in pending],
    })
    for r in pending:
        lines.append(' | '.join(c['text'].replace('\n', ' ') for c in r))
    pending.clear()


def _classify_row_cells(
    cells: list[dict[str, Any]],
    pending: list[list[dict[str, Any]]],
    blocks: list[dict[str, Any]],
    lines: list[str],
) -> None:
    n = len(cells)
    if n == 1:
        _flush_pending(pending, blocks, lines)
        c = cells[0]
        txt = c['text']
        if (c['align'] == 'center' and len(txt) <= 180) or (c['bold'] and '\n' not in txt and len(txt) <= 110 and not txt.endswith('.')):
            blocks.append({'kind': 'heading', 'text': txt, 'html': c['html']})
            lines.extend(['', f'=== {txt} ==='])
            return
        m = re.match(r'^([^:\n]{2,65}):\s+(.+)$', txt)
        if m and '\n' not in txt and len(m.group(2)) <= 220:
            lbl, val = m.group(1).strip(), m.group(2).strip()
            blocks.append({'kind': 'kv', 'label': lbl, 'value': val, 'value_html': html.escape(val)})
            lines.append(f'{lbl}: {val}')
        else:
            blocks.append({'kind': 'paragraph', 'text': txt, 'html': c['html']})
            lines.append(txt)
    elif n == 2 and len(cells[0]['text']) <= 180 and cells[0]['text'].count('\n') <= 2 and not pending:
        lbl = re.sub(r'\s+', ' ', cells[0]['text']).rstrip(':').strip()
        blocks.append({'kind': 'kv', 'label': lbl, 'value': cells[1]['text'], 'value_html': cells[1]['html']})
        lines.append(f"{lbl}: {cells[1]['text']}")
    elif n == 4 and not pending and _is_label_cell(cells[0]) and _is_label_cell(cells[2]):
        for idx in (0, 2):
            lbl = cells[idx]['text'].rstrip(':').strip()
            vc = cells[idx + 1]
            blocks.append({'kind': 'kv', 'label': lbl, 'value': vc['text'], 'value_html': vc['html']})
            lines.append(f"{lbl}: {vc['text']}")
    else:
        pending.append(cells)


def _process_single_table(tbl: ET.Element, blocks: list[dict[str, Any]], lines: list[str]) -> str:
    cols = [ch for ch in tbl if _strip_ns(ch.tag).lower() == 'col']
    widths = [max(int(float(c.attrib.get('width', '20') or '20')), 4) for c in cols if (c.attrib.get('width', '20').replace('.', '', 1).isdigit())]
    total_w = sum(widths) or 1
    tbodies = [ch for ch in tbl if _strip_ns(ch.tag).lower() in ('tbody', 'thead')]
    trs = [ch for tb in tbodies for ch in tb if _strip_ns(ch.tag).lower() == 'tr'] if tbodies else [ch for ch in tbl if _strip_ns(ch.tag).lower() == 'tr']

    pending: list[list[dict[str, Any]]] = []
    sheet_trs: list[str] = []
    for tr in trs:
        non_empty: list[dict[str, Any]] = []
        sheet_tds: list[str] = []
        for td in (ch for ch in tr if _strip_ns(ch.tag).lower() in ('td', 'th')):
            plain, safe_html, is_bold = _render_inline_cell(td)
            cs, rs = td.attrib.get('colspan', ''), td.attrib.get('rowspan', '')
            align = (td.attrib.get('align') or 'left').lower()
            align = align if align in ('left', 'center', 'right', 'justify') else 'left'
            attrs = []
            if cs.isdigit() and int(cs) > 1:
                attrs.append(f'colspan="{cs}"')
            if rs.isdigit() and int(rs) > 1:
                attrs.append(f'rowspan="{rs}"')
            attrs.append(f'style="text-align:{align}"')
            attr_s = ' ' + ' '.join(attrs)
            if plain:
                non_empty.append({'text': plain, 'html': safe_html, 'bold': is_bold, 'align': align})
                sheet_tds.append(f'<td{attr_s}>{safe_html}</td>')
            else:
                sheet_tds.append(f'<td{attr_s}></td>')
        if not non_empty:
            continue
        sheet_trs.append('<tr>' + ''.join(sheet_tds) + '</tr>')
        _classify_row_cells(non_empty, pending, blocks, lines)

    _flush_pending(pending, blocks, lines)
    if not sheet_trs:
        return ''
    colgroup = '<colgroup>' + ''.join(f'<col style="width:{(w / total_w) * 100:.2f}%"/>' for w in widths) + '</colgroup>' if widths else ''
    return f'<table class="c1-sheet-table">{colgroup}<tbody>{"".join(sheet_trs)}</tbody></table>'


def _parse_entry1c_structures(root: ET.Element) -> list[dict[str, str]]:
    props: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for elem in root.iter():
        if _strip_ns(elem.tag) != 'Property' or not elem.attrib.get('name'):
            continue
        pname = elem.attrib['name'].strip()
        val_el = next((ch for ch in elem if _strip_ns(ch.tag) == 'Value'), None)
        if val_el is None:
            continue
        vtype = next((av.split(':')[-1] for ak, av in val_el.attrib.items() if ak.endswith('type')), '')
        val = (val_el.text or '').strip() if len(list(val_el)) == 0 else ' '.join(t.strip() for t in val_el.itertext() if t.strip())[:400]
        if val and (pname, val[:120]) not in seen:
            seen.add((pname, val[:120]))
            props.append({'name': pname, 'type': vtype, 'value': val})
    return props


def _extract_hl7_sections(root: ET.Element) -> list[dict[str, str]]:
    sections: list[dict[str, str]] = []
    for elem in root.iter():
        if _strip_ns(elem.tag).lower() != 'section' or elem.attrib.get('ID') == 'Full1CData':
            continue
        title, code, parts, has_tbl = '', '', [], False
        for ch in elem:
            ln = _strip_ns(ch.tag).lower()
            if ln == 'title':
                title = ' '.join(p.strip() for p in ch.itertext() if p.strip())
            elif ln == 'code':
                code = ch.attrib.get('code', '') or ch.attrib.get('displayName', '')
                title = title or ch.attrib.get('displayName', '')
            elif ln == 'text':
                if any(_strip_ns(s.tag).lower() == 'table' for s in ch.iter()):
                    has_tbl = True
                elif txt := ' '.join(p.strip() for p in ch.itertext() if p.strip()):
                    parts.append(txt)
        if not has_tbl and (title or parts):
            sections.append({'title': title or code or 'სექცია', 'code': code, 'text': '\n'.join(parts).strip()})
    return sections


def parse_clinical_xml(xml_text: str) -> dict[str, Any]:
    """Parse HL7 CDA R2 or 1C `ClinicalDocument1C` XML into structured clinical blocks & sheet HTML."""
    res: dict[str, Any] = {
        'root_tag': '', 'unwrapped_string': False, 'title': '', 'sections': [],
        'clean_blocks': [], 'sheet_html': '', 'plain_text': '', 'full_1c_data': [], 'inner_xml': '',
    }
    try:
        pos = xml_text.find('<')
        root = ET.fromstring(xml_text[pos:] if pos > 0 else xml_text)
    except ET.ParseError as exc:
        res['parse_error'] = str(exc)
        return res

    if _strip_ns(root.tag) == 'String' and root.text and '<' in root.text:
        inner = root.text.strip()
        try:
            ipos = inner.find('<')
            inner = inner[ipos:] if ipos > 0 else inner
            root = ET.fromstring(inner)
            res['unwrapped_string'] = True
            res['inner_xml'] = inner
        except ET.ParseError as exc:
            res['parse_error'] = str(exc)
            res['plain_text'] = inner
            return res

    res['root_tag'] = _strip_ns(root.tag)
    res['title'] = next(((ch.text or '').strip() for ch in root if _strip_ns(ch.tag).lower() == 'title' and (ch.text or '').strip()), '')

    tables = [tbl for t_el in root.iter() if _strip_ns(t_el.tag).lower() == 'text' for tbl in t_el.iter() if _strip_ns(tbl.tag).lower() == 'table']
    if not tables:
        tables = [el for el in root.iter() if _strip_ns(el.tag).lower() == 'table']

    blocks: list[dict[str, Any]] = []
    lines: list[str] = []
    sheets = [s for tbl in tables if (s := _process_single_table(tbl, blocks, lines))]
    res['clean_blocks'] = blocks
    res['sheet_html'] = '\n'.join(sheets)
    res['plain_text'] = re.sub(r'\n{3,}', '\n\n', '\n'.join(lines).strip())
    res['full_1c_data'] = _parse_entry1c_structures(root)
    res['sections'] = _extract_hl7_sections(root)

    if not blocks and res['sections']:
        p_lines = []
        for s in res['sections']:
            blocks.append({'kind': 'heading', 'text': s['title'], 'html': html.escape(s['title'])})
            if s['text']:
                blocks.append({'kind': 'paragraph', 'text': s['text'], 'html': html.escape(s['text']).replace('\n', '<br/>')})
                p_lines.append(f"=== {s['title']} ===\n{s['text']}")
        res['plain_text'] = '\n\n'.join(p_lines)
    return res


def _decode_zip_envelope(cur: bytes, steps: list[str], info: dict[str, Any]) -> dict[str, Any]:
    steps.append('zip')
    primary_xml = ''
    total_sz = 0
    try:
        with zipfile.ZipFile(io.BytesIO(cur)) as zf:
            for zi in zf.infolist():
                if zi.is_dir():
                    continue
                total_sz += zi.file_size
                txt = _try_decode_text(zf.read(zi.filename))
                if txt and not primary_xml and (zi.filename.lower().endswith(('.xml', '.cda', '.htm', '.html')) or txt.lstrip().startswith('<')):
                    primary_xml = txt
    except (zipfile.BadZipFile, OSError) as exc:
        info['notes'].append(str(exc))
    info.update({'ok': True, 'format': ' -> '.join(steps), 'decoded_size': total_sz})
    if primary_xml:
        parsed = parse_clinical_xml(primary_xml)
        disp = parsed.pop('inner_xml', '') or primary_xml
        info['text'] = disp[:100000]
        if disp.lstrip().startswith('<'):
            info['pretty_xml'] = _pretty_xml(disp)[:100000]
        info['parsed_xml'] = parsed
    return info


def decode_c1_document(b64_data: str | None = None, raw_bytes: bytes | None = None) -> dict[str, Any]:
    """Decode a 1C Base64Data or binary body into clinical blocks, sheet HTML, and XML."""
    info: dict[str, Any] = {
        'ok': False, 'format': 'empty', 'raw_size': 0, 'decoded_size': 0,
        'text': '', 'pretty_xml': '', 'parsed_xml': None, 'notes': [],
    }
    if raw_bytes is None:
        if not b64_data:
            return info
        try:
            raw_bytes = base64.b64decode(re.sub(r'\s+', '', b64_data))
        except Exception as exc:  # noqa: BLE001
            info['format'] = 'invalid-base64'
            info['notes'].append(str(exc))
            return info

    info['raw_size'] = len(raw_bytes)
    if not raw_bytes:
        return info

    steps: list[str] = []
    cur = raw_bytes
    for _ in range(4):
        if cur[:4] == b'PK\x03\x04':
            return _decode_zip_envelope(cur, steps, info)
        decomp = _try_decompress(cur)
        if decomp is not None:
            cur, method = decomp
            steps.append(method)
            continue
        txt = _try_decode_text(cur)
        if txt is None:
            break
        m_b64 = re.search(r'#base64:([A-Za-z0-9+/=\r\n]+)', txt)
        if m_b64:
            try:
                inner = base64.b64decode(re.sub(r'\s+', '', m_b64.group(1)))
                if inner and inner != cur:
                    steps.append('1c-base64')
                    cur = inner
                    continue
            except Exception:  # noqa: BLE001
                pass
        clean_txt = txt
        if txt.lstrip().startswith('{'):
            cuts = [p for p in (txt.find('<?xml'), txt.find('<ClinicalDocument'), txt.find('<String')) if p > 0]
            if cuts:
                ext = txt[min(cuts):]
                gt = ext.rfind('>')
                clean_txt = (ext[:gt + 1] if gt > 0 else ext).replace('""', '"')
                steps.append('1c-string')
        is_xml = clean_txt.lstrip().startswith('<')
        parsed = parse_clinical_xml(clean_txt) if is_xml else None
        disp = (parsed.pop('inner_xml', '') or clean_txt) if (parsed and parsed.get('unwrapped_string')) else clean_txt
        if parsed:
            parsed.pop('inner_xml', None)
        steps.append('xs:String -> ClinicalDocument1C' if (parsed and parsed.get('unwrapped_string')) else ('xml' if is_xml else 'text'))
        info.update({
            'ok': True, 'format': ' -> '.join(steps),
            'decoded_size': len(disp.encode('utf-8', errors='ignore')), 'text': disp[:100000],
        })
        if is_xml:
            info['pretty_xml'] = _pretty_xml(disp)[:100000]
            info['parsed_xml'] = parsed
        return info

    steps.append('1c-epf-container' if cur[:4] == b'\xff\xff\xff\x7f' else 'binary')
    info.update({'format': ' -> '.join(steps), 'decoded_size': len(cur)})
    return info
