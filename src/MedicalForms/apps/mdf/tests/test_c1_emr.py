"""Mocked tests for the Phase-1 1C Clinical EMR Portal (`/1c/`, `c1_emr`, `c1_cda_rich`)."""
from __future__ import annotations

import base64
from unittest import mock

from django.conf import settings
from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse

from ..c1_cda_rich import decode_c1_document
from ..c1_client import seal_creds

C1_URL = 'http://127.0.0.1:9/md_angio_01/odata/standard.odata'
PAT_KEY = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
CARD_1 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
CARD_2 = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
DOC_KEY = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
F066_KEY = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
TPL_KEY = 'ffffffff-ffff-ffff-ffff-ffffffffffff'


def _sample_double_wrapped_cda_b64() -> str:
    inner = (
        '<ClinicalDocument1C><title>ფორმა IV-100/ა</title>'
        '<component><structuredBody><component><section><text>'
        '<table><col width="30"/><col width="70"/>'
        '<tr><td align="center" colspan="2"><content styleCode="Bold">ფორმა N IV-100/ა</content></td></tr>'
        '<tr><td>დიაგნოზი:</td><td>მუცლის აორტის ანევრიზმა (I71.4)</td></tr>'
        '<tr><td colspan="2">ჩატარდა ენდოვასკულური პროთეზირება გართულების გარეშე.</td></tr>'
        '</table></text></section></component></structuredBody></component></ClinicalDocument1C>'
    )
    esc = inner.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    wrapped = f'<String xmlns="http://www.w3.org/2001/XMLSchema">{esc}</String>'
    return base64.b64encode(wrapped.encode('utf-8')).decode('ascii')


def _fake_emr_get_json(self_client, resource, params=None, timeout=None):
    if resource == 'Catalog_СтруктураПредприятия':
        return {'value': [{'Ref_Key': '33333333-3333-3333-3333-333333333333', 'Description': 'ანგიოქირურგია', 'Актуальность': True}]}
    if resource == 'Catalog_Палаты':
        return {'value': [{'Ref_Key': '44444444-4444-4444-4444-444444444444', 'Description': 'პალატა 06'}]}
    if resource == 'Catalog_ШаблоныМедицинскихДокументов':
        return {'value': [
            {'Ref_Key': '10000000-0000-0000-0000-000000000001', 'Description': '2. სამედიცინო დოკუმენტები', 'IsFolder': True},
            {'Ref_Key': TPL_KEY, 'Description': 'ფორმა N IV-100/ა', 'Parent_Key': '10000000-0000-0000-0000-000000000001', 'бит_Форма100': True, 'Актуальность': True},
        ]}
    if f"Catalog_ШаблоныМедицинскихДокументов(guid'{TPL_KEY}')" in resource:
        return {'Ref_Key': TPL_KEY, 'Description': 'ფორმა N IV-100/ა', 'Code': '00751', 'бит_Форма100': True}
    if 'SliceLast' in resource:
        return {'value': [{
            'Period': '2026-11-29T10:00:00', 'Пациент_Key': PAT_KEY,
            'МедицинскаяКарта_Key': CARD_1, 'Подразделение_Key': '33333333-3333-3333-3333-333333333333',
            'Палата_Key': '44444444-4444-4444-4444-444444444444', 'ТипДвижения': 'Поступление',
        }]}
    if resource == 'Catalog_Картотека' or f"Catalog_Картотека(guid'{PAT_KEY}')" in resource:
        row = {'Ref_Key': PAT_KEY, 'Description': 'მინდიაშვილი ვაჟა', 'Code': '00123'}
        return row if 'guid' in resource else {'value': [row]}
    if resource == 'Catalog_МедицинскиеКарты':
        return {'value': [
            {'Ref_Key': CARD_1, 'НомерКартыПредставление': '4044/26', 'Дата': '2026-11-25T10:00:00', 'ДатаЗакрытия': '0001-01-01T00:00:00', 'Пациент_Key': PAT_KEY},
            {'Ref_Key': CARD_2, 'НомерКартыПредставление': '1205/24', 'Дата': '2024-04-10T09:00:00', 'ДатаЗакрытия': '2024-04-18T14:00:00', 'Пациент_Key': PAT_KEY},
        ]}
    if resource == 'Document_МедицинскийДокумент':
        return {'value': [
            {'Ref_Key': DOC_KEY, 'Number': '00091', 'Date': '2026-11-27T12:00:00', 'Posted': True, 'МедицинскаяКарта_Key': CARD_1, 'ШаблонМедицинскогоДокумента_Key': TPL_KEY, 'CDAДокумент_Key': '99999999-9999-9999-9999-999999999999'},
        ]}
    if f"Document_МедицинскийДокумент(guid'{DOC_KEY}')" in resource:
        return {
            'Ref_Key': DOC_KEY, 'Number': '00091', 'Date': '2026-11-27T12:00:00', 'Posted': True,
            'МедицинскаяКарта_Key': CARD_1, 'Пациент_Key': PAT_KEY,
            'ШаблонМедицинскогоДокумента_Key': TPL_KEY, 'CDAДокумент_Key': '99999999-9999-9999-9999-999999999999',
        }
    if "Catalog_CDAДокументы(guid'" in resource:
        return {'Ref_Key': '99999999-9999-9999-9999-999999999999', 'ТелоДокумента_Base64Data': _sample_double_wrapped_cda_b64()}
    if f"Document_Форма066у(guid'{F066_KEY}')" in resource:
        return {'Ref_Key': F066_KEY, 'Number': '066-1', 'бит_КлиническийДиагноз': 'I71.4 ანევრიზმა'}
    if resource == 'Catalog_МКБ10':
        return {'value': [{'Ref_Key': 'icd-1', 'Code': 'I71.4', 'Description': 'მუცლის აორტის ანევრიზმა, რუპტურის გარეშე'}]}
    return {'value': []}


