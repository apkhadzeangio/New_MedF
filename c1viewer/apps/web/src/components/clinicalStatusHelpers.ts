import type {
  ClinicalServiceOrderItem,
  DischargeEhrStatus,
  MedicalDocumentItem,
  MedicationOrderItem,
  PrintTemplateSummary,
  WardMovementListItem,
} from "@1c-to-1r/shared";
import { isAuthErrorMessage } from "./freshness.ts";
import { findLatestDocForTemplate, isPrintableStudyDoc } from "./print/printMappers.ts";

export type ClinicalOrdersFilter = "all" | "pending" | "cito" | "done";

export interface EhrBadgeSummary {
  label: string;
  tone: "ok" | "warn" | "danger" | "muted";
  title?: string;
}

export interface DischargeBadgeSummary {
  label: string;
  tone: "ok" | "warn" | "muted";
}

export function batchTemplateKey(slug: string): string {
  return `tpl:${slug}`;
}

export function batchStudyKey(docId: string): string {
  return `study:${docId}`;
}

export function filterClinicalOrders(
  orders: readonly ClinicalServiceOrderItem[],
  filter: ClinicalOrdersFilter
): ClinicalServiceOrderItem[] {
  if (filter === "all") return [...orders];
  if (filter === "pending") {
    return orders.filter(o => o.statusCode === "pending" || o.statusCode === "in_progress");
  }
  if (filter === "cito") {
    return orders.filter(o => o.cito);
  }
  return orders.filter(o => o.statusCode === "done");
}

export function filterMedications(
  meds: readonly MedicationOrderItem[],
  onlyActive: boolean
): MedicationOrderItem[] {
  return onlyActive ? meds.filter(m => m.isActive) : [...meds];
}

export function summarizeEhrBadge(dischargeEhr: DischargeEhrStatus): EhrBadgeSummary {
  switch (dischargeEhr.ehrState) {
    case "sent": {
      const parts = [
        dischargeEhr.ehrId ? `EHR ID: ${dischargeEhr.ehrId}` : "",
        dischargeEhr.ehrSentAtFormatted ? `გაგზავნილია: ${dischargeEhr.ehrSentAtFormatted}` : "",
        dischargeEhr.form066StatusName,
      ].filter(Boolean);
      return {
        label: "EHR გაგზავნილია",
        tone: "ok",
        title: parts.join(" · ") || "ფორმა 066 გაგზავნილია EHR-ში",
      };
    }
    case "error":
      return {
        label: "EHR შეცდომა",
        tone: "danger",
        title: dischargeEhr.ehrErrorText?.trim() || "EHR-ში გაგზავნის შეცდომა",
      };
    case "not_sent": {
      const parts = [dischargeEhr.form066StatusName, dischargeEhr.form066DateFormatted].filter(Boolean);
      return {
        label: "066 არ გაგზავნილა",
        tone: "warn",
        title: parts.join(" · ") || "ფორმა 066 შექმნილია, მაგრამ EHR-ში არ გაგზავნილა",
      };
    }
    case "no_form066":
    default:
      return {
        label: "066 არ არის",
        tone: "muted",
        title: "ფორმა 066 ჯერ არ არის შექმნილი",
      };
  }
}

export function summarizeDischargeBadge(dischargeEhr: DischargeEhrStatus): DischargeBadgeSummary {
  if (dischargeEhr.dischargeLocked) {
    return { label: "გაწერა დაბლოკილია", tone: "warn" };
  }
  if (dischargeEhr.dischargePosted) {
    return { label: "გაწერილია", tone: "ok" };
  }
  if (dischargeEhr.dischargeExists) {
    return { label: "გაწერის დრაფტი", tone: "warn" };
  }
  return { label: "სტაციონარში", tone: "muted" };
}

export function buildDefaultBatchSelection(
  templates: readonly PrintTemplateSummary[],
  allDocs: readonly MedicalDocumentItem[],
  hasLabs: boolean
): Set<string> {
  const keys = new Set<string>(["title-sheet"]);
  for (const tpl of templates) {
    if (findLatestDocForTemplate(allDocs, tpl.templateId, tpl.title, tpl.slug)) {
      keys.add(batchTemplateKey(tpl.slug));
    }
  }
  if (hasLabs) {
    keys.add("labs");
  }
  for (const doc of allDocs) {
    if (isPrintableStudyDoc(doc)) {
      keys.add(batchStudyKey(doc.id));
    }
  }
  return keys;
}

export function formatMicroSv(value: number | null | undefined, fallbackRaw = ""): string {
  if (value != null && Number.isFinite(value)) {
    const rounded = Math.round(value * 100) / 100;
    return `${rounded} მკზვ`;
  }
  return fallbackRaw.trim() || "—";
}

