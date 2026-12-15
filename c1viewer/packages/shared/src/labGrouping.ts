import type { LabFlagCode, PatientLabPoint } from "./types.ts";

export type LabSpecimenKind = "blood" | "urine" | "effusion" | "csf" | "other";

/**
 * Normalizes 1C `ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья` display names:
 * - strips trailing MoH tariff codes (`'BL.9.3`, `'BL.14.2.s`, `'CG.2.1.2`) and trailing underscores
 * - removes extra whitespace inside parentheses (`( INR)` -> `(INR)`, `(APTT )` -> `(APTT)`, `( PT)` -> `(PT)`)
 * - normalizes `"შეფარდება"` -> `"ფარდობა"`
 */
export function cleanLabParameterDisplayName(rawName: string): string {
  return rawName
    .replace(/\s*'[-A-Za-z0-9.;/\u00A0 ]+$/u, "")
    .replace(/_+\s*$/, "")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/შეფარდება/g, "ფარდობა")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts the clinical biomarker code in parentheses (e.g. `K+`, `INR`, `PT`, `APTT`, `HGB`, `ctHb`, `CREA`),
 * ignoring Georgian descriptive phrases like `(იდენტიფიკაცია, მგრძნობელობა)` on bacteriology cultures.
 */
export function extractLabBiomarkerCode(normalizedName: string): string | null {
  const candidates: string[] = [];

  // Collect top-level or nested balanced `(...)` segments from left to right
  const stack: number[] = [];
  for (let i = 0; i < normalizedName.length; i++) {
    const ch = normalizedName[i];
    if (ch === "(") {
      stack.push(i);
    } else if (ch === ")" && stack.length > 0) {
      const start = stack.shift()!;
      if (stack.length === 0) {
        candidates.push(normalizedName.slice(start + 1, i).trim());
      }
    }
  }
  // Handle rare 1C typo with unclosed inner paren at end of string, e.g. `(HCO3-(c)`
  if (stack.length > 0) {
    const outerStart = stack[0]!;
    const tail = normalizedName.slice(outerStart + 1).replace(/\)$/, "").trim();
    if (tail) candidates.push(tail);
  }

  for (let i = candidates.length - 1; i >= 0; i--) {
    const rawCode = candidates[i]!.replace(/\s+/g, " ").trim();
    if (!rawCode) continue;
    // Must contain at least one Latin letter and NO Georgian letters (excludes bacteriology descriptions)
    if (!/[A-Za-z]/.test(rawCode)) continue;
    if (/[ა-ჰ]/.test(rawCode)) continue;
    if (/^acc\.\s*to\b/i.test(rawCode)) continue;

    // Normalize pure serum-qualifier synonyms on blood biomarkers so `(K+ serum)` merges with `(K+)`
    // and `(CREAs)` merges with `(CREA)`, while keeping distinct analytes (`ctHb`, `HGB`, `CREAu`, `CREA ef`) separate.
    if (/^K\+\s*serum$/i.test(rawCode)) return "K+";
    if (/^CREAs$/i.test(rawCode)) return "CREA";
    return rawCode;
  }

  return null;
}

/**
 * Infers biological specimen kind so non-blood panels (Urinalysis `pH`/`GLUC`, Effusion `SG`, CSF)
 * never collide with blood/serum/plasma/ABL90 rows sharing the same code+unit.
 * Note: Georgian `"შარდოვანა"` (Urea) and `"შარდმჟავა"` (Uric acid) are blood tests unless `"შარდში"` is present!
 */
export function inferLabSpecimen(params: {
  parameterName: string;
  rawName?: string;
  templateName?: string;
  serviceNames?: string[];
}): LabSpecimenKind {
  const paramText = `${params.rawName ?? ""} ${params.parameterName}`;
  const docContext = `${params.templateName ?? ""} ${(params.serviceNames ?? []).join(" ")}`;

  // Explicit blood/serum indicators on parameter override multi-panel ambiguity
  if (/სისხლში|შრატში|პლაზმაში|\(PROTs\)|\(LDHs\)/i.test(paramText)) {
    return "blood";
  }

  if (
    /შარდში|შარდის|ნალექში|\b24\s*სთ\s*შარდ|\b24hu\b|Urinalisys|Urinalysis|'UR\./i.test(
      paramText
    ) ||
    /შარდის საერთო|Urinalisys|Urinalysis|'UR\./i.test(docContext)
  ) {
    return "urine";
  }

  if (
    /გამონაჟონ|პლევრის|ასციტ|პერიკარდიუმ|\(PROTef\)|\(LDHef\)|\(CREA\s*ef\)|-BF\)|Effusion|'EF\./i.test(
      paramText
    ) ||
    /გამონაჟონ|Effusion|'EF\./i.test(docContext)
  ) {
    return "effusion";
  }

  if (
    /თავზურგტვინ|თავ-ზურგ|ლიქვორ|\bcsf\b/i.test(paramText) ||
    /თავზურგტვინ|თავ-ზურგ|ლიქვორ/i.test(docContext)
  ) {
    return "csf";
  }

  if (/განავლის|ფეკალურ|'FA\./i.test(paramText) || /განავლის|'FA\./i.test(docContext)) {
    return "other";
  }

  return "blood";
}

