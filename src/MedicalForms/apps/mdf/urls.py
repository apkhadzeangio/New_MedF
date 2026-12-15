"""Domain-grouped URL routing for the MedicalForms (`mdf`) application."""
from django.urls import path

from . import (
    blood,
    board,
    c1_bridge,
    c1_emr_views,
    c1_viewer,
    cases,
    consent,
    duty,
    medicines,
    preop,
    pwa,
    quotes,
    roster,
    staff,
    views,
)
from .emr import his_views, parity_views, views as emr_views
from .preop.views import c1_labs as preop_c1_labs

AUTH_URLS = [
    path('', views.LoginView.as_view(), name='login'),
    path('manifest.webmanifest', pwa.manifest, name='pwa-manifest'),
    path('sw.js', pwa.service_worker, name='pwa-sw'),
    path('logout/', views.LogoutView.as_view(), name='logout'),
    path('me/photo/', views.PhotoView.as_view(), name='my-photo'),
]

# Prescription = front side of NIV-300-9/a (the printed state form)
PRESCRIPTION_URLS = [
    path('niv-300-9-a/cover/', views.NivFormCoverView.as_view(), name='niv-cover'),
    path('niv-300-9-a/cover/print/', views.NivDocumentView.as_view(), name='print-niv-cover'),
    path('niv-300-9-a/create/', views.NivTemplateCreateView.as_view(), name='niv-create'),
    path('niv-300-9-a/delete/<int:pk>/', views.NivTemplateDeleteView.as_view(), name='niv-delete'),
    path('niv-300-9-a/templates/', views.NivTemplateListView.as_view(), name='niv-templates'),
    path('niv-export/', views.NivDocumentView.as_view(), name='niv-export'),
]

# Templates = reusable medicine sets & catalog maintenance
TEMPLATE_URLS = [
    path('templates/', views.TemplateListView.as_view(), name='rx-templates'),
    path('analysis/', views.NosologyAnalysisView.as_view(), name='rx-analysis'),
    path('templates/from-analysis/', views.TemplateFromAnalysisView.as_view(), name='rx-template-from-analysis'),
    path('templates/save/', views.TemplateSaveView.as_view(), name='rx-template-save'),
    path('templates/from/<int:pk>/', views.TemplateFromPrescriptionView.as_view(), name='rx-template-from'),
    path('templates/<int:pk>/rename/', views.TemplateRenameView.as_view(), name='rx-template-rename'),
    path('templates/<int:pk>/delete/', views.TemplateDeleteView.as_view(), name='rx-template-delete'),
    path('templates/<int:pk>/used/', views.TemplateUsedView.as_view(), name='rx-template-used'),
    path('medicines/duplicates/', medicines.DuplicatesView.as_view(), name='medicine-duplicates'),
]

# Informed consent sheets for operations (NIV-300-12/a)
CONSENT_URLS = [
    path('consent/', consent.ConsentListView.as_view(), name='consent-list'),
    path('consent/new/', consent.ConsentCreateView.as_view(), name='consent-new'),
    path('consent/<int:pk>/', consent.ConsentSheetView.as_view(), name='consent-sheet'),
    path('consent/<int:pk>/save/', consent.ConsentSaveView.as_view(), name='consent-save'),
    path('consent/<int:pk>/delete/', consent.ConsentDeleteView.as_view(), name='consent-delete'),
]

# Duty roster (one surgeon per day), quotes, and blood order blank
ROSTER_AND_AUX_URLS = [
    path('roster/', roster.RosterMonthView.as_view(), name='roster'),
    path('roster/generate/', roster.RosterGenerateView.as_view(), name='roster-generate'),
    path('roster/people/', roster.RosterPeopleView.as_view(), name='roster-people'),
    path('roster/print/', roster.RosterPrintView.as_view(), name='roster-print'),
    path('roster/day/<str:day>/', roster.RosterDayView.as_view(), name='roster-day'),
    path('quotes/', quotes.QuotesView.as_view(), name='quotes'),
    path('blood/', blood.BloodOrderView.as_view(), name='blood-order'),
    path('blood/print/', blood.BloodOrderPrintView.as_view(), name='blood-order-print'),
]

