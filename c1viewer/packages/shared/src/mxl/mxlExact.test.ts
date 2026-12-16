import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseMxl } from "./mxlParser.ts";
import { renderMxlExact, MXL_DEFAULT_ROW_PX, MXL_UNIT_PX } from "./mxlExact.ts";
import { C1_BARCODE_DRAWING, C1_HEADER_ROWS, c1BarcodeDataUrl, hasOwnC1Header, withC1StandardHeader } from "./c1Header.ts";
import type { MxlLayout } from "../print/printTypes.ts";

// Anonymized copy of a document saved from 1C (texts → "ტექსტი N", pictures → 3×2 PNG). No patient data.
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "saved-doc.anon.mxl");
const saved = () => parseMxl(new Uint8Array(fs.readFileSync(FIXTURE)));

test("parser reads 1C saved documents ({8,1,8}, '#' language, line table, drawings, page setup)", () => {
  const l = saved();
  assert.equal(l.rows.length, 96);
  assert.equal(l.rows.flatMap(r => r.cells).filter(c => c.text).length, 87);
  assert.equal(l.merges.length, 52);
  assert.equal(l.styles.length, 46);
  assert.equal(l.fonts.length, 5);
  assert.deepEqual(l.areas.map(a => a.name), ["_", "Шапка"]);
  assert.equal(l.pictures?.length, 2);
  assert.equal(l.pictures?.[0]?.mime, "image/png");
  assert.equal(l.pictures?.[0]?.widthPx, 3);
  assert.equal(l.drawings?.length, 2);
  assert.deepEqual(l.namedDrawings, { [C1_BARCODE_DRAWING]: 0 });
  assert.deepEqual(l.page, { landscape: false, scalePercent: 100, marginLeftMm: 10, marginTopMm: 10, marginRightMm: 10, marginBottomMm: 10 });
  assert.ok(l.styles.some(s => s.borderLeft === "solid" || s.borderBottom === "solid"), "line table → solid borders");
  assert.ok(l.fonts.some(f => f.name === "Sylfaen" && f.bold));
  assert.ok(hasOwnC1Header(l));
  assert.equal(withC1StandardHeader(l), l, "saved docs keep their own header");
});