export function buildLabRowKey(
  point: Pick<PatientLabPoint, "parameterName" | "unit" | "specimen">
): { rowKey: string; code: string | null; cleanedName: string } {
  const cleanedName = cleanLabParameterDisplayName(point.parameterName);
  const code = extractLabBiomarkerCode(cleanedName);
  const unitNorm = (point.unit ?? "").trim();
  const specimen =
    point.specimen ?? inferLabSpecimen({ parameterName: cleanedName });
  const specimenPrefix = specimen !== "blood" ? `${specimen}:` : "";
  const baseKey = code ?? cleanedName;
  return {
    rowKey: `${specimenPrefix}${baseKey}||${unitNorm}`,
    code,
    cleanedName,
  };
}

/**
 * Mandatory pinned priority rows at the top of the labs matrix table (§6.2 Fix #2):
 * 0: კრეატინინი (CREA)
 * 1: ჰემოგლობინი (HGB)
 * 2: თრომბოციტები (PLT — automated count, excluding blood-smear `‰`)
 * 3: INR
 * 4: APTT
 * 5: K+
 */
export function getPinnedBiomarkerRank(params: {
  code: string | null;
  parameterName: string;
  unit: string;
  specimen?: LabSpecimenKind;
}): number | null {
  const specimen = params.specimen ?? "blood";
  if (specimen !== "blood") return null;

  const code = params.code;
  if (code === "CREA") return 0;
  if (code === "HGB") return 1;
  if (
    code === "PLT" &&
    params.unit !== "‰" &&
    !/ნაცხში/i.test(params.parameterName)
  ) {
    return 2;
  }
  if (code === "INR") return 3;
  if (code === "APTT") return 4;
  if (code === "K+") return 5;
  return null;
}

export interface KeyBiomarkerPreset {
  label: string;
  matcher: RegExp;
  bloodOnly?: boolean;
  excludeUnit?: string;
  preferCode?: string;
}

/**
 * Quick-select biomarker buttons in exact clinical priority order (§6.2 Fix #2):
 * კრეატინინი, Hb, PLT, INR, APTT, K+, followed by CRP, Na+, WBC, ტროპონინი, გლუკოზა.
 * Keeps 1C typo `"ჰემოგლობნი"` and adds `"ჰემოგლობინი"`.
 */
export const KEY_BIOMARKERS: KeyBiomarkerPreset[] = [
  {
    label: "კრეატინინი",
    matcher: /\(CREAs?\)\b|კრეატინინი სისხლში|კრეატინინი შრატში/i,
    bloodOnly: true,
    preferCode: "CREA",
  },
  {
    label: "Hb",
    matcher:
      /\(HGB\)|(?:^|\s)(?:ჰემოგლობნი|ჰემოგლობინი)(?:\s*\(HGB\)|\s*$)|ჰემოგლობინის კონცენტრაცია \(ctHb\)/i,
    bloodOnly: true,
    preferCode: "HGB",
  },
  {
    label: "PLT",
    matcher: /^თრომბოციტები \(PLT\)|\(PLT\)/i,
    bloodOnly: true,
    excludeUnit: "‰",
    preferCode: "PLT",
  },
  {
    label: "INR",
    matcher: /\(INR\)/i,
    bloodOnly: true,
    preferCode: "INR",
  },
  {
    label: "APTT",
    matcher: /\(APTT\)/i,
    bloodOnly: true,
    preferCode: "APTT",
  },
  {
    label: "K+",
    matcher: /\(K\+(?:\s*serum)?\)|კალიუმი სისხლ/i,
    bloodOnly: true,
    preferCode: "K+",
  },
  {
    label: "CRP",
    matcher: /\(CRP\)|C-რეაქტიული/i,
    bloodOnly: true,
    preferCode: "CRP",
  },
  {
    label: "Na+",
    matcher: /\(Na\+\)|ნატრიუმი სისხლ/i,
    bloodOnly: true,
    preferCode: "Na+",
  },
  {
    label: "WBC",
    matcher: /^ლეიკოციტები \(WBC\)|\(WBC\)/i,
    bloodOnly: true,
    preferCode: "WBC",
  },
  {
    label: "ტროპონინი",
    matcher: /ტროპონინ|Troponin|cTropI|cTrI/i,
    bloodOnly: true,
  },
  {
    label: "გლუკოზა",
    matcher: /\(GLUC(?:\s+fasting)?\)|\(cGlu\)/i,
    bloodOnly: true,
    preferCode: "GLUC",
  },
];

