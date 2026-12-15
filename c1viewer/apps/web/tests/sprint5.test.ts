import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { WardPatientItem } from "@1c-to-1r/shared";
import { buildPatientServiceLinks } from "../src/components/siteLinks.ts";
import { formatLabSignal } from "../src/components/wardFilters.ts";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(TESTS_DIR, "../src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

function makePatient(overrides: Partial<WardPatientItem> = {}): WardPatientItem {
  return {
    patientId: "11111111-2222-3333-4444-555555555555",
    fullName: "პაციენტი სატესტო",
    ageYears: 60,
    sex: "მ",
    episodeId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    episodeNumber: "1001",
    roomName: "პალატა 02",
    roomSortOrder: 2,
    isPreOpRoom: false,
    admissionDate: "2026-12-10T09:00:00",
    admissionDateFormatted: "10.12.2026",
    bedDays: 5,
    primaryDiagnosis: "სატესტო დიაგნოზი",
    movementDate: "2026-12-10T09:00:00",
    movementType: "Поступление",
    movementTypeGe: "შემოსვლა",
    ...overrides,
  };
}

test("P0-1: print.css hides ONLY .summary-panel > header .clinical-link so printed lab names stay visible", () => {
  const css = readSrc("print.css");
  assert.ok(css.includes(".summary-panel > header .clinical-link"), "print.css must narrow hide rule to header refresh button");
  assert.ok(!/\.summary-panel\s+\.clinical-link/.test(css), "print.css must NOT hide .summary-panel .clinical-link globally");
  assert.ok(css.includes(".recent-labs .clinical-link"), "print.css must style printed lab parameter names");
  assert.ok(css.includes(".lab-norm-inline"), "print.css must style printed inline reference ranges");
});

test("P1-1: LatestLabRows renders concrete inline reference range (.lab-norm-inline) and patient.css styles it", () => {
  const tsx = readSrc("components/LatestLabRows.tsx");
  assert.ok(tsx.includes('className="lab-norm-inline"'));
  assert.ok(tsx.includes("არ არის მითითებული"));
  const css = readSrc("patient.css");
  assert.ok(css.includes(".lab-norm-inline"));
});

test("P1-2: ward abnormal lab badges use uniform attention tone (never false red) and preserve ABL90 cue", () => {
  const multiAbnormal = makePatient({
    labSummary: {
      status: "abnormal", latestDate: "2026-12-15T08:00:00", latestDateFormatted: "15.12.2026",
      latestTimeFormatted: "08:00", isToday: true, abnormalCount: 5, unknownCount: 0, totalCount: 15,
      hasUnverifiedDocs: false, hasAbl90: false,
      topDeviations: [{
        parameterName: "MCV", code: "MCV", value: "79", unit: "fL", flag: "low",
        normText: "80-100", date: "2026-12-15T08:00:00", dateFormatted: "15.12.2026", timeFormatted: "08:00",
      }],
    },
  });
  const sigMulti = formatLabSignal(multiAbnormal);
  assert.equal(sigMulti.tone, "attention");
  assert.equal(sigMulti.label, "▲ MCV 79 ↓ · +4");

  const ablOnlyFlag = makePatient({
    labSummary: {
      status: "abnormal", latestDate: "2026-12-15T09:15:00", latestDateFormatted: "15.12.2026",
      latestTimeFormatted: "09:15", isToday: true, abnormalCount: 1, unknownCount: 0, totalCount: 6,
      hasUnverifiedDocs: false, hasAbl90: true,
      topDeviations: [{
        parameterName: "Potassium", code: "K+", value: "6.1", unit: "mmol/L", flag: "high",
        normText: "3.5-5.1", date: "2026-12-15T09:15:00", dateFormatted: "15.12.2026", timeFormatted: "09:15",
      }],
    },
  });
  const sigAbl = formatLabSignal(ablOnlyFlag);
  assert.equal(sigAbl.tone, "attention");
  assert.ok(sigAbl.label.startsWith("◆ "), "ABL90 abnormal badge should include compact ◆ cue");
  assert.match(sigAbl.title, /ABL90/);
});

test("P1-3: cases/ Quick Action carries both q (surname) and patient_name (fullName)", () => {
  const links = buildPatientServiceLinks("/1c/", { fullName: "სატესტო პაციენტი" });
  const casesLink = links.find(l => l.key === "cases")!;
  const resolved = new URL(casesLink.href, "https://ramaz.ge/1c/");
  assert.equal(resolved.pathname, "/cases/");
  assert.equal(resolved.searchParams.get("q"), "სატესტო");
  assert.equal(resolved.searchParams.get("patient_name"), "სატესტო პაციენტი");
});

test("P2-2 & A6 Minor #1: WardScreen has 1-click print button and PatientSearchBar renders inline 401 re-login link", () => {
  const ward = readSrc("components/WardScreen.tsx");
  assert.ok(ward.includes("ward-print-btn"));
  assert.ok(ward.includes("window.print()"));

  const unified = readSrc("unified.css");
  assert.ok(unified.includes(".ward-print-btn { display: none; }"));

  const searchBar = readSrc("components/PatientSearchBar.tsx");
  assert.ok(searchBar.includes("buildC1LoginHref"));
  assert.ok(searchBar.includes("result.errorStatus === 401"));
  assert.ok(searchBar.includes("1C-ში შესვლა"));
});
