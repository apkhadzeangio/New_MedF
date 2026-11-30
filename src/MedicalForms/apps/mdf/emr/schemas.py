"""Structured Georgian clinical document schemas, vascular presets, and block/text renderers."""
from __future__ import annotations

import html
from typing import Any

CLINIC_OFFICIAL_NAME = 'შპს „ნ. ბოხუას სახელობის კარდიოვასკულური ცენტრი“'

DOCUMENT_SCHEMAS: dict[str, dict[str, Any]] = {
    'daily_note': {
        'doc_type': 'daily_note',
        'label': 'დღიური ჩანაწერი',
        'default_title': 'მკურნალი ექიმის დღიური',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': False,
        'fields': [
            {'key': 'visit_kind', 'label': 'ჩანაწერის სახე', 'type': 'select', 'options': [
                'მკურნალი ექიმის შემოვლა',
                'მორიგე ექიმის ჩანაწერი',
                'ერთობლივი შემოვლა / კონსილიუმი',
                'პოსტოპერაციული გასინჯვა',
            ], 'default': 'მკურნალი ექიმის შემოვლა'},
            {'key': 'general_condition', 'label': 'ზოგადი მდგომარეობა', 'type': 'select', 'options': [
                'დამაკმაყოფილებელი', 'საშუალო სიმძიმის', 'მძიმე', 'უკიდურესად მძიმე',
            ], 'default': 'საშუალო სიმძიმის'},
            {'key': 'complaints', 'label': 'ჩივილები და დინამიკა', 'type': 'textarea', 'rows': 2},
            {'key': 'vitals', 'label': 'ჰემოდინამიკა და ვიტალური მონაცემები (A/P, PS, SpO₂, t°C, დიურეზი)', 'type': 'text'},
            {'key': 'objective_status', 'label': 'ობიექტური სტატუსი (გულ-სისხლძარღვთა, სუნთქვა, მუცელი)', 'type': 'textarea', 'rows': 3},
            {'key': 'vascular_local_status', 'label': 'ლოკალური სისხლძარღვოვანი / ჭრილობის სტატუსი (პულსაცია, ნახვევი, დრენაჟი)', 'type': 'textarea', 'rows': 3},
            {'key': 'labs_summary', 'label': 'ლაბორატორიულ-ინსტრუმენტული მონაცემები', 'type': 'textarea', 'rows': 2},
            {'key': 'plan', 'label': 'მკურნალობისა და კვლევების გეგმა', 'type': 'textarea', 'rows': 3},
        ],
    },
    'operative_report': {
        'doc_type': 'operative_report',
        'label': 'ოპერაციის / ჩარევის ოქმი',
        'default_title': 'ოპერაციის / ენდოვასკულური ჩარევის ოქმი',
        'folder_name': '3. ოპერაციები და ჩარევები',
        'supports_ncsp': True,
        'fields': [
            {'key': 'urgency', 'label': 'ოპერაციის რიგითობა', 'type': 'select', 'options': [
                'გეგმიური', 'სასწრაფო / გადაუდებელი', 'სასწრაფო-დაყოვნებული',
            ], 'default': 'გეგმიური'},
            {'key': 'start_time', 'label': 'დაწყების დრო', 'type': 'text'},
            {'key': 'end_time', 'label': 'დასრულების დრო', 'type': 'text'},
            {'key': 'operation_name', 'label': 'ოპერაციის / ჩარევის სრული დასახელება', 'type': 'text'},
            {'key': 'anesthesia', 'label': 'გაუტკივარების მეთოდი', 'type': 'select', 'options': [
                'ზოგადი (ენდოტრაქეული)', 'სპინალური / ეპიდურული', 'ადგილობრივი ინფილტრაციული', 'რეგიონული ბლოკადა + სედაცია',
            ], 'default': 'ადგილობრივი ინფილტრაციული'},
            {'key': 'surgeon', 'label': 'ოპერატორი (ქირურგი / ინტერვენციონისტი)', 'type': 'text'},
            {'key': 'assistants', 'label': 'ასისტენტ(ებ)ი', 'type': 'text'},
            {'key': 'anesthesiologist', 'label': 'ანესთეზიოლოგი', 'type': 'text'},
            {'key': 'scrub_nurse', 'label': 'საოპერაციო ექთანი', 'type': 'text'},
            {'key': 'preop_diagnosis', 'label': 'წინასაოპერაციო დიაგნოზი', 'type': 'textarea', 'rows': 2},
            {'key': 'postop_diagnosis', 'label': 'პოსტოპერაციული დიაგნოზი', 'type': 'textarea', 'rows': 2},
            {'key': 'indication', 'label': 'ოპერაციის ჩვენება', 'type': 'textarea', 'rows': 2},
            {'key': 'description', 'label': 'ოპერაციის მსვლელობა და ტექნიკური აღწერა', 'type': 'textarea', 'rows': 6},
            {'key': 'implants_devices', 'label': 'გამოყენებული პროთეზი / შუნტი / სტენტი / ბალონი', 'type': 'textarea', 'rows': 2},
            {'key': 'blood_loss_ml', 'label': 'სისხლის დანაკარგი (მლ) და ჰემოსტაზი', 'type': 'text', 'default': 'მინიმალური, ჰემოსტაზი საიმედო'},
            {'key': 'complications', 'label': 'ინტრაოპერაციული გართულება', 'type': 'text', 'default': 'გართულების გარეშე'},
            {'key': 'postop_orders', 'label': 'პოსტოპერაციული დანიშნულება და რეჟიმი', 'type': 'textarea', 'rows': 2},
        ],
    },
    'form_100': {
        'doc_type': 'form_100',
        'label': 'ფორმა № IV-100/ა',
        'default_title': 'ცნობა ჯანმრთელობის მდგომარეობის შესახებ (ფორმა № IV-100/ა)',
        'folder_name': '4. ეპიკრიზები და ფორმა 100',
        'supports_ncsp': True,
        'fields': [
            {'key': 'issuing_institution', 'label': '1. ცნობის გამცემი დაწესებულება', 'type': 'text', 'default': CLINIC_OFFICIAL_NAME},
            {'key': 'destination_institution', 'label': '2. დაწესებულება, სადაც იგზავნება ცნობა', 'type': 'text', 'default': 'დანიშნულებისამებრ წარსადგენად'},
            {'key': 'patient_address', 'label': '5. პაციენტის მისამართი', 'type': 'text'},
            {'key': 'workplace_position', 'label': '6. სამუშაო ადგილი და თანამდებობა', 'type': 'text'},
            {'key': 'dates_summary', 'label': '7. თარიღები: ა) ექიმთან მიმართვის · ბ) სტაციონარში გაგზავნის · გ) მოთავსების · დ) გაწერის', 'type': 'textarea', 'rows': 2},
            {'key': 'final_diagnosis', 'label': '8. დასკვნითი დიაგნოზი (ძირითადი, გართულება, თანმხლები — ICD-10)', 'type': 'textarea', 'rows': 3},
            {'key': 'past_illnesses', 'label': '9. გადატანილი დაავადებები და ოპერაციები', 'type': 'textarea', 'rows': 2},
            {'key': 'brief_anamnesis', 'label': '10. მოკლე ანამნეზი (ჩივილები, დაავადების განვითარება)', 'type': 'textarea', 'rows': 3},
            {'key': 'diagnostic_studies', 'label': '11. ჩატარებული დიაგნოსტიკური გამოკვლევები და კონსულტაციები', 'type': 'textarea', 'rows': 4},
            {'key': 'disease_course', 'label': '12. ავადმყოფობის მიმდინარეობა', 'type': 'textarea', 'rows': 3},
            {'key': 'treatment_performed', 'label': '13. ჩატარებული მკურნალობა (ქირურგიული / ენდოვასკულური NCSP და მედიკამენტური)', 'type': 'textarea', 'rows': 4},
            {'key': 'condition_on_admission', 'label': '14. მდგომარეობა სტაციონარში შესვლისას', 'type': 'text', 'default': 'საშუალო სიმძიმის'},
            {'key': 'condition_on_discharge', 'label': '15. მდგომარეობა სტაციონარიდან გაწერისას', 'type': 'text', 'default': 'გაუმჯობესებით, დამაკმაყოფილებელი'},
            {'key': 'recommendations', 'label': '16. სამკურნალო და შრომითი რეკომენდაციები', 'type': 'textarea', 'rows': 4},
        ],
    },
    'epicrisis': {
        'doc_type': 'epicrisis',
        'label': 'ეპიკრიზი',
        'default_title': 'გაწერის ეპიკრიზი',
        'folder_name': '4. ეპიკრიზები და ფორმა 100',
        'supports_ncsp': True,
        'fields': [
            {'key': 'epicrisis_kind', 'label': 'ეპიკრიზის სახე', 'type': 'select', 'options': [
                'გაწერის ეპიკრიზი', 'ეტაპური ეპიკრიზი', 'წინასაოპერაციო ეპიკრიზი', 'გადაყვანის ეპიკრიზი',
            ], 'default': 'გაწერის ეპიკრიზი'},
            {'key': 'admission_discharge_dates', 'label': 'სტაციონარში დაყოვნების პერიოდი', 'type': 'text'},
            {'key': 'clinical_diagnosis', 'label': 'კლინიკური დიაგნოზი (ძირითადი, გართულება, თანმხლები)', 'type': 'textarea', 'rows': 3},
            {'key': 'anamnesis_and_status', 'label': 'ანამნეზი და სტატუსი შემოსვლისას', 'type': 'textarea', 'rows': 3},
            {'key': 'studies_dynamics', 'label': 'ლაბორატორიული და ინსტრუმენტული კვლევების დინამიკა', 'type': 'textarea', 'rows': 4},
            {'key': 'treatment_and_operations', 'label': 'ჩატარებული ქირურგიული / მედიკამენტური მკურნალობა და მიმდინარეობა', 'type': 'textarea', 'rows': 4},
            {'key': 'discharge_status', 'label': 'მდგომარეობა გაწერისას / ლოკალური სტატუსი', 'type': 'textarea', 'rows': 2},
            {'key': 'discharge_medications_recommendations', 'label': 'გაწერის დანიშნულება და რეკომენდაციები', 'type': 'textarea', 'rows': 4},
        ],
    },
    'form_066': {
        'doc_type': 'form_066',
        'label': 'ფორმა № 066/უ',
        'default_title': 'სტაციონარული სტატისტიკური ბარათი (ფორმა № 066/უ)',
        'folder_name': '5. სტატისტიკა და EHR (066/უ)',
        'supports_ncsp': True,
        'fields': [
            {'key': 'admission_date', 'label': 'შემოსვლის თარიღი და დრო', 'type': 'text'},
            {'key': 'discharge_date', 'label': 'გაწერის თარიღი და დრო', 'type': 'text'},
            {'key': 'admission_type', 'label': 'ჰოსპიტალიზაციის ტიპი', 'type': 'select', 'options': [
                'გეგმიური', 'სასწრაფო (თვითდინებით)', 'სასწრაფო (112 / სასწრაფო ბრიგადა)', 'კატასტროფის ბრიგადა / რეფერალი',
            ], 'default': 'გეგმიური'},
            {'key': 'hospitalization_outcome', 'label': 'ჰოსპიტალიზაციის გამოსავალი', 'type': 'select', 'options': [
                'გაწერილია გაუმჯობესებით', 'გაწერილია უცვლელად', 'გადაყვანილია სხვა კლინიკაში', 'გარდაიცვალა',
            ], 'default': 'გაწერილია გაუმჯობესებით'},
            {'key': 'case_code_ehrid', 'label': 'ჯანდაცვის კეისის № / EHRID შენიშვნა', 'type': 'text'},
            {'key': 'admission_diagnosis', 'label': 'მიმღები განყოფილების დიაგნოზი', 'type': 'textarea', 'rows': 2},
            {'key': 'clinical_final_diagnosis', 'label': 'კლინიკური დასკვნითი დიაგნოზი', 'type': 'textarea', 'rows': 2},
            {'key': 'complications', 'label': 'ძირითადი დაავადების გართულება', 'type': 'textarea', 'rows': 2},
            {'key': 'comorbidities', 'label': 'თანმხლები დაავადებები', 'type': 'textarea', 'rows': 2},
            {'key': 'allergies_intolerance', 'label': 'ალერგია / მედიკამენტის აუტანლობა', 'type': 'text', 'default': 'უარყოფს'},
            {'key': 'blood_transfusions', 'label': 'სისხლისა და კომპონენტების გადასხმა', 'type': 'text', 'default': 'არ ჩატარებულა'},
            {'key': 'inpatient_medications', 'label': 'სტაციონარში ჩატარებული მედიკამენტური მკურნალობა', 'type': 'textarea', 'rows': 3},
            {'key': 'ambulatory_recommendations', 'label': 'ამბულატორიული რეკომენდაციები და დანიშნულება', 'type': 'textarea', 'rows': 3},
        ],
    },
    'consultation': {
        'doc_type': 'consultation',
        'label': 'კონსულტაცია',
        'default_title': 'სპეციალისტის კონსულტაცია',
        'folder_name': '4. კონსულტაციები, ინსტრუმენტული კვლევები',
        'supports_ncsp': False,
        'fields': [
            {'key': 'specialty', 'label': 'სპეციალობა (მაგ. ანგიოქირურგი, კარდიოლოგი, ინტერნისტი)', 'type': 'text', 'default': 'სისხლძარღვთა ქირურგი'},
            {'key': 'complaints_anamnesis', 'label': 'ჩივილები და ანამნეზი', 'type': 'textarea', 'rows': 3},
            {'key': 'objective_findings', 'label': 'ობიექტური და ლოკალური გასინჯვა', 'type': 'textarea', 'rows': 3},
            {'key': 'conclusion_diagnosis', 'label': 'დასკვნა / დიაგნოზი', 'type': 'textarea', 'rows': 2},
            {'key': 'recommendations', 'label': 'რეკომენდაციები', 'type': 'textarea', 'rows': 3},
        ],
    },
    'admission_exam': {
        'doc_type': 'admission_exam',
        'label': 'მიმღები ექიმის ჩანაწერი',
        'default_title': 'მიმღები (მორიგე / მკურნალი ექიმის ჩანაწერი)',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': False,
        'fields': [
            {'key': 'admission_mode', 'label': 'შემოსვლის ფორმა', 'type': 'select', 'options': [
                'გეგმიური ჰოსპიტალიზაცია', 'სასწრაფო — თვითდინებით', 'სასწრაფო — 112 ბრიგადით', 'რეფერალი სხვა კლინიკიდან',
            ], 'default': 'გეგმიური ჰოსპიტალიზაცია'},
            {'key': 'complaints', 'label': 'ძირითადი ჩივილები შემოსვლისას', 'type': 'textarea', 'rows': 2},
            {'key': 'anamnesis_morbi', 'label': 'Anamnesis Morbi (დაავადების ანამნეზი)', 'type': 'textarea', 'rows': 3},
            {'key': 'anamnesis_vitae', 'label': 'Anamnesis Vitae (გადატანილი დაავადებები, ოპერაციები, მავნე ჩვევები, ალერგია)', 'type': 'textarea', 'rows': 2},
            {'key': 'vitals', 'label': 'ფიზიკალური მონაცემები (A/P, PS, SpO₂, t°C, წონა)', 'type': 'text'},
            {'key': 'status_praesens', 'label': 'Status Praesens (ზოგადი და სისტემური სტატუსი)', 'type': 'textarea', 'rows': 3},
            {'key': 'status_localis', 'label': 'Status Localis (სისხლძარღვოვანი სტატუსი — პულსაცია სეგმენტების მიხედვით)', 'type': 'textarea', 'rows': 3},
            {'key': 'preliminary_diagnosis', 'label': 'წინასწარი კლინიკური დიაგნოზი', 'type': 'textarea', 'rows': 2},
            {'key': 'plan', 'label': 'კვლევებისა და მკურნალობის გეგმა', 'type': 'textarea', 'rows': 3},
        ],
    },
    'cathlab_report': {
        'doc_type': 'cathlab_report',
        'label': 'ოპერაციის ოქმი — კათლაბი',
        'default_title': 'ოპერაციის ოქმი კათლაბი (ენდოვასკულური ჩარევა)',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': True,
        'fields': [
            {'key': 'procedure_name', 'label': 'ჩარევის დასახელება', 'type': 'text', 'default': 'პერიფერიული ანგიოგრაფია და ბალონური ანგიოპლასტიკა / სტენტირება'},
            {'key': 'access_site', 'label': 'არტერიული მიდგომა და ინტროდიუსერი (Fr)', 'type': 'text', 'default': 'a. femoralis communis 6Fr'},
            {'key': 'anesthesia', 'label': 'გაუტკივარება', 'type': 'text', 'default': 'ადგილობრივი ინფილტრაციული (Sol. Lidocaini 1%)'},
            {'key': 'heparin_and_meds', 'label': 'ინტრაარტერიული მედიკამენტები (ჰეპარინი, ნიტროგლიცერინი)', 'type': 'text', 'default': 'ჰეპარინი 5000 სე i/a'},
            {'key': 'contrast_and_radiation', 'label': 'კონტრასტი (დასახელება, მლ) · ფლუოროსკოპიის დრო · დოზა (mGy / DAP)', 'type': 'text'},
            {'key': 'operator_team', 'label': 'ინტერვენციონისტი / ასისტენტი / საოპერაციო ექთანი', 'type': 'text'},
            {'key': 'angiography_findings', 'label': 'დიაგნოსტიკური ანგიოგრაფიის მონაცემები', 'type': 'textarea', 'rows': 3},
            {'key': 'intervention_steps', 'label': 'ენდოვასკულური ჩარევის მსვლელობა', 'type': 'textarea', 'rows': 4},
            {'key': 'devices_used', 'label': 'გამოყენებული გამტარები, ბალონები, სტენტები', 'type': 'textarea', 'rows': 2},
            {'key': 'final_result', 'label': 'საკონტროლო ანგიოგრაფიის შედეგი და ჰემოსტაზი', 'type': 'textarea', 'rows': 2, 'default': 'მაგისტრალური სისხლის ნაკადი აღდგენილია, დისექციისა და ექსტრავაზაციის გარეშე. დაედო ასეპტიკური დამწოლი ნახვევი.'},
            {'key': 'recommendations', 'label': 'პოსტ-პროცედურული რეჟიმი და დანიშნულება', 'type': 'textarea', 'rows': 2},
        ],
    },
    'surgical_brigade': {
        'doc_type': 'surgical_brigade',
        'label': 'საოპერაციო ბრიგადა',
        'default_title': 'საოპერაციო ბრიგადა',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': True,
        'fields': [
            {'key': 'operation_name', 'label': 'ოპერაციის / ჩარევის დასახელება', 'type': 'text'},
            {'key': 'start_end_time', 'label': 'დაწყებისა და დასრულების დრო', 'type': 'text'},
            {'key': 'operating_room', 'label': 'საოპერაციო დარბაზი / კათლაბი', 'type': 'text', 'default': 'საოპერაციო №1'},
            {'key': 'surgeon', 'label': 'ოპერატორი (ქირურგი)', 'type': 'text'},
            {'key': 'assistant_1', 'label': 'I ასისტენტი', 'type': 'text'},
            {'key': 'assistant_2', 'label': 'II ასისტენტი', 'type': 'text'},
            {'key': 'anesthesiologist', 'label': 'ანესთეზიოლოგი', 'type': 'text'},
            {'key': 'anesthesia_nurse', 'label': 'ანესთეზიის ექთანი', 'type': 'text'},
            {'key': 'scrub_nurse', 'label': 'საოპერაციო ექთანი', 'type': 'text'},
            {'key': 'orderly_tech', 'label': 'უმცროსი მედპერსონალი / რენტგენო-ლაბორანტი', 'type': 'text'},
        ],
    },
    'anesthesia_record': {
        'doc_type': 'anesthesia_record',
        'label': 'გაუტკივარების ოქმი',
        'default_title': 'გაუტკივარების ოქმი',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': False,
        'fields': [
            {'key': 'asa_class', 'label': 'ASA კლასი და რისკი', 'type': 'select', 'options': ['ASA I', 'ASA II', 'ASA III', 'ASA IV', 'ASA III-E', 'ASA IV-E'], 'default': 'ASA III'},
            {'key': 'anesthesia_method', 'label': 'ანესთეზიის სახეობა', 'type': 'select', 'options': [
                'ზოგადი მრავალკომპონენტიანი ენდოტრაქეული', 'სპინალური ანესთეზია', 'ეპიდურული ანესთეზია', 'ინტრავენური სედაცია + ადგილობრივი', 'რეგიონული ნერვული ბლოკადა',
            ], 'default': 'ზოგადი მრავალკომპონენტიანი ენდოტრაქეული'},
            {'key': 'preanesthesia_status', 'label': 'წინასაანესთეზიო შეფასება, სასუნთქი გზები (Mallampati), ვიტალები', 'type': 'textarea', 'rows': 2},
            {'key': 'induction_airway', 'label': 'ინდუქცია, ინტუბაცია / პუნქცია და ვენტილაციის რეჟიმი', 'type': 'textarea', 'rows': 3},
            {'key': 'maintenance_hemodynamics', 'label': 'ანესთეზიის შენარჩუნება და ინტრაოპერაციული ჰემოდინამიკა', 'type': 'textarea', 'rows': 3},
            {'key': 'fluid_balance', 'label': 'ინფუზია / ტრანსფუზია / დიურეზი / სისხლის დანაკარგი', 'type': 'text'},
            {'key': 'emergence_transfer', 'label': 'გამოღვიძება, ექსტუბაცია და პოსტოპერაციულ პალატაში გადაყვანა', 'type': 'textarea', 'rows': 2},
        ],
    },
    'manipulation_report': {
        'doc_type': 'manipulation_report',
        'label': 'მანიპულაციის ოქმი',
        'default_title': 'მანიპულაციის ოქმი',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': True,
        'fields': [
            {'key': 'manipulation_name', 'label': 'მანიპულაციის დასახელება (ცენტრალური ვენის კათეტერიზაცია, პუნქცია, ნეკრექტომია...)', 'type': 'text'},
            {'key': 'indication', 'label': 'ჩვენება', 'type': 'text'},
            {'key': 'anesthesia', 'label': 'გაუტკივარება', 'type': 'text', 'default': 'ადგილობრივი ინფილტრაციული'},
            {'key': 'description', 'label': 'მანიპულაციის აღწერა და შედეგი', 'type': 'textarea', 'rows': 4},
            {'key': 'complications', 'label': 'გართულება', 'type': 'text', 'default': 'გართულების გარეშე'},
        ],
    },
    'transfusion_protocol': {
        'doc_type': 'transfusion_protocol',
        'label': 'სისხლის გადასხმის ოქმი',
        'default_title': 'სისხლისა და სისხლის კომპონენტების გადასხმის ოქმი',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': True,
        'fields': [
            {'key': 'indication_hb', 'label': 'ტრანსფუზიის ჩვენება (Hb / Ht / კოაგულოპათია / სისხლდენა)', 'type': 'text'},
            {'key': 'recipient_group', 'label': 'რეციპიენტის სისხლის ჯგუფი და Rh-ფაქტორი', 'type': 'text'},
            {'key': 'component_bag_info', 'label': 'კომპონენტის დასახელება, პაკეტის №, ჯგუფი/Rh, მოცულობა (მლ), ვარგისიანობა', 'type': 'textarea', 'rows': 2},
            {'key': 'compatibility_tests', 'label': 'ინდივიდუალური (ABO/Rh/თბური) და სამჯერადი ბიოლოგიური სინჯი', 'type': 'textarea', 'rows': 2, 'default': 'ჯგუფური და რეზუს-შეთავსება, აგრეთვე სამჯერადი ბიოლოგიური სინჯი — შეთავსებადია, რეაქციის გარეშე.'},
            {'key': 'vitals_monitoring', 'label': 'ვიტალური მონაცემები გადასხმამდე, გადასხმის დროს და გადასხმიდან 1–2 სთ-ში', 'type': 'textarea', 'rows': 2},
            {'key': 'reactions_complications', 'label': 'პოსტტრანსფუზიული რეაქცია / გართულება და შარდის მაკროსკოპია', 'type': 'text', 'default': 'გართულება არ აღნიშნულა, დიურეზი ადეკვატური, შარდი ღია ფერის.'},
        ],
    },
    'histopathology_referral': {
        'doc_type': 'histopathology_referral',
        'label': 'ჰისტომორფოლოგიური მიმართვა',
        'default_title': 'ჰისტომორფოლოგიური მიმართვა',
        'folder_name': '2. სამედიცინო დოკუმენტები',
        'supports_ncsp': False,
        'fields': [
            {'key': 'specimen_material', 'label': 'გამოსაკვლევი მასალა (ათეროსკლეროზული ფოლაქი, თრომბი, ანევრიზმის კედელი, ქსოვილი)', 'type': 'textarea', 'rows': 2},
            {'key': 'biopsy_operation_date', 'label': 'მასალის აღების / ოპერაციის თარიღი და ფიქსაცია (10% ფორმალინი)', 'type': 'text'},
            {'key': 'clinical_diagnosis', 'label': 'კლინიკური დიაგნოზი და მოკლე ანამნეზი', 'type': 'textarea', 'rows': 2},
            {'key': 'intraoperative_macro', 'label': 'ინტრაოპერაციული მაკროსკოპული აღწერა', 'type': 'textarea', 'rows': 2},
        ],
    },
}

