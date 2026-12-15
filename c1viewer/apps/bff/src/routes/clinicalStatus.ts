import type { FastifyInstance } from "fastify";
import { isEmpty1cDate, type PatientClinicalStatusResponse } from "@1c-to-1r/shared";
import { formatLocal1cDateTime, type ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  buildDischargeEhrStatus, buildMedicationsList, buildOrdersList, buildPatientConditionInfo,
  buildRadiationSummary, buildTransfersList, mapOrderStatus, pickBestForm066,
  selectEpisodeDocsForRegisters, validGuid,
  type RawAdditionalMedDocRow, type RawDischargeClinicalRow, type RawDocNumberingRow,
  type RawEhrHistoryRow, type RawEpisodeTransferRow, type RawForm066ClinicalRow,
  type RawMedDocRow, type RawMedicationRow, type RawPatientStationaryRow,
  type RawServiceStatusOrderRow, type TerraLabOrderInfo,
} from "./clinicalStatusBuilder.ts";

export const DEFAULT_CLINICAL_STATUS_TTL_MS = 60_000;
export const GUID_CHUNK_SIZE = 4;
const MAX_STATUS_CACHE = 300, MAX_GEN_KEYS = 400, MAX_CATALOG_ENTRIES = 2_000;
const CATALOG_TTL_MS = 6 * 3_600_000, RECENT_GLOBAL_TTL_MS = 120_000, RECENT_DAYS_MS = 14 * 86_400_000;
const MAX_MED_RAD_DOCS = 24, MAX_NUM_MD_DOCS = 12;

const MED_DOC_SELECT = [
  "Ref_Key", "Date", "Posted", "ШаблонМедицинскогоДокумента_Key",
  "CDAДокумент_Key", "бит_Автор_Key", "Ответственный_Key",
];
const ORDER_STATUS_SELECT = [
  "УникальныйИдентификаторУслуги", "СтатусУслуги", "Номенклатура_Key",
  "ЗапланированноеВремя", "ДатаВыполнения", "ЦИТО",
  "Документ", "Документ_Type",
];
const FORM066_SELECT = [
  "Ref_Key", "Date", "Posted", "ДатаВыписки",
  "бит_EHRID", "бит_ДатаУспешнойОтправки", "бит_СтатусИстории_Key", "бит_ОтброшеннаяИстория",
];
const DISCHARGE_SELECT = ["Ref_Key", "Date", "Posted", "ДатаВыписки", "бит_Заблокировано", "Комментарий"];
const TRANSFER_SELECT = ["Ref_Key", "Date", "Posted", "ПодразделениеПриемник_Key", "Статус", "Комментарий"];
const CONDITION_SELECT = ["Period", "Состояние", "Транспортабельность", "ТребуетсяЛН"];
const RADIATION_SELECT = ["МедицинскийДокумент_Key", "Радиация", "ФИОВрача3_Key"];
const NUM_MD_SELECT = ["Документ_Key", "Номер", "ДатаСоздания"];
const TERRALAB_SELECT = ["Period", "УникальныйИдентификаторУслуги", "ШтрихКодБиоматериала", "Статус"];
const EHR_HIST_SELECT = ["Period", "Документ", "УспешнаяОтправка", "ОтветСодержитОшибки", "ТекстОшибки", "EHRID"];

interface RawTerraLabRow {
  Period?: string; УникальныйИдентификаторУслуги?: string; ШтрихКодБиоматериала?: string; Статус?: string;
}

class ClinicalStatusHttpError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "ClinicalStatusHttpError";
    this.statusCode = statusCode;
  }
}

function isUnauthorizedError(err: unknown): boolean {
  return (err instanceof ClinicalStatusHttpError && err.statusCode === 401) ||
    /\bHTTP\s+401\b/i.test(err instanceof Error ? err.message : String(err));
}
function isTimeoutError(err: unknown): boolean {
  return /timeout|aborted|timed out/i.test(err instanceof Error ? err.message : String(err));
}
function chunkIds(ids: string[], size = GUID_CHUNK_SIZE): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

