import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  encodeCode128B,
  type EpisodeSummary,
  type MedicalDocumentItem,
  type PatientHeaderResponse,
  type TitleSheetResponse,
} from "@1c-to-1r/shared";
import {
  fetchPrintTemplateLayout,
  fetchPrintTemplates,
  fetchTitleSheet,
} from "../src/api/client.ts";
import { code128ToParsedBarcode } from "../src/components/print/printHelpers.ts";
import {
  buildMxlDefaultValues,
  findLatestDocForTemplate,
  formatSpacedCardNumber,
  isPrintableStudyDoc,
  withTemplateDocumentNumber,
} from "../src/components/print/printMappers.ts";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(TESTS_DIR, "../src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

function makeDoc(overrides: Partial<MedicalDocumentItem> = {}): MedicalDocumentItem {
  return {
    id: "doc-1",
    date: "2026-12-15T10:00:00",
    dateFormatted: "15.12.2026",
    timeFormatted: "10:00",
    dayKey: "2026-12-15",
    number: "001/26",
    episodeId: "ep-1",
    episodeNumber: "1001/26",
    templateId: "7e669975-0000-0000-0000-000000000001",
    templateName: "მკურნალი ექიმის ჩანაწერი",
    authorId: "auth-1",
    authorName: "ექიმი სატესტო",
    isLab: false,
    hasCda: true,
    hasText: true,
    posted: true,
    category: "ექიმის ჩანაწერი",
    note: "",
    ...overrides,
  };
}

test("formatSpacedCardNumber and code128ToParsedBarcode produce exact spaced card captions and SVG bar rects", () => {
  assert.equal(formatSpacedCardNumber("1001/26"), "1 0 0 1 / 2 6");
  assert.equal(formatSpacedCardNumber(" 000001 / 26 "), "0 0 0 0 0 1 / 2 6");
  assert.equal(formatSpacedCardNumber(""), "");

  const parsed = code128ToParsedBarcode(encodeCode128B("1001/26"), { label: "1 0 0 1 / 2 6" });
  assert.ok(parsed);
  assert.ok(parsed.rects.length > 20);
  assert.equal(parsed.label, "1 0 0 1 / 2 6");
  assert.match(parsed.viewBox, /^0 0 \d+(\.\d+)? 36$/);
});

test("buildMxlDefaultValues merges demographics with full1cFields without clobbering identity with empty strings", () => {
  const patient: PatientHeaderResponse = {
    id: "pat-1",
    fullName: "პაციენტი სატესტო",
    birthDate: "1964-03-12",
    birthDateFormatted: "12.03.1964",
    ageYears: 62,
    sex: "მ",
    cards: [],
    primaryEpisode: null,
  };
  const episode: EpisodeSummary = {
    id: "ep-1",
    number: "1001/26",
    type: "სტაციონარი",
    isStationary: true,
    isOpen: true,
    status: "ღია",
    openedDate: "2026-12-10T09:00:00",
    openedDateFormatted: "10.12.2026",
    closedDate: null,
    closedDateFormatted: "",
    admissionDate: "2026-12-10T09:15:00",
    admissionDateFormatted: "10.12.2026",
    dischargeDate: null,
    dischargeDateFormatted: "",
    bedDays: 5,
    outcome: "",
    clinicalDiagnosis: "I70.2 ათეროსკლეროზი",
  };
  const titleSheet = {
    personalId: "01000000001",
    departmentName: "ანგიოქირურგია",
    attendingDoctor: "ექიმი სატესტო",
  } as Partial<TitleSheetResponse> as TitleSheetResponse;

  const vals = buildMxlDefaultValues(
    patient,
    episode,
    titleSheet,
    { ФИОПациента: "", Жалобы: "ტკივილი სიარულისას", Отделение: "სისხლძარღვთა ქირურგია" },
    new Date("2026-12-15T10:30:00Z")
  );
  assert.equal(vals["ФИОПациента"], "პაციენტი სატესტო");
  assert.equal(vals["НомерМК"], "1001/26");
  assert.equal(vals["ЛичныйНомер"], "01000000001");
  assert.equal(vals["Жалобы"], "ტკივილი სიარულისას");
  assert.equal(vals["Отделение"], "სისხლძარღვთა ქირურგია");
  assert.equal(vals["Дата"], "15.12.2026");
});

test("isPrintableStudyDoc includes instrumental diagnostic studies and strictly excludes anesthesia and Form 066", () => {
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "ქვედა კიდურების დუპლექსსკანირება", category: "კვლევა" })), true);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "ტრანსთორაკალური ექოკარდიოგრაფია", category: "სხვა" })), true);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "გულმკერდის რენტგენოგრაფია", category: "კვლევა" })), true);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "ეკგ 12 განხრაში", category: "სხვა" })), true);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "აორტის კტ ანგიოგრაფია", category: "კვლევა" })), true);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "ანესთეზიის ოქმი", category: "კვლევა" })), false);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "სტატისტიკური ბარათი ფორმა 066", category: "კვლევა" })), false);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "დუპლექსსკანირება", isOrder: true })), false);
  assert.equal(isPrintableStudyDoc(makeDoc({ templateName: "სისხლის საერთო ანალიზი", isLab: true })), false);
});

