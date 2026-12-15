"""Test runner that keeps date-pinned test modules on the day they were written.

The pre-op stress-test modules (test_preop_stress_fixes*.py) define a fixed TODAY and
build patients relative to it, while the views use the real date. As days pass those
HTTP checks start failing for no reason in the code. This runner freezes
django.utils.timezone.now (and so localdate) at noon of the module's TODAY for every
test class in such a module, including setUpClass / setUpTestData.

Any other test module can opt in the same way by defining TODAY (a date) and FREEZE_CLOCK = True.

Modules that also read the real date themselves (datetime.date.today(), datetime.now())
are left alone: freezing only timezone.now would put them out of step.
"""
import datetime
import inspect
import re
import sys
import unittest
from unittest import mock

from django.test.runner import DiscoverRunner
from django.utils import timezone

FROZEN_MODULE_PREFIX = 'apps.mdf.tests.test_preop_stress_fixes'
_REAL_CLOCK_RE = re.compile(r'date\.today\(\)|datetime\.now\(\)')
# Read the real clock only for a far-future date (a year ahead), which stays in the future
# when frozen, so freezing them is still correct.
_REAL_CLOCK_HARMLESS = {'apps.mdf.tests.test_preop_stress_fixes_r6'}
_pinned = {}


def pinned_day(module):
    """The module's TODAY when it is date-pinned and never reads the real clock, else None."""
    name = getattr(module, '__name__', '')
    if name not in _pinned:
        day = getattr(module, 'TODAY', None)
        opted_in = name.startswith(FROZEN_MODULE_PREFIX) or getattr(module, 'FREEZE_CLOCK', False) is True
        ok = opted_in and isinstance(day, datetime.date)
        if ok and name not in _REAL_CLOCK_HARMLESS:
            try:
                ok = not _REAL_CLOCK_RE.search(inspect.getsource(module))
            except (OSError, TypeError):
                ok = False
        _pinned[name] = day if ok else None
    return _pinned[name]


def _frozen_now(day):
    moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
    return lambda: moment


def freeze_class(cls, day):
    """Patch timezone.now for the whole life of a test class (idempotent)."""
    if getattr(cls, '_medf_frozen_on', None) == day:
        return
    original_setup, original_teardown = cls.setUpClass.__func__, cls.tearDownClass.__func__

    def setUpClass(klass):
        klass._medf_patcher = mock.patch('django.utils.timezone.now', new=_frozen_now(day))
        klass._medf_patcher.start()
        try:
            original_setup(klass)
        except Exception:
            klass._medf_patcher.stop()
            raise

    def tearDownClass(klass):
        try:
            original_teardown(klass)
        finally:
            klass._medf_patcher.stop()

    cls.setUpClass = classmethod(setUpClass)
    cls.tearDownClass = classmethod(tearDownClass)
    cls._medf_frozen_on = day


def _tests(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from _tests(item)
        else:
            yield item


class FrozenDateRunner(DiscoverRunner):
    def build_suite(self, *args, **kwargs):
        suite = super().build_suite(*args, **kwargs)
        for test in _tests(suite):
            day = pinned_day(sys.modules.get(type(test).__module__))
            if day:
                freeze_class(type(test), day)
        return suite