export function filterWardMovements(
  items: readonly WardMovementListItem[],
  query: string
): WardMovementListItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    item =>
      item.fullName.toLowerCase().includes(q) ||
      item.episodeNumber.toLowerCase().includes(q) ||
      item.destinationDepartmentName.toLowerCase().includes(q) ||
      item.movementLabelGe.toLowerCase().includes(q)
  );
}

export interface BatchPrintReadinessInput {
  selectedKeys: ReadonlySet<string>;
  userTouched: boolean;
  templatesLoading: boolean;
  templatesError: string | null;
  templatesErrorStatus: number | null;
  docsLoading: boolean;
  docsError: string | null;
  docsErrorStatus: number | null;
  titleSheetLoading: boolean;
  titleSheetHasData: boolean;
  titleSheetError: string | null;
  titleSheetErrorStatus: number | null;
  labsLoading: boolean;
  labsError: string | null;
  labsErrorStatus: number | null;
  selectedTemplateSlugs: readonly string[];
  selectedTemplateMatchedDocIds: Readonly<Record<string, string | null>>;
  selectedStudyIds: readonly string[];
  layoutLoadedSlugs: Readonly<Record<string, unknown>>;
  layoutErrors: Readonly<Record<string, string>>;
  layoutErrorStatuses: Readonly<Record<string, number | null>>;
  docLoadedIds: Readonly<Record<string, unknown>>;
  docErrors: Readonly<Record<string, string>>;
  docErrorStatuses: Readonly<Record<string, number | null>>;
}

export interface BatchPrintReadinessResult {
  any401: boolean;
  authReason: string | null;
  pendingCount: number;
  selectedErrorCount: number;
  isReady: boolean;
}

function isAuthFailure(err: string | null | undefined, status: number | null | undefined): boolean {
  return status === 401 || isAuthErrorMessage(err);
}

export function computeBatchPrintReadiness(input: BatchPrintReadinessInput): BatchPrintReadinessResult {
  const {
    selectedKeys, userTouched, templatesLoading, templatesError, templatesErrorStatus,
    docsLoading, docsError, docsErrorStatus, titleSheetLoading, titleSheetHasData,
    titleSheetError, titleSheetErrorStatus, labsLoading, labsError, labsErrorStatus,
    selectedTemplateSlugs, selectedTemplateMatchedDocIds, selectedStudyIds,
    layoutLoadedSlugs, layoutErrors, layoutErrorStatuses, docLoadedIds, docErrors, docErrorStatuses,
  } = input;

  let any401 = false;
  let authReason: string | null = null;
  const checkAuth = (err: string | null | undefined, status: number | null | undefined) => {
    if (isAuthFailure(err, status)) {
      any401 = true;
      if (!authReason && err) authReason = err;
    }
  };

  checkAuth(titleSheetError, titleSheetErrorStatus);
  checkAuth(templatesError, templatesErrorStatus);
  checkAuth(docsError, docsErrorStatus);
  checkAuth(labsError, labsErrorStatus);

  let selectedErrorCount = (templatesError ? 1 : 0) + (docsError ? 1 : 0);
  if (selectedKeys.has("title-sheet") && (titleSheetError || (!titleSheetLoading && !titleSheetHasData))) {
    selectedErrorCount++;
  }
  if (selectedKeys.has("labs") && labsError) {
    selectedErrorCount++;
  }

  const needsTitleSheet =
    selectedKeys.has("title-sheet") || selectedTemplateSlugs.length > 0 || selectedKeys.has("labs");
  const needsLabs = selectedKeys.has("labs") || !userTouched;

  let pendingCount = 0;
  if (needsTitleSheet && titleSheetLoading) pendingCount++;
  if (needsLabs && labsLoading) pendingCount++;

  for (const slug of selectedTemplateSlugs) {
    const lErr = layoutErrors[slug];
    const matchedId = selectedTemplateMatchedDocIds[slug] ?? null;
    const dErr = matchedId ? docErrors[matchedId] : undefined;
    checkAuth(lErr, layoutErrorStatuses[slug]);
    if (matchedId) checkAuth(dErr, docErrorStatuses[matchedId]);

    if (lErr || dErr) {
      selectedErrorCount++;
    } else if (!layoutLoadedSlugs[slug] || Boolean(matchedId && !docLoadedIds[matchedId])) {
      pendingCount++;
    }
  }

  for (const docId of selectedStudyIds) {
    const dErr = docErrors[docId];
    checkAuth(dErr, docErrorStatuses[docId]);
    if (dErr) {
      selectedErrorCount++;
    } else if (!docLoadedIds[docId]) {
      pendingCount++;
    }
  }

  const isReady =
    selectedKeys.size > 0 &&
    !any401 &&
    !templatesLoading &&
    !docsLoading &&
    !templatesError &&
    !docsError &&
    selectedErrorCount === 0 &&
    pendingCount === 0 &&
    !(needsLabs && labsLoading) &&
    !(needsTitleSheet && titleSheetLoading);

  return { any401, authReason, pendingCount, selectedErrorCount, isReady };
}