QUICK_PRESETS: dict[str, list[dict[str, Any]]] = {
    'daily_note': [
        {
            'id': 'postop_day1',
            'label': 'პოსტოპერაციული I დღე (სისხლძარღვთა)',
            'values': {
                'visit_kind': 'პოსტოპერაციული გასინჯვა',
                'general_condition': 'საშუალო სიმძიმის',
                'complaints': 'მცირე ტკივილი პოსტოპერაციული ჭრილობის არეში, მოსვენებისას იშემიური ტკივილი აღარ აღენიშნება.',
                'objective_status': 'ცნობიერება ნათელი. სუნთქვა ვეზიკულური, ხიხინის გარეშე. გულის ტონები რიტმული. მუცელი რბილი, უმტკივნეულო.',
                'vascular_local_status': 'ოპერირებული კიდური თბილია, მგრძნობელობა და მოძრაობა შენარჩუნებულია. ნახვევი მშრალი და სუფთაა, ჰემატომის ნიშნების გარეშე.',
                'plan': 'ანტითრომბოზული და ანტიბაქტერიული თერაპიის გაგრძელება, ჭრილობის შეხვევა, ლაბორატორიული კონტროლი.',
            },
        },
        {
            'id': 'post_pta',
            'label': 'პოსტ-ანგიოპლასტიკა / სტენტირება (კათლაბის შემდეგ)',
            'values': {
                'visit_kind': 'მკურნალი ექიმის შემოვლა',
                'general_condition': 'დამაკმაყოფილებელი',
                'complaints': 'ჩივილებს აქტიურად არ გამოთქვამს, კიდურში აღნიშნავს სითბოს მატებას.',
                'objective_status': 'ჰემოდინამიკა სტაბილური. სუნთქვა თავისუფალი.',
                'vascular_local_status': 'პუნქციის არე ჰემატომისა და პულსირებადი წარმონაქმნის გარეშე, ნახვევი მშრალი. დისტალურ არტერიებზე პულსაცია/ნაკადი გაუმჯობესებული.',
                'plan': 'ორმაგი ანტიაგრეგანტული თერაპია + სტატინი, კრეატინინისა და ჰემოგრამის კონტროლი, საკონტროლო დუპლექს-სკანირება.',
            },
        },
    ],
    'operative_report': [
        {
            'id': 'pta_stent',
            'label': 'ქვემო კიდურის PTA / სტენტირება (ენდოვასკულური)',
            'values': {
                'operation_name': 'ქვემო კიდურის მაგისტრალური არტერიების პერკუტანული ტრანსლუმინალური ბალონური ანგიოპლასტიკა / სტენტირება',
                'anesthesia': 'ადგილობრივი ინფილტრაციული',
                'description': 'ასეპტიკის დაცვით ადგილობრივი გაუტკივარებით განხორციელდა საერთო ბარძაყის არტერიის პუნქცია და ჩადგმულ იქნა ინტროდიუსერი. ინტრაარტერიულად შეყვანილ იქნა ჰეპარინი 5000 სე. შესრულდა დიაგნოსტიკური ანგიოგრაფია. გამტარით გადალახულ იქნა დაზიანებული სეგმენტი და განხორციელდა ბალონური ანგიოპლასტიკა. საკონტროლო ანგიოგრაფიით მაგისტრალური სისხლის მიმოქცევა აღდგენილია, ექსტრავაზაციისა და დისექციის გარეშე. ინტროდიუსერი ამოღებულია, დაედო ასეპტიკური დამწოლი ნახვევი.',
                'postop_orders': 'წოლითი რეჟიმი, პუნქციის არისა და დისტალური პულსაციის კონტროლი, ანტიკოაგულაციური/ანტიაგრეგანტული თერაპია.',
            },
        },
        {
            'id': 'cea',
            'label': 'კაროტიდული ენდარტერექტომია (CEA)',
            'values': {
                'operation_name': 'შიგნითა საძილე არტერიის ევერსიული / პლასტიკური ენდარტერექტომია',
                'anesthesia': 'ზოგადი (ენდოტრაქეული)',
                'description': 'განაკვეთით m. sternocleidomastoideus-ის წინა კიდის გასწვრივ გამოიყო საერთო, შიგნითა და გარეთა საძილე არტერიები. სისტემური ჰეპარინიზაციის შემდეგ დაედო სისხლძარღვოვანი მომჭერები. შესრულდა არტერიოტომია და ათეროსკლეროზული ფოლაქის სრული ენდარტერექტომია ინტიმის დისტალური კიდის კონტროლით. არტერიოტომიის ხაზი აღდგა Prolene 6/0 უწყვეტი ნაკერით, ჰაეროვანი ემბოლიის პროფილაქტიკით აღდგა სისხლის ნაკადი. საძილე არტერიებზე აღინიშნება მკაფიო პულსაცია. საიმედო ჰემოსტაზი, დრენირება, ჭრილობის შრეობრივი გაკერვა.',
                'postop_orders': 'მონიტორინგი ინტენსიურ პალატაში, არტერიული წნევის მკაცრი კონტროლი, ნევროლოგიური სტატუსისა და დრენაჟის შეფასება.',
            },
        },
        {
            'id': 'fem_pop',
            'label': 'ფემორო-პოპლიტეალური შუნტირება',
            'values': {
                'operation_name': 'ფემორო-პოპლიტეალური აუტოვენური / ალოპროთეზული შუნტირება',
                'anesthesia': 'სპინალური / ეპიდურული',
                'description': 'ტიპური მიდგომებით გამოიყო საერთო ბარძაყის არტერია და მუხლქვეშა არტერია. სისტემური ჰეპარინიზაციის შემდეგ Prolene 6/0 ძაფით ჩამოყალიბდა პროქსიმალური და დისტალური „ბოლო-გვერდში“ ანასტომოზები. მომჭერების მოხსნის შემდეგ შუნტსა და რეციპიენტ არტერიაზე აღინიშნება მკაფიო პულსაცია. ჰემოსტაზი, დრენირება, ჭრილობების შრეობრივი გაკერვა.',
                'postop_orders': 'ანტიკოაგულაციური და ანტიბაქტერიული თერაპია, კიდურის პერფუზიისა და დრენაჟის კონტროლი.',
            },
        },
    ],
}


