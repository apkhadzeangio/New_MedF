import assert from "node:assert/strict";
import test from "node:test";
import type { PatientLabPoint } from "@1c-to-1r/shared";
import { flagText, labView, pointNorm } from "../src/components/labPresentation.ts";

function point(date: string, attrs: Partial<PatientLabPoint> = {}): PatientLabPoint {
  return { date, documentId: "test", dateFormatted: date.slice(0,10), timeFormatted: date.slice(11,16),
    episodeId: "test", parameterId: "p", parameterName: "კალიუმი (K+)", unit: "mmol/L", specimen: "blood",
    value: "4.6", numericValue: 4.6, min: "", max: "", normText: "", flag: "normal", flagLabelGe: "", flagSource: "document", ...attrs };
}

test("last nonempty cell per row, not the most recent column or a historical alert", () => {
  const { recent, ever, rows } = labView([
    point("2026-01-02T12:15:00"),
    point("2026-01-01T12:15:00", { flag: "high", value: "5.3", numericValue: 5.3 }),
    point("2026-01-03T12:15:00", { parameterName: "Hb (HGB)", flag: "low", unit: "g/dL" }),
  ]);
  assert.equal(ever.length, 2);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].group.code, "HGB");
  assert.equal(rows[1].latest[0].value, "4.6");
  assert.equal(rows[1].previous[0].value, "5.3");
});

test("simultaneous blood results survive; specimens and units stay separate", () => {
  const date = "2026-01-02T12:15:00";
  const model = labView([point(date, { flag: "high" }), point(date, { flag: "low", sourceAnalyzer: "ABL90" }),
    point(date, { specimen: "urine" }), point(date, { unit: "mg/L" })]);
  assert.equal(model.rows.length, 3);
  assert.equal(model.recent[0].latest.length, 2);
  assert.equal(model.recent[0].flag, "abnormal");
  assert.equal(model.recent[0].previous, undefined);
});

test("latest nonnumeric and unknown result never borrows the preceding range", () => {
  const { rows, recent } = labView([point("2026-02-01T08:00:00", { normText: "3–5" }),
    point("2026-02-02T08:00:00", { numericValue: null, value: "ტექსტი", flag: "unknown" })]);
  assert.equal(recent.length, 0);
  assert.equal(rows[0].latest[0].value, "ტექსტი");
  assert.equal(pointNorm(rows[0].latest[0]), "არ არის მითითებული");
  assert.notEqual(flagText.unknown, flagText.normal);
  assert.equal(labView([]).rows.length, 0);
});
