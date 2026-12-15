import {
  EMPTY_GUID,
  isEmpty1cDate,
  mapSexToGe,
  type WardListResponse,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  buildWardPatientList,
  formatRegisterDiag,
  isDischargedVirtualRoom,
  isPreOpVirtualRoom,
  rankDiagnosticTemplate,
  type CachedDemographics,
  type RawPatientDemographicsRow,
  type RawWardDiagRegRow,
  type RawWardDischargeRow,
  type RawWardForm066Row,
  type RawWardHospRow,
  type RawWardMovementRow,
  type ScopedDepartment,
} from "./wardBuilder.ts";
import {
  AttendingDoctorCache,
  BedCatalogCache,
  LabDocSummaryCache,
  assembleWardSignalsByCard,
  fetchConsolidatedWardDocs,
  resolveWardCdaDiagnoses,
} from "./wardEnrichment.ts";
import { selectEpisodeRecentLabDocs, type RawWardEnrichedDocRow } from "./wardSignals.ts";

export const DEFAULT_DEMOGRAPHICS_TTL_MS = 10 * 60_000;
const MAX_DEMOGRAPHICS_CACHE = 2_000;

const MOVEMENT_SELECT = [
  "Period", "Active", "Пациент_Key", "МедицинскаяКарта_Key",
  "ТипДвижения", "Подразделение_Key", "Палата_Key", "Койка_Key",
];
const DEMOGRAPHICS_SELECT = ["Period", "Active", "Пациент_Key", "ДатаРождения", "Пол"];
const FORM066_SELECT = [
  "Ref_Key", "DeletionMark", "МедицинскаяКарта_Key",
  "ДатаПоступления", "ДатаВыписки", "бит_КлиническийДиагноз", "бит_ОтброшеннаяИстория",
];
const DISCHARGE_SELECT = [
  "Ref_Key", "DeletionMark", "МедицинскаяКарта_Key", "ДатаВыписки", "бит_КлиническийДиагноз",
];
const HOSP_SELECT = ["Ref_Key", "DeletionMark", "МедицинскаяКарта_Key", "ДатаГоспитализации"];
const DIAG_SELECT = [
  "Period", "Active", "LineNumber", "МедицинскаяКарта_Key",
  "ТипДиагноза", "Диагноз_Key", "ДиагнозПроизвольно",
];

/**
 * Shared 10-minute TTL demographics cache populated during ward loads and reused by `/api/patients/:id`.
 */
