import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID,
  formatDateGe,
  formatTimeGe,
  isEmpty1cDate,
  type DiagnosisItem,
  type DiagnosisKindCode,
  type DiagnosisSummarySnapshot,
  type PatientDiagnosesResponse,
} from "@1c-to-1r/shared";
import type { CachedCard, CachedIcd10, ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RawDiagnosisRegisterRow {
  Period: string;
  Recorder: string;
  Recorder_Type: string;
  LineNumber: string | number;
  Active?: boolean;
  Пациент_Key: string;
  МедицинскаяКарта_Key: string;
  ТипДиагноза: string;
  УИД?: string;
  Диагноз_Key: string;
  ДиагнозПроизвольно: string;
  бит_Болезнь_Key?: string;
}

export interface RawHospitalizationLinkRow {
  Ref_Key: string;
  Date?: string;
  DeletionMark?: boolean;
  ДатаГоспитализации?: string;
  МедицинскаяКарта_Key?: string;
  Основание_Key?: string;
}

const KIND_PRIORITY: Record<DiagnosisKindCode, number> = {
  primary: 1,
  complication: 2,
  comorbidity: 3,
  initial: 4,
  referral: 5,
  pathological: 6,
  other: 7,
};

export function mapDiagnosisKind(rawKind: string | undefined): {
  kindCode: DiagnosisKindCode;
  kindGe: string;
} {
  const k = (rawKind ?? "").trim();
  switch (k) {
    case "Основной":
      return { kindCode: "primary", kindGe: "ძირითადი" };
    case "Осложнение":
      return { kindCode: "complication", kindGe: "გართულება" };
    case "Сопутствующий":
      return { kindCode: "comorbidity", kindGe: "თანმხლები" };
    case "Первичный":
      return { kindCode: "initial", kindGe: "პირველადი" };
    case "Направительный":
      return { kindCode: "referral", kindGe: "მიმართვის" };
    case "Патологоанатомический":
      return { kindCode: "pathological", kindGe: "პათოლოგანატომიური" };
    default:
      return { kindCode: "other", kindGe: k || "სხვა" };
  }
}

export function mapRecorderSourceGe(recorderType: string | undefined): string {
  const short = (recorderType ?? "").replace(/^StandardODATA\./, "").trim();
  switch (short) {
    case "Document_ВыпискаИзСтационара":
      return "გაწერა";
    case "Document_Госпитализация":
      return "ჰოსპიტალიზაცია";
    case "Document_ПоступлениеПациентаВСтационар":
      return "მიმღები (შემოსვლა)";
    case "Document_ПереводПациентаВДругоеОтделение":
      return "განყოფილებაში გადაყვანა";
    case "Document_бит_Форма066уАмбулатория":
      return "ამბულატორია";
    case "Document_Форма066у":
      return "ფორმა 066/უ";
    default:
      return short ? "დოკუმენტი" : "—";
  }
}

/**
 * Strips a redundant trailing `(I35.0)` from a Georgian diagnosis string when `icd10Code`
 * is already rendered as a dedicated badge, while keeping any clinician free-text suffix.
 */
export function stripTrailingIcdCode(text: string, icd10Code: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || !icd10Code) return clean;
  const escaped = icd10Code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const trailingRe = new RegExp(`\\s*\\(\\s*${escaped}\\s*\\)\\s*$`, "i");
  const stripped = clean.replace(trailingRe, "").trim();
  return stripped || clean;
}

const TRAILING_ICD_FALLBACK_RE = /\(\s*([A-Z][0-9]{2}(?:\.[0-9A-Z]{1,2})?)\s*\)\s*$/i;

