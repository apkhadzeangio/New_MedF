"""Local-first Inpatient Clinical EMR models with 1C hybrid sync & revision audit."""
from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class EmrDocument(models.Model):
    """Clinical document authored in `ramaz.ge/1c/` (Daily Note, Operative Report, Form 100, Epicrisis, Form 066/u)."""

    class DocType(models.TextChoices):
        DAILY_NOTE = 'daily_note', 'დღიური ჩანაწერი'
        ADMISSION_EXAM = 'admission_exam', 'მიმღები ექიმის ჩანაწერი'
        OPERATIVE_REPORT = 'operative_report', 'ოპერაციის / ჩარევის ოქმი'
        CATHLAB_REPORT = 'cathlab_report', 'ოპერაციის ოქმი — კათლაბი'
        SURGICAL_BRIGADE = 'surgical_brigade', 'საოპერაციო ბრიგადა'
        ANESTHESIA_RECORD = 'anesthesia_record', 'გაუტკივარების ოქმი'
        MANIPULATION_REPORT = 'manipulation_report', 'მანიპულაციის ოქმი'
        TRANSFUSION_PROTOCOL = 'transfusion_protocol', 'სისხლის გადასხმის ოქმი'
        HISTOPATHOLOGY_REFERRAL = 'histopathology_referral', 'ჰისტომორფოლოგიური მიმართვა'
        FORM_100 = 'form_100', 'ფორმა № IV-100/ა'
        EPICRISIS = 'epicrisis', 'ეპიკრიზი'
        FORM_066 = 'form_066', 'ფორმა № 066/უ'
        CONSULTATION = 'consultation', 'კონსულტაცია'

    class Status(models.TextChoices):
        DRAFT = 'draft', 'შავი ვერსია'
        SIGNED = 'signed', 'დადასტურებული'
        CANCELLED = 'cancelled', 'გაუქმებული'

    class SyncStatus(models.TextChoices):
        LOCAL_ONLY = 'local_only', 'ლოკალური'
        QUEUED = 'queued', 'რიგშია 1C-სთვის'
        SYNCED = 'synced', 'სინქრონიზებულია 1C-ში'
        SYNC_ERROR = 'sync_error', '1C შეცდომა'

    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    doc_type = models.CharField('დოკუმენტის ტიპი', max_length=32, choices=DocType.choices, db_index=True)
    status = models.CharField('სტატუსი', max_length=16, choices=Status.choices, default=Status.DRAFT, db_index=True)
    sync_status = models.CharField(
        '1C სინქრონიზაცია',
        max_length=16,
        choices=SyncStatus.choices,
        default=SyncStatus.LOCAL_ONLY,
        db_index=True,
    )

    person_id = models.CharField('პირადი ნომერი', max_length=20, blank=True, default='', db_index=True)
    patient_name = models.CharField('პაციენტი', max_length=160)
    birth_date = models.CharField('დაბადების თარიღი', max_length=32, blank=True, default='')
    gender = models.CharField('სქესი', max_length=24, blank=True, default='')
    card_number = models.CharField('ისტორიის / ბარათის №', max_length=64, blank=True, default='', db_index=True)

    c1_patient_key = models.CharField('1C პაციენტის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_card_key = models.CharField('1C ბარათის გასაღები', max_length=36, blank=True, default='', db_index=True)
    c1_template_key = models.CharField('1C შაბლონის გასაღები', max_length=36, blank=True, default='')
    c1_meddoc_key = models.CharField('1C დოკუმენტის გასაღები', max_length=36, blank=True, default='')
    c1_cda_key = models.CharField('1C CDA გასაღები', max_length=36, blank=True, default='')

    title = models.CharField('სათაური', max_length=200)
    folder_name = models.CharField('საქაღალდე ისტორიაში', max_length=160, blank=True, default='2. სამედიცინო დოკუმენტები')
    doc_date = models.DateTimeField('დოკუმენტის თარიღი', default=timezone.now, db_index=True)
    department_name = models.CharField('განყოფილება', max_length=160, blank=True, default='')
    attending_doctor_name = models.CharField('პასუხისმგებელი ექიმი', max_length=160, blank=True, default='')

    icd10_codes = models.JSONField('ICD-10 დიაგნოზები', default=list, blank=True)
    ncsp_codes = models.JSONField('NCSP ჩარევები', default=list, blank=True)
    structured_data = models.JSONField('სტრუქტურირებული ველები', default=dict, blank=True)
    rendered_text = models.TextField('სრული ტექსტი', blank=True, default='')

    revision_number = models.PositiveIntegerField('ვერსია', default=1)
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    signed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    signed_at = models.DateTimeField('დადასტურების დრო', null=True, blank=True)
    synced_at = models.DateTimeField('1C სინქრონიზაციის დრო', null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'emr_documents'
        ordering = ('-doc_date', '-id')
        verbose_name = 'კლინიკური დოკუმენტი (EMR)'
        verbose_name_plural = 'კლინიკური დოკუმენტები (EMR)'

    def __str__(self) -> str:
        return f'{self.title} — {self.patient_name} ({self.doc_date:%d.%m.%Y})'


class EmrDocumentRevision(models.Model):
    """Immutable audit snapshot created whenever an EMR document is saved, signed, or reopened."""

    document = models.ForeignKey(EmrDocument, on_delete=models.CASCADE, related_name='revisions')
    revision_number = models.PositiveIntegerField('ვერსია')
    status = models.CharField('სტატუსი', max_length=16)
    action = models.CharField('ქმედება', max_length=32, default='save')
    structured_data = models.JSONField('სტრუქტურირებული ველები', default=dict, blank=True)
    icd10_codes = models.JSONField('ICD-10 დიაგნოზები', default=list, blank=True)
    ncsp_codes = models.JSONField('NCSP ჩარევები', default=list, blank=True)
    rendered_text = models.TextField('სრული ტექსტი', blank=True, default='')
    reason = models.CharField('შენიშვნა / მიზეზი', max_length=255, blank=True, default='')
    changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    changed_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        db_table = 'emr_document_revisions'
        ordering = ('-revision_number', '-id')
        verbose_name = 'დოკუმენტის ვერსია (EMR)'
        verbose_name_plural = 'დოკუმენტის ვერსიები (EMR)'


class EmrSyncLog(models.Model):
    """PII-free audit log of 1C hybrid write-back attempts for an `EmrDocument`."""

    document = models.ForeignKey(EmrDocument, on_delete=models.CASCADE, related_name='sync_logs')
    mode = models.CharField('რეჟიმი', max_length=24, default='off')
    ok = models.BooleanField('წარმატებული', default=False)
    http_status = models.PositiveSmallIntegerField('HTTP კოდი', default=0)
    c1_meddoc_key = models.CharField('1C დოკუმენტის გასაღები', max_length=36, blank=True, default='')
    c1_cda_key = models.CharField('1C CDA გასაღები', max_length=36, blank=True, default='')
    detail = models.CharField('დეტალი', max_length=255, blank=True, default='')
    triggered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    created_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        db_table = 'emr_sync_logs'
        ordering = ('-created_at', '-id')
        verbose_name = '1C სინქრონიზაციის ჟურნალი'
        verbose_name_plural = '1C სინქრონიზაციის ჟურნალი'
