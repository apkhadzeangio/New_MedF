"""Tests for Stage II smart clinical autofill, 1C NCSP/phrases catalogs, and CDA XML lossless round-trip."""
from __future__ import annotations

import datetime
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.mdf.c1_cda_rich import decode_c1_document
from apps.mdf.emr.c1_catalogs import search_ncsp, search_ready_phrases
from apps.mdf.emr.cda_builder import build_clinical_document_1c_xml, encode_cda_base64_wrapper
from apps.mdf.models import BoardEntry, BoardPatient, Case, CaseProcedure, NivForm, PreopPatient
from apps.mdf.models.emr import EmrDocument

PAT_GUID = '11111111-2222-3333-4444-555555555555'
CARD_GUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'


@override_settings(
    C1_ODATA_URL='http://1c.example.local/md_angio_01/odata/standard.odata',
    C1_ODATA_USER='svc_test',
    C1_ODATA_PASSWORD='secret',
)
class EmrAutofillAndCdaRoundTripTests(TestCase):
    def setUp(self) -> None:
        user_model = get_user_model()
        self.doctor = user_model.objects.create_user(username='dr_autofill', password='pw')
        self.client.force_login(self.doctor)

    def test_cda_builder_roundtrip_with_c1_cda_rich(self) -> None:
        doc = EmrDocument.objects.create(
            doc_type='operative_report',
            patient_name='სატესტო პაციენტი',
            person_id='01001011116',
            birth_date='1970-05-20',
            card_number='552/26',
            department_name='სისხლძარღვთა ქირურგია',
            attending_doctor_name='რ. აფხაძე',
            title='ოპერაციის ოქმი — CEA',
            icd10_codes=[{'code': 'I65.2', 'name': 'საძილე არტერიის სტენოზი', 'role': 'ძირითადი'}],
            ncsp_codes=[{'code': 'PAF20', 'name': 'კაროტიდული ენდარტერექტომია'}],
            structured_data={
                'operation_name': 'მარჯვენა შიგნითა საძილე არტერიის ევერსიული ენდარტერექტომია',
                'anesthesia': 'ზოგადი (ენდოტრაქეული)',
                'description': 'გამოიყო საერთო, შიგნითა და გარეთა საძილე არტერიები.\nშესრულდა ევერსიული ენდარტერექტომია გართულების გარეშე.',
                'complications': 'გართულების გარეშე',
            },
        )
        xml_str = build_clinical_document_1c_xml(doc)
        b64 = encode_cda_base64_wrapper(xml_str)
        decoded = decode_c1_document(b64_data=b64)

        self.assertTrue(decoded['ok'])
        self.assertIn('ClinicalDocument1C', decoded['format'])
        parsed = decoded['parsed_xml']
        self.assertIsNotNone(parsed)
        self.assertTrue(parsed['unwrapped_string'])
        self.assertIn('ევერსიული ენდარტერექტომია', parsed['plain_text'])
        self.assertIn('I65.2', parsed['plain_text'])
        self.assertIn('PAF20', parsed['plain_text'])
        self.assertTrue(len(parsed['clean_blocks']) >= 6)
        self.assertIn('<table class="c1-sheet-table">', parsed['sheet_html'])
        prop_names = {p['name'] for p in parsed['full_1c_data']}
        self.assertIn('ramaz_doc_uuid', prop_names)
        self.assertIn('operation_name', prop_names)

    @patch('apps.mdf.emr.autofill.fetch_patient_lab_dynamics')
    @patch('apps.mdf.emr.autofill.emr_get_form066_detail')
    @patch('apps.mdf.emr.autofill.emr_get_patient_overview')
    def test_smart_autofill_combines_1c_and_local_modules(self, mock_ov, mock_066, mock_labs) -> None:
        mock_ov.return_value = {
            'patient': {'name': 'კვარაცხელია დავით', 'person_id': '01001011116', 'address': 'თბილისი, ვაჟა-ფშაველას 10'},
            'hospitalizations': [{'date': '2026-11-25T09:30:00', 'diagnosis': 'I70.2 ათეროსკლეროზი', 'complaints': 'ტკივილი სიარულისას 50 მ-ზე'}],
            'discharges': [{'date': '2026-11-30T12:00:00', 'diagnosis': 'I70.2'}],
            'forms_066': [{'ref_key': '77777777-2222-3333-4444-555555555555'}],
        }
        mock_066.return_value = {
            'document': {
                'ДатаПоступления': '2026-11-25T09:30:00',
                'ДатаВыписки': '2026-11-30T12:00:00',
                'Адрес': 'თბილისი, ვაჟა-ფშაველას 10',
                'бит_КлиническийДиагноз': 'ქვემო კიდურების არტერიების ათეროსკლეროზი I70.2',
                'бит_Жалобы': 'გარდამავალი კოჭლობა 50 მ-ზე',
            },
            'icd_map': {},
            'surgeries': [],
        }
        mock_labs.return_value = {
            'panels': [{
                'id': 'all',
                'columns': [{'date_short': '29.11'}],
                'rows': [
                    {'name': 'ჰემოგლობინი', 'unit': 'g/dL', 'cells': [{'value': '13.8'}]},
                    {'name': 'კრეატინინი', 'unit': 'µmol/L', 'cells': [{'value': '88'}]},
                ],
            }],
        }

        PreopPatient.objects.create(
            patient_name='კვარაცხელია დავით',
            c1_patient_key=PAT_GUID,
            questionnaire={'person_id': '01001011116'},
            studies={'bp_sys': 130, 'bp_dia': 80, 'hr': 72, 'spo2': 98},
        )
        case = Case.objects.create(
            patient_name='კვარაცხელია დავით',
            comorbidities='შაქრიანი დიაბეტი ტიპი 2, არტერიული ჰიპერტენზია',
            past_history='2022 კორონარული სტენტირება',
            findings='დუპლექსით SFA ოკლუზია 8 სმ',
        )
        CaseProcedure.objects.create(
            case=case,
            side='R',
            performed_on=datetime.date(2026, 11, 26),
            devices=[{'kind': 'სტენტი', 'segment': 'SFA', 'size': '6x100 მმ'}],
            note='აღდგა მაგისტრალური ნაკადი',
        )
        bp = BoardPatient.objects.create(name='კვარაცხელია დავით', diagnosis='I70.2')
        BoardEntry.objects.create(patient=bp, kind='status', text='პოსტოპერაციული პერიოდი გართულების გარეშე, კიდური თბილია.')
        NivForm.objects.create(
            title='გაწერის დანიშნულება',
            patient_name='კვარაცხელია დავით',
            person_id='01001011116',
            m1='კლოპიდოგრელი 75 მგ',
            n1='1 ტაბ. დღეში 1-ჯერ',
        )

        resp = self.client.get(
            reverse('emr-autofill') + f'?doc_type=form_100&patient_key={PAT_GUID}&card_key={CARD_GUID}&person_id=01001011116',
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        flds = body['fields']
        self.assertIn('I70.2', flds['final_diagnosis'])
        self.assertIn('შაქრიანი დიაბეტი', flds['final_diagnosis'])
        self.assertIn('ჰემოგლობინი: 13.8 g/dL', flds['diagnostic_studies'])
        self.assertIn('კლოპიდოგრელი 75 მგ', flds['recommendations'])
        self.assertIn('ენდოვასკულური ინტერვენცია', flds['treatment_performed'])
        self.assertIn('Pre-op ბარათი', body['sources'])

    def test_ncsp_and_ready_phrases_catalog_search(self) -> None:
        fake_client = MagicMock()
        fake_client.base_url = 'http://mock-1c-catalog'
        fake_client.get_json.side_effect = [
            {'value': [
                {'Ref_Key': '10000000-0000-0000-0000-000000000001', 'Code': 'PAF20', 'Description': 'ბარძაყის არტერიის ანგიოპლასტიკა'},
                {'Ref_Key': '10000000-0000-0000-0000-000000000002', 'Code': 'JKA10', 'Description': 'ქოლეცისტექტომია'},
            ]},
            {'value': [
                {'Ref_Key': '20000000-0000-0000-0000-000000000001', 'Description': 'პულსაცია აღდგენილია', 'Тело': 'დისტალურ არტერიებზე პულსაცია მკაფიოა.'},
            ]},
        ]
        ncsp_res = search_ncsp(fake_client, 'PAF')
        self.assertEqual(len(ncsp_res), 1)
        self.assertEqual(ncsp_res[0]['code'], 'PAF20')

        phr_res = search_ready_phrases(fake_client, query='პულსაცია')
        self.assertEqual(len(phr_res), 1)
        self.assertIn('მკაფიოა', phr_res[0]['body'])
