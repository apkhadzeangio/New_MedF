import type { FastifyInstance } from "fastify";
import { EMPTY_GUID, type TitleSheetResponse } from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import type { RawDiagnosisRegisterRow, RawHospitalizationLinkRow } from "./diagnosisBuilder.ts";
import { buildTitleSheet, type RawRow } from "./titleSheetBuilder.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_TITLE_SHEET_TTL_MS = 30_000;
const MAX_TITLE_SHEET_CACHE = 40;
const MAX_GEN_KEYS = 200;
const CATALOG_TTL_MS = 6 * 3_600_000;

// Independent 1C InformationRegister has NO Active column; requesting it causes HTTP 400.
const ATTENDING_SELECT = ["Period", "МедицинскаяКарта_Key", "ЛечащийВрач_Key"];
const DIAG_REG_SELECT = [
  "Period", "Recorder", "Recorder_Type", "LineNumber", "Active",
  "Пациент_Key", "МедицинскаяКарта_Key", "ТипДиагноза",
  "Диагноз_Key", "ДиагнозПроизвольно", "бит_Болезнь_Key",
];
const MOVEMENT_SELECT = [
  "Period", "Active", "МедицинскаяКарта_Key", "ТипДвижения", "Подразделение_Key", "Палата_Key",
];

class TitleSheetUpstreamError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "TitleSheetUpstreamError";
    this.statusCode = statusCode;
  }
}

function isSchemaOrNotFoundError(err: unknown): boolean {
  return /HTTP\s+(?:400|404)\b/i.test(err instanceof Error ? err.message : String(err));
}

function validGuid(v: unknown): string {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s && s !== EMPTY_GUID && GUID_RE.test(s) ? s : "";
}

function pickLatestActiveDoc(rows: RawRow[]): RawRow | null {
  return rows
    .filter(r => r.DeletionMark !== true)
    .sort((a, b) => String(b.Date ?? "").localeCompare(String(a.Date ?? "")))[0] ?? null;
}

