import assert from "node:assert/strict";
import test from "node:test";
import {
  computeLabRowTrend,
  type EpisodeSummary,
  type MedicalDocumentItem,
  type PatientLabPoint,
} from "@1c-to-1r/shared";
import { fetchPatientDiagnoses } from "../src/api/client.ts";
import { labView } from "../src/components/labPresentation.ts";
import {
  extractOverviewProcedures,
  formatTrendSummary,
  getSummaryCompleteRowKeys,
  groupDocumentsByCategory,
  pickDefaultLabRowKey,
  selectOverviewLabRows,
  selectOverviewRecentDocs,
} from "../src/components/patientSummary.ts";

const SYNTH_PATIENT = "11111111-2222-3333-4444-555555555555";
const SYNTH_EP = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function makeDoc(overrides: Partial<MedicalDocumentItem> = {}): MedicalDocumentItem {
  return {
    id: "doc-1",
    date: "2026-12-15T09:00:00",
    dateFormatted: "15.12.2026",
    timeFormatted: "09:00",
    dayKey: "2026-12-15",
    number: "001",
    episodeId: SYNTH_EP,
    episodeNumber: "1001",
    templateId: "tpl-1",
    templateName: "დღიური ჩანაწერი",
    authorId: "auth-1",
    authorName: "ექიმი ა.",
    isLab: false,
    hasCda: true,
    hasText: true,
    posted: true,
    category: "ექიმის ჩანაწერი",
    note: "",
    ...overrides,
  };
}

function makeEpisode(isOpen: boolean): EpisodeSummary {
  return {
    id: SYNTH_EP, number: "1001", type: "სტაციონარი", isStationary: true, isOpen,
    status: isOpen ? "ღია" : "დახურული",
    openedDate: "2026-12-10T09:00:00", openedDateFormatted: "10.12.2026",
    closedDate: isOpen ? null : "2026-12-14T15:00:00", closedDateFormatted: isOpen ? "" : "14.12.2026",
    admissionDate: "2026-12-10T09:00:00", admissionDateFormatted: "10.12.2026",
    dischargeDate: isOpen ? null : "2026-12-14T15:00:00", dischargeDateFormatted: isOpen ? "" : "14.12.2026",
    bedDays: 5, outcome: "", clinicalDiagnosis: "სატესტო დიაგნოზი",
  };
}

function makeLab(overrides: Partial<PatientLabPoint> = {}): PatientLabPoint {
  return {
    date: "2026-12-15T08:00:00",
    dateFormatted: "15.12.2026",
    timeFormatted: "08:00",
    documentId: "lab-doc-1",
    episodeId: SYNTH_EP,
    parameterId: "param-hgb",
    parameterName: "ჰემოგლობინი (HGB)",
    value: "95",
    numericValue: 95,
    unit: "g/L",
    min: "120",
    max: "160",
    normText: "120-160",
    flag: "low",
    flagLabelGe: "დაბალი",
    flagSource: "range",
    specimen: "blood",
    ...overrides,
  };
}

test("extractOverviewProcedures excludes pre-op & team sheets, collapses same-day anesthesia, and gates POD to open episodes", () => {
  const now = new Date("2026-12-15T10:00:00+04:00"); // 2026-12-15 Tbilisi
  const docs = [
    makeDoc({ id: "future-draft", date: "2026-12-17T09:00:00", templateName: "ოპერაციის ოქმი", posted: false, category: "ოპერაცია და ანესთეზია" }),
    makeDoc({ id: "team", date: "2026-12-15T08:00:00", templateName: "საოპერაციო ბრიგადა", category: "ოპერაცია და ანესთეზია" }),
    makeDoc({ id: "preop", date: "2026-12-15T07:30:00", templateName: "წინასაოპერაციო ეპიკრიზი", category: "ოპერაცია და ანესთეზია" }),
    makeDoc({ id: "op-today", date: "2026-12-15T09:00:00", templateName: "ოპერაციის ოქმი", category: "ოპერაცია და ანესთეზია" }),
    makeDoc({ id: "anes-same-day", date: "2026-12-15T09:05:00", templateName: "ანესთეზიის ოქმი", category: "ოპერაცია და ანესთეზია" }),
    makeDoc({ id: "op-2d-ago", date: "2026-12-13T11:00:00", templateName: "კატლაბ ჩარევის ოქმი", category: "ოპერაცია და ანესთეზია" }),
    makeDoc({ id: "proc-1", date: "2026-12-14T10:00:00", templateName: "ჭრილობის გადახვევა", category: "პროცედურა" }),
  ];

  const openRes = extractOverviewProcedures(docs, makeEpisode(true), now);
  assert.deepEqual(openRes.operations.map(o => [o.doc.id, o.postOpDays]), [
    ["op-today", 0],
    ["op-2d-ago", 2],
  ]);
  assert.deepEqual(openRes.procedures.map(p => p.id), ["proc-1"]);
  assert.equal(openRes.preOpDoc, null);

  // Closed episode NEVER renders postOpDays
  const closedRes = extractOverviewProcedures(docs, makeEpisode(false), now);
  assert.deepEqual(closedRes.operations.map(o => o.postOpDays), [null, null]);

  // "all" episodes (null activeEpisode) NEVER renders postOpDays
  const allRes = extractOverviewProcedures(docs, null, now);
  assert.deepEqual(allRes.operations.map(o => o.postOpDays), [null, null]);

  // Pre-op only fallback when 0 ops & 0 procedures
  const preOpOnly = extractOverviewProcedures([docs[1]!, docs[2]!], makeEpisode(true), now);
  assert.equal(preOpOnly.operations.length, 0);
  assert.equal(preOpOnly.preOpDoc?.id, "preop");
});

