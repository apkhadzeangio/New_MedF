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


class FollowUpLogicTests(SimpleTestCase):

    def test_treated_segments_and_duplex(self):
        from .. import followup
        segs = followup.treated_segments([{'segments': ['pop1', 'sfa2']}, {'segments': ['sfa2', 'bogus']}, 'x'])
        self.assertEqual(segs, ['sfa2', 'pop1'])
        rows = followup.clean_duplex([
            {'seg': 'pop1', 'psv': '210', 'psvr': '2,45', 'patency': 'restenosis'},
            {'seg': 'sfa2', 'psv': '', 'psvr': '', 'patency': ''},          # empty -> dropped
            {'seg': 'at1', 'psv': '100'},                                      # not treated -> dropped
            {'seg': 'sfa2', 'psv': '5000', 'psvr': '1.1', 'patency': 'weird'},
        ], segs)
        self.assertEqual(rows, [{'seg': 'sfa2', 'psv': None, 'psvr': 1.1, 'patency': ''},
                                {'seg': 'pop1', 'psv': 210, 'psvr': 2.45, 'patency': 'restenosis'}])

    def test_suggest_kind(self):
        import datetime

        from .. import followup
        d0 = datetime.date(2026, 1, 1)
        days = {3: 'control', 40: 'm1', 95: 'm3', 190: 'm6', 370: 'm12', 800: 'annual'}
        for n, kind in days.items():
            self.assertEqual(followup.suggest_kind(d0, d0 + datetime.timedelta(days=n)), kind)


class FollowUpViewTests(PrivateMediaTest):

    def _proc(self):
        import datetime

        from ..models import Case, CaseProcedure
        case = Case.objects.create(patient_name='ტესტი ტესტაძე', side='L')
        return CaseProcedure.objects.create(
            case=case, side='L', performed_on=datetime.date(2026, 10, 1),
            devices=[{'kind': 'stent', 'subtype': 'des', 'segments': ['sfa2', 'sfa3']}])

    def test_create_edit_show_and_delete(self):
        from ..models import FollowUpVisit
        proc = self._proc()
        page = self.client.get(reverse('case-visit-new', args=[proc.pk]))
        self.assertContains(page, 'name="psv_sfa2"')
        self.assertContains(page, 'name="pat_sfa3"')
        self.assertNotContains(page, 'name="psv_pop1"')
        r = self.client.post(reverse('case-visit-new', args=[proc.pk]), {
            'visited_on': '2026-11-02', 'kind': 'm1', 'abi': '0,92', 'tbi': '0.61', 'ap': '120', 'tp': '9999',
            'psv_sfa2': '185', 'psvr_sfa2': '2,6', 'pat_sfa2': 'restenosis', 'pat_sfa3': 'patent',
            'rutherford': '2', 'wound': '0', 'walking_m': '400', 'reintervention': 'yes', 'note': '<script>x</script>'})
        self.assertRedirects(r, reverse('case', args=[proc.case_id]) + f'#proc-{proc.pk}')
        v = FollowUpVisit.objects.get()
        self.assertEqual((v.kind, v.abi, v.tbi, v.ap, v.tp, v.rutherford, v.wound, v.walking_m, v.reintervention),
                         ('m1', 0.92, 0.61, 120, None, 2, 0, 400, 'yes'))
        self.assertEqual([d['seg'] for d in v.duplex], ['sfa2', 'sfa3'])

        detail = self.client.get(reverse('case', args=[proc.case_id]))
        self.assertContains(detail, 'fu-dx restenosis')
        self.assertContains(detail, 'ხელახალი ჩარევა')
        self.assertContains(detail, '&lt;script&gt;')
        self.assertNotContains(detail, '<script>x</script>')

        # a date before the procedure or in the future is not accepted; a bad kind is guessed from the date
        self.client.post(reverse('case-visit-edit', args=[v.pk]), {'visited_on': '2026-09-01', 'kind': 'zzz'})
        v.refresh_from_db()
        self.assertEqual((str(v.visited_on), v.kind, v.abi, v.duplex), ('2026-10-01', 'control', None, []))

        # the procedure cannot be deleted while it has visits
        self.client.post(reverse('case-procedure-delete', args=[proc.pk]))
        self.assertTrue(type(proc).objects.filter(pk=proc.pk).exists())
        self.client.post(reverse('case-visit-delete', args=[v.pk]))
        self.assertFalse(FollowUpVisit.objects.exists())
        self.client.post(reverse('case-procedure-delete', args=[proc.pk]))
        self.assertFalse(type(proc).objects.filter(pk=proc.pk).exists())

    def test_prefill_options_from_doppler(self):
        import datetime

        from ..models import DopplerStudy
        proc = self._proc()
        DopplerStudy.objects.create(case=proc.case, performed_on=datetime.date(2026, 11, 1), file='x.pdf',
                                    data={'indices': {'L': {'abi_pt': 0.88, 'abi_dp': 0.95, 'tbi': 0.6}},
                                          'pressures': {'L': {'pt': 120, 'dp': 130, 'toe': 70}}})
        page = self.client.get(reverse('case-visit-new', args=[proc.pk]))
        self.assertContains(page, 'id="fu-doppler"')
        self.assertContains(page, 'data-tp="70')

    def test_backup_includes_visits(self):
        from ..views import BACKUP_MODELS
        self.assertLess(BACKUP_MODELS.index('mdf.caseprocedure'), BACKUP_MODELS.index('mdf.followupvisit'))