# Clinical cases, photos, Doppler PDFs, and GLASS/WIfI staging
CASE_URLS = [
    path('staff/', staff.StaffListView.as_view(), name='staff'),
    path('staff/new/', staff.StaffFormView.as_view(), name='staff-new'),
    path('staff/<int:pk>/', staff.StaffFormView.as_view(), name='staff-edit'),
    path('cases/', cases.CaseListView.as_view(), name='cases'),
    path('cases/new/', cases.CaseFormView.as_view(), name='case-new'),
    path('cases/present/', cases.PresentView.as_view(), name='cases-present'),
    path('cases/followup/', cases.FollowUpDueView.as_view(), name='cases-followup'),
    path('cases/<int:pk>/', cases.CaseView.as_view(), name='case'),
    path('cases/<int:pk>/edit/', cases.CaseFormView.as_view(), name='case-edit'),
    path('cases/<int:pk>/photos/', cases.PhotoUploadView.as_view(), name='case-photos'),
    path('cases/<int:pk>/decision/', cases.DecisionView.as_view(), name='case-decision'),
    path('cases/<int:pk>/delete/', cases.CaseDeleteView.as_view(), name='case-delete'),
    path('cases/<int:pk>/staging/<str:side>/', cases.StagingView.as_view(), name='case-staging'),
    path('cases/<int:pk>/wifi/<str:side>/', cases.WifiView.as_view(), name='case-wifi'),
    path('cases/<int:pk>/procedure/<str:side>/new/', cases.ProcedureFormView.as_view(), name='case-procedure-new'),
    path('cases/procedure/<int:proc_pk>/edit/', cases.ProcedureFormView.as_view(), name='case-procedure-edit'),
    path('cases/procedure/<int:proc_pk>/delete/', cases.ProcedureDeleteView.as_view(), name='case-procedure-delete'),
    path('cases/procedure/<int:proc_pk>/visit/new/', cases.FollowUpFormView.as_view(), name='case-visit-new'),
    path('cases/visit/<int:visit_pk>/edit/', cases.FollowUpFormView.as_view(), name='case-visit-edit'),
    path('cases/visit/<int:visit_pk>/delete/', cases.FollowUpDeleteView.as_view(), name='case-visit-delete'),
    path('cases/<int:pk>/doppler/', cases.DopplerUploadView.as_view(), name='case-doppler'),
    path('cases/doppler/<int:pk>/edit/', cases.DopplerEditView.as_view(), name='doppler-edit'),
    path('cases/doppler/<int:pk>/file/', cases.DopplerFileView.as_view(), name='doppler-file'),
    path('cases/photo/<int:pk>/', cases.PhotoView.as_view(), name='case-photo'),
    path('cases/photo/<int:pk>/thumb/', cases.PhotoView.as_view(), {'size': 'thumb'}, name='case-photo-thumb'),
    path('cases/photo/<int:pk>/edit/', cases.PhotoEditView.as_view(), name='case-photo-edit'),
]

