import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ClinicalServiceOrderItem,
  DischargeEhrStatus,
  MedicalDocumentItem,
  MedicationOrderItem,
  PatientClinicalStatusResponse,
  PrintTemplateSummary,
  WardMovementListItem,
} from "@1c-to-1r/shared";
import { fetchClinicalStatus, fetchWardMovements } from "../src/api/client.ts";
import {
  batchStudyKey,
  batchTemplateKey,
  buildDefaultBatchSelection,
  computeBatchPrintReadiness,
  filterClinicalOrders,
  filterMedications,
  filterWardMovements,
  formatMicroSv,
  summarizeDischargeBadge,
  summarizeEhrBadge,
  type BatchPrintReadinessInput,
} from "../src/components/clinicalStatusHelpers.ts";
import { forEpisode } from "../src/hooks/useRead.ts";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(TESTS_DIR, "../src");
const readSrc = (relPath: string) => fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");

function makeDischarge(overrides: Partial<DischargeEhrStatus> = {}): DischargeEhrStatus {
  return {
    form100Number: null, form100DateFormatted: "", form100DocumentId: null,
    form066Exists: false, form066Posted: false, form066DateFormatted: "", form066StatusName: "",
    ehrId: null, ehrSentAtFormatted: "", ehrState: "no_form066", ehrErrorText: null,
    dischargeExists: false, dischargePosted: false, dischargeLocked: false,
    dischargeDateFormatted: "", dischargeComment: "",
    ...overrides,
  };
}

function makeOrder(overrides: Partial<ClinicalServiceOrderItem> = {}): ClinicalServiceOrderItem {
  return {
    uid: "ord-1", serviceId: "srv-1", serviceName: "დუპლექსსკანირება",
    statusRaw: "Назначено", statusCode: "pending", statusLabelGe: "დანიშნულია",
    cito: false, plannedAt: "2026-12-15T09:00:00", plannedAtFormatted: "15.12.2026 09:00",
    executedAt: null, executedAtFormatted: "", documentId: null,
    ...overrides,
  };
}

function makeMed(overrides: Partial<MedicationOrderItem> = {}): MedicationOrderItem {
  return {
    id: "med-1", documentId: "doc-m1", drugName: "კლოპიდოგრელი 75მგ", activeSubstance: "Clopidogrel",
    schedule: "1x1", route: "პერორალურად", dose: "75", totalCourse: "30 ტაბ", unit: "მგ",
    startDate: "2026-12-10", startDateFormatted: "10.12.2026", endDate: null, endDateFormatted: "",
    comment: "", recipeNumber: "", unid: "", isActive: true,
    ...overrides,
  };
}

function makeDoc(overrides: Partial<MedicalDocumentItem> = {}): MedicalDocumentItem {
  return {
    id: "doc-1", date: "2026-12-15T10:00:00", dateFormatted: "15.12.2026", timeFormatted: "10:00",
    dayKey: "2026-12-15", number: "001/26", episodeId: "ep-synth-1", episodeNumber: "1001/26",
    templateId: "7e669975-0000-0000-0000-000000000001", templateName: "მკურნალი ექიმის ჩანაწერი",
    authorId: "auth-1", authorName: "ექიმი სატესტო", isLab: false, hasCda: true, hasText: true,
    posted: true, category: "ექიმის ჩანაწერი", note: "",
    ...overrides,
  };
}

