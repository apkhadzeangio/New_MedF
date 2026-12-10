"""Staff accounts from the site: add with photo / password / role; nurses cannot manage or approve."""
import io

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from PIL import Image

from ..models import StaffProfile
from ..preop.views.parsers import is_doctor_user
from .helpers import PrivateMediaTest


def _png():
    buf = io.BytesIO()
    Image.new('RGB', (600, 600), (200, 220, 230)).save(buf, 'PNG')
    return SimpleUploadedFile('nurse.png', buf.getvalue(), content_type='image/png')


class StaffAccountTests(PrivateMediaTest):

    def setUp(self):
        super().setUp()
        StaffProfile.objects.create(user=self.user, display_name='ექიმი')   # existing profiles are doctors

    def test_doctor_adds_a_nurse_who_can_log_in_but_not_manage_or_approve(self):
        self.assertContains(self.client.get(reverse('niv-cover')), reverse('staff'))
        r = self.client.post(reverse('staff-new'), {
            'display_name': 'ტესტ-ექთანი', 'full_name': 'ექთანი ტესტაძე', 'username': 'test_nurse',
            'password': 'dummy-pass-1', 'role': 'nurse', 'photo': _png()})
        self.assertRedirects(r, reverse('staff'))
        nurse = get_user_model().objects.get(username='test_nurse')
        self.assertTrue(nurse.check_password('dummy-pass-1'))
        self.assertEqual((nurse.profile.display_name, nurse.profile.role, nurse.profile.show_on_login),
                         ('ტესტ-ექთანი', 'nurse', True))
        self.assertTrue(nurse.profile.photo.name.endswith('.jpg'))
        self.assertFalse(nurse.groups.filter(name='ექიმები').exists())
        self.client.logout()
        self.assertContains(self.client.get(reverse('login')), 'ტესტ-ექთანი')
        self.assertTrue(self.client.login(username='test_nurse', password='dummy-pass-1'))
        self.assertEqual(self.client.get(reverse('staff')).status_code, 403)
        self.assertFalse(is_doctor_user(nurse))
        self.assertTrue(is_doctor_user(self.user))

    def test_validation_edit_and_switch_off(self):
        r = self.client.post(reverse('staff-new'), {'display_name': 'x', 'username': 'has space',
                                                     'password': 'dummy', 'role': 'doctor'})
        self.assertContains(r, 'ჰარის გარეშე')
        r = self.client.post(reverse('staff-new'), {'display_name': 'x', 'username': self.user.username.upper(),
                                                     'password': 'dummy', 'role': 'doctor'})
        self.assertContains(r, 'უკვე დაკავებულია')
        self.client.post(reverse('staff-new'), {'display_name': 'ტესტ-ექიმი', 'username': 'test_doc',
                                                 'password': 'dummy-pass-2', 'role': 'doctor'})
        doc = StaffProfile.objects.get(user__username='test_doc')
        self.assertTrue(doc.user.groups.filter(name='ექიმები').exists())
        # edit: an empty password keeps the old one; role, visibility and active can change
        self.client.post(reverse('staff-edit', args=[doc.pk]), {
            'display_name': 'ტესტ ბ.', 'username': 'ignored', 'password': '', 'role': 'nurse', 'order': '3'})
        doc.refresh_from_db()
        doc.user.refresh_from_db()
        self.assertEqual((doc.display_name, doc.role, doc.order, doc.show_on_login, doc.user.is_active,
                          doc.user.username), ('ტესტ ბ.', 'nurse', 3, False, False, 'test_doc'))
        self.assertTrue(doc.user.check_password('dummy-pass-2'))
        # nobody can switch off their own account
        own = self.user.profile
        r = self.client.post(reverse('staff-edit', args=[own.pk]), {'display_name': 'ექიმი', 'password': '',
                                                                     'role': 'doctor'})
        self.assertContains(r, 'საკუთარ ანგარიშს ვერ გამორთავთ')
