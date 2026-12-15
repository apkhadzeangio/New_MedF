import { parseLabNumber } from "./labFlag.ts";
import type { NumericLabPoint } from "./labGrouping.ts";

export const LAB_AXIS_BREAK_DAYS = 14;
export const LAB_AXIS_BREAK_MS = LAB_AXIS_BREAK_DAYS * 24 * 60 * 60 * 1000;

export interface PointNormBounds {
  min: number | null;
  max: number | null;
}

export interface ChartPointCoord {
  idx: number;
  clusterIdx: number;
  x: number;
  y: number;
  timestampMs: number;
  norm: PointNormBounds;
  showDateLabel: boolean;
  showValueLabel: boolean;
  point: NumericLabPoint;
}

export interface AxisBreakMarker {
  x: number;
  leftClusterEnd: number;
  rightClusterStart: number;
  gapDays: number;
}

export interface NormalBandRectSpan {
  x: number;
  width: number;
  yTop: number;
  yBottom: number;
  min: number | null;
  max: number | null;
}

export interface NormalBandModel {
  mode: "none" | "flat" | "stepped";
  rects: NormalBandRectSpan[];
  upperPaths: string[];
  lowerPaths: string[];
}

export interface LabChartLayoutModel {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  plotW: number;
  plotH: number;
  rawMin: number;
  rawMax: number;
  coords: ChartPointCoord[];
  clusters: ChartPointCoord[][];
  breaks: AxisBreakMarker[];
  yTicks: Array<{ val: number; label: string; y: number }>;
  normalBand: NormalBandModel;
  hasAbl90: boolean;
}

export function extractPointNormBounds(p: NumericLabPoint): PointNormBounds {
  const minDirect = parseLabNumber(p.min);
  const maxDirect = parseLabNumber(p.max);
  if (minDirect !== null || maxDirect !== null) {
    return { min: minDirect, max: maxDirect };
  }
  if (p.normText) {
    const rangeM = p.normText.match(
      /([+-]?\d+(?:[.,]\d+)?)\s*[-–]\s*([+-]?\d+(?:[.,]\d+)?)/
    );
    if (rangeM) {
      return {
        min: parseLabNumber(rangeM[1]),
        max: parseLabNumber(rangeM[2]),
      };
    }
    const ltM = p.normText.match(/^[<≤]\s*([+-]?\d+(?:[.,]\d+)?)/);
    if (ltM) {
      return { min: 0, max: parseLabNumber(ltM[1]) };
    }
    const gtM = p.normText.match(/^[>≥]\s*([+-]?\d+(?:[.,]\d+)?)/);
    if (gtM) {
      return { min: parseLabNumber(gtM[1]), max: null };
    }
  }
  return { min: null, max: null };
}

function sameNumberOrNull(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) < 1e-6;
}

/**
 * Enforces minimum horizontal spacing `minSep` (>= 8 px) inside `[leftX, rightX]`
 * while preserving Date-proportional coordinates wherever points do not collide.
 */
function enforceMinimumSpacing(
  rawXs: number[],
  leftX: number,
  rightX: number,
  minSep: number
): number[] {
  const m = rawXs.length;
  if (m === 0) return [];
  if (m === 1) return [(leftX + rightX) / 2];

  const span = Math.max(0, rightX - leftX);
  const effSep = Math.min(minSep, span / (m - 1));
  const xs = rawXs.map(x => Math.min(rightX, Math.max(leftX, x)));

  // Forward pass: push right on collisions
  for (let i = 1; i < m; i++) {
    if (xs[i]! < xs[i - 1]! + effSep) {
      xs[i] = xs[i - 1]! + effSep;
    }
  }
  // Backward pass: clamp within rightX and push left if overflowed
  if (xs[m - 1]! > rightX) {
    xs[m - 1] = rightX;
  }
  for (let i = m - 2; i >= 0; i--) {
    if (xs[i]! > xs[i + 1]! - effSep) {
      xs[i] = xs[i + 1]! - effSep;
    }
    if (xs[i]! < leftX) {
      xs[i] = leftX;
    }
  }
  // Final forward pass to guarantee monotonic gap >= effSep
  for (let i = 1; i < m; i++) {
    if (xs[i]! < xs[i - 1]! + effSep) {
      xs[i] = xs[i - 1]! + effSep;
    }
  }
  return xs;
}

