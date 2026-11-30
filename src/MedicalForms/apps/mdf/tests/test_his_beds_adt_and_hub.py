"""Tests for Stage III & IV Patient Registry, Visual Bed Map, ADT Movements, Operations Log, Outpatient & EHR Hub."""
from __future__ import annotations

import json
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.mdf.models.emr import EmrDocument


@override_settings(
    C1_ODATA_URL='http://127.0.0.1:9/md_angio_01/odata/standard.odata',
    C1_ODATA_USER='svc_test',
    C1_ODATA_PASSWORD='secret',
    C1_WRITE_ENABLED=False,
)
class HisBedsAdtOutpatientAndEhrHubTests(TestCase):
    def setUp(self) -> None:
        user_model = get_user_model()
        self.user = user_model.objects.create_user(username='dr_his', password='pw', first_name='თორნიკე')
        self.client.force_login(self.user)

    @patch('apps.mdf.emr.beds_service.emr_search_patients', return_value=[])
    def test_standalone_patient_registration_deduplication_and_overview(self, _mock_c1_srch) -> None:
        r1 = self.client.post(
            reverse('emr-patient-register'),
            data=json.dumps({
                'person_id': '01009998887',
                'patient_name': 'ახალაძე ნინო',
                'birth_date': '1980-08-15',
                'gender': 'მდედრ.',
                'phone': '599112233',
            }),
            content_type='application/json',
        )
        self.assertEqual(r1.status_code, 200)
        d1 = r1.json()
        self.assertTrue(d1['patient_key'].startswith('local-pat:'))
        self.assertTrue(d1['card_number'].startswith('HIS-'))

        # Re-registering same 11-digit personal ID updates existing record instead of duplicating
        r2 = self.client.post(
            reverse('emr-patient-register'),
            data=json.dumps({
                'person_id': '01009998887',
                'patient_name': 'ახალაძე ნინო',
                'phone': '599000111',
            }),
            content_type='application/json',
        )
        self.assertEqual(r2.json()['local_uuid'], d1['local_uuid'])

        # Standalone local patient EMR works 100% without 1C
        ov = self.client.get(reverse('emr-local-patient', kwargs={'reg_uuid': d1['local_uuid']})).json()
        self.assertTrue(ov['is_standalone_local'])
        self.assertEqual(ov['patient']['phone'], '599000111')

        # Global search finds local patient
        srch = self.client.get(reverse('c1-emr-patients') + '?q=01009998887').json()
        self.assertEqual(len(srch['items']), 1)
        self.assertEqual(srch['items'][0]['patient_name'], 'ახალაძე ნინო')

    @patch('apps.mdf.emr.beds_service.emr_departments_list', return_value=[])
    @patch('apps.mdf.emr.beds_service._load_c1_wards_and_beds', return_value=([], {}))
    @patch('apps.mdf.emr.beds_service.emr_get_inpatients', return_value={'items': []})
    @patch('apps.mdf.c1_emr_views.emr_get_inpatients', return_value={'items': [], 'count': 0})
    def test_adt_admission_transfer_and_discharge_lifecycle(self, _m1, _m2, _m3, _m4) -> None:
        # 1. Admit patient into Ward 02
        self.client.post(
            reverse('emr-adt-record'),
            data=json.dumps({
                'movement_type': 'admission',
                'person_id': '01005554443',
                'patient_name': 'გელაშვილი ზურაბ',
                'card_number': 'HIS-0005/26',
                'department_name': 'სისხლძარღვთა ქირურგია',
                'ward_name': 'პალატა 02',
                'attending_doctor_name': 'რ. აფხაძე',
            }),
            content_type='application/json',
        )
        beds1 = self.client.get(reverse('emr-beds')).json()
        self.assertEqual(beds1['summary']['occupied_beds'], 1)

        inp = self.client.get(reverse('c1-emr-inpatients')).json()
        self.assertEqual(inp['count'], 1)
        self.assertEqual(inp['items'][0]['ward_name'], 'პალატა 02')

        # 2. Transfer patient to Ward 06 -> still 1 active stay, not 2!
        self.client.post(
            reverse('emr-adt-record'),
            data=json.dumps({
                'movement_type': 'transfer',
                'person_id': '01005554443',
                'patient_name': 'გელაშვილი ზურაბ',
                'ward_name': 'პალატა 06',
            }),
            content_type='application/json',
        )
        beds2 = self.client.get(reverse('emr-beds')).json()
        self.assertEqual(beds2['summary']['occupied_beds'], 1)
        self.assertEqual(beds2['wards'][0]['ward_name'], 'პალატა 06')

        # 3. Discharge patient -> occupied_beds drops to 0
        self.client.post(
            reverse('emr-adt-record'),
            data=json.dumps({
                'movement_type': 'discharge',
                'person_id': '01005554443',
                'patient_name': 'გელაშვილი ზურაბ',
                'discharge_outcome': 'გაუმჯობესებით',
            }),
            content_type='application/json',
        )
        beds3 = self.client.get(reverse('emr-beds')).json()
        self.assertEqual(beds3['summary']['occupied_beds'], 0)

    @patch('apps.mdf.emr.operations_service._fetch_c1_operations', return_value=[])
    @patch('apps.mdf.emr.operations_service._fetch_c1_moh_exchange_log', return_value=[])
    def test_operations_journal_outpatient_queue_and_ehr_hub(self, _m_moh, _m_ops) -> None:
        # Operative report appears in Operations Journal
        EmrDocument.objects.create(
            doc_type=EmrDocument.DocType.OPERATIVE_REPORT,
            status=EmrDocument.Status.SIGNED,
            patient_name='ბერიძე კახა',
            person_id='01001112223',
            title='CEA ოქმი',
            ncsp_codes=[{'code': 'PAF20', 'name': 'CEA'}],
            structured_data={'operation_name': 'კაროტიდული ენდარტერექტომია', 'surgeon': 'რ. აფხაძე'},
        )
        ops = self.client.get(reverse('emr-operations') + '?q=PAF20').json()
        self.assertEqual(ops['total'], 1)
        self.assertIn('კაროტიდული', ops['items'][0]['operation_name'])

        # Outpatient visit schedule & status transition
        r_opv = self.client.post(
            reverse('emr-outpatient-save'),
            data=json.dumps({
                'scheduled_at': '2026-11-30T14:30',
                'patient_name': 'ჭანტურია ანა',
                'person_id': '01003334445',
                'visit_kind': 'დუპლექს-სკანირება (დოპლერი)',
            }),
            content_type='application/json',
        )
        v_uuid = r_opv.json()['uuid']
        self.client.post(
            reverse('emr-outpatient-save'),
            data=json.dumps({'uuid': v_uuid, 'status': 'completed'}),
            content_type='application/json',
        )
        q_res = self.client.get(reverse('emr-outpatient') + '?date=2026-11-30').json()
        local_v = next(x for x in q_res['items'] if x['uuid'] == v_uuid)
        self.assertEqual(local_v['status'], 'completed')

        # MoH EHR completeness validator catches missing fields vs ready Form 066/u
        EmrDocument.objects.create(
            doc_type=EmrDocument.DocType.FORM_066,
            status=EmrDocument.Status.SIGNED,
            patient_name='არასრული პაციენტი',
            person_id='',
            icd10_codes=[],
            structured_data={},
        )
        EmrDocument.objects.create(
            doc_type=EmrDocument.DocType.FORM_066,
            status=EmrDocument.Status.SIGNED,
            patient_name='სრული პაციენტი',
            person_id='01007778889',
            icd10_codes=[{'code': 'I70.2', 'name': 'ათეროსკლეროზი'}],
            structured_data={'admission_date': '25.11.2026', 'clinical_final_diagnosis': 'I70.2'},
        )
        hub = self.client.get(reverse('emr-ehr-hub')).json()
        by_name = {x['patient_name']: x for x in hub['ehr_audit']}
        self.assertFalse(by_name['არასრული პაციენტი']['ready_for_moh'])
        self.assertTrue(len(by_name['არასრული პაციენტი']['issues']) >= 2)
        self.assertTrue(by_name['სრული პაციენტი']['ready_for_moh'])

        # Batch outbox sync safely queues while C1_WRITE_ENABLED=False
        batch = self.client.post(reverse('emr-ehr-sync-batch'), data='{}', content_type='application/json').json()
        self.assertFalse(batch['write_enabled'])
        self.assertGreaterEqual(batch['queued'], 1)
