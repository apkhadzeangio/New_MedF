"""Unit tests for the read-only 1C OData client (apps.mdf.c1_client)."""
from __future__ import annotations

import base64
import json
import pathlib
import sys
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Allow running both via Django test runner and standalone unittest
_APP_DIR = pathlib.Path(__file__).resolve().parent.parent
if str(_APP_DIR) not in sys.path:
    sys.path.insert(0, str(_APP_DIR))

try:
    from apps.mdf import c1_client
except ImportError:  # pragma: no cover - standalone unittest without Django
    import c1_client  # type: ignore[no-redef]


def _mock_payload(path: str) -> dict:
    if path.endswith('/Catalog_Организации'):
        return {'value': [{'Ref_Key': '11111111-1111-1111-1111-111111111111', 'Description': 'კლინიკა'}]}
    if path.endswith('/Catalog_СтруктураПредприятия'):
        return {'value': [{'Ref_Key': '33333333-3333-3333-3333-333333333333', 'Description': 'ანგიოქირურგია'}]}
    if path.endswith('/Catalog_Палаты'):
        return {'value': [{'Ref_Key': '44444444-4444-4444-4444-444444444444', 'Description': 'პალატა 06'}]}
    if path.endswith('/Catalog_Сотрудники'):
        return {'value': [{'Ref_Key': '77777777-7777-7777-7777-777777777777', 'Description': 'გიორგიშვილი თორნიკე'}]}
    if 'SliceLast()' in path or path.endswith('/InformationRegister_ДвижениеПациентовВСтационаре_RecordType'):
        return {'value': [{
            'Period': '2026-11-29T10:00:00',
            'Пациент_Key': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            'МедицинскаяКарта_Key': 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            'Подразделение_Key': '33333333-3333-3333-3333-333333333333',
            'Палата_Key': '44444444-4444-4444-4444-444444444444',
            'ТипДвижения': 'Поступление',
        }]}
    if path.endswith('/Catalog_Картотека'):
        return {'value': [{'Ref_Key': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Description': 'იასაღაშვილი გივი'}]}
    if "Catalog_Картотека(guid'" in path:
        return {'Ref_Key': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Description': 'იასაღაშვილი გივი'}
    if path.endswith('/Catalog_МедицинскиеКарты'):
        return {'value': [{
            'Ref_Key': 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            'Description': '3808/26',
            'НомерКартыПредставление': '3808/26',
            'Дата': '2026-11-24T11:34:00',
            'ДатаЗакрытия': '0001-01-01T00:00:00',
            'Пациент_Key': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        }]}
    return _mock_patient_registers(path)


def _mock_patient_registers(path: str) -> dict:
    if path.endswith('/InformationRegister_ДанныеПациентов_RecordType'):
        return {'value': [{'Period': '2026-01-01T00:00:00', 'Пациент_Key': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                           'ДатаРождения': '1972-03-10T00:00:00', 'Пол': 'Мужской'}]}
    if path.endswith('/InformationRegister_ПаспортныеДанныеПациентов_RecordType'):
        return {'value': [{'Period': '2026-01-01T00:00:00', 'ДокументНомер': '01008054321'}]}
    if path.endswith('/InformationRegister_КонтактнаяИнформацияПациента_RecordType'):
        return {'value': [{'Period': '2026-01-01T00:00:00', 'Представление': '599123456', 'Тип': 'Телефон'}]}
    if path.endswith('/InformationRegister_ЛечащиеВрачи_RecordType'):
        return {'value': [{'Period': '2026-11-24T12:00:00', 'МедицинскаяКарта_Key': 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
                           'ЛечащийВрач_Key': '77777777-7777-7777-7777-777777777777'}]}
    if path.endswith('/Document_Форма066у'):
        return {'value': [{
            'Date': '2026-11-24T12:00:00',
            'ДатаПоступления': '2026-11-24T11:34:00',
            'бит_Жалобы': 'ტკივილი სიარულისას',
            'бит_ГруппаКровиРезус_Key': '66666666-6666-6666-6666-666666666666',
            'бит_КлиническиеЗаключительныеДиагнозы': [{'Диагноз_Key': 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'}],
            'СопутствующиеЗаболевания': [{'ДиагнозПроизвольно': 'ჰიპერტენზია'}],
            'бит_ПеренесенныеЗаболевания': [],
            'бит_ХирургическиеВмешательства': [],
        }]}
    if path.endswith('/Catalog_бит_ЗначенияКлассификаторовМинздрав'):
        return {'value': [{'Ref_Key': '66666666-6666-6666-6666-666666666666', 'Description': 'O(I) Rh+'}]}
    if path.endswith('/Catalog_МКБ10'):
        return {'value': [{'Ref_Key': 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'Code': 'I70.2', 'Description': 'ათეროსკლეროზი'}]}
    if path.endswith('/InformationRegister_ПоказателиЗдоровья_RecordType'):
        return {'value': [{'Period': '2026-11-25T10:00:00', 'ВидРезультата_Key': '99990001-9999-9999-9999-999999999999',
                           'ЕдиницаИзмерения_Key': '99990002-9999-9999-9999-999999999999',
                           'ЗначениеПоказателяЗдоровья': '4.4', 'ЗначениеПоказателяЗдоровья_Type': 'Edm.String'}]}
    if path.endswith('/ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья'):
        return {'value': [{'Ref_Key': '99990001-9999-9999-9999-999999999999', 'Description': 'K+'}]}
    if path.endswith('/Catalog_ЕдиницыИзмеренияПоказателей'):
        return {'value': [{'Ref_Key': '99990002-9999-9999-9999-999999999999', 'Description': 'mmol/L'}]}
    return {'value': []}


class _Mock1CHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        expected = 'Basic ' + base64.b64encode('ექიმი ტესტი:pass123'.encode('utf-8')).decode('ascii')
        if self.headers.get('Authorization') != expected:
            self.send_response(401)
            self.end_headers()
            return
        if '$orderby' in self.path.lower() or '%24orderby' in self.path.lower():
            self.send_response(501)
            self.end_headers()
            return
        decoded_full = urllib.parse.unquote(self.path)
        if 'slicelast()' in decoded_full.lower() and '$top' in decoded_full.lower():
            self.send_response(400)
            self.end_headers()
            return
        if 'substringof(' in decoded_full.lower() and 'eq true' not in decoded_full.lower():
            self.send_response(400)
            self.end_headers()
            return
        path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        raw = json.dumps(_mock_payload(path), ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class C1ClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(('127.0.0.1', 0), _Mock1CHandler)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = f'http://127.0.0.1:{cls.port}/md_angio_01/odata/standard.odata'

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def test_seal_and_open_creds_roundtrip_and_tamper(self):
        secret = 'test-secret-key-1234567890'
        tok = c1_client.seal_creds('გიორგიშვილი თორნიკე', 's3cr3t!', secret)
        self.assertNotIn('s3cr3t', tok)
        self.assertEqual(c1_client.open_creds(tok, secret), ('გიორგიშვილი თორნიკე', 's3cr3t!'))
        self.assertIsNone(c1_client.open_creds(tok, 'wrong-secret'))
        tampered = tok[:-2] + ('AA' if not tok.endswith('AA') else 'BB')
        self.assertIsNone(c1_client.open_creds(tampered, secret))

    def test_verify_search_and_profile(self):
        mem: dict = {}
        client = c1_client.C1ReadOnlyClient(
            self.url, 'ექიმი ტესტი', 'pass123',
            cache_getter=mem.get, cache_setter=lambda k, v, t: mem.__setitem__(k, v),
        )
        info = client.verify_connection()
        self.assertTrue(info['ok'])
        self.assertEqual(info['organization'], 'კლინიკა')

        # Empty query loads active inpatients via SliceLast() without $top
        active = client.bridge_search_patients('')
        self.assertEqual(len(active), 1)
        self.assertTrue(active[0]['is_active_inpatient'])
        self.assertEqual(active[0]['card_number'], '3808/26')

        # Reversed word order ("გივი იასაღაშვილი" matches "იასაღაშვილი გივი")
        hits = client.bridge_search_patients('გივი იასაღაშვილი')
        self.assertEqual(len(hits), 1)
        self.assertTrue(hits[0]['is_active_inpatient'])
        self.assertEqual(hits[0]['card_number'], '3808/26')

        # Direct catalog search with cold cache uses substringof(...) eq true
        cold = c1_client.C1ReadOnlyClient(self.url, 'ექიმი ტესტი', 'pass123')
        cat_hits = cold.bridge_search_patients('ყიფი')
        self.assertEqual(len(cat_hits), 1)

        prof = client.bridge_get_patient_profile('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
        self.assertEqual(prof['patient_name'], 'იასაღაშვილი გივი')
        self.assertEqual(prof['dob'], '10.03.1972')
        self.assertEqual(prof['sex'], 'M')
        self.assertEqual(prof['person_id'], '01008054321')
        self.assertEqual(prof['phone'], '599123456')
        self.assertEqual(prof['card_number'], '3808/26')
        self.assertEqual(prof['doe'], '24.11.2026')
        self.assertEqual(prof['department'], 'ანგიოქირურგია')
        self.assertEqual(prof['bed_short'], '6')
        self.assertEqual(prof['attending_doctor'], 'გიორგიშვილი თორნიკე')
        self.assertEqual(prof['blood_group'], 'O(I) Rh+')
        self.assertIn('I70.2', prof['diagnosis'])
        self.assertIn('ჰიპერტენზია', prof['comorbidities'])
        self.assertIn('K+: 4.4 mmol/L', prof['lab_summary'])

    def test_bad_credentials_raise_401(self):
        client = c1_client.C1ReadOnlyClient(self.url, 'wrong', 'bad')
        with self.assertRaises(c1_client.C1ODataError) as ctx:
            client.verify_connection()
        self.assertEqual(ctx.exception.status, 401)