test("selectOverviewLabRows prioritizes pinned + acute abnormal rows and tracks hiddenAbnormalCount", () => {
  const points: PatientLabPoint[] = [
    makeLab({ parameterId: "hgb", parameterName: "ჰემოგლობინი (HGB)", value: "130", numericValue: 130, flag: "normal" }),
    makeLab({ parameterId: "plt", parameterName: "თრომბოციტები (PLT)", value: "210", numericValue: 210, flag: "normal", min: "150", max: "400" }),
    makeLab({ parameterId: "crp", parameterName: "C-რეაქტიული ცილა (CRP)", value: "98", numericValue: 98, flag: "high", min: "0", max: "5" }),
    makeLab({ parameterId: "alt", parameterName: "ალანინამინოტრანსფერაზა (ALT)", value: "85", numericValue: 85, flag: "high", min: "0", max: "40" }),
  ];
  const model = labView(points);
  const { rows, hiddenAbnormalCount } = selectOverviewLabRows(model, 3);
  assert.equal(rows.length, 3);
  assert.equal(hiddenAbnormalCount, 1);
  // Both pinned rows (HGB + PLT) plus acute abnormal CRP included; ALT hidden
  assert.ok(rows.some(r => r.group.code === "HGB"));
  assert.ok(rows.some(r => r.group.code === "PLT"));
  assert.ok(rows.some(r => r.group.code === "CRP"));
  assert.ok(!rows.some(r => r.group.code === "ALT"));
});

test("selectOverviewRecentDocs and groupDocumentsByCategory respect clinical filtering and vascular priority order", () => {
  const docs = [
    makeDoc({ id: "lab", isLab: true, category: "ლაბორატორია", templateName: "სისხლის ანალიზი" }),
    makeDoc({ id: "ord", isOrder: true, category: "დანიშნულება", templateName: "დანიშნულების ფურცელი" }),
    makeDoc({ id: "note", category: "ექიმის ჩანაწერი", templateName: "დღიური" }),
    makeDoc({ id: "op", category: "ოპერაცია და ანესთეზია", templateName: "ოპერაციის ოქმი" }),
    makeDoc({ id: "study", category: "კვლევა", templateName: "დუპლექს-სკანირება" }),
  ];
  assert.deepEqual(selectOverviewRecentDocs(docs, 5).map(d => d.id), ["note", "op", "study"]);

  const grouped = groupDocumentsByCategory(docs);
  assert.deepEqual(grouped.map(g => g.category), [
    "ოპერაცია და ანესთეზია",
    "კვლევა",
    "ექიმის ჩანაწერი",
    "დანიშნულება",
    "ლაბორატორია",
  ]);
});

test("pickDefaultLabRowKey and formatTrendSummary produce neutral deltas and mismatch tags", () => {
  const hgbPoints = [
    makeLab({ date: "2026-12-14T08:00:00", dateFormatted: "14.12.2026", value: "78", numericValue: 78, flag: "low" }),
    makeLab({ date: "2026-12-15T08:00:00", dateFormatted: "15.12.2026", value: "95", numericValue: 95, flag: "low" }),
  ];
  const model = labView(hgbPoints);
  assert.equal(pickDefaultLabRowKey(model.rows), model.rows[0]!.group.rowKey);

  const row = model.rows[0]!;
  const risingLow = computeLabRowTrend({ latest: row.latest, previous: row.previous, numericPoints: row.group.numericPoints });
  assert.equal(formatTrendSummary(risingLow).deltaText, "↗ +17");

  const ablMismatch = computeLabRowTrend({
    latest: [makeLab({ sourceAnalyzer: "ABL90", value: "95", numericValue: 95 })],
    previous: [makeLab({ sourceAnalyzer: undefined, value: "90", numericValue: 90 })],
    numericPoints: [],
  });
  const ablFmt = formatTrendSummary(ablMismatch);
  assert.equal(ablFmt.deltaText, "");
  assert.equal(ablFmt.tagText, "სხვადასხვა ანალიზატორი");
  assert.match(ablFmt.title, /ABL90 vs ცენტრალური ლაბორატორია/);

  const crossEp = computeLabRowTrend({
    latest: [makeLab({ episodeId: "ep-2", value: "95", numericValue: 95 })],
    previous: [makeLab({ episodeId: "ep-1", value: "90", numericValue: 90 })],
    numericPoints: [],
  });
  assert.equal(formatTrendSummary(crossEp).tagText, "სხვა ისტ.");
});

