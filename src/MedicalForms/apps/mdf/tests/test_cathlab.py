"""Cath-lab procedure records: device cleaning, map overlay, views, and isolation from staging."""
import json

from django.test import SimpleTestCase
from django.urls import reverse

from .. import cathlab
from .helpers import PrivateMediaTest


class DeviceCleaningTests(SimpleTestCase):

    def test_clean_device_normalises_and_bounds(self):
        d = cathlab.clean_device({'kind': 'stent', 'subtype': 'des', 'deploy': 'self', 'diameter': '5,5',
                                  'length': '80', 'segments': ['sfa3', 'sfa1', 'nope', 'sfa1'], 'model': '  Zilver   PTX '})
        self.assertEqual(d, {'kind': 'stent', 'subtype': 'des', 'diameter': 5.5, 'length': 80,
                             'segments': ['sfa1', 'sfa3'], 'model': 'Zilver PTX', 'deploy': 'self'})
        b = cathlab.clean_device({'kind': 'balloon', 'subtype': 'xx', 'diameter': '99', 'length': '3',
                                  'pressure': '12', 'segments': 'sfa1'})
        self.assertEqual((b['subtype'], b['diameter'], b['length'], b['pressure'], b['segments']),
                         ('unspecified', None, None, 12, []))
        self.assertNotIn('deploy', b)
        self.assertNotIn('pressure', d)
        self.assertIsNone(cathlab.clean_device({'kind': 'coil'}))
        self.assertIsNone(cathlab.clean_device('stent'))

    def test_clean_devices_keeps_order_and_limit(self):
        raw = [{'kind': 'balloon', 'segments': ['pop1']}, 'junk', {'kind': 'stent', 'segments': ['sfa2']}]
        self.assertEqual([d['kind'] for d in cathlab.clean_devices(raw)], ['balloon', 'stent'])
        many = [{'kind': 'balloon'}] * (cathlab.MAX_DEVICES + 5)
        self.assertEqual(len(cathlab.clean_devices(many)), cathlab.MAX_DEVICES)
        self.assertEqual(cathlab.clean_devices({'kind': 'stent'}), [])

    def test_labels(self):
        self.assertEqual(cathlab.device_label({'kind': 'stent', 'subtype': 'des', 'diameter': 5, 'length': 80}),
                         'DES 5×80 მმ')
        self.assertEqual(cathlab.device_label({'kind': 'balloon', 'subtype': 'dcb', 'diameter': 5.5, 'length': 120,
                                               'pressure': 8}), 'DCB 5,5×120 მმ · 8 atm')
        rows = cathlab.devices_view([{'kind': 'stent', 'subtype': 'covered', 'deploy': 'self',
                                      'segments': ['sfa1', 'sfa2'], 'model': 'Viabahn'},
                                     {'kind': 'balloon', 'subtype': 'poba'}])
        self.assertEqual([r['no'] for r in rows], [1, 2])
        self.assertEqual(rows[0]['segments'], 'SFA პროქს. → SFA შუა')
        self.assertIn('თვითგაშლადი', rows[0]['details'])
        self.assertTrue(rows[1]['missing_segments'])

    def test_overlay_draws_devices_and_mirrors_badges(self):
        devices = [{'kind': 'balloon', 'subtype': 'dcb', 'segments': ['sfa2']},
                   {'kind': 'stent', 'subtype': 'des', 'segments': ['sfa2']},
                   {'kind': 'stent', 'subtype': 'bms', 'segments': []}]
        right = cathlab.overlay(devices, 'R', 600)
        left = cathlab.overlay(devices, 'L', 600)
        self.assertEqual(len(right['balloons']), 1)
        self.assertEqual(right['balloons'][0]['kind'], 'dcb')
        self.assertEqual(len(right['stents']), 1)
        self.assertEqual([b['no'] for b in right['badges']], [1, 2])   # the unplaced stent has no badge
        self.assertNotEqual(right['badges'][0]['y'], right['badges'][1]['y'])   # two devices on one segment
        self.assertAlmostEqual(left['badges'][0]['x'], 600 - right['badges'][0]['x'], places=0)


