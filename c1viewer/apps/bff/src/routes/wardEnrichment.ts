import { EMPTY_GUID, decode1cCdaBody } from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import type { RawDocWithLabTabular } from "./labSummary.ts";
import { extractDiagnosisFromCdaXml } from "./wardBuilder.ts";
import {
  buildWardCardSignals,
  buildWardLabSummary,
  type RawWardEnrichedDocRow,
  type WardCardSignals,
} from "./wardSignals.ts";

const BED_CATALOG_TTL_MS = 6 * 3_600_000;
const ATTENDING_TTL_MS = 5 * 60_000;
const MAX_ATTENDING_CACHE = 2_000;
const MAX_LAB_DOC_CACHE = 2_500;
const MAX_CDA_DIAG_CACHE = 800;

const BED_SELECT = ["Ref_Key", "Description", "DeletionMark"];
// Independent 1C InformationRegister (non-recorder-subordinate) has NO Active column; requesting it causes HTTP 400.
const ATTENDING_SELECT = ["Period", "МедицинскаяКарта_Key", "ЛечащийВрач_Key"];
const LAB_DOC_SELECT = [
  "Ref_Key", "DeletionMark", "ШаблонМедицинскогоДокумента_Key",
  "ВыполненныеУслуги", "ПоказателиЗдоровья",
];
export const ENRICHED_MED_DOC_SELECT = [
  "Ref_Key", "Date", "DataVersion", "Posted",
  "МедицинскаяКарта_Key", "ШаблонМедицинскогоДокумента_Key",
  "CDAДокумент_Key", "бит_Автор_Key", "Ответственный_Key", "DeletionMark",
];

interface RawBedRow { Ref_Key: string; Description?: string; DeletionMark?: boolean }
interface RawAttendingRow {
  Period: string;
  Active?: boolean;
  МедицинскаяКарта_Key: string;
  ЛечащийВрач_Key: string;
}

function isUnsupportedSchemaError(err: unknown): boolean {
  return /HTTP\s+(?:400|404)\b/i.test(err instanceof Error ? err.message : String(err));
}