function buildNormalBandModel(params: {
  coords: ChartPointCoord[];
  clusters: ChartPointCoord[][];
  padLeft: number;
  plotRight: number;
  padTop: number;
  plotBottom: number;
  yFor: (v: number) => number;
}): NormalBandModel {
  const { coords, clusters, padLeft, plotRight, padTop, plotBottom, yFor } = params;
  const bounded = coords.filter(c => c.norm.min !== null || c.norm.max !== null);
  if (bounded.length === 0) {
    return { mode: "none", rects: [], upperPaths: [], lowerPaths: [] };
  }

  const firstNorm = bounded[0]!.norm;
  const allSameNorm = bounded.every(
    c =>
      sameNumberOrNull(c.norm.min, firstNorm.min) &&
      sameNumberOrNull(c.norm.max, firstNorm.max)
  );

  // Uniform norm across all points -> keep clean full-width flat band
  if (allSameNorm) {
    const yTop = firstNorm.max !== null ? yFor(firstNorm.max) : padTop;
    const yBottom = firstNorm.min !== null ? yFor(firstNorm.min) : plotBottom;
    return {
      mode: "flat",
      rects: [
        {
          x: padLeft,
          width: plotRight - padLeft,
          yTop: Math.min(yTop, yBottom),
          yBottom: Math.max(yTop, yBottom),
          min: firstNorm.min,
          max: firstNorm.max,
        },
      ],
      upperPaths:
        firstNorm.max !== null
          ? [
              `M ${padLeft.toFixed(1)} ${yFor(firstNorm.max).toFixed(1)} H ${plotRight.toFixed(1)}`,
            ]
          : [],
      lowerPaths:
        firstNorm.min !== null
          ? [
              `M ${padLeft.toFixed(1)} ${yFor(firstNorm.min).toFixed(1)} H ${plotRight.toFixed(1)}`,
            ]
          : [],
    };
  }

  // Differing min/max across points -> build stepped (`step`) normal band per cluster
  const rects: NormalBandRectSpan[] = [];
  const upperPaths: string[] = [];
  const lowerPaths: string[] = [];

  clusters.forEach((cluster, cIdx) => {
    if (cluster.length === 0) return;

    // Resolve per-point norm (if one point lacks norm, carry nearest neighbor within cluster)
    const resolvedNorms: PointNormBounds[] = cluster.map(c => c.norm);
    for (let i = 1; i < resolvedNorms.length; i++) {
      if (resolvedNorms[i]!.min === null && resolvedNorms[i]!.max === null) {
        resolvedNorms[i] = resolvedNorms[i - 1]!;
      }
    }
    for (let i = resolvedNorms.length - 2; i >= 0; i--) {
      if (resolvedNorms[i]!.min === null && resolvedNorms[i]!.max === null) {
        resolvedNorms[i] = resolvedNorms[i + 1]!;
      }
    }

    const rawSteps: Array<{ x0: number; x1: number; norm: PointNormBounds }> = [];
    for (let j = 0; j < cluster.length; j++) {
      const norm = resolvedNorms[j]!;
      if (norm.min === null && norm.max === null) continue;

      const x0 =
        j === 0
          ? cIdx === 0
            ? padLeft
            : Math.max(padLeft, cluster[0]!.x - 10)
          : (cluster[j - 1]!.x + cluster[j]!.x) / 2;

      const x1 =
        j === cluster.length - 1
          ? cIdx === clusters.length - 1
            ? plotRight
            : Math.min(plotRight, cluster[j]!.x + 10)
          : (cluster[j]!.x + cluster[j + 1]!.x) / 2;

      const prev = rawSteps[rawSteps.length - 1];
      if (
        prev &&
        Math.abs(prev.x1 - x0) < 0.5 &&
        sameNumberOrNull(prev.norm.min, norm.min) &&
        sameNumberOrNull(prev.norm.max, norm.max)
      ) {
        prev.x1 = x1;
      } else {
        rawSteps.push({ x0, x1, norm });
      }
    }

    for (const st of rawSteps) {
      const yTop = st.norm.max !== null ? yFor(st.norm.max) : padTop;
      const yBottom = st.norm.min !== null ? yFor(st.norm.min) : plotBottom;
      rects.push({
        x: st.x0,
        width: Math.max(2, st.x1 - st.x0),
        yTop: Math.min(yTop, yBottom),
        yBottom: Math.max(yTop, yBottom),
        min: st.norm.min,
        max: st.norm.max,
      });
    }

    // Build stepped upper (`max`) and lower (`min`) SVG path strings with vertical transitions
    let upperCmds: string[] = [];
    let prevUpperY: number | null = null;
    let prevUpperX1: number | null = null;
    for (const st of rawSteps) {
      if (st.norm.max === null) {
        if (upperCmds.length > 0) {
          upperPaths.push(upperCmds.join(" "));
          upperCmds = [];
        }
        prevUpperY = null;
        prevUpperX1 = null;
        continue;
      }
      const y = yFor(st.norm.max);
      if (upperCmds.length === 0 || prevUpperX1 === null || Math.abs(st.x0 - prevUpperX1) > 1) {
        if (upperCmds.length > 0) upperPaths.push(upperCmds.join(" "));
        upperCmds = [`M ${st.x0.toFixed(1)} ${y.toFixed(1)}`, `H ${st.x1.toFixed(1)}`];
      } else {
        if (prevUpperY !== null && Math.abs(prevUpperY - y) > 0.2) {
          upperCmds.push(`V ${y.toFixed(1)}`);
        }
        upperCmds.push(`H ${st.x1.toFixed(1)}`);
      }
      prevUpperY = y;
      prevUpperX1 = st.x1;
    }
    if (upperCmds.length > 0) upperPaths.push(upperCmds.join(" "));

    let lowerCmds: string[] = [];
    let prevLowerY: number | null = null;
    let prevLowerX1: number | null = null;
    for (const st of rawSteps) {
      if (st.norm.min === null) {
        if (lowerCmds.length > 0) {
          lowerPaths.push(lowerCmds.join(" "));
          lowerCmds = [];
        }
        prevLowerY = null;
        prevLowerX1 = null;
        continue;
      }
      const y = yFor(st.norm.min);
      if (lowerCmds.length === 0 || prevLowerX1 === null || Math.abs(st.x0 - prevLowerX1) > 1) {
        if (lowerCmds.length > 0) lowerPaths.push(lowerCmds.join(" "));
        lowerCmds = [`M ${st.x0.toFixed(1)} ${y.toFixed(1)}`, `H ${st.x1.toFixed(1)}`];
      } else {
        if (prevLowerY !== null && Math.abs(prevLowerY - y) > 0.2) {
          lowerCmds.push(`V ${y.toFixed(1)}`);
        }
        lowerCmds.push(`H ${st.x1.toFixed(1)}`);
      }
      prevLowerY = y;
      prevLowerX1 = st.x1;
    }
    if (lowerCmds.length > 0) lowerPaths.push(lowerCmds.join(" "));
  });

  return {
    mode: "stepped",
    rects,
    upperPaths,
    lowerPaths,
  };
}