class BoundedTtlLookup {
  private readonly map = new Map<string, { expiresAt: number; value: string }>();
  private readonly ttlMs: number;
  private readonly max: number;
  constructor(ttlMs = CATALOG_TTL_MS, max = MAX_CATALOG_ENTRIES) { this.ttlMs = ttlMs; this.max = max; }
  get(key: string, nowMs: number): string | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= nowMs) { this.map.delete(key); return undefined; }
    return hit.value;
  }
  set(key: string, value: string, nowMs: number): void {
    if (this.map.size >= this.max && !this.map.has(key)) {
      const oldest = this.map.keys().next().value;
      if (oldest) this.map.delete(oldest);
    }
    this.map.set(key, { expiresAt: nowMs + this.ttlMs, value });
  }
}

class RecentGlobalCache<T> {
  private entry: { expiresAt: number; value: T } | null = null;
  private inFlight: Promise<T> | null = null;
  private gen = 0;
  private readonly ttlMs: number;
  constructor(ttlMs = RECENT_GLOBAL_TTL_MS) { this.ttlMs = ttlMs; }

  async get(forceRefresh: boolean, nowMs: number, fetcher: () => Promise<T>): Promise<T> {
    if (!forceRefresh) {
      if (this.entry && this.entry.expiresAt > nowMs) return this.entry.value;
      if (this.inFlight) return this.inFlight;
    } else {
      this.gen++;
      this.entry = null;
    }
    const myGen = this.gen;
    const p = fetcher()
      .then(val => {
        if (this.gen === myGen) this.entry = { expiresAt: nowMs + this.ttlMs, value: val };
        return val;
      })
      .finally(() => { if (this.inFlight === p) this.inFlight = null; });
    this.inFlight = p;
    return p;
  }
}

function indexTerraLabRows(rows: RawTerraLabRow[]): Map<string, TerraLabOrderInfo> {
  const byUid = new Map<string, { period: string; info: TerraLabOrderInfo }>();
  for (const r of rows) {
    const uid = validGuid(r.УникальныйИдентификаторУслуги);
    if (!uid) continue;
    const period = String(r.Period ?? "");
    const prev = byUid.get(uid);
    if (!prev || period.localeCompare(prev.period) >= 0) {
      byUid.set(uid, { period, info: { status: (r.Статус ?? "").trim(), barcode: (r.ШтрихКодБиоматериала ?? "").trim() } });
    }
  }
  const out = new Map<string, TerraLabOrderInfo>();
  for (const [k, v] of byUid) out.set(k, v.info);
  return out;
}

/**
 * Strictly READ-ONLY `GET /api/patients/:id/episodes/:episodeId/clinical-status`
 * Aggregates medications, service orders (+ TerraLab), discharge/Form 100/Form 066 EHR status,
 * radiation dose, stationary condition, and department transfers.
 */
