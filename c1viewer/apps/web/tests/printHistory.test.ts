import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { MedicalDocumentItem } from "@1c-to-1r/shared";
import { buildHistoryPrintPlan } from "../src/components/print/printMappers.ts";
import { ANGIOLOGY_PRINT_TEMPLATES } from "../../bff/src/routes/printLayouts.ts";

const WEB_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const readSrc = (rel: string) => fs.readFileSync(path.join(WEB_SRC, rel), "utf8");

function doc(id: string, templateId: string, templateName: string, date: string, extra: Partial<MedicalDocumentItem> = {}): MedicalDocumentItem {
  return {
    id, date, dateFormatted: date.slice(0, 10), timeFormatted: "", dayKey: date.slice(0, 10), number: id,
    episodeId: "e1", episodeNumber: "1", templateId, templateName, authorId: "", authorName: "",
    isLab: false, hasCda: true, hasText: false, posted: true, category: "სხვა" as MedicalDocumentItem["category"], note: "",
    ...extra,
  };
}

const TEMPLATES = [
  { slug: "f100a", templateId: "1eb34062-0000-0000-0000-000000000000", title: "ფორმა 100/ა" },
  { slug: "diary", templateId: "ffc257c8-0000-0000-0000-000000000000", title: "დღიური" },
  { slug: "opnew", templateId: "1eb75733-0000-0000-0000-000000000000", title: "ოპერაციის ოქმი" },
  { slug: "catlab2", templateId: "7b796165-0000-0000-0000-000000000000", title: "კატლაბის ოქმი" },
  { slug: "mkurnali", templateId: "7e669975-0000-0000-0000-000000000000", title: "მკურნალი ექიმის ჩანაწერი" },
  { slug: "preop", templateId: "05766c81-0000-0000-0000-000000000000", title: "წინასაოპერაციო ეპიკრიზი" },
  { slug: "echo", templateId: "aaaaaaaa-0000-0000-0000-000000000000", title: "ტრანსთორაკალური ექოკარდიოგრაფია" },
];

test("history plan prints every saved form in the paper-history order, each group chronological", () => {
  const docs = [
    doc("d2", "ffc257c8-1", "დღიური", "2026-03-03T09:00:00"),
    doc("d1", "ffc257c8-1", "დღიური", "2026-03-02T09:00:00"),
    doc("op2", "1eb75733-1", "ოპ", "2026-03-02T12:00:00"),
    doc("cat1", "7b796165-1", "კატლაბი", "2026-03-01T12:00:00"),
    doc("mk", "7e669975-1", "მკურნალი", "2026-03-01T08:00:00"),
    doc("echo", "aaaaaaaa-0000-0000-0000-000000000000", "ექო", "2026-03-01T10:00:00"),
    doc("lab", "x", "სისხლის ანალიზი", "2026-03-01T07:00:00", { isLab: true }),
    doc("f100", "1eb34062-1", "100/ა", "2026-03-04T10:00:00"),
  ];
  const plan = buildHistoryPrintPlan(TEMPLATES, docs);
  assert.deepEqual(plan.entries.map(e => e.key), [
    "title-sheet", "tpl:f100", "tpl:mk", "tpl:cat1", "tpl:op2", "tpl:d1", "tpl:d2", "tpl:echo", "lab:lab",
  ]);
  assert.deepEqual(plan.missing, ["წინასაოპერაციო ეპიკრიზი"]);
  assert.equal(plan.entries.filter(e => e.kind === "lab-doc").length, 1, "each lab document prints on its own 1C sheet");
});

test("history plan can skip the title sheet", () => {
  const plan = buildHistoryPrintPlan(TEMPLATES, [doc("d1", "ffc257c8-1", "დღიური", "2026-03-02")], { includeTitleSheet: false });
  assert.deepEqual(plan.entries.map(e => e.kind), ["template"]);
});

test("echo print template is looked up by title (no fixed EPF prefix)", () => {
  const echo = ANGIOLOGY_PRINT_TEMPLATES.find(t => t.slug === "echo");
  assert.ok(echo?.titleRe);
  assert.ok(echo.titleRe.test("ტრანსთორაკალური ექოკარდიოგრაფია"));
  assert.ok(!echo.titleRe.test("დღიური"));
});

