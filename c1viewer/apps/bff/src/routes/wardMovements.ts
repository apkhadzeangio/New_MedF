import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID, formatDateGe, formatTimeGe,
  type WardMovementListItem, type WardMovementsResponse, type WardMovementTabKind,
} from "@1c-to-1r/shared";
import { formatLocal1cDateTime, type CachedCard, type CachedPatient, type ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import { resolveScopedDepartment, type ScopedDepartment } from "./wardBuilder.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_WARD_MOVEMENTS_TTL_MS = 120_000;
const MAX_MOVEMENTS_CACHE = 60, MAX_GEN_KEYS = 100;
const DEFAULT_DAYS = 14, MIN_DAYS = 1, MAX_DAYS = 30, DAY_MS = 86_400_000;

const WARD_MOVEMENTS_SELECT = [
  "Period", "Active", "Пациент_Key", "МедицинскаяКарта_Key",
  "Подразделение_Key", "ПредыдущееПодразделение_Key", "ТипДвижения",
];

export interface RawWardOutgoingMovementRow {
  Period?: string; Active?: boolean; Пациент_Key?: string; МедицинскаяКарта_Key?: string;
  Подразделение_Key?: string; ПредыдущееПодразделение_Key?: string; ТипДвижения?: string;
}

interface CachedMovementSplit {
  fetchedAt: string;
  discharged: WardMovementListItem[];
  transferred: WardMovementListItem[];
}

function isUnauthorizedError(err: unknown): boolean {
  return /\bHTTP\s+401\b/i.test(err instanceof Error ? err.message : String(err));
}
function isTimeoutError(err: unknown): boolean {
  return /timeout|aborted|timed out/i.test(err instanceof Error ? err.message : String(err));
}
function parseDaysParam(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DAYS;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(MAX_DAYS, Math.max(MIN_DAYS, n)) : DEFAULT_DAYS;
}
function parseKindParam(raw: string | undefined): WardMovementTabKind | null {
  if (raw === undefined || raw.trim() === "") return "discharged";
  const norm = raw.trim().toLowerCase();
  return norm === "discharged" || norm === "transferred" ? norm : null;
}
function mapOutgoingMovementLabelGe(moveType: string): string {
  if (moveType === "Выписка") return "გაწერა";
  if (moveType === "ПереводВДругоеОтделение") return "გადაყვანა სხვა განყოფილებაში";
  return moveType || "—";
}
function lookupDeptName(departmentsById: Map<string, { name: string }>, rawKey: string | undefined): string {
  const key = (rawKey ?? "").trim();
  if (!key || key.toLowerCase() === EMPTY_GUID) return "";
  return (departmentsById.get(key)?.name ?? departmentsById.get(key.toLowerCase())?.name ?? "").trim();
}
function classifyOutgoingRow(row: RawWardOutgoingMovementRow, sourceDeptNorm: string): "discharged" | "transferred" | null {
  if (row.Active === false) return null;
  const moveType = (row.ТипДвижения ?? "").trim();
  if (moveType === "Выписка") return "discharged";
  if (moveType === "ПереводВДругоеОтделение") {
    const destDeptId = (row.Подразделение_Key ?? "").trim().toLowerCase();
    if (destDeptId && destDeptId !== EMPTY_GUID && destDeptId !== sourceDeptNorm) return "transferred";
  }
  return null;
}

export function buildWardMovementSplit(params: {
  departmentId: string;
  rows: RawWardOutgoingMovementRow[];
  patientsById: Map<string, CachedPatient>;
  cardsById: Map<string, CachedCard>;
  departmentsById: Map<string, { name: string }>;
  fetchedAt: string;
}): CachedMovementSplit {
  const { departmentId, rows, patientsById, cardsById, departmentsById, fetchedAt } = params;
  const sourceDeptNorm = departmentId.trim().toLowerCase();
  const dischargedByKey = new Map<string, WardMovementListItem>();
  const transferredByKey = new Map<string, WardMovementListItem>();

  for (const row of rows) {
    const bucketKind = classifyOutgoingRow(row, sourceDeptNorm);
    if (!bucketKind) continue;

    const patientId = (row.Пациент_Key ?? "").trim().toLowerCase();
    if (!patientId || patientId === EMPTY_GUID) continue;
    const rawEpisode = (row.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
    const episodeId = rawEpisode && rawEpisode !== EMPTY_GUID ? rawEpisode : "";
    const period = (row.Period ?? "").trim();
    const moveType = (row.ТипДвижения ?? "").trim();
    const patient = patientsById.get(patientId);
    const card = episodeId ? cardsById.get(episodeId) : undefined;

    const item: WardMovementListItem = {
      patientId, fullName: patient?.fullName || "უცნობი პაციენტი",
      episodeId, episodeNumber: card?.number || "უ/ნ",
      period, dateFormatted: formatDateGe(period), timeFormatted: formatTimeGe(period),
      movementTypeRaw: moveType, movementLabelGe: mapOutgoingMovementLabelGe(moveType),
      destinationDepartmentName: bucketKind === "transferred" ? lookupDeptName(departmentsById, row.Подразделение_Key) : "",
    };

    const dedupeKey = `${patientId}:${episodeId}`;
    const targetMap = bucketKind === "discharged" ? dischargedByKey : transferredByKey;
    const prev = targetMap.get(dedupeKey);
    if (!prev || period.localeCompare(prev.period) > 0) targetMap.set(dedupeKey, item);
  }

  const sortNewestFirst = (a: WardMovementListItem, b: WardMovementListItem) => {
    const p = b.period.localeCompare(a.period);
    return p !== 0 ? p : a.fullName.localeCompare(b.fullName, "ka");
  };
  return {
    fetchedAt,
    discharged: [...dischargedByKey.values()].sort(sortNewestFirst),
    transferred: [...transferredByKey.values()].sort(sortNewestFirst),
  };
}

/**
 * Strictly READ-ONLY `GET /api/wards/:departmentId/movements?kind=discharged|transferred&days=14&refresh=1`
 * Shared 2-minute cache + in-flight dedupe per `(departmentId, days)` serves both tabs from ONE RecordType query.
 */
export function registerWardMovementRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; odata: ODataClient; ttlMs?: number; now?: () => number }
): void {
  const { cache, odata, ttlMs = DEFAULT_WARD_MOVEMENTS_TTL_MS, now = () => Date.now() } = deps;
  const movementsCache = new Map<string, { expiresAt: number; payload: CachedMovementSplit }>();
  const inFlight = new Map<string, Promise<CachedMovementSplit>>();
  const refreshInFlight = new Map<string, Promise<CachedMovementSplit>>();
  const generation = new Map<string, number>();

  function putCache(key: string, payload: CachedMovementSplit): void {
    if (movementsCache.size >= MAX_MOVEMENTS_CACHE && !movementsCache.has(key)) {
      const oldest = movementsCache.keys().next().value;
      if (oldest) movementsCache.delete(oldest);
    }
    movementsCache.set(key, { expiresAt: now() + ttlMs, payload });
  }
  function bumpGen(key: string): void {
    if (!generation.has(key) && generation.size >= MAX_GEN_KEYS) {
      const oldest = generation.keys().next().value;
      if (oldest) generation.delete(oldest);
    }
    generation.set(key, (generation.get(key) ?? 0) + 1);
  }

  async function loadMovementsLive(dept: ScopedDepartment, days: number): Promise<CachedMovementSplit> {
    const nowMs = now();
    const sinceIso = formatLocal1cDateTime(new Date(nowMs - days * DAY_MS));
    const rows = await odata.getCollection<RawWardOutgoingMovementRow>(
      "InformationRegister_ДвижениеПациентовВСтационаре_RecordType",
      {
        filter: `ПредыдущееПодразделение_Key eq guid'${dept.id}' and Period ge datetime'${sinceIso}' and Active eq true`,
        select: WARD_MOVEMENTS_SELECT,
      }
    );

    const sourceDeptNorm = dept.id.trim().toLowerCase();
    const preSnap = cache.data;
    const missingPatientIds = new Set<string>(), missingCardIds = new Set<string>();
    for (const r of rows) {
      if (!classifyOutgoingRow(r, sourceDeptNorm)) continue;
      const pid = (r.Пациент_Key ?? "").trim().toLowerCase();
      if (!pid || pid === EMPTY_GUID) continue;
      if (!preSnap.patientsById.has(pid)) missingPatientIds.add(pid);
      const cid = (r.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      if (cid && cid !== EMPTY_GUID && !preSnap.cardsById.has(cid)) missingCardIds.add(cid);
    }
    if (missingPatientIds.size > 0 || missingCardIds.size > 0) {
      await cache.ensureEntitiesById({ patientIds: [...missingPatientIds], cardIds: [...missingCardIds] });
    }
    const freshSnap = cache.data;
    return buildWardMovementSplit({
      departmentId: dept.id, rows,
      patientsById: freshSnap.patientsById, cardsById: freshSnap.cardsById,
      departmentsById: freshSnap.departmentsById, fetchedAt: new Date(nowMs).toISOString(),
    });
  }

  function toResponse(
    deptId: string, kind: WardMovementTabKind, days: number, payload: CachedMovementSplit, fromCache: boolean
  ): WardMovementsResponse {
    const items = kind === "discharged" ? payload.discharged : payload.transferred;
    return { departmentId: deptId, kind, days, fetchedAt: payload.fetchedAt, fromCache, totalCount: items.length, items };
  }

  app.get<{
    Params: { departmentId: string };
    Querystring: { kind?: string; days?: string; refresh?: string };
  }>("/api/wards/:departmentId/movements", async (req, reply) => {
    if (cache.status !== "ready") return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });

    const departmentId = req.params.departmentId.trim().toLowerCase();
    if (!GUID_RE.test(departmentId)) {
      return reply.status(400).send({ error: "არასწორი განყოფილების იდენტიფიკატორი" });
    }
    const scopedDept = resolveScopedDepartment(departmentId, cache);
    if (!scopedDept) {
      return reply.status(404).send({
        error: "ეს განყოფილება სისტემის არეალში არ შედის (ხელმისაწვდომია მხოლოდ ანგიოლოგია და პოსტოპერაციული ინტენსიური)",
      });
    }
    const kind = parseKindParam(req.query.kind);
    if (!kind) {
      return reply.status(400).send({ error: "არასწორი მოძრაობის ტიპი (მხარდაჭერილია: discharged, transferred)" });
    }

    const days = parseDaysParam(req.query.days);
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const key = `${scopedDept.id.toLowerCase()}:${days}`;

    try {
      if (!forceRefresh) {
        const hit = movementsCache.get(key);
        if (hit && hit.expiresAt > now()) return toResponse(scopedDept.id, kind, days, hit.payload, true);
        const existing = refreshInFlight.get(key) ?? inFlight.get(key);
        if (existing) return toResponse(scopedDept.id, kind, days, await existing, false);
        const genAtStart = generation.get(key) ?? 0;
        const p = loadMovementsLive(scopedDept, days)
          .then(payload => { if ((generation.get(key) ?? 0) === genAtStart) putCache(key, payload); return payload; })
          .finally(() => { inFlight.delete(key); });
        inFlight.set(key, p);
        return toResponse(scopedDept.id, kind, days, await p, false);
      }

      bumpGen(key);
      movementsCache.delete(key);
      const existingRefresh = refreshInFlight.get(key);
      if (existingRefresh) return toResponse(scopedDept.id, kind, days, await existingRefresh, false);
      const p = loadMovementsLive(scopedDept, days)
        .then(payload => { putCache(key, payload); return payload; })
        .finally(() => { refreshInFlight.delete(key); });
      refreshInFlight.set(key, p);
      return toResponse(scopedDept.id, kind, days, await p, false);
    } catch (err) {
      if (isUnauthorizedError(err)) return reply.status(401).send({ error: "1C ავტორიზაციის შეცდომა (HTTP 401)" });
      if (isTimeoutError(err)) return reply.status(504).send({ error: "1C სერვერის მოლოდინის დრო ამოიწურა" });
      return reply.status(502).send({ error: "1C სერვერი დროებით მიუწვდომელია" });
    }
  });
}
