import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID,
  computeAgeYears,
  computeBedDays,
  formatDateGe,
  isEmpty1cDate,
  mapOutcomeToGe,
  mapSexToGe,
  type EpisodeKindGe,
  type EpisodeSummary,
  type PatientCardBadge,
  type PatientEpisodesResponse,
  type PatientHeaderResponse,
  type PatientSearchResponse,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PatientDataRecord {
  Period: string;
  Active?: boolean;
  ДатаРождения?: string;
  Имя?: string;
  Отчество?: string;
  Фамилия?: string;
  Пол?: string;
}

interface Form066Record {
  Ref_Key: string;
  Date: string;
  DeletionMark: boolean;
  Posted: boolean;
  МедицинскаяКарта_Key: string;
  ДатаПоступления: string;
  ДатаВыписки: string;
  РезультатГоспитализации: string;
  ИсходГоспитализации: string;
  бит_ВидФормы: string;
  бит_НомерИстории: string;
  бит_СтатусИстории_Key: string;
  бит_КлиническийДиагноз: string;
  бит_ОтброшеннаяИстория: boolean;
}

interface HospitalizationRecord {
  Ref_Key: string;
  Date: string;
  DeletionMark: boolean;
  Posted: boolean;
  МедицинскаяКарта_Key: string;
  ДатаГоспитализации: string;
}

interface DischargeRecord {
  Ref_Key: string;
  Date: string;
  DeletionMark: boolean;
  Posted: boolean;
  МедицинскаяКарта_Key: string;
  ДатаВыписки: string;
  РезультатГоспитализации: string;
  ИсходЗаболевания: string;
  бит_КлиническийДиагноз: string;
}

/**
 * Picks primary card badge from cached cards (sorted newest openedDate first)
 * without letting an old unclosed ambulatory card override a newer hospitalization!
 */
export function selectPrimaryCardBadge(
  cards: PatientCardBadge[]
): PatientCardBadge | null {
  if (cards.length === 0) return null;
  const newest = cards[0]!;
  // Only prefer an open stationary card if it is at least as recent as the newest card (or within 45 days)
  const openStat = cards.find(c => c.isStationary && c.isOpen);
  if (openStat) {
    const tOpen = openStat.openedDate ? Date.parse(openStat.openedDate) : 0;
    const tNewest = newest.openedDate ? Date.parse(newest.openedDate) : 0;
    if (tOpen >= tNewest - 45 * 24 * 3600 * 1000) {
      return openStat;
    }
  }
  const newestStat = cards.find(c => c.isStationary);
  if (
    newestStat &&
    (newestStat.openedDate ?? "") >= (newest.openedDate ?? "")
  ) {
    return newestStat;
  }
  return newest;
}

function episodeEffectiveDate(ep: EpisodeSummary): string {
  const candidates = [
    ep.latestDocumentDate ?? "",
    ep.dischargeDate ?? "",
    ep.admissionDate ?? "",
    ep.closedDate ?? "",
    ep.openedDate ?? "",
  ];
  return candidates.reduce((max, cur) => (cur > max ? cur : max), "");
}

function episodeClinicalDateWithoutDocs(ep: EpisodeSummary): string {
  const candidates = [
    ep.dischargeDate ?? "",
    ep.admissionDate ?? "",
    ep.closedDate ?? "",
    ep.openedDate ?? "",
  ];
  return candidates.reduce((max, cur) => (cur > max ? cur : max), "");
}

/**
 * Fix #5: Default episode selection rule:
 * 1) Episode containing the most recent medical document (`latestDocumentDate`),
 * 2) Fallback: latest stationary episode by date (`ბოლო თარიღის მქონე სტაციონარი`),
 * 3) Fallback: latest episode overall by date (never naively picking an old unclosed ambulatory card).
 */
