import {
  EMPTY_GUID,
  LAB_SYSTEM_USER_ID,
  formatDateGe,
  formatTimeGe,
  isEmpty1cDate,
  type DocumentCategoryGe,
  type WardLabBadgeSummary,
  type WardNewDocsSummary,
  type WardSurgicalPhase,
} from "@1c-to-1r/shared";
import {
  normalizeTemplateName,
  type TemplateCategoryRegistry,
} from "../config/templateCategoryRegistry.ts";
import { isServiceOrderTemplate } from "./documentServices.ts";
import { isWardLabDocRow } from "./wardLabSignals.ts";

export {
  buildWardLabSummary,
  emptyWardLabSummary,
  isWardLabDocRow,
  selectEpisodeRecentLabDocs,
} from "./wardLabSignals.ts";

export const PREOP_DOC_RE = /წინასაოპერაციო|წინსაოპერაციო|ოპერაციისთვის მომზადების/i;
export const OPERATION_PROTOCOL_PRIMARY_RE =
  /ოპერაციის ოქმი|კატლაბ|კათ\.?\s*ლაბ|ჩარევის ოქმი|აბლაციის ოქმი|დეფიბრილატორის იმპლანტაცი|კათეტერის იმპლანტაცია/i;
export const OPERATION_PROTOCOL_ANESTHESIA_RE =
  /ანესთეზიის ოქმი|გაუტკივარების ოქმი|ვენური ანესთეზია/i;
const EXCLUDED_OP_TEMPLATE_RE = /საოპერაციო ბრიგადა/i;

export const DISCHARGE_PREP_DOC_RE =
  /(?:ფორმა\s*(?:N\s*)?IV[–-]100|ფორმა\s*100|გაწერის ეპიკრიზი|რეკომენდაციები გაწერისას)/i;
export const DISCHARGE_PREP_EXCLUDE_RE =
  /\bER\b|გადაყვანის|ეტაპური|წინასაოპერაციო|სიკვდილის|გარდაცვალების/i;

const ALWAYS_HIDDEN_TPL_RE = /^(?:სატესტოო|სატესტო|სატესტო არითმოლოგია)$/i;
const EXPLICIT_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const TBILISI_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tbilisi",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export interface RawWardEnrichedDocRow {
  Ref_Key: string;
  Date: string;
  DataVersion?: string;
  Posted?: boolean;
  МедицинскаяКарта_Key: string;
  ШаблонМедицинскогоДокумента_Key: string;
  CDAДокумент_Key: string;
  бит_Автор_Key?: string;
  Ответственный_Key?: string;
  DeletionMark?: boolean;
}

export interface WardCardSignals {
  attendingDocAuthor: string;
  surgicalPhase: WardSurgicalPhase;
  hasPreOpSignal: boolean;
  lastOperationDate: string | null;
  lastOperationDateFormatted: string;
  lastOperationTemplate: string;
  lastOperationPosted: boolean;
  postOpDays: number | null;
  operationCount: number;
  hasDischargePrepDoc: boolean;
  dischargePrepDocName: string;
  dischargePrepDocDateFormatted: string;
  dischargePrepDocTimeFormatted: string;
  docSummary: WardNewDocsSummary;
  labSummary: WardLabBadgeSummary;
}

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
  return Date.parse(`${s}+04:00`);
}

