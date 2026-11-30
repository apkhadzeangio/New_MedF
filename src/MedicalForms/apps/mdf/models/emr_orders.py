"""Stage II-B Inpatient Service/Lab (TerraLab) Orders & Medication Administration Record (MAR / ЛВН) models."""
from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class EmrServiceOrder(models.Model):
    """Diagnostic, laboratory (TerraLab), or consultation order (`Document_ЗаказПациента` hybrid equivalent)."""

    class OrderKind(models.TextChoices):
        LAB = 'lab', 'ლაბორატორია (TerraLab)'
        IMAGING = 'imaging', 'ინსტრუმენტული კვლევა'
        CONSULTATION = 'consultation', 'კონსულტაცია'
        PROCEDURE = 'procedure', 'სამკურნალო პროცედურა'

    class Status(models.TextChoices):
        ORDERED = 'ordered', 'დანიშნულია'
        IN_PROGRESS = 'in_progress', 'სრულდება'
        COMPLETED = 'completed', 'შესრულებულია'
        CANCELLED = 'cancelled', 'გაუქმებულია'

    class SyncStatus(models.TextChoices):
        LOCAL_ONLY = 'local_only', 'ლოკალური'
        QUEUED = 'queued', 'რიგშია 1C-სთვის'
        SYNCED = 'synced', 'სინქრონიზებულია 1C-ში'
        SYNC_ERROR = 'sync_error', '1C შეცდომა'

    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    order_kind = models.CharField('შეკვეთის ტიპი', max_length=24, choices=OrderKind.choices, default=OrderKind.LAB, db_index=True)
    status = models.CharField('სტატუსი', max_length=16, choices=Status.choices, default=Status.ORDERED, db_index=True)
    sync_status = models.CharField('1C სინქრონიზაცია', max_length=16, choices=SyncStatus.choices, default=SyncStatus.LOCAL_ONLY, db_index=True)

    cito = models.BooleanField('CITO / სასწრაფო', default=False)
    send_to_terralab = models.BooleanField('TerraLab-ში გაგზავნა', default=True)
    barcode = models.CharField('შტრიხკოდი', max_length=32, blank=True, default='', db_index=True)

    person_id = models.CharField('პირადი ნომერი', max_length=20, blank=True, default='', db_index=True)
    patient_name = models.CharField('პაციენტი', max_length=160)
    birth_date = models.CharField('დაბადების თარიღი', max_length=32, blank=True, default='')
    card_number = models.CharField('ისტორიის №', max_length=64, blank=True, default='', db_index=True)
    department_name = models.CharField('განყოფილება', max_length=160, blank=True, default='')

    c1_patient_key = models.CharField('1C პაციენტის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_card_key = models.CharField('1C ბარათის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_order_key = models.CharField('1C შეკვეთის გასაღები', max_length=36, blank=True, default='')

    diagnosis_code = models.CharField('ICD-10 კოდი', max_length=32, blank=True, default='')
    diagnosis_text = models.CharField('დიაგნოზი', max_length=255, blank=True, default='')
    clinical_note = models.CharField('კლინიკური შენიშვნა', max_length=255, blank=True, default='')
    items = models.JSONField('მომსახურებები', default=list, blank=True)

    ordered_at = models.DateTimeField('დანიშვნის დრო', default=timezone.now, db_index=True)
    ordered_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'emr_service_orders'
        ordering = ('-ordered_at', '-id')
        verbose_name = 'კვლევის / კონსულტაციის შეკვეთა'
        verbose_name_plural = 'კვლევების / კონსულტაციების შეკვეთები'

    def __str__(self) -> str:
        return f'{self.get_order_kind_display()} #{self.id} — {self.patient_name}'


class EmrInpatientMedOrder(models.Model):
    """Inpatient Medication Administration Record (`ЛистВрачебныхНазначенийСтационар` hybrid equivalent)."""

    class Status(models.TextChoices):
        ACTIVE = 'active', 'აქტიური'
        STOPPED = 'stopped', 'შეჩერებული'
        COMPLETED = 'completed', 'დასრულებული'

    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    person_id = models.CharField('პირადი ნომერი', max_length=20, blank=True, default='', db_index=True)
    patient_name = models.CharField('პაციენტი', max_length=160)
    card_number = models.CharField('ისტორიის №', max_length=64, blank=True, default='', db_index=True)
    department_name = models.CharField('განყოფილება', max_length=160, blank=True, default='')
    c1_patient_key = models.CharField('1C პაციენტის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_card_key = models.CharField('1C ბარათის გასაღები', max_length=36, blank=True, default='', db_index=True)

    drug_name = models.CharField('მედიკამენტი', max_length=200)
    dose = models.CharField('ერთჯერადი დოზა', max_length=80, blank=True, default='')
    route = models.CharField('შეყვანის გზა', max_length=40, default='p/o')
    frequency = models.CharField('გრაფიკი / ჯერადობა', max_length=80, default='1x დღეში')
    instructions = models.CharField('ინსტრუქცია', max_length=255, blank=True, default='')

    start_date = models.DateField('დაწყების თარიღი', default=timezone.localdate)
    end_date = models.DateField('დასრულების თარიღი', null=True, blank=True)
    status = models.CharField('სტატუსი', max_length=16, choices=Status.choices, default=Status.ACTIVE, db_index=True)
    administrations = models.JSONField('ექთნის შესრულების აღნიშვნები', default=list, blank=True)

    prescribed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    stopped_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    stopped_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'emr_inpatient_med_orders'
        ordering = ('status', '-start_date', '-id')
        verbose_name = 'სტაციონარული დანიშნულება (MAR)'
        verbose_name_plural = 'სტაციონარული დანიშნულებები (MAR)'
