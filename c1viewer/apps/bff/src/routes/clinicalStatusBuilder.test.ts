import test from "node:test";
import assert from "node:assert/strict";
import {
  ANGIOLOGY_DEPARTMENT_ID, EMPTY_GUID, LAB_SYSTEM_USER_ID, POSTOP_ICU_DEPARTMENT_ID,
} from "@1c-to-1r/shared";
import { guid } from "./performanceHarness.ts";
import {
  buildDischargeEhrStatus, buildMedicationsList, buildOrdersList, buildRadiationSummary,
  buildTransfersList, mapConditionToGe, mapOrderStatus, mapTransportabilityToGe,
  parseRadiationMicroSv, pickBestDischarge, pickBestForm066, selectEpisodeDocsForRegisters,
} from "./clinicalStatusBuilder.ts";

const STATUS_OPEN = guid("61100000", 1);
const EMP_DOC3 = guid("61200000", 1);
const NOM_CBC = guid("61300000", 1), NOM_ECG = guid("61300000", 2), NOM_CRP = guid("61300000", 3);
const DRUG_1 = guid("61400000", 1), DRUG_2 = guid("61400000", 2);
const DOC_1 = guid("61500000", 1), DOC_2 = guid("61500000", 2), DOC_3 = guid("61500000", 3);
const CDA_1 = guid("61600000", 1);
const F066_1 = guid("61700000", 1), F066_2 = guid("61700000", 2), F066_3 = guid("61700000", 3);
const ORD_1 = guid("61800000", 1), ORD_2 = guid("61800000", 2), ORD_3 = guid("61800000", 3);

test("M3 parseRadiationMicroSv: exact µSv/mSv conversion, thousands separators, strict rejection of negatives/dates/mGy", () => {
  assert.equal(parseRadiationMicroSv("     109,89     მკზვ"), 109.89);
  assert.equal(parseRadiationMicroSv("1 250,5 მკზვ"), 1250.5);
  assert.equal(parseRadiationMicroSv("1,234.56"), 1234.56);
  assert.equal(parseRadiationMicroSv("1.234,56 µSv"), 1234.56);
  assert.equal(parseRadiationMicroSv("0,125 მკზვ"), 0.125);
  assert.equal(parseRadiationMicroSv("0,00 მკზვ"), 0);
  assert.equal(parseRadiationMicroSv("42.75 uSv"), 42.75);
  assert.equal(parseRadiationMicroSv("0.5 mSv"), 500);
  assert.equal(parseRadiationMicroSv("0,14 მზვ"), 140);
  assert.equal(parseRadiationMicroSv("1,2 мЗв"), 1200);
  // Strict rejections: incompatible units, negatives, dates, multi-numbers
  assert.equal(parseRadiationMicroSv("150 mGy"), null);
  assert.equal(parseRadiationMicroSv("20 cGy"), null);
  assert.equal(parseRadiationMicroSv("5 Gy"), null);
  assert.equal(parseRadiationMicroSv("10 mR"), null);
  assert.equal(parseRadiationMicroSv("-12,5"), null);
  assert.equal(parseRadiationMicroSv("- 12,5"), null);
  assert.equal(parseRadiationMicroSv("12.12.2026"), null);
  assert.equal(parseRadiationMicroSv("CT 2026"), null);
  assert.equal(parseRadiationMicroSv("100 + 50"), null);
  assert.equal(parseRadiationMicroSv(""), null);
  assert.equal(parseRadiationMicroSv("   —  "), null);
});

