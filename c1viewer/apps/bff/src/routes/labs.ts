import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID,
  cleanLabParameterDisplayName,
  formatDateGe,
  formatTimeGe,
  inferLabSpecimen,
  isTechnicalTemplateNomenclature,
  resolveLabFlag,
  type PatientLabPoint,
  type PatientLabsResponse,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  MED_DOC_TYPE,
  isAbl90ExclusiveParameter,
  loadLabSummaryLive,
  selectTargetLabRecorders,
  type RawDocWithLabTabular,
  type RawRegisterLabRow,
} from "./labSummary.ts";

export {
  cleanLabParameterDisplayName,
  selectTargetLabRecorders,
  type RawDocWithLabTabular,
  type RawRegisterLabRow,
};

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ABL90_CONTEXT_RE = /ABL\s*90|\b[av]?BGE\b|სისხლის გაზები/i;
export const DEFAULT_LABS_CACHE_TTL_MS = 30_000;
const MAX_LABS_CACHE = 80;

export function buildPatientLabPoints(params: {
  registerRows: RawRegisterLabRow[];
  docRows: RawDocWithLabTabular[];
  deletedDocIds?: Set<string>;
  labParamsById: Map<string, string>;
  unitsById: Map<string, string>;
  templatesById?: Map<string, string>;
  nomenclatureById?: Map<string, string>;
}): PatientLabPoint[] {
  const {
    registerRows,
    docRows,
    deletedDocIds = new Set<string>(),
    labParamsById,
    unitsById,
    templatesById = new Map<string, string>(),
    nomenclatureById = new Map<string, string>(),
  } = params;

  const docContextById = new Map<
    string,
    { templateName: string; serviceNames: string[]; isAbl90Doc: boolean }
  >();
  const docLabByExactKey = new Map<
    string,
    { hasDeviation?: boolean; normText?: string; min?: string; max?: string; flag?: string }
  >();
  const docLabByParamKey = new Map<
    string,
    { hasDeviation?: boolean; normText?: string; min?: string; max?: string; flag?: string }
  >();

  for (const doc of docRows) {
    if (doc.DeletionMark) {
      deletedDocIds.add(doc.Ref_Key);
      continue;
    }
    const templateName =
      doc.ШаблонМедицинскогоДокумента_Key &&
      doc.ШаблонМедицинскогоДокумента_Key !== EMPTY_GUID
        ? templatesById.get(doc.ШаблонМедицинскогоДокумента_Key) ?? ""
        : "";
    const serviceNames: string[] = [];
    for (const svc of doc.ВыполненныеУслуги ?? []) {
      const sName =
        (svc.Номенклатура_Key ? nomenclatureById.get(svc.Номенклатура_Key) : "") ||
        (svc.НоменклатураСоставаУслуги_Key
          ? nomenclatureById.get(svc.НоменклатураСоставаУслуги_Key)
          : "") ||
        "";
      if (
        isTechnicalTemplateNomenclature(svc.Номенклатура_Key, sName) ||
        isTechnicalTemplateNomenclature(svc.НоменклатураСоставаУслуги_Key, sName)
      ) {
        continue;
      }
      if (sName) serviceNames.push(sName);
    }
    const isAbl90Doc =
      ABL90_CONTEXT_RE.test(templateName) ||
      serviceNames.some(sn => ABL90_CONTEXT_RE.test(sn));
    docContextById.set(doc.Ref_Key, { templateName, serviceNames, isAbl90Doc });

    for (const row of doc.ПоказателиЗдоровья ?? []) {
      const meta = {
        hasDeviation: row.бит_ЕстьОтклонениеОтНормы,
        normText: row.бит_Норма,
        min: row.ЗначениеМинимум,
        max: row.ЗначениеМаксимум,
        flag: row.Флаг,
      };
      const lineNo = Number(row.LineNumber) || 0;
      docLabByExactKey.set(`${doc.Ref_Key}:${row.Показатель_Key}:${lineNo}`, meta);
      if (!docLabByParamKey.has(`${doc.Ref_Key}:${row.Показатель_Key}`)) {
        docLabByParamKey.set(`${doc.Ref_Key}:${row.Показатель_Key}`, meta);
      }
    }
  }

  const points: PatientLabPoint[] = [];

  for (const r of registerRows) {
    if (r.Active === false || r.НеВыводитьНаПечать === true) continue;
    if (r.Recorder_Type === MED_DOC_TYPE && r.Recorder && deletedDocIds.has(r.Recorder)) {
      continue;
    }

    const lineOrOrder = Number(r.НомерПП ?? r.LineNumber) || 0;
    const lineNo = Number(r.LineNumber) || 0;
    const docMeta =
      docLabByExactKey.get(`${r.Recorder}:${r.ВидРезультата_Key}:${lineNo}`) ??
      docLabByExactKey.get(`${r.Recorder}:${r.ВидРезультата_Key}:${lineOrOrder}`) ??
      docLabByParamKey.get(`${r.Recorder}:${r.ВидРезультата_Key}`);

    const minStr = (r.ЗначениеПоказателяЗдоровьяМинимум || docMeta?.min || "").trim();
    const maxStr = (r.ЗначениеПоказателяЗдоровьяМаксимум || docMeta?.max || "").trim();

    // Mandatory priority rule:
    // 1) Document's бит_ЕстьОтклонениеОтНормы / бит_Норма
    // 2) Explicit Флаг
    // 3) Минимум / Максимум fallback
    const resolved = resolveLabFlag({
      value: r.ЗначениеПоказателяЗдоровья,
      min: minStr,
      max: maxStr,
      registerFlag: r.Флаг || docMeta?.flag,
      docHasDeviation: docMeta?.hasDeviation,
      docNormText: docMeta?.normText,
    });

    const rawParamName = labParamsById.get(r.ВидРезультата_Key) || "მაჩვენებელი";
    const parameterName = cleanLabParameterDisplayName(rawParamName) || rawParamName;
    const unit = (unitsById.get(r.ЕдиницаИзмерения_Key) ?? "").trim();
    const hasCard = Boolean(r.МедицинскаяКарта_Key) && r.МедицинскаяКарта_Key !== EMPTY_GUID;

    const docCtx = r.Recorder ? docContextById.get(r.Recorder) : undefined;
    const isAbl90 =
      Boolean(docCtx?.isAbl90Doc) ||
      /ABL\s*90/i.test(docMeta?.normText ?? "") ||
      (!docCtx?.templateName && isAbl90ExclusiveParameter(rawParamName));

    const specimen = isAbl90
      ? "blood"
      : inferLabSpecimen({
          parameterName,
          rawName: rawParamName,
          templateName: docCtx?.templateName,
          serviceNames: docCtx?.serviceNames,
        });

    points.push({
      date: r.Period,
      dateFormatted: formatDateGe(r.Period),
      timeFormatted: formatTimeGe(r.Period),
      documentId: r.Recorder ?? "",
      episodeId: hasCard ? r.МедицинскаяКарта_Key : null,
      parameterId: r.ВидРезультата_Key,
      parameterName,
      value: (r.ЗначениеПоказателяЗдоровья ?? "").trim(),
      numericValue: resolved.numericValue,
      unit: unit === "-" ? "" : unit,
      min: minStr,
      max: maxStr,
      normText: resolved.cleanNormText,
      flag: resolved.flag,
      flagLabelGe: resolved.labelGe,
      flagSource: resolved.source,
      sourceAnalyzer: isAbl90 ? "ABL90" : undefined,
      sourceLabel: isAbl90 ? "ABL90 (სისხლის გაზები)" : "ლაბორატორია",
      specimen,
    });
  }

  points.sort((a, b) => a.date.localeCompare(b.date));
  return points;
}

