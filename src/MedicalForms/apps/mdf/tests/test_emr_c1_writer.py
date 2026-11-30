"""Tests for the gated Stage II `c1_writer` adapter (OFF safety gate, HTTP-service mode, and OData mode)."""
from __future__ import annotations

import io
import json
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from apps.mdf.emr.c1_writer import sync_emr_document_to_1c
from apps.mdf.models.emr import EmrDocument, EmrSyncLog

PAT_GUID = '11111111-2222-3333-4444-555555555555'
CARD_GUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
NEW_CDA_GUID = 'cccccccc-1111-2222-3333-444444444444'
NEW_DOC_GUID = 'dddddddd-1111-2222-3333-444444444444'


class _FakeHttpResponse:
    def __init__(self, status: int, body: dict) -> None:
        self.status = status
        self._raw = json.dumps(body).encode('utf-8')

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class EmrC1WriterSafetyAndSyncTests(TestCase):
    def setUp(self) -> None:
        user_model = get_user_model()
        self.doctor = user_model.objects.create_user(username='dr_sync', password='pw')
        self.doc = EmrDocument.objects.create(
            doc_type='daily_note',
            status=EmrDocument.Status.SIGNED,
            patient_name='სატესტო პაციენტი',
            person_id='01001011116',
            c1_patient_key=PAT_GUID,
            c1_card_key=CARD_GUID,
            title='მკურნალი ექიმის დღიური',
            structured_data={'complaints': 'ჩივილების გარეშე', 'plan': 'მეთვალყურეობა'},
            author=self.doctor,
            signed_by=self.doctor,
        )

    @override_settings(C1_WRITE_ENABLED=False, C1_WRITE_MODE='http_service')
    @patch('urllib.request.urlopen')
    def test_write_disabled_makes_zero_network_calls(self, mock_urlopen) -> None:
        mock_urlopen.side_effect = AssertionError('urlopen must NEVER be called when C1_WRITE_ENABLED=False!')
        res = sync_emr_document_to_1c(self.doc, user=self.doctor)

        self.assertFalse(res['ok'])
        self.assertTrue(res['queued'])
        mock_urlopen.assert_not_called()
        self.doc.refresh_from_db()
        self.assertEqual(self.doc.sync_status, EmrDocument.SyncStatus.QUEUED)
        log = EmrSyncLog.objects.get(document=self.doc)
        self.assertEqual(log.mode, 'off')
        self.assertNotIn('სატესტო პაციენტი', log.detail)

    @override_settings(
        C1_WRITE_ENABLED=True,
        C1_WRITE_MODE='http_service',
        C1_HTTP_SERVICE_URL='http://1c-test.local/md_angio_test/hs/medf/v1/meddoc',
        C1_ODATA_USER='svc_writer',
        C1_ODATA_PASSWORD='pw',
    )
    @patch('urllib.request.urlopen')
    def test_http_service_mode_syncs_and_records_keys(self, mock_urlopen) -> None:
        mock_urlopen.return_value = _FakeHttpResponse(200, {
            'ok': True,
            'meddoc_key': NEW_DOC_GUID,
            'cda_key': NEW_CDA_GUID,
        })
        res = sync_emr_document_to_1c(self.doc, user=self.doctor)

        self.assertTrue(res['ok'])
        self.assertEqual(mock_urlopen.call_count, 1)
        req = mock_urlopen.call_args[0][0]
        sent = json.loads(req.data.decode('utf-8'))
        self.assertEqual(sent['patient_key'], PAT_GUID)
        self.assertEqual(sent['status'], 'Готов')
        self.assertIn('<ClinicalDocument1C', sent['cda_xml'])

        self.doc.refresh_from_db()
        self.assertEqual(self.doc.sync_status, EmrDocument.SyncStatus.SYNCED)
        self.assertEqual(self.doc.c1_meddoc_key, NEW_DOC_GUID)
        self.assertEqual(self.doc.c1_cda_key, NEW_CDA_GUID)

    @override_settings(
        C1_WRITE_ENABLED=True,
        C1_WRITE_MODE='odata',
        C1_ODATA_URL='http://1c-test.local/md_angio_test/odata/standard.odata',
        C1_ODATA_USER='svc_writer',
        C1_ODATA_PASSWORD='pw',
    )
    @patch('urllib.request.urlopen')
    def test_odata_mode_posts_cda_meddoc_and_status_register(self, mock_urlopen) -> None:
        mock_urlopen.side_effect = [
            _FakeHttpResponse(201, {'Ref_Key': NEW_CDA_GUID}),
            _FakeHttpResponse(201, {'Ref_Key': NEW_DOC_GUID}),
            _FakeHttpResponse(201, {}),
        ]
        res = sync_emr_document_to_1c(self.doc, user=self.doctor)

        self.assertTrue(res['ok'])
        self.assertEqual(mock_urlopen.call_count, 3)
        self.doc.refresh_from_db()
        self.assertEqual(self.doc.sync_status, EmrDocument.SyncStatus.SYNCED)
        self.assertEqual(self.doc.c1_cda_key, NEW_CDA_GUID)
        self.assertEqual(self.doc.c1_meddoc_key, NEW_DOC_GUID)