test("condition, transportability, order status mappers, radiation summary, and transfers", () => {
  assert.deepEqual(mapConditionToGe("Удовлетворительное"), { label: "დამაკმაყოფილებელი", tone: "normal" });
  assert.deepEqual(mapConditionToGe("Средней тяжести"), { label: "საშუალო სიმძიმის", tone: "warn" });
  assert.deepEqual(mapConditionToGe("Тяжелое"), { label: "მძიმე", tone: "danger" });
  assert.deepEqual(mapConditionToGe("КрайнеТяжелое"), { label: "უკიდურესად მძიმე", tone: "danger" });
  assert.deepEqual(mapConditionToGe("CustomStatus"), { label: "CustomStatus", tone: "neutral" });

  assert.equal(mapTransportabilityToGe("Ходячие"), "მოსიარულე");
  assert.equal(mapTransportabilityToGe("НаКреслеКаталке"), "ეტლით");
  assert.equal(mapTransportabilityToGe("Сидячие"), "ეტლით");
  assert.equal(mapTransportabilityToGe("НаКаталке"), "საკაცით / მწოლიარე");
  assert.equal(mapTransportabilityToGe("Нетранспортабельный"), "საკაცით / მწოლიარე");
  assert.equal(mapTransportabilityToGe("სხვა"), "სხვა");

  assert.deepEqual(mapOrderStatus("Выполнена"), { code: "done", label: "შესრულდა" });
  assert.deepEqual(mapOrderStatus("ЗарегистрированБиоматериал"), { code: "in_progress", label: "მუშავდება" });
  assert.deepEqual(mapOrderStatus("Назначена"), { code: "pending", label: "ელოდება" });
  assert.deepEqual(mapOrderStatus("Отменена"), { code: "cancelled", label: "გაუქმდა" });
  assert.deepEqual(mapOrderStatus(""), { code: "unknown", label: "უცნობია" });

  const rad = buildRadiationSummary({
    rows: [
      { МедицинскийДокумент_Key: DOC_1, Радиация: "0.5 mSv", ФИОВрача3_Key: EMP_DOC3 },
      { МедицинскийДокумент_Key: DOC_2, Радиация: "150 mGy" },
    ],
    docMetaById: new Map([
      [DOC_1, { date: "2026-12-14T10:00:00", templateName: "კატლაბი" }],
      [DOC_2, { date: "2026-12-13T10:00:00", templateName: "რენტგენი" }],
    ]),
    employeesById: new Map([[EMP_DOC3, "ექიმი მესამე"]]), usersById: new Map(),
  });
  assert.equal(rad.totalMicroSv, 500);
  assert.equal(rad.records[0]!.numericMicroSv, 500);
  assert.equal(rad.records[1]!.numericMicroSv, null);
  assert.equal(rad.records[0]!.thirdDoctorName, "ექიმი მესამე");

  const tr = buildTransfersList({
    rows: [
      { Ref_Key: guid("61900000", 1), Date: "2026-12-11T09:00:00", Posted: true, ПодразделениеПриемник_Key: ANGIOLOGY_DEPARTMENT_ID, Статус: "Выполнен" },
      { Ref_Key: guid("61900000", 2), Date: "2026-12-13T16:30:00", Posted: true, ПодразделениеПриемник_Key: POSTOP_ICU_DEPARTMENT_ID, Статус: "Выполнен" },
    ],
    departmentsById: new Map([[ANGIOLOGY_DEPARTMENT_ID, { name: "ანგიოლოგია" }], [POSTOP_ICU_DEPARTMENT_ID, { name: "პოსტოპერაციული ინტენსიური" }]]),
  });
  assert.deepEqual(tr.map(t => t.destinationDepartmentName), ["პოსტოპერაციული ინტენსიური", "ანგიოლოგია"]);
});

