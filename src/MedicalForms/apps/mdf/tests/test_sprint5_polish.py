"""Sprint 5 polish tests: /cases/ patient_name forwarding and consent sheet ?patient= back link."""
from urllib.parse import quote, urlencode

from django.contrib.auth.models import User
from django.test import TestCase
from django.urls import reverse

from ..models import Case, ConsentForm, StaffProfile


class Sprint5QuickLinkPolishTests(TestCase):

    def setUp(self):
        self.user = User.objects.create_user('s5_doc', password='dummy-pass-1')
        StaffProfile.objects.create(user=self.user, display_name='ტესტ-ექიმი', role=StaffProfile.Role.DOCTOR)
        self.client.force_login(self.user)

    def test_cases_forwards_patient_name_to_new_case_links_and_tabs_without_db_writes(self):
        patient = 'სატესტო პაციენტი 1'
        expected_new_qs = f'?{urlencode({"patient_name": patient})}'
        encoded_q = quote('სატესტო')
        encoded_patient = quote(patient)

        self.assertEqual(Case.objects.count(), 0)
        r = self.client.get(reverse('cases'), {'q': 'სატესტო', 'patient_name': patient})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(Case.objects.count(), 0)
        self.assertEqual(r.context['patient_name'], patient)
        self.assertEqual(r.context['new_case_qs'], expected_new_qs)
        self.assertContains(r, f'href="{reverse("case-new")}{expected_new_qs}">+ ახალი ქეისი</a>')
        self.assertContains(r, f'href="?s=open&q={encoded_q}&patient_name={encoded_patient}"')
        self.assertContains(r, f'href="?s=decided&q={encoded_q}&patient_name={encoded_patient}"')
        self.assertContains(r, f'href="?s=archived&q={encoded_q}&patient_name={encoded_patient}"')
        self.assertContains(r, f'<input type="hidden" name="patient_name" value="{patient}">')

        # Empty open list renders empty-state CTA with ?patient_name= forwarded.
        r_empty = self.client.get(reverse('cases'), {'patient_name': patient})
        self.assertEqual(r_empty.status_code, 200)
        self.assertEqual(Case.objects.count(), 0)
        self.assertContains(r_empty, f'href="{reverse("case-new")}{expected_new_qs}">დაამატეთ პირველი</a>')

        # Following the forwarded URL opens unsaved prefilled case form.
        r_form = self.client.get(f'{reverse("case-new")}{expected_new_qs}')
        self.assertEqual(r_form.status_code, 200)
        self.assertEqual(Case.objects.count(), 0)
        self.assertEqual(r_form.context['values']['patient_name'], patient)

    def test_cases_patient_name_escapes_xss_payloads(self):
        payload = '<script>alert(1)</script>"\''
        r = self.client.get(reverse('cases'), {'q': 'სატესტო', 'patient_name': payload})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(Case.objects.count(), 0)
        self.assertNotContains(r, '<script>alert(1)</script>')
        self.assertContains(r, '&lt;script&gt;alert(1)&lt;/script&gt;')

    def test_consent_sheet_back_link_preserves_patient_and_keeps_a4_print_intact(self):
        form = ConsentForm.objects.create(
            name='საცდელი ოპერაცია',
            blocks=[{'title': 'გართულებები:', 'left': ['სისხლდენა'], 'right': []}],
        )
        patient = 'სატესტო პაციენტი 1'
        r = self.client.get(reverse('consent-sheet', args=[form.pk]), {'patient': patient})
        self.assertEqual(r.status_code, 200)
        expected_back = f'{reverse("consent-list")}?patient={quote(patient)}'
        self.assertContains(r, f'href="{expected_back}">← ფურცლები</a>')
        self.assertContains(r, '<body class="cs-body">')
        self.assertContains(r, 'class="cs-page"')
        self.assertContains(r, '@page { size: A4 portrait; margin: 12.7mm 12.7mm 12.7mm 25.4mm; }')

        # Without ?patient=, back link remains clean /consent/.
        r_plain = self.client.get(reverse('consent-sheet', args=[form.pk]))
        self.assertEqual(r_plain.status_code, 200)
        self.assertContains(r_plain, f'href="{reverse("consent-list")}">← ფურცლები</a>')

    def test_consent_sheet_patient_escapes_xss_payloads(self):
        form = ConsentForm.objects.create(name='საცდელი ოპერაცია', blocks=[])
        payload = '<script>alert(1)</script>"\''
        r = self.client.get(reverse('consent-sheet', args=[form.pk]), {'patient': payload})
        self.assertEqual(r.status_code, 200)
        self.assertNotContains(r, '<script>alert(1)</script>')
        self.assertContains(r, '&lt;script&gt;alert(1)&lt;/script&gt;')
