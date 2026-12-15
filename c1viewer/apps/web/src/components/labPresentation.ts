import {
  groupLabPointsIntoRows, isPathologicalLabFlag, resolveDominantCellFlag,
  type LabFlagCode, type PatientLabPoint,
} from "@1c-to-1r/shared";

export const flagText: Record<LabFlagCode, string> = {
  normal: "ნორმა", high: "↑ მაღალი", low: "↓ დაბალი", abnormal: "! გადახრა", unknown: "შეფასება უცნობია",
};

export function pointNorm(p: Pick<PatientLabPoint, "normText" | "min" | "max">) {
  if (p.normText) return p.normText;
  if (p.min && p.max) return `${p.min} – ${p.max}`;
  if (p.min) return `≥ ${p.min}`;
  if (p.max) return `≤ ${p.max}`;
  return "არ არის მითითებული";
}

export function labView(points: PatientLabPoint[]) {
  // Keep each cell intact (including simultaneous and qualitative results).
  const { columns, rowGroups } = groupLabPointsIntoRows(points);
  const rows = rowGroups.map(group => {
    const filled: PatientLabPoint[][] = [];
    for (const col of columns) {
      const cell = group.byColumnKey.get(col.colKey);
      if (!cell?.length) continue;
      filled.push(cell);
      if (filled.length === 2) break;
    }
    const [latest, previous] = filled;
    const flag = resolveDominantCellFlag(latest);
    return { group, latest, previous, flag, abnormal: isPathologicalLabFlag(flag) };
  });
  return { rows, columns, recent: rows.filter(r => r.abnormal), ever: rows.filter(r => r.group.hasPathology) };
}

export type LabView = ReturnType<typeof labView>;
export type LabRow = LabView["rows"][number];