test("C1 + M5 buildOrdersList & buildMedicationsList: Документ/Документ_Type preference, EMPTY_GUID handling, dedup, drug fallback", () => {
  // C1: Документ preferred when Документ_Type is Document_МедицинскийДокумент; non-MedDoc falls back to МедицинскийДокумент_Key
  // M5: duplicate real UID deduped (keeping done over pending); EMPTY_GUID rows get distinct unique synthetic keys & never match TerraLab
  const { orders, summary } = buildOrdersList({
    rows: [
      { УникальныйИдентификаторУслуги: ORD_1, СтатусУслуги: "Назначена", Номенклатура_Key: NOM_CBC, ЦИТО: true, МедицинскийДокумент_Key: DOC_1 },
      { УникальныйИдентификаторУслуги: ORD_1, СтатусУслуги: "Выполнена", Номенклатура_Key: NOM_CBC, ЦИТО: true, Документ: DOC_2, Документ_Type: "StandardODATA.Document_МедицинскийДокумент", МедицинскийДокумент_Key: DOC_1 },
      { УникальныйИдентификаторУслуги: ORD_2, СтатусУслуги: "Назначена", Номенклатура_Key: NOM_ECG, Документ: DOC_3, Документ_Type: "StandardODATA.Document_ЗаказПациента", МедицинскийДокумент_Key: DOC_1 },
      { УникальныйИдентификаторУслуги: EMPTY_GUID, СтатусУслуги: "Отменена", Номенклатура_Key: NOM_CRP },
      { УникальныйИдентификаторУслуги: EMPTY_GUID, СтатусУслуги: "Отменена", Номенклатура_Key: NOM_CRP },
    ],
    nomenclatureById: new Map([[NOM_CBC, "CBC 'BL.1"], [NOM_ECG, "ეკგ"], [NOM_CRP, "CRP"]]),
    terralabByUid: new Map([
      [ORD_1, { status: "Ready", barcode: "TL-001" }],
      [EMPTY_GUID, { status: "Bogus", barcode: "TL-BAD" }],
    ]),
  });
  assert.equal(orders.length, 4);
  assert.equal(new Set(orders.map(o => o.uid)).size, 4);
  const o1 = orders.find(o => o.uid === ORD_1)!;
  assert.equal(o1.statusCode, "done");
  assert.equal(o1.documentId, DOC_2);
  assert.equal(o1.terralabBarcode, "TL-001");
  const o2 = orders.find(o => o.uid === ORD_2)!;
  assert.equal(o2.documentId, DOC_1);
  assert.ok(orders.filter(o => o.serviceId === NOM_CRP).every(o => o.uid !== EMPTY_GUID && !o.terralabBarcode));
  assert.deepEqual(summary, { total: 4, pending: 1, inProgress: 0, done: 1, cancelled: 2, citoPending: 0 });

  // M5 medications: dedup by non-empty Идентификатор, EMPTY_GUID treated as empty, empty drug+MNN falls back to "მედიკამენტი"
  const meds = buildMedicationsList({
    rows: [
      { Идентификатор: "m-dup", МедицинскийДокумент_Key: DOC_1, Назначение: DRUG_1, ДатаНачалаНазначения: "2026-12-10T00:00:00" },
      { Идентификатор: "m-dup", МедицинскийДокумент_Key: DOC_2, Назначение: DRUG_2, ДатаНачалаНазначения: "2026-12-12T00:00:00", РазоваяДозаНазначено: 75 },
      { Идентификатор: EMPTY_GUID, МедицинскийДокумент_Key: DOC_1, ДатаНачалаНазначения: "2026-12-11T00:00:00" },
      { Идентификатор: EMPTY_GUID, МедицинскийДокумент_Key: DOC_1, ДатаНачалаНазначения: "2026-12-11T00:00:00" },
    ],
    drugNames: new Map([[DRUG_1, "ძველი"], [DRUG_2, "კლოპიდოგრელი"]]),
    mnnNames: new Map(), scheduleNames: new Map(), routeNames: new Map(), unitNames: new Map(),
    now: new Date("2026-12-15T10:00:00Z"),
  });
  assert.equal(meds.length, 3);
  assert.equal(new Set(meds.map(m => m.id)).size, 3);
  assert.ok(meds.every(m => m.id !== EMPTY_GUID));
  assert.equal(meds.find(m => m.id === "m-dup")?.drugName, "კლოპიდოგრელი");
  assert.equal(meds.filter(m => m.drugName === "მედიკამენტი").length, 2);
});

