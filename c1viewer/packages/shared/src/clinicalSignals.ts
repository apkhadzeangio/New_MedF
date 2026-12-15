import { isEmpty1cDate } from "./dateFormat.ts";
import type { DocumentCategoryGe } from "./types.ts";

export const PREOP_DOC_RE = /წინასაოპერაციო|წინსაოპერაციო|ოპერაციისთვის მომზადების/i;
export const OPERATION_PROTOCOL_PRIMARY_RE =
  /ოპერაციის ოქმი|კატლაბ|კათ\.?\s*ლაბ|ჩარევის ოქმი|აბლაციის ოქმი|დეფიბრილატორის იმპლანტაცი|კათეტერის იმპლანტაცია/i;
export const OPERATION_PROTOCOL_ANESTHESIA_RE =
  /ანესთეზიის ოქმი|გაუტკივარების ოქმი|ვენური ანესთეზია/i;
export const EXCLUDED_OP_TEMPLATE_RE = /საოპერაციო ბრიგადა/i;

export type OperationTemplateClass = "primary-op" | "anesthesia-op" | "pre-op" | "none";

/**
 * Classifies a 1C medical document template name so pre-op assessment sheets
 * inside `"ოპერაცია და ანესთეზია"` and `"საოპერაციო ბრიგადა"` never masquerade
 * as performed operations across Ward, BFF summary, and Patient Overview.
 */
export function classifyOperationTemplate(templateName: string): OperationTemplateClass {
  const tpl = (templateName ?? "").trim();
  if (!tpl) return "none";
  if (PREOP_DOC_RE.test(tpl)) return "pre-op";
  if (EXCLUDED_OP_TEMPLATE_RE.test(tpl)) return "none";
  if (OPERATION_PROTOCOL_PRIMARY_RE.test(tpl)) return "primary-op";
  if (OPERATION_PROTOCOL_ANESTHESIA_RE.test(tpl)) return "anesthesia-op";
  return "none";
}

/**
 * Vascular-surgery priority ordering for collapsed-by-default grouped documents.
 */
export const GROUPED_DOCUMENT_CATEGORY_ORDER: readonly DocumentCategoryGe[] = [
  "ოპერაცია და ანესთეზია",
  "კვლევა",
  "ეპიკრიზი და გაწერა",
  "ექიმის ჩანაწერი",
  "კონსულტაცია",
  "პროცედურა",
  "დანიშნულება",
  "ლაბორატორია",
  "სხვა",
] as const;

const EXPLICIT_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const DAY_MS = 86_400_000;

const TBILISI_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tbilisi",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Returns `YYYY-MM-DD` in `Asia/Tbilisi` timezone so POD 0 / `isToday` never drift
 * between `00:00`–`04:00` Tbilisi time on UTC servers.
 */
export function tbilisiDayKey(dateOrIso: Date | string): string {
  if (dateOrIso instanceof Date) {
    return Number.isNaN(dateOrIso.getTime()) ? "" : TBILISI_DAY_FMT.format(dateOrIso);
  }
  const s = (dateOrIso ?? "").trim();
  if (!s || isEmpty1cDate(s)) return "";
  if (EXPLICIT_TZ_RE.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? "" : TBILISI_DAY_FMT.format(d);
  }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m?.[1] ?? "";
}

/**
 * Parses a 1C timestamp into epoch ms, interpreting naive 1C timestamps as `Asia/Tbilisi` (+04:00).
 */
export function parse1cTbilisiMs(iso: string | null | undefined): number {
  const s = (iso ?? "").trim();
  if (!s || isEmpty1cDate(s)) return Number.NaN;
  if (EXPLICIT_TZ_RE.test(s)) return Date.parse(s);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(s)) {
    return Date.parse(`${s}+04:00`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return Date.parse(`${s}T00:00:00+04:00`);
  }
  return Date.parse(s);
}

/**
 * Calendar-day difference in `Asia/Tbilisi` timezone (`0` = same calendar day).
 */
export function diffTbilisiCalendarDays(fromIso: string, now: Date): number | null {
  const fromDay = tbilisiDayKey(fromIso);
  const toDay = tbilisiDayKey(now);
  if (!fromDay || !toDay) return null;
  const fromUtc = Date.parse(`${fromDay}T00:00:00Z`);
  const toUtc = Date.parse(`${toDay}T00:00:00Z`);
  if (Number.isNaN(fromUtc) || Number.isNaN(toUtc)) return null;
  return Math.round((toUtc - fromUtc) / DAY_MS);
}
