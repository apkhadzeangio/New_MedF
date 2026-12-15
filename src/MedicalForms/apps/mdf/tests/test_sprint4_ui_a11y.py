"""Sprint 4 tests: unified clinical CSS tokens, accessibility shell, mobile ergonomics, and A4 print isolation."""
import pathlib
import re

from django.contrib.auth.models import User
from django.test import TestCase
from django.urls import reverse
from django.utils import timezone

from ..models import ConsentForm, PreopPatient, StaffProfile

PROJECT_ROOT = pathlib.Path(__file__).resolve().parent.parent.parent.parent
UNIFIED_CSS = PROJECT_ROOT / 'static' / 'css' / 'unified-ui.css'
NAV_CSS = PROJECT_ROOT / 'static' / 'css' / 'nav-polish.css'

REQUIRED_CLIN_TOKENS = (
    '--clin-bg: #f3f5f8;',
    '--clin-surface: #ffffff;',
    '--clin-surface-subtle: #f8fafc;',
    '--clin-border: #cbd5e1;',
    '--clin-border-subtle: #e2e8f0;',
    '--clin-ink: #1B2437;',
    '--clin-muted: #525e72;',
    '--clin-primary: #12538a;',
    '--clin-primary-soft: #e9f3ff;',
    '--clin-normal: #14634b;',
    '--clin-normal-bg: #eaf7f0;',
    '--clin-normal-border: #a7f3d0;',
    '--clin-attention: #854500;',
    '--clin-attention-bg: #fff2d8;',
    '--clin-attention-border: #f5d08a;',
    '--clin-danger: #a31d2c;',
    '--clin-danger-bg: #fdecef;',
    '--clin-danger-border: #f5b8c2;',
    '--clin-info: #0c5686;',
    '--clin-info-bg: #e8f4fd;',
    '--clin-info-border: #b6dcf7;',
    '--clin-neutral: #435666;',
    '--clin-neutral-bg: #f1f5f9;',
    '--clin-neutral-border: #cbd5e1;',
    '--clin-focus: #0066b3;',
    '--clin-focus-dark: #7dd3fc;',
    '--ok: var(--clin-normal);',
)


class UnifiedCssContractTests(TestCase):

    def test_unified_ui_css_tokens_ergonomics_and_print_invariants(self):
        self.assertTrue(UNIFIED_CSS.is_file(), f'Missing {UNIFIED_CSS}')
        raw = UNIFIED_CSS.read_text(encoding='utf-8')
        self.assertLessEqual(len(raw.splitlines()), 300)
        code = re.sub(r'/\*.*?\*/', '', raw, flags=re.S)

        for token in REQUIRED_CLIN_TOKENS:
            self.assertIn(token, code)

        for snippet in (
            ':focus-visible',
            'prefers-reduced-motion: reduce',
            'font-variant-numeric: tabular-nums',
            '.skip-link',
            'main#main-content',
            '.x-list .row-grid',
            '.tw-pills',
            '.bd-check',
            '.bo-side',
            '.cs-tabs',
            '#flash-messages',
            'body:not(.cs-body)',
            '@media print',
        ):
            self.assertIn(snippet, code, f'Missing expected rule: {snippet}')

        # A4 print invariants: unified-ui.css must NEVER declare @page or touch .cs-page / .cs-sheet / .cf.
        self.assertNotIn('@page', code)
        self.assertNotIn('.cs-page', code)
        self.assertNotIn('.cs-sheet', code)
        self.assertNotRegex(code, r'(?<![a-zA-Z0-9_-])\.cf(?![a-zA-Z0-9_-])')

        # Multi-page print safety: break-inside: avoid must NEVER apply to .rp-paper or .x-card.
        for sel, body in re.findall(r'([^{}]+)\{([^{}]+)\}', code):
            if 'break-inside: avoid' in body:
                self.assertNotIn('.rp-paper', sel)
                self.assertNotIn('.x-card', sel)

        # M2 & M3 contrast and non-overlapping coarse touch hit-area guards.
        self.assertRegex(code, r'\.bd-none\s*\{[^}]*color:\s*var\(--clin-muted\)\s*!important;')
        self.assertRegex(code, r'\.bd-tasks\s*\{\s*gap:\s*12px;\s*\}')
        self.assertRegex(code, r'\.bd-check::before\s*\{[^}]*inset:\s*-6px\s+-10px;')

        # nav-polish.css aligns focus-visible dark token and preserves theme.css font-size on button.user.
        nav_raw = NAV_CSS.read_text(encoding='utf-8')
        self.assertLessEqual(len(nav_raw.splitlines()), 400)
        self.assertIn('button.user', nav_raw)
        self.assertIn('font-family: inherit; font-weight: inherit;', nav_raw)
        self.assertIn('--clin-focus-dark', nav_raw)


