import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID,
  buildOrderSummaryText,
  classifyOperationTemplate,
  formatDateGe,
  formatTimeGe,
  isTechnicalTemplateNomenclature,
  type DocumentCategoryGe,
  type MedicalDocumentItem,
  type PatientDocumentsResponse,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  normalizeTemplateName,
  type TemplateCategoryRegistry,
} from "../config/templateCategoryRegistry.ts";
import {
  GUID_RE,
  createServiceStatusFetcher,
  isLabDocumentRow,
  isServiceOrderTemplate,
  resolveAuthorDisplay,
  type RawAssignedServiceRow,
  type RawServiceStatusRow,
} from "./documentServices.ts";
import { registerDocumentDetailRoute } from "./documentDetail.ts";

export {
  buildRealExecutedServiceRows,
  buildServiceOrderView,
  indexServiceStatusesByUid,
  isLabDocumentRow,
  isServiceOrderTemplate,
  resolveOrderOrFallbackDetail,
  type RawAssignedServiceRow,
  type RawExecutedServiceRow,
  type RawPerformerRow,
  type RawServiceStatusRow,
} from "./documentServices.ts";

export const OVERVIEW_DOCUMENT_CATEGORIES: readonly DocumentCategoryGe[] = [
  "ექიმის ჩანაწერი",
  "კვლევა",
  "ოპერაცია და ანესთეზია",
  "პროცედურა",
  "კონსულტაცია",
  "ეპიკრიზი და გაწერა",
] as const;

export const DEFAULT_DOCS_CACHE_TTL_MS = 30_000;
const MAX_DOCS_CACHE = 80;

const SUMMARY_SELECT_FIELDS = [
  "Ref_Key", "Date", "Number", "МедицинскаяКарта_Key",
  "ШаблонМедицинскогоДокумента_Key", "CDAДокумент_Key",
  "бит_Автор_Key", "Ответственный_Key", "Posted",
];
const FULL_SELECT_FIELDS = [...SUMMARY_SELECT_FIELDS, "НазначенныеУслуги"];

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

function isUntemplatedNonCda(d: MedicalDocumentItem): boolean {
  return !d.hasCda && (!d.templateId || d.templateId === EMPTY_GUID);
}

/**
 * Selects the lightweight Overview document subset from ALL visible episode docs (sorted newest-first):
 * - newest 1 doc per clinical overview category (incl. პროცედურა)
 * - newest 5 performed operation/anesthesia protocols (`primary-op` / `anesthesia-op`) + newest 1 `pre-op` doc
 *   so a newer pre-op sheet NEVER evicts an earlier performed operation protocol
 * - newest 3 `პროცედურა` docs + newest 5 clinical non-lab/non-order/non-untemplated docs
 * - fallback to newest 4 non-lab docs when empty (order-only episodes).
 */
export function selectSummaryDocuments(
  sortedNewestFirst: MedicalDocumentItem[]
): MedicalDocumentItem[] {
  const selectedIds = new Set<string>();

  for (const cat of OVERVIEW_DOCUMENT_CATEGORIES) {
    const newestForCat = sortedNewestFirst.find(d => d.category === cat);
    if (newestForCat) selectedIds.add(newestForCat.id);
  }

  let opCount = 0;
  let preOpCount = 0;
  let procCount = 0;
  let recentCount = 0;
  for (const d of sortedNewestFirst) {
    if (d.isLab) continue;
    const opClass = classifyOperationTemplate(d.templateName);
    if ((opClass === "primary-op" || opClass === "anesthesia-op") && opCount < 5) {
      selectedIds.add(d.id);
      opCount++;
    } else if (opClass === "pre-op" && preOpCount < 1) {
      selectedIds.add(d.id);
      preOpCount++;
    }
    if (d.category === "პროცედურა" && !d.isOrder && procCount < 3) {
      selectedIds.add(d.id);
      procCount++;
    }
    if (!d.isOrder && !isUntemplatedNonCda(d) && recentCount < 5) {
      selectedIds.add(d.id);
      recentCount++;
    }
  }

  if (selectedIds.size === 0) {
    let fallbackCount = 0;
    for (const d of sortedNewestFirst) {
      if (d.isLab) continue;
      selectedIds.add(d.id);
      if (++fallbackCount >= 4) break;
    }
  }

  return sortedNewestFirst.filter(d => selectedIds.has(d.id));
}

