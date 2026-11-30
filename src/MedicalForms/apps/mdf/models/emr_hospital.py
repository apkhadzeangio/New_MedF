"""Stage III & IV Hospital Patient Registry, Inpatient ADT Movements, and Outpatient Queue models."""
from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class EmrPatientRegistry(models.Model):
    """Local-first Master Patient Index & Medical Card registry (1C `Catalog_Картотека` + `Catalog_МедицинскиеКарты`)."""

    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    person_id = models.CharField('პირადი ნომერი', max_length=20, blank=True, default='', db_index=True)
    patient_name = models.CharField('გვარი, სახელი', max_length=160, db_index=True)
    birth_date = models.DateField('დაბადების თარიღი', null=True, blank=True)
    gender = models.CharField('სქესი', max_length=16, blank=True, default='')
    phone = models.CharField('ტელეფონი', max_length=64, blank=True, default='')
    address = models.CharField('მისამართი', max_length=255, blank=True, default='')
    workplace = models.CharField('სამუშაო ადგილი', max_length=160, blank=True, default='')
    blood_group = models.CharField('სისხლის ჯგუფი / Rh', max_length=32, blank=True, default='')
    allergies = models.CharField('ალერგია', max_length=255, blank=True, default='')

    card_number = models.CharField('ისტორიის / ბარათის №', max_length=64, blank=True, default='', db_index=True)
    c1_patient_key = models.CharField('1C პაციენტის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_card_key = models.CharField('1C ბარათის გასაღები', max_length=36, blank=True, default='', db_index=True)
    sync_status = models.CharField('1C სინქრონიზაცია', max_length=16, default='local_only', db_index=True)

    registered_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'emr_patient_registry'
        ordering = ('-created_at', '-id')
        verbose_name = 'პაციენტის რეგისტრაცია (HIS)'
        verbose_name_plural = 'პაციენტების რეესტრი (HIS)'

    def __str__(self) -> str:
        return f'{self.patient_name} ({self.person_id or self.card_number})'


class EmrAdmissionMovement(models.Model):
    """Inpatient ADT movement (`Document_Госпитализация`, `Перевод...`, `ВыпискаИзСтационара` equivalent)."""

    class MovementType(models.TextChoices):
        ADMISSION = 'admission', 'ჰოსპიტალიზაცია (მიღება)'
        TRANSFER = 'transfer', 'გადაყვანა (განყოფილება / პალატა)'
        DOCTOR_CHANGE = 'doctor_change', 'მკურნალი ექიმის შეცვლა'
        DISCHARGE = 'discharge', 'სტაციონარიდან გაწერა'

    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    movement_type = models.CharField('მოძრაობის ტიპი', max_length=24, choices=MovementType.choices, db_index=True)
    event_at = models.DateTimeField('თარიღი და დრო', default=timezone.now, db_index=True)

    person_id = models.CharField('პირადი ნომერი', max_length=20, blank=True, default='', db_index=True)
    patient_name = models.CharField('პაციენტი', max_length=160)
    card_number = models.CharField('ისტორიის №', max_length=64, blank=True, default='', db_index=True)
    c1_patient_key = models.CharField('1C პაციენტის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_card_key = models.CharField('1C ბარათის გასაღები', max_length=36, blank=True, default='', db_index=True)

    c1_department_key = models.CharField('1C განყოფილების გასაღები', max_length=36, blank=True, default='')
    department_name = models.CharField('განყოფილება', max_length=160, blank=True, default='')
    c1_ward_key = models.CharField('1C პალატის გასაღები', max_length=36, blank=True, default='')
    ward_name = models.CharField('პალატა', max_length=80, blank=True, default='')
    c1_bed_key = models.CharField('1C საწოლის გასაღები', max_length=36, blank=True, default='')
    bed_name = models.CharField('საწოლი', max_length=80, blank=True, default='')

    attending_doctor_name = models.CharField('მკურნალი ექიმი', max_length=160, blank=True, default='')
    admission_kind = models.CharField('ჰოსპიტალიზაციის ტიპი', max_length=64, blank=True, default='გეგმიური')
    financing_source = models.CharField('დაფინანსების წყარო', max_length=80, blank=True, default='საყოველთაო ჯანდაცვა')
    case_number = models.CharField('ჯანდაცვის კეისის №', max_length=64, blank=True, default='')
    diagnosis_code = models.CharField('ICD-10 კოდი', max_length=32, blank=True, default='')
    diagnosis_text = models.CharField('დიაგნოზი', max_length=255, blank=True, default='')
    discharge_outcome = models.CharField('გამოსავალი', max_length=80, blank=True, default='')
    comment = models.CharField('შენიშვნა', max_length=255, blank=True, default='')

    is_active_stay = models.BooleanField('აქტიური ჰოსპიტალიზაცია', default=True, db_index=True)
    sync_status = models.CharField('1C სინქრონიზაცია', max_length=16, default='local_only', db_index=True)
    c1_doc_key = models.CharField('1C დოკუმენტის გასაღები', max_length=36, blank=True, default='')

    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = 'emr_admission_movements'
        ordering = ('-event_at', '-id')
        verbose_name = 'სტაციონარული მოძრაობა (ADT)'
        verbose_name_plural = 'სტაციონარული მოძრაობები (ADT)'


class EmrOutpatientVisit(models.Model):
    """Outpatient / Polyclinic appointment & visit slot (`Document_ТалонАмбулаторногоПациента` equivalent)."""

    class Status(models.TextChoices):
        SCHEDULED = 'scheduled', 'ჩაწერილია'
        ARRIVED = 'arrived', 'მოვიდა'
        COMPLETED = 'completed', 'დასრულდა'
        CANCELLED = 'cancelled', 'გაუქმდა'

    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    scheduled_at = models.DateTimeField('ვიზიტის დრო', db_index=True)
    visit_kind = models.CharField('ვიზიტის სახე', max_length=120, default='ანგიოქირურგის კონსულტაცია')
    status = models.CharField('სტატუსი', max_length=16, choices=Status.choices, default=Status.SCHEDULED, db_index=True)

    person_id = models.CharField('პირადი ნომერი', max_length=20, blank=True, default='', db_index=True)
    patient_name = models.CharField('პაციენტი', max_length=160)
    phone = models.CharField('ტელეფონი', max_length=64, blank=True, default='')
    c1_patient_key = models.CharField('1C პაციენტის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_card_key = models.CharField('1C ბარათის გასაღები', max_length=36, blank=True, default='')

    doctor_name = models.CharField('ექიმი / სპეციალისტი', max_length=160, blank=True, default='')
    cabinet = models.CharField('კაბინეტი', max_length=64, blank=True, default='')
    reason = models.CharField('მიმართვის მიზეზი / შენიშვნა', max_length=255, blank=True, default='')
    sync_status = models.CharField('1C სინქრონიზაცია', max_length=16, default='local_only', db_index=True)
    c1_talon_key = models.CharField('1C ტალონის გასაღები', max_length=36, blank=True, default='')

    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = 'emr_outpatient_visits'
        ordering = ('scheduled_at', 'id')
        verbose_name = 'ამბულატორიული ვიზიტი'
        verbose_name_plural = 'ამბულატორიული ვიზიტები'


class EmrVitalSign(models.Model):
    """Patient vitals & temperature sheet row (`ფიზიკალური მონაცემები` / `ПоказателиЗдоровья`)."""

    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    measured_at = models.DateTimeField('გაზომვის დრო', default=timezone.now, db_index=True)

    person_id = models.CharField('პირადი ნომერი', max_length=20, blank=True, default='', db_index=True)
    patient_name = models.CharField('პაციენტი', max_length=160)
    card_number = models.CharField('ისტორიის №', max_length=64, blank=True, default='')
    department_name = models.CharField('განყოფილება', max_length=160, blank=True, default='')
    c1_patient_key = models.CharField('1C პაციენტის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_card_key = models.CharField('1C ბარათის გასაღები', max_length=36, blank=True, default='', db_index=True)

    bp_sys = models.PositiveSmallIntegerField('სისტოლური წნევა (mmHg)', null=True, blank=True)
    bp_dia = models.PositiveSmallIntegerField('დიასტოლური წნევა (mmHg)', null=True, blank=True)
    hr = models.PositiveSmallIntegerField('პულსი (/წთ)', null=True, blank=True)
    spo2 = models.PositiveSmallIntegerField('SpO₂ (%)', null=True, blank=True)
    temp_c = models.FloatField('ტემპერატურა (°C)', null=True, blank=True)
    resp_rate = models.PositiveSmallIntegerField('სუნთქვის სიხშირე (/წთ)', null=True, blank=True)
    glucose_mmol = models.FloatField('გლუკოზა (mmol/L)', null=True, blank=True)
    diuresis_ml = models.IntegerField('დიურეზი (მლ)', null=True, blank=True)
    weight_kg = models.FloatField('წონა (კგ)', null=True, blank=True)
    note = models.CharField('შენიშვნა', max_length=200, blank=True, default='')

    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = 'emr_vital_signs'
        ordering = ('-measured_at', '-id')
        verbose_name = 'ფიზიკალური მონაცემი (ვიტალი)'
        verbose_name_plural = 'ფიზიკალური მონაცემები (ვიტალები)'


class EmrPostComment(models.Model):
    """Inline ward post row comment (`კომენტარი` column on `სტაციონარული განყოფილების პოსტი`)."""

    patient_ref = models.CharField('პაციენტის/ბარათის კოდი', max_length=80, unique=True, db_index=True)
    patient_name = models.CharField('პაციენტი', max_length=160, blank=True, default='')
    comment = models.CharField('კომენტარი', max_length=255, blank=True, default='')
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'emr_post_comments'
        verbose_name = 'პოსტის კომენტარი'
        verbose_name_plural = 'პოსტის კომენტარები'