# Inpatient board (ICU + ward) and handover reports
BOARD_URLS = [
    path('board/', board.BoardView.as_view(), name='board'),
    path('board/print/', board.BoardPrintView.as_view(), name='board-print'),
    path('board/stats/', board.StatsView.as_view(), name='board-stats'),
    path('board/seen/', board.SeenAllView.as_view(), name='board-seen'),
    path('board/patient/new/', board.PatientFormView.as_view(), name='board-patient-new'),
    path('board/patient/<int:pk>/', board.PatientView.as_view(), name='board-patient'),
    path('board/patient/<int:pk>/edit/', board.PatientFormView.as_view(), name='board-patient-edit'),
    path('board/patient/<int:pk>/write/', board.EntryAddView.as_view(), name='board-entry-add'),
    path('board/patient/<int:pk>/<str:action>/', board.PatientMoveView.as_view(), name='board-patient-move'),
    path('board/entry/<int:pk>/edit/', board.EntryEditView.as_view(), name='board-entry-edit'),
    path('board/task/<int:pk>/done/', board.TaskDoneView.as_view(), name='board-task-done'),
    path('board/discharged/', board.DischargedView.as_view(), name='board-discharged'),
    path('board/report/', board.ReportView.as_view(), name='board-report'),
    path('board/reports/', board.ReportListView.as_view(), name='board-reports'),
    path('board/reports/<int:pk>/', board.SavedReportView.as_view(), name='board-report-saved'),
    path('board/reports/<int:pk>/print/', board.ReportPrintView.as_view(), name='board-report-print'),
]

# Legacy on-duty doctor's notes (kept readable, no longer in the menu)
DUTY_URLS = [
    path('duty/', duty.DutyIndexView.as_view(), name='duty-index'),
    path('duty/new/', duty.DutyNoteEditView.as_view(), name='duty-new'),
    path('duty/note/<int:pk>/', duty.DutyNoteEditView.as_view(), name='duty-note'),
    path('duty/note/<int:pk>/print/', duty.DutyPrintView.as_view(), name='duty-note-print'),
    path('duty/<str:day>/', duty.DutyDayView.as_view(), name='duty-day'),
    path('duty/<str:day>/print/', duty.DutyPrintView.as_view(), name='duty-day-print'),
]

# Preoperative assessment (Tweek-style weekly calendar + nurse POA + cardiology audit)
PREOP_URLS = [
    path('preop/', preop.PreopWeekView.as_view(), name='preop'),
    path('preop/ui-mode/', preop.PreopUiModeView.as_view(), name='preop-ui-mode'),
    path('preop/register/', preop.PreopNurseRegisterView.as_view(), name='preop-nurse-register'),
    path('preop/audit/', preop.PreopAuditView.as_view(), name='preop-audit'),
    path('preop/rules/', preop.PreopRulesView.as_view(), name='preop-rules'),
    path('preop/vignettes/', preop.PreopVignettesView.as_view(), name='preop-vignettes'),
    path('preop/changelog/', preop.PreopChangelogView.as_view(), name='preop-changelog'),
    path('preop/new/', preop.PreopCreateView.as_view(), name='preop-new'),
    path('preop/<int:pk>/', preop.PreopPatientView.as_view(), name='preop-patient'),
    path('preop/<int:pk>/self-link-sent/', preop.PreopNurseSelfFillSentView.as_view(), name='preop-self-link-sent'),
    path('preop/<int:pk>/med-call/', preop.PreopNurseMedCallView.as_view(), name='preop-med-call'),
    path('preop/<int:pk>/reschedule/', preop.PreopNurseRescheduleView.as_view(), name='preop-reschedule'),
    path('preop/<int:pk>/patient-guide/', preop.PreopNursePassportGuideView.as_view(), name='preop-patient-guide'),
    path('preop/<int:pk>/passport/', preop.PreopPassportView.as_view(), name='preop-passport'),
    path('preop/<int:pk>/admit-board/', preop.PreopBoardHandoffView.as_view(), name='preop-admit-board'),
    path('preop/fill/<str:token>/', preop.PreopSelfFillView.as_view(), name='preop-self-fill'),
    path('preop/<int:pk>/move/', preop.PreopMoveView.as_view(), name='preop-move'),
    path('preop/<int:pk>/files/', preop.PreopFileUploadView.as_view(), name='preop-files'),
    path('preop/<int:pk>/c1-labs/', preop_c1_labs.preop_c1_labs_preview, name='preop-c1-labs'),
    path('preop/<int:pk>/c1-labs/attach/', preop_c1_labs.preop_c1_labs_attach, name='preop-c1-labs-attach'),
    path('preop/<int:pk>/c1-labs/apply/', preop_c1_labs.preop_c1_labs_apply, name='preop-c1-labs-apply'),
    path('preop/file/<int:pk>/', preop.PreopFileView.as_view(), name='preop-file'),
    path('preop/file/<int:pk>/thumb/', preop.PreopFileView.as_view(), {'size': 'thumb'}, name='preop-file-thumb'),
    path('preop/file/<int:pk>/delete/', preop.PreopFileDeleteView.as_view(), name='preop-file-delete'),
]

