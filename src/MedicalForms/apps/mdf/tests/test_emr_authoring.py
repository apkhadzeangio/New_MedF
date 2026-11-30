"""Tests for Stage II EMR document authoring, signing lock, revision history, A4 print, and unified tree."""
from __future__ import annotations

import json
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.mdf.models.emr import EmrDocument

PAT_GUID = '11111111-2222-3333-4444-555555555555'
CARD_GUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
SYNCED_MEDDOC_GUID = '99999999-8888-7777-6666-555555555555'


@override_settings(
    C1_ODATA_URL='http://1c.example.local/md_angio_01/odata/standard.odata',
    C1_ODATA_USER='svc_test',
    C1_ODATA_PASSWORD='secret',
    C1_WRITE_ENABLED=False,
)
class EmrAuthoringWorkflowTests(TestCase):
    def setUp(self) -> None:
        user_model = get_user_model()
        self.doctor = user_model.objects.create_user(
            username='dr_vascular', password='pw', first_name='რამაზ', last_name='აფხაძე',
        )
        self.client.force_login(self.doctor)

    def test_unauthenticated_requests_are_blocked(self) -> None:
        self.client.logout()
        r1 = self.client.get(reverse('emr-schemas'))
        self.assertEqual(r1.status_code, 302)
        r2 = self.client.post(reverse('emr-doc-save'), data='{}', content_type='application/json')
        self.assertEqual(r2.status_code, 302)

    def test_draft_save_sign_lock_and_reopen_revisions(self) -> None:
        payload = {
            'doc_type': 'form_100',
            'patient_name': 'ტესტაშვილი გიორგი',
            'person_id': '01001011116',
            'birth_date': '1965-04-12',
            'card_number': '1042/26',
            'c1_patient_key': PAT_GUID,
            'c1_card_key': CARD_GUID,
            'department_name': 'სისხლძარღვთა ქირურგია',
            'icd10_codes': [{'code': 'I70.2', 'name': 'კიდურების არტერიების ათეროსკლეროზი', 'role': 'ძირითადი'}],
            'ncsp_codes': [{'code': 'PAF20', 'name': 'ბარძაყის არტერიის ანგიოპლასტიკა'}],
            'structured_data': {
                'final_diagnosis': 'ქვემო კიდურების მაგისტრალური არტერიების ათეროსკლეროზი (I70.2)',
                'treatment_performed': 'SFA ბალონური ანგიოპლასტიკა და სტენტირება',
                'recommendations': 'ასპირინი 100 მგ, კლოპიდოგრელი 75 მგ, ატორვასტატინი 40 მგ',
            },
        }
        r_save = self.client.post(reverse('emr-doc-save'), data=json.dumps(payload), content_type='application/json')
        self.assertEqual(r_save.status_code, 200)
        doc_json = r_save.json()['document']
        doc_uuid = doc_json['local_uuid']
        self.assertEqual(doc_json['status'], 'draft')
        self.assertEqual(doc_json['revision_number'], 1)

        # Sign document -> locked & queued locally because C1_WRITE_ENABLED=False
        r_sign = self.client.post(
            reverse('emr-doc-sign', kwargs={'doc_uuid': doc_uuid}),
            data=json.dumps({'sync_to_1c': True}),
            content_type='application/json',
        )
        self.assertEqual(r_sign.status_code, 200)
        signed_json = r_sign.json()['document']
        self.assertEqual(signed_json['status'], 'signed')
        self.assertEqual(signed_json['sync_status'], 'queued')

        # Attempting to overwrite a signed document directly must return HTTP 409
        payload['uuid'] = doc_uuid
        payload['structured_data']['recommendations'] = 'უკანონო გადაწერა'
        r_conflict = self.client.post(reverse('emr-doc-save'), data=json.dumps(payload), content_type='application/json')
        self.assertEqual(r_conflict.status_code, 409)

        # Reopening creates revision v2 while preserving audit trail
        r_reopen = self.client.post(
            reverse('emr-doc-reopen', kwargs={'doc_uuid': doc_uuid}),
            data=json.dumps({'reason': 'დამატებითი რეკომენდაციის ჩამატება'}),
            content_type='application/json',
        )
        self.assertEqual(r_reopen.status_code, 200)
        reopened = r_reopen.json()['document']
        self.assertEqual(reopened['status'], 'draft')
        self.assertEqual(reopened['revision_number'], 2)
        self.assertGreaterEqual(len(reopened['revisions']), 3)

        # Saving v2 now succeeds
        payload['structured_data']['recommendations'] = 'განახლებული რეკომენდაცია v2'
        r_save_v2 = self.client.post(reverse('emr-doc-save'), data=json.dumps(payload), content_type='application/json')
        self.assertEqual(r_save_v2.status_code, 200)
        self.assertIn('განახლებული რეკომენდაცია v2', r_save_v2.json()['document']['plain_text'])

    def test_print_view_renders_all_doc_types(self) -> None:
        for dtype, marker in (
            ('form_100', 'ფორმა № IV-100/ა'),
            ('operative_report', 'ოპერაციის / ენდოვასკულური ჩარევის ოქმი'),
            ('daily_note', 'მკურნალი ექიმის დღიური'),
            ('epicrisis', 'გაწერის ეპიკრიზი'),
            ('form_066', 'ფორმა № 066/უ'),
        ):
            doc = EmrDocument.objects.create(
                doc_type=dtype,
                patient_name='პაციენტი სატესტო',
                person_id='01001011116',
                title=marker,
                icd10_codes=[{'code': 'I71.4', 'name': 'მუცლის აორტის ანევრიზმა', 'role': 'ძირითადი'}],
                ncsp_codes=[{'code': 'PDG10', 'name': 'აორტის პროთეზირება'}],
                structured_data={'description': 'სატესტო ტექსტი', 'final_diagnosis': 'I71.4'},
                author=self.doctor,
            )
            resp = self.client.get(reverse('emr-doc-print', kwargs={'doc_uuid': doc.uuid}))
            self.assertEqual(resp.status_code, 200)
            html = resp.content.decode('utf-8')
            self.assertIn(marker, html)
            self.assertIn('პაციენტი სატესტო', html)
            self.assertIn('I71.4', html)

    @patch('apps.mdf.c1_emr_views.emr_get_patient_overview')
    def test_patient_overview_merges_local_and_1c_docs_without_duplicate(self, mock_ov) -> None:
        mock_ov.return_value = {
            'patient': {'ref_key': PAT_GUID, 'name': 'ტესტაშვილი გიორგი', 'person_id': '01001011116'},
            'cards': [{'ref_key': CARD_GUID, 'number': '1042/26'}],
            'active_card_key': CARD_GUID,
            'medical_documents': [
                {'ref_key': SYNCED_MEDDOC_GUID, 'template_name': 'უკვე სინქრონიზებული', 'date': '2026-11-28T10:00:00'},
                {'ref_key': '22222222-3333-4444-5555-666666666666', 'template_name': 'ძველი 1C ჩანაწერი', 'date': '2026-11-25T09:00:00'},
            ],
            'forms_066': [],
            'hospitalizations': [],
            'discharges': [],
        }
        EmrDocument.objects.create(
            doc_type='daily_note',
            patient_name='ტესტაშვილი გიორგი',
            person_id='01001011116',
            c1_patient_key=PAT_GUID,
            c1_card_key=CARD_GUID,
            c1_meddoc_key=SYNCED_MEDDOC_GUID,
            title='უკვე სინქრონიზებული',
            sync_status=EmrDocument.SyncStatus.SYNCED,
        )
        EmrDocument.objects.create(
            doc_type='form_100',
            patient_name='ტესტაშვილი გიორგი',
            person_id='01001011116',
            c1_patient_key=PAT_GUID,
            c1_card_key=CARD_GUID,
            title='ახალი ლოკალური ფორმა 100',
        )

        resp = self.client.get(reverse('c1-emr-patient') + f'?patient_key={PAT_GUID}&card_key={CARD_GUID}')
        self.assertEqual(resp.status_code, 200)
        docs = resp.json()['medical_documents']
        # 2 local + 1 non-duplicate 1C = 3 total (SYNCED_MEDDOC_GUID deduplicated!)
        self.assertEqual(len(docs), 3)
        titles = [d['template_name'] for d in docs]
        self.assertIn('ახალი ლოკალური ფორმა 100', titles)
        self.assertIn('ძველი 1C ჩანაწერი', titles)
