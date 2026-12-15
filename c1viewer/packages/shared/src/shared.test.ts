import test from "node:test";
import assert from "node:assert/strict";
import {
  formatDateGe,
  computeAgeYears,
  computeBedDays,
  mapSexToGe,
  resolveLabFlag,
  decode1cCdaBody,
  cdaXmlToHtml,
  cleanLabParameterDisplayName,
  groupLabPointsIntoRows,
  formatMatrixCellText,
  KEY_BIOMARKERS,
  computeLabChartLayout,
  type PatientLabPoint,
  type NumericLabPoint,
} from "./index.ts";

test("dateFormat formats Georgian dd.mm.yyyy, age, sex, and bed-days", () => {
  assert.equal(formatDateGe("2026-11-18T13:08:20"), "18.11.2026");
  assert.equal(formatDateGe("0001-01-01T00:00:00"), "");
  assert.equal(mapSexToGe("Мужской"), "მ");
  assert.equal(mapSexToGe("Женский"), "ჟ");
  assert.equal(
    computeAgeYears("1959-06-15T00:00:00", new Date("2026-12-11T00:00:00Z")),
    67
  );
  assert.equal(
    computeBedDays("2026-12-01T09:00:00", "2026-12-06T14:00:00"),
    5
  );
  assert.equal(
    computeBedDays("2026-12-11T09:00:00", "2026-12-11T15:00:00"),
    1
  );
});

test("resolveLabFlag prioritizes document бит_ЕстьОтклонениеОтНормы over min/max", () => {
  // 1. Document says no deviation even if min/max missing or borderline
  const docNormal = resolveLabFlag({
    value: "71.9",
    min: "46.00",
    max: "92.00",
    docHasDeviation: false,
    docNormText: "46 - 92 \\.br\\acc. Ortho Clinical Diagnostics VITROS 5600\\.br\\",
  });
  assert.equal(docNormal.source, "document");
  assert.equal(docNormal.flag, "normal");
  assert.equal(docNormal.cleanNormText, "46 - 92");

  // 2. Document says deviation = true (CRP 414.50 vs < 10)
  const docHigh = resolveLabFlag({
    value: "414.50",
    min: "",
    max: "10.00",
    docHasDeviation: true,
    docNormText: "< 10\\.br\\acc. Ortho Clinical Diagnostics VITROS 5600\\.br\\",
  });
  assert.equal(docHigh.source, "document");
  assert.equal(docHigh.flag, "high");

  // 3. Fallback to min/max ONLY when document flag is undefined
  const rangeLow = resolveLabFlag({
    value: "3.1",
    min: "3.5",
    max: "5.1",
  });
  assert.equal(rangeLow.source, "range");
  assert.equal(rangeLow.flag, "low");
});

test("CDA decoder + HTML converter works from @1c-to-1r/shared", () => {
  const xml = `<ClinicalDocument1C xmlns="urn:hl7-org:v3"><title>ოქმი</title><component><structuredBody><component><section><text><paragraph>ტექსტი</paragraph></text></section></component></structuredBody></component></ClinicalDocument1C>`;
  const xdto = `<String xmlns="http://www.w3.org/2001/XMLSchema">${xml
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")}</String>`;
  const dec = decode1cCdaBody(Buffer.from(xdto, "utf8").toString("base64"));
  assert.equal(dec.format, "xdto-string");
  const html = cdaXmlToHtml(dec.xml);
  assert.equal(html.hasGeorgian, true);
  assert.ok(html.html.includes("<p>ტექსტი</p>"));
});

function makeLabPt(overrides: Partial<PatientLabPoint>): PatientLabPoint {
  return {
    date: "2026-05-10T08:00:00",
    dateFormatted: "10.05.2026",
    timeFormatted: "08:00",
    documentId: "doc-1",
    episodeId: "ep-1",
    parameterId: "param-1",
    parameterName: "კრეატინინი სისხლში (CREA)",
    value: "80",
    numericValue: 80,
    unit: "µmol/L",
    min: "58",
    max: "110",
    normText: "58 - 110",
    flag: "normal",
    flagLabelGe: "ნორმა",
    flagSource: "document",
    ...overrides,
  };
}

