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
    from apps.mdf import c1_client, c1_doppler, c1_labs
except ImportError:  # pragma: no cover - standalone unittest without Django
    import c1_client  # type: ignore[no-redef]
    import c1_doppler  # type: ignore[no-redef]
    import c1_labs  # type: ignore[no-redef]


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
        return {'value': [{'Period': '2026-01-01T00:00:00', 'Пациент_Key': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'ДокументНомер': '01008054321'}]}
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
        return {'value': [
            # CBC #1 (24.11 09:00)
            {'Recorder': '10000001-0000-0000-0000-000000000001', 'Period': '2026-11-24T09:00:00', 'Active': True,
             'ВидРезультата_Key': '99990010-9999-9999-9999-999999999999', 'ЕдиницаИзмерения_Key': '99990003-9999-9999-9999-999999999999',
             'ЗначениеПоказателяЗдоровья': '12.0', 'ЗначениеПоказателяЗдоровья_Type': 'Edm.String',
             'ЗначениеПоказателяЗдоровьяМинимум': '13.0', 'ЗначениеПоказателяЗдоровьяМаксимум': '17.0', 'Флаг': 'L', 'НомерПП': 1},
            {'Recorder': '10000001-0000-0000-0000-000000000001', 'Period': '2026-11-24T09:00:00', 'Active': True,
             'ВидРезультата_Key': '99990011-9999-9999-9999-999999999999', 'ЕдиницаИзмерения_Key': '99990004-9999-9999-9999-999999999999',
             'ЗначениеПоказателяЗдоровья': '14.5', 'ЗначениеПоказателяЗдоровья_Type': 'Edm.String',
             'ЗначениеПоказателяЗдоровьяМинимум': '4.0', 'ЗначениеПоказателяЗдоровьяМаксимум': '10.0', 'Флаг': 'H', 'НомерПП': 2},
            # CBC #2 (26.11 08:30) — HGB dropped, WBC decreased
            {'Recorder': '10000002-0000-0000-0000-000000000002', 'Period': '2026-11-26T08:30:00', 'Active': True,
             'ВидРезультата_Key': '99990010-9999-9999-9999-999999999999', 'ЕдиницаИзмерения_Key': '99990003-9999-9999-9999-999999999999',
             'ЗначениеПоказателяЗдоровья': '10.5', 'ЗначениеПоказателяЗдоровья_Type': 'Edm.String',
             'ЗначениеПоказателяЗдоровьяМинимум': '13.0', 'ЗначениеПоказателяЗдоровьяМаксимум': '17.0', 'Флаг': 'L', 'НомерПП': 1},
            {'Recorder': '10000002-0000-0000-0000-000000000002', 'Period': '2026-11-26T08:30:00', 'Active': True,
             'ВидРезультата_Key': '99990011-9999-9999-9999-999999999999', 'ЕдиницаИзмерения_Key': '99990004-9999-9999-9999-999999999999',
             'ЗначениеПоказателяЗдоровья': '9.2', 'ЗначениеПоказателяЗдоровья_Type': 'Edm.String',
             'ЗначениеПоказателяЗдоровьяМинимум': '4.0', 'ЗначениеПоказателяЗдоровьяМаксимум': '10.0', 'Флаг': '', 'НомерПП': 2},
            # Biochem draw same morning (K+ at 10:00, CREA at 10:25 -> merged into 1 column)
            {'Recorder': '10000003-0000-0000-0000-000000000003', 'Period': '2026-11-25T10:00:00', 'Active': True,
             'ВидРезультата_Key': '99990001-9999-9999-9999-999999999999', 'ЕдиницаИзмерения_Key': '99990002-9999-9999-9999-999999999999',
             'ЗначениеПоказателяЗдоровья': '4.4', 'ЗначениеПоказателяЗдоровья_Type': 'Edm.String',
             'ЗначениеПоказателяЗдоровьяМинимум': '3.5', 'ЗначениеПоказателяЗдоровьяМаксимум': '5.1', 'Флаг': '', 'НомерПП': 1},
            {'Recorder': '10000004-0000-0000-0000-000000000004', 'Period': '2026-11-25T10:25:00', 'Active': True,
             'ВидРезультата_Key': '99990012-9999-9999-9999-999999999999', 'ЕдиницаИзмерения_Key': '99990005-9999-9999-9999-999999999999',
             'ЗначениеПоказателяЗдоровья': '140', 'ЗначениеПоказателяЗдоровья_Type': 'Edm.String',
             'ЗначениеПоказателяЗдоровьяМинимум': '62', 'ЗначениеПоказателяЗдоровьяМаксимум': '106', 'Флаг': 'H', 'НомерПП': 1},
        ]}
    if path.endswith('/Document_МедицинскийДокумент'):
        return {'value': [
            {'Ref_Key': '10000001-0000-0000-0000-000000000001', 'Date': '2026-11-24T09:00:00', 'ШаблонМедицинскогоДокумента_Key': '20000001-0000-0000-0000-000000000001'},
            {'Ref_Key': '10000002-0000-0000-0000-000000000002', 'Date': '2026-11-26T08:30:00', 'ШаблонМедицинскогоДокумента_Key': '20000001-0000-0000-0000-000000000001'},
            {'Ref_Key': '10000003-0000-0000-0000-000000000003', 'Date': '2026-11-25T10:00:00', 'ШаблонМедицинскогоДокумента_Key': '20000002-0000-0000-0000-000000000002'},
            {'Ref_Key': '10000004-0000-0000-0000-000000000004', 'Date': '2026-11-25T10:25:00', 'ШаблонМедицинскогоДокумента_Key': '20000003-0000-0000-0000-000000000003'},
            {'Ref_Key': '30000001-0000-0000-0000-000000000001', 'Date': '2026-03-10T11:00:00', 'ШаблонМедицинскогоДокумента_Key': '20000004-0000-0000-0000-000000000004'},
            {'Ref_Key': '30000002-0000-0000-0000-000000000002', 'Date': '2026-09-02T12:00:00', 'ШаблонМедицинскогоДокумента_Key': '20000004-0000-0000-0000-000000000004'},
        ]}
    if path.endswith('/Catalog_Файлы'):
        return {'value': [
            {'Ref_Key': '40000001-0000-0000-0000-000000000001', 'Description': 'Smart-XT', 'ВладелецФайла': '30000001-0000-0000-0000-000000000001',
             'ТекущаяВерсия_Key': '50000001-0000-0000-0000-000000000001', 'ТекущаяВерсияРасширение': 'pdf'},
            {'Ref_Key': '40000002-0000-0000-0000-000000000002', 'Description': 'Smart-XT', 'ВладелецФайла': '30000002-0000-0000-0000-000000000002',
             'ТекущаяВерсия_Key': '50000002-0000-0000-0000-000000000002', 'ТекущаяВерсияРасширение': 'pdf'},
        ]}
    if "Catalog_ВерсииФайлов(guid'" in path:
        return {'Ref_Key': 'x', 'ФайлХранилище_Base64Data': base64.b64encode(b'%PDF-1.4 fake').decode('ascii')}
    if path.endswith('/Catalog_ШаблоныМедицинскихДокументов'):
        return {'value': [
            {'Ref_Key': '20000001-0000-0000-0000-000000000001', 'Description': 'სისხლის საერთო ანალიზი'},
            {'Ref_Key': '20000002-0000-0000-0000-000000000002', 'Description': 'კალიუმი სისხლში (K+)'},
            {'Ref_Key': '20000003-0000-0000-0000-000000000003', 'Description': 'კრეატინინი (CREA)'},
            {'Ref_Key': '20000004-0000-0000-0000-000000000004', 'Description': 'ქვედა კიდურების არტერიების დოპლეროგრაფია'},
        ]}
    if path.endswith('/ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья'):
        return {'value': [
            {'Ref_Key': '99990001-9999-9999-9999-999999999999', 'Description': 'K+'},
            {'Ref_Key': '99990010-9999-9999-9999-999999999999', 'Description': 'HGB'},
            {'Ref_Key': '99990011-9999-9999-9999-999999999999', 'Description': 'WBC'},
            {'Ref_Key': '99990012-9999-9999-9999-999999999999', 'Description': 'CREA'},
        ]}
    if path.endswith('/Catalog_ЕдиницыИзмеренияПоказателей'):
        return {'value': [
            {'Ref_Key': '99990002-9999-9999-9999-999999999999', 'Description': 'mmol/L'},
            {'Ref_Key': '99990003-9999-9999-9999-999999999999', 'Description': 'g/dL'},
            {'Ref_Key': '99990004-9999-9999-9999-999999999999', 'Description': '10^9/L'},
            {'Ref_Key': '99990005-9999-9999-9999-999999999999', 'Description': 'umol/L'},
        ]}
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
        # Simulate strict 1C build that rejects `like(...)` and requires `substringof(...) eq true`
        low_full = decoded_full.lower()
        if 'catalog_картотека' in low_full and any(f in low_full for f in ('substringof(', 'like(', 'startswith(')):
            self.send_response(400)
            self.end_headers()
            return
        if 'like(' in decoded_full.lower() or ' like ' in decoded_full.lower():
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
        cat_hits = cold.bridge_search_patients('იასაღ')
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

    def test_lab_dynamics_cbc_biochem_and_trends(self):
        mem: dict = {}
        client = c1_client.C1ReadOnlyClient(
            self.url, 'ექიმი ტესტი', 'pass123',
            cache_getter=mem.get, cache_setter=lambda k, v, t: mem.__setitem__(k, v),
        )
        # Also tests resolving patient automatically via card_number without patient_key
        data = c1_labs.fetch_patient_lab_dynamics(client, card_number='3808/26')
        self.assertTrue(data['found'])
        self.assertEqual(data['total_runs'], 4)
        by_id = {p['id']: p for p in data['panels']}
        self.assertIn('cbc', by_id)
        self.assertIn('biochem', by_id)
        self.assertIn('all', by_id)

        cbc = by_id['cbc']
        self.assertEqual(len(cbc['columns']), 2)
        hgb = next(r for r in cbc['rows'] if r['name'] == 'HGB')
        self.assertEqual(hgb['cells'][0]['value'], '12.0')
        self.assertEqual(hgb['cells'][1]['value'], '10.5')
        self.assertEqual(hgb['trend']['direction'], 'down')
        self.assertAlmostEqual(hgb['trend']['delta'], -1.5)
        self.assertTrue(hgb['has_abnormal'])

        # Same-morning K+ & CREA merge cleanly into 1 biochem column
        bio = by_id['biochem']
        self.assertEqual(len(bio['columns']), 1)
        self.assertEqual(len(bio['rows']), 2)

        # Unified "all" panel holds all 4 parameters across 3 chronological columns
        self.assertEqual(len(by_id['all']['columns']), 3)
        self.assertEqual(len(by_id['all']['rows']), 4)


