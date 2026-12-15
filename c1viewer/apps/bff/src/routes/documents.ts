import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID,
  LAB_SYSTEM_USER_ID,
  buildOrderSummaryText,
  cdaXmlToHtml,
  cleanLabParameterDisplayName,
  cleanServiceNomenclatureName,
  decode1cCdaBody,
  formatDateGe,
  formatTimeGe,
  isEmpty1cDate,
  isTechnicalTemplateNomenclature,
  resolveLabFlag,
  type DocumentDetailResponse,
  type LabRowDetail,
  type MedicalDocumentItem,
  type PatientDocumentsResponse,
  type ServiceOrderCounts,
  type ServiceOrderRowDetail,
  type ServiceOrderStatusCode,
  type ServiceOrderStatusLabelGe,
  type ServiceRowDetail,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  normalizeTemplateName,
  type TemplateCategoryRegistry,
} from "../config/templateCategoryRegistry.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

interface RawMedicalDocListRow {
  Ref_Key: string;
  Date: string;
  Number: string;
  МедицинскаяКарта_Key: string;
  ШаблонМедицинскогоДокумента_Key: string;
  CDAДокумент_Key: string;
  бит_Автор_Key: string;
  Ответственный_Key: string;
  Posted: boolean;
  НазначенныеУслуги?: RawAssignedServiceRow[];
}

interface RawDocLabRow {
  LineNumber: string | number;
  Показатель_Key: string;
  ЕдиницаИзмерения_Key: string;
  Значение: string;
  ЗначениеМинимум: string;
  ЗначениеМаксимум: string;
  Флаг: string;
  бит_Норма?: string;
  бит_ЕстьОтклонениеОтНормы?: boolean;
}

interface RawPrescriptionRow {
  LineNumber: string | number;
  Номенклатура_Key?: string;
  ТорговоеНаименование_Key?: string;
  ТорговоеНаименование?: string;
  ДействующиеВеществаМНН_Key?: string;
  ДействующиеВеществаМНН?: string;
  РазоваяДозаНазначено?: string | number;
  СпособПрименения?: string;
  Инструкция?: string;
  ДатаНачалаНазначения?: string;
  ДатаОкончанияНазначения?: string;
}

interface RawMedicalDocDetail {
  Ref_Key: string;
  Date: string;
  Number: string;
  DeletionMark: boolean;
  Posted: boolean;
  Пациент_Key?: string;
  ШаблонМедицинскогоДокумента_Key: string;
  CDAДокумент_Key: string;
  бит_Автор_Key: string;
  Ответственный_Key: string;
  бит_Примечание?: string;
  ТелоМедицинскогоДокумента_удалить_Base64Data?: string;
  ПоказателиЗдоровья?: RawDocLabRow[];
  НазначенныеУслуги?: RawAssignedServiceRow[];
  ВыполненныеУслуги?: RawExecutedServiceRow[];
  Исполнители?: RawPerformerRow[];
  ЛекарственныеНазначения?: RawPrescriptionRow[];
}

interface RawCdaEntity {
  Ref_Key: string;
  DataVersion?: string;
  DeletionMark?: boolean;
  ТелоДокумента_Base64Data?: string;
}

interface RawRegisterLabRecordSet {
  RecordSet?: Array<{
    LineNumber: string | number;
    ВидРезультата_Key: string;
    ЕдиницаИзмерения_Key: string;
    ЗначениеПоказателяЗдоровья: string;
    ЗначениеПоказателяЗдоровьяМинимум: string;
    ЗначениеПоказателяЗдоровьяМаксимум: string;
    Флаг: string;
    Active?: boolean;
  }>;
}

function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatOptionalDateTimeGe(iso: string | undefined): string {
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
  const hasCda =
    Boolean(row.CDAДокумент_Key) && row.CDAДокумент_Key !== EMPTY_GUID;
  if (hasCda) return false;
  if (hasHealthIndicators) return true;
  return (
    row.бит_Автор_Key === LAB_SYSTEM_USER_ID ||
    row.Ответственный_Key === LAB_SYSTEM_USER_ID
  );
}