test("M2 pickBestForm066, pickBestDischarge, Form 100 template guard, and EHR error success guard", () => {
  const statusesById = new Map([[STATUS_OPEN, "ღია"]]);
  // Discarded Form 066 excluded; EHR-sent older Form 066 beats newer unposted draft
  const best066 = pickBestForm066([
    { Ref_Key: F066_1, Date: "2026-12-14T18:00:00", Posted: true, бит_ОтброшеннаяИстория: true, бит_EHRID: "BAD" },
    { Ref_Key: F066_2, Date: "2026-12-14T17:00:00", Posted: false },
    { Ref_Key: F066_3, Date: "2026-12-13T10:00:00", Posted: true, бит_EHRID: "EHR-VALID" },
  ]);
  assert.equal(best066?.Ref_Key, F066_3);

  // Posted discharge beats newer unposted draft
  const bestDis = pickBestDischarge([
    { Ref_Key: DOC_2, Date: "2026-12-14T18:00:00", Posted: false },
    { Ref_Key: DOC_1, Date: "2026-12-14T12:00:00", Posted: true, Комментарий: "გატარებული" },
  ]);
  assert.equal(bestDis?.Ref_Key, DOC_1);

  // Non-Form-100 document number ignored when templateName is known; successful EHR log row does NOT trigger error state
  const ehrStatus = buildDischargeEhrStatus({
    numberingRows: [
      { Документ_Key: DOC_1, Номер: "NON-F100-99", ДатаСоздания: "2026-12-14T18:00:00" },
      { Документ_Key: DOC_2, Номер: "IV-100/42", ДатаСоздания: "2026-12-14T10:00:00" },
    ],
    form066Rows: [{ Ref_Key: F066_2, Date: "2026-12-14T12:00:00", Posted: true }],
    ehrHistoryRows: [
      { Period: "2026-12-14T13:00:00", Документ: F066_2, УспешнаяОтправка: true, ОтветСодержитОшибки: false, ТекстОшибки: "Residual note" },
    ],
    dischargeRows: [],
    statusesById,
    docMetaById: new Map([
      [DOC_1, { date: "2026-12-14T18:00:00", templateName: "კონსულტაცია" }],
      [DOC_2, { date: "2026-12-14T10:00:00", templateName: "ფორმა IV-100/ა" }],
    ]),
  });
  assert.equal(ehrStatus.form100Number, "IV-100/42");
  assert.equal(ehrStatus.ehrState, "not_sent");
  assert.equal(ehrStatus.ehrErrorText, null);
});

test("M1 selectEpisodeDocsForRegisters: excludes lab imports before cap and preserves Day-1 CathLab/Form100 in ICU episodes", () => {
  const TPL_LAB = guid("61a00000", 1), TPL_NOTE = guid("61a00000", 2), TPL_CATH = guid("61a00000", 3), TPL_F100 = guid("61a00000", 4);
  const templates = new Map([
    [TPL_LAB, "ლაბორატორიული ანალიზი"], [TPL_NOTE, "დღიური"],
    [TPL_CATH, "კატლაბი ანგიოგრაფია"], [TPL_F100, "ფორმა IV-100/ა"],
  ]);
  const day1CathId = guid("61b00000", 1);
  const day1F100Id = guid("61b00000", 2);
  const docs = [
    // 30 newest automated lab imports (empty CDA / system author / lab template)
    ...Array.from({ length: 30 }, (_, i) => ({
      Ref_Key: guid("61c00000", i + 1), Date: `2026-12-15T${String(i % 24).padStart(2, "0")}:00:00`,
      ШаблонМедицинскогоДокумента_Key: i % 2 === 0 ? EMPTY_GUID : TPL_LAB,
      CDAДокумент_Key: i % 3 === 0 ? EMPTY_GUID : CDA_1,
      бит_Автор_Key: i % 2 === 0 ? LAB_SYSTEM_USER_ID : EMP_DOC3,
    })),
    // 26 newer daily notes
    ...Array.from({ length: 26 }, (_, i) => ({
      Ref_Key: guid("61d00000", i + 1), Date: `2026-12-${String(14 - Math.floor(i / 2)).padStart(2, "0")}T1${i % 2}:00:00`,
      ШаблонМедицинскогоДокумента_Key: TPL_NOTE, CDAДокумент_Key: CDA_1, бит_Автор_Key: EMP_DOC3,
    })),
    // Day 1 CathLab & Form 100 (oldest!)
    { Ref_Key: day1CathId, Date: "2026-12-01T10:00:00", ШаблонМедицинскогоДокумента_Key: TPL_CATH, CDAДокумент_Key: CDA_1, бит_Автор_Key: EMP_DOC3 },
    { Ref_Key: day1F100Id, Date: "2026-12-01T09:00:00", ШаблонМедицинскогоДокумента_Key: TPL_F100, CDAДокумент_Key: CDA_1, бит_Автор_Key: EMP_DOC3 },
  ];

  const { medRadDocIds, numMdDocIds } = selectEpisodeDocsForRegisters(docs, templates, 24, 12);
  assert.equal(medRadDocIds.length, 24);
  assert.ok(medRadDocIds.includes(day1CathId), "Day-1 CathLab doc must not be dropped behind 26 diaries & 30 lab imports");
  assert.ok(medRadDocIds.includes(day1F100Id), "Day-1 Form 100 doc must not be dropped");
  assert.ok(!medRadDocIds.some(id => id.startsWith("61c00000")), "Zero automated lab imports in medRadDocIds");
  assert.equal(numMdDocIds[0], day1F100Id);
});
