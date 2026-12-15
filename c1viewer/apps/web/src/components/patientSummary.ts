import {
  classifyOperationTemplate, diffTbilisiCalendarDays, GROUPED_DOCUMENT_CATEGORY_ORDER, tbilisiDayKey,
  type DocumentCategoryGe, type EpisodeSummary, type LabRowTrend, type MedicalDocumentItem,
} from "@1c-to-1r/shared";
import type { LabRow, LabView } from "./labPresentation.ts";

export interface OverviewOperationItem {
  doc: MedicalDocumentItem;
  kind: "primary-op" | "anesthesia-op";
  postOpDays: number | null;
}

export interface OverviewProceduresModel {
  operations: OverviewOperationItem[];
  procedures: MedicalDocumentItem[];
  preOpDoc: MedicalDocumentItem | null;
}

export interface DocumentCategoryGroup {
  category: DocumentCategoryGe;
  items: MedicalDocumentItem[];
}

export interface FormattedTrendSummary {
  deltaText: string;
  tagText: string;
  title: string;
}

const ACUTE_CODES = ["CRP", "WBC", "TROP", "NA+", "GLUC", "LAC", "D-DIMER", "FIBR"];
const ACUTE_NAME_PATTERNS: Array<{ rank: number; re: RegExp }> = [
  { rank: 0, re: /\bcrp\b|c-რეაქტ|ც-რეაქტ/i },
  { rank: 1, re: /\bwbc\b|ლეიკოციტ/i },
  { rank: 2, re: /trop|ტროპონინ/i },
  { rank: 3, re: /\bna\+?\b|ნატრიუმ/i },
  { rank: 4, re: /\bgluc|გლუკოზ/i },
  { rank: 5, re: /\blac\b|ლაქტატ/i },
  { rank: 6, re: /d-?dimer|დ-?დიმერ/i },
  { rank: 7, re: /fibr|ფიბრინოგენ/i },
];

function isFutureUnpostedDraft(doc: MedicalDocumentItem, todayKey: string): boolean {
  if (doc.posted || !todayKey) return false;
  const docDay = tbilisiDayKey(doc.date);
  return Boolean(docDay && docDay > todayKey);
}

export function extractOverviewProcedures(
  documents: MedicalDocumentItem[],
  activeEpisode?: EpisodeSummary | null,
  now: Date = new Date()
): OverviewProceduresModel {
  const todayKey = tbilisiDayKey(now);
  const canComputePod = activeEpisode?.isOpen === true;
  const candidates: Array<{ doc: MedicalDocumentItem; kind: "primary-op" | "anesthesia-op"; day: string }> = [];
  const primaryDays = new Set<string>();
  const procedures: MedicalDocumentItem[] = [];
  let preOpDoc: MedicalDocumentItem | null = null;

  for (const doc of documents) {
    if (isFutureUnpostedDraft(doc, todayKey)) continue;
    const cls = classifyOperationTemplate(doc.templateName);
    const day = tbilisiDayKey(doc.date);
    if (cls === "primary-op" || cls === "anesthesia-op") {
      candidates.push({ doc, kind: cls, day });
      if (cls === "primary-op" && day) primaryDays.add(day);
      continue;
    }
    if (cls === "pre-op" && !preOpDoc) { preOpDoc = doc; continue; }
    if (doc.category === "პროცედურა" && procedures.length < 3) procedures.push(doc);
  }

  const operations: OverviewOperationItem[] = [];
  for (const c of candidates) {
    if (c.kind === "anesthesia-op" && c.day && primaryDays.has(c.day)) continue;
    let postOpDays: number | null = null;
    if (canComputePod && c.day && todayKey && c.day <= todayKey) {
      const diff = diffTbilisiCalendarDays(c.doc.date, now);
      if (diff !== null && diff >= 0) postOpDays = diff;
    }
    operations.push({ doc: c.doc, kind: c.kind, postOpDays });
  }

  return { operations, procedures, preOpDoc: operations.length === 0 && procedures.length === 0 ? preOpDoc : null };
}

export function selectOverviewRecentDocs(documents: MedicalDocumentItem[], limit = 5): MedicalDocumentItem[] {
  const clinical = documents.filter(
    d => !d.isLab && !d.isOrder && d.category !== "ლაბორატორია" && d.category !== "დანიშნულება" && Boolean(d.templateName.trim())
  );
  if (clinical.length > 0) return clinical.slice(0, limit);
  return documents.filter(d => !d.isLab && d.category !== "ლაბორატორია").slice(0, Math.min(4, limit));
}

