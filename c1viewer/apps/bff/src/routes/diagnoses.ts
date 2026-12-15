import type { FastifyInstance } from "fastify";
import type { PatientDiagnosesResponse } from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  buildPatientDiagnoses,
  type RawDiagnosisRegisterRow,
  type RawHospitalizationLinkRow,
} from "./diagnosisBuilder.ts";

export {
  buildPatientDiagnoses,
  mapDiagnosisKind,
  mapRecorderSourceGe,
  stripTrailingIcdCode,
  type RawDiagnosisRegisterRow,
  type RawHospitalizationLinkRow,
} from "./diagnosisBuilder.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_DIAGNOSES_CACHE_TTL_MS = 30_000;
const MAX_DIAGNOSES_CACHE = 80;
const MAX_GENERATION_KEYS = 200;

const DIAG_REG_SELECT = [
  "Period", "Recorder", "Recorder_Type", "LineNumber", "Active",
  "Пациент_Key", "МедицинскаяКарта_Key", "ТипДиагноза",
  "Диагноз_Key", "ДиагнозПроизвольно", "бит_Болезнь_Key",
];
const HOSP_LINK_SELECT = [
  "Ref_Key", "Date", "DeletionMark", "ДатаГоспитализации",
  "МедицинскаяКарта_Key", "Основание_Key",
];

interface RawPatientDiagnosesPayload {
  registerRows: RawDiagnosisRegisterRow[];
  hospitalizations: RawHospitalizationLinkRow[];
  fetchedAt: string;
}

export function registerDiagnosisRoutes(
  app: FastifyInstance,
  deps: {
    cache: ReferenceCache;
    odata: ODataClient;
    diagnosesTtlMs?: number;
    now?: () => number;
  }
): void {
  const {
    cache,
    odata,
    diagnosesTtlMs = DEFAULT_DIAGNOSES_CACHE_TTL_MS,
    now = () => Date.now(),
  } = deps;

  const diagnosesCache = new Map<string, { expiresAt: number; payload: RawPatientDiagnosesPayload }>();
  const diagnosesInFlight = new Map<string, Promise<RawPatientDiagnosesPayload>>();
  const diagnosesRefreshInFlight = new Map<string, Promise<RawPatientDiagnosesPayload>>();
  const refreshGeneration = new Map<string, number>();

  function getRefreshGeneration(patientId: string): number {
    const val = refreshGeneration.get(patientId);
    if (val === undefined) return 0;
    refreshGeneration.delete(patientId);
    refreshGeneration.set(patientId, val);
    return val;
  }

  function bumpRefreshGeneration(patientId: string): number {
    const next = (refreshGeneration.get(patientId) ?? 0) + 1;
    if (refreshGeneration.has(patientId)) {
      refreshGeneration.delete(patientId);
    } else if (refreshGeneration.size >= MAX_GENERATION_KEYS) {
      const oldest = refreshGeneration.keys().next().value;
      if (oldest) refreshGeneration.delete(oldest);
    }
    refreshGeneration.set(patientId, next);
    return next;
  }

  function putDiagnosesCache(patientId: string, payload: RawPatientDiagnosesPayload): void {
    if (diagnosesCache.size >= MAX_DIAGNOSES_CACHE && !diagnosesCache.has(patientId)) {
      const oldest = diagnosesCache.keys().next().value;
      if (oldest) diagnosesCache.delete(oldest);
    }
    diagnosesCache.set(patientId, { expiresAt: now() + diagnosesTtlMs, payload });
  }

  async function fetchRawPatientDiagnoses(patientId: string): Promise<RawPatientDiagnosesPayload> {
    // Do NOT filter МедицинскаяКарта_Key at OData level: ER Document_ПоступлениеПациентаВСтационар
    // rows carry empty МедицинскаяКарта_Key and link via Document_Госпитализация.Основание_Key.
    const [registerRows, hospitalizations] = await Promise.all([
      odata.getCollection<RawDiagnosisRegisterRow>(
        "InformationRegister_СведенияОДиагнозахПациентов_RecordType",
        { filter: `Пациент_Key eq guid'${patientId}' and Active eq true`, select: DIAG_REG_SELECT }
      ),
      odata.getCollection<RawHospitalizationLinkRow>("Document_Госпитализация", {
        filter: `Пациент_Key eq guid'${patientId}' and DeletionMark eq false`,
        select: HOSP_LINK_SELECT,
      }),
    ]);
    return { registerRows, hospitalizations, fetchedAt: new Date(now()).toISOString() };
  }

  async function getRawPatientDiagnoses(
    patientId: string,
    forceRefresh: boolean
  ): Promise<RawPatientDiagnosesPayload> {
    if (!forceRefresh) {
      const hit = diagnosesCache.get(patientId);
      if (hit && hit.expiresAt > now()) return hit.payload;

      const existing = diagnosesRefreshInFlight.get(patientId) ?? diagnosesInFlight.get(patientId);
      if (existing) return existing;

      const genAtStart = getRefreshGeneration(patientId);
      const promise = fetchRawPatientDiagnoses(patientId)
        .then(payload => {
          if (getRefreshGeneration(patientId) === genAtStart) putDiagnosesCache(patientId, payload);
          return payload;
        })
        .finally(() => { diagnosesInFlight.delete(patientId); });
      diagnosesInFlight.set(patientId, promise);
      return promise;
    }

    // forceRefresh: evict cache and NEVER join a stale pre-refresh non-refresh promise
    bumpRefreshGeneration(patientId);
    diagnosesCache.delete(patientId);

    const existingRefresh = diagnosesRefreshInFlight.get(patientId);
    if (existingRefresh) return existingRefresh;

    const promise = fetchRawPatientDiagnoses(patientId)
      .then(payload => {
        putDiagnosesCache(patientId, payload);
        return payload;
      })
      .finally(() => { diagnosesRefreshInFlight.delete(patientId); });
    diagnosesRefreshInFlight.set(patientId, promise);
    return promise;
  }

  /**
   * §5 GET /api/patients/:id/diagnoses?episode=&refresh=1
   * Cached per-patient (30s TTL) + in-flight dedupe; episode filtering happens in memory (0 extra calls).
   */
  app.get<{
    Params: { id: string };
    Querystring: { episode?: string; refresh?: string };
  }>("/api/patients/:id/diagnoses", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    const patientId = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(patientId)) {
      return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    }
    const snap = cache.data;
    const ensuredPatient = snap.patientsById.get(patientId) ?? (await cache.ensurePatientById(patientId));
    if (!ensuredPatient) {
      return reply.status(404).send({ error: "პაციენტი ვერ მოიძებნა" });
    }
    const rawEpisode = (req.query.episode ?? "").trim().toLowerCase();
    const episodeId = rawEpisode && rawEpisode !== "all" ? rawEpisode : null;
    if (episodeId && !GUID_RE.test(episodeId)) {
      return reply.status(400).send({ error: "არასწორი ისტორიის იდენტიფიკატორი" });
    }

    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const payload = await getRawPatientDiagnoses(patientId, forceRefresh);
    const { summary, items } = buildPatientDiagnoses({
      registerRows: payload.registerRows,
      hospitalizations: payload.hospitalizations,
      icd10ById: snap.icd10ById,
      cardsById: snap.cardsById,
      episodeFilterId: episodeId,
    });
    const response: PatientDiagnosesResponse = {
      patientId, episodeId, summary, items, fetchedAt: payload.fetchedAt,
    };
    return response;
  });
}