export function registerDocumentRoutes(
  app: FastifyInstance,
  deps: {
    cache: ReferenceCache;
    odata: ODataClient;
    templateCategories: TemplateCategoryRegistry;
    docsCacheTtlMs?: number;
    now?: () => number;
  }
): void {
  const {
    cache,
    odata,
    templateCategories,
    docsCacheTtlMs = DEFAULT_DOCS_CACHE_TTL_MS,
    now = () => Date.now(),
  } = deps;

  const getPatientServiceStatuses = createServiceStatusFetcher(odata, now);

  const docsCache = new Map<string, { expiresAt: number; data: PatientDocumentsResponse }>();
  const docsInFlight = new Map<string, Promise<PatientDocumentsResponse>>();

  function putDocsCache(key: string, data: PatientDocumentsResponse): void {
    if (docsCache.size >= MAX_DOCS_CACHE && !docsCache.has(key)) {
      const oldest = docsCache.keys().next().value;
      if (oldest) docsCache.delete(oldest);
    }
    docsCache.set(key, { expiresAt: now() + docsCacheTtlMs, data });
  }

  async function loadPatientDocumentsLive(params: {
    patientId: string;
    episodeFilter: string | null;
    summaryMode: boolean;
    forceRefresh: boolean;
  }): Promise<PatientDocumentsResponse> {
    const { patientId, episodeFilter, summaryMode, forceRefresh } = params;
    const snap = cache.data;

    const filterParts = [
      `Пациент_Key eq guid'${patientId}'`,
      "DeletionMark eq false",
    ];
    if (episodeFilter) {
      filterParts.push(`МедицинскаяКарта_Key eq guid'${episodeFilter}'`);
    }

    const filter = filterParts.join(" and ");
    let rows: RawMedicalDocListRow[];
    let statusByUid = new Map<string, RawServiceStatusRow>();
    const untemplatedWithLabs = new Set<string>();

    if (summaryMode) {
      // Lightweight summary: 9 scalar fields ONLY (drop НазначенныеУслуги), NO $top,
      // 0 calls to InformationRegister_СтатусыУслуг, 0 untemplated ПоказателиЗдоровья follow-ups!
      rows = await odata.getChunkedSelect<RawMedicalDocListRow>(
        "Document_МедицинскийДокумент",
        SUMMARY_SELECT_FIELDS,
        { filter }
      );
    } else {
      [rows, statusByUid] = await Promise.all([
        odata.getChunkedSelect<RawMedicalDocListRow>(
          "Document_МедицинскийДокумент",
          FULL_SELECT_FIELDS,
          { filter }
        ),
        getPatientServiceStatuses(patientId, forceRefresh),
      ]);

      const untemplatedNonLisIds = rows
        .filter(
          r =>
            (!r.ШаблонМедицинскогоДокумента_Key ||
              r.ШаблонМедицинскогоДокумента_Key === EMPTY_GUID) &&
            (!r.CDAДокумент_Key || r.CDAДокумент_Key === EMPTY_GUID) &&
            !isLabDocumentRow(r)
        )
        .map(r => r.Ref_Key);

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

    const allVisible: MedicalDocumentItem[] = [];
    for (const r of rows) {
      const hasCda = Boolean(r.CDAДокумент_Key) && r.CDAДокумент_Key !== EMPTY_GUID;
      const isLab = isLabDocumentRow(r, untemplatedWithLabs.has(r.Ref_Key));

      const rawTemplate = normalizeTemplateName(
        snap.templatesById.get(r.ШаблонМедицинскогоДокумента_Key)
      );
      const classification = templateCategories.classify(rawTemplate, isLab);
      if (classification.hidden) continue;

      const templateName =
        rawTemplate || (isLab ? "ლაბორატორიული კვლევა" : "უსათაურო დოკუმენტი");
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

      const isOrder = !isLab && isServiceOrderTemplate(rawTemplate);
      let isEmptyOrder: boolean | undefined;
      let orderSummary: string | undefined;

      if (isOrder && !summaryMode) {
        const serviceNames: string[] = [];
        let doneCount = 0;
        for (const asg of r.НазначенныеУслуги ?? []) {
          const rawNomName = snap.nomenclatureById.get(asg.Номенклатура_Key) ?? "";
          if (isTechnicalTemplateNomenclature(asg.Номенклатура_Key, rawNomName)) continue;
          if ((!asg.Номенклатура_Key || asg.Номенклатура_Key === EMPTY_GUID) && !rawNomName) {
            continue;
          }
          serviceNames.push(rawNomName || "მომსახურება");
          const uid = (asg.УникальныйИдентификаторУслуги ?? "").trim().toLowerCase();
          if (uid && uid !== EMPTY_GUID && statusByUid.get(uid)?.СтатусУслуги === "Выполнена") {
            doneCount++;
          }
        }
        isEmptyOrder = serviceNames.length === 0;
        orderSummary = buildOrderSummaryText({ serviceNames, doneCount });
      }

      allVisible.push({
        id: r.Ref_Key, date: dateIso,
        dateFormatted: formatDateGe(dateIso), timeFormatted: formatTimeGe(dateIso),
        dayKey: dateIso.slice(0, 10), number: (r.Number ?? "").trim(),
        episodeId: hasCard ? r.МедицинскаяКарта_Key : null, episodeNumber: cardObj?.number ?? "",
        templateId: r.ШаблонМедицинскогоДокумента_Key ?? EMPTY_GUID, templateName,
        authorId, authorName, isLab, hasCda,
        hasText: hasCda || isLab || isOrder, posted: Boolean(r.Posted),
        category: classification.category, note: "",
        isOrder: isOrder || undefined, isEmptyOrder, orderSummary,
      });
    }

    allVisible.sort((a, b) => b.date.localeCompare(a.date));
    const fetchedAt = new Date(now()).toISOString();
    return {
      patientId,
      episodeId: episodeFilter,
      documents: summaryMode ? selectSummaryDocuments(allVisible) : allVisible,
      summaryOnly: summaryMode,
      totalCount: allVisible.length,
      fetchedAt,
    };
  }

  /**
   * §5 GET /api/patients/:id/documents?episode=&mode=summary|full&refresh=1
   */
  app.get<{
    Params: { id: string };
    Querystring: { episode?: string; mode?: string; refresh?: string };
  }>("/api/patients/:id/documents", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    const patientId = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(patientId)) {
      return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    }

    const snap = cache.data;
    const ensuredPatient =
      snap.patientsById.get(patientId) ?? (await cache.ensurePatientById(patientId));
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
      return reply.status(400).send({ error: "არასწორი ისტორიის იდენტიფიკატორი" });
    }

    const mode = req.query.mode === "summary" ? "summary" : "full";
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const baseKey = `${patientId}:${episodeFilter ?? "all"}`;
    const summaryKey = `${baseKey}:summary`;
    const fullKey = `${baseKey}:full`;
    const cacheKey = mode === "summary" ? summaryKey : fullKey;

    if (forceRefresh) {
      docsCache.delete(summaryKey);
      docsCache.delete(fullKey);
    } else {
      const hit = docsCache.get(cacheKey);
      if (hit && hit.expiresAt > now()) return hit.data;
    }

    const existing = docsInFlight.get(cacheKey);
    if (existing) return existing;

    const promise = loadPatientDocumentsLive({
      patientId,
      episodeFilter,
      summaryMode: mode === "summary",
      forceRefresh,
    })
      .then(data => {
        putDocsCache(cacheKey, data);
        if (forceRefresh) {
          docsCache.delete(mode === "summary" ? fullKey : summaryKey);
        }
        return data;
      })
      .finally(() => {
        docsInFlight.delete(cacheKey);
      });

    docsInFlight.set(cacheKey, promise);
    return promise;
  });

  registerDocumentDetailRoute(app, {
    cache,
    odata,
    templateCategories,
    getPatientServiceStatuses,
  });
}
