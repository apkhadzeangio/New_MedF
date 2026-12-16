import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { LabRowDetail, PatientLabPoint } from "@1c-to-1r/shared";
import { labView } from "../src/components/labPresentation.ts";
import {
  formatPrintAgeSex,
  labRowsFromDocument,
  labRowsFromLatest,
  parseSafeBarcodeSvg,
} from "../src/components/print/printHelpers.ts";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(TESTS_DIR, "../src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

test("parseSafeBarcodeSvg parses valid Code-128 rects, skips white background, extracts label, and neutralizes XSS", () => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 48">',
    '<rect width="100%" height="100%" fill="#ffffff"/>',
    '<rect x="4" y="2" width="2" height="32" fill="#000"/>',
    '<rect x="8" y="2" width="4" height="32" fill="#000000"/>',
    '<script>alert(1)</script>',
    '<image href="javascript:alert(2)" onload="alert(3)"/>',
    '<rect x="-5" y="0" width="2" height="20" fill="#000"/>',
    '<text x="90" y="44">00000126</text>',
    "</svg>",
  ].join("");

  const parsed = parseSafeBarcodeSvg(svg);
  assert.ok(parsed);
  assert.equal(parsed.viewBox, "0 0 180 48");
  assert.equal(parsed.label, "00000126");
  assert.deepEqual(parsed.rects, [
    { x: 4, y: 2, width: 2, height: 32 },
    { x: 8, y: 2, width: 4, height: 32 },
  ]);

  const entitySvg = '<svg viewBox="0 0 80 30"><rect x="1" y="0" width="2" height="20"/><text>A&amp;B &#39;1&#39; &lt;2&gt; &quot;3&quot;</text></svg>';
  assert.equal(parseSafeBarcodeSvg(entitySvg)?.label, `A&B '1' <2> "3"`);
});

test("parseSafeBarcodeSvg computes fallback viewBox when omitted and returns null on empty/invalid SVG", () => {
  const noViewBox = '<svg><rect x="2" y="0" width="3" height="30"/><rect x="10" y="0" width="2" height="30"/></svg>';
  const parsed = parseSafeBarcodeSvg(noViewBox);
  assert.ok(parsed);
  assert.equal(parsed.viewBox, "0 0 12 30");
  assert.equal(parsed.rects.length, 2);

  assert.equal(parseSafeBarcodeSvg(""), null);
  assert.equal(parseSafeBarcodeSvg(null), null);
  assert.equal(parseSafeBarcodeSvg('<svg><rect width="100%" height="100%" fill="white"/></svg>'), null);
});

test("labRowsFromDocument and labRowsFromLatest normalize LIS and episode lab rows cleanly", () => {
  const docRows: LabRowDetail[] = [
    {
      lineNumber: 1,
      parameterId: "p-hb",
      parameterName: "ჰემოგლობინი (HGB)",
      value: "98",
      numericValue: 98,
      unit: "g/L",
      min: "120",
      max: "160",
      normText: "",
      flag: "low",
      flagLabelGe: "დაბალი",
      flagSource: "range",
    },
    {
      lineNumber: 2,
      parameterId: "p-note",
      parameterName: "შარდის გამჭვირვალობა",
      value: "გამჭვირვალე",
      numericValue: null,
      unit: "",
      min: "",
      max: "",
      normText: "",
      flag: "unknown",
      flagLabelGe: "უცნობია",
      flagSource: "none",
    },
  ];
  const fromDoc = labRowsFromDocument(docRows, "15.12.2026 09:10");
  assert.equal(fromDoc.length, 2);
  assert.equal(fromDoc[0]!.normText, "120 – 160");
  assert.equal(fromDoc[0]!.dateText, "15.12.2026 09:10");
  assert.equal(fromDoc[1]!.unit, "—");
  assert.equal(fromDoc[1]!.normText, "—");

  const points: PatientLabPoint[] = [
    {
      date: "2026-12-15T08:30:00",
      dateFormatted: "15.12.2026",
      timeFormatted: "08:30",
      documentId: "doc-1",
      episodeId: "ep-1",
      parameterId: "p-k",
      parameterName: "Potassium (K+)",
      value: "5.8",
      numericValue: 5.8,
      unit: "mmol/L",
      min: "3.5",
      max: "5.1",
      normText: "3.5-5.1",
      flag: "high",
      flagLabelGe: "მაღალი",
      flagSource: "range",
      sourceAnalyzer: "ABL90",
      specimen: "blood",
    },
  ];
  const fromLatest = labRowsFromLatest(labView(points).rows);
  assert.equal(fromLatest.length, 1);
  assert.equal(fromLatest[0]!.value, "5.8");
  assert.equal(fromLatest[0]!.normText, "3.5-5.1");
  assert.equal(fromLatest[0]!.flag, "high");
  assert.equal(fromLatest[0]!.dateText, "15.12.2026 08:30");
  assert.equal(fromLatest[0]!.sourceNote, "ABL90");

  assert.equal(formatPrintAgeSex(62, "მ"), "62 წ. / მამრ.");
  assert.equal(formatPrintAgeSex(54, "ჟ"), "54 წ. / მდედრ.");
  assert.equal(formatPrintAgeSex(null, ""), "—");
});