class C1EmrPortalTests(TestCase):
    def setUp(self):
        cache.clear()
        self.doc = User.objects.create_user('doc_emr', password='pw', is_staff=True)
        self.client.force_login(self.doc)
        s = self.client.session
        s['c1_odata_creds'] = seal_creds('l.sharazia', 'pw', settings.SECRET_KEY)
        s.save()

    def test_cda_rich_decoder_unwraps_1c_clinical_document(self):
        dec = decode_c1_document(b64_data=_sample_double_wrapped_cda_b64())
        self.assertTrue(dec['ok'])
        parsed = dec['parsed_xml']
        self.assertEqual(parsed['root_tag'], 'ClinicalDocument1C')
        self.assertIn('მუცლის აორტის ანევრიზმა', parsed['plain_text'])
        self.assertIn('c1-sheet-table', parsed['sheet_html'])
        kinds = [b['kind'] for b in parsed['clean_blocks']]
        self.assertIn('heading', kinds)
        self.assertIn('kv', kinds)

    @override_settings(C1_ODATA_URL=C1_URL)
    def test_emr_portal_and_all_phase1_json_endpoints(self):
        page = self.client.get(reverse('c1-emr'))
        self.assertEqual(page.status_code, 200)
        self.assertContains(page, 'სტაციონარული განყოფილების პოსტი')
        self.assertContains(page, '1C კლინიკა')

        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.get_json', new=_fake_emr_get_json):
            lk = self.client.get(reverse('c1-emr-lookups')).json()
            self.assertEqual(lk['departments'][0]['name'], 'ანგიოქირურგია')

            inp = self.client.get(reverse('c1-emr-inpatients')).json()
            self.assertEqual(inp['count'], 1)
            self.assertEqual(inp['items'][0]['patient_name'], 'მინდიაშვილი ვაჟა')
            self.assertEqual(inp['items'][0]['card_number'], '4044/26')

            srch = self.client.get(reverse('c1-emr-patients') + '?q=ვაჟა მინდიაშვილი').json()
            self.assertEqual(len(srch['items']), 1)

            ov = self.client.get(reverse('c1-emr-patient') + f'?patient_key={PAT_KEY}&card_key=all').json()
            self.assertEqual(len(ov['cards']), 2)
            self.assertEqual(ov['medical_documents'][0]['folder_name'], '2. სამედიცინო დოკუმენტები')

            md = self.client.get(reverse('c1-emr-meddoc') + f'?doc_key={DOC_KEY}').json()
            self.assertEqual(md['template_name'], 'ფორმა N IV-100/ა')
            self.assertIn('I71.4', md['cda_decoded']['parsed_xml']['plain_text'])

            f66 = self.client.get(reverse('c1-emr-form066') + f'?doc_key={F066_KEY}').json()
            self.assertIn('I71.4', f66['document']['бит_КлиническийДиагноз'])

            tpls = self.client.get(reverse('c1-emr-templates')).json()
            self.assertEqual(len(tpls['items']), 1)
            self.assertTrue(tpls['items'][0]['is_form100'])

            icd = self.client.get(reverse('c1-emr-icd10') + '?q=I71').json()
            self.assertEqual(icd['items'][0]['code'], 'I71.4')
