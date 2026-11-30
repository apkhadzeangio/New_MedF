"""Smart clinical autofill combining 1C OData history/labs with local `ramaz.ge` records."""
from __future__ import annotations

from typing import Any

from django.utils import timezone

from ..c1_client import C1ODataError, C1ReadOnlyClient
from ..c1_emr import emr_get_form066_detail, emr_get_patient_overview
from ..c1_labs import fetch_patient_lab_dynamics
from ..models import BoardPatient, Case, NivForm, PreopPatient
from . import clean_c1_str as _clean_str
from .schemas import CLINIC_OFFICIAL_NAME, DOCUMENT_SCHEMAS


def _fmt_iso_date(val: Any) -> str:
    s = _clean_str(val)
    if not s or s.startswith('0001-01-01'):
        return ''
    if len(s) >= 10 and s[4] == '-' and s[7] == '-':
        base = f'{s[8:10]}.{s[5:7]}.{s[0:4]}'
        if len(s) >= 16 and s[11:16] != '00:00':
            return f'{base} {s[11:16]}'
        return base
    return s


def _collect_c1_context(
    client: C1ReadOnlyClient | None,
    patient_key: str,
    card_key: str,
) -> dict[str, Any]:
    ctx: dict[str, Any] = {'sources': []}
    if client is None or not patient_key:
        return ctx
    try:
        ov = emr_get_patient_overview(client, patient_key, selected_card_key=card_key)
        ctx['overview'] = ov
        ctx['sources'].append('1C პაციენტის ისტორია')
        forms = ov.get('forms_066') or []
        if forms:
            fdetail = emr_get_form066_detail(client, forms[0]['ref_key'])
            ctx['form066'] = fdetail
            ctx['sources'].append('1C ფორმა 066/უ')
    except C1ODataError:
        pass

    try:
        eff_card = card_key if (card_key and card_key != 'all') else ''
        labs = fetch_patient_lab_dynamics(client, patient_key=patient_key, card_key=eff_card)
        summary_lines = _summarize_latest_labs(labs)
        if summary_lines:
            ctx['labs_text'] = '\n'.join(summary_lines)
            ctx['sources'].append('1C ლაბორატორია')
    except C1ODataError:
        pass
    return ctx


def _summarize_latest_labs(labs_payload: dict[str, Any]) -> list[str]:
    panels = labs_payload.get('panels') or []
    all_panel = next((p for p in panels if p.get('id') == 'all'), panels[0] if panels else None)
    if not all_panel:
        return []
    cols = all_panel.get('columns') or []
    rows = all_panel.get('rows') or []
    items: list[str] = []
    for r in rows[:18]:
        cells = r.get('cells') or []
        latest_idx = next((i for i in range(len(cells) - 1, -1, -1) if cells[i]), None)
        if latest_idx is None:
            continue
        cell = cells[latest_idx]
        dt = cols[latest_idx].get('date_short', '') if latest_idx < len(cols) else ''
        unit = r.get('unit') or ''
        part = f"{r.get('name')}: {cell.get('value')} {unit}".strip()
        if dt:
            part += f' ({dt})'
        items.append(part)
    return ['; '.join(items)] if items else []


def _collect_local_context(patient_key: str, person_id: str, patient_name: str) -> dict[str, Any]:
    local: dict[str, Any] = {'sources': []}
    norm_name = ' '.join((patient_name or '').split())
    preop = None
    if patient_key:
        preop = PreopPatient.objects.filter(c1_patient_key=patient_key).order_by('-id').first()
    if preop is None and person_id and len(person_id) == 11 and person_id.isdigit():
        preop = PreopPatient.objects.filter(questionnaire__person_id=person_id).order_by('-id').first()
    if preop is None and norm_name:
        preop = PreopPatient.objects.filter(patient_name__iexact=norm_name).order_by('-id').first()
    if preop is not None:
        local['preop'] = preop
        local['sources'].append('Pre-op ბარათი')

    if norm_name:
        bp = BoardPatient.objects.filter(name__iexact=norm_name).order_by('-id').first()
        if bp is not None:
            local['board'] = bp
            local['board_entries'] = list(bp.entries.order_by('-created_at')[:5])
            local['sources'].append('განყოფილების დაფა')

        case = Case.objects.filter(patient_name__iexact=norm_name).order_by('-id').first()
        if case is not None:
            local['case'] = case
            local['procedures'] = list(case.procedures.order_by('-performed_on', '-id')[:3])
            local['sources'].append('კონფერენცია / კათლაბი')

    niv_qs = NivForm.objects.none()
    if person_id and len(person_id) == 11:
        niv_qs = NivForm.objects.filter(person_id=person_id).order_by('-id')
    elif norm_name:
        niv_qs = NivForm.objects.filter(patient_name__iexact=norm_name).order_by('-id')
    niv = niv_qs.first()
    if niv is not None:
        local['niv'] = niv
        local['sources'].append('გაწერის დანიშნულება (NIV-300)')
    return local