test("fetchClinicalStatus and fetchWardMovements use strictly relative api/... paths", async () => {
  const calls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    await fetchClinicalStatus("pat-synth-1", "ep-synth-1");
    await fetchClinicalStatus("pat-synth-1", "ep-synth-1", { refresh: true });
    await fetchWardMovements("dept-synth-1", "discharged");
    await fetchWardMovements("dept-synth-1", "transferred", { days: 7, refresh: true });

    assert.equal(calls[0], "api/patients/pat-synth-1/episodes/ep-synth-1/clinical-status");
    assert.equal(calls[1], "api/patients/pat-synth-1/episodes/ep-synth-1/clinical-status?refresh=1");
    assert.equal(calls[2], "api/wards/dept-synth-1/movements?kind=discharged&days=14");
    assert.equal(calls[3], "api/wards/dept-synth-1/movements?kind=transferred&days=7&refresh=1");
    assert.ok(calls.every(u => u.startsWith("api/") && !u.startsWith("/")));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("forEpisode rejects mismatched patientId or episodeId on PatientClinicalStatusResponse", async () => {
  const payload: PatientClinicalStatusResponse = {
    patientId: "pat-synth-1", episodeId: "ep-synth-1", fetchedAt: "2026-12-15T10:00:00Z", fromCache: false,
    condition: null, medications: [], orders: [],
    orderSummary: { total: 0, pending: 0, inProgress: 0, done: 0, cancelled: 0, citoPending: 0 },
    dischargeEhr: makeDischarge(), radiation: { records: [], totalMicroSv: null }, transfers: [], warnings: [],
  };

  const ok = await forEpisode(Promise.resolve(payload), "pat-synth-1", "ep-synth-1");
  assert.equal(ok.episodeId, "ep-synth-1");
  await assert.rejects(() => forEpisode(Promise.resolve(payload), "pat-other", "ep-synth-1"), /ისტორია არ ემთხვევა/);
  await assert.rejects(() => forEpisode(Promise.resolve(payload), "pat-synth-1", "ep-other"), /ისტორია არ ემთხვევა/);
});

test("filterClinicalOrders supports all, pending (including in_progress), cito, and done", () => {
  const orders = [
    makeOrder({ uid: "o1", statusCode: "pending", cito: true }),
    makeOrder({ uid: "o2", statusCode: "in_progress", cito: false }),
    makeOrder({ uid: "o3", statusCode: "done", cito: true }),
    makeOrder({ uid: "o4", statusCode: "cancelled", cito: false }),
  ];

  assert.deepEqual(filterClinicalOrders(orders, "all").map(o => o.uid), ["o1", "o2", "o3", "o4"]);
  assert.deepEqual(filterClinicalOrders(orders, "pending").map(o => o.uid), ["o1", "o2"]);
  assert.deepEqual(filterClinicalOrders(orders, "cito").map(o => o.uid), ["o1", "o3"]);
  assert.deepEqual(filterClinicalOrders(orders, "done").map(o => o.uid), ["o3"]);
});

test("filterMedications toggles active-only vs all medications", () => {
  const meds = [
    makeMed({ id: "m1", isActive: true }),
    makeMed({ id: "m2", isActive: false }),
    makeMed({ id: "m3", isActive: true, recipeNumber: "ER-12345" }),
  ];
  assert.deepEqual(filterMedications(meds, true).map(m => m.id), ["m1", "m3"]);
  assert.deepEqual(filterMedications(meds, false).map(m => m.id), ["m1", "m2", "m3"]);
});

test("summarizeEhrBadge maps sent, error, not_sent, and no_form066 accurately", () => {
  const sent = summarizeEhrBadge(makeDischarge({
    ehrState: "sent", ehrId: "EHR-9001", ehrSentAtFormatted: "15.12.2026 12:00",
  }));
  assert.equal(sent.label, "EHR გაგზავნილია");
  assert.equal(sent.tone, "ok");
  assert.match(sent.title ?? "", /EHR-9001/);

  const err = summarizeEhrBadge(makeDischarge({
    ehrState: "error", ehrErrorText: "დიაგნოზის კოდი არასწორია",
  }));
  assert.equal(err.label, "EHR შეცდომა");
  assert.equal(err.tone, "danger");
  assert.equal(err.title, "დიაგნოზის კოდი არასწორია");

  const notSent = summarizeEhrBadge(makeDischarge({ ehrState: "not_sent", form066Exists: true }));
  assert.equal(notSent.label, "066 არ გაგზავნილა");
  assert.equal(notSent.tone, "warn");

  const none = summarizeEhrBadge(makeDischarge({ ehrState: "no_form066" }));
  assert.equal(none.label, "066 არ არის");
  assert.equal(none.tone, "muted");
});

test("summarizeDischargeBadge handles locked, posted, draft, and active inpatient states", () => {
  assert.deepEqual(summarizeDischargeBadge(makeDischarge({ dischargeLocked: true, dischargePosted: true })), {
    label: "გაწერა დაბლოკილია", tone: "warn",
  });
  assert.deepEqual(summarizeDischargeBadge(makeDischarge({ dischargePosted: true, dischargeExists: true })), {
    label: "გაწერილია", tone: "ok",
  });
  assert.deepEqual(summarizeDischargeBadge(makeDischarge({ dischargeExists: true, dischargePosted: false })), {
    label: "გაწერის დრაფტი", tone: "warn",
  });
  assert.deepEqual(summarizeDischargeBadge(makeDischarge()), {
    label: "სტაციონარში", tone: "muted",
  });
});

test("buildDefaultBatchSelection pre-selects title-sheet, saved EPF templates, conditional labs, and printable studies", () => {
  const templates: PrintTemplateSummary[] = [
    { slug: "mkurnali", templateId: "7e669975-0000-0000-0000-000000000001", title: "მკურნალი ექიმი", paramCount: 10, areaNames: [] },
    { slug: "preop", templateId: "05766c81-0000-0000-0000-000000000001", title: "წინასაოპერაციო", paramCount: 8, areaNames: [] },
  ];
  const docs: MedicalDocumentItem[] = [
    makeDoc({ id: "d-mk", templateId: "7e669975-0000-0000-0000-000000000001", templateName: "მკურნალი ექიმი" }),
    makeDoc({ id: "d-duplex", templateId: "99999999-0000-0000-0000-000000000002", templateName: "ქვედა კიდურების დუპლექსსკანირება", category: "კვლევა" }),
    makeDoc({ id: "d-anesth", templateId: "99999999-0000-0000-0000-000000000003", templateName: "ანესთეზიის ოქმი", category: "კვლევა" }),
    makeDoc({ id: "d-066", templateId: "99999999-0000-0000-0000-000000000004", templateName: "სტატისტიკური ბარათი ფორმა 066", category: "კვლევა" }),
  ];

  const withLabs = buildDefaultBatchSelection(templates, docs, true);
  assert.equal(withLabs.has("title-sheet"), true);
  assert.equal(withLabs.has(batchTemplateKey("mkurnali")), true);
  assert.equal(withLabs.has(batchTemplateKey("preop")), false);
  assert.equal(withLabs.has("labs"), true);
  assert.equal(withLabs.has(batchStudyKey("d-duplex")), true);
  assert.equal(withLabs.has(batchStudyKey("d-anesth")), false);
  assert.equal(withLabs.has(batchStudyKey("d-066")), false);

  const withoutLabs = buildDefaultBatchSelection(templates, docs, false);
  assert.equal(withoutLabs.has("labs"), false);
  assert.equal(withoutLabs.has("title-sheet"), true);
});

test("filterWardMovements and formatMicroSv handle Georgian search and radiation formatting", () => {
  const items: WardMovementListItem[] = [
    {
      patientId: "p-1", fullName: "პაციენტი პირველი", episodeId: "e-1", episodeNumber: "1001/26",
      period: "2026-12-14T11:00:00", dateFormatted: "14.12.2026", timeFormatted: "11:00",
      movementTypeRaw: "Перевод", movementLabelGe: "გადაყვანა", destinationDepartmentName: "რეანიმაცია",
    },
    {
      patientId: "p-2", fullName: "პაციენტი მეორე", episodeId: "e-2", episodeNumber: "2002/26",
      period: "2026-12-15T12:00:00", dateFormatted: "15.12.2026", timeFormatted: "12:00",
      movementTypeRaw: "Выписка", movementLabelGe: "გაწერა", destinationDepartmentName: "",
    },
  ];
  assert.equal(filterWardMovements(items, "რეანიმ").length, 1);
  assert.equal(filterWardMovements(items, "2002/26")[0]?.patientId, "p-2");
  assert.equal(formatMicroSv(109.894), "109.89 მკზვ");
  assert.equal(formatMicroSv(null, "45.5"), "45.5");
});

test("Sprint 6 UI & CSS hooks: tabs, forEpisode guard, BatchPrintView doc-id check, and print rules", () => {
  assert.ok(readSrc("main.tsx").includes('import "./clinicalStatus.css"'));
  const css = readSrc("clinicalStatus.css");
  assert.ok(css.includes(".batch-print-controls"));
  assert.ok(css.includes("break-after: page;"));
  assert.ok(readSrc("components/WardScreen.tsx").includes("WardMovementsView"));
  assert.ok(readSrc("components/PatientScreen.tsx").includes('orders: "დანიშნულება"'));
  assert.ok(readSrc("components/PatientScreen.tsx").includes("forEpisode(fetchClinicalStatus("));
  assert.ok(readSrc("components/OverviewTab.tsx").includes("ClinicalStatusStrip"));
  assert.ok(readSrc("components/print/PrintStudioModal.tsx").includes("BatchPrintView"));
  assert.ok(readSrc("components/print/BatchPrintView.tsx").includes("if (res.id !== requestedId)"));
});

function makeReadinessInput(overrides: Partial<BatchPrintReadinessInput> = {}): BatchPrintReadinessInput {
  return {
    selectedKeys: new Set(["title-sheet", batchTemplateKey("mkurnali"), "labs", batchStudyKey("study-1")]),
    userTouched: false,
    templatesLoading: false, templatesError: null, templatesErrorStatus: null,
    docsLoading: false, docsError: null, docsErrorStatus: null,
    titleSheetLoading: false, titleSheetHasData: true, titleSheetError: null, titleSheetErrorStatus: null,
    labsLoading: false, labsError: null, labsErrorStatus: null,
    selectedTemplateSlugs: ["mkurnali"],
    selectedTemplateMatchedDocIds: { mkurnali: "doc-mk" },
    selectedStudyIds: ["study-1"],
    layoutLoadedSlugs: { mkurnali: true }, layoutErrors: {}, layoutErrorStatuses: {},
    docLoadedIds: { "doc-mk": true, "study-1": true }, docErrors: {}, docErrorStatuses: {},
    ...overrides,
  };
}

test("C3: computeBatchPrintReadiness enforces error gating, 401 detection, and labs/titleSheet loading guards", () => {
  const ready = computeBatchPrintReadiness(makeReadinessInput());
  assert.deepEqual(ready, { any401: false, authReason: null, pendingCount: 0, selectedErrorCount: 0, isReady: true });

  // Any selected item error blocks print readiness
  const docErr = computeBatchPrintReadiness(makeReadinessInput({
    docLoadedIds: { "doc-mk": true },
    docErrors: { "study-1": "სერვერის შეცდომა" },
    docErrorStatuses: { "study-1": 500 },
  }));
  assert.equal(docErr.selectedErrorCount, 1);
  assert.equal(docErr.any401, false);
  assert.equal(docErr.isReady, false);

  // templatesError or docsError blocks print readiness
  const tplErr = computeBatchPrintReadiness(makeReadinessInput({ templatesError: "ვერ ჩაიტვირთა", templatesErrorStatus: 502 }));
  assert.equal(tplErr.isReady, false);
  assert.equal(tplErr.selectedErrorCount, 1);

  // Any 401 across titleSheet / templates / docs / labs / layouts / docDetails triggers any401 + blocks print
  const auth401 = computeBatchPrintReadiness(makeReadinessInput({
    layoutLoadedSlugs: {},
    layoutErrors: { mkurnali: "HTTP 401" },
    layoutErrorStatuses: { mkurnali: 401 },
  }));
  assert.equal(auth401.any401, true);
  assert.equal(auth401.isReady, false);

  const docs401 = computeBatchPrintReadiness(makeReadinessInput({ docsError: "1C-ში შესვლა აუცილებელია", docsErrorStatus: 401 }));
  assert.equal(docs401.any401, true);
  assert.equal(docs401.isReady, false);

  // Default untouched selection waits for labsLoading even if "labs" not yet in selectedKeys
  const labsStillLoadingDefault = computeBatchPrintReadiness(makeReadinessInput({
    selectedKeys: new Set(["title-sheet"]),
    selectedTemplateSlugs: [],
    selectedStudyIds: [],
    userTouched: false,
    labsLoading: true,
  }));
  assert.equal(labsStillLoadingDefault.isReady, false);

  // User-unchecked labs does NOT block on labsLoading
  const labsUncheckedTouched = computeBatchPrintReadiness(makeReadinessInput({
    selectedKeys: new Set(["title-sheet"]),
    selectedTemplateSlugs: [],
    selectedStudyIds: [],
    userTouched: true,
    labsLoading: true,
  }));
  assert.equal(labsUncheckedTouched.isReady, true);

  // titleSheetLoading blocks when an EPF template or labs is selected (even if title-sheet is unchecked)
  const tplNeedsTitle = computeBatchPrintReadiness(makeReadinessInput({
    selectedKeys: new Set([batchTemplateKey("mkurnali")]),
    selectedStudyIds: [],
    userTouched: true,
    titleSheetLoading: true,
    titleSheetHasData: false,
  }));
  assert.equal(tplNeedsTitle.isReady, false);

  const labsNeedsTitle = computeBatchPrintReadiness(makeReadinessInput({
    selectedKeys: new Set(["labs"]),
    selectedTemplateSlugs: [],
    selectedStudyIds: [],
    userTouched: true,
    titleSheetLoading: true,
    titleSheetHasData: false,
  }));
  assert.equal(labsNeedsTitle.isReady, false);
});

test("A6 QA fixes M4, M5, Minor #2, and Minor #5 are wired cleanly across components and CSS", () => {
  // M4: patient+episode keys & StrictMode finally guard + scope reset
  assert.ok(readSrc("components/PatientScreen.tsx").includes("key={`print-${patient.id}-${activeEpisode.id}`}"));
  const studio = readSrc("components/print/PrintStudioModal.tsx");
  assert.ok(studio.includes("key={`${patient.id}:${episode.id}`}"));
  assert.ok(studio.includes("templatesError={templatesRead.error}"));
  assert.ok(studio.includes("docsError={!initialDocs ? docsRead.error : null}"));
  const batch = readSrc("components/print/BatchPrintView.tsx");
  assert.ok(batch.includes("if (!signal.aborted) inFlightRef.current.delete(k);"));
  assert.ok(batch.includes("prevScopeRef.current !== scopeKey"));

  // M5: unique composite key for CathLab radiation records
  assert.ok(readSrc("components/OrdersMedsTab.tsx").includes('key={`${rec.documentId || "rad"}:${idx}`}'));

  // C3 & Minor #2: CSS specificity + print rules for errored batch sections & Orders tab
  const css = readSrc("clinicalStatus.css");
  assert.ok(css.includes(".print-studio-item.print-studio-batch-btn"));
  assert.ok(css.includes(".print-studio-item.print-studio-batch-btn.is-active"));
  assert.ok(css.includes(".batch-print-section:has(.batch-print-item-error, .read-error)"));
  assert.ok(css.includes(".orders-tab { display: block !important; }"));
  assert.ok(css.includes(".cs-table-wrap { overflow: visible !important; }"));

  // Minor #5: active-ward freshness/badges/refresh hidden on discharged & transferred tabs
  const ward = readSrc("components/WardScreen.tsx");
  assert.ok(ward.includes('{wardMode === "active" && (\n            <span className={`ward-freshness-pill'));
  assert.ok(ward.includes('{wardMode === "active" && ward && !loading && ('));
  assert.ok(ward.includes('{wardMode === "active" && (\n              <button type="button" className="ward-refresh-btn"'));
});