function chunkIds(ids: string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

function cleanPersonName(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  return !s || s === "<Не указан>" || s === "<არ არის მითითებული>" ? "" : s;
}

/**
 * 6-hour cached lookup of `Catalog_ПаспортКоечногоФонда` (in-flight deduped, +0 GETs on routine refreshes).
 */
export class BedCatalogCache {
  private readonly ttlMs: number;
  private expiresAt = 0;
  private unsupported = false;
  private beds = new Map<string, string>();
  private inFlight: Promise<Map<string, string>> | null = null;

  constructor(ttlMs = BED_CATALOG_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  async getBedsMap(odata: ODataClient, nowMs = Date.now()): Promise<Map<string, string>> {
    if (this.unsupported || this.expiresAt > nowMs) return this.beds;
    if (this.inFlight) return this.inFlight;

    this.inFlight = odata
      .getCollection<RawBedRow>("Catalog_ПаспортКоечногоФонда", { select: BED_SELECT })
      .then(rows => {
        const next = new Map<string, string>();
        for (const r of rows) {
          if (r.DeletionMark) continue;
          const id = (r.Ref_Key ?? "").trim().toLowerCase();
          const desc = (r.Description ?? "").replace(/\s+/g, " ").trim();
          if (id && id !== EMPTY_GUID && desc) next.set(id, desc);
        }
        this.beds = next;
        this.expiresAt = nowMs + this.ttlMs;
        return next;
      })
      .catch(err => {
        if (isUnsupportedSchemaError(err)) {
          this.unsupported = true;
          this.beds = new Map();
        }
        return this.beds;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }
}

/**
 * 5-min per-card attending doctor cache from `InformationRegister_ЛечащиеВрачи_RecordType`
 * with process-level HTTP 400/404 circuit breaker (falls back cleanly to doc-author when unsupported).
 */
export class AttendingDoctorCache {
  private readonly ttlMs: number;
  private supported = true;
  private readonly entries = new Map<string, { expiresAt: number; doctorName: string }>();

  constructor(ttlMs = ATTENDING_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  get isSupported(): boolean {
    return this.supported;
  }

  async resolveForCards(params: {
    odata: ODataClient;
    cardIds: string[];
    employeesById: Map<string, string>;
    usersById: Map<string, string>;
    forceRefresh: boolean;
    nowMs: number;
  }): Promise<Map<string, string>> {
    const { odata, cardIds, employeesById, usersById, forceRefresh, nowMs } = params;
    const out = new Map<string, string>();
    if (!this.supported || cardIds.length === 0) return out;

    const toFetch: string[] = [];
    for (const rawCid of cardIds) {
      const cid = rawCid.trim().toLowerCase();
      if (!forceRefresh) {
        const hit = this.entries.get(cid);
        if (hit && hit.expiresAt > nowMs) {
          if (hit.doctorName) out.set(cid, hit.doctorName);
          continue;
        }
      }
      toFetch.push(cid);
    }

    for (const group of chunkIds(toFetch, 4)) {
      if (!this.supported) break;
      const filter = group.map(id => `МедицинскаяКарта_Key eq guid'${id}'`).join(" or ");
      let rows: RawAttendingRow[];
      try {
        rows = await odata.getCollection<RawAttendingRow>(
          "InformationRegister_ЛечащиеВрачи_RecordType",
          { filter, select: ATTENDING_SELECT }
        );
      } catch (err) {
        if (isUnsupportedSchemaError(err)) this.supported = false;
        break;
      }

      const byCard = new Map<string, RawAttendingRow[]>();
      for (const r of rows) {
        if (r.Active === false) continue;
        const cid = (r.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
        if (!cid) continue;
        const arr = byCard.get(cid);
        if (arr) arr.push(r);
        else byCard.set(cid, [r]);
      }

      for (const cid of group) {
        const arr = (byCard.get(cid) ?? []).sort((a, b) => (b.Period ?? "").localeCompare(a.Period ?? ""));
        let doctorName = "";
        for (const r of arr) {
          const docKey = (r.ЛечащийВрач_Key ?? "").trim();
          if (!docKey || docKey === EMPTY_GUID) continue;
          const resolved =
            cleanPersonName(employeesById.get(docKey)) || cleanPersonName(usersById.get(docKey));
          if (resolved) {
            doctorName = resolved;
            break;
          }
        }
        if (this.entries.size >= MAX_ATTENDING_CACHE && !this.entries.has(cid)) {
          const oldest = this.entries.keys().next().value;
          if (oldest) this.entries.delete(oldest);
        }
        this.entries.set(cid, { expiresAt: nowMs + this.ttlMs, doctorName });
        if (doctorName) out.set(cid, doctorName);
      }
    }
    return out;
  }
}

/**
 * DataVersion-keyed LRU cache (max 2,500 entries) for ward latest-24h lab doc tabular payloads.
 * Unchanged docs require 0 OData GETs across ward refreshes; transient fetch failures are never cached.
 */
export class LabDocSummaryCache {
  private readonly maxEntries: number;
  private readonly cache = new Map<string, RawDocWithLabTabular>();

  constructor(maxEntries = MAX_LAB_DOC_CACHE) {
    this.maxEntries = maxEntries;
  }

  private keyOf(refKey: string, dataVersion?: string): string {
    return `${refKey.trim().toLowerCase()}:${dataVersion ?? ""}`;
  }

  async resolveLabDocs(params: {
    odata: ODataClient;
    docsNeeded: RawWardEnrichedDocRow[];
  }): Promise<{ byDocId: Map<string, RawDocWithLabTabular>; failedDocIds: Set<string> }> {
    const { odata, docsNeeded } = params;
    const byDocId = new Map<string, RawDocWithLabTabular>();
    const failedDocIds = new Set<string>();
    const uncachedMetaById = new Map<string, RawWardEnrichedDocRow>();

    for (const meta of docsNeeded) {
      const id = (meta.Ref_Key ?? "").trim().toLowerCase();
      if (!id || id === EMPTY_GUID) continue;
      const version = (meta.DataVersion ?? "").trim();
      const hit = version ? this.cache.get(this.keyOf(id, version)) : undefined;
      if (hit) byDocId.set(id, hit);
      else if (!uncachedMetaById.has(id)) uncachedMetaById.set(id, meta);
    }

    for (const group of chunkIds([...uncachedMetaById.keys()], 4)) {
      const filter = group.map(id => `Ref_Key eq guid'${id}'`).join(" or ");
      try {
        const rows = await odata.getCollection<RawDocWithLabTabular>(
          "Document_МедицинскийДокумент",
          { filter, select: LAB_DOC_SELECT }
        );
        for (const row of rows) {
          const id = (row.Ref_Key ?? "").trim().toLowerCase();
          if (!id) continue;
          const version = (uncachedMetaById.get(id)?.DataVersion ?? "").trim();
          if (version) {
            const cacheKey = this.keyOf(id, version);
            if (this.cache.size >= this.maxEntries && !this.cache.has(cacheKey)) {
              const oldest = this.cache.keys().next().value;
              if (oldest) this.cache.delete(oldest);
            }
            this.cache.set(cacheKey, row);
          }
          byDocId.set(id, row);
        }
      } catch {
        for (const id of group) failedDocIds.add(id);
      }
    }
    return { byDocId, failedDocIds };
  }
}

/**
 * Fetches `Document_МедицинскийДокумент` metadata once for all active cards in safe 4-card chunks
 * (encoded URL ~1,363 chars <= 1,800 <= 2,040), reused for CDA diagnosis + ward clinical signals.
 */
export async function fetchConsolidatedWardDocs(
  odata: ODataClient,
  cardIds: string[]
): Promise<Map<string, RawWardEnrichedDocRow[]>> {
  const docsByCard = new Map<string, RawWardEnrichedDocRow[]>();
  for (const group of chunkIds(cardIds, 4)) {
    const docFilter =
      "(" +
      group.map(id => `МедицинскаяКарта_Key eq guid'${id}'`).join(" or ") +
      ") and DeletionMark eq false";
    const rows = await odata.getChunkedSelect<RawWardEnrichedDocRow>(
      "Document_МедицинскийДокумент",
      ENRICHED_MED_DOC_SELECT,
      { filter: docFilter, maxEncodedUrlLen: 1800 }
    );
    for (const doc of rows) {
      if (doc.DeletionMark) continue;
      const cid = (doc.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      if (!cid) continue;
      const arr = docsByCard.get(cid);
      if (arr) arr.push(doc);
      else docsByCard.set(cid, [doc]);
    }
  }
  return docsByCard;
}

export async function resolveWardCdaDiagnoses(params: {
  odata: ODataClient;
  cdaCandidatesByCard: Map<string, Array<{ cdaId: string; rank: number; date: string }>>;
  cdaDiagnosisCache: Map<string, string>;
  diagnosisByCardId: Map<string, string>;
}): Promise<void> {
  const { odata, cdaCandidatesByCard, cdaDiagnosisCache, diagnosisByCardId } = params;
  await Promise.all(
    [...cdaCandidatesByCard.entries()].map(async ([cid, candidates]) => {
      candidates.sort((a, b) => (b.rank !== a.rank ? b.rank - a.rank : b.date.localeCompare(a.date)));
      for (const cand of candidates.slice(0, 2)) {
        let extracted = cdaDiagnosisCache.get(cand.cdaId);
        if (extracted === undefined) {
          try {
            const cdaRow = await odata.getEntityByGuid<{ Ref_Key: string; ТелоДокумента_Base64Data?: string }>(
              "Catalog_CDAДокументы", cand.cdaId, ["Ref_Key", "ТелоДокумента_Base64Data"]
            );
            extracted = extractDiagnosisFromCdaXml(decode1cCdaBody(cdaRow.ТелоДокумента_Base64Data ?? "").xml);
            if (cdaDiagnosisCache.size >= MAX_CDA_DIAG_CACHE) {
              const oldest = cdaDiagnosisCache.keys().next().value;
              if (oldest) cdaDiagnosisCache.delete(oldest);
            }
            cdaDiagnosisCache.set(cand.cdaId, extracted);
          } catch {
            extracted = "";
          }
        }
        if (extracted) {
          diagnosisByCardId.set(cid, extracted);
          break;
        }
      }
    })
  );
}

export function assembleWardSignalsByCard(params: {
  activeCardIds: string[];
  docsByCard: Map<string, RawWardEnrichedDocRow[]>;
  recentLabsByCard: Map<string, { recentDocs: RawWardEnrichedDocRow[]; truncated: boolean }>;
  labDocResolution: { byDocId: Map<string, RawDocWithLabTabular>; failedDocIds: Set<string> };
  latestCardMoveMeta: Map<string, { period: string; isPreOpRoom: boolean }>;
  snap: ReferenceCache["data"];
  templateCategories?: TemplateCategoryRegistry;
  nowDate: Date;
}): Map<string, WardCardSignals> {
  const {
    activeCardIds, docsByCard, recentLabsByCard, labDocResolution,
    latestCardMoveMeta, snap, templateCategories, nowDate,
  } = params;
  const signalsByCardId = new Map<string, WardCardSignals>();
  for (const cid of activeCardIds) {
    const labPick = recentLabsByCard.get(cid) ?? { recentDocs: [], truncated: false };
    let hadFetchFailure = false;
    const labDocs = labPick.recentDocs.map(meta => {
      const id = (meta.Ref_Key ?? "").trim().toLowerCase();
      if (labDocResolution.failedDocIds.has(id)) hadFetchFailure = true;
      return { meta, doc: labDocResolution.byDocId.get(id) ?? null };
    });
    const labSummary = buildWardLabSummary({
      episodeId: cid, labDocs, truncated: labPick.truncated, hadFetchFailure,
      labParamsById: snap.labParamsById, unitsById: snap.unitsById,
      templatesById: snap.templatesById, nomenclatureById: snap.nomenclatureById, now: nowDate,
    });
    signalsByCardId.set(
      cid,
      buildWardCardSignals({
        episodeId: cid, isPreOpRoom: latestCardMoveMeta.get(cid)?.isPreOpRoom ?? false,
        docs: docsByCard.get(cid) ?? [], labSummary,
        templatesById: snap.templatesById, usersById: snap.usersById,
        employeesById: snap.employeesById, templateCategories, now: nowDate,
      })
    );
  }
  return signalsByCardId;
}
