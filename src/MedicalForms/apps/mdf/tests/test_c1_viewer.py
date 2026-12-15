"""ramaz.ge/1c/ proxy to the c1viewer Node service: login, blocked routes, pass-through."""
import io
import urllib.error
from email.message import Message
from unittest import mock

from django.contrib.auth.models import User
from django.test import TestCase
from django.urls import reverse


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

    def test_login_required(self):
        page = self.client.get('/1c/')
        self.assertEqual(page.status_code, 302)
        self.assertIn('next=/1c/', page['Location'])

    def test_forwards_get_with_query_and_marks_no_store(self):
        self.client.force_login(self.user)
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'{"items": []}')) as up:
            page = self.client.get('/1c/api/patients?q=%E1%83%90')
        self.assertEqual(page.status_code, 200)
        self.assertEqual(page.content, b'{"items": []}')
        self.assertEqual(page['Cache-Control'], 'no-store, private')
        req = up.call_args.args[0]
        self.assertEqual(req.full_url, 'http://127.0.0.1:3001/api/patients?q=%E1%83%90')
        self.assertEqual(req.get_method(), 'GET')

    def test_root_serves_spa(self):
        self.client.force_login(self.user)
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'<html>', ctype='text/html')) as up:
            page = self.client.get(reverse('c1-viewer'))
        self.assertEqual(page.status_code, 200)
        self.assertEqual(up.call_args.args[0].full_url, 'http://127.0.0.1:3001/')

    def test_internal_routes_and_writes_blocked(self):
        self.client.force_login(self.user)
        with mock.patch('urllib.request.urlopen') as up:
            self.assertEqual(self.client.post('/1c/internal/cache/refresh').status_code, 404)
            self.assertEqual(self.client.post('/1c/api/patients').status_code, 405)
            self.assertEqual(self.client.delete('/1c/api/patients/1').status_code, 405)
        up.assert_not_called()

    def test_preset_render_post_allowed(self):
        self.client.force_login(self.user)
        with mock.patch('urllib.request.urlopen', return_value=_Resp(b'{"ok": 1}')) as up:
            page = self.client.post('/1c/api/presets/quinton_v1/render', data='{"a": 1}',
                                    content_type='application/json')
        self.assertEqual(page.status_code, 200)
        self.assertEqual(up.call_args.args[0].data, b'{"a": 1}')

    def test_upstream_error_passes_status(self):
        self.client.force_login(self.user)
        err = urllib.error.HTTPError('u', 404, 'nf', Message(), io.BytesIO(b'{"error": "x"}'))
        with mock.patch('urllib.request.urlopen', side_effect=err):
            page = self.client.get('/1c/api/patients/zzz')
        self.assertEqual(page.status_code, 404)

    def test_service_down(self):
        self.client.force_login(self.user)
        with mock.patch('urllib.request.urlopen', side_effect=urllib.error.URLError('refused')):
            page = self.client.get('/1c/')
            api = self.client.get('/1c/api/health')
        self.assertEqual(page.status_code, 503)
        self.assertContains(page, 'მიუწვდომელია', status_code=503)
        self.assertEqual(api.status_code, 503)

    def test_old_portal_still_reachable(self):
        self.assertEqual(reverse('c1-emr'), '/1c-old/')
        self.assertEqual(reverse('emr-batch-print'), '/1c/batch-print/')