class BoundedTtlLookup {
  private readonly map = new Map<string, { expiresAt: number; value: string }>();
  private readonly ttlMs: number;
  private readonly max: number;
  constructor(ttlMs = CATALOG_TTL_MS, max = 400) { this.ttlMs = ttlMs; this.max = max; }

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

/**
 * Strictly READ-ONLY `GET /api/patients/:id/episodes/:episodeId/title-sheet`
 * Form N 108/ნ (Title Sheet) with 30s bounded LRU cache (max 40), in-flight dedupe,
 * `?refresh=1`, strict episode isolation, and upstream outage protection.
 */
export function registerTitleSheetRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; odata: ODataClient; titleSheetTtlMs?: number; now?: () => number }
): void {
  const { cache, odata, titleSheetTtlMs = DEFAULT_TITLE_SHEET_TTL_MS, now = () => Date.now() } = deps;

  const sheetCache = new Map<string, { expiresAt: number; data: TitleSheetResponse }>();
  const inFlight = new Map<string, Promise<TitleSheetResponse | null>>();
  const refreshInFlight = new Map<string, Promise<TitleSheetResponse | null>>();
  const generation = new Map<string, number>();

  const lookups = {
    classifiers: new BoundedTtlLookup(),
    agreements: new BoundedTtlLookup(),
    operations: new BoundedTtlLookup(),
    contractors: new BoundedTtlLookup(),
    deptHeads: new BoundedTtlLookup(),
  };

  function putSheetCache(key: string, data: TitleSheetResponse): void {
    if (sheetCache.size >= MAX_TITLE_SHEET_CACHE && !sheetCache.has(key)) {
      const oldest = sheetCache.keys().next().value;
      if (oldest) sheetCache.delete(oldest);
    }
    sheetCache.set(key, { expiresAt: now() + titleSheetTtlMs, data });
  }

  function bumpGen(key: string): void {
    if (!generation.has(key) && generation.size >= MAX_GEN_KEYS) {
      const oldest = generation.keys().next().value;
      if (oldest) generation.delete(oldest);
    }
    generation.set(key, (generation.get(key) ?? 0) + 1);
  }

  const safeCollection = async <T = RawRow>(
    entity: string,
    opts?: { filter?: string; select?: string[]; top?: number }
  ): Promise<{ rows: T[]; failed: boolean }> => {
    try {
      return { rows: await odata.getCollection<T>(entity, opts), failed: false };
    } catch (err) {
      return { rows: [], failed: !isSchemaOrNotFoundError(err) };
    }
  };

  const safeEntity = async <T = RawRow>(
    entity: string,
    guid: string,
    select?: string[]
  ): Promise<{ row: T | null; transientError: boolean }> => {
    if (!guid) return { row: null, transientError: false };
    try {
      return { row: await odata.getEntityByGuid<T>(entity, guid, select), transientError: false };
    } catch (err) {
      return { row: null, transientError: !isSchemaOrNotFoundError(err) };
    }
  };

  async function resolveCatalogDescs(
    entitySet: string,
    guids: Iterable<string>,
    store: BoundedTtlLookup,
    nowMs: number
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const missing: string[] = [];
    for (const raw of guids) {
      const id = validGuid(raw);
      if (!id || out.has(id)) continue;
      const cached = store.get(id, nowMs);
      if (cached !== undefined) { if (cached) out.set(id, cached); }
      else missing.push(id);
    }
    await Promise.all(
      missing.map(async id => {
        const res = await safeEntity<{ Description?: string }>(entitySet, id, ["Ref_Key", "Description"]);
        if (res.transientError) return; // Never poison 6h cache with "" during 5xx/timeout outage
        const desc = (res.row?.Description ?? "").replace(/\s+/g, " ").trim();
        store.set(id, desc, nowMs);
        if (desc) out.set(id, desc);
      })
    );
    return out;
  }

  async function resolveDeptHead(
    deptId: string,
    emp: Map<string, string>,
    usr: Map<string, string>,
    nowMs: number
  ): Promise<string> {
    if (!deptId) return "";
    const cached = lookups.deptHeads.get(deptId, nowMs);
    if (cached !== undefined) return cached;
    const res = await safeEntity<{ ТекущийРуководитель_Key?: string }>(
      "Catalog_СтруктураПредприятия", deptId, ["Ref_Key", "Description", "ТекущийРуководитель_Key"]
    );
    if (res.transientError) return "";
    const k = validGuid(res.row?.ТекущийРуководитель_Key);
    const raw = k ? (emp.get(k) || usr.get(k) || "").trim() : "";
    const clean = raw === "<Не указан>" || raw === "<არ არის მითითებული>" ? "" : raw;
    lookups.deptHeads.set(deptId, clean, nowMs);
    return clean;
  }

  async function fetchTitleSheetLive(patientId: string, episodeId: string): Promise<TitleSheetResponse | null> {
    const patient = await cache.ensurePatientById(patientId, { refreshCards: true });
    if (!patient) return null;
    const snap = cache.data;
    const card = snap.cardsById.get(episodeId);
    if (card && card.patientId !== patientId) return null;

    const cardFilter = `МедицинскаяКарта_Key eq guid'${episodeId}' and DeletionMark eq false`;
    const cardRegFilter = `МедицинскаяКарта_Key eq guid'${episodeId}'`;
    const patFilter = `Пациент_Key eq guid'${patientId}'`;

    const [
      demRes, passRes, contactRes, addrRes, f66Res, hospRes, vypRes,
      transRes, moveRes, diagRes, agrRes, opRes, attRes,
    ] = await Promise.all([
      safeCollection("InformationRegister_ДанныеПациентов_RecordType", { filter: patFilter }),
      safeCollection("InformationRegister_ПаспортныеДанныеПациентов_RecordType", { filter: patFilter }),
      safeCollection("InformationRegister_КонтактнаяИнформацияПациента_RecordType", { filter: patFilter }),
      safeCollection("InformationRegister_АдресПациента_RecordType", { filter: patFilter }),
      safeCollection("Document_Форма066у", { filter: cardFilter }),
      safeCollection("Document_Госпитализация", { filter: `${patFilter} and DeletionMark eq false` }),
      safeCollection("Document_ВыпискаИзСтационара", { filter: cardFilter }),
      safeCollection("Document_ПереводПациентаВДругоеОтделение", { filter: cardFilter }),
      safeCollection("InformationRegister_ДвижениеПациентовВСтационаре_RecordType", { filter: cardRegFilter, select: MOVEMENT_SELECT }),
      safeCollection<RawDiagnosisRegisterRow>("InformationRegister_СведенияОДиагнозахПациентов_RecordType", { filter: `${patFilter} and Active eq true`, select: DIAG_REG_SELECT }),
      safeCollection("InformationRegister_ИспользуемоеСоглашениеСтационар_RecordType", { filter: cardRegFilter }),
      safeCollection("Document_ЖурналОпераций", { filter: cardFilter }),
      safeCollection("InformationRegister_ЛечащиеВрачи_RecordType", { filter: cardRegFilter, select: ATTENDING_SELECT }),
    ]);

    // M2: If ALL core clinical queries failed with upstream/network errors, fail loudly (never cache blank sheet)
    if (
      demRes.failed && f66Res.failed && hospRes.failed &&
      vypRes.failed && moveRes.failed && diagRes.failed
    ) {
      throw new TitleSheetUpstreamError(503, "1C სერვერი დროებით მიუწვდომელია, გთხოვთ სცადოთ მოგვიანებით");
    }

    const demographics = demRes.rows;
    const f66Rows = f66Res.rows;
    const hospRows = hospRes.rows;
    const vypRows = vypRes.rows;
    const movements = moveRes.rows;
    const agreements = agrRes.rows;
    const operationDocs = opRes.rows;

    const form066 = pickLatestActiveDoc(f66Rows);
    const discharge = pickLatestActiveDoc(vypRows);
    const hospitalization = pickLatestActiveDoc(hospRows.filter(h => validGuid(h.МедицинскаяКарта_Key) === episodeId));

    // C1: Strict episode isolation — never fall back to unlinked admissions from arbitrary episodes
    const admKey = validGuid(hospitalization?.Основание_Key);
    let admission: RawRow | null = null;
    if (admKey) {
      admission = (await safeEntity("Document_ПоступлениеПациентаВСтационар", admKey)).row;
    } else {
      const admRes = await safeCollection("Document_ПоступлениеПациентаВСтационар", { filter: `${patFilter} and DeletionMark eq false` });
      const matched = admRes.rows.filter(a => validGuid(a.МедицинскаяКарта_Key) === episodeId);
      admission = matched.length > 0 ? pickLatestActiveDoc(matched) : null;
    }

    const nowMs = now();
    const classifierKeys = new Set<string>();
    const agreementKeys = new Set<string>();
    const opCatalogKeys = new Set<string>();
    const contractorKeys = new Set<string>();
    const addIf = (set: Set<string>, v: unknown) => { const g = validGuid(v); if (g) set.add(g); };

    for (const r of [form066, hospitalization, admission]) {
      if (!r) continue;
      addIf(classifierKeys, r.бит_ГруппаКровиРезус_Key ?? r.ГруппаКровиРезус_Key ?? r.ГруппаКрови_Key);
      addIf(classifierKeys, r.ВидТранспортировки_Key ?? r.СпособТранспортировки_Key);
      addIf(classifierKeys, r.КемДоставлен_Key ?? r.КаналГоспитализации_Key);
      addIf(classifierKeys, r.СемейноеПоложение_Key);
      addIf(agreementKeys, r.Соглашение_Key);
      addIf(contractorKeys, r.Страховщик_Key ?? r.СтраховаяОрганизация_Key ?? r.СтраховаяКомпания_Key);
      addIf(contractorKeys, r.КемНаправлен_Key ?? r.НаправившееУчреждение_Key ?? r.НаправившаяОрганизация_Key);
    }
    for (const d of demographics) addIf(classifierKeys, d.СемейноеПоложение_Key);
    for (const a of agreements) addIf(agreementKeys, a.Соглашение_Key);
    for (const op of operationDocs) {
      addIf(opCatalogKeys, op.ОперативноеВмешательство_Key ?? op.Операция_Key ?? op.Вмешательство_Key);
      addIf(classifierKeys, op.ВидОбезболивания_Key ?? op.ВидАнестезии_Key ?? op.Анестезия_Key);
    }
    for (const tab of [discharge?.ДанныеОпераций, form066?.ХирургическиеОперации]) {
      if (Array.isArray(tab)) {
        for (const item of tab) {
          if (item && typeof item === "object") {
            const r = item as RawRow;
            addIf(opCatalogKeys, r.ОперативноеВмешательство_Key ?? r.Операция_Key ?? r.Вмешательство_Key);
            addIf(classifierKeys, r.ВидОбезболивания_Key ?? r.ВидАнестезии_Key);
          }
        }
      }
    }

    // Minor #4: Sort active movements descending by Period (matching titleSheetBuilder.ts)
    const latestActiveMove = [...movements]
      .filter(m => m.Active !== false)
      .sort((a, b) => String(b.Period ?? "").localeCompare(String(a.Period ?? "")))[0];
    const deptId =
      validGuid(hospitalization?.Подразделение_Key ?? hospitalization?.Отделение_Key) ||
      validGuid(admission?.Подразделение_Key ?? admission?.Отделение_Key) ||
      validGuid(form066?.Подразделение_Key ?? form066?.Отделение_Key) ||
      validGuid(latestActiveMove?.Подразделение_Key);

    const [classifiersById, agreementsById, operationsCatalogById, contractorsById, departmentHead] =
      await Promise.all([
        resolveCatalogDescs("Catalog_бит_ЗначенияКлассификаторовМинздрав", classifierKeys, lookups.classifiers, nowMs),
        resolveCatalogDescs("Catalog_СоглашенияСКлиентами", agreementKeys, lookups.agreements, nowMs),
        resolveCatalogDescs("Catalog_ОперативныеВмешательства", opCatalogKeys, lookups.operations, nowMs),
        resolveCatalogDescs("Catalog_Контрагенты", contractorKeys, lookups.contractors, nowMs),
        resolveDeptHead(deptId, snap.employeesById, snap.usersById, nowMs),
      ]);

    const hospitalizationLinks: RawHospitalizationLinkRow[] = hospRows.map(h => ({
      Ref_Key: String(h.Ref_Key ?? ""),
      Date: typeof h.Date === "string" ? h.Date : undefined,
      DeletionMark: Boolean(h.DeletionMark),
      ДатаГоспитализации: typeof h.ДатаГоспитализации === "string" ? h.ДатаГоспитализации : undefined,
      МедицинскаяКарта_Key: typeof h.МедицинскаяКарта_Key === "string" ? h.МедицинскаяКарта_Key : undefined,
      Основание_Key: typeof h.Основание_Key === "string" ? h.Основание_Key : undefined,
    }));

    return buildTitleSheet({
      patientId, episodeId, fetchedAt: new Date(nowMs).toISOString(), now: new Date(nowMs),
      patient, card, patientCards: snap.cardsByPatientId.get(patientId) ?? [],
      isStationaryCard: c => cache.getCardKindGe(c).isStationary,
      demographics, passports: passRes.rows, contacts: contactRes.rows, addresses: addrRes.rows,
      form066, hospitalization, admission, discharge,
      transfers: transRes.rows, movements, diagnoses: diagRes.rows, hospitalizationLinks,
      agreements, operationDocs, attendingRows: attRes.rows,
      departmentsById: snap.departmentsById, roomsById: snap.roomsById,
      employeesById: snap.employeesById, usersById: snap.usersById,
      icd10ById: snap.icd10ById, ncspById: snap.ncspById, nomenclatureById: snap.nomenclatureById,
      cardsById: snap.cardsById, classifiersById, agreementsById, operationsCatalogById, contractorsById,
      departmentHead,
    });
  }

  app.get<{
    Params: { id: string; episodeId: string };
    Querystring: { refresh?: string };
  }>("/api/patients/:id/episodes/:episodeId/title-sheet", async (req, reply) => {
    if (cache.status !== "ready") return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    const patientId = req.params.id.trim().toLowerCase();
    const episodeId = req.params.episodeId.trim().toLowerCase();
    if (!GUID_RE.test(patientId)) return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    if (!GUID_RE.test(episodeId)) return reply.status(400).send({ error: "არასწორი ისტორიის იდენტიფიკატორი" });

    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const key = `${patientId}:${episodeId}`;
    let promise: Promise<TitleSheetResponse | null>;

    if (!forceRefresh) {
      const hit = sheetCache.get(key);
      if (hit && hit.expiresAt > now()) return hit.data;
      promise = refreshInFlight.get(key) ?? inFlight.get(key) ?? (() => {
        const genAtStart = generation.get(key) ?? 0;
        const p = fetchTitleSheetLive(patientId, episodeId)
          .then(res => { if (res && (generation.get(key) ?? 0) === genAtStart) putSheetCache(key, res); return res; })
          .finally(() => { inFlight.delete(key); });
        inFlight.set(key, p);
        return p;
      })();
    } else {
      bumpGen(key);
      sheetCache.delete(key);
      promise = refreshInFlight.get(key) ?? (() => {
        const p = fetchTitleSheetLive(patientId, episodeId)
          .then(res => { if (res) putSheetCache(key, res); return res; })
          .finally(() => { refreshInFlight.delete(key); });
        refreshInFlight.set(key, p);
        return p;
      })();
    }

    try {
      const result = await promise;
      if (!result) return reply.status(404).send({ error: "პაციენტი ან ისტორია ვერ მოიძებნა" });
      return result;
    } catch (err) {
      if (err instanceof TitleSheetUpstreamError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });
}