API_URLS = [
    path('api/medicines/', views.MedicineAPIView.as_view(), name='medicines'),
    path('api/notes/', views.NoteAPIView.as_view(), name='notes'),
    path('api/1c/ping/', c1_bridge.ping, name='c1-ping'),
    path('api/1c/login/', c1_bridge.login_1c, name='c1-login'),
    path('api/1c/logout/', c1_bridge.logout_1c, name='c1-logout'),
    path('api/1c/search/', c1_bridge.search, name='c1-search'),
    path('api/1c/patient/', c1_bridge.patient, name='c1-patient'),
    path('api/1c/labs/', c1_bridge.labs, name='c1-labs'),
    path('api/1c/dopplers/', c1_bridge.dopplers, name='c1-dopplers'),
    path('api/1c/file/', c1_bridge.file_view, name='c1-file'),
    path('api/1c/doc/', c1_bridge.doc_view, name='c1-doc'),
    path('1c-old/', c1_emr_views.emr_portal, name='c1-emr'),
    path('api/1c/emr/lookups/', c1_emr_views.emr_lookups, name='c1-emr-lookups'),
    path('api/1c/emr/inpatients/', c1_emr_views.emr_inpatients, name='c1-emr-inpatients'),
    path('api/1c/emr/patients/', c1_emr_views.emr_patients_search, name='c1-emr-patients'),
    path('api/1c/emr/local-docs/', c1_emr_views.emr_local_docs, name='c1-emr-local-docs'),
    path('api/1c/emr/patient/', c1_emr_views.emr_patient_overview, name='c1-emr-patient'),
    path('api/1c/emr/meddoc/', c1_emr_views.emr_meddoc_detail, name='c1-emr-meddoc'),
    path('api/1c/emr/form066/', c1_emr_views.emr_form066_detail, name='c1-emr-form066'),
    path('api/1c/emr/templates/', c1_emr_views.emr_templates_list, name='c1-emr-templates'),
    path('api/1c/emr/template/', c1_emr_views.emr_template_detail, name='c1-emr-template'),
    path('api/1c/emr/icd10/', c1_emr_views.emr_icd10_search, name='c1-emr-icd10'),
    path('api/1c/emr/schemas/', emr_views.emr_schemas_view, name='emr-schemas'),
    path('api/1c/emr/local-docs/', emr_views.emr_local_docs_view, name='emr-local-docs'),
    path('api/1c/emr/ncsp/', emr_views.emr_ncsp_view, name='emr-ncsp'),
    path('api/1c/emr/phrases/', emr_views.emr_phrases_view, name='emr-phrases'),
    path('api/1c/emr/autofill/', emr_views.emr_autofill_view, name='emr-autofill'),
    path('api/1c/emr/doc/save/', emr_views.emr_doc_save, name='emr-doc-save'),
    path('api/1c/emr/doc/<uuid:doc_uuid>/', emr_views.emr_doc_detail, name='emr-doc-detail'),
    path('api/1c/emr/doc/<uuid:doc_uuid>/sign/', emr_views.emr_doc_sign, name='emr-doc-sign'),
    path('api/1c/emr/doc/<uuid:doc_uuid>/reopen/', emr_views.emr_doc_reopen, name='emr-doc-reopen'),
    path('api/1c/emr/doc/<uuid:doc_uuid>/sync/', emr_views.emr_doc_sync, name='emr-doc-sync'),
    path('1c/doc/<uuid:doc_uuid>/print/', emr_views.emr_doc_print, name='emr-doc-print'),
    path('api/1c/emr/services/', his_views.his_services_search, name='emr-services'),
    path('api/1c/emr/orders/', his_views.his_patient_orders, name='emr-orders'),
    path('api/1c/emr/orders/create/', his_views.his_order_create, name='emr-order-create'),
    path('api/1c/emr/orders/<uuid:order_uuid>/status/', his_views.his_order_status, name='emr-order-status'),
    path('1c/order/<uuid:order_uuid>/print/', his_views.his_order_print, name='emr-order-print'),
    path('api/1c/emr/mar/', his_views.his_patient_mar, name='emr-mar'),
    path('api/1c/emr/mar/add/', his_views.his_mar_add, name='emr-mar-add'),
    path('api/1c/emr/mar/<uuid:med_uuid>/administer/', his_views.his_mar_administer, name='emr-mar-administer'),
    path('api/1c/emr/mar/<uuid:med_uuid>/stop/', his_views.his_mar_stop, name='emr-mar-stop'),
    path('api/1c/emr/beds/', his_views.his_beds_map, name='emr-beds'),
    path('api/1c/emr/registry/save/', his_views.his_patient_register, name='emr-patient-register'),
    path('api/1c/emr/local-patient/<uuid:reg_uuid>/', his_views.his_local_patient_overview, name='emr-local-patient'),
    path('api/1c/emr/adt/record/', his_views.his_adt_record, name='emr-adt-record'),
    path('api/1c/emr/operations/', his_views.his_operations_journal, name='emr-operations'),
    path('api/1c/emr/outpatient/', his_views.his_outpatient_list, name='emr-outpatient'),
    path('api/1c/emr/outpatient/save/', his_views.his_outpatient_save, name='emr-outpatient-save'),
    path('api/1c/emr/ehr-hub/', his_views.his_ehr_hub, name='emr-ehr-hub'),
    path('api/1c/emr/ehr-hub/sync-batch/', his_views.his_ehr_sync_batch, name='emr-ehr-sync-batch'),
    path('api/1c/emr/post-comment/', parity_views.his_post_comment_save, name='emr-post-comment'),
    path('api/1c/emr/vitals/', parity_views.his_vitals_list, name='emr-vitals'),
    path('api/1c/emr/vitals/add/', parity_views.his_vitals_add, name='emr-vitals-add'),
    path('api/1c/emr/exec-control/', parity_views.his_execution_control, name='emr-exec-control'),
    path('api/1c/emr/statistics/', parity_views.his_statistics_view, name='emr-statistics'),
    path('api/1c/emr/statistics/csv/', parity_views.his_statistics_csv, name='emr-statistics-csv'),
    path('1c/batch-print/', parity_views.his_batch_print_view, name='emr-batch-print'),
    path('cases/<int:pk>/doppler/import-1c/', c1_bridge.case_doppler_import, name='case-doppler-import-1c'),
    path('backup/download/', views.BackupDownloadView.as_view(), name='backup-download'),
]

urlpatterns = [
    *AUTH_URLS,
    *PRESCRIPTION_URLS,
    *TEMPLATE_URLS,
    *CONSENT_URLS,
    *ROSTER_AND_AUX_URLS,
    *CASE_URLS,
    *BOARD_URLS,
    *DUTY_URLS,
    *PREOP_URLS,
    *API_URLS,
    # ramaz.ge/1c/ — the new 1C patient screen (c1viewer). Keep last: the 1c/doc/, 1c/order/ and
    # 1c/batch-print/ routes above are matched first.
    path('1c-login/', c1_viewer.login_view, name='c1-viewer-login'),
    path('1c-logout/', c1_viewer.logout_view, name='c1-viewer-logout'),
    path('1c/', c1_viewer.proxy, name='c1-viewer'),
    path('1c/<path:rest>', c1_viewer.proxy, name='c1-viewer-sub'),
]