/**
 * Computes time-proportional X-axis layout with:
 * - Date-proportional point placement
 * - `> 14 days` axis break (`//`) & disconnected trend segments
 * - `>= 8 px` minimum separation for multiple same-day measurements (`11` viewBox units -> `~8.9 CSS px` at 1024px viewport)
 * - flat or stepped normal reference band
 */
export function computeLabChartLayout(
  points: NumericLabPoint[],
  options?: { width?: number; height?: number; minPointSeparationPx?: number }
): LabChartLayoutModel | null {
  if (points.length === 0) return null;

  const width = options?.width ?? 760;
  const height = options?.height ?? 236;
  // 11 SVG viewBox units at width=760 renders as >= 8.8 CSS px even on a 1024px screen (~612px card width)
  const minSep = options?.minPointSeparationPx ?? 11;

  const padLeft = 56;
  const padRight = 28;
  const padTop = 24;
  const padBottom = 44;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const plotRight = width - padRight;
  const plotBottom = padTop + plotH;

  const parsedItems = points.map((p, idx) => {
    const ms = Date.parse(p.date);
    return {
      idx,
      point: p,
      timestampMs: Number.isFinite(ms) ? ms : idx * 60_000,
      norm: extractPointNormBounds(p),
    };
  });

  // Y-axis domain includes all point values AND all normal band min/max bounds
  const yValues: number[] = [];
  for (const item of parsedItems) {
    yValues.push(item.point.numericValue);
    if (item.norm.min !== null) yValues.push(item.norm.min);
    if (item.norm.max !== null) yValues.push(item.norm.max);
  }

  let rawMin = Math.min(...yValues);
  let rawMax = Math.max(...yValues);
  if (rawMin === rawMax) {
    const delta = Math.abs(rawMin) * 0.2 || 1;
    rawMin -= delta;
    rawMax += delta;
  } else {
    const pad = (rawMax - rawMin) * 0.14;
    rawMin = rawMin >= 0 && rawMin - pad < 0 ? 0 : rawMin - pad;
    rawMax += pad;
  }

  const yFor = (v: number) =>
    padTop + plotH - ((v - rawMin) / (rawMax - rawMin)) * plotH;

  // 1. Split chronological series into clusters wherever gap > 14 days
  const rawClusters: Array<typeof parsedItems> = [];
  for (const item of parsedItems) {
    const curCluster = rawClusters[rawClusters.length - 1];
    if (!curCluster) {
      rawClusters.push([item]);
      continue;
    }
    const prevItem = curCluster[curCluster.length - 1]!;
    if (item.timestampMs - prevItem.timestampMs > LAB_AXIS_BREAK_MS) {
      rawClusters.push([item]);
    } else {
      curCluster.push(item);
    }
  }

  const numBreaks = rawClusters.length - 1;
  const breakGapW =
    numBreaks === 0
      ? 0
      : Math.max(24, Math.min(44, Math.floor((plotW * 0.36) / numBreaks)));
  const usableW = Math.max(40, plotW - numBreaks * breakGapW);

  // 2. Allocate horizontal width per cluster proportionally to time duration + minimum point spacing
  const minClusterWidths = rawClusters.map(cl =>
    cl.length === 1 ? 14 : (cl.length - 1) * minSep
  );
  const totalMinW = minClusterWidths.reduce((s, w) => s + w, 0);

  const durationsMs = rawClusters.map(cl => {
    const dur = cl[cl.length - 1]!.timestampMs - cl[0]!.timestampMs;
    if (dur > 0) return dur;
    return cl.length > 1 ? 6 * 3600 * 1000 : 0;
  });
  const totalDurMs = durationsMs.reduce((s, d) => s + d, 0);

  const clusterWidths: number[] = [];
  if (rawClusters.length === 1) {
    clusterWidths.push(usableW);
  } else if (totalMinW >= usableW) {
    for (const mw of minClusterWidths) {
      clusterWidths.push((mw / totalMinW) * usableW);
    }
  } else {
    const extraW = usableW - totalMinW;
    for (let c = 0; c < rawClusters.length; c++) {
      const share =
        totalDurMs > 0
          ? durationsMs[c]! / totalDurMs
          : 1 / rawClusters.length;
      clusterWidths.push(minClusterWidths[c]! + extraW * share);
    }
  }

  // 3. Position each point proportionally to Date inside its cluster + enforce >= minSep
  const coords: ChartPointCoord[] = [];
  const clusters: ChartPointCoord[][] = [];
  const breaks: AxisBreakMarker[] = [];

  let cursorX = padLeft;
  // Slightly inset single-cluster left/right by 8px so end markers & labels never hug the Y-axis
  const singleClusterInset = rawClusters.length === 1 && points.length > 1 ? 8 : 0;

  for (let cIdx = 0; cIdx < rawClusters.length; cIdx++) {
    const cl = rawClusters[cIdx]!;
    const w = clusterWidths[cIdx]!;
    const leftX = cursorX + (cIdx === 0 ? singleClusterInset : 4);
    const rightX =
      cursorX + w - (cIdx === rawClusters.length - 1 ? singleClusterInset : 4);

    const t0 = cl[0]!.timestampMs;
    const tEnd = cl[cl.length - 1]!.timestampMs;
    const dur = tEnd - t0;

    let rawXs: number[];
    if (cl.length === 1) {
      rawXs = [(leftX + rightX) / 2];
    } else if (dur <= 0) {
      rawXs = cl.map((_, j) => leftX + (j / (cl.length - 1)) * Math.max(0, rightX - leftX));
    } else {
      rawXs = cl.map(
        item => leftX + ((item.timestampMs - t0) / dur) * Math.max(0, rightX - leftX)
      );
    }

    const spacedXs = enforceMinimumSpacing(
      rawXs,
      Math.min(leftX, rightX),
      Math.max(leftX, rightX),
      minSep
    );

    const clusterCoords: ChartPointCoord[] = cl.map((item, j) => ({
      idx: item.idx,
      clusterIdx: cIdx,
      x: spacedXs[j]!,
      y: yFor(item.point.numericValue),
      timestampMs: item.timestampMs,
      norm: item.norm,
      showDateLabel: false,
      showValueLabel: false,
      point: item.point,
    }));

    coords.push(...clusterCoords);
    clusters.push(clusterCoords);

    if (cIdx < rawClusters.length - 1) {
      const nextCluster = rawClusters[cIdx + 1]!;
      const gapMs =
        nextCluster[0]!.timestampMs - cl[cl.length - 1]!.timestampMs;
      const leftEdge = cursorX + w;
      const rightEdge = leftEdge + breakGapW;
      breaks.push({
        x: (leftEdge + rightEdge) / 2,
        leftClusterEnd: leftEdge,
        rightClusterStart: rightEdge,
        gapDays: Math.round(gapMs / (24 * 60 * 60 * 1000)),
      });
    }

    cursorX += w + breakGapW;
  }

  // 4. Non-overlapping X-axis date labels & value labels
  const MIN_DATE_LABEL_DIST = 58;
  // Always try to label the last point and the first point of each cluster without collisions
  let lastDateLabelX = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i]!;
    const isClusterFirst =
      i === 0 || coords[i - 1]!.clusterIdx !== c.clusterIdx;
    const isLast = i === coords.length - 1;
    const nextFinalX = coords[coords.length - 1]!.x;
    if (isLast) {
      if (c.x - lastDateLabelX >= MIN_DATE_LABEL_DIST * 0.75) {
        c.showDateLabel = true;
        lastDateLabelX = c.x;
      } else if (coords.length > 1) {
        // Replace previous too-close label with the final date label
        for (let k = i - 1; k >= 0; k--) {
          if (coords[k]!.showDateLabel) {
            if (c.x - coords[k]!.x < MIN_DATE_LABEL_DIST * 0.75 && k > 0) {
              coords[k]!.showDateLabel = false;
              c.showDateLabel = true;
            }
            break;
          }
        }
      }
    } else if (
      (isClusterFirst || c.x - lastDateLabelX >= MIN_DATE_LABEL_DIST) &&
      c.x - lastDateLabelX >= MIN_DATE_LABEL_DIST * 0.85 &&
      (nextFinalX - c.x >= MIN_DATE_LABEL_DIST * 0.7 || i === 0)
    ) {
      c.showDateLabel = true;
      lastDateLabelX = c.x;
    }
  }
  if (coords.length === 1) {
    coords[0]!.showDateLabel = true;
  }

  if (coords.length <= 18) {
    let lastValX = -Infinity;
    for (const c of coords) {
      if (c.x - lastValX >= 24) {
        c.showValueLabel = true;
        lastValX = c.x;
      }
    }
  }

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(t => {
    const val = rawMin + t * (rawMax - rawMin);
    return {
      val,
      label:
        Math.abs(val) >= 100
          ? val.toFixed(0)
          : Math.abs(val) >= 10
            ? val.toFixed(1)
            : val.toFixed(2),
      y: yFor(val),
    };
  });

  const normalBand = buildNormalBandModel({
    coords,
    clusters,
    padLeft,
    plotRight,
    padTop,
    plotBottom,
    yFor,
  });

  const hasAbl90 = coords.some(c => c.point.sourceAnalyzer === "ABL90");

  return {
    width,
    height,
    padLeft,
    padRight,
    padTop,
    padBottom,
    plotW,
    plotH,
    rawMin,
    rawMax,
    coords,
    clusters,
    breaks,
    yTicks,
    normalBand,
    hasAbl90,
  };
}
