"""Mocked unit & view tests for Pre-op Stage-1 1C lab prefill (`apps.mdf.preop.c1_import`).

Covers every safety requirement with zero real patient data:
- 11-digit personal number match; missing/not-found/duplicate -> candidate picker, never auto-attach;
- every row of `LAB_MAPPING_TABLE` + unit conversions (creatinine umol/L<->mg/dL, Hb g/L<->g/dL, glucose mmol/L<->mg/dL);
- missing or unknown unit -> not filled ('ერთეული გაურკვეველია — შეავსეთ ხელით');
- stale result (>14d) -> shown with 'ვადაგასულია', not pre-ticked;
- existing nurse value -> never overwritten unless explicitly ticked;
- audit records (`PreopLabImport`, Django `LogEntry`, `c1_lab_sources`), `labs_date`, 5m cache, <=6s timeout;
- 1C unavailable -> calm Georgian message, patient page renders normally without calling 1C.
"""
from __future__ import annotations

import datetime
import json
from decimal import Decimal
from unittest import mock

from django.contrib.admin.models import LogEntry
from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from ..c1_client import C1ODataError, seal_creds
from ..models import PreopLabImport, PreopPatient, StaffProfile
from ..preop.c1_import import (
    C1_PREOP_TIMEOUT,
    CALM_UNAVAILABLE_MSG,
    LAB_MAPPING_TABLE,
    STALE_LABEL,
    UNKNOWN_UNIT_MSG,
    build_import_rows,
    convert_creatinine,
    convert_glucose,
    convert_hb,
)

C1_TEST_URL = 'http://127.0.0.1:9/md_angio_01/odata/standard.odata'
PK_1 = '11111111-1111-1111-1111-111111111111'
PK_2 = '22222222-2222-2222-2222-222222222222'


def _set_c1_session(client, secret_key: str) -> None:
    session = client.session
    session['c1_odata_creds'] = seal_creds('nurse.test', 'pw', secret_key)
    session.save()


