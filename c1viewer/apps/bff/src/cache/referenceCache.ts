import {
  ANGIOLOGY_DEPARTMENT_ID,
  EMPTY_GUID,
  POSTOP_ICU_DEPARTMENT_ID,
  TARGET_WARD_DEPARTMENTS,
  formatDateGe,
  isEmpty1cDate,
  type EpisodeKindGe,
  type PatientCardBadge,
  type PatientSearchItem,
  type DepartmentItem,
} from "@1c-to-1r/shared";
import type { ODataClient } from "../odata/odataClient.ts";

export interface CachedPatient {
  id: string;
  fullName: string;
  normName: string;
  nameTokens: string[];
  departed: boolean;
}

export interface CachedCard {
  id: string;
  patientId: string;
  number: string;
  normNumber: string;
  shortDigits: string;
  openedDate: string | null;
  closedDate: string | null;
  typeId: string;
  statusId: string;
}

export interface CachedIcd10 {
  id: string;
  code: string;
  description: string;
}

export interface CachedNcsp {
  id: string;
  code: string;
  description: string;
}

export interface CachedRoom {
  id: string;
  name: string;
  shortCode: string;
  departmentId: string;
}

export interface CacheSnapshot {
  loadedAt: string;
  patientsById: Map<string, CachedPatient>;
  patientsList: CachedPatient[];
  patientIndexById?: Map<string, number>;
  cardsById: Map<string, CachedCard>;
  cardsByPatientId: Map<string, CachedCard[]>;
  templatesById: Map<string, string>;
  usersById: Map<string, string>;
  employeesById: Map<string, string>;
  nomenclatureById: Map<string, string>;
  departmentsById: Map<string, { id: string; name: string; parentId: string; deleted: boolean }>;
  icd10ById: Map<string, CachedIcd10>;
  icd10ByCode: Map<string, CachedIcd10>;
  ncspById: Map<string, CachedNcsp>;
  ncspByCode: Map<string, CachedNcsp>;
  labParamsById: Map<string, string>;
  unitsById: Map<string, string>;
  roomsById: Map<string, CachedRoom>;
  statusesById: Map<string, string>;
  cardTypesById: Map<string, string>;
}

const CLOSED_STATUS_NAMES = new Set([
  "დახურული",
  "სრულიად დახურული",
  "დაფარული",
  "სრულიად დაფარული",
]);

const PATIENT_SELECT_FIELDS = [
  "Ref_Key",
  "Description",
  "ДатаВыбытия",
  "DeletionMark",
] as const;

const CARD_SELECT_FIELDS = [
  "Ref_Key",
  "Пациент_Key",
  "НомерКартыПредставление",
  "Дата",
  "ДатаЗакрытия",
  "ТипМедицинскойКарты_Key",
  "бит_СтатусИстории_Key",
  "DeletionMark",
] as const;

interface RawPatientRow {
  Ref_Key: string;
  Description?: string;
  ДатаВыбытия?: string;
  DeletionMark?: boolean;
}

interface RawCardRow {
  Ref_Key: string;
  Пациент_Key?: string;
  НомерКартыПредставление?: string;
  Дата?: string;
  ДатаЗакрытия?: string;
  ТипМедицинскойКарты_Key?: string;
  бит_СтатусИстории_Key?: string;
  DeletionMark?: boolean;
}

