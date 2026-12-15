import assert from "node:assert/strict";
import test from "node:test";
import { classifyOperationTemplate, diffTbilisiCalendarDays, tbilisiDayKey } from "./clinicalSignals.ts";
import { computeLabRowTrend } from "./labTrend.ts";
import type { NumericLabPoint } from "./labGrouping.ts";
import type { PatientLabPoint } from "./types.ts";

function makePoint(overrides: Partial<PatientLabPoint> = {}): PatientLabPoint {
  return {
    date: "2026-12-14T08:00:00",
    dateFormatted: "14.12.2026",
    timeFormatted: "08:00",
    documentId: "d1",
    episodeId: "ep-1",
    parameterId: "p-hgb",
    parameterName: "ჰემოგლობინი (HGB)",
    value: "92",
    numericValue: 92,
    unit: "g/L",
    min: "120",
    max: "160",
    normText: "120 – 160",
    flag: "low",
    flagLabelGe: "დაბალი",
    flagSource: "document",
    specimen: "blood",
    ...overrides,
  };
}

function makeNumeric(overrides: Partial<NumericLabPoint> = {}): NumericLabPoint {
  return makePoint(overrides) as NumericLabPoint;
}

test("computeLabRowTrend computes exact signed delta without floating-point noise even on rising low value", () => {
  const latest = [makePoint({ value: "92", numericValue: 92, flag: "low" })];
  const previous = [makePoint({ date: "2026-12-13T08:00:00", value: "75", numericValue: 75, flag: "low" })];
  const trend = computeLabRowTrend({ latest, previous, numericPoints: [previous[0] as NumericLabPoint, latest[0] as NumericLabPoint] });
  assert.equal(trend.delta, 17);
  assert.equal(trend.deltaFormatted, "+17");
  assert.equal(trend.direction, "up");
  assert.equal(trend.suppressedReason, "none");

  const decLatest = [makePoint({ value: "1.5", numericValue: 1.5, unit: "mg/dL" })];
  const decPrev = [makePoint({ value: "1.2", numericValue: 1.2, unit: "mg/dL" })];
  const decTrend = computeLabRowTrend({ latest: decLatest, previous: decPrev, numericPoints: [] });
  assert.equal(decTrend.deltaFormatted, "+0.3");
});

test("computeLabRowTrend suppresses delta on ABL90 vs central lab, simultaneous draws, cross-episode, unit/specimen/non-numeric", () => {
  const base = makePoint({ value: "4.6", numericValue: 4.6, unit: "mmol/L" });
  const prev = makePoint({ date: "2026-12-13T08:00:00", value: "4.1", numericValue: 4.1, unit: "mmol/L" });

  assert.equal(
    computeLabRowTrend({ latest: [{ ...base, sourceAnalyzer: "ABL90" }], previous: [prev], numericPoints: [] }).suppressedReason,
    "analyzer-mismatch"
  );
  assert.equal(
    computeLabRowTrend({ latest: [base, { ...base, sourceAnalyzer: "ABL90" }], previous: [prev], numericPoints: [] }).suppressedReason,
    "simultaneous"
  );
  assert.equal(
    computeLabRowTrend({ latest: [base], previous: [{ ...prev, episodeId: "ep-old" }], numericPoints: [] }).suppressedReason,
    "cross-episode"
  );
  assert.equal(
    computeLabRowTrend({ latest: [base], previous: [{ ...prev, unit: "mg/dL" }], numericPoints: [] }).suppressedReason,
    "unit-mismatch"
  );
  assert.equal(
    computeLabRowTrend({ latest: [base], previous: [{ ...prev, specimen: "urine" }], numericPoints: [] }).suppressedReason,
    "specimen-mismatch"
  );
  assert.equal(
    computeLabRowTrend({ latest: [{ ...base, value: "უარყოფითი", numericValue: null }], previous: [prev], numericPoints: [] }).suppressedReason,
    "non-numeric"
  );
});

test("computeLabRowTrend stops sparkline at >14 day gap and hides reference band when norms step", () => {
  const pts = [
    makeNumeric({ date: "2026-10-01T08:00:00", value: "110", numericValue: 110, min: "120", max: "160" }),
    makeNumeric({ date: "2026-12-10T08:00:00", value: "100", numericValue: 100, min: "120", max: "160" }),
    makeNumeric({ date: "2026-12-12T08:00:00", value: "95", numericValue: 95, min: "120", max: "160" }),
    makeNumeric({ date: "2026-12-14T08:00:00", value: "92", numericValue: 92, min: "120", max: "160" }),
  ];
  const trend = computeLabRowTrend({ latest: [pts[3]!], previous: [pts[2]!], numericPoints: pts });
  assert.equal(trend.sparklinePoints.length, 3);
  assert.equal(trend.sparklinePoints[0]!.date, "2026-12-10T08:00:00");
  assert.deepEqual(trend.sparklineNorm, { min: 120, max: 160 });

  const stepped = [
    makeNumeric({ date: "2026-12-12T08:00:00", min: "110", max: "150" }),
    makeNumeric({ date: "2026-12-14T08:00:00", min: "120", max: "160" }),
  ];
  const steppedTrend = computeLabRowTrend({ latest: [stepped[1]!], previous: [stepped[0]!], numericPoints: stepped });
  assert.equal(steppedTrend.sparklineNorm, null);
});

test("classifyOperationTemplate and Tbilisi calendar days match vascular surgery rules", () => {
  assert.equal(classifyOperationTemplate("ანესთეზიოლოგის წინასაოპერაციო ჩანაწერი"), "pre-op");
  assert.equal(classifyOperationTemplate("საოპერაციო ბრიგადა"), "none");
  assert.equal(classifyOperationTemplate("ოპერაციის ოქმი კატლაბი 2"), "primary-op");
  assert.equal(classifyOperationTemplate("ანესთეზიის ოქმი"), "anesthesia-op");
  assert.equal(tbilisiDayKey(new Date("2026-12-14T20:30:00Z")), "2026-12-15");
  assert.equal(diffTbilisiCalendarDays("2026-12-15T00:10:00", new Date("2026-12-14T20:30:00Z")), 0);
});
