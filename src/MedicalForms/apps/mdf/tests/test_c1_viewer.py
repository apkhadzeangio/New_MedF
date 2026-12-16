"""ramaz.ge/1c/ proxy to the c1viewer Node service: login, blocked routes, pass-through."""
import io
import time
import urllib.error
from email.message import Message
from unittest import mock

from django.contrib.auth.models import User
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.mdf import c1_viewer
from apps.mdf.c1_client import C1ODataError


class _Resp(io.BytesIO):
    def __init__(self, body, status=200, ctype='application/json'):
        super().__init__(body)
        self.status = status
        self.headers = Message()
        self.headers['Content-Type'] = ctype

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class C1ViewerProxyTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('viewer_test', password='dummy-pass-1')

    def login_all(self, at=None):
        self.client.force_login(self.user)
        session = self.client.session
        session[c1_viewer.SESSION_KEY] = {'user': 'c1_dummy', 'at': at or time.time()}
        session.save()

    def test_login_required(self):
        page = self.client.get('/1c/')
        self.assertEqual(page.status_code, 302)
        self.assertIn('next=/1c/', page['Location'])

    def test_forwards_get_with_query_and_marks_no_store(self):
        self.login_all()
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'{"items": []}')) as up:
            page = self.client.get('/1c/api/patients?q=%E1%83%90')
        self.assertEqual(page.status_code, 200)
        self.assertEqual(page.content, b'{"items": []}')
        self.assertEqual(page['Cache-Control'], 'no-store, private')
        req = up.call_args.args[0]
        self.assertEqual(req.full_url, 'http://127.0.0.1:3001/api/patients?q=%E1%83%90')
        self.assertEqual(req.get_method(), 'GET')

    def test_root_serves_spa(self):
        self.login_all()
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'<html>', ctype='text/html')) as up:
            page = self.client.get(reverse('c1-viewer'))
        self.assertEqual(page.status_code, 200)
        self.assertEqual(up.call_args.args[0].full_url, 'http://127.0.0.1:3001/')

    def test_internal_routes_and_writes_blocked(self):
        self.login_all()
        with mock.patch('urllib.request.urlopen') as up:
            self.assertEqual(self.client.post('/1c/internal/cache/refresh').status_code, 404)
            self.assertEqual(self.client.post('/1c/api/patients').status_code, 405)
            self.assertEqual(self.client.delete('/1c/api/patients/1').status_code, 405)
        up.assert_not_called()

    def test_preset_render_post_allowed(self):
        self.login_all()
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'{"ok": 1}')) as up:
            page = self.client.post('/1c/api/presets/quinton_v1/render', data='{"a": 1}',
                                    content_type='application/json')
        self.assertEqual(page.status_code, 200)
        self.assertEqual(up.call_args.args[0].data, b'{"a": 1}')

    def test_lab_assets_import_staff_only(self):
        self.login_all()
        with mock.patch('urllib.request.urlopen') as up:
            page = self.client.post('/1c/api/print/lab-assets/import', data='{"files": []}',
                                    content_type='application/json')
        self.assertEqual(page.status_code, 403)
        up.assert_not_called()

    def test_lab_assets_import_post_allowed_and_size_limited(self):
        self.login_all()
        self.user.is_staff = True
        self.user.save()
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'{"results": []}')) as up:
            page = self.client.post('/1c/api/print/lab-assets/import', data='{"files": []}',
                                    content_type='application/json')
            self.assertEqual(page.status_code, 200)
            self.assertEqual(up.call_args.args[0].full_url, 'http://127.0.0.1:3001/api/print/lab-assets/import')
            big = self.client.post('/1c/api/print/lab-assets/import', data='x' * (2 * 1024 * 1024 + 1),
                                   content_type='application/json')
            self.assertEqual(big.status_code, 413)
            self.assertEqual(self.client.post('/1c/api/print/lab-assets').status_code, 405)

    def test_upstream_error_passes_status(self):
        self.login_all()
        err = urllib.error.HTTPError('u', 404, 'nf', Message(), io.BytesIO(b'{"error": "x"}'))
        with mock.patch('urllib.request.urlopen', side_effect=err):
            page = self.client.get('/1c/api/patients/zzz')
        self.assertEqual(page.status_code, 404)

    def test_service_down(self):
        self.login_all()
        with mock.patch('urllib.request.urlopen', side_effect=urllib.error.URLError('refused')):
            page = self.client.get('/1c/')
            api = self.client.get('/1c/api/health')
        self.assertEqual(page.status_code, 503)
        self.assertContains(page, 'მიუწვდომელია', status_code=503)
        self.assertEqual(api.status_code, 503)

    def test_old_portal_still_reachable(self):
        self.assertEqual(reverse('c1-emr'), '/1c-old/')
        self.assertEqual(reverse('emr-batch-print'), '/1c/batch-print/')