test("fetchPatientDiagnoses builds strictly relative api/... URL with refresh=1", async () => {
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    urls.push(String(input));
    return Promise.resolve(new Response(JSON.stringify({ patientId: SYNTH_PATIENT, episodeId: SYNTH_EP, summary: null, items: [] }), {
      status: 200, headers: { "Content-Type": "application/json" },
    }));
  }) as typeof fetch;

  try {
    await fetchPatientDiagnoses(SYNTH_PATIENT, SYNTH_EP);
    await fetchPatientDiagnoses(SYNTH_PATIENT, SYNTH_EP, undefined, { refresh: true });
    await fetchPatientDiagnoses(SYNTH_PATIENT, null, undefined, { refresh: true });
  } finally {
    globalThis.fetch = original;
  }

  for (const url of urls) {
    assert.ok(url.startsWith("api/"), `Expected relative api/ URL, got: ${url}`);
    assert.ok(!url.startsWith("/"));
  }
  assert.deepEqual(urls, [
    `api/patients/${SYNTH_PATIENT}/diagnoses?episode=${SYNTH_EP}`,
    `api/patients/${SYNTH_PATIENT}/diagnoses?episode=${SYNTH_EP}&refresh=1`,
    `api/patients/${SYNTH_PATIENT}/diagnoses?refresh=1`,
  ]);
});

test("getSummaryCompleteRowKeys matches BFF summary rows even when non-pinned abnormal rows are promoted to index 0", () => {
  // Case 1: hasPinned === true -> pinned row included, non-pinned abnormal CRP excluded
  const pinnedModel = labView([
    makeLab({ parameterId: "hgb", parameterName: "ჰემოგლობინი (HGB)", value: "130", numericValue: 130, flag: "normal" }),
    makeLab({ parameterId: "crp", parameterName: "C-რეაქტიული ცილა (CRP)", value: "98", numericValue: 98, flag: "high", min: "0", max: "5" }),
  ]);
  const pinnedComplete = getSummaryCompleteRowKeys(pinnedModel);
  const hgbRow = pinnedModel.rows.find(r => r.group.code === "HGB")!;
  const crpRow = pinnedModel.rows.find(r => r.group.code === "CRP")!;
  assert.equal(pinnedComplete.has(hgbRow.group.rowKey), true);
  assert.equal(pinnedComplete.has(crpRow.group.rowKey), false);

  // Case 2: hasPinned === false with 7 non-pinned rows (ა..ვ normal + index-6 abnormal შარდოვანა)
  const unpinnedPoints: PatientLabPoint[] = [
    makeLab({ parameterId: "p1", parameterName: "ალბუმინი", value: "40", numericValue: 40, flag: "normal" }),
    makeLab({ parameterId: "p2", parameterName: "ბილირუბინი", value: "12", numericValue: 12, flag: "normal" }),
    makeLab({ parameterId: "p3", parameterName: "გამა-გტ", value: "24", numericValue: 24, flag: "normal" }),
    makeLab({ parameterId: "p4", parameterName: "დ-პარამეტრი", value: "10", numericValue: 10, flag: "normal" }),
    makeLab({ parameterId: "p5", parameterName: "ე-პარამეტრი", value: "15", numericValue: 15, flag: "normal" }),
    makeLab({ parameterId: "p6", parameterName: "ვ-პარამეტრი", value: "20", numericValue: 20, flag: "normal" }),
    makeLab({ parameterId: "p7", parameterName: "შარდოვანა", value: "19.5", numericValue: 19.5, flag: "high", min: "2.5", max: "8.3" }),
  ];
  const unpinnedModel = labView(unpinnedPoints);
  const { rows: visibleRows } = selectOverviewLabRows(unpinnedModel, 12);
  const ureaRow = unpinnedModel.rows.find(r => r.group.parameterName === "შარდოვანა")!;
  assert.equal(visibleRows[0]!.group.rowKey, ureaRow.group.rowKey);
  assert.equal(getSummaryCompleteRowKeys(unpinnedModel).has(ureaRow.group.rowKey), false);
});