function normalizeSearchText(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function normalizeCardToken(s: string): string {
  return s.toLowerCase().replace(/\s+/g, "").trim();
}

/**
 * Formats a local Date into 1C OData datetime literal (`YYYY-MM-DDTHH:mm:ss`).
 */
export function formatLocal1cDateTime(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

/**
 * Converts Georgian Mtavruli (`Ა-Ჰ`, U+1C90..U+1CBA) to standard Mkhedruli (`ა-ჰ`)
 * while preserving Cyrillic/Latin case, and strips unsafe OData literal characters.
 */
function sanitizeLiveSearchToken(token: string): string {
  return token
    .replace(/[\u1C90-\u1CBA]/g, ch => ch.toLowerCase())
    .replace(/['"\\\r\n\t]/g, "")
    .trim()
    .slice(0, 40);
}

function chunkIds(ids: string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    out.push(ids.slice(i, i + size));
  }
  return out;
}

/**
 * Computes milliseconds from `now` until the next 03:00:00 local clinic time.
 */
export function msUntilNext3am(now: Date = new Date()): { ms: number; nextAt: Date } {
  const next = new Date(now.getTime());
  next.setHours(3, 0, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return { ms: next.getTime() - now.getTime(), nextAt: next };
}

export class ReferenceCache {
  private snapshot: CacheSnapshot | null = null;
  private refreshPromise: Promise<void> | null = null;
  private deltaPromise: Promise<{ upsertedCards: number; newPatients: number }> | null = null;
  private nightlyTimer: NodeJS.Timeout | null = null;
  private intradayDeltaTimer: NodeJS.Timeout | null = null;
  private nextScheduledAt: Date = msUntilNext3am().nextAt;
  private lastDeltaSyncIso: string | null = null;
  private lastDeltaSyncMs = 0;
  private readonly patientSyncInFlight = new Map<string, Promise<CachedPatient | null>>();
  private readonly patientCardsSyncedAt = new Map<string, number>();
  private lastError: string | null = null;
  private readonly odata: ODataClient;

  constructor(odata: ODataClient) {
    this.odata = odata;
  }

  get status(): "ready" | "warming" | "error" {
    if (this.snapshot) return "ready";
    if (this.lastError && !this.refreshPromise) return "error";
    return "warming";
  }

  get loadedAt(): string | null {
    return this.snapshot?.loadedAt ?? null;
  }

  get lastDeltaSyncAt(): string | null {
    return this.lastDeltaSyncIso;
  }

  get nextRefreshIso(): string {
    return this.nextScheduledAt.toISOString();
  }

  get data(): CacheSnapshot {
    if (!this.snapshot) {
      throw new Error("BFF-ის ცნობარების ქეში ჯერ კიდევ იტვირთება, სცადეთ რამდენიმე წამში.");
    }
    return this.snapshot;
  }

  get counts() {
    const s = this.snapshot;
    return {
      patients: s?.patientsById.size ?? 0,
      cards: s?.cardsById.size ?? 0,
      templates: s?.templatesById.size ?? 0,
      users: s?.usersById.size ?? 0,
      employees: s?.employeesById.size ?? 0,
      nomenclature: s?.nomenclatureById.size ?? 0,
      departments: s
        ? [...s.departmentsById.values()].filter(d => !d.deleted).length
        : 0,
      icd10: s?.icd10ById.size ?? 0,
      labParameters: s?.labParamsById.size ?? 0,
      units: s?.unitsById.size ?? 0,
      rooms: s?.roomsById.size ?? 0,
    };
  }

  /**
   * Loads all §3 reference catalogs (strictly using §3 $select fields) and atomically swaps snapshot.
   */
  async refreshAll(): Promise<void> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      const t0 = Date.now();
      console.info("[Cache] Starting §3 reference cache load...");
      try {
        // Load small catalogs + large catalogs (ODataClient caps concurrency at <= 3 automatically!)
        const [
          cardTypesRaw,
          statusesRaw,
          departmentsRaw,
          templatesRaw,
          usersRaw,
          employeesRaw,
          nomenclatureRaw,
          labParamsRaw,
          unitsRaw,
          roomsRaw,
          icd10Raw,
          ncspRaw,
          patientsRaw,
          cardsRaw,
        ] = await Promise.all([
          this.odata.getCollection<{ Ref_Key: string; Description: string }>(
            "Catalog_ТипыМедицинскихКарт",
            { select: ["Ref_Key", "Description"] }
          ),
          this.odata.getCollection<{ Ref_Key: string; Description: string }>(
            "Catalog_бит_СтатусыИсторииГоспитализации",
            { select: ["Ref_Key", "Description"] }
          ),
          this.odata.getCollection<{
            Ref_Key: string;
            Description: string;
            Parent_Key: string;
            DeletionMark?: boolean;
          }>("Catalog_СтруктураПредприятия", {
            select: ["Ref_Key", "Description", "Parent_Key", "DeletionMark"],
          }),
          this.odata.getCollection<{
            Ref_Key: string;
            Description: string;
            DeletionMark: boolean;
          }>("Catalog_ШаблоныМедицинскихДокументов", {
            select: ["Ref_Key", "Description", "DeletionMark"],
          }),
          this.odata.getCollection<{ Ref_Key: string; Description: string }>(
            "Catalog_Пользователи",
            { select: ["Ref_Key", "Description"] }
          ),
          this.odata.getCollection<{ Ref_Key: string; Description: string }>(
            "Catalog_Сотрудники",
            {
              select: ["Ref_Key", "Description"],
              filter: "DeletionMark eq false",
            }
          ),
          this.odata.getCollection<{ Ref_Key: string; Description: string }>(
            "Catalog_Номенклатура",
            {
              select: ["Ref_Key", "Description"],
              filter: "DeletionMark eq false",
            }
          ),
          this.odata.getCollection<{ Ref_Key: string; Description: string }>(
            "ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья",
            { select: ["Ref_Key", "Description"] }
          ),
          this.odata.getCollection<{ Ref_Key: string; Description: string }>(
            "Catalog_ЕдиницыИзмеренияПоказателей",
            { select: ["Ref_Key", "Description"] }
          ),
          this.odata.getCollection<{
            Ref_Key: string;
            Description: string;
            Палата: string;
            Отделение_Key: string;
            DeletionMark: boolean;
          }>("Catalog_Палаты", {
            select: ["Ref_Key", "Description", "Палата", "Отделение_Key", "DeletionMark"],
          }),
          this.odata.getCollection<{
            Ref_Key: string;
            Code: string;
            Description: string;
          }>("Catalog_МКБ10", {
            select: ["Ref_Key", "Code", "Description"],
            filter: "DeletionMark eq false",
          }),
          this.odata
            .getCollection<{
              Ref_Key: string;
              Code: string;
              Description: string;
            }>("Catalog_исNSCP", {
              select: ["Ref_Key", "Code", "Description"],
              filter: "DeletionMark eq false",
            })
            .catch(() => []),
          this.odata.getCollection<{
            Ref_Key: string;
            Description: string;
            ДатаВыбытия: string;
          }>("Catalog_Картотека", {
            select: ["Ref_Key", "Description", "ДатаВыбытия"],
            filter: "DeletionMark eq false",
          }),
          this.odata.getCollection<{
            Ref_Key: string;
            Пациент_Key: string;
            НомерКартыПредставление: string;
            Дата: string;
            ДатаЗакрытия: string;
            ТипМедицинскойКарты_Key: string;
            бит_СтатусИстории_Key: string;
          }>("Catalog_МедицинскиеКарты", {
            select: [
              "Ref_Key",
              "Пациент_Key",
              "НомерКартыПредставление",
              "Дата",
              "ДатаЗакрытия",
              "ТипМедицинскойКарты_Key",
              "бит_СтатусИстории_Key",
            ],
            filter: "DeletionMark eq false",
          }),
        ]);

        const cardTypesById = new Map<string, string>();
        for (const r of cardTypesRaw) cardTypesById.set(r.Ref_Key, (r.Description ?? "").trim());

        const statusesById = new Map<string, string>();
        for (const r of statusesRaw) statusesById.set(r.Ref_Key, (r.Description ?? "").trim());

        const departmentsById = new Map<
          string,
          { id: string; name: string; parentId: string; deleted: boolean }
        >();
        for (const r of departmentsRaw) {
          departmentsById.set(r.Ref_Key, {
            id: r.Ref_Key,
            name: (r.Description ?? "").trim(),
            parentId: r.Parent_Key ?? EMPTY_GUID,
            deleted: Boolean(r.DeletionMark),
          });
        }

        const templatesById = new Map<string, string>();
        for (const r of templatesRaw) {
          templatesById.set(r.Ref_Key, (r.Description ?? "").trim());
        }

        const usersById = new Map<string, string>();
        for (const r of usersRaw) {
          usersById.set(r.Ref_Key, (r.Description ?? "").trim());
        }

        const employeesById = new Map<string, string>();
        for (const r of employeesRaw) {
          employeesById.set(r.Ref_Key, (r.Description ?? "").trim());
        }

        const nomenclatureById = new Map<string, string>();
        for (const r of nomenclatureRaw) {
          nomenclatureById.set(r.Ref_Key, (r.Description ?? "").trim());
        }

        const labParamsById = new Map<string, string>();
        for (const r of labParamsRaw) {
          labParamsById.set(r.Ref_Key, (r.Description ?? "").trim());
        }

        const unitsById = new Map<string, string>();
        for (const r of unitsRaw) {
          unitsById.set(r.Ref_Key, (r.Description ?? "").trim());
        }

        const roomsById = new Map<string, CachedRoom>();
        for (const r of roomsRaw) {
          if (r.DeletionMark) continue;
          roomsById.set(r.Ref_Key, {
            id: r.Ref_Key,
            // Prefer Description ("პალატა 16", "ბლოკი 1", "წინასაოპერაციო კვლევები") because in 1C
            // rooms 13..18 were duplicated from room 12 with Палата left as "12"!
            name: (r.Description || r.Палата || "").trim(),
            shortCode: (r.Палата || "").trim(),
            departmentId: r.Отделение_Key ?? EMPTY_GUID,
          });
        }

        const icd10ById = new Map<string, CachedIcd10>();
        const icd10ByCode = new Map<string, CachedIcd10>();
        for (const r of icd10Raw) {
          const entry: CachedIcd10 = {
            id: r.Ref_Key,
            code: (r.Code ?? "").trim(),
            description: (r.Description ?? "").trim(),
          };
          icd10ById.set(r.Ref_Key, entry);
          const upper = entry.code.toUpperCase();
          if (upper && !icd10ByCode.has(upper)) {
            icd10ByCode.set(upper, entry);
          }
        }

        const ncspById = new Map<string, CachedNcsp>();
        const ncspByCode = new Map<string, CachedNcsp>();
        for (const r of ncspRaw) {
          const entry: CachedNcsp = {
            id: r.Ref_Key,
            code: (r.Code ?? "").trim(),
            description: (r.Description ?? "").trim(),
          };
          ncspById.set(r.Ref_Key, entry);
          const upper = entry.code.toUpperCase();
          if (upper && !ncspByCode.has(upper)) {
            ncspByCode.set(upper, entry);
          }
        }

        const patientsById = new Map<string, CachedPatient>();
        const patientsList: CachedPatient[] = [];
        const patientIndexById = new Map<string, number>();
        for (const r of patientsRaw) {
          const id = (r.Ref_Key ?? "").trim().toLowerCase();
          if (!id) continue;
          const fullName = (r.Description ?? "").replace(/\s+/g, " ").trim();
          if (!fullName) continue;
          const normName = fullName.toLowerCase();
          const p: CachedPatient = {
            id,
            fullName,
            normName,
            nameTokens: normName.split(" ").filter(Boolean),
            departed: !isEmpty1cDate(r.ДатаВыбытия),
          };
          if (!patientsById.has(p.id)) {
            patientIndexById.set(p.id, patientsList.length);
            patientsList.push(p);
          } else {
            const idx = patientIndexById.get(p.id)!;
            patientsList[idx] = p;
          }
          patientsById.set(p.id, p);
        }

        const cardsById = new Map<string, CachedCard>();
        const cardsByPatientId = new Map<string, CachedCard[]>();
        for (const r of cardsRaw) {
          const cardId = (r.Ref_Key ?? "").trim().toLowerCase();
          const patId = (r.Пациент_Key ?? "").trim().toLowerCase();
          if (!cardId || !patId || patId === EMPTY_GUID) continue;
          const number = (r.НомерКартыПредставление ?? "").trim();
          const normNumber = normalizeCardToken(number);
          // Extract digits before '/' (e.g. 'A 1234/26' -> '1234', '123/26' -> '123')
          const slashPart = normNumber.split("/")[0] ?? "";
          const shortDigits = slashPart.replace(/^[^0-9]+/, "");

          const card: CachedCard = {
            id: cardId,
            patientId: patId,
            number,
            normNumber,
            shortDigits,
            openedDate: isEmpty1cDate(r.Дата) ? null : r.Дата,
            closedDate: isEmpty1cDate(r.ДатаЗакрытия) ? null : r.ДатаЗакрытия,
            typeId: r.ТипМедицинскойКарты_Key ?? EMPTY_GUID,
            statusId: r.бит_СтатусИстории_Key ?? EMPTY_GUID,
          };
          cardsById.set(card.id, card);
          const arr = cardsByPatientId.get(card.patientId);
          if (arr) arr.push(card);
          else cardsByPatientId.set(card.patientId, [card]);
        }

        // Sort each patient's cards newest-first in memory
        for (const arr of cardsByPatientId.values()) {
          arr.sort((a, b) => (b.openedDate ?? "").localeCompare(a.openedDate ?? ""));
        }

        const nowIso = new Date().toISOString();
        this.snapshot = {
          loadedAt: nowIso,
          patientsById,
          patientsList,
          patientIndexById,
          cardsById,
          cardsByPatientId,
          templatesById,
          usersById,
          employeesById,
          nomenclatureById,
          departmentsById,
          icd10ById,
          icd10ByCode,
          ncspById,
          ncspByCode,
          labParamsById,
          unitsById,
          roomsById,
          statusesById,
          cardTypesById,
        };
        this.lastDeltaSyncIso = nowIso;
        this.lastDeltaSyncMs = Date.now();
        this.patientCardsSyncedAt.clear();
        this.lastError = null;
        const sec = ((Date.now() - t0) / 1000).toFixed(2);
        const heapMb = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);
        console.info(
          `[Cache] Ready in ${sec}s | patients=${patientsById.size}, cards=${cardsById.size}, icd10=${icd10ById.size} | heapUsed=${heapMb}MB`
        );
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        console.error("[Cache] Failed to load reference cache:", this.lastError);
        throw err;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  /**
   * Schedules automatic nightly cache refresh strictly at 03:00 local time (never during work hours).
   */
  startNightlySchedule(): void {
    if (this.nightlyTimer) clearTimeout(this.nightlyTimer);
    const { ms, nextAt } = msUntilNext3am();
    this.nextScheduledAt = nextAt;
    this.nightlyTimer = setTimeout(async () => {
      try {
        console.info("[Cache] Running scheduled 03:00 nightly cache refresh...");
        await this.refreshAll();
      } catch (err) {
        console.error("[Cache] 03:00 nightly refresh error:", err);
      } finally {
        this.startNightlySchedule();
      }
    }, ms);
    this.nightlyTimer.unref?.();
  }

  stopNightlySchedule(): void {
    if (this.nightlyTimer) {
      clearTimeout(this.nightlyTimer);
      this.nightlyTimer = null;
    }
    this.stopIntradayDeltaSchedule();
  }

  /**
   * Starts lightweight every-60s intraday delta sync so newly opened/closed cards and
   * newly registered patients enter the in-memory index continuously during clinic hours.
   */
  startIntradayDeltaSchedule(
    intervalMs = 60_000,
    onInitialReady?: () => void | Promise<void>
  ): void {
    this.stopIntradayDeltaSchedule();
    this.intradayDeltaTimer = setInterval(() => {
      if (this.refreshPromise) return;
      if (!this.snapshot) {
        void this.refreshAll()
          .then(() => onInitialReady?.())
          .catch(err => {
            console.warn(
              "[Cache] Retrying initial cache load warning:",
              err instanceof Error ? err.message : String(err)
            );
          });
        return;
      }
      void this.syncRecentDelta().catch(err => {
        console.warn(
          "[Cache] Intraday delta sync warning:",
          err instanceof Error ? err.message : String(err)
        );
      });
    }, intervalMs);
    this.intradayDeltaTimer.unref?.();
  }

  stopIntradayDeltaSchedule(): void {
    if (this.intradayDeltaTimer) {
      clearInterval(this.intradayDeltaTimer);
      this.intradayDeltaTimer = null;
    }
  }

  private ensurePatientIndexMap(snap: CacheSnapshot): Map<string, number> {
    if (!snap.patientIndexById) {
      snap.patientIndexById = new Map<string, number>();
      for (let i = 0; i < snap.patientsList.length; i++) {
        snap.patientIndexById.set(snap.patientsList[i]!.id, i);
      }
    }
    return snap.patientIndexById;
  }

  /**
   * O(1) upsert/delete of a single `Catalog_Картотека` row into the live snapshot.
   */
  upsertPatientRow(raw: RawPatientRow): { patient: CachedPatient | null; isNew: boolean } {
    if (!this.snapshot) return { patient: null, isNew: false };
    const snap = this.snapshot;
    const indexMap = this.ensurePatientIndexMap(snap);
    const id = (raw.Ref_Key ?? "").trim().toLowerCase();
    if (!id || id === EMPTY_GUID) return { patient: null, isNew: false };

    const fullName = (raw.Description ?? "").replace(/\s+/g, " ").trim();
    if (raw.DeletionMark || !fullName) {
      const idx = indexMap.get(id);
      if (idx !== undefined) {
        const lastIdx = snap.patientsList.length - 1;
        if (idx !== lastIdx) {
          const lastPat = snap.patientsList[lastIdx]!;
          snap.patientsList[idx] = lastPat;
          indexMap.set(lastPat.id, idx);
        }
        snap.patientsList.pop();
        indexMap.delete(id);
      }
      snap.patientsById.delete(id);
      return { patient: null, isNew: false };
    }

    const normName = fullName.toLowerCase();
    const patient: CachedPatient = {
      id,
      fullName,
      normName,
      nameTokens: normName.split(" ").filter(Boolean),
      departed: !isEmpty1cDate(raw.ДатаВыбытия),
    };

    const existingIdx = indexMap.get(id);
    const isNew = existingIdx === undefined;
    if (existingIdx !== undefined) {
      snap.patientsList[existingIdx] = patient;
    } else {
      indexMap.set(id, snap.patientsList.length);
      snap.patientsList.push(patient);
    }
    snap.patientsById.set(id, patient);
    return { patient, isNew };
  }

  /**
   * O(1) upsert/delete of a single `Catalog_МедицинскиеКарты` row into the live snapshot.
   */
  upsertCardRow(raw: RawCardRow): CachedCard | null {
    if (!this.snapshot) return null;
    const snap = this.snapshot;
    const id = (raw.Ref_Key ?? "").trim().toLowerCase();
    if (!id || id === EMPTY_GUID) return null;

    const patientId = (raw.Пациент_Key ?? "").trim().toLowerCase();
    const prev = snap.cardsById.get(id);

    const removeFromPatientList = (pid: string) => {
      const arr = snap.cardsByPatientId.get(pid);
      if (!arr) return;
      const filtered = arr.filter(c => c.id !== id);
      if (filtered.length > 0) snap.cardsByPatientId.set(pid, filtered);
      else snap.cardsByPatientId.delete(pid);
    };

    if (raw.DeletionMark || !patientId || patientId === EMPTY_GUID) {
      if (prev) {
        removeFromPatientList(prev.patientId);
        snap.cardsById.delete(id);
      }
      return null;
    }

    if (prev && prev.patientId !== patientId) {
      removeFromPatientList(prev.patientId);
    }

    const number = (raw.НомерКартыПредставление ?? "").trim();
    const normNumber = normalizeCardToken(number);
    const slashPart = normNumber.split("/")[0] ?? "";
    const shortDigits = slashPart.replace(/^[^0-9]+/, "");

    const card: CachedCard = {
      id,
      patientId,
      number,
      normNumber,
      shortDigits,
      openedDate: isEmpty1cDate(raw.Дата) ? null : (raw.Дата ?? null),
      closedDate: isEmpty1cDate(raw.ДатаЗакрытия) ? null : (raw.ДатаЗакрытия ?? null),
      typeId: raw.ТипМедицинскойКарты_Key ?? EMPTY_GUID,
      statusId: raw.бит_СтатусИстории_Key ?? EMPTY_GUID,
    };

    snap.cardsById.set(id, card);
    const arr = snap.cardsByPatientId.get(patientId) ?? [];
    const existingIdx = arr.findIndex(c => c.id === id);
    if (existingIdx >= 0) arr[existingIdx] = card;
    else arr.push(card);
    arr.sort((a, b) => (b.openedDate ?? "").localeCompare(a.openedDate ?? ""));
    snap.cardsByPatientId.set(patientId, arr);

    return card;
  }

  /**
   * Ensures specific patient GUIDs and/or medical card GUIDs exist in the live snapshot
   * (e.g. when `ДвижениеПациентовВСтационаре` reports a patient admitted seconds ago).
   */
  async ensureEntitiesById(opts: {
    patientIds?: string[];
    cardIds?: string[];
  }): Promise<void> {
    if (!this.snapshot) return;
    const snap = this.snapshot;

    const missingCardIds = [
      ...new Set(
        (opts.cardIds ?? [])
          .map(s => s.trim().toLowerCase())
          .filter(s => s && s !== EMPTY_GUID && !snap.cardsById.has(s))
      ),
    ];

    const candidatePatientIds = new Set<string>(
      (opts.patientIds ?? [])
        .map(s => s.trim().toLowerCase())
        .filter(s => s && s !== EMPTY_GUID)
    );

    for (const group of chunkIds(missingCardIds, 5)) {
      const filter = group.map(id => `Ref_Key eq guid'${id}'`).join(" or ");
      const rows = await this.odata.getCollection<RawCardRow>(
        "Catalog_МедицинскиеКарты",
        { filter, select: [...CARD_SELECT_FIELDS] }
      );
      for (const row of rows) {
        const upserted = this.upsertCardRow(row);
        if (upserted) candidatePatientIds.add(upserted.patientId);
      }
    }

    const missingPatientIds = [...candidatePatientIds].filter(
      id => !snap.patientsById.has(id)
    );

    for (const group of chunkIds(missingPatientIds, 5)) {
      const filter = group.map(id => `Ref_Key eq guid'${id}'`).join(" or ");
      const rows = await this.odata.getCollection<RawPatientRow>(
        "Catalog_Картотека",
        { filter, select: [...PATIENT_SELECT_FIELDS] }
      );
      for (const row of rows) {
        this.upsertPatientRow(row);
      }
    }
  }

  /**
   * Ensures a single patient exists in cache (fetching live from `Catalog_Картотека` if newly registered),
   * and optionally refreshes all of that patient's `Catalog_МедицинскиеКарты` live (deduplicated per 3s window).
   */
  async ensurePatientById(
    patientId: string,
    opts?: { refreshCards?: boolean }
  ): Promise<CachedPatient | null> {
    if (!this.snapshot) return null;
    const id = patientId.trim().toLowerCase();
    if (!id || id === EMPTY_GUID) return null;

    const snap = this.snapshot;
    const existing = snap.patientsById.get(id);
    const needCardsRefresh =
      Boolean(opts?.refreshCards) &&
      Date.now() - (this.patientCardsSyncedAt.get(id) ?? 0) > 3_000;

    if (existing && !needCardsRefresh) {
      return existing;
    }

    const inFlight = this.patientSyncInFlight.get(id);
    if (inFlight) return inFlight;

    const worker = (async (): Promise<CachedPatient | null> => {
      try {
        const [patRows, cardRows] = await Promise.all([
          existing
            ? Promise.resolve<RawPatientRow[] | null>(null)
            : this.odata.getCollection<RawPatientRow>("Catalog_Картотека", {
                filter: `Ref_Key eq guid'${id}'`,
                select: [...PATIENT_SELECT_FIELDS],
              }),
          !existing || needCardsRefresh
            ? this.odata.getCollection<RawCardRow>("Catalog_МедицинскиеКарты", {
                filter: `Пациент_Key eq guid'${id}'`,
                select: [...CARD_SELECT_FIELDS],
              })
            : Promise.resolve<RawCardRow[] | null>(null),
        ]);

        if (patRows) {
          for (const r of patRows) {
            if ((r.Ref_Key ?? "").trim().toLowerCase() === id) {
              this.upsertPatientRow(r);
            }
          }
        }

        const resolvedPatient = snap.patientsById.get(id) ?? null;
        if (!resolvedPatient) {
          return null;
        }

        if (cardRows) {
          for (const c of cardRows) {
            if ((c.Пациент_Key ?? "").trim().toLowerCase() === id) {
              this.upsertCardRow(c);
            }
          }
          this.patientCardsSyncedAt.set(id, Date.now());
        }

        return resolvedPatient;
      } catch (err) {
        if (existing) {
          console.warn(
            "[Cache] Live card refresh warning, serving cached cards:",
            err instanceof Error ? err.message : String(err)
          );
          return existing;
        }
        throw err;
      } finally {
        this.patientSyncInFlight.delete(id);
      }
    })();

    this.patientSyncInFlight.set(id, worker);
    return worker;
  }

  /**
   * Lightweight intraday delta sync: queries ONLY medical cards opened or closed since yesterday 00:00
   * and fetches any newly registered patients referenced by those cards (<100ms, GET-only).
   */
  async syncRecentDelta(
    now: Date = new Date()
  ): Promise<{ upsertedCards: number; newPatients: number }> {
    if (!this.snapshot || this.refreshPromise) {
      return { upsertedCards: 0, newPatients: 0 };
    }
    if (this.deltaPromise) {
      return this.deltaPromise;
    }

    this.deltaPromise = (async () => {
      try {
        const snap = this.snapshot!;
        const sinceDate = new Date(now.getTime());
        sinceDate.setDate(sinceDate.getDate() - 1);
        sinceDate.setHours(0, 0, 0, 0);
        const sinceLiteral = formatLocal1cDateTime(sinceDate);

        const [openedRows, closedRows] = await Promise.all([
          this.odata.getCollection<RawCardRow>("Catalog_МедицинскиеКарты", {
            filter: `Дата ge datetime'${sinceLiteral}'`,
            select: [...CARD_SELECT_FIELDS],
          }),
          this.odata.getCollection<RawCardRow>("Catalog_МедицинскиеКарты", {
            filter: `ДатаЗакрытия ge datetime'${sinceLiteral}'`,
            select: [...CARD_SELECT_FIELDS],
          }),
        ]);

        const uniqueRows = new Map<string, RawCardRow>();
        for (const r of openedRows) {
          const cid = (r.Ref_Key ?? "").trim().toLowerCase();
          if (cid) uniqueRows.set(cid, r);
        }
        for (const r of closedRows) {
          const cid = (r.Ref_Key ?? "").trim().toLowerCase();
          if (cid) uniqueRows.set(cid, r);
        }

        const missingPatients = new Set<string>();
        let upsertedCards = 0;
        for (const r of uniqueRows.values()) {
          const card = this.upsertCardRow(r);
          if (card) {
            upsertedCards++;
            if (!snap.patientsById.has(card.patientId)) {
              missingPatients.add(card.patientId);
            }
          }
        }

        const beforePatients = snap.patientsById.size;
        if (missingPatients.size > 0) {
          await this.ensureEntitiesById({ patientIds: [...missingPatients] });
        }
        const newPatients = Math.max(0, snap.patientsById.size - beforePatients);

        this.lastDeltaSyncIso = new Date().toISOString();
        this.lastDeltaSyncMs = Date.now();
        return { upsertedCards, newPatients };
      } finally {
        this.deltaPromise = null;
      }
    })();

    return this.deltaPromise;
  }

  private hasExactCardMatchInResults(
    items: PatientSearchItem[],
    qCard: string,
    qNoPrefix: string
  ): boolean {
    const qShort = (qNoPrefix.split("/")[0] ?? "").replace(/^[^0-9]+/, "");
    for (const item of items) {
      for (const c of item.cards) {
        const norm = normalizeCardToken(c.number);
        const noPrefix = norm.replace(/^[a-zა-ჰ]+/, "");
        const shortDigits = (norm.split("/")[0] ?? "").replace(/^[^0-9]+/, "");
        if (
          norm === qCard ||
          (qNoPrefix && noPrefix === qNoPrefix) ||
          (qShort && shortDigits === qShort && !qCard.includes("/"))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Direct live OData fallback when a patient/card registered seconds ago is not yet in memory:
   * uses 1C 8.3.7 OData v2 `substringof('...', Field) eq true` ($top=25) and caches matches.
   */
  private async queryLiveSearchFallback(rawQuery: string): Promise<void> {
    if (!this.snapshot) return;
    const snap = this.snapshot;

    const digits = rawQuery.replace(/[^0-9]/g, "").slice(0, 20);
    const nameTokens = rawQuery
      .trim()
      .split(/\s+/)
      .map(sanitizeLiveSearchToken)
      .filter(t => t.length >= 2 && !/^\d+$/.test(t))
      .slice(0, 3);

    const [cardMatches, patMatches] = await Promise.all([
      digits.length >= 2
        ? this.odata.getCollection<RawCardRow>("Catalog_МедицинскиеКарты", {
            filter: `DeletionMark eq false and substringof('${digits}', НомерКартыПредставление) eq true`,
            select: [...CARD_SELECT_FIELDS],
            top: 25,
          })
        : Promise.resolve<RawCardRow[]>([]),
      nameTokens.length > 0
        ? this.odata.getCollection<RawPatientRow>("Catalog_Картотека", {
            filter:
              "DeletionMark eq false and " +
              nameTokens
                .map(t => `substringof('${t}', Description) eq true`)
                .join(" and "),
            select: [...PATIENT_SELECT_FIELDS],
            top: 25,
          })
        : Promise.resolve<RawPatientRow[]>([]),
    ]);

    const needPatientIds = new Set<string>();
    const needCardsForPatientIds = new Set<string>();

    for (const p of patMatches) {
      const { patient } = this.upsertPatientRow(p);
      if (patient) needCardsForPatientIds.add(patient.id);
    }

    for (const c of cardMatches) {
      const card = this.upsertCardRow(c);
      if (card && !snap.patientsById.has(card.patientId)) {
        needPatientIds.add(card.patientId);
      }
    }

    if (needPatientIds.size > 0) {
      await this.ensureEntitiesById({ patientIds: [...needPatientIds] });
    }

    const patIdsForCards = [...needCardsForPatientIds];
    for (const group of chunkIds(patIdsForCards, 5)) {
      const filter = group.map(id => `Пациент_Key eq guid'${id}'`).join(" or ");
      const cards = await this.odata.getCollection<RawCardRow>(
        "Catalog_МедицинскиеКарты",
        { filter, select: [...CARD_SELECT_FIELDS] }
      );
      for (const c of cards) {
        this.upsertCardRow(c);
      }
    }
  }

  /**
   * Searches the <5ms in-memory index first, and automatically falls back to live 1C delta/direct GET
   * when searching for a patient or card number registered seconds ago.
   */
  async searchPatientsWithLiveFallback(
    rawQuery: string,
    limit = 30
  ): Promise<PatientSearchItem[]> {
    const q = normalizeSearchText(rawQuery);
    if (!q) return [];

    let items = this.searchPatients(rawQuery, limit);

    const qCard = normalizeCardToken(rawQuery);
    const qDigitsOnly = qCard.replace(/[^0-9]/g, "");
    const qNoPrefix = qCard.replace(/^[a-zა-ჰ]+/, "");
    const looksLikeCard = /\d/.test(qCard) && qDigitsOnly.length >= 2;
    const hasExactCardHit =
      looksLikeCard && this.hasExactCardMatchInResults(items, qCard, qNoPrefix);

    const needsInlineLive = items.length === 0 || (looksLikeCard && !hasExactCardHit);

    if (needsInlineLive) {
      if (Date.now() - this.lastDeltaSyncMs > 5_000) {
        await this.syncRecentDelta().catch(() => {});
        items = this.searchPatients(rawQuery, limit);
      }
      const stillMissing =
        items.length === 0 ||
        (looksLikeCard && !this.hasExactCardMatchInResults(items, qCard, qNoPrefix));
      if (stillMissing) {
        await this.queryLiveSearchFallback(rawQuery).catch(() => {});
        items = this.searchPatients(rawQuery, limit);
      }
    } else if (Date.now() - this.lastDeltaSyncMs > 15_000) {
      // Background non-blocking delta sync when common surnames hit cache
      void this.syncRecentDelta().catch(() => {});
    }

    return items;
  }

  isCardOpen(card: CachedCard): boolean {
    if (card.closedDate) return false;
    const statusName = this.snapshot?.statusesById.get(card.statusId) ?? "";
    if (CLOSED_STATUS_NAMES.has(statusName)) return false;
    return true;
  }

  getCardKindGe(card: CachedCard): { type: EpisodeKindGe; isStationary: boolean } {
    const rawType = (this.snapshot?.cardTypesById.get(card.typeId) ?? "").toLowerCase();
    const isStationary = rawType.includes("სტაციონარ") || rawType.includes("стационар");
    return {
      type: isStationary ? "სტაციონარი" : "ამბულატორია",
      isStationary,
    };
  }

  toCardBadge(card: CachedCard): PatientCardBadge {
    const { type, isStationary } = this.getCardKindGe(card);
    return {
      id: card.id,
      number: card.number || "უ/ნ",
      type,
      isStationary,
      isOpen: this.isCardOpen(card),
      openedDate: card.openedDate,
    };
  }

  getPatientCardBadges(patientId: string): PatientCardBadge[] {
    const cards = this.data.cardsByPatientId.get(patientId) ?? [];
    return cards.map(c => this.toCardBadge(c));
  }

  /**
   * Scoped strictly to the two target departments of this clinical system:
   * 1) ანგიოლოგია (Angiology)
   * 2) პოსტოპერაციული ინტენსიური (Post-Operative ICU)
   */
  getActiveDepartments(): DepartmentItem[] {
    const out: DepartmentItem[] = [];
    const seen = new Set<string>();

    for (const target of TARGET_WARD_DEPARTMENTS) {
      const byId = this.data.departmentsById.get(target.id);
      if (byId && !byId.deleted) {
        seen.add(byId.id);
        out.push({
          id: byId.id,
          name: byId.name || target.name,
          shortName: target.shortName,
          physicalBeds: target.physicalBeds,
        });
        continue;
      }
      // Fallback match by exact Georgian name (supports synthetic IDs in unit tests)
      const byName = [...this.data.departmentsById.values()].find(
        d => !d.deleted && d.name === target.name && !seen.has(d.id)
      );
      if (byName) {
        seen.add(byName.id);
        out.push({
          id: byName.id,
          name: byName.name,
          shortName: target.shortName,
          physicalBeds:
            target.id === ANGIOLOGY_DEPARTMENT_ID ||
            target.id === POSTOP_ICU_DEPARTMENT_ID
              ? target.physicalBeds
              : undefined,
        });
      }
    }

    return out;
  }

  /**
   * Fast (<5ms) in-memory search by patient name (`გვარი სახელი`) OR history/card number (`A 123/26`, `123/26`, `123`).
   */
  searchPatients(rawQuery: string, limit = 30): PatientSearchItem[] {
    const snap = this.data;
    const q = normalizeSearchText(rawQuery);
    if (!q) return [];

    const qTokens = q.split(" ").filter(Boolean);
    const qCard = normalizeCardToken(rawQuery);
    const looksLikeCardQuery = /\d/.test(qCard);

    const scored = new Map<string, number>();

    // 1. Card number search (`A 123/26`, `123/26`, `123`)
    if (looksLikeCardQuery) {
      const qNoPrefix = qCard.replace(/^[a-zა-ჰ]+/, "");
      for (const card of snap.cardsById.values()) {
        if (!card.normNumber) continue;
        let score = 0;
        if (card.normNumber === qCard || (qNoPrefix && card.normNumber.endsWith(qNoPrefix) && card.normNumber.replace(/^[a-zა-ჰ]+/, "") === qNoPrefix)) {
          score = 1000;
        } else if (card.shortDigits === qCard || (qNoPrefix && card.shortDigits === qNoPrefix)) {
          score = 900;
        } else if (card.normNumber.includes(qCard) || (qNoPrefix.length >= 2 && card.normNumber.includes(qNoPrefix))) {
          score = 750;
        }
        if (score > 0) {
          if (this.isCardOpen(card)) score += 25;
          const prev = scored.get(card.patientId) ?? 0;
          if (score > prev) scored.set(card.patientId, score);
        }
      }
    }

    // 2. Full name token search (`გვარი სახელი მამისსახელი` in any token order)
    for (const p of snap.patientsList) {
      let allMatch = true;
      let tokenPrefixHits = 0;
      for (const qt of qTokens) {
        if (p.nameTokens.some(nt => nt.startsWith(qt))) {
          tokenPrefixHits++;
        } else if (!p.normName.includes(qt)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;

      let score = 500 + tokenPrefixHits * 80;
      if (p.normName.startsWith(q)) score += 120;
      const cards = snap.cardsByPatientId.get(p.id);
      if (cards && cards.length > 0) {
        score += 20;
        if (cards.some(c => this.isCardOpen(c))) score += 30;
      }
      const prev = scored.get(p.id) ?? 0;
      if (score > prev) scored.set(p.id, score);
    }

    const topIds = [...scored.entries()]
      .sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        const pa = snap.patientsById.get(a[0])?.fullName ?? "";
        const pb = snap.patientsById.get(b[0])?.fullName ?? "";
        return pa.localeCompare(pb, "ka");
      })
      .slice(0, limit)
      .map(e => e[0]);

    const items: PatientSearchItem[] = [];
    for (const id of topIds) {
      const p = snap.patientsById.get(id);
      if (!p) continue;
      items.push({
        id: p.id,
        fullName: p.fullName,
        cards: this.getPatientCardBadges(p.id),
      });
    }
    return items;
  }
}

export { formatDateGe };
