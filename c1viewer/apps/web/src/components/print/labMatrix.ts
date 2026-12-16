import {
  formatMatrixCellText,
  groupLabPointsIntoRows,
  isPathologicalLabFlag,
  resolveDominantCellFlag,
  type LabFlagCode,
  type MedicalDocumentItem,
  type PatientLabPoint,
} from "@1c-to-1r/shared";

/**
 * Lab results for the history print as matrices (design: Figma "medf — ანალიზების მატრიცა"):
 * one panel per kind of analysis (the lab document's name: CBC, biochemistry, coagulation …),
 * rows = parameters, columns = sampling date/time in chronological order. A panel with more
 * dates than fit on a sheet continues in a second panel with the same rows.
 */

export const LAB_MATRIX_MAX_DATE_COLUMNS = 7;

export interface LabMatrixColumn { key: string; date: string; time: string }
export interface LabMatrixCell { text: string; flag: LabFlagCode; abnormal: boolean }
export interface LabMatrixRow { key: string; name: string; unit: string; norm: string; cells: Array<LabMatrixCell | null> }
export interface LabMatrixPanel {
  key: string;
  title: string;
  /** 0 for the first part; ≥ 1 for continuations of a panel with many dates. */
  part: number;
  measurementCount: number;
  range: string;
  columns: LabMatrixColumn[];
  rows: LabMatrixRow[];
}

const SPECIMEN_TITLE: Record<string, string> = {
  urine: "შარდის ანალიზი",
  effusion: "გამონაჟონის ანალიზი",
  csf: "ლიქვორის ანალიზი",
};

function panelTitle(p: PatientLabPoint, docName: string | undefined): string {
  if (p.sourceAnalyzer === "ABL90") return p.sourceLabel || "სისხლის გაზები (ABL90)";
  const name = (docName ?? "").replace(/\s+/g, " ").trim();
  if (name) return name;
  return SPECIMEN_TITLE[p.specimen ?? ""] ?? "ლაბორატორიული ანალიზები";
}

const shortDate = (formatted: string) => formatted.replace(/\.(\d{4})$/, "");

/** Builds the matrix panels, in the order each kind of analysis was first taken. */
export function buildLabMatrixPanels(
  points: readonly PatientLabPoint[],
  docs: readonly Pick<MedicalDocumentItem, "id" | "templateName">[],
  maxColumns = LAB_MATRIX_MAX_DATE_COLUMNS
): LabMatrixPanel[] {
  const docName = new Map(docs.map(d => [d.id, d.templateName]));
  const byTitle = new Map<string, PatientLabPoint[]>();
  for (const p of [...points].sort((a, b) => a.date.localeCompare(b.date))) {
    const title = panelTitle(p, docName.get(p.documentId));
    const list = byTitle.get(title);
    if (list) list.push(p);
    else byTitle.set(title, [p]);
  }

  const panels: LabMatrixPanel[] = [];
  for (const [title, pts] of byTitle) {
    const { columns, rowGroups } = groupLabPointsIntoRows(pts);
    const cols = [...columns].sort((a, b) => a.rawDate.localeCompare(b.rawDate));
    const chunk = Math.max(1, maxColumns);
    const first = cols[0];
    const last = cols[cols.length - 1];
    const range = first && last
      ? (first.dateFormatted === last.dateFormatted ? first.dateFormatted : `${shortDate(first.dateFormatted)} – ${last.dateFormatted}`)
      : "";
    for (let start = 0, part = 0; start < cols.length; start += chunk, part++) {
      const slice = cols.slice(start, start + chunk);
      const rows: LabMatrixRow[] = rowGroups
        .map(g => ({
          key: g.rowKey,
          name: g.parameterName,
          unit: g.unit,
          norm: g.normDisplay,
          cells: slice.map(c => {
            const cell = g.byColumnKey.get(c.colKey);
            if (!cell?.length) return null;
            const flag = resolveDominantCellFlag(cell);
            return { text: formatMatrixCellText(cell), flag, abnormal: isPathologicalLabFlag(flag) };
          }),
        }))
        .filter(r => r.cells.some(Boolean));
      if (rows.length === 0) continue;
      panels.push({
        key: `${title}#${part}`,
        title,
        part,
        measurementCount: cols.length,
        range,
        columns: slice.map(c => ({ key: c.colKey, date: shortDate(c.dateFormatted), time: c.timeFormatted })),
        rows,
      });
    }
  }
  return panels;
}