function dayKeyToUtcMs(dayKey: string): number {
  const m = dayKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return Number.NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function diffTbilisiCalendarDays(fromIso: string, now: Date): number {
  const fromUtc = dayKeyToUtcMs(tbilisiDayKey(fromIso));
  const toUtc = dayKeyToUtcMs(tbilisiDayKey(now));
  if (!Number.isFinite(fromUtc) || !Number.isFinite(toUtc)) return Number.NaN;
  return Math.floor((toUtc - fromUtc) / DAY_MS);
}

/**
 * Returns a compact distinct bed suffix (e.g. `"2"` for `roomName="პალატა 12"`, `bedName="საწოლი 2"` or `"12/2"`),
 * or `""` when bedName is empty or redundant with roomName.
 */
export function formatBedDisplay(roomName: string, bedName: string): string {
  const rawBed = (bedName ?? "").replace(/\s+/g, " ").trim();
  if (!rawBed) return "";
  const rawRoom = (roomName ?? "").replace(/\s+/g, " ").trim();
  if (rawRoom && rawBed.toLowerCase() === rawRoom.toLowerCase()) return "";

  const roomNumMatch = rawRoom.match(/(\d+)/);
  const roomNum = roomNumMatch?.[1] ? String(Number(roomNumMatch[1])) : "";

  let cleaned = rawBed;
  if (rawRoom && cleaned.toLowerCase().startsWith(rawRoom.toLowerCase())) {
    cleaned = cleaned.slice(rawRoom.length).replace(/^[\s\-–/:.,]+/, "").trim();
  }
  if (!cleaned) return "";

  const bedRoomMatch = cleaned.match(/^(?:პალატა|ბლოკი|палата)\s*0*(\d+)$/i);
  if (bedRoomMatch?.[1] && roomNum && String(Number(bedRoomMatch[1])) === roomNum) return "";

  const explicitBed = cleaned.match(/(?:საწოლი|койка|bed)\s*[№#-]?\s*([A-Za-zა-ჰ0-9]+)$/i);
  if (explicitBed?.[1]) return explicitBed[1];

  if (roomNum) {
    const slashRe = new RegExp(`^0*${roomNum}\\s*[/\\-–:]\\s*([A-Za-zა-ჰ0-9]+)$`, "i");
    const m = cleaned.match(slashRe);
    if (m?.[1]) return m[1];
    if (/^\d+$/.test(cleaned) && String(Number(cleaned)) === roomNum) return "";
  }

  return cleaned.slice(0, 16);
}

export function emptyWardDocSummary(): WardNewDocsSummary {
  return {
    new24hCount: 0,
    todayCount: 0,
    latestDocId: null,
    latestTemplateName: "",
    latestCategory: "",
    latestDate: null,
    latestDateFormatted: "",
    latestTimeFormatted: "",
    latestAuthorName: "",
    latestPosted: false,
  };
}

function cleanUserName(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  if (!s || s === "<Не указан>" || s === "<არ არის მითითებული>") return "";
  return s;
}

function resolveDocAuthor(
  doc: RawWardEnrichedDocRow,
  usersById: Map<string, string>,
  employeesById: Map<string, string>
): string {
  for (const key of [doc.бит_Автор_Key, doc.Ответственный_Key]) {
    if (!key || key === EMPTY_GUID || key === LAB_SYSTEM_USER_ID) continue;
    const name = cleanUserName(usersById.get(key)) || cleanUserName(employeesById.get(key));
    if (name) return name;
  }
  return "";
}

function attendingDocRank(tplName: string): number {
  if (/მკურნალი ექიმის ჩანაწერი/i.test(tplName)) return 4;
  if (OPERATION_PROTOCOL_PRIMARY_RE.test(tplName) && !PREOP_DOC_RE.test(tplName)) return 3;
  if (/წინასაოპერაციო ეპიკრიზი/i.test(tplName)) return 2;
  if (/დღიური/i.test(tplName)) return 1;
  return 0;
}

/**
 * Pure clinical signal aggregator for one open inpatient episode (strictly episode-scoped).
 */
export function buildWardCardSignals(params: {
  episodeId: string;
  isPreOpRoom: boolean;
  docs: RawWardEnrichedDocRow[];
  labSummary: WardLabBadgeSummary;
  templatesById: Map<string, string>;
  usersById: Map<string, string>;
  employeesById: Map<string, string>;
  templateCategories?: TemplateCategoryRegistry;
  now: Date;
}): WardCardSignals {
  const {
    isPreOpRoom, docs, labSummary, templatesById, usersById, employeesById, templateCategories, now,
  } = params;

  const nowMs = now.getTime();
  const todayTbilisi = tbilisiDayKey(now);

  const primaryOps: Array<{ doc: RawWardEnrichedDocRow; tpl: string; day: string }> = [];
  const anesthesiaOps: Array<{ doc: RawWardEnrichedDocRow; tpl: string; day: string }> = [];
  let newestPreOpDate: string | null = null;
  let bestDischarge: { doc: RawWardEnrichedDocRow; tpl: string } | null = null;
  const clinicalDocs: Array<{
    doc: RawWardEnrichedDocRow;
    tpl: string;
    category: DocumentCategoryGe | "";
  }> = [];
  let bestAttending: { rank: number; date: string; name: string } | null = null;

  for (const doc of docs) {
    if (doc.DeletionMark) continue;
    const rawTpl = normalizeTemplateName(templatesById.get(doc.ШаблонМедицинскогоДокумента_Key));
    const isLab = isWardLabDocRow(doc, templatesById, templateCategories);

    let isHidden = ALWAYS_HIDDEN_TPL_RE.test(rawTpl);
    let category: DocumentCategoryGe | "" = "";
    if (templateCategories) {
      const cls = templateCategories.classify(rawTpl, isLab);
      if (cls.hidden) isHidden = true;
      else category = cls.category;
    }
    if (isHidden) continue;

    const docDay = tbilisiDayKey(doc.Date);
    const docMs = parse1cTbilisiMs(doc.Date);

    if (PREOP_DOC_RE.test(rawTpl) && (!newestPreOpDate || (doc.Date ?? "") > newestPreOpDate)) {
      newestPreOpDate = doc.Date;
    }

    if (
      !PREOP_DOC_RE.test(rawTpl) &&
      !EXCLUDED_OP_TEMPLATE_RE.test(rawTpl) &&
      docDay &&
      (doc.Posted || docDay <= todayTbilisi)
    ) {
      if (OPERATION_PROTOCOL_PRIMARY_RE.test(rawTpl)) {
        primaryOps.push({ doc, tpl: rawTpl, day: docDay });
      } else if (OPERATION_PROTOCOL_ANESTHESIA_RE.test(rawTpl)) {
        anesthesiaOps.push({ doc, tpl: rawTpl, day: docDay });
      }
    }

    if (
      DISCHARGE_PREP_DOC_RE.test(rawTpl) &&
      !DISCHARGE_PREP_EXCLUDE_RE.test(rawTpl) &&
      Number.isFinite(docMs) &&
      nowMs - docMs <= 36 * HOUR_MS &&
      docMs <= nowMs + 6 * HOUR_MS
    ) {
      if (!bestDischarge || (doc.Date ?? "") > (bestDischarge.doc.Date ?? "")) {
        bestDischarge = { doc, tpl: rawTpl };
      }
    }

    const hasCda = Boolean(doc.CDAДокумент_Key) && doc.CDAДокумент_Key !== EMPTY_GUID;
    const isUntemplatedNonCda =
      !hasCda &&
      (!doc.ШаблонМедицинскогоДокумента_Key || doc.ШаблонМедицинскогоДокумента_Key === EMPTY_GUID);

    if (!isLab && !isServiceOrderTemplate(rawTpl) && !isUntemplatedNonCda) {
      clinicalDocs.push({ doc, tpl: rawTpl, category });

      const attRank = attendingDocRank(rawTpl);
      if (attRank > 0) {
        const authorName = resolveDocAuthor(doc, usersById, employeesById);
        if (
          authorName &&
          (!bestAttending ||
            attRank > bestAttending.rank ||
            (attRank === bestAttending.rank && (doc.Date ?? "") > bestAttending.date))
        ) {
          bestAttending = { rank: attRank, date: doc.Date ?? "", name: authorName };
        }
      }
    }
  }

  const primaryDays = new Set(primaryOps.map(o => o.day));
  const effectiveOps = [
    ...primaryOps.map(o => ({ ...o, isPrimary: true })),
    ...anesthesiaOps.filter(o => !primaryDays.has(o.day)).map(o => ({ ...o, isPrimary: false })),
  ].sort((a, b) => {
    const cmp = (b.doc.Date ?? "").localeCompare(a.doc.Date ?? "");
    if (cmp !== 0) return cmp;
    return a.isPrimary === b.isPrimary ? 0 : a.isPrimary ? -1 : 1;
  });

  const lastOp = effectiveOps[0] ?? null;
  const lastOperationDate = lastOp?.doc.Date ?? null;
  const rawPod = lastOperationDate ? diffTbilisiCalendarDays(lastOperationDate, now) : Number.NaN;
  const postOpDays = Number.isFinite(rawPod) ? Math.max(0, rawPod) : null;
  const preOpDocNewerThanLastOp = Boolean(
    newestPreOpDate && (!lastOperationDate || newestPreOpDate > lastOperationDate)
  );
  const hasPreOpSignal = isPreOpRoom || preOpDocNewerThanLastOp;
  const surgicalPhase: WardSurgicalPhase = lastOperationDate
    ? "post-op"
    : hasPreOpSignal
      ? "pre-op"
      : "unknown";

  clinicalDocs.sort((a, b) => (b.doc.Date ?? "").localeCompare(a.doc.Date ?? ""));
  let new24hCount = 0;
  let todayCount = 0;
  for (const c of clinicalDocs) {
    const ms = parse1cTbilisiMs(c.doc.Date);
    if (Number.isFinite(ms) && nowMs - ms <= 24 * HOUR_MS && ms <= nowMs + 6 * HOUR_MS) {
      new24hCount++;
    }
    if (tbilisiDayKey(c.doc.Date) === todayTbilisi) todayCount++;
  }
  const latestClin = clinicalDocs[0];
  const docSummary: WardNewDocsSummary = latestClin
    ? {
        new24hCount,
        todayCount,
        latestDocId: latestClin.doc.Ref_Key,
        latestTemplateName: latestClin.tpl || "უსათაურო დოკუმენტი",
        latestCategory: latestClin.category,
        latestDate: latestClin.doc.Date,
        latestDateFormatted: formatDateGe(latestClin.doc.Date),
        latestTimeFormatted: formatTimeGe(latestClin.doc.Date),
        latestAuthorName: resolveDocAuthor(latestClin.doc, usersById, employeesById),
        latestPosted: Boolean(latestClin.doc.Posted),
      }
    : emptyWardDocSummary();

  return {
    attendingDocAuthor: bestAttending?.name ?? "",
    surgicalPhase,
    hasPreOpSignal,
    lastOperationDate,
    lastOperationDateFormatted: formatDateGe(lastOperationDate),
    lastOperationTemplate: lastOp?.tpl ?? "",
    lastOperationPosted: Boolean(lastOp?.doc.Posted),
    postOpDays,
    operationCount: effectiveOps.length,
    hasDischargePrepDoc: Boolean(bestDischarge),
    dischargePrepDocName: bestDischarge?.tpl ?? "",
    dischargePrepDocDateFormatted: bestDischarge ? formatDateGe(bestDischarge.doc.Date) : "",
    dischargePrepDocTimeFormatted: bestDischarge ? formatTimeGe(bestDischarge.doc.Date) : "",
    docSummary,
    labSummary,
  };
}