export interface NumericLabPoint extends PatientLabPoint {
  numericValue: number;
}

export interface LabMatrixColumn {
  colKey: string;
  dateFormatted: string;
  timeFormatted: string;
  rawDate: string;
}

export interface LabParameterRowGroup {
  rowKey: string;
  code: string | null;
  parameterName: string;
  unit: string;
  specimen: LabSpecimenKind;
  pinnedRank: number | null;
  normDisplay: string;
  hasPathology: boolean;
  numericPoints: NumericLabPoint[];
  byColumnKey: Map<string, PatientLabPoint[]>;
}

export function isPathologicalLabFlag(flag: LabFlagCode): boolean {
  return flag === "high" || flag === "low" || flag === "abnormal";
}

export function labFlagArrow(flag: LabFlagCode): string {
  if (flag === "high") return " ↑";
  if (flag === "low") return " ↓";
  if (flag === "abnormal") return " !";
  return "";
}

function flagSeverityScore(flag: LabFlagCode): number {
  switch (flag) {
    case "high":
    case "low":
      return 3;
    case "abnormal":
      return 2;
    case "normal":
      return 1;
    default:
      return 0;
  }
}

export function resolveDominantCellFlag(cells: PatientLabPoint[]): LabFlagCode {
  if (cells.length === 0) return "unknown";
  if (cells.length === 1) return cells[0]!.flag;
  let best: LabFlagCode = cells[0]!.flag;
  let bestScore = flagSeverityScore(best);
  let hasHigh = false;
  let hasLow = false;
  for (const c of cells) {
    if (c.flag === "high") hasHigh = true;
    if (c.flag === "low") hasLow = true;
    const sc = flagSeverityScore(c.flag);
    if (sc > bestScore) {
      best = c.flag;
      bestScore = sc;
    }
  }
  if (hasHigh && hasLow) return "abnormal";
  return best;
}

/**
 * Formats one matrix cell (`byColumnKey` entry) without losing same-minute duplicate draws:
 * e.g. two draws `5.1` and `4.8` in the same minute render as `"5.1 / 4.8"`.
 */
export function formatMatrixCellText(cells: PatientLabPoint[]): string {
  if (cells.length === 0) return "·";
  if (cells.length === 1) {
    const c = cells[0]!;
    return `${c.value}${labFlagArrow(c.flag)}`;
  }
  const first = cells[0]!;
  if (
    first.numericValue === null &&
    first.value.length > 24 &&
    cells.every(c => c.value === first.value)
  ) {
    return `${first.value} (×${cells.length})`;
  }
  return cells.map(c => `${c.value}${labFlagArrow(c.flag)}`).join(" / ");
}

export function formatMatrixCellTooltip(cells: PatientLabPoint[]): string {
  return cells
    .map(c => {
      const parts = [`${c.dateFormatted} ${c.timeFormatted}: ${c.value}${c.unit ? ` ${c.unit}` : ""}`];
      if (c.flagLabelGe) parts.push(c.flagLabelGe);
      if (c.normText) parts.push(`ნორმა ${c.normText}`);
      else if (c.min || c.max) parts.push(`ნორმა ${c.min || "0"}–${c.max || "∞"}`);
      if (c.sourceLabel) parts.push(`წყარო: ${c.sourceLabel}`);
      return parts.join(" · ");
    })
    .join("\n");
}

function formatNormForRow(p: PatientLabPoint): string {
  if (p.normText) return p.normText;
  if (p.min && p.max) return `${p.min} – ${p.max}`;
  if (p.max) return `≤ ${p.max}`;
  if (p.min) return `≥ ${p.min}`;
  return "";
}

