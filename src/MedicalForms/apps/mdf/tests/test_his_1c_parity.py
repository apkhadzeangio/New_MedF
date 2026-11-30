"""Tests for full Bokhua 1C parity: 13 specialty templates, post comments, vitals, exec control, batch print & stats."""
from __future__ import annotations

import json
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.mdf.models import PreopPatient
from apps.mdf.models.emr_hospital import EmrAdmissionMovement
from apps.mdf.models.emr_orders import EmrServiceOrder

PAT_GUID = '11111111-2222-3333-4444-555555555555'
CARD_GUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'


@override_settings(
    C1_ODATA_URL='http://127.0.0.1:9/md_angio_01/odata/standard.odata',
    C1_ODATA_USER='svc_test',
    C1_ODATA_PASSWORD='secret',
    C1_WRITE_ENABLED=False,
)
class Bokhua1CFullParityTests(TestCase):
    def setUp(self) -> None:
        user_model = get_user_model()
        self.doctor = user_model.objects.create_user(username='dr_parity', password='pw', first_name='თორნიკე')
        self.client.force_login(self.doctor)

    def test_all_specialty_clinical_templates_author_and_batch_print(self) -> None:
        schemas = self.client.get(reverse('emr-schemas')).json()['schemas']
        doc_types = {s['doc_type'] for s in schemas}
        for expected in (
            'admission_exam',
            'cathlab_report',
            'surgical_brigade',
            'anesthesia_record',
            'manipulation_report',
            'transfusion_protocol',
            'histopathology_referral',
        ):
            self.assertIn(expected, doc_types)

        created_keys: list[str] = []
        for dtype, title, field_k, field_v in (
            ('cathlab_report', 'კათლაბის ოქმი #1', 'devices_used', 'SFA Stent 6x100mm'),
            ('surgical_brigade', 'საოპერაციო ბრიგადა #1', 'surgeon', 'რ. აფხაძე'),
            ('anesthesia_record', 'გაუტკივარების ოქმი #1', 'asa_class', 'ASA III'),
            ('transfusion_protocol', 'ერითრომასის გადასხმა', 'recipient_group', 'A(II) Rh+'),
            ('histopathology_referral', 'ბიოფსიის მიმართვა', 'specimen_material', 'საძილე არტერიის ფოლაქი'),
        ):
            r = self.client.post(
                reverse('emr-doc-save'),
                data=json.dumps({
                    'doc_type': dtype,
                    'title': title,
                    'patient_name': 'ნადირაძე გიორგი',
                    'person_id': '01001011116',
                    'card_number': '3947/26',
                    'icd10_codes': [{'code': 'I70.2', 'name': 'ათეროსკლეროზი'}],
                    'ncsp_codes': [{'code': 'PAF20', 'name': 'ანგიოპლასტიკა'}],
                    'structured_data': {field_k: field_v},
                }),
                content_type='application/json',
            )
            self.assertEqual(r.status_code, 200)
            created_keys.append(r.json()['document']['ref_key'])

        # Batch Print (`დოკუმენტების ბეჭდვა`) renders all 5 selected documents together
        b_resp = self.client.get(reverse('emr-batch-print') + '?keys=' + ','.join(created_keys))
        self.assertEqual(b_resp.status_code, 200)
        b_html = b_resp.content.decode('utf-8')
        self.assertIn('SFA Stent 6x100mm', b_html)
        self.assertIn('საოპერაციო ბრიგადა #1', b_html)
        self.assertIn('საძილე არტერიის ფოლაქი', b_html)

    @patch('apps.mdf.c1_emr_views.emr_get_inpatients')
    def test_inpatient_post_inline_comments_persist(self, mock_inp) -> None:
        mock_inp.return_value = {
            'count': 1,
            'items': [{
                'patient_key': PAT_GUID,
                'card_key': CARD_GUID,
                'patient_name': 'მინდიაშვილი ვაჟა',
                'card_number': '4039/26',
                'ward_name': 'პალატა 02',
                'department_name': 'ანგიოლოგია',
            }],
        }
        r_save = self.client.post(
            reverse('emr-post-comment'),
            data=json.dumps({
                'patient_ref': CARD_GUID,
                'patient_name': 'მინდიაშვილი ვაჟა',
                'comment': 'დილით უზმოდ კტ-ანგიოგრაფია',
            }),
            content_type='application/json',
        )
        self.assertEqual(r_save.status_code, 200)

        r_post = self.client.get(reverse('c1-emr-inpatients')).json()
        self.assertEqual(r_post['items'][0]['post_comment'], 'დილით უზმოდ კტ-ანგიოგრაფია')

    def test_vitals_flowsheet_fever_flag_and_preop_merge(self) -> None:
        PreopPatient.objects.create(
            patient_name='ნადირაძე გიორგი',
            c1_patient_key=PAT_GUID,
            questionnaire={'person_id': '01001011116'},
            studies={'bp_sys': 135, 'bp_dia': 85, 'hr': 76, 'spo2': 97},
        )
        r_add = self.client.post(
            reverse('emr-vitals-add'),
            data=json.dumps({
                'patient_name': 'ნადირაძე გიორგი',
                'person_id': '01001011116',
                'c1_patient_key': PAT_GUID,
                'bp_sys': '125',
                'bp_dia': '80',
                'hr': '88',
                'spo2': '98',
                'temp_c': '38.1',
                'diuresis_ml': '1400',
                'note': 'სუბფებრილიტეტი',
            }),
            content_type='application/json',
        )
        self.assertEqual(r_add.status_code, 200)

        vit = self.client.get(reverse('emr-vitals') + f'?patient_key={PAT_GUID}&person_id=01001011116').json()
        self.assertEqual(len(vit['items']), 2)
        ward_row = vit['items'][0]
        self.assertEqual(ward_row['bp'], '125/80')
        self.assertTrue(ward_row['fever'])

    def test_execution_control_and_hospital_statistics_with_csv_export(self) -> None:
        EmrAdmissionMovement.objects.create(
            movement_type='admission',
            person_id='01001011116',
            patient_name='ნადირაძე გიორგი',
            financing_source='საყოველთაო ჯანდაცვა',
        )
        EmrServiceOrder.objects.create(
            order_kind='lab',
            cito=True,
            barcode='TL-261130-0099',
            patient_name='ნადირაძე გიორგი',
            person_id='01001011116',
            items=[{'code': 'CG.7', 'name': 'კოაგულოგრამა'}],
        )

        ex = self.client.get(reverse('emr-exec-control') + '?status=pending&cito=1').json()
        self.assertEqual(ex['total'], 1)
        self.assertEqual(ex['items'][0]['barcode'], 'TL-261130-0099')

        stats = self.client.get(reverse('emr-statistics') + '?days=30').json()
        self.assertEqual(stats['kpis']['admissions'], 1)
        self.assertEqual(stats['kpis']['orders_total'], 1)

        csv_resp = self.client.get(reverse('emr-statistics-csv') + '?days=30')
        self.assertEqual(csv_resp.status_code, 200)
        self.assertIn('text/csv', csv_resp['Content-Type'])
        self.assertIn('admissions', csv_resp.content.decode('utf-8-sig'))