export function selectDefaultEpisodeId(
  episodes: EpisodeSummary[]
): string | null {
  if (episodes.length === 0) return null;

  const withDocs = episodes.filter(e => Boolean(e.latestDocumentDate));
  if (withDocs.length > 0) {
    const sortedByDoc = [...withDocs].sort((a, b) => {
      const cmp = (b.latestDocumentDate ?? "").localeCompare(
        a.latestDocumentDate ?? ""
      );
      if (cmp !== 0) return cmp;
      if (a.isStationary !== b.isStationary) return a.isStationary ? -1 : 1;
      return episodeClinicalDateWithoutDocs(b).localeCompare(
        episodeClinicalDateWithoutDocs(a)
      );
    });
    return sortedByDoc[0]!.id;
  }

  const stationaries = episodes.filter(e => e.isStationary);
  if (stationaries.length > 0) {
    const sortedStat = [...stationaries].sort((a, b) =>
      episodeClinicalDateWithoutDocs(b).localeCompare(
        episodeClinicalDateWithoutDocs(a)
      )
    );
    return sortedStat[0]!.id;
  }

  const sortedAll = [...episodes].sort((a, b) =>
    episodeClinicalDateWithoutDocs(b).localeCompare(
      episodeClinicalDateWithoutDocs(a)
    )
  );
  return sortedAll[0]!.id;
}