function chooseBestGroupDisplayName(
  nameCounts: Map<string, number>,
  specimen: LabSpecimenKind
): string {
  let bestName = "";
  let bestScore = -Infinity;
  for (const [name, count] of nameCounts.entries()) {
    const hasContractPrefix = /^(?:ტავ|ტაკედა|კვლევა)\s*-\s*/i.test(name);
    const score = count * 100 - (hasContractPrefix ? 500 : 0) + Math.min(name.length, 40) * 0.1;
    if (score > bestScore) {
      bestScore = score;
      bestName = name;
    }
  }
  if (specimen === "urine" && !/შარდ|ნალექ/i.test(bestName)) {
    return `${bestName} [შარდი]`;
  }
  if (specimen === "effusion" && !/გამონაჟონ|პლევრ|ასციტ|-BF\)/i.test(bestName)) {
    return `${bestName} [გამონაჟონი]`;
  }
  if (specimen === "csf" && !/თავზურგ|ლიქვორ|csf/i.test(bestName)) {
    return `${bestName} [ლიქვორი]`;
  }
  return bestName;
}

export function groupLabPointsIntoRows(points: PatientLabPoint[]): {
  columns: LabMatrixColumn[];
  rowGroups: LabParameterRowGroup[];
} {
  const colMap = new Map<string, LabMatrixColumn>();
  const groupMap = new Map<
    string,
    {
      group: LabParameterRowGroup;
      nameCounts: Map<string, number>;
      distinctNorms: Set<string>;
    }
  >();

  for (const rawPt of points) {
    const cleanedName = cleanLabParameterDisplayName(rawPt.parameterName) || rawPt.parameterName;
    const specimen =
      rawPt.specimen ?? inferLabSpecimen({ parameterName: cleanedName });
    const pt: PatientLabPoint =
      cleanedName === rawPt.parameterName && rawPt.specimen === specimen
        ? rawPt
        : { ...rawPt, parameterName: cleanedName, specimen };

    const colKey = pt.date.slice(0, 16);
    if (!colMap.has(colKey)) {
      colMap.set(colKey, {
        colKey,
        dateFormatted: pt.dateFormatted,
        timeFormatted: pt.timeFormatted,
        rawDate: pt.date,
      });
    }

    const { rowKey, code } = buildLabRowKey(pt);
    let entry = groupMap.get(rowKey);
    if (!entry) {
      const pinnedRank = getPinnedBiomarkerRank({
        code,
        parameterName: cleanedName,
        unit: pt.unit,
        specimen,
      });
      entry = {
        group: {
          rowKey,
          code,
          parameterName: cleanedName,
          unit: pt.unit,
          specimen,
          pinnedRank,
          normDisplay: "",
          hasPathology: false,
          numericPoints: [],
          byColumnKey: new Map(),
        },
        nameCounts: new Map(),
        distinctNorms: new Set(),
      };
      groupMap.set(rowKey, entry);
    }

    entry.nameCounts.set(
      cleanedName,
      (entry.nameCounts.get(cleanedName) ?? 0) + 1
    );

    const normCandidate = formatNormForRow(pt);
    if (normCandidate) {
      entry.group.normDisplay = normCandidate;
      entry.distinctNorms.add(normCandidate);
    }
    if (isPathologicalLabFlag(pt.flag)) {
      entry.group.hasPathology = true;
    }
    if (pt.numericValue !== null) {
      entry.group.numericPoints.push(pt as NumericLabPoint);
    }

    const existingCells = entry.group.byColumnKey.get(colKey);
    if (existingCells) {
      existingCells.push(pt);
    } else {
      entry.group.byColumnKey.set(colKey, [pt]);
    }
  }

  for (const entry of groupMap.values()) {
    entry.group.parameterName = chooseBestGroupDisplayName(
      entry.nameCounts,
      entry.group.specimen
    );
    // Re-evaluate pinnedRank with final chosen display name
    entry.group.pinnedRank = getPinnedBiomarkerRank({
      code: entry.group.code,
      parameterName: entry.group.parameterName,
      unit: entry.group.unit,
      specimen: entry.group.specimen,
    });
  }

  // Columns newest-first left-to-right
  const columns = [...colMap.values()].sort((a, b) =>
    b.rawDate.localeCompare(a.rawDate)
  );

  // Pinned rows (0..5) always at top in exact clinical order; remaining rows sorted alphabetically in Georgian
  const rowGroups = [...groupMap.values()]
    .map(e => e.group)
    .sort((a, b) => {
      if (a.pinnedRank !== null && b.pinnedRank !== null) {
        if (a.pinnedRank !== b.pinnedRank) return a.pinnedRank - b.pinnedRank;
        return b.numericPoints.length - a.numericPoints.length;
      }
      if (a.pinnedRank !== null) return -1;
      if (b.pinnedRank !== null) return 1;
      return a.parameterName.localeCompare(b.parameterName, "ka");
    });

  return { columns, rowGroups };
}