function map1cServiceStatus(rawStatus: string | undefined): {
  statusCode: ServiceOrderStatusCode;
  statusLabelGe: ServiceOrderStatusLabelGe;
} {
  switch ((rawStatus ?? "").trim()) {
    case "Выполнена":
      return { statusCode: "done", statusLabelGe: "შესრულდა" };
    case "НаВыполнение":
      return { statusCode: "pending", statusLabelGe: "ელოდება" };
    case "Отменена":
      return { statusCode: "cancelled", statusLabelGe: "გაუქმდა" };
    default:
      return { statusCode: "unknown", statusLabelGe: "უცნობია" };
  }
}

export function indexServiceStatusesByUid(
  rows: RawServiceStatusRow[]
): Map<string, RawServiceStatusRow> {
  const byUid = new Map<string, RawServiceStatusRow>();
  for (const r of rows) {
    const uid = (r.УникальныйИдентификаторУслуги ?? "").trim().toLowerCase();
    if (!uid || uid === EMPTY_GUID) continue;
    byUid.set(uid, r);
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
  const orderCounts: ServiceOrderCounts = {
    total: 0,
    done: 0,
    pending: 0,
    cancelled: 0,
    unknown: 0,
  };

  for (const asg of assigned) {
    const rawNomName = nomenclatureById.get(asg.Номенклатура_Key) ?? "";
    if (isTechnicalTemplateNomenclature(asg.Номенклатура_Key, rawNomName)) {
      continue;
    }
    if (
      (!asg.Номенклатура_Key || asg.Номенклатура_Key === EMPTY_GUID) &&
      !rawNomName
    ) {
      continue;
    }

    const serviceName =
      cleanServiceNomenclatureName(rawNomName) || rawNomName || "მომსახურება";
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

    if (
      isMedDoc &&
      resDocId &&
      resDocId !== EMPTY_GUID &&
      resDocId !== orderIdLower
    ) {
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
 * (e.g. the ~348 untemplated consultations), strictly filtering out `"შაბლონების ნომენკლატურა"`.
 */
export function buildRealExecutedServiceRows(params: {
  executed: RawExecutedServiceRow[];
  performers: RawPerformerRow[];
  nomenclatureById: Map<string, string>;
  employeesById: Map<string, string>;
  usersById: Map<string, string>;
  fallbackAuthorName: string;
}): ServiceRowDetail[] {
  const {
    executed,
    performers,
    nomenclatureById,
    employeesById,
    usersById,
    fallbackAuthorName,
  } = params;

  const performerNames: string[] = [];
  for (const p of performers) {
    if (!p.Исполнитель_Key || p.Исполнитель_Key === EMPTY_GUID) continue;
    const empName =
      employeesById.get(p.Исполнитель_Key) ||
      usersById.get(p.Исполнитель_Key) ||
      "";
    if (
      empName &&
      empName !== "<Не указан>" &&
      !performerNames.includes(empName)
    ) {
      performerNames.push(empName);
    }
  }
  const performerJoined =
    performerNames.join(", ") ||
    (fallbackAuthorName !== "—" ? fallbackAuthorName : "");

  const rows: ServiceRowDetail[] = [];
  for (const ex of executed) {
    const primaryName = ex.Номенклатура_Key
      ? nomenclatureById.get(ex.Номенклатура_Key) ?? ""
      : "";
    const subName = ex.НоменклатураСоставаУслуги_Key
      ? nomenclatureById.get(ex.НоменклатураСоставаУслуги_Key) ?? ""
      : "";

    if (
      isTechnicalTemplateNomenclature(ex.Номенклатура_Key, primaryName) ||
      (ex.НоменклатураСоставаУслуги_Key &&
        isTechnicalTemplateNomenclature(
          ex.НоменклатураСоставаУслуги_Key,
          subName
        ) &&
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
      serviceName:
        cleanServiceNomenclatureName(rawName) || rawName || "მომსახურება",
      cito: false,
      plannedAtFormatted: "",
      executedAtFormatted: formatOptionalDateTimeGe(ex.ДатаВыполнения),
      performerName: performerJoined,
    });
  }

  return rows;
}

/**
 * Pure helper resolving non-CDA, non-lab, non-prescription documents into:
 * - `kind: "order"` ("დანიშნული მომსახურებები") for service order templates (or documents with assigned services),
 * - `kind: "services"` ONLY when `ВыполненныеУслуги` has real clinical services (after stripping `"შაბლონების ნომენკლატურა"`),
 * - `kind: "empty"` (`missingProtocolText: true`) when an unfilled protocol only had technical rows.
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
    docId,
    date,
    dateFormatted,
    rawTemplateName,
    displayTemplateName,
    authorName,
    posted,
    note,
    assigned,
    executed,
    performers,
    statusByUid,
    nomenclatureById,
    employeesById,
    usersById,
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
      id: docId,
      kind: "order",
      date,
      dateFormatted,
      templateName: "დანიშნული მომსახურებები",
      authorName,
      posted,
      note,
      orderCounts,
      orderRows,
    };
  }

  const realServiceRows = buildRealExecutedServiceRows({
    executed,
    performers,
    nomenclatureById,
    employeesById,
    usersById,
    fallbackAuthorName: authorName,
  });

  if (realServiceRows.length > 0) {
    return {
      id: docId,
      kind: "services",
      date,
      dateFormatted,
      templateName: displayTemplateName,
      authorName,
      posted,
      note,
      missingProtocolText: Boolean(rawTemplateName),
      serviceRows: realServiceRows,
    };
  }

  return {
    id: docId,
    kind: "empty",
    date,
    dateFormatted,
    templateName: displayTemplateName,
    authorName,
    posted,
    note,
    missingProtocolText: true,
  };
}

function resolveAuthorDisplay(
  cache: ReferenceCache,
  authorKey: string | undefined,
  respKey: string | undefined,
  isLab: boolean
): { authorId: string; authorName: string } {
  const users = cache.data.usersById;
  const rawAuthor =
    authorKey && authorKey !== EMPTY_GUID ? users.get(authorKey) ?? "" : "";
  const rawResp =
    respKey && respKey !== EMPTY_GUID ? users.get(respKey) ?? "" : "";

  const clean = (name: string) =>
    name === "<Не указан>" || name === "<არ არის მითითებული>"
      ? ""
      : name.trim();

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

export function registerDocumentRoutes(
  app: FastifyInstance,
  deps: {
    cache: ReferenceCache;
    odata: ODataClient;
    templateCategories: TemplateCategoryRegistry;
  }
): void {
  const { cache, odata, templateCategories } = deps;

  const cdaHtmlCache = new Map<string, string>();
  const MAX_CDA_CACHE = 150;

  function putCdaCache(key: string, html: string) {
    if (cdaHtmlCache.size >= MAX_CDA_CACHE) {
      const oldest = cdaHtmlCache.keys().next().value;
      if (oldest) cdaHtmlCache.delete(oldest);
    }
    cdaHtmlCache.set(key, html);
  }

  // Short-lived per-patient service status cache (15s TTL + concurrent in-flight dedup)
  const STATUS_CACHE_TTL_MS = 15_000;
  const MAX_STATUS_CACHE = 40;
  const statusCache = new Map<
    string,
    { expiresAt: number; byUid: Map<string, RawServiceStatusRow> }
  >();
  const statusInFlight = new Map<
    string,
    Promise<Map<string, RawServiceStatusRow>>
  >();

  async function getPatientServiceStatuses(
    patientId: string
  ): Promise<Map<string, RawServiceStatusRow>> {
    const key = patientId.trim().toLowerCase();
    if (!GUID_RE.test(key)) return new Map();

    const now = Date.now();
    const hit = statusCache.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.byUid;
    }

    const existingPromise = statusInFlight.get(key);
    if (existingPromise) return existingPromise;

    // Single GET by Пациент_Key (~500 rows/patient). Never pass UID lists in $filter (>2048 chars -> IIS 404.15)!
    const promise = odata
      .getCollection<RawServiceStatusRow>("InformationRegister_СтатусыУслуг", {
        filter: `Пациент_Key eq guid'${key}'`,
        select: [
          "УникальныйИдентификаторУслуги",
          "СтатусУслуги",
          "ДатаВыполнения",
          "Документ",
          "Документ_Type",
          "МедицинскаяКарта_Key",
          "Номенклатура_Key",
        ],
      })
      .then(rows => {
        const byUid = indexServiceStatusesByUid(rows);
        if (statusCache.size >= MAX_STATUS_CACHE) {
          const oldest = statusCache.keys().next().value;
          if (oldest) statusCache.delete(oldest);
        }
        statusCache.set(key, {
          expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
          byUid,
        });
        return byUid;
      })
      .finally(() => {
        statusInFlight.delete(key);
      });

    statusInFlight.set(key, promise);
    return promise;
  }

  /**
   * §5 GET /api/patients/:id/documents?episode=
   */
  app.get<{
    Params: { id: string };
    Querystring: { episode?: string };
  }>("/api/patients/:id/documents", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    const patientId = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(patientId)) {
      return reply
        .status(400)
        .send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    }

    const snap = cache.data;
    const ensuredPatient =
      snap.patientsById.get(patientId) ??
      (await cache.ensurePatientById(patientId));
    if (!ensuredPatient) {
      return reply.status(404).send({ error: "პაციენტი ვერ მოიძებნა" });
    }

    const rawEpisode = (req.query.episode ?? "").trim().toLowerCase();
    const episodeFilter =
      rawEpisode && rawEpisode !== "all"
        ? GUID_RE.test(rawEpisode)
          ? rawEpisode
          : null
        : null;

    if (rawEpisode && rawEpisode !== "all" && !episodeFilter) {
      return reply
        .status(400)
        .send({ error: "არასწორი ისტორიის იდენტიფიკატორი" });
    }

    const filterParts = [
      `Пациент_Key eq guid'${patientId}'`,
      "DeletionMark eq false",
    ];
    if (episodeFilter) {
      filterParts.push(`МедицинскаяКарта_Key eq guid'${episodeFilter}'`);
    }

    // Compact 10-field $select (~935 encoded chars <= 1100 -> single fast OData GET!)
    const selectFields = [
      "Ref_Key",
      "Date",
      "Number",
      "МедицинскаяКарта_Key",
      "ШаблонМедицинскогоДокумента_Key",
      "CDAДокумент_Key",
      "бит_Автор_Key",
      "Ответственный_Key",
      "Posted",
      "НазначенныеУслуги",
    ];

    const [rows, statusByUid] = await Promise.all([
      odata.getChunkedSelect<RawMedicalDocListRow>(
        "Document_МедицинскийДокумент",
        selectFields,
        { filter: filterParts.join(" and ") }
      ),
      getPatientServiceStatuses(patientId),
    ]);

    // Check if any rare template-less non-LIS docs have ПоказателиЗдоровья rows -> classify as Lab!
    const untemplatedNonLisIds = rows
      .filter(
        r =>
          (!r.ШаблонМедицинскогоДокумента_Key ||
            r.ШаблонМедицинскогоДокумента_Key === EMPTY_GUID) &&
          (!r.CDAДокумент_Key || r.CDAДокумент_Key === EMPTY_GUID) &&
          !isLabDocumentRow(r)
      )
      .map(r => r.Ref_Key);

    const untemplatedWithLabs = new Set<string>();
    for (let i = 0; i < untemplatedNonLisIds.length; i += 3) {
      const batch = untemplatedNonLisIds.slice(i, i + 3);
      const orFilter = batch.map(id => `Ref_Key eq guid'${id}'`).join(" or ");
      const checked = await odata.getCollection<{
        Ref_Key: string;
        ПоказателиЗдоровья?: unknown[];
      }>("Document_МедицинскийДокумент", {
        filter: `(${orFilter}) and DeletionMark eq false`,
        select: ["Ref_Key", "ПоказателиЗдоровья"],
      });
      for (const c of checked) {
        if ((c.ПоказателиЗдоровья?.length ?? 0) > 0) {
          untemplatedWithLabs.add(c.Ref_Key);
        }
      }
    }

    const missingDocCardIds = new Set<string>();
    for (const r of rows) {
      const cid = (r.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      if (cid && cid !== EMPTY_GUID && !snap.cardsById.has(cid)) {
        missingDocCardIds.add(cid);
      }
    }
    if (missingDocCardIds.size > 0) {
      await cache
        .ensureEntitiesById({ cardIds: [...missingDocCardIds] })
        .catch(() => {});
    }

    const documents: MedicalDocumentItem[] = [];

    for (const r of rows) {
      const hasCda =
        Boolean(r.CDAДокумент_Key) && r.CDAДокумент_Key !== EMPTY_GUID;
      const isLab = isLabDocumentRow(r, untemplatedWithLabs.has(r.Ref_Key));

      const rawTemplate = normalizeTemplateName(
        snap.templatesById.get(r.ШаблонМедицинскогоДокумента_Key)
      );
      const classification = templateCategories.classify(rawTemplate, isLab);
      if (classification.hidden) {
        continue;
      }

      const templateName =
        rawTemplate ||
        (isLab ? "ლაბორატორიული კვლევა" : "უსათაურო დოკუმენტი");

      const { authorId, authorName } = resolveAuthorDisplay(
        cache,
        r.бит_Автор_Key,
        r.Ответственный_Key,
        isLab
      );

      const cardKeyLower = (r.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      const hasCard = Boolean(cardKeyLower) && cardKeyLower !== EMPTY_GUID;
      const cardObj = hasCard ? snap.cardsById.get(cardKeyLower) : undefined;

      const dateIso = r.Date ?? "";
      const dayKey = dateIso.slice(0, 10);

      const isOrder = !isLab && isServiceOrderTemplate(rawTemplate);
      let isEmptyOrder: boolean | undefined;
      let orderSummary: string | undefined;

      if (isOrder) {
        const serviceNames: string[] = [];
        let doneCount = 0;
        for (const asg of r.НазначенныеУслуги ?? []) {
          const rawNomName = snap.nomenclatureById.get(asg.Номенклатура_Key) ?? "";
          if (isTechnicalTemplateNomenclature(asg.Номенклатура_Key, rawNomName)) {
            continue;
          }
          if (
            (!asg.Номенклатура_Key || asg.Номенклатура_Key === EMPTY_GUID) &&
            !rawNomName
          ) {
            continue;
          }
          serviceNames.push(rawNomName || "მომსახურება");
          const uid = (asg.УникальныйИдентификаторУслуги ?? "")
            .trim()
            .toLowerCase();
          if (
            uid &&
            uid !== EMPTY_GUID &&
            statusByUid.get(uid)?.СтатусУслуги === "Выполнена"
          ) {
            doneCount++;
          }
        }
        isEmptyOrder = serviceNames.length === 0;
        orderSummary = buildOrderSummaryText({ serviceNames, doneCount });
      }

      documents.push({
        id: r.Ref_Key,
        date: dateIso,
        dateFormatted: formatDateGe(dateIso),
        timeFormatted: formatTimeGe(dateIso),
        dayKey,
        number: (r.Number ?? "").trim(),
        episodeId: hasCard ? r.МедицинскаяКарта_Key : null,
        episodeNumber: cardObj?.number ?? "",
        templateId: r.ШаблонМедицинскогоДокумента_Key ?? EMPTY_GUID,
        templateName,
        authorId,
        authorName,
        isLab,
        hasCda,
        hasText: hasCda || isLab || isOrder,
        posted: Boolean(r.Posted),
        category: classification.category,
        note: "",
        isOrder: isOrder || undefined,
        isEmptyOrder,
        orderSummary,
      });
    }

    documents.sort((a, b) => b.date.localeCompare(a.date));

    const response: PatientDocumentsResponse = {
      patientId,
      episodeId: episodeFilter,
      documents,
    };
    return response;
  });

  /**
   * §5 GET /api/documents/:id
   */
  app.get<{ Params: { id: string } }>(
    "/api/documents/:id",
    async (req, reply) => {
      if (cache.status !== "ready") {
        return reply
          .status(503)
          .send({ error: "ცნობარების ქეში იტვირთება..." });
      }
      const docId = req.params.id.trim().toLowerCase();
      if (!GUID_RE.test(docId)) {
        return reply
          .status(400)
          .send({ error: "არასწორი დოკუმენტის იდენტიფიკატორი" });
      }

      const snap = cache.data;

      let doc: RawMedicalDocDetail;
      try {
        doc = await odata.getEntityByGuid<RawMedicalDocDetail>(
          "Document_МедицинскийДокумент",
          docId
        );
      } catch {
        return reply.status(404).send({ error: "დოკუმენტი ვერ მოიძებნა" });
      }

      if (!doc || doc.DeletionMark) {
        return reply
          .status(404)
          .send({ error: "დოკუმენტი წაშლილია ან ვერ მოიძებნა" });
      }

      const docLabRows = doc.ПоказателиЗдоровья ?? [];
      const isLab = isLabDocumentRow(doc, docLabRows.length > 0);
      const rawTemplate = normalizeTemplateName(
        snap.templatesById.get(doc.ШаблонМедицинскогоДокумента_Key)
      );
      if (templateCategories.isHidden(rawTemplate)) {
        return reply.status(404).send({ error: "დოკუმენტი დამალულია" });
      }
      const templateName =
        rawTemplate ||
        (isLab ? "ლაბორატორიული კვლევა" : "უსათაურო დოკუმენტი");
      const posted = Boolean(doc.Posted);
      const { authorName } = resolveAuthorDisplay(
        cache,
        doc.бит_Автор_Key,
        doc.Ответственный_Key,
        isLab
      );
      const note = (doc.бит_Примечание ?? "").trim();
      const dateFormatted =
        `${formatDateGe(doc.Date)} ${formatTimeGe(doc.Date)}`.trim();

      // 0. Service Orders ("მომსახურებების დანიშვნა" / "დანიშნულების ფურცელი") always render live status + result links (`kind: "order"`)
      if (!isLab && isServiceOrderTemplate(rawTemplate) && (doc.ЛекарственныеНазначения?.length ?? 0) === 0) {
        const assigned = doc.НазначенныеУслуги ?? [];
        const statusByUid =
          assigned.length > 0 && doc.Пациент_Key && doc.Пациент_Key !== EMPTY_GUID
            ? await getPatientServiceStatuses(doc.Пациент_Key)
            : new Map<string, RawServiceStatusRow>();
        return resolveOrderOrFallbackDetail({
          docId,
          date: doc.Date,
          dateFormatted,
          rawTemplateName: rawTemplate,
          displayTemplateName: templateName,
          authorName,
          posted,
          note,
          assigned,
          executed: doc.ВыполненныеУслуги ?? [],
          performers: doc.Исполнители ?? [],
          statusByUid,
          nomenclatureById: snap.nomenclatureById,
          employeesById: snap.employeesById,
          usersById: snap.usersById,
        });
      }

      // 1. Primary CDA protocol (`Catalog_CDAДокументы`)
      if (doc.CDAДокумент_Key && doc.CDAДокумент_Key !== EMPTY_GUID) {
        const cdaEntity = await odata.getEntityByGuid<RawCdaEntity>(
          "Catalog_CDAДокументы",
          doc.CDAДокумент_Key,
          ["Ref_Key", "DataVersion", "DeletionMark", "ТелоДокумента_Base64Data"]
        );

        if (
          cdaEntity &&
          !cdaEntity.DeletionMark &&
          cdaEntity.ТелоДокумента_Base64Data
        ) {
          const cacheKey = `${cdaEntity.Ref_Key}:${cdaEntity.DataVersion ?? ""}`;
          let html = cdaHtmlCache.get(cacheKey);
          if (!html) {
            const decoded = decode1cCdaBody(cdaEntity.ТелоДокумента_Base64Data);
            html = cdaXmlToHtml(decoded.xml).html;
            putCdaCache(cacheKey, html);
          }
          const resp: DocumentDetailResponse = {
            id: docId,
            kind: "cda",
            date: doc.Date,
            dateFormatted,
            templateName,
            authorName,
            posted,
            note,
            html,
          };
          return resp;
        }
      }

      // 2. Legacy inline CDA body (`ТелоМедицинскогоДокумента_удалить_Base64Data`)
      if (doc.ТелоМедицинскогоДокумента_удалить_Base64Data) {
        const decoded = decode1cCdaBody(
          doc.ТелоМедицинскогоДокумента_удалить_Base64Data
        );
        if (decoded.xml) {
          const rendered = cdaXmlToHtml(decoded.xml);
          const resp: DocumentDetailResponse = {
            id: docId,
            kind: "cda",
            date: doc.Date,
            dateFormatted,
            templateName,
            authorName,
            posted,
            note,
            html: rendered.html,
          };
          return resp;
        }
      }

      // 3. Laboratory results table
      if (docLabRows.length > 0 || isLab) {
        let labRows: LabRowDetail[] = [];

        if (docLabRows.length > 0) {
          labRows = docLabRows.map(lr => {
            const resolved = resolveLabFlag({
              value: lr.Значение,
              min: lr.ЗначениеМинимум,
              max: lr.ЗначениеМаксимум,
              registerFlag: lr.Флаг,
              docHasDeviation: lr.бит_ЕстьОтклонениеОтНормы,
              docNormText: lr.бит_Норма,
            });
            return {
              lineNumber: Number(lr.LineNumber) || 0,
              parameterId: lr.Показатель_Key,
              parameterName:
                cleanLabParameterDisplayName(
                  snap.labParamsById.get(lr.Показатель_Key) || ""
                ) || "მაჩვენებელი",
              value: (lr.Значение ?? "").trim(),
              numericValue: resolved.numericValue,
              unit: snap.unitsById.get(lr.ЕдиницаИзмерения_Key) || "",
              min: (lr.ЗначениеМинимум ?? "").trim(),
              max: (lr.ЗначениеМаксимум ?? "").trim(),
              normText: resolved.cleanNormText,
              flag: resolved.flag,
              flagLabelGe: resolved.labelGe,
              flagSource: resolved.source,
            };
          });
        } else {
          try {
            const regRes = await odata.executeRaw<RawRegisterLabRecordSet>(
              "GET",
              `InformationRegister_ПоказателиЗдоровья(Recorder='${docId}',Recorder_Type='StandardODATA.Document_МедицинскийДокумент')?$format=${encodeURIComponent("application/json;odata=nometadata")}`
            );
            const recSet = (regRes.data?.RecordSet ?? []).filter(
              r => r.Active !== false
            );
            labRows = recSet.map(lr => {
              const resolved = resolveLabFlag({
                value: lr.ЗначениеПоказателяЗдоровья,
                min: lr.ЗначениеПоказателяЗдоровьяМинимум,
                max: lr.ЗначениеПоказателяЗдоровьяМаксимум,
                registerFlag: lr.Флаг,
              });
              return {
                lineNumber: Number(lr.LineNumber) || 0,
                parameterId: lr.ВидРезультата_Key,
                parameterName:
                  cleanLabParameterDisplayName(
                    snap.labParamsById.get(lr.ВидРезультата_Key) || ""
                  ) || "მაჩვენებელი",
                value: (lr.ЗначениеПоказателяЗдоровья ?? "").trim(),
                numericValue: resolved.numericValue,
                unit: snap.unitsById.get(lr.ЕдиницаИзмерения_Key) || "",
                min: (lr.ЗначениеПоказателяЗдоровьяМинимум ?? "").trim(),
                max: (lr.ЗначениеПоказателяЗдоровьяМаксимум ?? "").trim(),
                normText: resolved.cleanNormText,
                flag: resolved.flag,
                flagLabelGe: resolved.labelGe,
                flagSource: resolved.source,
              };
            });
          } catch {
            // ignore if absent
          }
        }

        labRows.sort((a, b) => a.lineNumber - b.lineNumber);

        if (labRows.length > 0) {
          const resp: DocumentDetailResponse = {
            id: docId,
            kind: "lab",
            date: doc.Date,
            dateFormatted,
            templateName,
            authorName,
            posted,
            note,
            labRows,
          };
          return resp;
        }
      }

      // 4. Medication prescriptions (`ЛекарственныеНазначения`)
      const prescriptions = doc.ЛекарственныеНазначения ?? [];
      if (prescriptions.length > 0) {
        const rowsHtml = prescriptions
          .map(p => {
            const resolvedMedName =
              (p.Номенклатура_Key
                ? snap.nomenclatureById.get(p.Номенклатура_Key)
                : "") ||
              (p.ТорговоеНаименование_Key
                ? snap.nomenclatureById.get(p.ТорговоеНаименование_Key)
                : "") ||
              p.ТорговоеНаименование ||
              p.ДействующиеВеществаМНН ||
              "მედიკამენტი";
            const med = escapeHtmlText(resolvedMedName.trim());
            const dose = escapeHtmlText(
              String(p.РазоваяДозаНазначено ?? "").trim()
            );
            const route = escapeHtmlText(
              (p.СпособПрименения || p.Инструкция || "").trim()
            );
            const dates = [
              !isEmpty1cDate(p.ДатаНачалаНазначения)
                ? formatDateGe(p.ДатаНачалаНазначения)
                : "",
              !isEmpty1cDate(p.ДатаОкончанияНазначения)
                ? formatDateGe(p.ДатаОкончанияНазначения)
                : "",
            ]
              .filter(Boolean)
              .join(" → ");
            return `<tr><td><b>${med}</b></td><td>${dose || "—"}</td><td>${route || "—"}</td><td>${escapeHtmlText(dates) || "—"}</td></tr>`;
          })
          .join("");
        const html = `<article class="cda-document"><div class="cda-table-wrap"><table class="cda-table"><thead><tr><th align="left">მედიკამენტი</th><th align="left">დოზა</th><th align="left">მიღების წესი</th><th align="left">პერიოდი</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></article>`;
        const resp: DocumentDetailResponse = {
          id: docId,
          kind: "cda",
          date: doc.Date,
          dateFormatted,
          templateName,
          authorName,
          posted,
          note,
          html,
        };
        return resp;
      }

      // 5. Service Order (`kind: "order"`) OR Real Executed Services (`kind: "services"`) OR Textless Protocol (`kind: "empty"`)
      const assigned = doc.НазначенныеУслуги ?? [];
      const needsStatuses =
        (isServiceOrderTemplate(rawTemplate) || assigned.length > 0) &&
        Boolean(doc.Пациент_Key && doc.Пациент_Key !== EMPTY_GUID);
      const statusByUid = needsStatuses
        ? await getPatientServiceStatuses(doc.Пациент_Key!)
        : new Map<string, RawServiceStatusRow>();

      return resolveOrderOrFallbackDetail({
        docId,
        date: doc.Date,
        dateFormatted,
        rawTemplateName: rawTemplate,
        displayTemplateName: templateName,
        authorName,
        posted,
        note,
        assigned,
        executed: doc.ВыполненныеУслуги ?? [],
        performers: doc.Исполнители ?? [],
        statusByUid,
        nomenclatureById: snap.nomenclatureById,
        employeesById: snap.employeesById,
        usersById: snap.usersById,
      });
    }
  );
}