test("BokhuaLetterhead contains official clinic branding, contacts, and zero dangerouslySetInnerHTML", () => {
  const tsx = readSrc("components/print/BokhuaLetterhead.tsx");
  assert.ok(!tsx.includes("dangerouslySetInnerHTML"), "BokhuaLetterhead must NEVER use dangerouslySetInnerHTML");
  for (const token of [
    "export function BokhuaPrintHeader",
    "C1_LOGO_PNG_BASE64",
    "bokhua-logo-img",
    "BOKHUA MEMORIAL",
    "Cardiovascular Center",
    "member of vivo medical",
    "Chachava Street # 1",
    "032 2 51 70 08",
    "info@angio.ge",
    "401945605",
  ]) {
    assert.ok(tsx.includes(token), `BokhuaLetterhead.tsx missing expected token: ${token}`);
  }
});

test("LabPrintReport renders official A4 Georgian lab report structure with BokhuaPrintHeader", () => {
  const tsx = readSrc("components/print/LabPrintReport.tsx");
  for (const token of [
    "<BokhuaPrintHeader",
    "ლაბორატორიული გამოკვლევების შედეგები",
    "პაციენტი:",
    "ასაკი / სქესი:",
    "ისტორია №:",
    "განყოფილება:",
    "თარიღი:",
    "მაჩვენებელი",
    "შედეგი",
    "ერთეული",
    "ნორმა",
    "შეფასება",
    "lab-print-table",
  ]) {
    assert.ok(tsx.includes(token), `LabPrintReport.tsx missing expected token: ${token}`);
  }
});

test("print-forms.css defines A4 print rules, Form N 108/ნ, MOXCEL, Lab A4, Print Studio, and main.tsx import order", () => {
  const css = readSrc("print-forms.css");
  for (const token of [
    "@page { size: A4 portrait; margin: 10mm 11mm; }",
    ".a4-sheet",
    ".a4-page-frame",
    ".a4-page-break",
    ".bokhua-print-header",
    ".ts-form",
    ".ts-box",
    ".ts-box-tall",
    ".ts-clinical-row",
    ".ts-ops-table",
    ".mxl-sheet",
    ".mxl-table",
    ".lab-print-table",
    ".print-studio-backdrop",
    ".print-studio-dialog",
    ".print-studio-toolbar",
    ".print-studio-sidebar",
    ".print-studio-preview",
    "body:has(.print-studio-backdrop) #root",
    ".doc-print-letterhead { display: none; }",
    ".doc-print-letterhead { display: block !important; }",
  ]) {
    assert.ok(css.includes(token), `print-forms.css missing expected rule/selector: ${token}`);
  }

  const main = readSrc("main.tsx");
  const idxUnified = main.indexOf('import "./unified.css"');
  const idxForms = main.indexOf('import "./print-forms.css"');
  const idxPrint = main.indexOf('import "./print.css"');
  assert.ok(idxUnified > 0 && idxForms > idxUnified && idxPrint > idxForms);
});