test("one-click history print is wired: patient button → Print Studio history mode → auto print", () => {
  const screen = readSrc("components/PatientScreen.tsx");
  assert.ok(screen.includes("btn-print-history"));
  assert.ok(screen.includes('setPrintStudio("history")'));
  const modal = readSrc("components/print/PrintStudioModal.tsx");
  assert.ok(modal.includes("HistoryPrintView"));
  assert.ok(modal.includes('initialMode === "history"'));
  const view = readSrc("components/print/HistoryPrintView.tsx");
  assert.ok(view.includes("window.print()"));
  assert.ok(view.includes("history-print-section"));
  const css = readSrc("print-forms.css");
  assert.match(css, /\.history-print-section\s*\{\s*break-after:\s*page/);
  assert.doesNotMatch(css, /@page mxl1c|page: mxl1c/, "no named page: physical printers shrink named pages");
});

test("title sheet is filled from F-100, the admission note and the operation protocols", async () => {
  const { enrichTitleSheet, selectTitleSheetSourceDocs, DEPARTMENT_HEAD_NAME, NO_ALLERGY_TEXT, NO_COMPLICATION_TEXT } =
    await import("../src/components/print/titleSheetSources.ts");
  const docs = [
    doc("f1", "1eb34062-1", "100/ა", "2026-03-04T10:00:00"),
    doc("mk", "7e669975-1", "მკურნალი", "2026-03-01T08:00:00"),
    doc("op", "1eb75733-1", "ოპ", "2026-03-02T12:00:00"),
    doc("cat", "7b796165-1", "კატლაბი", "2026-03-01T12:00:00"),
  ];
  const sel = selectTitleSheetSourceDocs(TEMPLATES, docs);
  assert.equal(sel.f100?.id, "f1");
  assert.equal(sel.mkurnali?.id, "mk");
  assert.deepEqual(sel.operations.map(d => d.id), ["cat", "op"]);

  const base = {
    patientId: "p", episodeId: "e", cardNumber: "1/26", fetchedAt: "", bloodGroupRh: "", allergies: "", dangerousInfections: "",
    fullName: "ტესტი", sex: "", birthDateFormatted: "", ageYears: 60, maritalStatus: null, personalId: "", address: "",
    phone: "", occupation: "", insuranceCompany: "", policyNumber: "", admissionDateTime: "01.03.2026 09:00", departmentName: "",
    roomName: "", transfersText: "", transportType: "", broughtBy: "", referredBy: "", urgentAdmission: null, hoursSinceOnset: "",
    hoursSinceTrauma: "", plannedAdmission: null, referralDiagnosis: "", admissionDiagnosis: "ძველი", clinicalDiagnosis: "ძველი",
    clinicalDiagnosisDate: "", finalPrimaryDiagnosis: "", finalComplications: "", finalConcomitant: "", hospitalizedThisYear: "",
    operations: [], sickLeaveNumber: "", sickLeaveFrom: "", sickLeaveTo: "", outcome: null, deathDate: "", transferredToFacility: "",
    otherNotes: "", dischargeDateTime: "", bedDays: null, attendingDoctor: "BFF ექიმი", departmentHead: "სხვა",
  } as const;
  const out = enrichTitleSheet({ ...base, operations: [] }, {
    f100: {
      ЗаключениеОСостоянииЗдоровья: "I70.2 ათეროსკლეროზი",
      СопутствующиеЗаболевания: "I10 ჰიპერტენზია\nE11 დიაბეტი",
      ДатаВыписка: "09.03.2026 14:00",
      ДатаГоспитализацияВСтационар: "01.03.2026 11:00",
      ЛечащийВрач: "ექიმი ფ100",
    },
    mkurnali: { Alergies: "" },
    operations: [
      { doc: sel.operations[0]!, fields: { НаименованиеОперации: "კორონაროგრაფია", ВремяНачалаОперации: "01.03.2026 12:10", ВремяОкончанияОперации: "01.03.2026 12:50", Анестезия: "Местная" } },
      { doc: sel.operations[1]!, fields: { НаименованиеОперации: "შუნტირება", ВремяНачалаОперации: "02.03.2026 23:30", ВремяОкончанияОперации: "03.03.2026 01:10", Анестезия: "ზოგადი" } },
    ],
    labRows: [{ parameterName: "სისხლის ჯგუფი", value: "A (II)" }, { parameterName: "რეზუს ფაქტორი", value: "+" }],
  });
  assert.equal(out.admissionDiagnosis, "I70.2 ათეროსკლეროზი\nI10 ჰიპერტენზია\nE11 დიაბეტი");
  assert.equal(out.clinicalDiagnosis, out.admissionDiagnosis);
  assert.equal(out.finalPrimaryDiagnosis, "I70.2 ათეროსკლეროზი");
  assert.equal(out.finalConcomitant, "I10 ჰიპერტენზია\nE11 დიაბეტი");
  assert.deepEqual(out.operations, [
    { name: "კორონაროგრაფია", dateRange: "01.03.2026 12:10 – 12:50", anesthesia: "ადგილობრივი", complications: NO_COMPLICATION_TEXT },
    { name: "შუნტირება", dateRange: "02.03.2026 23:30 – 03.03.2026 01:10", anesthesia: "ზოგადი", complications: NO_COMPLICATION_TEXT },
  ]);
  assert.equal(out.dischargeDateTime, "09.03.2026 14:00");
  assert.equal(out.bedDays, 8);
  assert.equal(out.attendingDoctor, "ექიმი ფ100");
  assert.equal(out.departmentHead, DEPARTMENT_HEAD_NAME);
  assert.equal(out.allergies, NO_ALLERGY_TEXT);
  assert.equal(out.bloodGroupRh, "A (II) Rh (+)");

  const noDocs = enrichTitleSheet({ ...base, operations: [] }, {});
  assert.equal(noDocs.admissionDiagnosis, "ძველი", "without F-100 the card's own diagnoses stay");
  assert.equal(noDocs.attendingDoctor, "BFF ექიმი");
  assert.equal(noDocs.departmentHead, DEPARTMENT_HEAD_NAME);
});

test("paper saving: a form whose last sheet holds only a small tail is scaled to end one sheet earlier", async () => {
  const { fitZoomToSaveSheet, countPages, A4_PRINTABLE_HEIGHT_PX: H, MIN_FIT_ZOOM } = await import("../src/components/print/pageFit.ts");
  const rows = (n: number, h = 20) => Array.from({ length: n }, () => h);
  // One full page of rows + 2 signature rows on a second sheet → fits on one sheet at ~96 %.
  const tail = [...rows(Math.floor((H * 0.985) / 20)), 20, 20];
  assert.equal(countPages(tail, H), 2);
  const z = fitZoomToSaveSheet(tail);
  assert.ok(z < 1 && z >= MIN_FIT_ZOOM, String(z));
  assert.equal(countPages(tail, H, z), 1);
  // Half a page spills over → would need < 85 %: stays at 100 %.
  assert.equal(fitZoomToSaveSheet([...rows(51), ...rows(26)]), 1);
  // Already one sheet → unchanged.
  assert.equal(fitZoomToSaveSheet(rows(10)), 1);
  // Three sheets with a small tail → two sheets.
  const three = [...rows(Math.floor((H * 0.985) / 20) * 2), 20];
  const z3 = fitZoomToSaveSheet(three);
  assert.ok(z3 < 1 && countPages(three, H, z3) === 2);
});

test("1C forms apply the paper-saving zoom and print on A4 with 10 mm margins", () => {
  const doc = readSrc("components/print/MxlPrintDocument.tsx");
  assert.ok(doc.includes("fitZoomToSaveSheet"));
  assert.ok(doc.includes("print-studio-no-print"), "the note about the reduced scale is not printed");
  assert.match(readSrc("print-forms.css"), /@page \{ size: A4 portrait; margin: 10mm; \}/);
});

test("rows joined by a spanning cell are packed as one block", async () => {
  const { unbreakableBlockHeights } = await import("../src/components/print/pageFit.ts");
  assert.deepEqual(unbreakableBlockHeights([10, 20, 30, 40, 50], [1, 3, 1, 1, 1]), [10, 90, 50]);
  assert.deepEqual(unbreakableBlockHeights([10, 20, 30, 40], [2, 3, 1, 1]), [100], "overlapping spans chain");
});

test("1C anesthesia enum values print in Georgian on protocols and the title sheet", async () => {
  const { anesthesiaGe, buildMxlDefaultValues } = await import("../src/components/print/printMappers.ts");
  assert.equal(anesthesiaGe("Местная"), "ადგილობრივი");
  assert.equal(anesthesiaGe("Общая"), "ზოგადი");
  assert.equal(anesthesiaGe("Эндотрахеальный наркоз"), "ზოგადი");
  assert.equal(anesthesiaGe("Спинальная"), "სპინალური");
  assert.equal(anesthesiaGe("Комбинированная"), "კომბინირებული");
  assert.equal(anesthesiaGe("ВнутривеннаяСедация"), "სედაცია");
  assert.equal(anesthesiaGe("ადგილობრივი"), "ადგილობრივი");
  assert.equal(anesthesiaGe("სხვა"), "სხვა", "unknown values stay as they are");
  const v = buildMxlDefaultValues(null, null, null, { Анестезия: "Местная", NCSP: "Местная" });
  assert.equal(v.Анестезия, "ადგილობრივი");
  assert.equal(v.NCSP, "Местная", "only the anesthesia field is translated");
});

test("lab results print on 1C's own lab sheet; stamp and signatures are not in the repository", async () => {
  const { LAB_RESULT_LAYOUT: L, labResultValues, LAB_STAMP_DRAWING, LAB_FACSIMILE_DRAWING } =
    await import("../../../packages/shared/src/mxl/labResult1c.ts");
  const { renderMxlExact } = await import("../../../packages/shared/src/mxl/mxlExact.ts");
  assert.ok(L.areas.some(a => a.name === "СтрокаПоказателя"));
  assert.deepEqual(L.pictures!.slice(1).map(p => p.mime), ["image/gif", "image/gif"], "stamp/facsimile slots are blank");
  const texts = L.rows.flatMap(r => r.cells).map(c => c.text).filter(Boolean);
  assert.ok(texts.includes("კვლევა ჩაატარა:") && texts.every(t => !/\d{3,}/.test(t)), "only static labels");
  const v = labResultValues({
    fullName: "სატესტო პაციენტი", cardNumber: "1/26", age: "70", sex: "მამრობითი", testDate: "01.12.2026 09:00",
    testTitle: "გლუკოზა სისხლში", performer: "ლაბორანტი",
    rows: [{ name: "GLU", value: "5.7", norm: "4.1 - 5.5\\.br\\5.5 - 6.9\\.br\\", unit: "mmol/L" }, { name: "HbA1c", value: "6.1", norm: "4 - 6", unit: "%" }],
  });
  const stamp = "data:image/png;base64,iVBORw0KGgo=";
  const html = renderMxlExact(L, v, { drawingOverrides: { [LAB_STAMP_DRAWING]: stamp, [LAB_FACSIMILE_DRAWING]: "" } }).html;
  for (const t of ["სატესტო პაციენტი", "GLU", "HbA1c", "mmol/L", "ლაბორანტი", "4.1 - 5.5\n5.5 - 6.9"]) assert.ok(html.includes(t), t);
  assert.ok(html.includes(stamp));
  const fs2 = await import("node:fs");
  const route = fs2.readFileSync(new URL("../../bff/src/routes/printAssets.ts", import.meta.url), "utf8");
  assert.match(route, /PRINT_ASSETS_DIR/);
  assert.ok(!fs2.existsSync(new URL("../../../packages/shared/src/mxl/lab-stamp.jpg", import.meta.url)));
});

test("diagnostic studies (echo, Doppler, …) print through their own 1C template, CDA text only as a fallback", () => {
  const view = readSrc("components/print/HistoryPrintView.tsx");
  assert.ok(view.includes('e.kind === "study" && GUID_RE.test(e.doc.templateId)'));
  assert.ok(view.includes("studyLayout?.status === \"ok\""));
  const studio = readSrc("components/print/PrintStudioModal.tsx");
  assert.ok(studio.includes("studyTemplateKey && layoutRead.data"));
  const batch = readSrc("components/print/BatchPrintView.tsx");
  assert.ok(batch.includes("studyTemplateKey(doc)") && batch.includes("studyLayoutsPending"), "batch print uses the 1C template too");
});

test("lab sheets without a named performer only need the stamp; asset upload is for administrators", () => {
  const view = readSrc("components/print/HistoryPrintView.tsx");
  assert.ok(view.includes('labPerformers[id]!.trim() !== "" && !a.facsimile'), "unknown performer does not block printing");
  const panel = readSrc("components/print/LabAssetsPanel.tsx");
  assert.ok(panel.includes("unknownCount"));
  const proxy = fs.readFileSync(path.resolve(WEB_SRC, "../../../../src/MedicalForms/apps/mdf/c1_viewer.py"), "utf8");
  assert.match(proxy, /_STAFF_ONLY_POST/);
});