export function registerClinicalStatusRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; odata: ODataClient; ttlMs?: number; now?: () => number }
): void {
  const { cache, odata, ttlMs = DEFAULT_CLINICAL_STATUS_TTL_MS, now = () => Date.now() } = deps;
  const statusCache = new Map<string, { expiresAt: number; data: PatientClinicalStatusResponse }>();
  const inFlight = new Map<string, Promise<PatientClinicalStatusResponse>>();
  const refreshInFlight = new Map<string, Promise<PatientClinicalStatusResponse>>();
  const generation = new Map<string, number>();

  const catalogs = {
    drugs: new BoundedTtlLookup(), mnn: new BoundedTtlLookup(),
    schedules: new BoundedTtlLookup(), routes: new BoundedTtlLookup(), units: new BoundedTtlLookup(),
  };
  const terralabCache = new RecentGlobalCache<Map<string, TerraLabOrderInfo>>();
  const ehrHistoryCache = new RecentGlobalCache<RawEhrHistoryRow[]>();

  function putStatusCache(key: string, data: PatientClinicalStatusResponse): void {
    if (statusCache.size >= MAX_STATUS_CACHE && !statusCache.has(key)) {
      const oldest = statusCache.keys().next().value;
      if (oldest) statusCache.delete(oldest);
    }
    statusCache.set(key, { expiresAt: now() + ttlMs, data });
  }
  function bumpGen(key: string): void {
    if (!generation.has(key) && generation.size >= MAX_GEN_KEYS) {
      const oldest = generation.keys().next().value;
      if (oldest) generation.delete(oldest);
    }
    generation.set(key, (generation.get(key) ?? 0) + 1);
  }

  async function safeFetch<T>(fn: () => Promise<T>, fallback: T): Promise<{ ok: boolean; data: T; timedOut: boolean }> {
    try { return { ok: true, data: await fn(), timedOut: false }; }
    catch (err) {
      if (isUnauthorizedError(err)) throw new ClinicalStatusHttpError(401, "1C ავტორიზაციის შეცდომა (HTTP 401)");
      return { ok: false, data: fallback, timedOut: isTimeoutError(err) };
    }
  }

  async function fetchChunked<T>(entity: string, keyField: string, ids: string[], select?: string[]): Promise<{ rows: T[]; failed: boolean }> {
    if (ids.length === 0) return { rows: [], failed: false };
    const results = await Promise.all(
      chunkIds(ids, GUID_CHUNK_SIZE).map(group =>
        safeFetch(() => odata.getCollection<T>(entity, {
          filter: group.map(id => `${keyField} eq guid'${id}'`).join(" or "),
          ...(select ? { select } : {}),
        }), [] as T[])
      )
    );
    const rows: T[] = [];
    let failed = false;
    for (const r of results) { if (!r.ok) failed = true; else rows.push(...r.data); }
    return { rows, failed };
  }

  async function resolveCatalogChunked(
    entity: string, ids: Iterable<string>, store: BoundedTtlLookup, nowMs: number
  ): Promise<{ map: Map<string, string>; failed: boolean }> {
    const map = new Map<string, string>();
    const missingSet = new Set<string>();
    for (const raw of ids) {
      const id = validGuid(raw);
      if (!id || map.has(id)) continue;
      const cached = store.get(id, nowMs);
      if (cached !== undefined) { if (cached) map.set(id, cached); } else missingSet.add(id);
    }
    if (missingSet.size === 0) return { map, failed: false };

    let failed = false;
    await Promise.all(
      chunkIds([...missingSet], GUID_CHUNK_SIZE).map(async group => {
        const res = await safeFetch(() => odata.getCollection<{ Ref_Key?: string; Description?: string }>(entity, {
          filter: group.map(id => `Ref_Key eq guid'${id}'`).join(" or "), select: ["Ref_Key", "Description"],
        }), []);
        if (!res.ok) { failed = true; return; }
        const returned = new Map<string, string>();
        for (const r of res.data) {
          const id = validGuid(r.Ref_Key);
          if (id) returned.set(id, (r.Description ?? "").replace(/\s+/g, " ").trim());
        }
        for (const id of group) {
          const desc = returned.get(id) ?? "";
          store.set(id, desc, nowMs);
          if (desc) map.set(id, desc);
        }
      })
    );
    return { map, failed };
  }

  async function fetchClinicalStatusLive(
    patientId: string, episodeId: string, forceRefresh: boolean
  ): Promise<PatientClinicalStatusResponse> {
    const snap = cache.data;
    const nowMs = now();
    const warnings: string[] = [];
    const activeCardFilter = `МедицинскаяКарта_Key eq guid'${episodeId}' and DeletionMark eq false`;

    const [docsRes, ordersRes, form066Res, dischargeRes, transfersRes, conditionRes] = await Promise.all([
      safeFetch(() => odata.getCollection<RawMedDocRow>("Document_МедицинскийДокумент", { filter: activeCardFilter, select: MED_DOC_SELECT }), []),
      safeFetch(() => odata.getCollection<RawServiceStatusOrderRow>("InformationRegister_СтатусыУслуг", { filter: `МедицинскаяКарта_Key eq guid'${episodeId}'`, select: ORDER_STATUS_SELECT }), []),
      safeFetch(() => odata.getCollection<RawForm066ClinicalRow>("Document_Форма066у", { filter: activeCardFilter, select: FORM066_SELECT }), []),
      safeFetch(() => odata.getCollection<RawDischargeClinicalRow>("Document_ВыпискаИзСтационара", { filter: activeCardFilter, select: DISCHARGE_SELECT }), []),
      safeFetch(() => odata.getCollection<RawEpisodeTransferRow>("Document_ПереводПациентаВДругоеОтделение", { filter: activeCardFilter, select: TRANSFER_SELECT }), []),
      safeFetch(() => odata.getCollection<RawPatientStationaryRow>("InformationRegister_ДанныеПациентовСтационар_RecordType/SliceLast()", { filter: `Пациент_Key eq guid'${patientId}'`, select: CONDITION_SELECT }), []),
    ]);

    const coreResults = [docsRes, ordersRes, form066Res, dischargeRes, transfersRes, conditionRes];
    if (coreResults.every(r => !r.ok)) {
      const anyTimedOut = coreResults.some(r => r.timedOut);
      throw new ClinicalStatusHttpError(anyTimedOut ? 504 : 502, anyTimedOut ? "1C სერვერის მოლოდინის დრო ამოიწურა" : "1C სერვერი დროებით მიუწვდომელია");
    }
    if (!docsRes.ok) warnings.push("სამედიცინო დოკუმენტების სია დროებით მიუწვდომელია");
    if (!ordersRes.ok) warnings.push("მომსახურებების სტატუსები დროებით მიუწვდომელია");
    if (!form066Res.ok) warnings.push("ფორმა 066/უ დროებით მიუწვდომელია");
    if (!dischargeRes.ok) warnings.push("გაწერის დოკუმენტი დროებით მიუწვდომელია");
    if (!transfersRes.ok) warnings.push("გადაყვანების სია დროებით მიუწვდომელია");
    if (!conditionRes.ok) warnings.push("პაციენტის მდგომარეობა დროებით მიუწვდომელია");

    const { docMetaById, medRadDocIds, numMdDocIds } = selectEpisodeDocsForRegisters(
      docsRes.data, snap.templatesById, MAX_MED_RAD_DOCS, MAX_NUM_MD_DOCS
    );
    const since14d = formatLocal1cDateTime(new Date(nowMs - RECENT_DAYS_MS));
    const hasActiveOrders = ordersRes.data.some(r => mapOrderStatus(r.СтатусУслуги).code !== "cancelled");
    const bestForm066 = pickBestForm066(form066Res.data);
    const needEhrHistory = Boolean(
      bestForm066 && !(bestForm066.бит_EHRID ?? "").trim() && isEmpty1cDate(bestForm066.бит_ДатаУспешнойОтправки)
    );

    const [medsRes, radRes, numMdRes, terralabRes, ehrHistRes] = await Promise.all([
      // Omit $select on бит_ЛекарственныеНазначения: all 16 columns are scalar, keeping chunk=4 URL ~973 chars (< IIS 2048).
      fetchChunked<RawMedicationRow>("InformationRegister_бит_ЛекарственныеНазначения", "МедицинскийДокумент_Key", medRadDocIds),
      fetchChunked<RawAdditionalMedDocRow>("InformationRegister_бит_ДополнительныеДанныеМедДокумента", "МедицинскийДокумент_Key", medRadDocIds, RADIATION_SELECT),
      fetchChunked<RawDocNumberingRow>("InformationRegister_бит_НумерацияМД", "Документ_Key", numMdDocIds, NUM_MD_SELECT),
      hasActiveOrders
        ? safeFetch(() => terralabCache.get(forceRefresh, nowMs, async () =>
            indexTerraLabRows(await odata.getCollection<RawTerraLabRow>("InformationRegister_бит_РеестрЗаказов", { filter: `Period ge datetime'${since14d}'`, select: TERRALAB_SELECT }))
          ), new Map<string, TerraLabOrderInfo>())
        : Promise.resolve({ ok: true, data: new Map<string, TerraLabOrderInfo>(), timedOut: false }),
      needEhrHistory
        ? safeFetch(() => ehrHistoryCache.get(forceRefresh, nowMs, () =>
            odata.getCollection<RawEhrHistoryRow>("InformationRegister_бит_ИсторияОбменаМинздрав", { filter: `Period ge datetime'${since14d}'`, select: EHR_HIST_SELECT })
          ), [] as RawEhrHistoryRow[])
        : Promise.resolve({ ok: true, data: [] as RawEhrHistoryRow[], timedOut: false }),
    ]);

    if (medsRes.failed) warnings.push("მედიკამენტების რეგისტრი დროებით მიუწვდომელია");
    if (radRes.failed) warnings.push("რადიაციის მონაცემები დროებით მიუწვდომელია");
    if (numMdRes.failed) warnings.push("ფორმა 100 ნუმერაცია დროებით მიუწვდომელია");
    if (!terralabRes.ok) warnings.push("TerraLab სტატუსები დროებით მიუწვდომელია");
    if (!ehrHistRes.ok) warnings.push("EHR გაგზავნის ჟურნალი დროებით მიუწვდომელია");

    const drugIds = new Set<string>(), mnnIds = new Set<string>(), schedIds = new Set<string>(), routeIds = new Set<string>(), unitIds = new Set<string>();
    for (const m of medsRes.rows) {
      const drugType = (m.Назначение_Type ?? "").trim(), drugId = validGuid(m.Назначение ?? m.Назначение_Key);
      if (drugId && (!drugType || drugType.includes("ЛекарстваМинздрав"))) drugIds.add(drugId);
      const mnn = validGuid(m.ДействующееВещество_Key); if (mnn) mnnIds.add(mnn);
      const sc = validGuid(m.ГрафикНазначения_Key); if (sc) schedIds.add(sc);
      const rt = validGuid(m.СпособПрименения_Key); if (rt) routeIds.add(rt);
      const un = validGuid(m.ЕдиницаИзмерения_Key); if (un) unitIds.add(un);
    }

    const [drugCat, mnnCat, schedCat, routeCat, unitCat] = await Promise.all([
      resolveCatalogChunked("Catalog_бит_ЛекарстваМинздрав", drugIds, catalogs.drugs, nowMs),
      resolveCatalogChunked("Catalog_ДействующиеВеществаМНН", mnnIds, catalogs.mnn, nowMs),
      resolveCatalogChunked("Catalog_ГрафикиНазначений", schedIds, catalogs.schedules, nowMs),
      resolveCatalogChunked("Catalog_СпособыПрименения", routeIds, catalogs.routes, nowMs),
      resolveCatalogChunked("Catalog_ЕдиницыИзмерения", unitIds, catalogs.units, nowMs),
    ]);
    if (drugCat.failed || mnnCat.failed || schedCat.failed || routeCat.failed || unitCat.failed) {
      warnings.push("მედიკამენტების ცნობარი ნაწილობრივ მიუწვდომელია");
    }

    const { orders, summary: orderSummary } = buildOrdersList({
      rows: ordersRes.data, nomenclatureById: snap.nomenclatureById, terralabByUid: terralabRes.data,
    });

    return {
      patientId, episodeId, fetchedAt: new Date(nowMs).toISOString(), fromCache: false,
      condition: buildPatientConditionInfo(conditionRes.data),
      medications: buildMedicationsList({
        rows: medsRes.rows, drugNames: drugCat.map, mnnNames: mnnCat.map,
        scheduleNames: schedCat.map, routeNames: routeCat.map, unitNames: unitCat.map,
        nomenclatureById: snap.nomenclatureById, now: new Date(nowMs),
      }),
      orders, orderSummary,
      dischargeEhr: buildDischargeEhrStatus({
        numberingRows: numMdRes.rows, form066Rows: form066Res.data,
        ehrHistoryRows: ehrHistRes.data, dischargeRows: dischargeRes.data,
        statusesById: snap.statusesById, docMetaById,
      }),
      radiation: buildRadiationSummary({ rows: radRes.rows, docMetaById, employeesById: snap.employeesById, usersById: snap.usersById }),
      transfers: buildTransfersList({ rows: transfersRes.data, departmentsById: snap.departmentsById }),
      warnings,
    };
  }

  app.get<{
    Params: { id: string; episodeId: string };
    Querystring: { refresh?: string };
  }>("/api/patients/:id/episodes/:episodeId/clinical-status", async (req, reply) => {
    if (cache.status !== "ready") return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    const patientId = validGuid(req.params.id), episodeId = validGuid(req.params.episodeId);
    if (!patientId) return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    if (!episodeId) return reply.status(400).send({ error: "არასწორი ისტორიის იდენტიფიკატორი" });

    try {
      let snap = cache.data;
      if (!snap.cardsById.has(episodeId) || !snap.patientsById.has(patientId)) {
        await cache.ensureEntitiesById({ cardIds: [episodeId], patientIds: [patientId] });
        snap = cache.data;
      }
      if (!snap.patientsById.has(patientId)) return reply.status(404).send({ error: "პაციენტი ვერ მოიძებნა" });
      const card = snap.cardsById.get(episodeId);
      if (!card) return reply.status(404).send({ error: "ისტორია ვერ მოიძებნა" });
      if (card.patientId.toLowerCase() !== patientId) {
        return reply.status(404).send({ error: "ისტორია ამ პაციენტს არ ეკუთვნის" });
      }

      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const key = `${patientId}:${episodeId}`;
      if (!forceRefresh) {
        const hit = statusCache.get(key);
        if (hit && hit.expiresAt > now()) return { ...hit.data, fromCache: true };
        const existing = refreshInFlight.get(key) ?? inFlight.get(key);
        if (existing) return await existing;
        const genAtStart = generation.get(key) ?? 0;
        const p = fetchClinicalStatusLive(patientId, episodeId, false)
          .then(res => { if (res.warnings.length === 0 && (generation.get(key) ?? 0) === genAtStart) putStatusCache(key, res); return res; })
          .finally(() => { inFlight.delete(key); });
        inFlight.set(key, p);
        return await p;
      }

      bumpGen(key);
      statusCache.delete(key);
      const existingRefresh = refreshInFlight.get(key);
      if (existingRefresh) return await existingRefresh;
      const p = fetchClinicalStatusLive(patientId, episodeId, true)
        .then(res => { if (res.warnings.length === 0) putStatusCache(key, res); return res; })
        .finally(() => { refreshInFlight.delete(key); });
      refreshInFlight.set(key, p);
      return await p;
    } catch (err) {
      if (err instanceof ClinicalStatusHttpError) return reply.status(err.statusCode).send({ error: err.message });
      if (isUnauthorizedError(err)) return reply.status(401).send({ error: "1C ავტორიზაციის შეცდომა (HTTP 401)" });
      if (isTimeoutError(err)) return reply.status(504).send({ error: "1C სერვერის მოლოდინის დრო ამოიწურა" });
      return reply.status(502).send({ error: "1C სერვერი დროებით მიუწვდომელია" });
    }
  });
}