def _extract_niv_lines(niv: NivForm | None) -> str:
    if niv is None:
        return ''
    rows: list[str] = []
    for idx in range(1, 17):
        nm = str(getattr(niv, f'm{idx}', '') or '').strip()
        sig = str(getattr(niv, f'n{idx}', '') or '').strip()
        if nm:
            rows.append(f'{len(rows) + 1}. {nm}' + (f' — {sig}' if sig else ''))
    return '\n'.join(rows)


def _extract_case_procedures_text(procs: list[Any]) -> tuple[str, str]:
    if not procs:
        return '', ''
    op_lines: list[str] = []
    dev_lines: list[str] = []
    for pr in procs:
        side = pr.get_side_display()
        dt = pr.performed_on.strftime('%d.%m.%Y') if pr.performed_on else ''
        op_lines.append(f'{dt} — ენდოვასკულური ინტერვენცია ({side} კიდური)'.strip(' —'))
        for dev in (pr.devices or []):
            if isinstance(dev, dict):
                kind = dev.get('kind') or dev.get('type') or 'მოწყობილობა'
                seg = dev.get('segment') or dev.get('seg') or ''
                sz = dev.get('size') or dev.get('label') or ''
                dev_lines.append(' '.join(x for x in (str(kind), str(seg), str(sz)) if x))
        if pr.note:
            op_lines.append(pr.note.strip())
    return '\n'.join(op_lines), '; '.join(dev_lines)


def _merge_common_facts(c1_ctx: dict[str, Any], loc_ctx: dict[str, Any]) -> dict[str, Any]:
    ov = c1_ctx.get('overview') or {}
    pat = ov.get('patient') or {}
    hosps = ov.get('hospitalizations') or []
    discharges = ov.get('discharges') or []
    f066 = (c1_ctx.get('form066') or {}).get('document') or {}
    imap = (c1_ctx.get('form066') or {}).get('icd_map') or {}

    preop = loc_ctx.get('preop')
    board = loc_ctx.get('board')
    case = loc_ctx.get('case')
    procs = loc_ctx.get('procedures') or []

    adm_date = _fmt_iso_date(f066.get('ДатаПоступления') or (hosps[0].get('date') if hosps else ''))
    dis_date = _fmt_iso_date(f066.get('ДатаВыписки') or (discharges[0].get('date') if discharges else ''))
    if not adm_date and board and getattr(board, 'admitted_at', None):
        adm_date = timezone.localtime(board.admitted_at).strftime('%d.%m.%Y %H:%M')

    diag_c1 = _clean_str(
        imap.get(f066.get('бит_КлиническийДиагнозКод_Key'))
        or f066.get('бит_КлиническийДиагноз')
        or f066.get('ДиагнозКлиническийЗаключительныйПроизвольно')
        or (discharges[0].get('diagnosis') if discharges else '')
        or (hosps[0].get('diagnosis') if hosps else '')
    )
    diag = diag_c1 or (case.diagnosis if case else '') or (board.diagnosis if board else '') or (preop.get_pathway_display() if preop else '')

    complaints = _clean_str(f066.get('бит_Жалобы') or (hosps[0].get('complaints') if hosps else ''))
    if not complaints and case and case.history:
        complaints = case.history.strip()
    if not complaints and preop and preop.anamnesis:
        complaints = preop.anamnesis.strip()

    past_hist = (case.past_history.strip() if case and case.past_history else '')
    comorb = (case.comorbidities.strip() if case and case.comorbidities else '')

    vitals_parts: list[str] = []
    if preop and isinstance(preop.studies, dict):
        st = preop.studies
        if st.get('bp_sys') and st.get('bp_dia'):
            vitals_parts.append(f"A/P {st['bp_sys']}/{st['bp_dia']} mmHg")
        if st.get('hr'):
            vitals_parts.append(f"PS {st['hr']}/წთ")
        if st.get('spo2'):
            vitals_parts.append(f"SpO₂ {st['spo2']}%")

    proc_text, dev_text = _extract_case_procedures_text(procs)
    surgs_066 = (c1_ctx.get('form066') or {}).get('surgeries') or []
    for s in surgs_066:
        nm = _clean_str(s.get('name'))
        if nm:
            proc_text = (proc_text + '\n' + f"{_fmt_iso_date(s.get('start'))} — {nm}").strip()

    studies_parts = [x for x in (c1_ctx.get('labs_text', ''), case.findings.strip() if case and case.findings else '') if x]
    board_course = '\n'.join(
        f"{timezone.localtime(e.created_at):%d.%m %H:%M}: {e.text.strip()}"
        for e in (loc_ctx.get('board_entries') or []) if getattr(e, 'text', '').strip()
    )

    return {
        'address': _clean_str(f066.get('Адрес') or pat.get('address')),
        'workplace': _clean_str(f066.get('МестоРаботы')),
        'adm_date': adm_date,
        'dis_date': dis_date,
        'diagnosis': diag,
        'comorbidities': comorb,
        'past_history': past_hist,
        'complaints': complaints,
        'vitals': ', '.join(vitals_parts),
        'studies': '\n'.join(studies_parts),
        'proc_text': proc_text,
        'dev_text': dev_text,
        'course': board_course,
        'niv_text': _extract_niv_lines(loc_ctx.get('niv')),
        'case_number': _clean_str(f066.get('бит_НомерКейса') or (hosps[0].get('case_number') if hosps else '')),
        'ehrid': _clean_str(f066.get('бит_EHRID')),
    }