class Sprint4A11yAndPrintIsolationTests(TestCase):

    def setUp(self):
        self.doctor = User.objects.create_user('s4_doc', password='dummy-pass-1')
        StaffProfile.objects.create(user=self.doctor, display_name='ტესტ-ექიმი', role=StaffProfile.Role.DOCTOR)
        self.nurse = User.objects.create_user('s4_nurse', password='dummy-pass-1')
        StaffProfile.objects.create(user=self.nurse, display_name='ტესტ-ექთანი', role=StaffProfile.Role.NURSE)

    def test_authenticated_doctor_and_nurse_pages_have_a11y_shell(self):
        urls = [
            reverse('board'),
            reverse('preop'),
            reverse('cases'),
            reverse('consent-list'),
            reverse('blood-order'),
            reverse('niv-templates'),
        ]
        for user in (self.doctor, self.nurse):
            self.client.force_login(user)
            for url in urls:
                r = self.client.get(url)
                self.assertEqual(r.status_code, 200, f'{user.username} -> {url}')
                html = r.content.decode('utf-8')
                self.assertIn('css/nav-polish.css', html)
                self.assertIn('css/unified-ui.css', html)
                self.assertLess(html.index('css/nav-polish.css'), html.index('css/unified-ui.css'))
                self.assertIn('<a class="skip-link d-print-none" href="#main-content">', html)
                self.assertIn('<main id="main-content" tabindex="-1">', html)
                self.assertIn('<button type="button" class="user dropdown-toggle" id="userDrop"', html)
                self.assertNotIn('<a class="user dropdown-toggle"', html)

    def test_anonymous_login_page_has_a11y_shell(self):
        self.client.logout()
        r = self.client.get(reverse('login'))
        self.assertEqual(r.status_code, 200)
        html = r.content.decode('utf-8')
        self.assertIn('css/unified-ui.css', html)
        self.assertIn('<a class="skip-link d-print-none" href="#main-content">', html)
        self.assertIn('<main id="main-content" tabindex="-1">', html)
        self.assertEqual(html.count('<main'), 1)
        self.assertNotIn('id="userDrop"', html)

    def test_a4_print_isolation(self):
        self.client.force_login(self.doctor)
        patient = PreopPatient.objects.create(
            patient_name='ტესტაძე გიორგი',
            visit_date=timezone.localdate(),
            surgeon=self.doctor,
            created_by=self.doctor,
            updated_by=self.doctor,
        )
        r_passport = self.client.get(reverse('preop-passport', args=[patient.pk]))
        self.assertEqual(r_passport.status_code, 200)
        self.assertNotContains(r_passport, 'unified-ui.css')
        self.assertNotContains(r_passport, 'nav-polish.css')

        r_blood = self.client.post(reverse('blood-order-print'), {
            'patient_name': 'ტესტაძე გიორგი',
            'blood_group': 'A (II) Rh (+)',
            'date': '15.12.2026',
        })
        self.assertEqual(r_blood.status_code, 200)
        self.assertNotContains(r_blood, 'unified-ui.css')
        self.assertNotContains(r_blood, 'nav-polish.css')

        consent = ConsentForm.objects.create(
            name='საცდელი ოპერაცია',
            blocks=[{'title': 'გართულებები:', 'left': ['სისხლდენა'], 'right': []}],
        )
        r_consent = self.client.get(reverse('consent-sheet', args=[consent.pk]))
        self.assertEqual(r_consent.status_code, 200)
        self.assertContains(r_consent, '<body class="cs-body">')
        self.assertContains(r_consent, 'class="cs-page"')
        self.assertContains(r_consent, '@page { size: A4 portrait; margin: 12.7mm 12.7mm 12.7mm 25.4mm; }')