@override_settings(C1_ODATA_URL=C1_TEST_URL)
class PreopC1UnitAndMappingTests(TestCase):
    """Test every row of `LAB_MAPPING_TABLE`, bidirectional unit conversions, unknown units, and staleness."""

    def test_bidirectional_unit_conversions_creatinine_hb_glucose(self):
        # Creatinine umol/L <-> mg/dL (factor 88.4)
        self.assertEqual(convert_creatinine(Decimal('88.4'), 'µmol/l', 'µmol/L'), 88.4)
        self.assertEqual(convert_creatinine(Decimal('88.4'), 'umol/l', 'mg/dL'), 1)
        self.assertEqual(convert_creatinine(Decimal('1.0'), 'mg/dl', 'µmol/L'), 88.4)
        self.assertEqual(convert_creatinine(Decimal('1.5'), 'მგ/დლ', 'µmol/L'), 132.6)
        self.assertIsNone(convert_creatinine(Decimal('90'), 'unknown', 'µmol/L'))

        # Hemoglobin g/L <-> g/dL
        self.assertEqual(convert_hb(Decimal('135'), 'g/l', 'g/L'), 135)
        self.assertEqual(convert_hb(Decimal('135'), 'გ/ლ', 'g/dL'), 13.5)
        self.assertEqual(convert_hb(Decimal('13.2'), 'g/dl', 'g/L'), 132)
        self.assertEqual(convert_hb(Decimal('12.5'), 'გ/დლ', 'g/L'), 125)
        self.assertIsNone(convert_hb(Decimal('130'), 'mmol/l', 'g/L'))

        # Glucose mmol/L <-> mg/dL
        self.assertEqual(convert_glucose(Decimal('5.5'), 'mmol/l', 'mmol/L'), 5.5)
        self.assertEqual(convert_glucose(Decimal('5.5'), 'მმოლ/ლ', 'mg/dL'), 99)
        self.assertEqual(convert_glucose(Decimal('99'), 'mg/dl', 'mmol/L'), 5.5)
        self.assertEqual(convert_glucose(Decimal('180'), 'მგ/დლ', 'mmol/L'), 10)
        self.assertIsNone(convert_glucose(Decimal('5.5'), 'g/l', 'mmol/L'))

    def test_every_mapping_table_row_converts_explicitly(self):
        today = datetime.date(2026, 11, 30)
        samples = {
            'hb': ('HGB', '13.4', 'g/dL', 134),
            'plt': ('PLT', '245000', '/µL', 245),
            'wbc': ('WBC', '7400', '/µL', 7.4),
            'inr': ('INR', '1.08', 'INR', 1.08),
            'fibrinogen': ('FIBR', '320', 'mg/dL', 3.2),
            'creat': ('CREA', '1.0', 'mg/dL', 88.4),
            'glucose': ('GLUC', '108', 'mg/dL', 6),
            'k': ('K+', '4.3', 'mmol/L', 4.3),
            'na': ('Na+', '141', 'mmol/L', 141),
            'hba1c': ('HbA1c', '6.4', '%', 6.4),
            'albumin': ('ALB', '3.9', 'g/dL', 39),
            'nt_probnp': ('NT-proBNP', '95', 'pg/mL', 95),
            'hs_ctn': ('hs-cTnT', '0.012', 'ng/mL', 12),
            'ferritin': ('ფერიტინი', '48', 'ng/mL', 48),
            'tsat': ('TSAT', '26', '%', 26),
            'ldl': ('LDL', '77.34', 'mg/dL', 2),
            'urine_wbc': ('შარდის ლეიკოციტები', '3', 'მხ/არ', 3),
        }
        self.assertEqual({r.field for r in LAB_MAPPING_TABLE}, set(samples.keys()))

        latest = {
            fld: {'c1_name': nm, 'raw_value': rv, 'raw_unit': ru, 'period': '2026-11-28T09:30:00'}
            for fld, (nm, rv, ru, _) in samples.items()
        }
        rows = build_import_rows(list(samples.keys()), latest, {}, today)
        self.assertEqual(len(rows), len(LAB_MAPPING_TABLE))
        for r in rows:
            expected_val = samples[r['field']][3]
            self.assertTrue(r['can_tick'], f"{r['field']} should be tickable")
            self.assertTrue(r['pre_ticked'], f"{r['field']} should be pre-ticked when fresh & empty")
            self.assertFalse(r['unit_unknown'])
            self.assertEqual(r['converted_value'], expected_val, f"Mismatch on {r['field']}")

    def test_unknown_or_missing_unit_and_stale_result_rules(self):
        today = datetime.date(2026, 11, 30)
        latest = {
            'hb': {'c1_name': 'HGB', 'raw_value': '135', 'raw_unit': '', 'period': '2026-11-29T10:00:00'},
            'nt_probnp': {'c1_name': 'NT-proBNP', 'raw_value': '25', 'raw_unit': 'pmol/L', 'period': '2026-11-29T10:00:00'},
            'creat': {'c1_name': 'CREA', 'raw_value': '90', 'raw_unit': 'umol/L', 'period': '2026-11-01T10:00:00'},
            'inr': {'c1_name': 'INR', 'raw_value': '1.05', 'raw_unit': 'INR', 'period': '2026-11-29T10:00:00'},
        }
        rows = {
            r['field']: r
            for r in build_import_rows(['hb', 'nt_probnp', 'creat', 'inr'], latest, {'inr': 1.12}, today)
        }
        # Missing unit -> not filled
        self.assertTrue(rows['hb']['unit_unknown'])
        self.assertFalse(rows['hb']['can_tick'])
        self.assertEqual(rows['hb']['status_note'], UNKNOWN_UNIT_MSG)

        # Unknown unit (pmol/L on NT-proBNP) -> not filled
        self.assertTrue(rows['nt_probnp']['unit_unknown'])
        self.assertFalse(rows['nt_probnp']['can_tick'])
        self.assertEqual(rows['nt_probnp']['status_note'], UNKNOWN_UNIT_MSG)

        # Stale (>14 days) -> shown with 'ვადაგასულია', NOT pre-ticked
        self.assertTrue(rows['creat']['is_stale'])
        self.assertTrue(rows['creat']['can_tick'])
        self.assertFalse(rows['creat']['pre_ticked'])
        self.assertEqual(rows['creat']['status_note'], STALE_LABEL)

        # Existing nurse value -> NOT pre-ticked
        self.assertTrue(rows['inr']['has_current'])
        self.assertFalse(rows['inr']['pre_ticked'])