class ProcedureViewTests(PrivateMediaTest):

    def _case(self, staging=None):
        from ..models import Case
        return Case.objects.create(patient_name='ტესტი ტესტაძე', side='R', staging=staging or {})

    def test_create_edit_delete_and_case_page(self):
        from ..models import CaseProcedure
        segs = {'sfa2': {'stenosis': 'occlusion'}, 'pop1': {'stenosis': 'severe'}}
        case = self._case({'R': {'v': 2, 'segments': segs}})
        before = json.dumps(case.staging, sort_keys=True)

        page = self.client.get(reverse('case-procedure-new', args=[case.pk, 'R']))
        self.assertContains(page, 'id="pr-form"')
        self.assertContains(page, 'am-edit')
        devices = [{'kind': 'balloon', 'subtype': 'poba', 'diameter': '5', 'length': '120', 'pressure': '10',
                    'segments': ['sfa2']},
                   {'kind': 'stent', 'subtype': 'des', 'deploy': 'self', 'diameter': '5', 'length': '80',
                    'segments': ['sfa2', 'pop1'], 'model': '<b>X</b>'}]
        r = self.client.post(reverse('case-procedure-new', args=[case.pk, 'R']), {
            'performed_on': '2026-11-20', 'operator': str(self.user.pk), 'note': 'რადიალური',
            'devices': json.dumps(devices)})
        self.assertRedirects(r, reverse('case', args=[case.pk]) + '#procedures')
        proc = CaseProcedure.objects.get()
        self.assertEqual((proc.side, str(proc.performed_on), proc.operator, len(proc.devices)),
                         ('R', '2026-11-20', self.user, 2))
        case.refresh_from_db()
        self.assertEqual(json.dumps(case.staging, sort_keys=True), before)   # the angiography is untouched

        detail = self.client.get(reverse('case', args=[case.pk]))
        self.assertContains(detail, 'DES 5×80 მმ')
        self.assertContains(detail, 'am-proc-stent')
        self.assertContains(detail, '&lt;b&gt;X&lt;/b&gt;')
        self.assertNotContains(detail, '<b>X</b>')

        self.client.post(reverse('case-procedure-edit', args=[proc.pk]), {
            'performed_on': '2999-01-01', 'operator': '999999', 'devices': 'not json'})
        proc.refresh_from_db()
        self.assertEqual((str(proc.performed_on), proc.operator, proc.devices), ('2026-11-20', None, []))

        self.client.post(reverse('case-procedure-delete', args=[proc.pk]))
        self.assertFalse(CaseProcedure.objects.exists())

    def test_preview_returns_map_and_legend(self):
        case = self._case()
        r = self.client.post(reverse('case-procedure-new', args=[case.pk, 'L']), {
            'preview': '1', 'devices': json.dumps([{'kind': 'stent', 'subtype': 'des', 'segments': ['cfa']}])},
            HTTP_X_REQUESTED_WITH='XMLHttpRequest')
        data = r.json()
        self.assertIn('am-proc-badge', data['map_html'])
        self.assertIn('DES', data['legend_html'])
        from ..models import CaseProcedure
        self.assertFalse(CaseProcedure.objects.exists())

    def test_bad_side_and_login(self):
        case = self._case()
        self.assertEqual(self.client.get(reverse('case-procedure-new', args=[case.pk, 'X'])).status_code, 404)
        self.client.logout()
        r = self.client.get(reverse('case-procedure-new', args=[case.pk, 'R']))
        self.assertEqual(r.status_code, 302)

    def test_backup_includes_procedures(self):
        from ..views import BACKUP_MODELS
        self.assertIn('mdf.caseprocedure', BACKUP_MODELS)
