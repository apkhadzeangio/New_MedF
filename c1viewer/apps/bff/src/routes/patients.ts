import type { FastifyInstance } from "fastify";
import {
  computeAgeYears,
  formatDateGe,
  isEmpty1cDate,
  mapSexToGe,
  type PatientEpisodesResponse,
  type PatientHeaderResponse,
  type PatientSearchResponse,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import type { DemographicsCache } from "./wardLoader.ts";
import {
  loadPatientEpisodesLive,
  selectDefaultEpisodeId,
  selectPrimaryCardBadge,
  type PatientDataRecord,
} from "./episodeBuilder.ts";

export {
  selectDefaultEpisodeId,
  selectPrimaryCardBadge,
  type DischargeRecord,
  type Form066Record,
  type HospitalizationRecord,
  type PatientDataRecord,
} from "./episodeBuilder.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_EPISODES_CACHE_TTL_MS = 20_000;
const MAX_EPISODES_CACHE = 80;

export function registerPatientRoutes(
  app: FastifyInstance,
  deps: {
    cache: ReferenceCache;
    odata: ODataClient;
    demographicsCache?: DemographicsCache;
    episodesCacheTtlMs?: number;
    now?: () => number;
  }
): void {
  const {
    cache,
    odata,
    demographicsCache,
    episodesCacheTtlMs = DEFAULT_EPISODES_CACHE_TTL_MS,
    now = () => Date.now(),
  } = deps;

  const episodesCache = new Map<
    string,
    { expiresAt: number; data: PatientEpisodesResponse }
  >();
  const episodesInFlight = new Map<string, Promise<PatientEpisodesResponse | null>>();

  function putEpisodesCache(key: string, data: PatientEpisodesResponse): void {
    if (episodesCache.size >= MAX_EPISODES_CACHE && !episodesCache.has(key)) {
      const oldest = episodesCache.keys().next().value;
      if (oldest) episodesCache.delete(oldest);
    }
    episodesCache.set(key, { expiresAt: now() + episodesCacheTtlMs, data });
  }

  /**
   * §5 GET /api/patients?q=
   * Searches in-memory index (<=30 patients: id, fullName, card numbers).
   */
  app.get<{ Querystring: { q?: string } }>("/api/patients", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({
        error: "ცნობარების ქეში იტვირთება, გთხოვთ დაელოდოთ რამდენიმე წამს.",
      });
    }
    const q = (req.query.q ?? "").trim();
    const t0 = performance.now();
    const items = q ? await cache.searchPatientsWithLiveFallback(q, 30) : [];
    const tookMs = Number((performance.now() - t0).toFixed(2));
    const response: PatientSearchResponse = { query: q, tookMs, items };
    return response;
  });

  /**
   * §5 GET /api/patients/:id
   * Header: fullName, birthDate, age, sex, cards (reuses shared 10-min DemographicsCache when warm).
   */
  app.get<{
    Params: { id: string };
    Querystring: { refresh?: string };
  }>("/api/patients/:id", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    const id = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(id)) {
      return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    }

    const cachedPatient = await cache.ensurePatientById(id, { refreshCards: true });
    if (!cachedPatient) {
      return reply.status(404).send({ error: "პაციენტი ვერ მოიძებნა" });
    }

    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const nowMs = now();
    const cachedDem = !forceRefresh ? demographicsCache?.get(id, nowMs) : undefined;

    let birthDate: string | null;
    let sex: PatientHeaderResponse["sex"];
    let fioFromReg = "";

    if (cachedDem) {
      birthDate = cachedDem.birthDate;
      sex = cachedDem.sex;
    } else {
      const records = await odata.getCollection<PatientDataRecord>(
        "InformationRegister_ДанныеПациентов_RecordType",
        {
          filter: `Пациент_Key eq guid'${id}'`,
          select: [
            "Period",
            "Active",
            "ДатаРождения",
            "Фамилия",
            "Имя",
            "Отчество",
            "Пол",
          ],
        }
      );

      const activeRecords = records
        .filter(r => r.Active !== false)
        .sort((a, b) => (b.Period ?? "").localeCompare(a.Period ?? ""));
      const latest = activeRecords[0];

      birthDate =
        latest?.ДатаРождения && !isEmpty1cDate(latest.ДатаРождения)
          ? latest.ДатаРождения
          : null;
      sex = mapSexToGe(latest?.Пол);
      fioFromReg = latest
        ? [latest.Фамилия, latest.Имя, latest.Отчество]
            .map(s => (s ?? "").trim())
            .filter(Boolean)
            .join(" ")
        : "";

      demographicsCache?.set(id, { birthDate, sex }, nowMs);
    }

    const cards = cache.getPatientCardBadges(id);
    const primaryEpisode = selectPrimaryCardBadge(cards);
    const nowDate = new Date(nowMs);

    const response: PatientHeaderResponse = {
      id,
      fullName: cachedPatient.fullName || fioFromReg,
      birthDate,
      birthDateFormatted: formatDateGe(birthDate),
      ageYears: computeAgeYears(birthDate, nowDate),
      sex,
      cards,
      primaryEpisode,
    };
    return response;
  });

  /**
   * §5 GET /api/patients/:id/episodes?episode=<hint>&refresh=1
   * Histories with optional `?episode=` hint (skips 5-card doc date-scan when matched) + 20s cache/dedupe.
   */
  app.get<{
    Params: { id: string };
    Querystring: { episode?: string; refresh?: string };
  }>("/api/patients/:id/episodes", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    const id = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(id)) {
      return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    }

    const rawHint = (req.query.episode ?? "").trim().toLowerCase();
    const hintedEpisodeId = rawHint && GUID_RE.test(rawHint) ? rawHint : null;
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const cacheKey = `${id}:${hintedEpisodeId ?? "auto"}`;
    const nowMs = now();

    if (!forceRefresh) {
      const hit = episodesCache.get(cacheKey);
      if (hit && hit.expiresAt > nowMs) return hit.data;

      if (hintedEpisodeId) {
        const autoHit = episodesCache.get(`${id}:auto`);
        if (autoHit && autoHit.expiresAt > nowMs) {
          const matched = autoHit.data.episodes.find(
            ep => ep.id.toLowerCase() === hintedEpisodeId
          );
          if (matched) {
            return { ...autoHit.data, defaultEpisodeId: matched.id };
          }
        }
      }
    }

    let promise = episodesInFlight.get(cacheKey);
    if (!promise) {
      promise = loadPatientEpisodesLive({
        patientId: id,
        hintedEpisodeId,
        cache,
        odata,
      })
        .then(res => {
          if (res) putEpisodesCache(cacheKey, res);
          return res;
        })
        .finally(() => {
          episodesInFlight.delete(cacheKey);
        });
      episodesInFlight.set(cacheKey, promise);
    }

    const result = await promise;
    if (!result) {
      return reply.status(404).send({ error: "პაციენტი ვერ მოიძებნა" });
    }
    return result;
  });
}
