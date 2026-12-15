import type { LabFlagCode } from "./types.ts";

export interface LabFlagInput {
  value: string | null | undefined;
  min?: string | null | undefined;
  max?: string | null | undefined;
  registerFlag?: string | null | undefined;
  /** From `Document_МедицинскийДокумент.ПоказателиЗдоровья.бит_ЕстьОтклонениеОтНормы` */
  docHasDeviation?: boolean | null | undefined;
  /** From `Document_МедицинскийДокумент.ПоказателиЗдоровья.бит_Норма` */
  docNormText?: string | null | undefined;
}

export interface ResolvedLabFlag {
  flag: LabFlagCode;
  labelGe: string;
  source: "document" | "register" | "range" | "none";
  numericValue: number | null;
  cleanNormText: string;
}

export function parseLabNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(",", ".");
  if (!/^[+-]?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function clean1cNormString(rawNorm: string | null | undefined): string {
  if (!rawNorm) return "";
  // Strip 1C LIS escaped linebreaks `\.br\` and analyzer footer noise (`acc. Ortho...`, `acc.to STA...`)
  const lines = rawNorm
    .split(/\\\.br\\|\r?\n/)
    .map(l =>
      l
        .replace(/\s*სასკრინინგო ნორმა\/Ref\.?\s*range\s*/gi, " ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(l => l.length > 0 && !/^acc\.(?:\s|to\b)/i.test(l));
  return lines.join(" · ");
}

function parseBoundsFromNormText(normText: string): { min: number | null; max: number | null } {
  const rangeMatch = normText.match(/([+-]?\d+(?:[.,]\d+)?)\s*[-–]\s*([+-]?\d+(?:[.,]\d+)?)/);
  if (rangeMatch) {
    return {
      min: parseLabNumber(rangeMatch[1]),
      max: parseLabNumber(rangeMatch[2]),
    };
  }
  const ltMatch = normText.match(/^[<≤]\s*([+-]?\d+(?:[.,]\d+)?)/);
  if (ltMatch) {
    return { min: null, max: parseLabNumber(ltMatch[1]) };
  }
  const gtMatch = normText.match(/^[>≥]\s*([+-]?\d+(?:[.,]\d+)?)/);
  if (gtMatch) {
    return { min: parseLabNumber(gtMatch[1]), max: null };
  }
  return { min: null, max: null };
}

function labelForFlag(flag: LabFlagCode): string {
  switch (flag) {
    case "high":
      return "მომატებული ↑";
    case "low":
      return "დაქვეითებული ↓";
    case "abnormal":
      return "ნორმიდან გადახრა";
    case "normal":
      return "ნორმა";
    default:
      return "";
  }
}

/**
 * Mandatory Lab Flag priority rule:
 * 1) Document's `бит_ЕстьОтклонениеОтНормы` / `бит_Норма` (refining direction high/low when bounds are clear)
 * 2) Explicit 1C `Флаг` if non-empty (`Норма` / `Повышен` / `Понижен`)
 * 3) Fallback calculation from `Минимум` / `Максимум` ONLY when document deviation flag is absent.
 */
export function resolveLabFlag(input: LabFlagInput): ResolvedLabFlag {
  const numericValue = parseLabNumber(input.value);
  const cleanNorm = clean1cNormString(input.docNormText);
  const minNum = parseLabNumber(input.min);
  const maxNum = parseLabNumber(input.max);

  // 1. Primary source: Document's бит_ЕстьОтклонениеОтНормы / бит_Норма
  if (typeof input.docHasDeviation === "boolean") {
    if (!input.docHasDeviation) {
      return {
        flag: "normal",
        labelGe: labelForFlag("normal"),
        source: "document",
        numericValue,
        cleanNormText: cleanNorm,
      };
    }
    // Deviation = true on document; determine direction (↑ / ↓) from бит_Норма or min/max if numeric
    const normBounds = cleanNorm ? parseBoundsFromNormText(cleanNorm) : { min: null, max: null };
    const effMin = normBounds.min ?? minNum;
    const effMax = normBounds.max ?? maxNum;
    let dirFlag: LabFlagCode = "abnormal";
    if (numericValue !== null) {
      if (effMax !== null && numericValue > effMax) dirFlag = "high";
      else if (effMin !== null && numericValue < effMin) dirFlag = "low";
    }
    return {
      flag: dirFlag,
      labelGe: labelForFlag(dirFlag),
      source: "document",
      numericValue,
      cleanNormText: cleanNorm,
    };
  }

  // 2. Explicit 1C Флаг if populated
  const rf = (input.registerFlag ?? "").trim().toLowerCase();
  if (rf) {
    let flag: LabFlagCode = "unknown";
    if (rf.includes("повыш") || rf === "h" || rf === "high" || rf === "hh") flag = "high";
    else if (rf.includes("пониж") || rf === "l" || rf === "low" || rf === "ll") flag = "low";
    else if (rf.includes("норм") || rf === "n" || rf === "normal") flag = "normal";
    else flag = "abnormal";
    return {
      flag,
      labelGe: labelForFlag(flag),
      source: "register",
      numericValue,
      cleanNormText: cleanNorm,
    };
  }

  // 3. Fallback: Минимум / Максимум comparison when document flag is unavailable
  if (numericValue !== null && (minNum !== null || maxNum !== null)) {
    let flag: LabFlagCode = "normal";
    if (maxNum !== null && numericValue > maxNum) flag = "high";
    else if (minNum !== null && numericValue < minNum) flag = "low";
    const fallbackNorm =
      cleanNorm ||
      (minNum !== null && maxNum !== null
        ? `${input.min?.trim()} – ${input.max?.trim()}`
        : maxNum !== null
          ? `≤ ${input.max?.trim()}`
          : `≥ ${input.min?.trim()}`);
    return {
      flag,
      labelGe: labelForFlag(flag),
      source: "range",
      numericValue,
      cleanNormText: fallbackNorm,
    };
  }

  return {
    flag: "unknown",
    labelGe: "",
    source: "none",
    numericValue,
    cleanNormText: cleanNorm,
  };
}