export function registerPatientRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; odata: ODataClient }
): void {
  const { cache, odata } = deps;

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
   * Header: fullName, birthDate, age, sex, cards (ДанныеПациентов latest + live card sync).
   */
  app.get<{ Params: { id: string } }>("/api/patients/:id", async (req, reply) => {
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

    const birthDate =
      latest?.ДатаРождения && !isEmpty1cDate(latest.ДатаРождения)
        ? latest.ДатаРождения
        : null;
    const fioFromReg = latest
      ? [latest.Фамилия, latest.Имя, latest.Отчество]
          .map(s => (s ?? "").trim())
          .filter(Boolean)
          .join(" ")
      : "";

    const cards = cache.getPatientCardBadges(id);
    const primaryEpisode = selectPrimaryCardBadge(cards);

    const response: PatientHeaderResponse = {
      id,
      fullName: cachedPatient.fullName || fioFromReg,
      birthDate,
      birthDateFormatted: formatDateGe(birthDate),
      ageYears: computeAgeYears(birthDate),
      sex: mapSexToGe(latest?.Пол),
      cards,
      primaryEpisode,
    };
    return response;
  });

  /**
   * §5 GET /api/patients/:id/episodes
   * Histories from Catalog_МедицинскиеКарты + Document_Форма066у (+ Госпитализация/Выписка fallback).
   */
  app.get<{ Params: { id: string } }>("/api/patients/:id/episodes", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    const id = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(id)) {
      return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    }

    const ensuredPatient = await cache.ensurePatientById(id, { refreshCards: true });
    if (!ensuredPatient) {
      return reply.status(404).send({ error: "პაციენტი ვერ მოიძებნა" });
    }
    const snap = cache.data;

    const rawCards = snap.cardsByPatientId.get(id) ?? [];
    if (rawCards.length === 0) {
      const emptyResp: PatientEpisodesResponse = { patientId: id, episodes: [] };
      return emptyResp;
    }

    const stationaryCards = rawCards.filter(c => cache.getCardKindGe(c).isStationary);
    const f66ByCard = new Map<string, Form066Record>();
    const vypByCard = new Map<string, DischargeRecord>();
    const hospByCard = new Map<string, HospitalizationRecord>();

    if (stationaryCards.length > 0) {
      // Fetch Госпитализация for this patient in 1 call (has Пациент_Key!)
      const hospPromise = odata.getCollection<HospitalizationRecord>(
        "Document_Госпитализация",
        {
          filter: `Пациент_Key eq guid'${id}' and DeletionMark eq false`,
          select: [
            "Ref_Key",
            "Date",
            "DeletionMark",
            "Posted",
            "МедицинскаяКарта_Key",
            "ДатаГоспитализации",
          ],
        }
      );

      // Fetch Форма066у and ВыпискаИзСтационара in safe batches of <=3 МедицинскаяКарта_Key GUIDs
      // using URL-chunked $select so encoded URLs never exceed 1100 chars!
      const f66Fields = [
        "Ref_Key",
        "Date",
        "DeletionMark",
        "Posted",
        "МедицинскаяКарта_Key",
        "ДатаПоступления",
        "ДатаВыписки",
        "РезультатГоспитализации",
        "ИсходГоспитализации",
        "бит_ВидФормы",
        "бит_НомерИстории",
        "бит_СтатусИстории_Key",
        "бит_КлиническийДиагноз",
        "бит_ОтброшеннаяИстория",
      ];

      const vypFields = [
        "Ref_Key",
        "Date",
        "DeletionMark",
        "Posted",
        "МедицинскаяКарта_Key",
        "ДатаВыписки",
        "РезультатГоспитализации",
        "ИсходЗаболевания",
        "бит_КлиническийДиагноз",
      ];

      const cardBatches: string[][] = [];
      for (let i = 0; i < stationaryCards.length; i += 3) {
        cardBatches.push(stationaryCards.slice(i, i + 3).map(c => c.id));
      }

      const [hospRows] = await Promise.all([
        hospPromise,
        (async () => {
          for (const batch of cardBatches) {
            const cardOrFilter =
              "(" +
              batch.map(cid => `МедицинскаяКарта_Key eq guid'${cid}'`).join(" or ") +
              ") and DeletionMark eq false";

            const [f66Rows, vypRows] = await Promise.all([
              odata.getChunkedSelect<Form066Record>("Document_Форма066у", f66Fields, {
                filter: cardOrFilter,
              }),
              odata.getChunkedSelect<DischargeRecord>(
                "Document_ВыпискаИзСтационара",
                vypFields,
                { filter: cardOrFilter }
              ),
            ]);

            for (const f of f66Rows) {
              if (f.DeletionMark) continue;
              const cid = (f.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
              if (!cid) continue;
              const prev = f66ByCard.get(cid);
              if (!prev || (f.Date ?? "") >= (prev.Date ?? "")) {
                f66ByCard.set(cid, f);
              }
            }

            for (const v of vypRows) {
              if (v.DeletionMark) continue;
              const cid = (v.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
              if (!cid) continue;
              const prev = vypByCard.get(cid);
              if (!prev || (v.Date ?? "") >= (prev.Date ?? "")) {
                vypByCard.set(cid, v);
              }
            }
          }
        })(),
      ]);

      for (const h of hospRows) {
        if (h.DeletionMark || !h.МедицинскаяКарта_Key || h.МедицинскаяКарта_Key === EMPTY_GUID) {
          continue;
        }
        const cid = h.МедицинскаяКарта_Key.trim().toLowerCase();
        const prev = hospByCard.get(cid);
        if (!prev || (h.Date ?? "") >= (prev.Date ?? "")) {
          hospByCard.set(cid, h);
        }
      }
    }

    const episodes: EpisodeSummary[] = [];

    for (const card of rawCards) {
      const f66 = f66ByCard.get(card.id);
      if (f66?.бит_ОтброшеннаяИстория) continue;

      const vyp = vypByCard.get(card.id);
      const hosp = hospByCard.get(card.id);
      const baseKind = cache.getCardKindGe(card);

      let type: EpisodeKindGe = baseKind.type;
      if (
        baseKind.isStationary &&
        (f66?.бит_ВидФормы ?? "").toLowerCase().includes("дневн")
      ) {
        type = "დღის სტაციონარი";
      }

      const rawAdmission = baseKind.isStationary
        ? (!isEmpty1cDate(f66?.ДатаПоступления)
            ? f66!.ДатаПоступления
            : !isEmpty1cDate(hosp?.ДатаГоспитализации)
              ? hosp!.ДатаГоспитализации
              : card.openedDate)
        : null;

      const rawDischarge = baseKind.isStationary
        ? (!isEmpty1cDate(f66?.ДатаВыписки)
            ? f66!.ДатаВыписки
            : !isEmpty1cDate(vyp?.ДатаВыписки)
              ? vyp!.ДатаВыписки
              : card.closedDate)
        : null;

      const statusFromCard =
        card.statusId !== EMPTY_GUID ? snap.statusesById.get(card.statusId) ?? "" : "";
      const statusFrom066 =
        f66?.бит_СтатусИстории_Key && f66.бит_СтатусИстории_Key !== EMPTY_GUID
          ? snap.statusesById.get(f66.бит_СтатусИстории_Key) ?? ""
          : "";

      const hasDischarge = Boolean(rawDischarge && !isEmpty1cDate(rawDischarge));
      const isOpen = cache.isCardOpen(card) && !hasDischarge && statusFrom066 !== "დახურული" && statusFrom066 !== "სრულიად დახურული";

      const status =
        statusFromCard ||
        statusFrom066 ||
        (isOpen ? "ღია" : "დახურული");

      const number =
        card.number ||
        (f66?.бит_НомерИстории ?? "").trim() ||
        "უ/ნ";

      const outcomeRaw =
        f66?.РезультатГоспитализации ||
        f66?.ИсходГоспитализации ||
        vyp?.РезультатГоспитализации ||
        vyp?.ИсходЗаболевания ||
        "";

      const clinicalDiagnosis =
        (f66?.бит_КлиническийДиагноз ?? "").trim() ||
        (vyp?.бит_КлиническийДиагноз ?? "").trim();

      episodes.push({
        id: card.id,
        number,
        type,
        isStationary: baseKind.isStationary,
        isOpen,
        status,
        openedDate: card.openedDate,
        openedDateFormatted: formatDateGe(card.openedDate),
        closedDate: card.closedDate ?? rawDischarge,
        closedDateFormatted: formatDateGe(card.closedDate ?? rawDischarge),
        admissionDate: rawAdmission,
        admissionDateFormatted: formatDateGe(rawAdmission),
        dischargeDate: rawDischarge,
        dischargeDateFormatted: formatDateGe(rawDischarge),
        bedDays: baseKind.isStationary ? computeBedDays(rawAdmission, rawDischarge) : null,
        outcome: mapOutcomeToGe(outcomeRaw),
        clinicalDiagnosis,
      });
    }

    // Check latest document dates across top recent candidate episodes (fast МедицинскаяКарта_Key index, <=5 cards)
    const preliminaryOrder = [...episodes].sort((a, b) =>
      episodeClinicalDateWithoutDocs(b).localeCompare(
        episodeClinicalDateWithoutDocs(a)
      )
    );
    const candidateCardIds = new Set<string>();
    for (const ep of preliminaryOrder.slice(0, 3)) candidateCardIds.add(ep.id);
    const newestStat = preliminaryOrder.find(e => e.isStationary);
    if (newestStat) candidateCardIds.add(newestStat.id);
    const newestOpen = preliminaryOrder.find(e => e.isOpen);
    if (newestOpen) candidateCardIds.add(newestOpen.id);

    const candidateList = [...candidateCardIds];
    const maxDocDateByCard = new Map<string, string>();
    for (let i = 0; i < candidateList.length; i += 3) {
      const batch = candidateList.slice(i, i + 3);
      const cardOrFilter =
        "(" +
        batch.map(cid => `МедицинскаяКарта_Key eq guid'${cid}'`).join(" or ") +
        ") and DeletionMark eq false";
      const docDates = await odata.getCollection<{
        Date: string;
        МедицинскаяКарта_Key: string;
      }>("Document_МедицинскийДокумент", {
        filter: cardOrFilter,
        select: ["Date", "МедицинскаяКарта_Key"],
      });
      for (const d of docDates) {
        if (!d.МедицинскаяКарта_Key || !d.Date) continue;
        const cid = d.МедицинскаяКарта_Key.trim().toLowerCase();
        const prev = maxDocDateByCard.get(cid) ?? "";
        if (d.Date > prev) {
          maxDocDateByCard.set(cid, d.Date);
        }
      }
    }

    for (const ep of episodes) {
      ep.latestDocumentDate = maxDocDateByCard.get(ep.id) ?? null;
    }

    const defaultEpisodeId = selectDefaultEpisodeId(episodes);

    // Sort sidebar episodes strictly in reverse chronological order of clinical episode dates
    // (never floating old unclosed outpatient cards above newer hospitalizations)
    episodes.sort((a, b) => {
      const da = a.admissionDate ?? a.openedDate ?? "";
      const db = b.admissionDate ?? b.openedDate ?? "";
      if (da !== db) return db.localeCompare(da);
      return episodeClinicalDateWithoutDocs(b).localeCompare(
        episodeClinicalDateWithoutDocs(a)
      );
    });

    const response: PatientEpisodesResponse = {
      patientId: id,
      defaultEpisodeId,
      episodes,
    };
    return response;
  });
}