test("cleanLabParameterDisplayName trims paren spaces and normalizes შეფარდება -> ფარდობა", () => {
  assert.equal(
    cleanLabParameterDisplayName("საერთაშორისო ნორმალიზებული შეფარდება ( INR)"),
    "საერთაშორისო ნორმალიზებული ფარდობა (INR)"
  );
  assert.equal(
    cleanLabParameterDisplayName("აქტივირებული პარციალური თრომბოპლასტინის დრო (APTT ) 'CG.2.1.2"),
    "აქტივირებული პარციალური თრომბოპლასტინის დრო (APTT)"
  );
  assert.equal(
    cleanLabParameterDisplayName("პროთრომბინის დრო ( PT)"),
    "პროთრომბინის დრო (PT)"
  );
});

test("groupLabPointsIntoRows merges 5 synonyms into 3 rows while keeping HGB g/dL and ctHb g/L separate", () => {
  // 5 synonym points across K+ (serum + ABL90), INR (შეფარდება + ფარდობა), and PT (( PT) + (PT)) -> 3 rows
  const fiveSynonyms: PatientLabPoint[] = [
    makeLabPt({
      date: "2026-05-01T08:00:00",
      parameterId: "k-abl",
      parameterName: "კალიუმი (K+)",
      unit: "mmol/L",
      value: "4.1",
      numericValue: 4.1,
      sourceAnalyzer: "ABL90",
    }),
    makeLabPt({
      date: "2026-05-02T08:00:00",
      parameterId: "k-ser",
      parameterName: "კალიუმი სისხლში/პლაზმაში (K+) 'BL.14.2",
      unit: "mmol/L",
      value: "3.9",
      numericValue: 3.9,
    }),
    makeLabPt({
      date: "2026-05-01T09:00:00",
      parameterId: "inr-old",
      parameterName: "საერთაშორისო ნორმალიზებული შეფარდება ( INR)",
      unit: "",
      value: "1.22",
      numericValue: 1.22,
    }),
    makeLabPt({
      date: "2026-05-02T09:00:00",
      parameterId: "inr-new",
      parameterName: "საერთაშორისო ნორმალიზებული ფარდობა (INR)",
      unit: "",
      value: "1.10",
      numericValue: 1.1,
    }),
    makeLabPt({
      date: "2026-05-01T09:00:00",
      parameterId: "pt-space",
      parameterName: "პროთრომბინის დრო ( PT)",
      unit: "sec",
      value: "13.5",
      numericValue: 13.5,
    }),
  ];

  const grouped5 = groupLabPointsIntoRows(fiveSynonyms);
  assert.equal(grouped5.rowGroups.length, 3);

  // Verify PT synonym pair also merges into the same PT||sec row (6 points -> still 3 rows)
  const withSecondPt = groupLabPointsIntoRows([
    ...fiveSynonyms,
    makeLabPt({
      date: "2026-05-02T09:00:00",
      parameterId: "pt-clean",
      parameterName: "პროთრომბინის დრო (PT)",
      unit: "sec",
      value: "12.9",
      numericValue: 12.9,
    }),
  ]);
  assert.equal(withSecondPt.rowGroups.length, 3);

  // Verify HGB (g/dL, CBC) and ctHb (g/L, blood gas) NEVER merge
  const hbCheck = groupLabPointsIntoRows([
    makeLabPt({
      parameterId: "hgb-cbc",
      parameterName: "ჰემოგლობნი (HGB)",
      unit: "g/dL",
      value: "13.2",
      numericValue: 13.2,
    }),
    makeLabPt({
      parameterId: "cthb-gas",
      parameterName: "ჰემოგლობინის კონცენტრაცია (ctHb)",
      unit: "g/L",
      value: "132",
      numericValue: 132,
      sourceAnalyzer: "ABL90",
    }),
  ]);
  assert.equal(hbCheck.rowGroups.length, 2);

  // Verify KEY_BIOMARKERS Hb regex matches both 1C typo "ჰემოგლობნი" and proper "ჰემოგლობინი"
  const hbPreset = KEY_BIOMARKERS.find(b => b.label === "Hb")!;
  assert.ok(hbPreset.matcher.test("ჰემოგლობნი (HGB)"));
  assert.ok(hbPreset.matcher.test("ჰემოგლობინი (HGB)"));
  assert.ok(hbPreset.matcher.test("ჰემოგლობინი"));
  assert.equal(hbPreset.matcher.test("გლიკოზირებული ჰემოგლობინი (HbA1c)"), false);
});

