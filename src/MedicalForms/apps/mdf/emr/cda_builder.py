"""1C `ClinicalDocument1C` XML builder & `<String>` Base64 encoder (round-trip compatible with `c1_cda_rich.py`)."""
from __future__ import annotations

import base64
import html
import xml.etree.ElementTree as ET
from typing import Any

from ..models.emr import EmrDocument
from .schemas import CLINIC_OFFICIAL_NAME, DOCUMENT_SCHEMAS, normalize_structured_data

_HL7_NS = 'urn:hl7-org:v3'
_XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance'
_XS_NS = 'http://www.w3.org/2001/XMLSchema'


def _append_multiline(parent: ET.Element, text: str) -> None:
    lines = (text or '').replace('\r\n', '\n').split('\n')
    parent.text = lines[0] if lines else ''
    for ln in lines[1:]:
        br = ET.SubElement(parent, 'br')
        br.tail = ln


def _add_heading_row(tbody: ET.Element, text: str, center: bool = False) -> None:
    tr = ET.SubElement(tbody, 'tr')
    td = ET.SubElement(tr, 'td', {'colspan': '2', 'align': 'center' if center else 'left', 'styleCode': 'Bold'})
    td.text = text


def _add_kv_row(tbody: ET.Element, label: str, value: str) -> None:
    tr = ET.SubElement(tbody, 'tr')
    td_k = ET.SubElement(tr, 'td', {'styleCode': 'Bold'})
    td_k.text = f'{label}:'
    td_v = ET.SubElement(tr, 'td')
    _append_multiline(td_v, value)


def _add_narrative_row(tbody: ET.Element, label: str, value: str) -> None:
    _add_heading_row(tbody, label, center=False)
    tr = ET.SubElement(tbody, 'tr')
    td = ET.SubElement(tr, 'td', {'colspan': '2'})
    _append_multiline(td, value)


def _append_code_rows(tbody: ET.Element, label: str, items: list[dict[str, Any]] | None) -> None:
    lines: list[str] = []
    for it in items or []:
        if not isinstance(it, dict):
            continue
        code = str(it.get('code') or '').strip()
        name = str(it.get('name') or '').strip()
        role = str(it.get('role') or '').strip()
        if code or name:
            prefix = f'[{role}] ' if role else ''
            lines.append(f'{prefix}{code} — {name}'.strip(' —'))
    if lines:
        _add_kv_row(tbody, label, '\n'.join(lines))


def _append_full1c_section(structured_body: ET.Element, props: dict[str, str]) -> None:
    comp = ET.SubElement(structured_body, 'component')
    sec = ET.SubElement(comp, 'section', {'ID': 'Full1CData'})
    entry = ET.SubElement(sec, 'entry1C')
    struct = ET.SubElement(entry, 'Structure')
    for k, v in props.items():
        if not v:
            continue
        prop = ET.SubElement(struct, 'Property', {'name': k})
        val = ET.SubElement(prop, 'Value', {'xsi:type': 'xs:string'})
        val.text = v


def build_clinical_document_1c_xml(doc: EmrDocument) -> str:
    """Build a 1C `ClinicalDocument1C` XML string from an `EmrDocument`."""
    spec = DOCUMENT_SCHEMAS.get(doc.doc_type) or DOCUMENT_SCHEMAS['daily_note']
    data = normalize_structured_data(doc.doc_type, doc.structured_data)
    title_txt = (doc.title or spec['default_title']).strip()

    root = ET.Element('ClinicalDocument1C', {
        'xmlns': _HL7_NS,
        'xmlns:xsi': _XSI_NS,
        'xmlns:xs': _XS_NS,
    })
    t_el = ET.SubElement(root, 'title')
    t_el.text = title_txt
    ET.SubElement(root, 'effectiveTime', {'value': doc.doc_date.strftime('%Y%m%d%H%M%S')})

    comp_outer = ET.SubElement(root, 'component')
    sbody = ET.SubElement(comp_outer, 'structuredBody')
    comp_main = ET.SubElement(sbody, 'component')
    sec_main = ET.SubElement(comp_main, 'section')
    sec_title = ET.SubElement(sec_main, 'title')
    sec_title.text = title_txt
    text_el = ET.SubElement(sec_main, 'text')
    tbl = ET.SubElement(text_el, 'table')
    ET.SubElement(tbl, 'col', {'width': '32'})
    ET.SubElement(tbl, 'col', {'width': '68'})
    tbody = ET.SubElement(tbl, 'tbody')

    _add_heading_row(tbody, CLINIC_OFFICIAL_NAME, center=True)
    _add_heading_row(tbody, title_txt, center=True)
    _add_kv_row(tbody, 'პაციენტი', doc.patient_name)
    if doc.person_id:
        _add_kv_row(tbody, 'პირადი ნომერი', doc.person_id)
    if doc.birth_date:
        _add_kv_row(tbody, 'დაბადების თარიღი', doc.birth_date)
    if doc.card_number:
        _add_kv_row(tbody, 'ისტორიის / ბარათის №', doc.card_number)
    _add_kv_row(tbody, 'დოკუმენტის თარიღი', doc.doc_date.strftime('%d.%m.%Y %H:%M'))
    if doc.department_name:
        _add_kv_row(tbody, 'განყოფილება', doc.department_name)

    _append_code_rows(tbody, 'დიაგნოზები (ICD-10)', doc.icd10_codes)
    _append_code_rows(tbody, 'ჩარევები (NCSP)', doc.ncsp_codes)

    flat_props: dict[str, str] = {
        'ramaz_doc_uuid': str(doc.uuid),
        'doc_type': doc.doc_type,
        'patient_name': doc.patient_name,
        'person_id': doc.person_id,
        'card_number': doc.card_number,
    }
    for fld in spec['fields']:
        val = (data.get(fld['key']) or '').strip()
        if not val:
            continue
        flat_props[fld['key']] = val
        if fld['type'] == 'textarea' and len(val) > 140:
            _add_narrative_row(tbody, fld['label'], val)
        else:
            _add_kv_row(tbody, fld['label'], val)

    if doc.attending_doctor_name:
        _add_kv_row(tbody, 'პასუხისმგებელი ექიმი', doc.attending_doctor_name)

    _append_full1c_section(sbody, flat_props)
    xml_body = ET.tostring(root, encoding='unicode')
    return f'<?xml version="1.0" encoding="UTF-8"?>\n{xml_body}'


def encode_cda_base64_wrapper(inner_xml: str) -> str:
    """Wrap `ClinicalDocument1C` XML inside 1C `<String>` container and return Base64 string."""
    escaped = html.escape(inner_xml, quote=False)
    wrapped = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<String xmlns="{_XS_NS}" xmlns:xsi="{_XSI_NS}">{escaped}</String>'
    )
    return base64.b64encode(wrapped.encode('utf-8')).decode('ascii')