@override_settings(C1_ODATA_URL='http://1c.invalid/odata')
class C1ViewerLoginTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('viewer_login', password='dummy-pass-1')
        self.client.force_login(self.user)

    def test_page_without_1c_login_goes_to_login_form(self):
        page = self.client.get('/1c/?ward=angio&x=1')
        self.assertEqual(page.status_code, 302)
        self.assertEqual(page['Location'], '/1c-login/?next=/1c/%3Fward%3Dangio%26x%3D1')
        api = self.client.get('/1c/api/health')
        self.assertEqual(api.status_code, 401)

    def test_assets_need_only_the_site_login(self):
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'js', ctype='text/javascript')):
            self.assertEqual(self.client.get('/1c/assets/index.js').status_code, 200)

    def test_good_1c_account_opens_screen_and_keeps_no_password(self):
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.verify_connection', return_value={'ok': True}):
            page = self.client.post('/1c-login/', {'username': 'doc1', 'password': 'dummy-1c',
                                                   'next': '/1c/?ward=angio'})
        self.assertRedirects(page, '/1c/?ward=angio', fetch_redirect_response=False)
        stored = self.client.session[c1_viewer.SESSION_KEY]
        self.assertEqual(stored['user'], 'doc1')
        self.assertNotIn('dummy-1c', str(dict(self.client.session)))

    def test_wrong_password_and_lockout(self):
        err = C1ODataError('bad', status=401)
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.verify_connection', side_effect=err):
            for _ in range(c1_viewer.MAX_FAILS):
                page = self.client.post('/1c-login/', {'username': 'doc1', 'password': 'nope'})
                self.assertContains(page, 'არასწორია')
            page = self.client.post('/1c-login/', {'username': 'doc1', 'password': 'nope'})
        self.assertEqual(page.status_code, 429)
        self.assertNotIn(c1_viewer.SESSION_KEY, self.client.session)

    def test_foreign_next_is_ignored(self):
        with mock.patch('apps.mdf.c1_client.C1ReadOnlyClient.verify_connection', return_value={'ok': True}):
            page = self.client.post('/1c-login/', {'username': 'doc1', 'password': 'x',
                                                   'next': 'https://evil.example/'})
        self.assertEqual(page['Location'], '/1c/')

    def test_login_expires_after_shift(self):
        session = self.client.session
        session[c1_viewer.SESSION_KEY] = {'user': 'doc1', 'at': time.time() - 13 * 3600}
        session.save()
        self.assertEqual(self.client.get('/1c/').status_code, 302)

    def test_logout_forgets_1c_login(self):
        session = self.client.session
        session[c1_viewer.SESSION_KEY] = {'user': 'doc1', 'at': time.time()}
        session.save()
        page = self.client.get('/1c-logout/')
        self.assertNotIn(c1_viewer.SESSION_KEY, self.client.session)
        self.assertContains(page, "indexOf('1c-1r:')")

    def test_login_page_and_signed_out_pages_forget_browser_data(self):
        self.assertContains(self.client.get('/1c-login/'), "indexOf('1c-1r:')")
        self.client.logout()
        self.assertContains(self.client.get('/'), "indexOf('1c-1r:')")