@override_settings(C1_ODATA_URL=C1_TEST_URL)
class PreopC1ImportViewTests(TestCase):
    """Test patient matching safety, confirmation workflow, audit provenance, caching, and 1C-down resilience."""

    def setUp(self):
        cache.clear()
        self.nurse = User.objects.create_user('nurse_c1', password='pw', is_staff=True)
        StaffProfile.objects.create(user=self.nurse, display_name='ნინო ექთანი')
        self.client.force_login(self.nurse)
        self._auth_session()

    def _auth_session(self):
        from django.conf import settings
        _set_c1_session(self.client, settings.SECRET_KEY)

    def _mock_1c_get_json(self, pid_hits=1, down=False):
        today_s = timezone.localdate().strftime('%Y-%m-%dT09:00:00')
        older_s = (timezone.localdate() - datetime.timedelta(days=2)).strftime('%Y-%m-%dT08:30:00')

        def _fake(self_client, resource, params=None, timeout=None):
            self.assertLessEqual(timeout or self_client.timeout, C1_PREOP_TIMEOUT)
            if down:
                raise C1ODataError('Connection timed out', 0)
            if resource == 'InformationRegister_ПаспортныеДанныеПациентов_RecordType':
                if pid_hits == 0:
                    return {'value': []}
                if pid_hits == 2:
                    return {'value': [
                        {'Пациент_Key': PK_1, 'ДокументНомер': '01008011223'},
                        {'Пациент_Key': PK_2, 'ДокументНомер': '01008011223'},
                    ]}
                return {'value': [{'Пациент_Key': PK_1, 'ДокументНомер': '01008011223'}]}
            if resource == 'Catalog_Картотека':
                return {'value': [
                    {'Ref_Key': PK_1, 'Description': 'ბერიძე გიორგი'},
                    {'Ref_Key': PK_2, 'Description': 'ბერიძე გიორგი (დუბლი)'},
                ]}
            if resource == 'InformationRegister_ДанныеПациентов_RecordType':
                return {'value': [
                    {'Period': '2026-01-01T00:00:00', 'Пациент_Key': PK_1, 'ДатаРождения': '1960-05-14T00:00:00'},
                    {'Period': '2026-01-01T00:00:00', 'Пациент_Key': PK_2, 'ДатаРождения': '1960-05-14T00:00:00'},
                ]}
            if resource == 'Catalog_МедицинскиеКарты':
                return {'value': [
                    {'Ref_Key': 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Пациент_Key': PK_1, 'НомерКартыПредставление': '4012/26', 'Дата': today_s, 'ДатаЗакрытия': '0001-01-01T00:00:00'},
                    {'Ref_Key': 'cccccccc-cccc-cccc-cccc-cccccccccccc', 'Пациент_Key': PK_2, 'НомерКартыПредставление': '1099/24', 'Дата': older_s, 'ДатаЗакрытия': '0001-01-01T00:00:00'},
                ]}
            if resource == 'InformationRegister_ПоказателиЗдоровья_RecordType':
                return {'value': [
                    {'Period': today_s, 'Active': True, 'ВидРезультата_Key': 'ind-hb', 'ЕдиницаИзмерения_Key': 'u-gdl', 'ЗначениеПоказателяЗдоровья': '13.6'},
                    {'Period': older_s, 'Active': True, 'ВидРезультата_Key': 'ind-inr', 'ЕдиницаИзмерения_Key': 'u-inr', 'ЗначениеПоказателяЗдоровья': '1.04'},
                    {'Period': today_s, 'Active': True, 'ВидРезультата_Key': 'ind-crea', 'ЕдиницаИзмерения_Key': 'u-mgdl', 'ЗначениеПоказателяЗдоровья': '1.0'},
                    {'Period': today_s, 'Active': True, 'ВидРезультата_Key': 'ind-glu', 'ЕдиницаИзмерения_Key': 'u-bad', 'ЗначениеПоказателяЗдоровья': '5.5'},
                ]}
            if resource == 'ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья':
                return {'value': [
                    {'Ref_Key': 'ind-hb', 'Description': 'HGB'},
                    {'Ref_Key': 'ind-inr', 'Description': 'INR'},
                    {'Ref_Key': 'ind-crea', 'Description': 'CREA'},
                    {'Ref_Key': 'ind-glu', 'Description': 'GLUC'},
                ]}
            if resource == 'Catalog_ЕдиницыИзмеренияПоказателей':
                return {'value': [
                    {'Ref_Key': 'u-gdl', 'Description': 'g/dL'},
                    {'Ref_Key': 'u-inr', 'Description': 'INR'},
                    {'Ref_Key': 'u-mgdl', 'Description': 'mg/dL'},
                    {'Ref_Key': 'u-bad', 'Description': 'weird_unit'},
                ]}
            return {'value': []}

        return _fake

    def test_duplicate_or_missing_person_id_returns_picker_and_never_auto_attaches(self):
        self._auth_session()
        p_no_pid = PreopPatient.objects.create(
            patient_name='ბერიძე გიორგი', age=65, sex='M', side='R',
            pathway='pad_pta', op_subtype='pta_clti',
            questionnaire={'filled': True, 'mets_ok': True}, studies={},
        )
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.get_json', new=self._mock_1c_get_json(pid_hits=1)):
            r1 = self.client.get(reverse('preop-c1-labs', args=[p_no_pid.pk])).json()
            self.assertTrue(r1['ok'])
            self.assertFalse(r1['matched'])
            self.assertEqual(r1['reason'], 'no_person_id')
            self.assertGreaterEqual(len(r1['candidates']), 1)
            self.assertEqual(r1['candidates'][0]['dob'], '14.05.1960')
            self.assertEqual(r1['candidates'][0]['card_number'], '4012/26')
            p_no_pid.refresh_from_db()
            self.assertEqual(p_no_pid.c1_patient_key, '')

        # Duplicate 11-digit personal ID -> candidate picker, apply rejected until nurse picks
        p_dup = PreopPatient.objects.create(
            patient_name='ბერიძე გიორგი', age=65, sex='M', side='R',
            pathway='pad_pta', op_subtype='pta_clti',
            questionnaire={'filled': True, 'mets_ok': True},
            studies={'person_id': '01008011223'},
        )
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.get_json', new=self._mock_1c_get_json(pid_hits=2)):
            r_dup = self.client.get(reverse('preop-c1-labs', args=[p_dup.pk])).json()
            self.assertFalse(r_dup['matched'])
            self.assertEqual(r_dup['reason'], 'duplicate_person_id')
            self.assertEqual(len(r_dup['candidates']), 2)

            r_blk = self.client.post(
                reverse('preop-c1-labs-apply', args=[p_dup.pk]),
                data=json.dumps({'fields': ['hb']}), content_type='application/json',
            )
            self.assertEqual(r_blk.status_code, 400)

            # Nurse explicitly picks candidate PK_1 -> remembered on PreopPatient, still zero silent lab writes
            r_att = self.client.post(
                reverse('preop-c1-labs-attach', args=[p_dup.pk]),
                data=json.dumps({'patient_key': PK_1}), content_type='application/json',
            ).json()
            self.assertTrue(r_att['ok'])
            p_dup.refresh_from_db()
            self.assertEqual(p_dup.c1_patient_key, PK_1)
            self.assertIsNone(p_dup.studies.get('hb'))

            r_after = self.client.get(reverse('preop-c1-labs', args=[p_dup.pk])).json()
            self.assertTrue(r_after['matched'])

    def test_exact_match_no_silent_overwrite_audit_provenance_and_cache(self):
        self._auth_session()
        today = timezone.localdate()
        older = today - datetime.timedelta(days=2)
        p = PreopPatient.objects.create(
            patient_name='ბერიძე გიორგი', age=65, sex='M', side='R',
            pathway='pad_pta', op_subtype='pta_clti',
            questionnaire={'filled': True, 'mets_ok': True},
            studies={'person_id': '01008011223', 'hb': 121},  # Nurse already typed Hb=121!
        )

        calls = {'reg': 0}
        base_fn = self._mock_1c_get_json(pid_hits=1)

        def _counting_get(self_client, resource, params=None, timeout=None):
            if resource == 'InformationRegister_ПоказателиЗдоровья_RecordType':
                calls['reg'] += 1
            return base_fn(self_client, resource, params=params, timeout=timeout)

        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.get_json', new=_counting_get):
            prev1 = self.client.get(reverse('preop-c1-labs', args=[p.pk])).json()
            prev2 = self.client.get(reverse('preop-c1-labs', args=[p.pk])).json()
            self.assertEqual(calls['reg'], 1, '5-minute cache must prevent duplicate 1C lab register queries')
            self.assertTrue(prev1['matched'])
            by_f = {r['field']: r for r in prev2['rows']}

            # Nurse-filled hb=121 is shown side-by-side and NOT pre-ticked
            self.assertTrue(by_f['hb']['has_current'])
            self.assertFalse(by_f['hb']['pre_ticked'])
            self.assertEqual(by_f['hb']['converted_value'], 136)

            # Empty fresh inr & creat are pre-ticked; unknown-unit glucose is blocked
            self.assertTrue(by_f['inr']['pre_ticked'])
            self.assertTrue(by_f['creat']['pre_ticked'])
            self.assertEqual(by_f['creat']['converted_value'], 88.4)
            self.assertTrue(by_f['glucose']['unit_unknown'])
            self.assertFalse(by_f['glucose']['can_tick'])

            # Apply ONLY pre-ticked fields (+ try sneaking unknown-unit 'glucose' -> ignored)
            res = self.client.post(
                reverse('preop-c1-labs-apply', args=[p.pk]),
                data=json.dumps({'fields': ['inr', 'creat', 'glucose'], 'patient_key': PK_1}),
                content_type='application/json',
            ).json()
            self.assertTrue(res['ok'])
            self.assertEqual(sorted(res['filled_fields']), ['creat', 'inr'])

        p.refresh_from_db()
        self.assertEqual(p.c1_patient_key, PK_1)
        self.assertEqual(p.studies['hb'], 121, 'Existing nurse value must NEVER be overwritten without a tick')
        self.assertEqual(p.studies['inr'], 1.04)
        self.assertEqual(p.studies['creat'], 88.4)
        self.assertEqual(p.studies['creat_unit'], 'umol')
        self.assertIsNone(p.studies.get('glucose'))
        self.assertEqual(p.studies['labs_date'], older.isoformat())
        self.assertEqual(p.studies['c1_lab_sources']['inr']['source'], '1C')
        self.assertEqual(p.studies['c1_lab_sources']['inr']['date_short'], older.strftime('%d.%m'))

        # Audit log records exist in both PreopLabImport and Django LogEntry
        imp = PreopLabImport.objects.get(patient=p)
        self.assertEqual(imp.imported_by, self.nurse)
        self.assertIn('creat', imp.fields_imported)
        self.assertTrue(LogEntry.objects.filter(object_id=str(p.pk), change_message__icontains='1C ანალიზების იმპორტი').exists())

        # Now nurse explicitly ticks 'hb' -> overwrites 121 with 136 and records previous_value=121
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.get_json', new=base_fn):
            res2 = self.client.post(
                reverse('preop-c1-labs-apply', args=[p.pk]),
                data=json.dumps({'fields': ['hb'], 'patient_key': PK_1}),
                content_type='application/json',
            ).json()
            self.assertTrue(res2['ok'])
        p.refresh_from_db()
        self.assertEqual(p.studies['hb'], 136)
        latest_imp = PreopLabImport.objects.filter(patient=p).first()
        self.assertEqual(latest_imp.fields_imported['hb']['previous_value'], 121)

    def test_1c_down_graceful_message_and_page_renders_without_calling_1c(self):
        self._auth_session()
        # Registering a patient with personal_id saves person_id and renders patient page without calling 1C
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.get_json', side_effect=AssertionError('Page render must NEVER call 1C!')):
            reg = self.client.post(reverse('preop-nurse-register'), {
                'patient_name': 'ტესტ პაციენტი',
                'person_id': '01008011223',
                'op_subtype': 'cea_symp',
                'side': 'R',
                'sex': 'M',
                'age': '67',
            })
            self.assertEqual(reg.status_code, 302)
            p = PreopPatient.objects.get(patient_name='ტესტ პაციენტი')
            self.assertEqual(p.studies.get('person_id'), '01008011223')

            # Both classic and new nurse views render HTTP 200 with button & banner hook without touching 1C
            resp_old = self.client.get(reverse('preop-patient', args=[p.pk]) + '?tab=s1')
            self.assertEqual(resp_old.status_code, 200)
            self.assertContains(resp_old, 'ანალიზები 1C-დან')
            self.assertContains(resp_old, 'preop-c1-labs-banner')

            self.client.post(reverse('preop-ui-mode'), {'mode': 'new'})
            resp_new = self.client.get(reverse('preop-patient', args=[p.pk]))
            self.assertEqual(resp_new.status_code, 200)
            self.assertContains(resp_new, 'ანალიზები 1C-დან')

        # Async XHR endpoint returns calm Georgian message when 1C is down
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.get_json', new=self._mock_1c_get_json(down=True)):
            r_down = self.client.get(reverse('preop-c1-labs', args=[p.pk]))
            self.assertEqual(r_down.status_code, 200)
            data = r_down.json()
            self.assertFalse(data['ok'])
            self.assertTrue(data['unavailable'])
            self.assertEqual(data['message'], CALM_UNAVAILABLE_MSG)