test("renderMxlExact keeps 1C print geometry: 0.66 pt per width unit, real font sizes, no scaling", () => {
  const l = saved();
  const r = renderMxlExact(l);
  const units = l.columnWidths.slice(0, l.columnCount).reduce((a, w) => a + (w > 0 ? w : 14), 0);
  assert.equal(units, 798);
  // Measured on 1C's PDF of the same template: 798 units = 526.7 pt = 702 px, fonts unscaled.
  assert.ok(Math.abs(r.widthPx - units * MXL_UNIT_PX) < 1);
  assert.equal(r.zoom, 1);
  assert.equal(MXL_DEFAULT_ROW_PX, 16);
  assert.match(r.html, /<tr style="height:27px">/, "fixed 81/4 pt rows → 27 px (20.25 pt)");
  assert.match(r.html, /<tr style="height:17\.51px">/, "auto rows with Sylfaen 10 pt → 13.1 pt");
  assert.deepEqual(r.marginsMm, { top: 10, right: 10, bottom: 10, left: 10 });
  assert.match(r.html, /^<div class="mxl-x-sheet" style="width:[\d.]+px;zoom:1">/);
  assert.match(r.html, /<table class="mxl-x"/);
  assert.match(r.html, /<col style="width:\d+(\.\d+)?px"\/>/);
  assert.match(r.html, /<tr style="height:[\d.]+px"/);
  assert.match(r.html, /font-family:'Sylfaen','Noto Sans Georgian',sans-serif/);
  assert.match(r.html, />ტექსტი 3</);
  assert.match(r.html, /<img class="mxl-x-pic"[^>]*src="data:image\/png;base64,/);
});

test("renderMxlExact replaces/hides named drawings and never emits unsafe picture URLs", () => {
  const l = saved();
  const url = c1BarcodeDataUrl("4288/26");
  assert.match(url, /^data:image\/svg\+xml;base64,/);
  const withBarcode = renderMxlExact(l, {}, { drawingOverrides: { [C1_BARCODE_DRAWING]: url } });
  assert.ok(withBarcode.html.includes(url));
  // "Real size" picture: drawn at its pixel size (fixture picture is 3×2), centred in its box.
  assert.match(withBarcode.html, new RegExp(`src="${url.replace(/[+/]/g, "\\$&")}" style="[^"]*width:3\\.00px;height:2\\.00px`));
  const hidden = renderMxlExact(l, {}, { drawingOverrides: { [C1_BARCODE_DRAWING]: "" } });
  assert.equal((hidden.html.match(/mxl-x-pic/g) ?? []).length, 1);
  const evil = renderMxlExact(l, {}, { drawingOverrides: { [C1_BARCODE_DRAWING]: "javascript:alert(1)" } });
  assert.ok(!evil.html.includes("javascript:"));
  assert.equal(c1BarcodeDataUrl(""), "");
});

function tinyTemplate(): MxlLayout {
  return {
    columnCount: 3,
    columnWidths: [100, 200, 100],
    rows: [
      { index: 0, styleIndex: 0, cells: [{ col: 0, styleIndex: 1, text: "სათაური" }, { col: 2, styleIndex: 2, text: "<b>x</b>" }] },
      { index: 1, styleIndex: 0, cells: [{ col: 0, styleIndex: 0, text: "", paramName: "ПациентФИО" }] },
    ],
    merges: [],
    areas: [{ name: "_", startRow: 0, endRow: 1, startCol: -1, endCol: -1 }],
    parameters: ["ПациентФИО"],
    styles: [{}, { fontIndex: 0, hAlign: "center" }, { hAlign: "right" }],
    fonts: [{ name: "Sylfaen", sizePt: 10, bold: true, italic: false, underline: false }],
  };
}

test("renderMxlExact escapes text, fills parameters and spills unwrapped right-aligned text like 1C", () => {
  const r = renderMxlExact(tinyTemplate(), { ПациентФИО: "ანონიმური პაციენტი" }, { trimTrailingEmpty: false });
  assert.ok(!r.html.includes("<b>x</b>"));
  assert.ok(r.html.includes("&lt;b&gt;x&lt;/b&gt;"));
  assert.ok(r.html.includes("ანონიმური პაციენტი"));
  assert.match(r.html, /font-size:10pt;font-weight:700/);
  assert.match(r.html, /mxl-x-spill" style="display:flex;justify-content:flex-end/);
  assert.ok(Math.abs(r.widthPx - 400 * MXL_UNIT_PX) < 0.1);
});

test("withC1StandardHeader prepends the 1C logo + barcode rows to EPF body templates", () => {
  const base = tinyTemplate();
  const h = withC1StandardHeader(base);
  assert.equal(h.rows.length >= base.rows.length, true);
  assert.equal(Math.min(...h.rows.map(r => r.index)), C1_HEADER_ROWS);
  assert.ok(h.areas.some(a => a.name === "Шапка"));
  assert.equal(h.areas.find(a => a.name === "_")?.startRow, C1_HEADER_ROWS);
  assert.equal(h.drawings?.length, 2);
  assert.equal(h.pictures?.[0]?.widthPx, 701);
  assert.equal(typeof h.namedDrawings?.[C1_BARCODE_DRAWING], "number");
  const html = renderMxlExact(h, {}, { drawingOverrides: { [C1_BARCODE_DRAWING]: c1BarcodeDataUrl("12/26") } }).html;
  assert.equal((html.match(/mxl-x-pic/g) ?? []).length, 2);
});

test("title sheet 108/ნ uses 1C geometry, holds no patient data and repeats one row per operation", async () => {
  const { TITLE_SHEET_108_LAYOUT: L, titleSheet108Values } = await import("./titleSheet108.ts");
  assert.equal(L.columnCount, 19);
  assert.ok(L.areas.some(a => a.name === "СтрокаОперации"));
  const staticTexts = L.rows.flatMap(r => r.cells).map(c => c.text).filter(Boolean);
  assert.ok(staticTexts.every(t => !/\d{5,}/.test(t)), "no ids/phones in the static template");
  const data = {
    patientId: "p", episodeId: "e", cardNumber: "77/26", fetchedAt: "", bloodGroupRh: "", allergies: "", dangerousInfections: "",
    fullName: "სატესტო პაციენტი", sex: "", birthDateFormatted: "", ageYears: 50, maritalStatus: "married" as const, personalId: "",
    address: "", phone: "", occupation: "", insuranceCompany: "", policyNumber: "", admissionDateTime: "", departmentName: "",
    roomName: "", transfersText: "", transportType: "", broughtBy: "", referredBy: "", urgentAdmission: true, hoursSinceOnset: "",
    hoursSinceTrauma: "", plannedAdmission: null, referralDiagnosis: "", admissionDiagnosis: "", clinicalDiagnosis: "",
    clinicalDiagnosisDate: "", finalPrimaryDiagnosis: "", finalComplications: "", finalConcomitant: "", hospitalizedThisYear: "",
    operations: [
      { name: "ოპერაცია ა", dateRange: "01.12.2026", anesthesia: "ზოგადი", complications: "" },
      { name: "ოპერაცია ბ", dateRange: "03.12.2026", anesthesia: "ადგილობრივი", complications: "" },
    ],
    sickLeaveNumber: "", sickLeaveFrom: "", sickLeaveTo: "", outcome: "improved" as const, deathDate: "", transferredToFacility: "",
    otherNotes: "", dischargeDateTime: "", bedDays: 7, attendingDoctor: "", departmentHead: "",
  };
  const v = titleSheet108Values(data);
  assert.equal(v.cardTitle, "სტაციონარული პაციენტის სამედიცინო ბარათი № 77/26");
  assert.match(String(v.maritalStatus), /☐ დასაოჯახებელი\s+☑ დაოჯახებული/);
  assert.match(String(v.urgentAdmission), /^☑ დიახ\s+☐ არა$/);
  assert.match(String(v.outcome), /☑გაუმჯობესება/);
  const html = renderMxlExact(L, v).html;
  assert.ok(html.includes("ოპერაცია ა") && html.includes("ოპერაცია ბ"));
  assert.ok(html.includes("სატესტო პაციენტი"));
});
