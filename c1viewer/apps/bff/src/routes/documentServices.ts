import {
  EMPTY_GUID,
  LAB_SYSTEM_USER_ID,
  cleanServiceNomenclatureName,
  formatDateGe,
  formatTimeGe,
  isEmpty1cDate,
  isTechnicalTemplateNomenclature,
  type DocumentDetailResponse,
  type ServiceOrderCounts,
  type ServiceOrderRowDetail,
  type ServiceOrderStatusCode,
  type ServiceOrderStatusLabelGe,
  type ServiceRowDetail,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import { normalizeTemplateName } from "../config/templateCategoryRegistry.ts";

export const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SERVICE_ORDER_TEMPLATES = new Set<string>([
  "მომსახურებების დანიშვნა",
  "1. მომსახურებების დანიშვნა",
  "დანიშნულების ფურცელი",
]);

export function isServiceOrderTemplate(templateName: string): boolean {
  return SERVICE_ORDER_TEMPLATES.has(normalizeTemplateName(templateName));
}

export interface RawAssignedServiceRow {
  LineNumber: string | number;
  Номенклатура_Key: string;
  УникальныйИдентификаторУслуги?: string;
  ЦИТО?: boolean;
  ЗапланированноеВремя?: string;
}

export interface RawExecutedServiceRow {
  LineNumber: string | number;
  ДатаВыполнения?: string;
  Номенклатура_Key: string;
  НоменклатураСоставаУслуги_Key?: string;
  УникальныйИдентификаторУслуги?: string;
}

export interface RawPerformerRow {
  LineNumber: string | number;
  Исполнитель_Key: string;
  ОтветственныйЗаНазначение?: boolean;
}

export interface RawServiceStatusRow {
  УникальныйИдентификаторУслуги: string;
  СтатусУслуги?: string;
  ДатаВыполнения?: string;
  Документ?: string;
  Документ_Type?: string;
  МедицинскаяКарта_Key?: string;
  Номенклатура_Key?: string;
}

export function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatOptionalDateTimeGe(iso: string | undefined): string {
  if (!iso || isEmpty1cDate(iso)) return "";
  const d = formatDateGe(iso);
  const t = formatTimeGe(iso);
  if (!t || t === "00:00") return d;
  return `${d} ${t}`.trim();
}

/**
 * §5 Lab classification rule:
 * Lab document = `CDAДокумент_Key` is empty AND (author/responsible is LIS system user OR has ПоказателиЗдоровья rows).
 */
export function isLabDocumentRow(
  row: {
    CDAДокумент_Key?: string;
    бит_Автор_Key?: string;
    Ответственный_Key?: string;
  },
  hasHealthIndicators = false
): boolean {
  const hasCda = Boolean(row.CDAДокумент_Key) && row.CDAДокумент_Key !== EMPTY_GUID;
  if (hasCda) return false;
  if (hasHealthIndicators) return true;
  return (
    row.бит_Автор_Key === LAB_SYSTEM_USER_ID ||
    row.Ответственный_Key === LAB_SYSTEM_USER_ID
  );
}

const SERVICE_STATUS_MAP: Record<
  string,
  { statusCode: ServiceOrderStatusCode; statusLabelGe: ServiceOrderStatusLabelGe }
> = {
  Выполнена: { statusCode: "done", statusLabelGe: "შესრულდა" },
  НаВыполнение: { statusCode: "pending", statusLabelGe: "ელოდება" },
  Отменена: { statusCode: "cancelled", statusLabelGe: "გაუქმდა" },
};

function map1cServiceStatus(rawStatus: string | undefined) {
  return (
    SERVICE_STATUS_MAP[(rawStatus ?? "").trim()] ?? {
      statusCode: "unknown" as const,
      statusLabelGe: "უცნობია" as const,
    }
  );
}

export function indexServiceStatusesByUid(
  rows: RawServiceStatusRow[]
): Map<string, RawServiceStatusRow> {
  const byUid = new Map<string, RawServiceStatusRow>();
  for (const r of rows) {
    const uid = (r.УникальныйИдентификаторУслуги ?? "").trim().toLowerCase();
    if (uid && uid !== EMPTY_GUID) byUid.set(uid, r);
  }
  return byUid;
}

/**
 * Builds `kind: "order"` ("დანიშნული მომსახურებები") strictly from `НазначенныеУслуги` + `InformationRegister_СтатусыУслуг`,
 * filtering out `"შაბლონების ნომენკლატურა"` and omitting `ВыполненныеУслуги` / `Исполнители`.
 */
export function buildServiceOrderView(params: {
  orderDocId: string;
  assigned: RawAssignedServiceRow[];
  statusByUid: Map<string, RawServiceStatusRow>;
  nomenclatureById: Map<string, string>;
}): { orderCounts: ServiceOrderCounts; orderRows: ServiceOrderRowDetail[] } {
  const { orderDocId, assigned, statusByUid, nomenclatureById } = params;
  const orderIdLower = orderDocId.trim().toLowerCase();
  const orderRows: ServiceOrderRowDetail[] = [];
  const orderCounts: ServiceOrderCounts = { total: 0, done: 0, pending: 0, cancelled: 0, unknown: 0 };

  for (const asg of assigned) {
    const rawNomName = nomenclatureById.get(asg.Номенклатура_Key) ?? "";
    if (isTechnicalTemplateNomenclature(asg.Номенклатура_Key, rawNomName)) continue;
    if ((!asg.Номенклатура_Key || asg.Номенклатура_Key === EMPTY_GUID) && !rawNomName) continue;

    const serviceName = cleanServiceNomenclatureName(rawNomName) || rawNomName || "მომსახურება";
    const uid = (asg.УникальныйИдентификаторУслуги ?? "").trim().toLowerCase();
    const st = uid && uid !== EMPTY_GUID ? statusByUid.get(uid) : undefined;
    const { statusCode, statusLabelGe } = map1cServiceStatus(st?.СтатусУслуги);

    orderCounts.total++;
    orderCounts[statusCode]++;

    const docType = (st?.Документ_Type ?? "").trim();
    const isMedDoc =
      docType === "StandardODATA.Document_МедицинскийДокумент" ||
      docType === "Document_МедицинскийДокумент";
    const resDocId = (st?.Документ ?? "").trim().toLowerCase();

    let resultDocumentId: string | null = null;
    let resultNoteGe = "";

    if (isMedDoc && resDocId && resDocId !== EMPTY_GUID && resDocId !== orderIdLower) {
      resultDocumentId = resDocId;
    } else if (
      (isMedDoc && resDocId === orderIdLower && statusCode === "done") ||
      (statusCode === "done" && (!isMedDoc || !resDocId || resDocId === EMPTY_GUID))
    ) {
      resultNoteGe = "შესრულდა, ოქმი 1C-ში არ ინახება";
    }

    orderRows.push({
      lineNumber: Number(asg.LineNumber) || orderRows.length + 1,
      uid,
      serviceId: asg.Номенклатура_Key ?? EMPTY_GUID,
      serviceName,
      cito: Boolean(asg.ЦИТО),
      statusCode,
      statusLabelGe,
      executedAtFormatted: formatOptionalDateTimeGe(st?.ДатаВыполнения),
      resultDocumentId,
      resultNoteGe,
    });
  }

  return { orderCounts, orderRows };
}

/**
 * Builds real executed service rows (`ВыполненныеУслуги`) for non-order documents
 * (e.g. untemplated consultations), strictly filtering out `"შაბლონების ნომენკლატურა"`.
 */
export function buildRealExecutedServiceRows(params: {
  executed: RawExecutedServiceRow[];
  performers: RawPerformerRow[];
  nomenclatureById: Map<string, string>;
  employeesById: Map<string, string>;
  usersById: Map<string, string>;
  fallbackAuthorName: string;
}): ServiceRowDetail[] {
  const { executed, performers, nomenclatureById, employeesById, usersById, fallbackAuthorName } = params;

  const performerNames: string[] = [];
  for (const p of performers) {
    if (!p.Исполнитель_Key || p.Исполнитель_Key === EMPTY_GUID) continue;
    const empName = employeesById.get(p.Исполнитель_Key) || usersById.get(p.Исполнитель_Key) || "";
    if (empName && empName !== "<Не указан>" && !performerNames.includes(empName)) {
      performerNames.push(empName);
    }
  }
  const performerJoined =
    performerNames.join(", ") || (fallbackAuthorName !== "—" ? fallbackAuthorName : "");

  const rows: ServiceRowDetail[] = [];
  for (const ex of executed) {
    const primaryName = ex.Номенклатура_Key ? nomenclatureById.get(ex.Номенклатура_Key) ?? "" : "";
    const subName = ex.НоменклатураСоставаУслуги_Key
      ? nomenclatureById.get(ex.НоменклатураСоставаУслуги_Key) ?? ""
      : "";

    if (
      isTechnicalTemplateNomenclature(ex.Номенклатура_Key, primaryName) ||
      (ex.НоменклатураСоставаУслуги_Key &&
        isTechnicalTemplateNomenclature(ex.НоменклатураСоставаУслуги_Key, subName) &&
        !primaryName)
    ) {
      continue;
    }

    const serviceId =
      ex.Номенклатура_Key && ex.Номенклатура_Key !== EMPTY_GUID
        ? ex.Номенклатура_Key
        : ex.НоменклатураСоставаУслуги_Key ?? EMPTY_GUID;
    const rawName = primaryName || subName;
    if (serviceId === EMPTY_GUID && !rawName) continue;

    rows.push({
      lineNumber: rows.length + 1,
      serviceId,
      serviceName: cleanServiceNomenclatureName(rawName) || rawName || "მომსახურება",
      cito: false,
      plannedAtFormatted: "",
      executedAtFormatted: formatOptionalDateTimeGe(ex.ДатаВыполнения),
      performerName: performerJoined,
    });
  }
  return rows;
}

/**
 * Resolves non-CDA, non-lab, non-prescription documents into `order`, `services`, or `empty`.
 */
export function resolveOrderOrFallbackDetail(params: {
  docId: string;
  date: string;
  dateFormatted: string;
  rawTemplateName: string;
  displayTemplateName: string;
  authorName: string;
  posted: boolean;
  note: string;
  assigned: RawAssignedServiceRow[];
  executed: RawExecutedServiceRow[];
  performers: RawPerformerRow[];
  statusByUid: Map<string, RawServiceStatusRow>;
  nomenclatureById: Map<string, string>;
  employeesById: Map<string, string>;
  usersById: Map<string, string>;
}): DocumentDetailResponse {
  const {
    docId, date, dateFormatted, rawTemplateName, displayTemplateName,
    authorName, posted, note, assigned, executed, performers,
    statusByUid, nomenclatureById, employeesById, usersById,
  } = params;

  const isOrderDoc = isServiceOrderTemplate(rawTemplateName);
  const { orderCounts, orderRows } = buildServiceOrderView({
    orderDocId: docId,
    assigned,
    statusByUid,
    nomenclatureById,
  });

  if (isOrderDoc || orderRows.length > 0) {
    return {
      id: docId, kind: "order", date, dateFormatted,
      templateName: "დანიშნული მომსახურებები",
      authorName, posted, note, orderCounts, orderRows,
    };
  }

  const realServiceRows = buildRealExecutedServiceRows({
    executed, performers, nomenclatureById, employeesById, usersById,
    fallbackAuthorName: authorName,
  });

  if (realServiceRows.length > 0) {
    return {
      id: docId, kind: "services", date, dateFormatted,
      templateName: displayTemplateName, authorName, posted, note,
      missingProtocolText: Boolean(rawTemplateName),
      serviceRows: realServiceRows,
    };
  }

  return {
    id: docId, kind: "empty", date, dateFormatted,
    templateName: displayTemplateName, authorName, posted, note,
    missingProtocolText: true,
  };
}

export function resolveAuthorDisplay(
  cache: ReferenceCache,
  authorKey: string | undefined,
  respKey: string | undefined,
  isLab: boolean
): { authorId: string; authorName: string } {
  const users = cache.data.usersById;
  const rawAuthor = authorKey && authorKey !== EMPTY_GUID ? users.get(authorKey) ?? "" : "";
  const rawResp = respKey && respKey !== EMPTY_GUID ? users.get(respKey) ?? "" : "";

  const clean = (name: string) =>
    name === "<Не указан>" || name === "<არ არის მითითებული>" ? "" : name.trim();

  const chosenName = clean(rawAuthor) || clean(rawResp);
  if (chosenName) {
    return {
      authorId: clean(rawAuthor) ? authorKey! : respKey ?? EMPTY_GUID,
      authorName: chosenName,
    };
  }
  return {
    authorId: authorKey || respKey || EMPTY_GUID,
    authorName: isLab ? "ლაბორატორია (ავტო)" : "—",
  };
}

const STATUS_SELECT_FIELDS = [
  "УникальныйИдентификаторУслуги", "СтатусУслуги", "ДатаВыполнения",
  "Документ", "Документ_Type", "МедицинскаяКарта_Key", "Номенклатура_Key",
];

/**
 * Short-lived per-patient service status fetcher (15s TTL + concurrent in-flight dedupe).
 */
export function createServiceStatusFetcher(
  odata: ODataClient,
  now: () => number = () => Date.now()
) {
  const STATUS_CACHE_TTL_MS = 15_000;
  const MAX_STATUS_CACHE = 40;
  const statusCache = new Map<string, { expiresAt: number; byUid: Map<string, RawServiceStatusRow> }>();
  const statusInFlight = new Map<string, Promise<Map<string, RawServiceStatusRow>>>();

  return async function getPatientServiceStatuses(
    patientId: string,
    forceRefresh = false
  ): Promise<Map<string, RawServiceStatusRow>> {
    const key = patientId.trim().toLowerCase();
    if (!GUID_RE.test(key)) return new Map();

    if (!forceRefresh) {
      const hit = statusCache.get(key);
      if (hit && hit.expiresAt > now()) return hit.byUid;
    }

    const existing = statusInFlight.get(key);
    if (existing) return existing;

    // Single GET by Пациент_Key (~500 rows/patient). Never pass UID lists in $filter (>2048 chars -> IIS 404.15)!
    const promise = odata
      .getCollection<RawServiceStatusRow>("InformationRegister_СтатусыУслуг", {
        filter: `Пациент_Key eq guid'${key}'`,
        select: STATUS_SELECT_FIELDS,
      })
      .then(rows => {
        const byUid = indexServiceStatusesByUid(rows);
        if (statusCache.size >= MAX_STATUS_CACHE) {
          const oldest = statusCache.keys().next().value;
          if (oldest) statusCache.delete(oldest);
        }
        statusCache.set(key, { expiresAt: now() + STATUS_CACHE_TTL_MS, byUid });
        return byUid;
      })
      .finally(() => {
        statusInFlight.delete(key);
      });

    statusInFlight.set(key, promise);
    return promise;
  };
}