test("pinned rows sort in exact order (CREA, HGB, PLT, INR, APTT, K+) and same-minute duplicates preserve both values", () => {
  const pts: PatientLabPoint[] = [
    makeLabPt({ parameterName: "შარდოვანა სისხლში (UREA)", unit: "mmol/L", value: "6.0", numericValue: 6 }),
    makeLabPt({
      date: "2026-05-10T08:15:10",
      parameterName: "კალიუმი (K+)",
      unit: "mmol/L",
      value: "5.1",
      numericValue: 5.1,
      sourceAnalyzer: "ABL90",
    }),
    makeLabPt({
      date: "2026-05-10T08:15:45",
      parameterName: "კალიუმი სისხლში/პლაზმაში (K+)",
      unit: "mmol/L",
      value: "4.8",
      numericValue: 4.8,
    }),
    makeLabPt({ parameterName: "აქტივირებული პარციალური თრომბოპლასტინის დრო (APTT )", unit: "sec", value: "31", numericValue: 31 }),
    makeLabPt({ parameterName: "საერთაშორისო ნორმალიზებული ფარდობა (INR)", unit: "", value: "1.1", numericValue: 1.1 }),
    makeLabPt({ parameterName: "თრომბოციტები (PLT)", unit: "x10`3/µL", value: "240", numericValue: 240 }),
    makeLabPt({ parameterName: "ჰემოგლობნი (HGB)", unit: "g/dL", value: "14.1", numericValue: 14.1 }),
    makeLabPt({ parameterName: "კრეატინინი სისხლში (CREA)", unit: "µmol/L", value: "88", numericValue: 88 }),
    makeLabPt({ parameterName: "ალბუმინის განსაზღვრა სისხლში (ALB)", unit: "g/L", value: "42", numericValue: 42 }),
  ];

  const { rowGroups } = groupLabPointsIntoRows(pts);
  assert.deepEqual(
    rowGroups.slice(0, 6).map(r => r.code),
    ["CREA", "HGB", "PLT", "INR", "APTT", "K+"]
  );
  // Remaining non-pinned rows sorted alphabetically in Georgian (ალბუმინი before შარდოვანა)
  assert.deepEqual(
    rowGroups.slice(6).map(r => r.code),
    ["ALB", "UREA"]
  );

  // Same-minute K+ cell (`2026-05-10T08:15`) retains both values as "5.1 / 4.8"
  const kRow = rowGroups[5]!;
  const sameMinCells = kRow.byColumnKey.get("2026-05-10T08:15")!;
  assert.equal(sameMinCells.length, 2);
  assert.equal(formatMatrixCellText(sameMinCells), "5.1 / 4.8");
});

test("computeLabChartLayout creates >14d axis breaks, enforces >=8px same-day spacing, and builds stepped normal bands", () => {
  const pts: NumericLabPoint[] = [
    makeLabPt({
      date: "2026-04-01T08:00:00",
      value: "4.1",
      numericValue: 4.1,
      min: "3.40",
      max: "4.50",
      sourceAnalyzer: "ABL90",
    }) as NumericLabPoint,
    makeLabPt({
      date: "2026-04-01T08:10:00",
      value: "4.3",
      numericValue: 4.3,
      min: "3.40",
      max: "4.50",
      sourceAnalyzer: "ABL90",
    }) as NumericLabPoint,
    // > 14 days later (25 days gap) with different serum norm (3.40 - 4.90)
    makeLabPt({
      date: "2026-04-26T09:00:00",
      value: "4.6",
      numericValue: 4.6,
      min: "3.40",
      max: "4.90",
    }) as NumericLabPoint,
    makeLabPt({
      date: "2026-04-28T09:00:00",
      value: "3.9",
      numericValue: 3.9,
      min: "3.40",
      max: "4.90",
    }) as NumericLabPoint,
  ];

  const layout = computeLabChartLayout(pts)!;
  assert.equal(layout.breaks.length, 1);
  assert.equal(layout.clusters.length, 2);
  // Same-day points (10 minutes apart) still separated by >= 8 px (minSep = 11 SVG units)
  assert.ok(layout.coords[1]!.x - layout.coords[0]!.x >= 8);
  // Stepped normal band when min/max differ across points
  assert.equal(layout.normalBand.mode, "stepped");
  assert.ok(layout.normalBand.rects.length >= 2);
  assert.equal(layout.hasAbl90, true);
});
