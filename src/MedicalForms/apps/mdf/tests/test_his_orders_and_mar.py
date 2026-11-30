"""Tests for Stage II-B Service/Lab (TerraLab) Orders, Barcode Requisition Print, and Inpatient MAR."""
from __future__ import annotations

import json
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.mdf.emr.orders_service import sync_service_order_to_1c
from apps.mdf.models import NivForm
from apps.mdf.models.emr_orders import EmrServiceOrder

PAT_GUID = '11111111-2222-3333-4444-555555555555'
CARD_GUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
ORD_GUID = '77777777-6666-5555-4444-333333333333'


class _FakeResp:
    def __init__(self, status: int, body: dict) -> None:
        self.status = status
        self._raw = json.dumps(body).encode('utf-8')

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


@override_settings(
    C1_ODATA_URL='http://127.0.0.1:9/md_angio_01/odata/standard.odata',
    C1_ODATA_USER='svc_test',
    C1_ODATA_PASSWORD='secret',
    C1_WRITE_ENABLED=False,
)
class HisOrdersAndMarTests(TestCase):
    def setUp(self) -> None:
        user_model = get_user_model()
        self.doctor = user_model.objects.create_user(username='dr_orders', password='pw', first_name='გიორგი')
        self.client.force_login(self.doctor)

    @patch('urllib.request.urlopen')
    def test_create_lab_order_generates_terralab_barcode_and_prints_sheet(self, mock_urlopen) -> None:
        mock_urlopen.side_effect = AssertionError('Zero network writes allowed when C1_WRITE_ENABLED=False!')
        payload = {
            'order_kind': 'lab',
            'cito': True,
            'send_to_terralab': True,
            'patient_name': 'მაისურაძე ლევან',
            'person_id': '01001011116',
            'card_number': '901/26',
            'c1_patient_key': PAT_GUID,
            'c1_card_key': CARD_GUID,
            'diagnosis_code': 'I70.2',
            'diagnosis_text': 'ათეროსკლეროზი',
            'items': [
                {'code': 'BL.6', 'name': 'სისხლის საერთო ანალიზი (CBC)', 'specimen': 'EDTA სისხლი'},
                {'code': 'BL.7.9', 'name': 'კრეატინინი სისხლში', 'specimen': 'შრატი'},
            ],
        }
        r = self.client.post(reverse('emr-order-create'), data=json.dumps(payload), content_type='application/json')
        self.assertEqual(r.status_code, 200)
        order_data = r.json()['order']
        self.assertTrue(order_data['barcode'].startswith('TL-'))
        self.assertEqual(order_data['sync_status'], 'queued')
        mock_urlopen.assert_not_called()

        # Print requisition + specimen tube labels
        r_print = self.client.get(order_data['print_url'])
        self.assertEqual(r_print.status_code, 200)
        html = r_print.content.decode('utf-8')
        self.assertIn(order_data['barcode'], html)
        self.assertIn('CITO! სასწრაფო', html)
        self.assertIn('EDTA სისხლი', html)

        # Update status
        r_st = self.client.post(
            reverse('emr-order-status', kwargs={'order_uuid': order_data['local_uuid']}),
            data=json.dumps({'status': 'completed'}),
            content_type='application/json',
        )
        self.assertEqual(r_st.status_code, 200)
        self.assertEqual(r_st.json()['order']['status'], 'completed')

    @override_settings(
        C1_WRITE_ENABLED=True,
        C1_WRITE_MODE='odata',
        C1_ODATA_URL='http://1c-test.local/md_angio_test/odata/standard.odata',
    )
    @patch('urllib.request.urlopen')
    def test_order_sync_odata_sends_terralab_flag(self, mock_urlopen) -> None:
        mock_urlopen.return_value = _FakeResp(201, {'Ref_Key': ORD_GUID})
        order = EmrServiceOrder.objects.create(
            order_kind='lab',
            cito=True,
            send_to_terralab=True,
            barcode='TL-261130-0001',
            patient_name='მაისურაძე ლევან',
            c1_patient_key=PAT_GUID,
            c1_card_key=CARD_GUID,
            items=[{'code': 'BL.6', 'name': 'CBC'}],
        )
        res = sync_service_order_to_1c(order, c1_username='u', c1_password='p')
        self.assertTrue(res['ok'])
        req = mock_urlopen.call_args[0][0]
        sent = json.loads(req.data.decode('utf-8'))
        self.assertTrue(sent['бит_ОтправлятьВТерру'])
        self.assertTrue(sent['МедицинскиеУслуги'][0]['ЦИТО'])
        order.refresh_from_db()
        self.assertEqual(order.c1_order_key, ORD_GUID)

    @patch('apps.mdf.emr.orders_service._fetch_c1_mar_items', return_value=[])
    def test_inpatient_mar_add_import_from_niv_administer_and_stop(self, _mock_c1_mar) -> None:
        NivForm.objects.create(
            title='დანიშნულება',
            patient_name='მაისურაძე ლევან',
            person_id='01001011116',
            m1='ენოქსაპარინი 0.4 მლ',
            n1='1x დღეში კანქვეშ',
            m2='ატორვასტატინი 40 მგ',
            n2='საღამოს',
        )
        r_imp = self.client.post(
            reverse('emr-mar-add'),
            data=json.dumps({'import_from_niv': True, 'person_id': '01001011116', 'patient_name': 'მაისურაძე ლევან'}),
            content_type='application/json',
        )
        self.assertEqual(r_imp.status_code, 200)
        self.assertEqual(r_imp.json()['imported_count'], 2)

        r_add = self.client.post(
            reverse('emr-mar-add'),
            data=json.dumps({
                'person_id': '01001011116',
                'patient_name': 'მაისურაძე ლევან',
                'drug_name': 'ცეფაზოლინი',
                'dose': '1.0 გ',
                'route': 'i/v',
                'frequency': '3x დღეში',
            }),
            content_type='application/json',
        )
        med_uuid = r_add.json()['med_uuid']

        # Record nurse administration & then stop medication
        r_adm = self.client.post(reverse('emr-mar-administer', kwargs={'med_uuid': med_uuid}), data='{}', content_type='application/json')
        self.assertEqual(r_adm.status_code, 200)
        self.assertEqual(len(r_adm.json()['administrations']), 1)

        r_stop = self.client.post(reverse('emr-mar-stop', kwargs={'med_uuid': med_uuid}), data='{}', content_type='application/json')
        self.assertEqual(r_stop.status_code, 200)

        r_list = self.client.get(reverse('emr-mar') + '?person_id=01001011116')
        meds = r_list.json()['medications']
        self.assertEqual(len(meds), 3)
        stopped = next(m for m in meds if m['local_uuid'] == med_uuid)
        self.assertEqual(stopped['status'], 'stopped')