export class DemographicsCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly entries = new Map<string, { expiresAt: number; value: CachedDemographics }>();

  constructor(ttlMs = DEFAULT_DEMOGRAPHICS_TTL_MS, maxEntries = MAX_DEMOGRAPHICS_CACHE) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get(patientId: string, nowMs = Date.now()): CachedDemographics | undefined {
    const key = patientId.trim().toLowerCase();
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= nowMs) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }

  has(patientId: string, nowMs = Date.now()): boolean {
    return this.get(patientId, nowMs) !== undefined;
  }

  set(patientId: string, value: CachedDemographics, nowMs = Date.now()): void {
    const key = patientId.trim().toLowerCase();
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      const oldest = this.entries.keys().next().value;
      if (oldest) this.entries.delete(oldest);
    }
    this.entries.set(key, { expiresAt: nowMs + this.ttlMs, value });
  }

  toSnapshotMap(patientIds: Iterable<string>, nowMs = Date.now()): Map<string, CachedDemographics> {
    const out = new Map<string, CachedDemographics>();
    for (const pid of patientIds) {
      const key = pid.trim().toLowerCase();
      const val = this.get(key, nowMs);
      if (val) out.set(key, val);
    }
    return out;
  }

  clear(): void {
    this.entries.clear();
  }
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function createWardLoader(deps: {
  cache: ReferenceCache;
  odata: ODataClient;
  demographicsCache: DemographicsCache;
  templateCategories?: TemplateCategoryRegistry;
  bedCatalogCache?: BedCatalogCache;
  attendingDoctorCache?: AttendingDoctorCache;
  labDocSummaryCache?: LabDocSummaryCache;
  now?: () => number;
}) {
  const { cache, odata, demographicsCache, templateCategories, now = () => Date.now() } = deps;
  const bedCatalogCache = deps.bedCatalogCache ?? new BedCatalogCache();
  const attendingDoctorCache = deps.attendingDoctorCache ?? new AttendingDoctorCache();
  const labDocSummaryCache = deps.labDocSummaryCache ?? new LabDocSummaryCache();
  const cdaDiagnosisCache = new Map<string, string>();

  async function loadWardLive(
    dept: ScopedDepartment,
    forceRefresh = false
  ): Promise<WardListResponse> {
    const snap = cache.data;
    const movements = await odata.getCollection<RawWardMovementRow>(
      "InformationRegister_ДвижениеПациентовВСтационаре_RecordType/SliceLast()",
      {
        filter: `Подразделение_Key eq guid'${dept.id}' and ТипДвижения ne 'Выписка' and ТипДвижения ne 'ОтказВГоспитализации'`,
        select: MOVEMENT_SELECT,
      }
    );

    const nowMs = now();
    const nowDate = new Date(nowMs);
    const MS_PER_DAY = 86_400_000;

    const uncachedPatientIds = new Set<string>();
    const uncachedCardIds = new Set<string>();
    for (const m of movements) {
      if (m.Active === false) continue;
      const moveMs = Date.parse(m.Period);
      if (Number.isNaN(moveMs) || nowMs - moveMs > 90 * MS_PER_DAY) continue;
      const pid = (m.Пациент_Key ?? "").trim().toLowerCase();
      if (pid && pid !== EMPTY_GUID && !snap.patientsById.has(pid)) uncachedPatientIds.add(pid);
      const cid = (m.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      if (cid && cid !== EMPTY_GUID && !snap.cardsById.has(cid)) uncachedCardIds.add(cid);
    }

    if (uncachedPatientIds.size > 0 || uncachedCardIds.size > 0) {
      await cache.ensureEntitiesById({
        patientIds: [...uncachedPatientIds],
        cardIds: [...uncachedCardIds],
      });
    }

    const candidatePatientIds = new Set<string>();
    const candidateCardIds = new Set<string>();
    const latestCardMoveMeta = new Map<string, { period: string; isPreOpRoom: boolean }>();

    for (const m of movements) {
      if (m.Active === false) continue;
      const pid = (m.Пациент_Key ?? "").trim().toLowerCase();
      const pat = snap.patientsById.get(pid);
      if (!pat || pat.departed) continue;

      const room =
        m.Палата_Key && m.Палата_Key !== EMPTY_GUID ? snap.roomsById.get(m.Палата_Key) : undefined;
      if (isDischargedVirtualRoom(room)) continue;

      const moveMs = Date.parse(m.Period);
      if (Number.isNaN(moveMs)) continue;

      const cid = (m.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      const hasCard = Boolean(cid && cid !== EMPTY_GUID);
      if (!hasCard) {
        if (nowMs - moveMs > 14 * MS_PER_DAY) continue;
        candidatePatientIds.add(pid);
      } else {
        if (nowMs - moveMs > 90 * MS_PER_DAY) continue;
        const card = snap.cardsById.get(cid);
        if (!card || !cache.isCardOpen(card)) continue;
        candidatePatientIds.add(pid);
        candidateCardIds.add(cid);
        const prevMeta = latestCardMoveMeta.get(cid);
        if (!prevMeta || (m.Period ?? "") > prevMeta.period) {
          latestCardMoveMeta.set(cid, { period: m.Period ?? "", isPreOpRoom: isPreOpVirtualRoom(room) });
        }
      }
    }

    const cardIdList = [...candidateCardIds];
    const missingDemIds = [...candidatePatientIds].filter(pid => !demographicsCache.has(pid, nowMs));

    const form066ByCardId = new Map<string, RawWardForm066Row>();
    const dischargeByCardId = new Map<string, RawWardDischargeRow>();
    const hospDateByCardId = new Map<string, string>();
    const diagnosisByCardId = new Map<string, string>();

    const [bedsById, registerDoctorByCardId, docsByCard] = await Promise.all([
      bedCatalogCache.getBedsMap(odata, nowMs),
      attendingDoctorCache.resolveForCards({
        odata,
        cardIds: cardIdList,
        employeesById: snap.employeesById,
        usersById: snap.usersById,
        forceRefresh,
        nowMs,
      }),
      fetchConsolidatedWardDocs(odata, cardIdList),

      (async () => {
        for (const group of chunkArray(missingDemIds, 5)) {
          const filter = group.map(id => `Пациент_Key eq guid'${id}'`).join(" or ");
          const rows = await odata.getCollection<RawPatientDemographicsRow>(
            "InformationRegister_ДанныеПациентов_RecordType",
            { filter, select: DEMOGRAPHICS_SELECT }
          );
          const byPat = new Map<string, RawPatientDemographicsRow[]>();
          for (const r of rows) {
            if (r.Active === false) continue;
            const pid = (r.Пациент_Key ?? "").trim().toLowerCase();
            const arr = byPat.get(pid);
            if (arr) arr.push(r);
            else byPat.set(pid, [r]);
          }
          for (const pid of group) {
            const arr = (byPat.get(pid) ?? []).sort((a, b) => (b.Period ?? "").localeCompare(a.Period ?? ""));
            const latest = arr[0];
            demographicsCache.set(
              pid,
              {
                birthDate:
                  latest?.ДатаРождения && !isEmpty1cDate(latest.ДатаРождения)
                    ? latest.ДатаРождения
                    : null,
                sex: mapSexToGe(latest?.Пол),
              },
              nowMs
            );
          }
        }
      })(),

      (async () => {
        for (const group of chunkArray(cardIdList, 4)) {
          const orClause = group.map(id => `МедицинскаяКарта_Key eq guid'${id}'`).join(" or ");
          const cardFilter = `(${orClause}) and DeletionMark eq false`;
          const regFilter = `(${orClause}) and Active eq true`;

          const [f66Rows, vypRows, hospRows, diagRows] = await Promise.all([
            odata.getChunkedSelect<RawWardForm066Row>("Document_Форма066у", FORM066_SELECT, { filter: cardFilter }),
            odata.getCollection<RawWardDischargeRow>("Document_ВыпискаИзСтационара", { filter: cardFilter, select: DISCHARGE_SELECT }),
            odata.getCollection<RawWardHospRow>("Document_Госпитализация", { filter: cardFilter, select: HOSP_SELECT }),
            odata.getCollection<RawWardDiagRegRow>(
              "InformationRegister_СведенияОДиагнозахПациентов_RecordType",
              { filter: regFilter, select: DIAG_SELECT }
            ),
          ]);

          for (const r of f66Rows) {
            const cid = r.МедицинскаяКарта_Key?.toLowerCase();
            if (cid) form066ByCardId.set(cid, r);
          }
          for (const r of vypRows) {
            const cid = r.МедицинскаяКарта_Key?.toLowerCase();
            if (cid) dischargeByCardId.set(cid, r);
          }
          for (const r of hospRows) {
            const cid = r.МедицинскаяКарта_Key?.toLowerCase();
            if (cid && r.ДатаГоспитализации && !isEmpty1cDate(r.ДатаГоспитализации)) {
              hospDateByCardId.set(cid, r.ДатаГоспитализации);
            }
          }

          const byCard = new Map<string, RawWardDiagRegRow[]>();
          for (const d of diagRows) {
            const hasIcd = d.Диагноз_Key && d.Диагноз_Key !== EMPTY_GUID;
            if (!hasIcd && !(d.ДиагнозПроизвольно ?? "").trim()) continue;
            const cid = d.МедицинскаяКарта_Key?.toLowerCase();
            if (!cid) continue;
            const arr = byCard.get(cid);
            if (arr) arr.push(d);
            else byCard.set(cid, [d]);
          }
          for (const [cid, arr] of byCard.entries()) {
            const rank = (t: string) => (t === "Основной" ? 1 : t === "Первичный" ? 2 : 3);
            arr.sort((a, b) => {
              const rd = rank(a.ТипДиагноза) - rank(b.ТипДиагноза);
              return rd !== 0 ? rd : (Number(a.LineNumber) || 0) - (Number(b.LineNumber) || 0);
            });
            const formatted = arr[0] ? formatRegisterDiag(arr[0], snap.icd10ById) : "";
            if (formatted) diagnosisByCardId.set(cid, formatted);
          }
        }
      })(),
    ]);

    const activeCardIds = cardIdList.filter(cid => {
      const f66 = form066ByCardId.get(cid);
      if (f66?.бит_ОтброшеннаяИстория) return false;
      if (f66?.ДатаВыписки && !isEmpty1cDate(f66.ДатаВыписки)) return false;
      const vyp = dischargeByCardId.get(cid);
      return !(vyp?.ДатаВыписки && !isEmpty1cDate(vyp.ДатаВыписки));
    });

    const cdaCandidatesByCard = new Map<string, Array<{ cdaId: string; rank: number; date: string }>>();
    const recentLabsByCard = new Map<string, { recentDocs: RawWardEnrichedDocRow[]; truncated: boolean }>();
    const labDocsNeeded: RawWardEnrichedDocRow[] = [];

    for (const cid of activeCardIds) {
      const cardDocs = docsByCard.get(cid) ?? [];
      const f66 = form066ByCardId.get(cid);
      const vyp = dischargeByCardId.get(cid);
      if (!diagnosisByCardId.get(cid) && !f66?.бит_КлиническийДиагноз?.trim() && !vyp?.бит_КлиническийДиагноз?.trim()) {
        const cands: Array<{ cdaId: string; rank: number; date: string }> = [];
        for (const doc of cardDocs) {
          if (!doc.CDAДокумент_Key || doc.CDAДокумент_Key === EMPTY_GUID) continue;
          const rank = rankDiagnosticTemplate(snap.templatesById.get(doc.ШаблонМедицинскогоДокумента_Key) ?? "");
          if (rank > 0) cands.push({ cdaId: doc.CDAДокумент_Key, rank, date: doc.Date ?? "" });
        }
        if (cands.length > 0) cdaCandidatesByCard.set(cid, cands);
      }

      const selLabs = selectEpisodeRecentLabDocs(cardDocs, snap.templatesById, templateCategories);
      recentLabsByCard.set(cid, { recentDocs: selLabs.recentDocs, truncated: selLabs.truncated });
      for (const meta of selLabs.recentDocs) labDocsNeeded.push(meta);
    }

    const [labDocResolution] = await Promise.all([
      labDocSummaryCache.resolveLabDocs({ odata, docsNeeded: labDocsNeeded }),
      resolveWardCdaDiagnoses({ odata, cdaCandidatesByCard, cdaDiagnosisCache, diagnosisByCardId }),
    ]);

    const signalsByCardId = assembleWardSignalsByCard({
      activeCardIds, docsByCard, recentLabsByCard, labDocResolution,
      latestCardMoveMeta, snap, templateCategories, nowDate,
    });

    return buildWardPatientList({
      departmentId: dept.id,
      departmentName: dept.name,
      physicalBeds: dept.physicalBeds,
      movements,
      patientsById: snap.patientsById,
      cardsById: snap.cardsById,
      isCardOpen: c => cache.isCardOpen(c),
      roomsById: snap.roomsById,
      demographicsByPatientId: demographicsCache.toSnapshotMap(candidatePatientIds, nowMs),
      form066ByCardId,
      dischargeByCardId,
      hospDateByCardId,
      diagnosisByCardId,
      bedsById,
      registerDoctorByCardId,
      signalsByCardId,
      now: nowDate,
    });
  }

  return { loadWardLive };
}