function acuteLabRank(row: LabRow): number {
  const codeIdx = ACUTE_CODES.indexOf((row.group.code ?? "").trim().toUpperCase());
  if (codeIdx !== -1) return codeIdx;
  for (const p of ACUTE_NAME_PATTERNS) {
    if (p.re.test(row.group.parameterName)) return p.rank;
  }
  return 999;
}

export function selectOverviewLabRows(model: LabView, maxRows = 12): { rows: LabRow[]; hiddenAbnormalCount: number } {
  const pinned = model.rows.filter(r => r.group.pinnedRank !== null);
  const pinnedKeys = new Set(pinned.map(r => r.group.rowKey));
  const extraAbnormal = model.recent
    .filter(r => !pinnedKeys.has(r.group.rowKey))
    .sort((a, b) => acuteLabRank(a) - acuteLabRank(b) || a.group.parameterName.localeCompare(b.group.parameterName, "ka"));

  if (pinned.length === 0 && extraAbnormal.length === 0) {
    return { rows: model.rows.slice(0, Math.min(6, maxRows)), hiddenAbnormalCount: 0 };
  }
  const shownExtra = extraAbnormal.slice(0, Math.max(0, maxRows - pinned.length));
  return { rows: [...pinned, ...shownExtra], hiddenAbnormalCount: Math.max(0, extraAbnormal.length - shownExtra.length) };
}

export function getSummaryCompleteRowKeys(model: LabView): Set<string> {
  const pinned = model.rows.filter(r => r.group.pinnedRank !== null);
  const complete = pinned.length > 0 ? pinned : model.rows.slice(0, 6);
  return new Set(complete.map(r => r.group.rowKey));
}

export function groupDocumentsByCategory(documents: MedicalDocumentItem[]): DocumentCategoryGroup[] {
  const buckets = new Map<DocumentCategoryGe, MedicalDocumentItem[]>();
  for (const doc of documents) {
    const list = buckets.get(doc.category);
    if (list) list.push(doc);
    else buckets.set(doc.category, [doc]);
  }
  const groups: DocumentCategoryGroup[] = [];
  for (const category of GROUPED_DOCUMENT_CATEGORY_ORDER) {
    const items = buckets.get(category);
    if (items?.length) groups.push({ category, items });
  }
  return groups;
}

export function pickDefaultLabRowKey(rows: LabRow[]): string | null {
  const hasNum = (r: LabRow) => r.group.numericPoints.length > 0;
  const pick =
    rows.find(r => r.abnormal && r.group.pinnedRank !== null && hasNum(r)) ??
    rows.find(r => r.abnormal && hasNum(r)) ??
    rows.find(r => r.group.pinnedRank !== null && hasNum(r)) ??
    rows[0];
  return pick?.group.rowKey ?? null;
}

export function formatTrendSummary(trend: LabRowTrend): FormattedTrendSummary {
  if (trend.suppressedReason === "none" && trend.direction && trend.deltaFormatted) {
    const arrow = trend.direction === "up" ? "↗" : trend.direction === "down" ? "↘" : "→";
    return { deltaText: `${arrow} ${trend.deltaFormatted}`, tagText: "", title: `ცვლილება წინა პასუხთან შედარებით: ${trend.deltaFormatted}` };
  }
  if (trend.suppressedReason === "analyzer-mismatch") {
    return { deltaText: "", tagText: "სხვადასხვა ანალიზატორი", title: "ABL90 vs ცენტრალური ლაბორატორია — პირდაპირი სხვაობა არ ითვლება" };
  }
  if (trend.suppressedReason === "cross-episode") {
    return { deltaText: "", tagText: "სხვა ისტ.", title: "წინა პასუხი სხვა ისტორიიდანაა — პირდაპირი სხვაობა არ ითვლება" };
  }
  if (trend.suppressedReason === "unit-mismatch") {
    return { deltaText: "", tagText: "სხვა ერთ.", title: "განსხვავებული საზომი ერთეული — პირდაპირი სხვაობა არ ითვლება" };
  }
  return { deltaText: "", tagText: "", title: "" };
}