function dedupeDiagnosisList(items: DiagnosisItem[]): DiagnosisItem[] {
  const seen = new Set<string>();
  const out: DiagnosisItem[] = [];
  for (const item of items) {
    const key = `${item.icd10Code.toUpperCase()}|${item.description.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function buildDiagnosisSummary(items: DiagnosisItem[]): DiagnosisSummarySnapshot | null {
  if (items.length === 0) return null;

  // Items are already sorted newest-first (`period DESC`, then `KIND_PRIORITY`, then `lineNumber ASC`).
  const latestPrimaryAnchor = items.find(x => x.kindCode === "primary");

  if (latestPrimaryAnchor) {
    const anchorRecId = latestPrimaryAnchor.recorderId;
    const anchorEpId = latestPrimaryAnchor.episodeId;

    const primary = dedupeDiagnosisList(
      items.filter(x => x.recorderId === anchorRecId && x.kindCode === "primary")
    );

    // Prefer complications & comorbidities from the exact same assessment/discharge document;
    // if none were written on that recorder (e.g. a department transfer), fall back to latest in same episode.
    let complications = items.filter(
      x => x.recorderId === anchorRecId && x.kindCode === "complication"
    );
    if (complications.length === 0 && anchorEpId) {
      const compAnchor = items.find(
        x => x.episodeId === anchorEpId && x.kindCode === "complication"
      );
      if (compAnchor) {
        complications = items.filter(
          x => x.recorderId === compAnchor.recorderId && x.kindCode === "complication"
        );
      }
    }

    let comorbidities = items.filter(
      x => x.recorderId === anchorRecId && x.kindCode === "comorbidity"
    );
    if (comorbidities.length === 0 && anchorEpId) {
      const comorbAnchor = items.find(
        x => x.episodeId === anchorEpId && x.kindCode === "comorbidity"
      );
      if (comorbAnchor) {
        comorbidities = items.filter(
          x => x.recorderId === comorbAnchor.recorderId && x.kindCode === "comorbidity"
        );
      }
    }

    return {
      snapshotDateFormatted: latestPrimaryAnchor.dateFormatted,
      snapshotEpisodeNumber: latestPrimaryAnchor.episodeNumber,
      snapshotSourceGe: latestPrimaryAnchor.sourceLabelGe,
      primaryIsInitialFallback: false,
      primary,
      complications: dedupeDiagnosisList(complications),
      comorbidities: dedupeDiagnosisList(comorbidities),
    };
  }

  // Fallback for open / newly-admitted episodes where no discharge `Основной` exists yet,
  // only admission `Первичный` (or `Направительный`).
  const fallbackAnchor =
    items.find(x => x.kindCode === "initial") ??
    items.find(x => x.kindCode === "referral") ??
    items[0]!;
  const fallbackEpId = fallbackAnchor.episodeId;

  const sameScope = items.filter(x =>
    fallbackEpId ? x.episodeId === fallbackEpId : x.recorderId === fallbackAnchor.recorderId
  );

  const primaryFallback = dedupeDiagnosisList(
    sameScope.filter(x => x.kindCode === fallbackAnchor.kindCode)
  );
  const complications = dedupeDiagnosisList(
    sameScope.filter(x => x.kindCode === "complication")
  );
  const comorbidities = dedupeDiagnosisList(
    sameScope.filter(x => x.kindCode === "comorbidity")
  );

  return {
    snapshotDateFormatted: fallbackAnchor.dateFormatted,
    snapshotEpisodeNumber: fallbackAnchor.episodeNumber,
    snapshotSourceGe: fallbackAnchor.sourceLabelGe,
    primaryIsInitialFallback: true,
    primary: primaryFallback,
    complications,
    comorbidities,
  };
}

export function buildPatientDiagnoses(params: {
  registerRows: RawDiagnosisRegisterRow[];
  hospitalizations?: RawHospitalizationLinkRow[];
  icd10ById: Map<string, CachedIcd10>;
  cardsById: Map<string, CachedCard>;
  episodeFilterId?: string | null;
}): { summary: DiagnosisSummarySnapshot | null; items: DiagnosisItem[] } {
  const {
    registerRows,
    hospitalizations = [],
    icd10ById,
    cardsById,
    episodeFilterId = null,
  } = params;

  // Map Document_Госпитализация by Ref_Key (for clinical ДатаГоспитализации & deletion check)
  // and map ER Document_ПоступлениеПациентаВСтационар (Основание_Key) -> МедицинскаяКарта_Key.
  const hospById = new Map<string, RawHospitalizationLinkRow>();
  const deletedHospIds = new Set<string>();
  const cardByAdmissionDocId = new Map<string, string>();

  for (const h of hospitalizations) {
    const hId = (h.Ref_Key ?? "").trim().toLowerCase();
    if (!hId) continue;
    if (h.DeletionMark) {
      deletedHospIds.add(hId);
      continue;
    }
    hospById.set(hId, h);
    const baseId = (h.Основание_Key ?? "").trim().toLowerCase();
    const cardId = (h.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
    if (
      baseId &&
      baseId !== EMPTY_GUID &&
      cardId &&
      cardId !== EMPTY_GUID
    ) {
      cardByAdmissionDocId.set(baseId, cardId);
    }
  }

  const normalizedFilterEp =
    episodeFilterId && episodeFilterId !== EMPTY_GUID
      ? episodeFilterId.trim().toLowerCase()
      : null;

  const items: DiagnosisItem[] = [];

  for (const row of registerRows) {
    if (row.Active === false) continue;

    const recorderId = (row.Recorder ?? "").trim().toLowerCase();
    const recorderTypeRaw = (row.Recorder_Type ?? "").trim();
    const shortType = recorderTypeRaw.replace(/^StandardODATA\./, "");

    if (shortType === "Document_Госпитализация" && deletedHospIds.has(recorderId)) {
      continue;
    }

    const diagKey = (row.Диагноз_Key ?? "").trim().toLowerCase();
    const rawFree = (row.ДиагнозПроизвольно ?? "").replace(/\s+/g, " ").trim();
    const icd = diagKey && diagKey !== EMPTY_GUID ? icd10ById.get(diagKey) : undefined;

    // Skip empty placeholder rows written by admission/transfer documents (§4.5)
    if (!icd && !rawFree) continue;

    let icd10Code = icd?.code ?? "";
    const icd10Name = icd ? stripTrailingIcdCode(icd.description, icd10Code) : "";

    if (!icd10Code && rawFree) {
      const m = TRAILING_ICD_FALLBACK_RE.exec(rawFree);
      if (m?.[1]) {
        icd10Code = m[1].toUpperCase();
      }
    }

    let description = "";
    if (rawFree) {
      const trailingOther = TRAILING_ICD_FALLBACK_RE.exec(rawFree);
      const freeTrailingCode = trailingOther?.[1]?.toUpperCase() ?? "";
      if (
        icd10Code &&
        icd10Name &&
        freeTrailingCode &&
        freeTrailingCode !== icd10Code.toUpperCase() &&
        !rawFree.toLowerCase().includes(icd10Name.toLowerCase())
      ) {
        // 1C quirk: Диагноз_Key was updated to a new ICD-10 code (e.g. I33.9) while ДиагнозПроизвольно
        // retained the previous ICD-10 string (e.g. "... (I50.1)"). Show both so neither is lost or mislabelled.
        description = `${icd10Name} — ${rawFree}`;
      } else {
        description = stripTrailingIcdCode(rawFree, icd10Code);
      }
    } else {
      description = icd10Name;
    }

    if (!description && !icd10Code) continue;

    let rawCardKey = (row.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
    if (
      (!rawCardKey || rawCardKey === EMPTY_GUID) &&
      shortType === "Document_ПоступлениеПациентаВСтационар" &&
      recorderId
    ) {
      rawCardKey = cardByAdmissionDocId.get(recorderId) ?? "";
    }

    const episodeId =
      rawCardKey && rawCardKey !== EMPTY_GUID ? rawCardKey : null;

    if (normalizedFilterEp && episodeId !== normalizedFilterEp) {
      continue;
    }

    // Use clinical ДатаГоспитализации for Document_Госпитализация when re-saved post-discharge
    const rawPeriod = row.Period ?? "";
    let effectivePeriod = rawPeriod;
    if (shortType === "Document_Госпитализация" && recorderId) {
      const hosp = hospById.get(recorderId);
      if (hosp?.ДатаГоспитализации && !isEmpty1cDate(hosp.ДатаГоспитализации)) {
        effectivePeriod = hosp.ДатаГоспитализации;
      }
    }

    const cachedCard = episodeId ? cardsById.get(episodeId) : undefined;
    const { kindCode, kindGe } = mapDiagnosisKind(row.ТипДиагноза);
    const lineNumber = Number(row.LineNumber) || 0;

    items.push({
      id: `${recorderId || rawPeriod}:${lineNumber}`,
      period: effectivePeriod,
      rawPeriod,
      dateFormatted: formatDateGe(effectivePeriod),
      timeFormatted: formatTimeGe(effectivePeriod),
      lineNumber,
      episodeId,
      episodeNumber: cachedCard?.number ?? "",
      recorderId,
      recorderTypeRaw,
      sourceLabelGe: mapRecorderSourceGe(recorderTypeRaw),
      kindCode,
      kindRaw: (row.ТипДиагноза ?? "").trim(),
      kindGe,
      icd10Code,
      icd10Name: icd10Name || description,
      description: description || icd10Name,
    });
  }

  // Chronological sort (newest assessment first; within same timestamp/document: clinical priority -> lineNumber)
  items.sort((a, b) => {
    const cmpDate = b.period.localeCompare(a.period);
    if (cmpDate !== 0) return cmpDate;
    if (a.recorderId !== b.recorderId) {
      return a.recorderId.localeCompare(b.recorderId);
    }
    const prioDiff = KIND_PRIORITY[a.kindCode] - KIND_PRIORITY[b.kindCode];
    if (prioDiff !== 0) return prioDiff;
    return a.lineNumber - b.lineNumber;
  });

  const summary = buildDiagnosisSummary(items);
  return { summary, items };
}

export function registerDiagnosisRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; odata: ODataClient }
): void {
  const { cache, odata } = deps;

  /**
   * §5 GET /api/patients/:id/diagnoses?episode=
   * Chronological diagnoses + latest Primary/Comorbidities/Complications summary from СведенияОДиагнозахПациентов_RecordType.
   */
  app.get<{
    Params: { id: string };
    Querystring: { episode?: string };
  }>("/api/patients/:id/diagnoses", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }

    const patientId = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(patientId)) {
      return reply.status(400).send({ error: "არასწორი პაციენტის იდენტიფიკატორი" });
    }

    const snap = cache.data;
    const ensuredPatient =
      snap.patientsById.get(patientId) ??
      (await cache.ensurePatientById(patientId));
    if (!ensuredPatient) {
      return reply.status(404).send({ error: "პაციენტი ვერ მოიძებნა" });
    }

    const episodeId = req.query.episode?.trim().toLowerCase() ?? null;
    if (episodeId && !GUID_RE.test(episodeId)) {
      return reply.status(400).send({ error: "არასწორი ისტორიის იდენტიფიკატორი" });
    }

    // Fetch patient's active diagnosis records + Госпитализация links in parallel (<=2 GET requests, ~250ms)
    // Note: Do NOT filter МедицинскаяКарта_Key at OData level because ER Document_ПоступлениеПациентаВСтационар
    // records carry МедицинскаяКарта_Key = 0000... and link to the stationary card via Document_Госпитализация.Основание_Key.
    const [registerRows, hospitalizations] = await Promise.all([
      odata.getCollection<RawDiagnosisRegisterRow>(
        "InformationRegister_СведенияОДиагнозахПациентов_RecordType",
        {
          filter: `Пациент_Key eq guid'${patientId}' and Active eq true`,
          select: [
            "Period",
            "Recorder",
            "Recorder_Type",
            "LineNumber",
            "Active",
            "Пациент_Key",
            "МедицинскаяКарта_Key",
            "ТипДиагноза",
            "Диагноз_Key",
            "ДиагнозПроизвольно",
            "бит_Болезнь_Key",
          ],
        }
      ),
      odata.getCollection<RawHospitalizationLinkRow>("Document_Госпитализация", {
        filter: `Пациент_Key eq guid'${patientId}' and DeletionMark eq false`,
        select: [
          "Ref_Key",
          "Date",
          "DeletionMark",
          "ДатаГоспитализации",
          "МедицинскаяКарта_Key",
          "Основание_Key",
        ],
      }),
    ]);

    const { summary, items } = buildPatientDiagnoses({
      registerRows,
      hospitalizations,
      icd10ById: snap.icd10ById,
      cardsById: snap.cardsById,
      episodeFilterId: episodeId,
    });

    const response: PatientDiagnosesResponse = {
      patientId,
      episodeId,
      summary,
      items,
    };
    return response;
  });
}
