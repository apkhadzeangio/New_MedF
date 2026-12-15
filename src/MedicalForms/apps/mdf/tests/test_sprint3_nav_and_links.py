"""Sprint 3 tests: role-based header navigation and read-only GET quick-link prefill hooks."""
import datetime
from urllib.parse import quote, urlencode

from django.contrib.auth.models import User
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from ..models import Case, ConsentForm, NivForm, PreopPatient, StaffProfile


@override_settings(C1_ODATA_URL='', C1_PORTAL_ENABLED=True)
class RoleNavigationHeaderTests(TestCase):

    def setUp(self):
        self.doctor = User.objects.create_user('s3_doc', password='dummy-pass-1')
        StaffProfile.objects.create(user=self.doctor, display_name='ტესტ-ექიმი', role=StaffProfile.Role.DOCTOR)
        self.nurse = User.objects.create_user('s3_nurse', password='dummy-pass-1')
        StaffProfile.objects.create(user=self.nurse, display_name='ტესტ-ექთანი', role=StaffProfile.Role.NURSE)
        self.other = User.objects.create_user('s3_other', password='dummy-pass-1')
        StaffProfile.objects.create(user=self.other, display_name='ტესტ-სხვა', role=StaffProfile.Role.OTHER)
        self.admin = User.objects.create_superuser('s3_admin', 'admin@example.invalid', 'dummy-pass-1')
        self.no_profile = User.objects.create_user('s3_noprof', password='dummy-pass-1')

    def _keys(self, items):
        return [i['url_name'] for i in items]

    def test_doctor_menu_with_and_without_c1(self):
        self.client.force_login(self.doctor)
        r = self.client.get(reverse('board'))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            self._keys(r.context['nav_primary']),
            ['c1-viewer', 'board', 'preop', 'cases', 'niv-cover', 'niv-templates'],
        )
        self.assertEqual(
            self._keys(r.context['nav_more']),
            ['blood-order', 'consent-list', 'roster', 'rx-templates', 'rx-analysis'],
        )
        self.assertFalse(r.context['nav_more_active'])
        self.assertEqual(r.context['user_role_label'], 'ექიმი')
        self.assertContains(r, 'nav-polish.css')
        self.assertContains(r, 'class="dropdown nav-more-wrap"')
        self.assertContains(r, 'class="active" aria-current="page"')
        self.assertContains(r, reverse('my-photo'))
        self.assertContains(r, reverse('staff'))
        self.assertContains(r, reverse('quotes'))
        self.assertContains(r, reverse('backup-download'))
        self.assertContains(r, reverse('logout'))
        html = r.content.decode('utf-8')
        links_start = html.index('<div class="links">')
        links_end = html.index('</div>', links_start)
        more_start = html.index('<div class="dropdown nav-more-wrap">')
        self.assertGreater(more_start, links_end)
        # Ensure all 11 URLs are reachable in the rendered header.
        for item in r.context['nav_primary'] + r.context['nav_more']:
            self.assertContains(r, item['href'])

        with override_settings(C1_PORTAL_ENABLED=False, C1_ODATA_URL=''):
            r_no_c1 = self.client.get(reverse('board'))
            self.assertEqual(
                self._keys(r_no_c1.context['nav_primary']),
                ['board', 'preop', 'cases', 'niv-cover', 'niv-templates'],
            )
            self.assertEqual(len(r_no_c1.context['nav_more']), 5)
            self.assertNotContains(r_no_c1, '1C კლინიკა')

    def test_nurse_menu_with_and_without_c1(self):
        self.client.force_login(self.nurse)
        r = self.client.get(reverse('preop'))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            self._keys(r.context['nav_primary']),
            ['preop', 'board', 'niv-templates', 'blood-order', 'consent-list', 'c1-viewer'],
        )
        self.assertEqual(
            self._keys(r.context['nav_more']),
            ['niv-cover', 'cases', 'roster', 'rx-templates', 'rx-analysis'],
        )
        self.assertFalse(r.context['nav_more_active'])
        self.assertEqual(r.context['user_role_label'], 'ექთანი')
        self.assertContains(r, '<span class="nav-role-badge">ექთანი</span>')
        for item in r.context['nav_primary'] + r.context['nav_more']:
            self.assertContains(r, item['href'])

        with override_settings(C1_PORTAL_ENABLED=False, C1_ODATA_URL=''):
            r_no_c1 = self.client.get(reverse('preop'))
            self.assertEqual(len(r_no_c1.context['nav_primary']), 5)
            self.assertEqual(len(r_no_c1.context['nav_more']), 5)

    def test_other_superuser_and_no_profile_users_render_safely(self):
        cases = [
            (self.other, 'პერსონალი'),
            (self.admin, 'ადმინისტრატორი'),
            (self.no_profile, 'პერსონალი'),
        ]
        for user, expected_badge in cases:
            self.client.force_login(user)
            r = self.client.get(reverse('board'))
            self.assertEqual(r.status_code, 200, user.username)
            self.assertEqual(len(r.context['nav_primary']), 6)
            self.assertEqual(len(r.context['nav_more']), 5)
            self.assertEqual(r.context['user_role_label'], expected_badge)
            self.assertContains(r, f'<span class="nav-role-badge">{expected_badge}</span>')

    def test_nav_more_active_highlights_dropdown_button(self):
        self.client.force_login(self.doctor)
        r_doc = self.client.get(reverse('blood-order'))
        self.assertTrue(r_doc.context['nav_more_active'])
        self.assertContains(r_doc, 'class="nav-more-btn dropdown-toggle active"')
        self.assertContains(r_doc, 'class="dropdown-item active" href="/blood/" aria-current="page"')

        self.client.force_login(self.nurse)
        r_nurse = self.client.get(reverse('cases'))
        self.assertTrue(r_nurse.context['nav_more_active'])
        self.assertContains(r_nurse, 'class="nav-more-btn dropdown-toggle active"')
        self.assertContains(r_nurse, 'class="dropdown-item active" href="/cases/" aria-current="page"')