test("findLatestDocForTemplate matches by templateId prefix and title hint and selects the newest document", () => {
  const older = makeDoc({ id: "d-old", date: "2026-12-11T08:00:00", templateId: "7e669975-1111-1111-1111-111111111111" });
  const newer = makeDoc({ id: "d-new", date: "2026-12-14T15:00:00", templateId: "7e669975-1111-1111-1111-111111111111" });
  const byTitle = makeDoc({ id: "d-f100", date: "2026-12-15T09:00:00", templateId: "99999999-0000-0000-0000-000000000000", templateName: "ცნობა ფორმა N IV–100/ა" });

  assert.equal(findLatestDocForTemplate([older, newer], "7e669975-1111-1111-1111-111111111111", "მკურნალი")?.id, "d-new");
  assert.equal(findLatestDocForTemplate([older, byTitle], "", "ფორმა N IV–100/ა", "f100a")?.id, "d-f100");
  assert.equal(findLatestDocForTemplate([older], "05766c81-0000-0000-0000-000000000000", "წინასაოპერაციო"), null);
});

test("Print Track API helpers call strictly relative api/... paths and normalize { items } / { templates }", async () => {
  const calls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = url.endsWith("api/print/templates")
      ? { items: [{ slug: "mkurnali", templateId: "7e669975-1", title: "მკურნალი", paramCount: 4, areaNames: [] }] }
      : { ok: true };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    await fetchTitleSheet("pat-1", "ep-1", { refresh: true });
    const tplRes = await fetchPrintTemplates();
    await fetchPrintTemplateLayout("mkurnali", { refresh: true });

    assert.equal(calls[0], "api/patients/pat-1/episodes/ep-1/title-sheet?refresh=1");
    assert.equal(calls[1], "api/print/templates");
    assert.equal(calls[2], "api/print/templates/mkurnali?refresh=1");
    assert.ok(calls.every(u => u.startsWith("api/") && !u.startsWith("/")));
    assert.equal(tplRes.templates.length, 1);
    assert.equal(tplRes.templates[0]!.slug, "mkurnali");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("TitleSheetDocument, PrintStudioModal, DocumentViewerPane, LabsTab, and PatientScreen include Form 108/ნ and clinic letterhead hooks", () => {
  const tsDoc = readSrc("components/print/TitleSheetDocument.tsx");
  for (const token of [
    "N 108/ნ",
    "სტაციონარული პაციენტის სამედიცინო ბარათი №",
    "a4-page-break",
    "ts-ops-table",
    "მკურნალი ექიმი",
    "სამსახურის უფროსი",
  ]) {
    assert.ok(tsDoc.includes(token), `TitleSheetDocument missing: ${token}`);
  }

  const studio = readSrc("components/print/PrintStudioModal.tsx");
  for (const token of ["createPortal", "useDialogFocus", "forEpisode", "ბოლო დოკუმენტიდან", "ცარიელი მაკეტი", "window.print()"]) {
    assert.ok(studio.includes(token), `PrintStudioModal missing: ${token}`);
  }

  assert.ok(readSrc("components/DocumentViewerPane.tsx").includes("doc-print-letterhead"));
  assert.ok(readSrc("components/LabsTab.tsx").includes("doc-print-letterhead"));
  assert.ok(readSrc("components/PatientScreen.tsx").includes("PrintStudioModal"));
});

test("Visual polish & A6 audit fixes: f100a dedupe, M1 error surfacing, M3 print flow, Minor #3/#5 a11y", () => {
  const f100 = withTemplateDocumentNumber({ ФИОПациента: "პაციენტი სატესტო" }, "f100a", "000001/26");
  assert.equal(f100.headerDocumentNumber, undefined);
  assert.equal(f100.values["НомерДокумента"], "000001/26");

  const f100Keep = withTemplateDocumentNumber({ НомерДокумента: "999/26" }, "f100a", "000001/26");
  assert.equal(f100Keep.headerDocumentNumber, undefined);
  assert.equal(f100Keep.values["НомерДокумента"], "999/26");

  const other = withTemplateDocumentNumber({}, "mkurnali", "001/26");
  assert.equal(other.headerDocumentNumber, "001/26");
  assert.equal(other.values["НомерДокумента"], undefined);

  const formsCss = readSrc("print-forms.css");
  assert.ok(formsCss.includes(".bokhua-logo-block"));
  assert.ok(formsCss.includes("flex-direction: row;"));
  assert.ok(!formsCss.includes("overflow-wrap: anywhere"), "print-forms.css must NOT use overflow-wrap: anywhere");
  assert.ok(formsCss.includes(".mxl-sig-row"));
  assert.ok(formsCss.includes("min-width: 195px;"));
  assert.ok(formsCss.includes("grid-template-columns: 58% 42%;"));
  assert.ok(formsCss.includes("grid-template-columns: 30% 46% 24%;"));
  assert.ok(formsCss.includes("grid-template-columns: 38% 62%;"));
  assert.ok(formsCss.includes("min-height: 44px;"));

  const printCss = readSrc("print.css");
  assert.ok(printCss.includes("@page { size: A4 portrait; margin: 10mm 11mm; }"));
  assert.ok(printCss.includes("overflow: visible !important;"));
  assert.ok(printCss.includes("height: auto !important;"));
  assert.ok(printCss.includes(".patient-card-shell:has(.doc-print-letterhead) .patient-context"));

  const studio = readSrc("components/print/PrintStudioModal.tsx");
  assert.ok(studio.includes("docsRead.error"));
  assert.ok(studio.includes("docsRead.loading"));
  assert.ok(studio.includes("docDetailRead.error"));
  assert.ok(studio.includes("disabled={isPreviewBusyOrError}"));
  assert.ok(studio.includes("aria-current="));

  const viewer = readSrc("components/DocumentViewerPane.tsx");
  assert.ok(viewer.includes("originOrder ? undefined : documentNumber"));

  const tsDoc = readSrc("components/print/TitleSheetDocument.tsx");
  assert.ok(tsDoc.includes('"__________"'));
  assert.ok(!tsDoc.includes('"___"'));
});
