import { EMPTY_DATE_PREFIX, type PatientSexGe } from "./types.ts";

export function isEmpty1cDate(iso: string | null | undefined): boolean {
  if (!iso) return true;
  return iso.startsWith(EMPTY_DATE_PREFIX);
}

/**
 * Formats an ISO 1C datetime (`2026-11-18T13:08:20`) as `დდ.თთ.წწწწ`.
 */
export function formatDateGe(iso: string | null | undefined): string {
  if (!iso || isEmpty1cDate(iso)) return "";
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  return `${m[3]}.${m[2]}.${m[1]}`;
}

export function formatTimeGe(iso: string | null | undefined): string {
  if (!iso || isEmpty1cDate(iso)) return "";
  const m = iso.match(/T(\d{2}):(\d{2})/);
  if (!m) return "";
  return `${m[1]}:${m[2]}`;
}

export function computeAgeYears(
  birthIso: string | null | undefined,
  now: Date = new Date()
): number | null {
  if (!birthIso || isEmpty1cDate(birthIso)) return null;
  const m = birthIso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const by = Number(m[1]);
  const bm = Number(m[2]);
  const bd = Number(m[3]);
  let age = now.getFullYear() - by;
  const cm = now.getMonth() + 1;
  const cd = now.getDate();
  if (cm < bm || (cm === bm && cd < bd)) {
    age--;
  }
  return age >= 0 && age < 130 ? age : null;
}

export function computeBedDays(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
  now: Date = new Date()
): number | null {
  if (!startIso || isEmpty1cDate(startIso)) return null;
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return null;
  const end = endIso && !isEmpty1cDate(endIso) ? new Date(endIso) : now;
  if (Number.isNaN(end.getTime())) return null;

  const startDay = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const endDay = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  const diffDays = Math.floor((endDay - startDay) / 86_400_000);
  return Math.max(1, diffDays);
}

export function mapSexToGe(sex1c: string | null | undefined): PatientSexGe {
  const s = (sex1c ?? "").trim().toLowerCase();
  if (s === "мужской" || s === "მამრობითი" || s === "მ" || s === "m") return "მ";
  if (s === "женский" || s === "მდედრობითი" || s === "ჟ" || s === "ქ" || s === "f") return "ჟ";
  return "";
}

const OUTCOME_MAP_GE: Record<string, string> = {
  Улучшение: "გაუმჯობესება",
  Выздоровление: "გამოჯანმრთელება",
  БезПеремен: "უცვლელი",
  "Без перемен": "უცვლელი",
  Ухудшение: "გაუარესება",
  Умер: "გარდაცვალება",
  Смерть: "გარდაცვალება",
  Летальный: "გარდაცვალება",
  Переведен: "გადაყვანილია",
  ПереведенВДругойСтационар: "გადაყვანილია სხვა სტაციონარში",
};

export function mapOutcomeToGe(rawOutcome: string | null | undefined): string {
  const trimmed = (rawOutcome ?? "").trim();
  if (!trimmed) return "";
  return OUTCOME_MAP_GE[trimmed] ?? trimmed;
}