export function registerLabRoutes(
  app: FastifyInstance,
  deps: {
    cache: ReferenceCache;
    odata: ODataClient;
    labsCacheTtlMs?: number;
    now?: () => number;
  }
): void {
  const {
    cache,
    odata,
    labsCacheTtlMs = DEFAULT_LABS_CACHE_TTL_MS,
    now = () => Date.now(),
  } = deps;

  const labsCache = new Map<string, { expiresAt: number; data: PatientLabsResponse }>();
  const labsInFlight = new Map<string, Promise<PatientLabsResponse>>();

  function putLabsCache(key: string, data: PatientLabsResponse): void {
    if (labsCache.size >= MAX_LABS_CACHE && !labsCache.has(key)) {
      const oldest = labsCache.keys().next().value;
      if (oldest) labsCache.delete(oldest);
    }
    labsCache.set(key, { expiresAt: now() + labsCacheTtlMs, data });
  }

  /**
   * §5 GET /api/patients/:id/labs?episode=&mode=summary|full&refresh=1
   */
  app.get<{
    Params: { id: string };
    Querystring: { episode?: string; mode?: string; refresh?: string };
  }>("/api/patients/:id/labs", async (req, reply) => {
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
      labsCache.delete(summaryKey);
      labsCache.delete(fullKey);
    } else {
      const hit = labsCache.get(cacheKey);
      if (hit && hit.expiresAt > now()) return hit.data;
      // Full cached data strictly satisfies summary requests with 0 extra OData calls
      if (mode === "summary") {
        const fullHit = labsCache.get(fullKey);
        if (fullHit && fullHit.expiresAt > now()) return fullHit.data;
      }
    }

    const existing =
      labsInFlight.get(cacheKey) ??
      (!forceRefresh && mode === "summary" ? labsInFlight.get(fullKey) : undefined);
    if (existing) return existing;

    const regFilterParts = [`Пациент_Key eq guid'${patientId}'`, "Active eq true"];
    if (episodeFilter) regFilterParts.push(`МедицинскаяКарта_Key eq guid'${episodeFilter}'`);

    const promise = (async (): Promise<PatientLabsResponse> => {
      if (mode === "summary") {
        const summaryResp = await loadLabSummaryLive({
          patientId,
          episodeFilter,
          regFilter: regFilterParts.join(" and "),
          odata,
          labParamsById: snap.labParamsById,
          unitsById: snap.unitsById,
          templatesById: snap.templatesById,
          nomenclatureById: snap.nomenclatureById,
          now,
          buildPoints: buildPatientLabPoints,
        });
        putLabsCache(summaryKey, summaryResp);
        // When all episode Recorders were fetched, also populate full cache so opening ანალიზები makes 0 calls!
        if (summaryResp.isComplete) {
          putLabsCache(fullKey, summaryResp);
        } else if (forceRefresh) {
          labsCache.delete(fullKey);
        }
        return summaryResp;
      }

      const docFilterParts = [
        `Пациент_Key eq guid'${patientId}'`,
        "DeletionMark eq false",
        `CDAДокумент_Key eq guid'${EMPTY_GUID}'`,
      ];
      const deletedDocFilterParts = [
        `Пациент_Key eq guid'${patientId}'`,
        "DeletionMark eq true",
      ];
      if (episodeFilter) {
        docFilterParts.push(`МедицинскаяКарта_Key eq guid'${episodeFilter}'`);
        deletedDocFilterParts.push(`МедицинскаяКарта_Key eq guid'${episodeFilter}'`);
      }

      const [registerRows, docRows, deletedDocs] = await Promise.all([
        odata.getCollection<RawRegisterLabRow>(
          "InformationRegister_ПоказателиЗдоровья_RecordType",
          { filter: regFilterParts.join(" and ") }
        ),
        odata.getCollection<RawDocWithLabTabular>("Document_МедицинскийДокумент", {
          filter: docFilterParts.join(" and "),
          select: [
            "Ref_Key",
            "ШаблонМедицинскогоДокумента_Key",
            "ВыполненныеУслуги",
            "ПоказателиЗдоровья",
          ],
        }),
        odata.getCollection<{ Ref_Key: string }>("Document_МедицинскийДокумент", {
          filter: deletedDocFilterParts.join(" and "),
          select: ["Ref_Key"],
        }),
      ]);

      const points = buildPatientLabPoints({
        registerRows,
        docRows,
        deletedDocIds: new Set(deletedDocs.map(d => d.Ref_Key)),
        labParamsById: snap.labParamsById,
        unitsById: snap.unitsById,
        templatesById: snap.templatesById,
        nomenclatureById: snap.nomenclatureById,
      });

      const fullResp: PatientLabsResponse = {
        patientId,
        episodeId: episodeFilter,
        points,
        summaryOnly: false,
        isComplete: true,
        fetchedAt: new Date(now()).toISOString(),
      };
      putLabsCache(fullKey, fullResp);
      labsCache.delete(summaryKey);
      return fullResp;
    })().finally(() => {
      labsInFlight.delete(cacheKey);
    });

    labsInFlight.set(cacheKey, promise);
    return promise;
  });
}
