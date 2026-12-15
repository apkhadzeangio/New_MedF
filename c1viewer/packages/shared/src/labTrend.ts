import { LAB_AXIS_BREAK_MS } from "./labChartLayout.ts";
import { parseLabNumber } from "./labFlag.ts";
import type { NumericLabPoint } from "./labGrouping.ts";
import type { PatientLabPoint } from "./types.ts";

export type LabTrendSuppressedReason =
  | "none"
  | "no-previous"
  | "simultaneous"
  | "non-numeric"
  | "unit-mismatch"
  | "specimen-mismatch"
  | "analyzer-mismatch"
  | "cross-episode";

export interface LabRowTrend {
  delta: number | null;
  deltaFormatted: string;
  direction: "up" | "down" | "flat" | null;
  suppressedReason: LabTrendSuppressedReason;
  sparklinePoints: NumericLabPoint[];
  sparklineNorm: { min: number | null; max: number | null } | null;
}

const MAX_SPARKLINE_POINTS = 8;

function decimalPlacesOf(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const match = cleaned.match(/\.(\d+)/);
  return match ? Math.min(2, match[1]!.length) : 0;
}

function formatSignedDelta(delta: number, decimals: number): string {
  const rounded = Number(delta.toFixed(decimals));
  if (Object.is(rounded, -0) || rounded === 0) return "0";
  const absText = decimals > 0 ? Math.abs(rounded).toFixed(decimals).replace(/\.?0+$/, "") : String(Math.abs(rounded));
  return rounded > 0 ? `+${absText}` : `-${absText}`;
}

function normalizeAnalyzerKey(sourceAnalyzer: string | undefined): string {
  return (sourceAnalyzer ?? "").trim().toUpperCase();
}

function selectLatestSparklineCluster(numericPoints: NumericLabPoint[]): NumericLabPoint[] {
  if (numericPoints.length === 0) return [];
  const valid = numericPoints
    .map(p => ({ point: p, ms: Date.parse(p.date) }))
    .filter(x => !Number.isNaN(x.ms))
    .sort((a, b) => a.ms - b.ms);
  if (valid.length === 0) return [];

  const cluster: NumericLabPoint[] = [valid[valid.length - 1]!.point];
  for (let i = valid.length - 2; i >= 0 && cluster.length < MAX_SPARKLINE_POINTS; i--) {
    const gap = valid[i + 1]!.ms - valid[i]!.ms;
    if (gap > LAB_AXIS_BREAK_MS) break;
    cluster.push(valid[i]!.point);
  }
  cluster.reverse();
  return cluster;
}

function resolveUniformNorm(points: NumericLabPoint[]): { min: number | null; max: number | null } | null {
  if (points.length === 0) return null;
  const firstMin = parseLabNumber(points[0]!.min);
  const firstMax = parseLabNumber(points[0]!.max);
  if (firstMin === null && firstMax === null) return null;
  for (let i = 1; i < points.length; i++) {
    const pMin = parseLabNumber(points[i]!.min);
    const pMax = parseLabNumber(points[i]!.max);
    if (pMin !== firstMin || pMax !== firstMax) return null;
  }
  return { min: firstMin, max: firstMax };
}

/**
 * Computes a clinically safe numeric trend delta and latest-cluster sparkline
 * for a single grouped lab row, strictly suppressing misleading deltas across
 * simultaneous readings, non-numeric values, unit/specimen/analyzer mismatches,
 * or cross-episode boundaries.
 */
export function computeLabRowTrend(params: {
  latest: PatientLabPoint[];
  previous?: PatientLabPoint[];
  numericPoints: NumericLabPoint[];
}): LabRowTrend {
  const { latest, previous, numericPoints } = params;
  const sparklinePoints = selectLatestSparklineCluster(numericPoints);
  const sparklineNorm = resolveUniformNorm(sparklinePoints);

  const empty = (suppressedReason: LabTrendSuppressedReason): LabRowTrend => ({
    delta: null,
    deltaFormatted: "",
    direction: null,
    suppressedReason,
    sparklinePoints,
    sparklineNorm,
  });

  if (!previous?.length) return empty("no-previous");
  if (latest.length !== 1 || previous.length !== 1) return empty("simultaneous");

  const cur = latest[0]!;
  const prev = previous[0]!;

  if (cur.numericValue === null || prev.numericValue === null) return empty("non-numeric");
  if ((cur.unit ?? "").trim() !== (prev.unit ?? "").trim()) return empty("unit-mismatch");
  if ((cur.specimen ?? "blood") !== (prev.specimen ?? "blood")) return empty("specimen-mismatch");
  if (normalizeAnalyzerKey(cur.sourceAnalyzer) !== normalizeAnalyzerKey(prev.sourceAnalyzer)) {
    return empty("analyzer-mismatch");
  }
  if (cur.episodeId !== prev.episodeId) return empty("cross-episode");

  const rawDelta = cur.numericValue - prev.numericValue;
  const decimals = Math.max(decimalPlacesOf(cur.value), decimalPlacesOf(prev.value));
  const rounded = Number(rawDelta.toFixed(decimals));
  const normalizedDelta = Object.is(rounded, -0) ? 0 : rounded;
  const direction: "up" | "down" | "flat" =
    normalizedDelta > 0 ? "up" : normalizedDelta < 0 ? "down" : "flat";

  return {
    delta: normalizedDelta,
    deltaFormatted: formatSignedDelta(normalizedDelta, decimals),
    direction,
    suppressedReason: "none",
    sparklinePoints,
    sparklineNorm,
  };
}