class ScheduleTests(SimpleTestCase):

    def _proc(self, day, **kw):
        from types import SimpleNamespace
        return SimpleNamespace(performed_on=day, followup_closed=False, case_id=1, side='R', pk=1, **kw)

    def _visit(self, kind, day):
        from types import SimpleNamespace
        return SimpleNamespace(kind=kind, visited_on=day)

    def test_add_months_clamps_day(self):
        import datetime

        from .. import followup
        self.assertEqual(followup.add_months(datetime.date(2026, 1, 31), 1), datetime.date(2026, 2, 28))
        self.assertEqual(followup.add_months(datetime.date(2026, 11, 15), 3), datetime.date(2027, 2, 15))

    def test_statuses(self):
        import datetime

        from .. import followup
        d0 = datetime.date(2026, 1, 10)
        today = datetime.date(2026, 7, 1)          # ~5.7 months later
        visits = [self._visit('control', datetime.date(2026, 1, 12))]
        slots = {s['kind']: s for s in followup.schedule(self._proc(d0), visits, today)}
        self.assertEqual(slots['control']['status'], 'done')
        self.assertEqual(slots['m1']['due'], datetime.date(2026, 2, 10))
        self.assertEqual(slots['m1']['status'], 'overdue')
        self.assertEqual(slots['m3']['status'], 'overdue')
        self.assertEqual(slots['m6']['status'], 'due')         # 10.07, within two weeks
        self.assertEqual(followup.next_visit(list(slots.values()))['kind'], 'm6')
        self.assertEqual(slots['m12']['status'], 'planned')
        self.assertEqual(slots['annual']['due'], datetime.date(2028, 1, 10))
        # a later visit makes the skipped ones "missed", not overdue
        visits.append(self._visit('m6', datetime.date(2026, 6, 28)))
        slots = {s['kind']: s for s in followup.schedule(self._proc(d0), visits, today)}
        self.assertEqual((slots['m1']['status'], slots['m3']['status'], slots['m6']['status']),
                         ('missed', 'missed', 'done'))
        self.assertEqual(followup.next_visit(followup.schedule(self._proc(d0), visits, today))['kind'], 'm12')

    def test_annual_visits_keep_coming(self):
        import datetime

        from .. import followup
        d0 = datetime.date(2020, 3, 1)
        slots = followup.schedule(self._proc(d0), [], datetime.date(2026, 3, 15))
        annual = [s['due'] for s in slots if s['kind'] == 'annual']
        self.assertEqual(annual[0], datetime.date(2022, 3, 1))
        self.assertEqual(annual[-1], datetime.date(2027, 3, 1))   # the next one ahead is always listed