class QuickLinkReadOnlyPrefillTests(TestCase):

    def setUp(self):
        self.user = User.objects.create_user('s3_ql_doc', password='dummy-pass-1')
        StaffProfile.objects.create(user=self.user, display_name='ტესტ-ექიმი', role=StaffProfile.Role.DOCTOR)
        self.client.force_login(self.user)

    def test_preop_search_surfaces_off_week_patient_without_db_writes(self):
        off_week = timezone.localdate() + datetime.timedelta(days=21)
        p = PreopPatient.objects.create(
            patient_name='ტესტაძე გიორგი',
            visit_date=off_week,
            surgeon=self.user,
            created_by=self.user,
            updated_by=self.user,
        )
        before = PreopPatient.objects.count()
        r = self.client.get(reverse('preop'), {'q': 'ტესტაძე'})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(PreopPatient.objects.count(), before)
        self.assertEqual([m.pk for m in r.context['q_matches']], [p.pk])
        self.assertContains(r, 'ძებნის შედეგები (1)')
        self.assertContains(r, reverse('preop-patient', args=[p.pk]))
        self.assertContains(r, off_week.strftime('%d.%m.%Y'))

    def test_cases_search_auto_switches_to_decided_and_preserves_q_on_tabs(self):
        Case.objects.create(patient_name='საცდელი ნინო', status=Case.Status.OPEN, created_by=self.user)
        decided = Case.objects.create(
            patient_name='ტესტაძე გიორგი',
            status=Case.Status.DECIDED,
            decision='სტენტირება',
            created_by=self.user,
        )
        before = Case.objects.count()
        r = self.client.get(reverse('cases'), {'q': 'ტესტაძე'})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(Case.objects.count(), before)
        self.assertEqual(r.context['status'], Case.Status.DECIDED)
        self.assertEqual([c.pk for c in r.context['cases']], [decided.pk])
        tabs_by_key = {k: n for k, _lbl, n in r.context['tabs']}
        self.assertEqual(tabs_by_key, {'open': 0, 'decided': 1, 'archived': 0})
        encoded_q = quote('ტესტაძე')
        self.assertContains(r, f'href="?s=open&q={encoded_q}"')
        self.assertContains(r, f'href="?s=decided&q={encoded_q}"')

        # Explicit ?s=open respects the chosen tab even when open has 0 matches.
        r_explicit = self.client.get(reverse('cases'), {'s': 'open', 'q': 'ტესტაძე'})
        self.assertEqual(r_explicit.context['status'], Case.Status.OPEN)
        self.assertEqual(r_explicit.context['cases'], [])

        # New case GET prefill is unsaved.
        r_new = self.client.get(reverse('case-new'), {'patient_name': 'ტესტაძე გიორგი'})
        self.assertEqual(r_new.status_code, 200)
        self.assertEqual(Case.objects.count(), before)
        self.assertEqual(r_new.context['values']['patient_name'], 'ტესტაძე გიორგი')

    def test_niv_templates_carries_prefill_to_unsaved_niv_cover(self):
        params = {
            'q': 'ტესტაძე',
            'patient_name': 'ტესტაძე გიორგი',
            'dob': '01.02.1960',
            'card_number': 'T-901',
        }
        self.assertEqual(NivForm.objects.count(), 0)
        r_list = self.client.get(reverse('niv-templates'), params)
        self.assertEqual(r_list.status_code, 200)
        self.assertEqual(NivForm.objects.count(), 0)
        qs = r_list.context['new_niv_qs']
        expected_qs = urlencode({
            'patient_name': 'ტესტაძე გიორგი',
            'dob': '01.02.1960',
            'card_number': 'T-901',
        })
        self.assertEqual(qs, expected_qs)
        self.assertContains(r_list, f"{reverse('niv-cover')}?{expected_qs.replace('&', '&amp;')}")

        r_cover = self.client.get(f"{reverse('niv-cover')}?{qs}")
        self.assertEqual(r_cover.status_code, 200)
        self.assertEqual(NivForm.objects.count(), 0)
        niv = r_cover.context['niv']
        self.assertIsNone(niv.pk)
        self.assertEqual(niv.patient_name, 'ტესტაძე გიორგი')
        self.assertEqual(niv.dob, '01.02.1960')
        self.assertEqual(niv.card_number, 'T-901')
        self.assertContains(r_cover, 'value="ტესტაძე გიორგი"')
        self.assertContains(r_cover, 'value="01.02.1960"')
        self.assertContains(r_cover, 'value="T-901"')

    def test_blood_order_prefills_from_get_without_db_writes(self):
        before_niv = NivForm.objects.count()
        r = self.client.get(reverse('blood-order'), {
            'patient_name': 'ტესტაძე გიორგი',
            'dob': '01.02.1960',
            'card_number': 'T-901',
        })
        self.assertEqual(r.status_code, 200)
        self.assertEqual(NivForm.objects.count(), before_niv)
        form = r.context['form']
        self.assertEqual(form.initial['patient_name'], 'ტესტაძე გიორგი')
        self.assertEqual(form.initial['dob'], '01.02.1960')
        self.assertEqual(form.initial['card_number'], 'T-901')
        self.assertContains(r, 'ტესტაძე გიორგი')

    def test_consent_list_keeps_all_templates_and_carries_patient_to_sheet(self):
        f1 = ConsentForm.objects.create(name='საცდელი აორტის ოპერაცია', blocks=[{'title': 'გართულებები', 'left': ['ა'], 'right': []}])
        f2 = ConsentForm.objects.create(name='საცდელი კაროტიდის ოპერაცია', blocks=[])
        total_forms = ConsentForm.objects.count()

        r_list = self.client.get(reverse('consent-list'), {'patient': 'ტესტაძე გიორგი'})
        self.assertEqual(r_list.status_code, 200)
        self.assertEqual(ConsentForm.objects.count(), total_forms)
        self.assertEqual(len(r_list.context['forms']), total_forms)
        self.assertEqual(r_list.context['patient_prefill'], 'ტესტაძე გიორგი')
        self.assertContains(r_list, 'პაციენტი: ტესტაძე გიორგი')
        self.assertContains(r_list, '<input type="hidden" name="patient" value="ტესტაძე გიორგი">')
        encoded_patient = quote('ტესტაძე გიორგი')
        self.assertContains(r_list, f"{reverse('consent-sheet', args=[f1.pk])}?patient={encoded_patient}")
        self.assertContains(r_list, f"{reverse('consent-sheet', args=[f2.pk])}?patient={encoded_patient}")

        r_sheet = self.client.get(reverse('consent-sheet', args=[f1.pk]), {'patient': 'ტესტაძე გიორგი'})
        self.assertEqual(r_sheet.status_code, 200)
        self.assertEqual(ConsentForm.objects.count(), total_forms)
        self.assertEqual(r_sheet.context['patient_name'], 'ტესტაძე გიორგი')
        self.assertContains(r_sheet, 'id="cs-patient" maxlength="120" value="ტესტაძე გიორგი"')

    def test_anonymous_login_page_builds_nav_without_profile_errors(self):
        self.client.logout()
        r = self.client.get(reverse('login'))
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.context['nav_primary'])
        self.assertEqual(len(r.context['nav_more']), 5)
        self.assertEqual(r.context['user_role_label'], 'პერსონალი')

    def test_nurse_mode_preop_search_keeps_full_directory_and_prefills_q(self):
        nurse = User.objects.create_user('s3_nurse_ui', password='dummy-pass-1')
        StaffProfile.objects.create(
            user=nurse,
            display_name='ტესტ-ექთანი',
            role=StaffProfile.Role.NURSE,
            preop_ui_mode=StaffProfile.PreopUiMode.NEW,
        )
        today = timezone.localdate()
        p1 = PreopPatient.objects.create(
            patient_name='ტესტაძე გიორგი', visit_date=today, created_by=self.user, updated_by=self.user,
        )
        p2 = PreopPatient.objects.create(
            patient_name='საცდელი ნინო', visit_date=today, created_by=self.user, updated_by=self.user,
        )
        self.client.force_login(nurse)
        r = self.client.get(reverse('preop'), {'q': 'ტესტაძე'})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.context['q'], 'ტესტაძე')
        dir_ids = {item['p'].pk for item in r.context['nurse_queues']['directory']}
        self.assertEqual(dir_ids, {p1.pk, p2.pk})
        self.assertContains(r, 'id="nw-quick-search" value="ტესტაძე"')

    def test_quick_prefill_escapes_xss_payloads(self):
        payload = '<script>alert(1)</script>"\''
        form = ConsentForm.objects.create(name='საცდელი ოპერაცია', blocks=[])
        responses = [
            self.client.get(reverse('consent-list'), {'patient': payload}),
            self.client.get(reverse('consent-sheet', args=[form.pk]), {'patient': payload}),
            self.client.get(reverse('blood-order'), {'patient_name': payload}),
            self.client.get(reverse('niv-cover'), {'patient_name': payload}),
        ]
        for r in responses:
            self.assertEqual(r.status_code, 200)
            self.assertNotContains(r, '<script>alert(1)</script>')
            self.assertContains(r, '&lt;script&gt;alert(1)&lt;/script&gt;')