def _map_facts_to_doc(doc_type: str, f: dict[str, Any]) -> dict[str, str]:
    dates_line = ' · '.join(
        x for x in (
            f"სტაციონარში მოთავსების: {f['adm_date']}" if f['adm_date'] else '',
            f"გაწერის: {f['dis_date']}" if f['dis_date'] else '',
        ) if x
    )
    full_diag = '\n'.join(x for x in (f['diagnosis'], f"თანმხლები: {f['comorbidities']}" if f['comorbidities'] else '') if x)

    if doc_type == 'daily_note':
        return {
            'complaints': f['complaints'],
            'vitals': f['vitals'],
            'labs_summary': f['studies'],
        }
    if doc_type == 'admission_exam':
        return {
            'complaints': f['complaints'],
            'anamnesis_vitae': f['past_history'],
            'vitals': f['vitals'],
            'preliminary_diagnosis': full_diag,
        }
    if doc_type == 'cathlab_report':
        return {
            'angiography_findings': f['studies'],
            'devices_used': f['dev_text'],
            'recommendations': f['niv_text'],
        }
    if doc_type == 'surgical_brigade':
        return {
            'operation_name': f['proc_text'].splitlines()[0] if f['proc_text'] else '',
        }
    if doc_type == 'anesthesia_record':
        return {
            'preanesthesia_status': ', '.join(x for x in (f['vitals'], f['comorbidities']) if x),
        }
    if doc_type == 'histopathology_referral':
        return {
            'clinical_diagnosis': full_diag,
        }
    if doc_type == 'operative_report':
        return {
            'preop_diagnosis': f['diagnosis'],
            'postop_diagnosis': f['diagnosis'],
            'operation_name': f['proc_text'].splitlines()[0] if f['proc_text'] else '',
            'implants_devices': f['dev_text'],
        }
    if doc_type == 'form_100':
        return {
            'issuing_institution': CLINIC_OFFICIAL_NAME,
            'patient_address': f['address'],
            'workplace_position': f['workplace'],
            'dates_summary': dates_line,
            'final_diagnosis': full_diag,
            'past_illnesses': f['past_history'],
            'brief_anamnesis': f['complaints'],
            'diagnostic_studies': f['studies'],
            'disease_course': f['course'],
            'treatment_performed': f['proc_text'],
            'recommendations': f['niv_text'],
        }
    if doc_type == 'epicrisis':
        return {
            'admission_discharge_dates': dates_line,
            'clinical_diagnosis': full_diag,
            'anamnesis_and_status': f['complaints'],
            'studies_dynamics': f['studies'],
            'treatment_and_operations': '\n'.join(x for x in (f['proc_text'], f['course']) if x),
            'discharge_medications_recommendations': f['niv_text'],
        }
    if doc_type == 'form_066':
        ehrid_note = ' / '.join(x for x in (f['case_number'], f['ehrid']) if x)
        return {
            'admission_date': f['adm_date'],
            'discharge_date': f['dis_date'],
            'case_code_ehrid': ehrid_note,
            'admission_diagnosis': f['diagnosis'],
            'clinical_final_diagnosis': f['diagnosis'],
            'comorbidities': f['comorbidities'],
            'ambulatory_recommendations': f['niv_text'],
        }
    return {
        'complaints_anamnesis': f['complaints'],
        'conclusion_diagnosis': full_diag,
        'recommendations': f['niv_text'],
    }


def build_smart_autofill(
    client: C1ReadOnlyClient | None,
    *,
    doc_type: str,
    patient_key: str = '',
    card_key: str = '',
    person_id: str = '',
    patient_name: str = '',
) -> dict[str, Any]:
    """Build transparent field suggestions from 1C + `ramaz.ge` modules without writing anything."""
    if doc_type not in DOCUMENT_SCHEMAS:
        doc_type = 'daily_note'
    c1_ctx = _collect_c1_context(client, patient_key, card_key)
    ov_pat = ((c1_ctx.get('overview') or {}).get('patient') or {})
    eff_pid = (person_id or _clean_str(ov_pat.get('person_id'))).strip()
    eff_name = (patient_name or _clean_str(ov_pat.get('name'))).strip()

    loc_ctx = _collect_local_context(patient_key, eff_pid, eff_name)
    facts = _merge_common_facts(c1_ctx, loc_ctx)
    mapped = {k: v for k, v in _map_facts_to_doc(doc_type, facts).items() if v}

    return {
        'doc_type': doc_type,
        'fields': mapped,
        'sources': c1_ctx.get('sources', []) + loc_ctx.get('sources', []),
    }
