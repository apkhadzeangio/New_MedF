"""Tests for 1C connectivity resilience: reachability probe, offline HIS mode, and LAN bridge."""
from __future__ import annotations

import importlib.util
import json
import pathlib
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from django.conf import settings
from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse

from ..c1_client import seal_creds
from ..models import BoardPatient, EmrAdmissionMovement, PreopLabImport, PreopPatient

DEAD_C1_URL = 'http://127.0.0.1:9/md_angio_01/odata/standard.odata'
PAT_GUID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'


class _MockOData401Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        auth = self.headers.get('Authorization', '')
        if not auth:
            self.send_response(401)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        payload = {'value': [{'Ref_Key': '33333333-3333-3333-3333-333333333333', 'Description': 'ანგიოქირურგია', 'Code': 'I71.4', 'Актуальность': True}]}
        raw = json.dumps(payload).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class C1OfflineResilienceTests(TestCase):
    def setUp(self):
        cache.clear()
        self.doc = User.objects.create_user('doc_resilience', password='pw', first_name='რამაზ', last_name='აფხაძე', is_staff=True)
        self.client.force_login(self.doc)

    def _seal_1c_session(self):
        s = self.client.session
        s['c1_odata_creds'] = seal_creds('r.apkhadze', 'pw', settings.SECRET_KEY)
        s.save()

    @override_settings(C1_ODATA_URL=DEAD_C1_URL)
    def test_ping_probe_detects_closed_port_and_live_401_odata(self):
        # Default ping stays fast and backward-compatible
        base_ping = self.client.get(reverse('c1-ping')).json()
        self.assertTrue(base_ping['enabled'])
        self.assertNotIn('reachable', base_ping)

        # ?probe=1 against closed port -> reachable=False
        dead_ping = self.client.get(reverse('c1-ping') + '?probe=1').json()
        self.assertTrue(dead_ping['enabled'])
        self.assertFalse(dead_ping['reachable'])
        self.assertTrue(dead_ping.get('unreachable_reason'))

        # ?probe=1 against live OData server returning HTTP 401 -> reachable=True!
        srv = ThreadingHTTPServer(('127.0.0.1', 0), _MockOData401Handler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            live_url = f'http://127.0.0.1:{srv.server_address[1]}/md_angio_01/odata/standard.odata'
            cache.clear()
            with override_settings(C1_ODATA_URL=live_url):
                live_ping = self.client.get(reverse('c1-ping') + '?probe=1').json()
                self.assertTrue(live_ping['reachable'])
        finally:
            srv.shutdown()
            srv.server_close()

    @override_settings(C1_ODATA_URL='', C1_PORTAL_ENABLED=True)
    def test_portal_and_navbar_work_even_when_c1_odata_url_empty(self):
        page = self.client.get(reverse('c1-emr'))
        self.assertEqual(page.status_code, 200)
        self.assertContains(page, 'სტაციონარული განყოფილების პოსტი')
        self.assertContains(page, 'c1e-local-mode-btn')
        self.assertContains(page, '1C კლინიკა')

    @override_settings(C1_ODATA_URL=DEAD_C1_URL)
    def test_emr_endpoints_fallback_cleanly_when_1c_unreachable(self):
        self._seal_1c_session()
        adt = EmrAdmissionMovement.objects.create(
            movement_type='admission', patient_name='კაპანაძე ნინო', person_id='01001099887',
            card_number='HIS-77/26', department_name='ანგიოქირურგია', ward_name='პალატა 3', is_active_stay=True,
        )
        bp = BoardPatient.objects.create(unit=BoardPatient.WARD, bed='08', name='გელაშვილი დავით', diagnosis='PAD')

        lk = self.client.get(reverse('c1-emr-lookups')).json()
        self.assertTrue(lk.get('c1_offline'))
        self.assertGreaterEqual(len(lk['departments']), 5)

        inp = self.client.get(reverse('c1-emr-inpatients')).json()
        self.assertTrue(inp.get('c1_offline'))
        names = [r['patient_name'] for r in inp['items']]
        self.assertIn('კაპანაძე ნინო', names)
        self.assertIn('გელაშვილი დავით', names)

        ov_adt = self.client.get(reverse('c1-emr-patient') + f'?patient_key=local-adt:{adt.id}').json()
        self.assertEqual(ov_adt['patient']['name'], 'კაპანაძე ნინო')
        ov_bp = self.client.get(reverse('c1-emr-patient') + f'?patient_key=local-board:{bp.id}').json()
        self.assertEqual(ov_bp['patient']['name'], 'გელაშვილი დავით')

        tpls = self.client.get(reverse('c1-emr-templates')).json()
        self.assertEqual(len(tpls['items']), 13)
        tdet = self.client.get(reverse('c1-emr-template') + '?template_key=' + tpls['items'][0]['ref_key']).json()
        self.assertTrue(tdet['phrases'])

        icd = self.client.get(reverse('c1-emr-icd10') + '?q=I71.4').json()
        self.assertEqual(icd['items'][0]['code'], 'I71.4')

    @override_settings(C1_ODATA_URL=DEAD_C1_URL)
    def test_preop_c1_labs_lan_bridge_relay_when_server_1c_down(self):
        self._seal_1c_session()
        p = PreopPatient.objects.create(
            patient_name='ბერიძე გიორგი', age=65, sex='M', side='R',
            pathway='pad_pta', op_subtype='pta_clti',
            questionnaire={'filled': True, 'mets_ok': True},
            studies={'person_id': '01008011223', 'hb': 125},
        )
        prev = self.client.get(reverse('preop-c1-labs', args=[p.pk])).json()
        self.assertTrue(prev['unavailable'])
        self.assertEqual(prev['bridge_context']['person_id'], '01008011223')
        self.assertIn('creat', prev['bridge_context']['required_fields'])

        res = self.client.post(
            reverse('preop-c1-labs-apply', args=[p.pk]),
            data=json.dumps({
                'fields': ['creat', 'inr'],
                'patient_key': PAT_GUID,
                'bridge_latest': {
                    'hb': {'raw_value': '140', 'raw_unit': 'g/L', 'result_date': '2026-11-29', 'indicator_name': 'HGB'},
                    'creat': {'raw_value': '1.0', 'raw_unit': 'mg/dL', 'result_date': '2026-11-29', 'indicator_name': 'CREA'},
                    'inr': {'raw_value': '1.05', 'raw_unit': 'INR', 'result_date': '2026-11-29', 'indicator_name': 'INR'},
                },
            }),
            content_type='application/json',
        ).json()
        self.assertTrue(res['ok'])
        p.refresh_from_db()
        self.assertEqual(p.studies['hb'], 125)
        self.assertEqual(p.studies['creat'], 88.4)
        self.assertEqual(p.studies['inr'], 1.05)
        self.assertEqual(PreopLabImport.objects.filter(patient=p).count(), 1)

    def test_lan_bridge_cors_pna_and_login_flow(self):
        repo_root = pathlib.Path(settings.BASE_DIR).parent.parent
        bridge_path = repo_root / 'tools' / 'c1_lan_bridge.py'
        spec = importlib.util.spec_from_file_location('c1_lan_bridge_test', bridge_path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        odata_srv = ThreadingHTTPServer(('127.0.0.1', 0), _MockOData401Handler)
        threading.Thread(target=odata_srv.serve_forever, daemon=True).start()
        bridge_srv = ThreadingHTTPServer(('127.0.0.1', 0), mod.LanBridgeHandler)
        threading.Thread(target=bridge_srv.serve_forever, daemon=True).start()
        try:
            odata_url = f'http://127.0.0.1:{odata_srv.server_address[1]}/md_angio_01/odata/standard.odata'
            b_base = f'http://127.0.0.1:{bridge_srv.server_address[1]}'

            # Verify Chromium Private Network Access preflight from https://ramaz.ge
            opt_req = urllib.request.Request(
                b_base + '/api/bridge/ping', method='OPTIONS',
                headers={'Origin': 'https://ramaz.ge', 'Access-Control-Request-Private-Network': 'true'},
            )
            with urllib.request.urlopen(opt_req, timeout=4) as opt_resp:
                self.assertEqual(opt_resp.headers.get('Access-Control-Allow-Origin'), 'https://ramaz.ge')
                self.assertEqual(opt_resp.headers.get('Access-Control-Allow-Private-Network'), 'true')

            # Login and call /api/emr/lookups
            login_req = urllib.request.Request(
                b_base + '/api/login', method='POST',
                headers={'Origin': 'https://ramaz.ge', 'Content-Type': 'application/json'},
                data=json.dumps({'base_url': odata_url, 'username': 'doc', 'password': 'pw'}).encode('utf-8'),
            )
            with urllib.request.urlopen(login_req, timeout=4) as l_resp:
                ldata = json.loads(l_resp.read().decode('utf-8'))
                self.assertTrue(ldata['ok'])
                tok = ldata['token']

            lk_req = urllib.request.Request(b_base + '/api/emr/lookups', headers={'X-Session-Token': tok})
            with urllib.request.urlopen(lk_req, timeout=4) as lk_resp:
                lk_data = json.loads(lk_resp.read().decode('utf-8'))
                self.assertEqual(lk_data['departments'][0]['name'], 'ანგიოქირურგია')
        finally:
            bridge_srv.shutdown()
            bridge_srv.server_close()
            odata_srv.shutdown()
            odata_srv.server_close()