class C1DopplerTests(C1ClientTests):
    """Ambulatory Smart-XT Doppler dynamics pulled from 1C attachments."""

    def test_doppler_dynamics_from_1c_attachments(self):
        fake = {
            '50000001-0000-0000-0000-000000000001': {
                'indices': {'R': {'abi_pt': 0.95, 'abi_dp': 0.92, 'tbi': 0.72}, 'L': {'abi_pt': 0.60, 'abi_dp': 0.55, 'tbi': 0.40}},
                'pressures': {'R': {'arm': 130, 'pt': 124, 'dp': 120, 'toe': 94}, 'L': {'arm': 128, 'pt': 78, 'dp': 72, 'toe': 52}},
                'sites': [{'key': 'femoral', 'side': 'L', 'value': 61.0}], 'warnings': [],
            },
            '50000002-0000-0000-0000-000000000002': {
                'indices': {'R': {'abi_pt': 0.97, 'abi_dp': 0.94, 'tbi': 0.74}, 'L': {'abi_pt': 0.88, 'abi_dp': 0.84, 'tbi': 0.61}},
                'pressures': {'R': {'arm': 132, 'pt': 128, 'dp': 124, 'toe': 98}, 'L': {'arm': 130, 'pt': 114, 'dp': 109, 'toe': 79}},
                'sites': [{'key': 'femoral', 'side': 'L', 'value': 74.5}], 'warnings': ['x'],
            },
        }
        original = c1_doppler._parsed_for_version
        c1_doppler._parsed_for_version = lambda client, vk: fake.get(vk)
        try:
            client = c1_client.C1ReadOnlyClient(self.url, 'ექიმი ტესტი', 'pass123')
            data = c1_doppler.fetch_patient_dopplers(client, patient_key='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
        finally:
            c1_doppler._parsed_for_version = original

        self.assertTrue(data['found'])
        self.assertEqual(data['total_runs'], 2)
        by_id = {p['id']: p for p in data['panels']}
        self.assertEqual([c['date_short'] for c in by_id['dop_idx']['columns']], ['10.03.26', '02.09.26'])
        self.assertEqual(by_id['dop_idx']['columns'][0]['link'], '50000001-0000-0000-0000-000000000001')

        left_abi = next(r for r in by_id['dop_idx']['rows'] if r['key'] == 'L_abi_pt')
        self.assertEqual(left_abi['cells'][0]['flag'], 'L')
        self.assertEqual(left_abi['trend']['direction'], 'up')
        self.assertAlmostEqual(left_abi['trend']['delta'], 0.28)

        toe = next(r for r in by_id['dop_press']['rows'] if r['key'] == 'L_p_toe')
        self.assertEqual(toe['cells'][1]['value'], '79')
        self.assertIn('dop_psv', by_id)
        self.assertEqual(data['studies'][1]['warnings'], 1)

    def test_person_id_search_and_resolution(self):
        client = c1_client.C1ReadOnlyClient(self.url, 'ექიმი ტესტი', 'pass123')
        hits = client.search_patients('01008054321')
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0]['patient_key'], 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
        data = c1_labs.fetch_patient_lab_dynamics(client, person_id='010-0805-4321')
        self.assertTrue(data['found'])
        self.assertEqual(data['patient_key'], 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')


class C1TemplateDopplerTests(unittest.TestCase):
    """Doppler written as a 1C template document (no PDF): body -> measurements -> dynamics."""

    @staticmethod
    def _body(right_cfa: str, left_cfa: str, abi: str, conclusion: str) -> str:
        import html as _h
        inner = (
            '<ClinicalDocument1C xmlns="urn:hl7-org:v3"><component><structuredBody><component><section><text>'
            '<table><tbody>'
            '<tr><td colspan="4" align="center">ქვემო კიდურების მაგისტრალური არტერიების დოპლეროგრაფია</td></tr>'
            '<tr><td>პაციენტი:</td><td colspan="3">მინდიაშვილი ვაჟა</td></tr>'
            '<tr><td>არტერია</td><td>მარჯვენა PSV</td><td>მარცხენა PSV</td><td>ნაკადი</td></tr>'
            f'<tr><td>CFA</td><td>{right_cfa}</td><td>{left_cfa}</td><td>ტრიფაზური</td></tr>'
            f'<tr><td>ABI:</td><td colspan="3">{abi}</td></tr>'
            f'<tr><td colspan="4">დასკვნა: {conclusion}</td></tr>'
            '</tbody></table></text></section></component></structuredBody></component></ClinicalDocument1C>'
        )
        outer = f'<String xmlns="http://www.w3.org/2001/XMLSchema">{_h.escape(inner)}</String>'
        return base64.b64encode(outer.encode('utf-8')).decode('ascii')

    def test_parse_template_body(self):
        from apps.mdf import c1_cda, c1_doppler_docs
        tables = c1_cda.extract_tables(c1_cda.decode_body(self._body('85 სმ/წმ', '62 სმ/წმ', '0.72', 'სტენოზი')))
        params = dict(c1_doppler_docs.parse_doppler_tables(tables))
        self.assertNotIn('პაციენტი', ' '.join(params))
        cfa_right = next(v for k, v in params.items() if 'CFA' in k and 'მარჯვენა' in k)
        self.assertEqual(cfa_right, '85 სმ/წმ')
        self.assertEqual(next(v for k, v in params.items() if k.endswith('ABI')), '0.72')
        self.assertIn('სტენოზი', next(v for k, v in params.items() if 'დასკვნა' in k))

    def test_template_panels_dynamics(self):
        from apps.mdf import c1_cda, c1_doppler_docs
        bodies = {
            'd1': c1_cda.extract_tables(c1_cda.decode_body(self._body('85 სმ/წმ', '62 სმ/წმ', '0.72', 'სტენოზი 50%'))),
            'd2': c1_cda.extract_tables(c1_cda.decode_body(self._body('70 სმ/წმ', '64 სმ/წმ', '0.81', 'ოკლუზია'))),
        }
        saved = (c1_doppler_docs.doc_tables, c1_doppler_docs._doc_cda_keys, c1_doppler_docs._indicator_values)
        c1_doppler_docs.doc_tables = lambda client, dk, ck='': bodies[dk]
        c1_doppler_docs._doc_cda_keys = lambda client, keys: {}
        c1_doppler_docs._indicator_values = lambda client, pk, keys: {}
        try:
            docs = [{'doc_key': 'd2', 'iso': '2025-06-25T10:00:00', 'template': 'დოპლეროგრაფია'},
                    {'doc_key': 'd1', 'iso': '2023-10-23T10:00:00', 'template': 'დოპლეროგრაფია'}]
            panels, read, total = c1_doppler_docs.template_doppler_panels(None, 'p', docs)
        finally:
            c1_doppler_docs.doc_tables, c1_doppler_docs._doc_cda_keys, c1_doppler_docs._indicator_values = saved
        self.assertEqual((read, total), (2, 2))
        by_id = {p['id']: p for p in panels}
        self.assertEqual([c['date_short'] for c in by_id['tpl_num']['columns']], ['23.10.23', '25.06.25'])
        cfa = next(r for r in by_id['tpl_num']['rows'] if 'CFA' in r['name'] and 'მარჯვენა' in r['name'])
        self.assertEqual(cfa['trend']['direction'], 'down')
        self.assertEqual(cfa['unit'], 'სმ/წმ')
        concl = next(r for r in by_id['tpl_txt']['rows'] if 'დასკვნა' in r['name'])
        self.assertEqual(concl['cells'][1]['flag'], 'A')