def normalize_structured_data(doc_type: str, payload: dict[str, Any] | None) -> dict[str, str]:
    """Keep declared schema keys + apply defaults on missing keys, stripping unsafe whitespace."""
    spec = DOCUMENT_SCHEMAS.get(doc_type) or DOCUMENT_SCHEMAS['daily_note']
    raw = payload if isinstance(payload, dict) else {}
    out: dict[str, str] = {}
    for fld in spec['fields']:
        k = fld['key']
        if k in raw and raw[k] is not None:
            out[k] = str(raw[k]).replace('\r\n', '\n').strip()
        else:
            out[k] = str(fld.get('default', '') or '')
    return out


def _format_code_list(items: list[dict[str, Any]] | None) -> str:
    rows: list[str] = []
    for it in items or []:
        if not isinstance(it, dict):
            continue
        code = str(it.get('code') or '').strip()
        name = str(it.get('name') or '').strip()
        role = str(it.get('role') or '').strip()
        if code or name:
            prefix = f'[{role}] ' if role else ''
            rows.append(f'{prefix}{code} — {name}'.strip(' —'))
    return '\n'.join(rows)


def render_document_blocks_and_text(
    doc_type: str,
    title: str,
    structured_data: dict[str, Any] | None,
    icd10_codes: list[dict[str, Any]] | None = None,
    ncsp_codes: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], str]:
    """Produce `clean_blocks` (same shape as `c1_cda_rich.py`) and copy/print `plain_text`."""
    spec = DOCUMENT_SCHEMAS.get(doc_type) or DOCUMENT_SCHEMAS['daily_note']
    data = normalize_structured_data(doc_type, structured_data)
    blocks: list[dict[str, Any]] = []
    lines: list[str] = [title or spec['default_title'], '']

    blocks.append({
        'kind': 'heading',
        'text': title or spec['default_title'],
        'html': f'<strong>{html.escape(title or spec["default_title"])}</strong>',
    })

    icd_txt = _format_code_list(icd10_codes)
    if icd_txt:
        blocks.append({
            'kind': 'kv',
            'label': 'დიაგნოზები (ICD-10)',
            'value': icd_txt,
            'value_html': html.escape(icd_txt).replace('\n', '<br/>'),
        })
        lines.append(f'დიაგნოზები (ICD-10):\n{icd_txt}')

    ncsp_txt = _format_code_list(ncsp_codes)
    if ncsp_txt:
        blocks.append({
            'kind': 'kv',
            'label': 'ჩარევები (NCSP)',
            'value': ncsp_txt,
            'value_html': html.escape(ncsp_txt).replace('\n', '<br/>'),
        })
        lines.append(f'ჩარევები (NCSP):\n{ncsp_txt}')

    for fld in spec['fields']:
        val = (data.get(fld['key']) or '').strip()
        if not val:
            continue
        lbl = fld['label']
        esc_val = html.escape(val).replace('\n', '<br/>')
        if fld['type'] == 'textarea' and len(val) > 140:
            blocks.append({'kind': 'heading', 'text': lbl, 'html': html.escape(lbl)})
            blocks.append({'kind': 'paragraph', 'text': val, 'html': esc_val})
            lines.extend(['', f'{lbl}:', val])
        else:
            blocks.append({'kind': 'kv', 'label': lbl, 'value': val, 'value_html': esc_val})
            lines.append(f'{lbl}: {val}')

    return blocks, '\n'.join(lines).strip()


def schemas_catalog_payload() -> dict[str, Any]:
    """JSON-serializable schema catalog for the `/1c/` clinical editor."""
    return {
        'clinic_name': CLINIC_OFFICIAL_NAME,
        'schemas': list(DOCUMENT_SCHEMAS.values()),
        'presets': QUICK_PRESETS,
    }
