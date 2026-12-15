"""Sanitized read-only GET search and unsaved prefill helpers for cross-module quick links.

Every helper in this module is strictly read-only: zero database writes, zero
database merges between 1C and Django.
"""
from urllib.parse import urlencode

from .board import clean_text, person_name
from .models import NivForm


def _clean_line(value, limit):
    return ' '.join(clean_text(value, limit).split())[:limit]


def prefill_niv_from_get(request):
    """Return an unsaved ``NivForm`` populated from GET params, or ``None``."""
    name = _clean_line(request.GET.get('patient_name'), 150)
    if not name:
        return None
    return NivForm(
        title=name,
        patient_name=name,
        dob=_clean_line(request.GET.get('dob'), 50),
        card_number=_clean_line(request.GET.get('card_number'), 50),
    )


def niv_prefill_qs(request):
    """Return encoded query string (patient_name, dob, card_number) or ``''``."""
    name = _clean_line(request.GET.get('patient_name'), 150)
    if not name:
        return ''
    params = {'patient_name': name}
    dob = _clean_line(request.GET.get('dob'), 50)
    card = _clean_line(request.GET.get('card_number'), 50)
    if dob:
        params['dob'] = dob
    if card:
        params['card_number'] = card
    return urlencode(params)


def prefill_blood_from_get(request):
    """Return dict of non-empty sanitized GET fields for ``BloodOrderForm``."""
    fields = {
        'patient_name': _clean_line(request.GET.get('patient_name'), 150),
        'dob': _clean_line(request.GET.get('dob'), 20),
        'card_number': _clean_line(request.GET.get('card_number'), 50),
    }
    return {key: val for key, val in fields.items() if val}


def prefill_consent_patient(request):
    """Return sanitized ``?patient=`` string (max 120 chars) for consent pages."""
    return _clean_line(request.GET.get('patient'), 120)


def prefill_case_patient(request):
    """Return sanitized ``?patient_name=`` string (max 120 chars) for case pages."""
    return _clean_line(request.GET.get('patient_name'), 120)


def search_preop_all_weeks(all_non_archived, ev_by_id, q, limit=25):
    """Find up to ``limit`` non-archived preop patients matching ``q`` across all weeks."""
    needle = (q or '').strip().lower()
    if not needle:
        return []
    matches = []
    for p in all_non_archived:
        if needle in (p.patient_name or '').lower():
            p.ev = ev_by_id.get(p.pk)
            p.surgeon_name = person_name(p.surgeon)
            matches.append(p)
            if len(matches) >= limit:
                break
    return matches
