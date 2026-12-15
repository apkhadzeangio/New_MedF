import {
  EMPTY_GUID,
  formatDateGe,
  formatTimeGe,
  isEmpty1cDate,
  type DiagnosisItem,
  type DiagnosisKindCode,
  type DiagnosisSummarySnapshot,
} from "@1c-to-1r/shared";
import type { CachedCard, CachedIcd10 } from "../cache/referenceCache.ts";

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

const KIND_MAP: Record<string, { kindCode: DiagnosisKindCode; kindGe: string }> = {
  Основной: { kindCode: "primary", kindGe: "ძირითადი" },
  Осложнение: { kindCode: "complication", kindGe: "გართულება" },
  Сопутствующий: { kindCode: "comorbidity", kindGe: "თანმხლები" },
  Первичный: { kindCode: "initial", kindGe: "პირველადი" },
  Направительный: { kindCode: "referral", kindGe: "მიმართვის" },
  Патологоанатомический: { kindCode: "pathological", kindGe: "პათოლოგანატომიური" },
};

const RECORDER_SOURCE_MAP: Record<string, string> = {
  Document_ВыпискаИзСтационара: "გაწერა",
  Document_Госпитализация: "ჰოსპიტალიზაცია",
  Document_ПоступлениеПациентаВСтационар: "მიმღები (შემოსვლა)",
  Document_ПереводПациентаВДругоеОтделение: "განყოფილებაში გადაყვანა",
  Document_бит_Форма066уАмбулатория: "ამბულატორია",
  Document_Форма066у: "ფორმა 066/უ",
};

export function mapDiagnosisKind(rawKind: string | undefined): {
  kindCode: DiagnosisKindCode;
  kindGe: string;
} {
  const k = (rawKind ?? "").trim();
  return KIND_MAP[k] ?? { kindCode: "other", kindGe: k || "სხვა" };
}

export function mapRecorderSourceGe(recorderType: string | undefined): string {
  const short = (recorderType ?? "").replace(/^StandardODATA\./, "").trim();
  return RECORDER_SOURCE_MAP[short] ?? (short ? "დოკუმენტი" : "—");
}

/**
 * Strips a redundant trailing `(I35.0)` from a Georgian diagnosis string when `icd10Code`
 * is already rendered as a dedicated badge, while keeping any clinician free-text suffix.
 */
export function stripTrailingIcdCode(text: string, icd10Code: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || !icd10Code) return clean;
  const escaped = icd10Code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = clean.replace(new RegExp(`\\s*\\(\\s*${escaped}\\s*\\)\\s*$`, "i"), "").trim();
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

  const latestPrimaryAnchor = items.find(x => x.kindCode === "primary");
  if (latestPrimaryAnchor) {
    const anchorRecId = latestPrimaryAnchor.recorderId;
    const anchorEpId = latestPrimaryAnchor.episodeId;

    const primary = dedupeDiagnosisList(
      items.filter(x => x.recorderId === anchorRecId && x.kindCode === "primary")
    );

    const pickRelated = (kind: "complication" | "comorbidity") => {
      let rows = items.filter(x => x.recorderId === anchorRecId && x.kindCode === kind);
      if (rows.length === 0 && anchorEpId) {
        const anchor = items.find(x => x.episodeId === anchorEpId && x.kindCode === kind);
        if (anchor) {
          rows = items.filter(x => x.recorderId === anchor.recorderId && x.kindCode === kind);
        }
      }
      return dedupeDiagnosisList(rows);
    };

    return {
      snapshotDateFormatted: latestPrimaryAnchor.dateFormatted,
      snapshotEpisodeNumber: latestPrimaryAnchor.episodeNumber,
      snapshotSourceGe: latestPrimaryAnchor.sourceLabelGe,
      primaryIsInitialFallback: false,
      primary,
      complications: pickRelated("complication"),
      comorbidities: pickRelated("comorbidity"),
    };
  }

  // Fallback for open / newly-admitted episodes where only admission `Первичный` / `Направительный` exists
  const fallbackAnchor =
    items.find(x => x.kindCode === "initial") ??
    items.find(x => x.kindCode === "referral") ??
    items[0]!;
  const fallbackEpId = fallbackAnchor.episodeId;
  const sameScope = items.filter(x =>
    fallbackEpId ? x.episodeId === fallbackEpId : x.recorderId === fallbackAnchor.recorderId
  );

  return {
    snapshotDateFormatted: fallbackAnchor.dateFormatted,
    snapshotEpisodeNumber: fallbackAnchor.episodeNumber,
    snapshotSourceGe: fallbackAnchor.sourceLabelGe,
    primaryIsInitialFallback: true,
    primary: dedupeDiagnosisList(sameScope.filter(x => x.kindCode === fallbackAnchor.kindCode)),
    complications: dedupeDiagnosisList(sameScope.filter(x => x.kindCode === "complication")),
    comorbidities: dedupeDiagnosisList(sameScope.filter(x => x.kindCode === "comorbidity")),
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
    if (baseId && baseId !== EMPTY_GUID && cardId && cardId !== EMPTY_GUID) {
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
    if (shortType === "Document_Госпитализация" && deletedHospIds.has(recorderId)) continue;

    const diagKey = (row.Диагноз_Key ?? "").trim().toLowerCase();
    const rawFree = (row.ДиагнозПроизвольно ?? "").replace(/\s+/g, " ").trim();
    const icd = diagKey && diagKey !== EMPTY_GUID ? icd10ById.get(diagKey) : undefined;
    if (!icd && !rawFree) continue;

    let icd10Code = icd?.code ?? "";
    const icd10Name = icd ? stripTrailingIcdCode(icd.description, icd10Code) : "";

    if (!icd10Code && rawFree) {
      const m = TRAILING_ICD_FALLBACK_RE.exec(rawFree);
      if (m?.[1]) icd10Code = m[1].toUpperCase();
    }

    let description = "";
    if (rawFree) {
      const freeTrailingCode = TRAILING_ICD_FALLBACK_RE.exec(rawFree)?.[1]?.toUpperCase() ?? "";
      if (
        icd10Code &&
        icd10Name &&
        freeTrailingCode &&
        freeTrailingCode !== icd10Code.toUpperCase() &&
        !rawFree.toLowerCase().includes(icd10Name.toLowerCase())
      ) {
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

    const episodeId = rawCardKey && rawCardKey !== EMPTY_GUID ? rawCardKey : null;
    if (normalizedFilterEp && episodeId !== normalizedFilterEp) continue;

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

  items.sort((a, b) => {
    const cmpDate = b.period.localeCompare(a.period);
    if (cmpDate !== 0) return cmpDate;
    if (a.recorderId !== b.recorderId) return a.recorderId.localeCompare(b.recorderId);
    const prioDiff = KIND_PRIORITY[a.kindCode] - KIND_PRIORITY[b.kindCode];
    return prioDiff !== 0 ? prioDiff : a.lineNumber - b.lineNumber;
  });

  return { summary: buildDiagnosisSummary(items), items };
}
