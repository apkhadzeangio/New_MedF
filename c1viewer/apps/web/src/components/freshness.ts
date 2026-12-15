import { ApiError } from "../api/client.ts";

const AUTH_ERROR_RE = /1C-ში შესვლა|HTTP 401/i;
const TBILISI_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tbilisi", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function parseIso(iso?: string | null): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getTbilisiParts(date: Date) {
  const parts = TBILISI_PARTS.formatToParts(date);
  const pick = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value ?? "";
  const h = pick("hour");
  return { day: pick("day"), month: pick("month"), year: pick("year"), hour: h === "24" ? "00" : h, minute: pick("minute") };
}

export function formatTbilisiDateTime(iso: string): string {
  const d = parseIso(iso);
  if (!d) return "";
  const p = getTbilisiParts(d);
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
}

export function formatTbilisiCompactTime(iso: string, now: Date = new Date()): string {
  const d = parseIso(iso);
  if (!d) return "";
  const p = getTbilisiParts(d);
  const n = getTbilisiParts(now);
  return p.year === n.year && p.month === n.month && p.day === n.day
    ? `${p.hour}:${p.minute}`
    : `${p.day}.${p.month} ${p.hour}:${p.minute}`;
}

export function isAuthErrorMessage(err: unknown): boolean {
  if (err instanceof ApiError) return err.isAuthError;
  if (err instanceof Error) return AUTH_ERROR_RE.test(err.message);
  return typeof err === "string" && AUTH_ERROR_RE.test(err);
}

export function buildC1LoginHref(pathname: string, search = ""): string | null {
  if (pathname !== "/1c" && !pathname.startsWith("/1c/")) return null;
  const dirSegments = pathname.slice(0, pathname.lastIndexOf("/") + 1).split("/").filter(Boolean);
  return `${"../".repeat(dirSegments.length)}1c-login/?next=${encodeURIComponent(pathname + search)}`;
}

export type WardFreshnessState = "loading" | "refreshing" | "expired" | "stale" | "live" | "cached";

export interface WardFreshnessInput {
  fetchedAt?: string | null;
  fromCache?: boolean;
  loading?: boolean;
  refreshing?: boolean;
  error?: string | null;
  isAuthExpired?: boolean;
  now?: Date;
}

export interface WardFreshnessResult {
  state: WardFreshnessState;
  label: string;
  title: string;
  ageMinutes: number;
}

export function computeWardFreshness(input: WardFreshnessInput): WardFreshnessResult {
  const now = input.now ?? new Date();
  const parsed = parseIso(input.fetchedAt);
  const rawMinutes = parsed ? Math.max(0, (now.getTime() - parsed.getTime()) / 60_000) : 0;
  const ageMinutes = Math.floor(rawMinutes);
  const compact = parsed ? formatTbilisiCompactTime(input.fetchedAt!, now) : "";
  const full = parsed ? formatTbilisiDateTime(input.fetchedAt!) : "";

  if (input.isAuthExpired || isAuthErrorMessage(input.error)) {
    return { state: "expired", label: compact ? `სესია ამოიწურა · ${compact}` : "სესია ამოიწურა", title: full ? `1C-ის სესია ამოიწურა · ბოლო სია: ${full}` : "1C-ის სესია ამოიწურა", ageMinutes };
  }
  if (input.loading && !parsed) {
    return { state: "loading", label: "იტვირთება…", title: "განყოფილების სია იტვირთება 1C-დან", ageMinutes: 0 };
  }
  if (input.refreshing) {
    return { state: "refreshing", label: compact ? `განახლება… · ${compact}` : "განახლება…", title: full ? `სია ახლდება 1C-დან · ბოლო: ${full}` : "სია ახლდება 1C-დან", ageMinutes };
  }
  if (input.error || (parsed && rawMinutes > 2)) {
    const title = full
      ? input.error ? `ბოლო სია: ${full} (${input.error})` : `მონაცემები მოძველებულია · ბოლო განახლება: ${full}`
      : input.error || "მონაცემები მოძველებულია";
    return { state: "stale", label: compact ? `მოძველებული · ${compact}` : "მოძველებული", title, ageMinutes };
  }
  if (input.fromCache) {
    return { state: "cached", label: compact ? `განახლდა · ${compact}` : "კეშიდან", title: full ? `კეშირებული სია · ${full}` : "კეშირებული სია", ageMinutes };
  }
  return { state: "live", label: compact ? `1C-დან · ${compact}` : "1C-დან", title: full ? `პირდაპირ 1C-დან · ${full}` : "პირდაპირ 1C-დან", ageMinutes };
}

export function computePanelFreshness(fetchedAt?: string, now: Date = new Date()): { text: string; title: string; isStale: boolean } {
  const parsed = parseIso(fetchedAt);
  if (!parsed || !fetchedAt) return { text: "", title: "", isStale: false };
  const compact = formatTbilisiCompactTime(fetchedAt, now);
  const full = formatTbilisiDateTime(fetchedAt);
  const rawMinutes = Math.max(0, (now.getTime() - parsed.getTime()) / 60_000);
  if (rawMinutes > 5) {
    const mins = Math.max(5, Math.floor(rawMinutes));
    return { text: `ჩაიტვირთა ${compact} (${mins} წთ წინ)`, title: `მონაცემები ჩაიტვირთა: ${full} (${mins} წთ წინ)`, isStale: true };
  }
  return { text: `1C-დან: ${compact}`, title: `მონაცემები 1C-დან: ${full}`, isStale: false };
}