class ScheduleViewTests(PrivateMediaTest):

    def test_due_list_badge_supersede_and_close(self):
        import datetime

        from django.utils import timezone

        from ..models import Case, CaseProcedure, FollowUpVisit
        today = timezone.localdate()
        case = Case.objects.create(patient_name='ვადაგადაცილებული პაციენტი', side='R')
        old = CaseProcedure.objects.create(case=case, side='R', performed_on=today - datetime.timedelta(days=100),
                                           devices=[{'kind': 'stent', 'subtype': 'des', 'segments': ['sfa2']}])
        FollowUpVisit.objects.create(procedure=old, kind='control', visited_on=old.performed_on)
        page = self.client.get(reverse('cases-followup'))
        self.assertContains(page, 'ვადაგადაცილებული პაციენტი')
        self.assertContains(page, '?kind=m3')   # the current one, not the long-missed 1-month visit
        self.assertContains(self.client.get(reverse('cases')), 'fu-tab-n')
        detail = self.client.get(reverse('case', args=[case.pk]))
        self.assertContains(detail, 'fu-slot overdue')
        self.assertContains(self.client.get(reverse('case-visit-new', args=[old.pk]) + '?kind=m3'),
                            '<option value="m3" selected>')

        # a newer procedure on the same limb takes over the schedule
        new = CaseProcedure.objects.create(case=case, side='R', performed_on=today,
                                           devices=[{'kind': 'balloon', 'subtype': 'dcb', 'segments': ['sfa2']}])
        detail = self.client.get(reverse('case', args=[case.pk]))
        self.assertContains(detail, 'უფრო ახალი ინტერვენციაა')
        page = self.client.get(reverse('cases-followup') + '?all=1')
        self.assertContains(page, f'/cases/procedure/{new.pk}/visit/new/')
        self.assertNotContains(page, f'/cases/procedure/{old.pk}/visit/new/')

        # closing follow-up removes it from the list
        self.client.post(reverse('case-procedure-edit', args=[new.pk]), {
            'performed_on': str(today), 'devices': '[]', 'followup_closed': 'on'})
        new.refresh_from_db()
        self.assertTrue(new.followup_closed)
        page = self.client.get(reverse('cases-followup') + '?all=1')
        self.assertNotContains(page, 'ვადაგადაცილებული პაციენტი')


class TimelineTests(PrivateMediaTest):

    def test_charts_timeline_and_presentation(self):
        import datetime

        from .. import followup_charts
        from ..models import Case, CaseProcedure, DopplerStudy, FollowUpVisit
        case = Case.objects.create(patient_name='გრაფიკი ტესტაძე', side='R')
        proc = CaseProcedure.objects.create(case=case, side='R', performed_on=datetime.date(2026, 5, 20), devices=[
            {'kind': 'balloon', 'subtype': 'dcb', 'segments': ['sfa1']},
            {'kind': 'stent', 'subtype': 'des', 'segments': ['sfa3', 'pop1']}])
        DopplerStudy.objects.create(case=case, performed_on=datetime.date(2026, 5, 15), file='x.pdf',
                                    data={'indices': {'R': {'abi_pt': 0.52, 'tbi': 0.3}}})
        v1 = FollowUpVisit.objects.create(procedure=proc, kind='control', visited_on=datetime.date(2026, 5, 22),
                                          abi=0.98, duplex=[{'seg': 'sfa1', 'psvr': 1.2, 'patency': 'patent'}])
        v2 = FollowUpVisit.objects.create(procedure=proc, kind='m3', visited_on=datetime.date(2026, 8, 25), abi=0.8,
                                          duplex=[{'seg': 'sfa1', 'psvr': 2.7, 'patency': 'restenosis'},
                                                  {'seg': 'sfa3', 'patency': 'patent'},
                                                  {'seg': 'pop1', 'patency': 'occlusion'}])
        visits = [v1, v2]
        hemo = followup_charts.hemo_chart(case, proc, visits)
        abi = next(s for s in hemo['series'] if s['name'] == 'ABI')
        self.assertEqual([d['label'] for d in abi['dots']], ['0,52', '0,98', '0,8'])   # baseline first
        xs = [d['x'] for d in abi['dots']]
        self.assertTrue(xs[0] < hemo['proc_x'] < xs[1])                                  # procedure between
        psvr = followup_charts.psvr_chart(proc, visits)
        self.assertEqual([s['name'] for s in psvr['series']], ['SFA პროქს.'])
        self.assertIsNone(followup_charts.psvr_chart(proc, []))
        self.assertIsNone(followup_charts.hemo_chart(case, proc, []))

        tl = followup_charts.device_timeline(proc, visits)
        self.assertEqual([t['status'] for t in tl], [{}, {'1': 'patent'}, {'1': 'restenosis', '2': 'occlusion'}])

        detail = self.client.get(reverse('case', args=[case.pk]))
        self.assertContains(detail, f'data-timeline="tl-{proc.pk}"')
        self.assertContains(detail, 'ABI · TBI დროში')
        self.assertContains(detail, 'data-dev="2"')
        slide = self.client.get(reverse('cases-present') + f'?ids={case.pk}')
        self.assertContains(slide, 'pz-proc-slide')
        self.assertNotContains(slide, reverse('case-visit-edit', args=[v1.pk]))
