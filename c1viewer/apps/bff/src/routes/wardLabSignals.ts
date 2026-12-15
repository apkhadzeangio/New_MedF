import {
  EMPTY_GUID,
  cleanLabParameterDisplayName,
  formatDateGe,
  formatTimeGe,
  getPinnedBiomarkerRank,
  groupLabPointsIntoRows,
  inferLabSpecimen,
  isPathologicalLabFlag,
  isTechnicalTemplateNomenclature,
  resolveDominantCellFlag,
  resolveLabFlag,
  type PatientLabPoint,
  type WardLabBadgeSummary,
  type WardLabDeviationItem,
  type WardLabStatus,
} from "@1c-to-1r/shared";
import {
  normalizeTemplateName,
  type TemplateCategoryRegistry,
} from "../config/templateCategoryRegistry.ts";
import { isLabDocumentRow } from "./documentServices.ts";
import { isAbl90ExclusiveParameter, type RawDocWithLabTabular } from "./labSummary.ts";
import {
  parse1cTbilisiMs,
  tbilisiDayKey,
  type RawWardEnrichedDocRow,
} from "./wardSignals.ts";

const ABL90_CONTEXT_RE = /ABL\s*90|\b[av]?BGE\b|სისხლის გაზები/i;
const LAB_REFERRAL_RE = /მიმართვა/i;
const FALLBACK_LAB_TPL_RE =
  /ABL\s*90|ელექტროლიტ|სისხლის საერთო|კოაგულოგრამ|კრეატინინ|კალიუმი|გლუკოზა|შარდის საერთო|ტროპონინ|C-რეაქტიული|ჰემოგლობინ|ლაბორატორ/i;
const HOUR_MS = 3_600_000;
const MAX_WARD_LAB_DOCS_24H = 10;

/**
 * Classifies a ward `Document_МедицинскийДокумент` row as a laboratory result document:
 * true if LIS system user (`isLabDocumentRow`) OR non-CDA document categorized as `"ლაბორატორია"`
 * excluding referrals (`მიმართვა`), so manual/nurse-entered ABL90 or lab docs are never missed.
 */
export function isWardLabDocRow(
  doc: RawWardEnrichedDocRow,
  templatesById?: Map<string, string>,
  templateCategories?: TemplateCategoryRegistry
): boolean {
  if (isLabDocumentRow(doc)) return true;
  const hasCda = Boolean(doc.CDAДокумент_Key) && doc.CDAДокумент_Key !== EMPTY_GUID;
  if (hasCda) return false;
  const rawTpl = normalizeTemplateName(templatesById?.get(doc.ШаблонМедицинскогоДокумента_Key));
  if (!rawTpl || LAB_REFERRAL_RE.test(rawTpl)) return false;
  if (templateCategories) {
    const cls = templateCategories.classify(rawTpl, false);
    return !cls.hidden && cls.category === "ლაბორატორია";
  }
  return FALLBACK_LAB_TPL_RE.test(rawTpl);
}

export function emptyWardLabSummary(): WardLabBadgeSummary {
  return {
    status: "none",
    latestDate: null,
    latestDateFormatted: "",
    latestTimeFormatted: "",
    isToday: false,
    abnormalCount: 0,
    unknownCount: 0,
    totalCount: 0,
    hasUnverifiedDocs: false,
    hasAbl90: false,
    topDeviations: [],
  };
}

/**
 * Selects an episode's lab docs within `[latestLabMs - 24h, latestLabMs]` (capped at 10 docs).
 */
export function selectEpisodeRecentLabDocs(
  docs: RawWardEnrichedDocRow[],
  templatesById?: Map<string, string>,
  templateCategories?: TemplateCategoryRegistry
): {
  recentDocs: RawWardEnrichedDocRow[];
  totalLabDocs: number;
  truncated: boolean;
} {
  const labDocs = docs
    .filter(d => !d.DeletionMark && isWardLabDocRow(d, templatesById, templateCategories))
    .sort((a, b) => (b.Date ?? "").localeCompare(a.Date ?? ""));
  if (labDocs.length === 0) return { recentDocs: [], totalLabDocs: 0, truncated: false };

  const latestMs = parse1cTbilisiMs(labDocs[0]!.Date);
  const inWindow = Number.isFinite(latestMs)
    ? labDocs.filter(d => {
        const ms = parse1cTbilisiMs(d.Date);
        return !Number.isFinite(ms) || latestMs - ms <= 24 * HOUR_MS;
      })
    : labDocs;

  return {
    recentDocs: inWindow.slice(0, MAX_WARD_LAB_DOCS_24H),
    totalLabDocs: labDocs.length,
    truncated: inWindow.length > MAX_WARD_LAB_DOCS_24H,
  };
}

function secondaryVascularRank(code: string | null, parameterName: string): number {
  const c = (code ?? "").trim().toUpperCase();
  if (c === "CRP") return 10;
  if (c === "WBC") return 11;
  if (c.includes("TROP") || /ტროპონინ|troponin/i.test(parameterName)) return 12;
  if (c === "NA+") return 13;
  if (c === "GLUC" || c === "CGLU" || /^GLUC\b/.test(c)) return 14;
  if (c === "LAC" || c === "CLAC") return 15;
  return 999;
}

/**
 * Builds the ward row lab status badge from the episode's latest-24h lab docs with ZERO FALSE NORMAL:
 * `"normal"` is emitted ONLY when `abnormalCount === 0 && unknownCount === 0 && !hasUnverifiedDocs && totalCount > 0`.
 */
export function buildWardLabSummary(params: {
  episodeId: string;
  labDocs: Array<{ meta: RawWardEnrichedDocRow; doc: RawDocWithLabTabular | null }>;
  truncated: boolean;
  hadFetchFailure: boolean;
  labParamsById: Map<string, string>;
  unitsById: Map<string, string>;
  templatesById: Map<string, string>;
  nomenclatureById: Map<string, string>;
  now: Date;
}): WardLabBadgeSummary {
  const {
    episodeId, labDocs, truncated, hadFetchFailure,
    labParamsById, unitsById, templatesById, nomenclatureById, now,
  } = params;

  if (labDocs.length === 0) return emptyWardLabSummary();

  let hasUnverifiedDocs = truncated || hadFetchFailure;
  let validDocCount = 0;
  let latestDate: string | null = null;
  let hasAbl90 = false;
  const points: PatientLabPoint[] = [];

  for (const { meta, doc } of labDocs) {
    if (!doc) {
      hasUnverifiedDocs = true;
      continue;
    }
    if (doc.DeletionMark) continue;
    validDocCount++;
    if (!latestDate || (meta.Date ?? "") > latestDate) latestDate = meta.Date ?? null;

    const rows = doc.ПоказателиЗдоровья ?? [];
    if (rows.length === 0) {
      hasUnverifiedDocs = true;
      continue;
    }

    const templateName =
      doc.ШаблонМедицинскогоДокумента_Key && doc.ШаблонМедицинскогоДокумента_Key !== EMPTY_GUID
        ? templatesById.get(doc.ШаблонМедицинскогоДокумента_Key) ?? ""
        : "";
    const serviceNames: string[] = [];
    for (const svc of doc.ВыполненныеУслуги ?? []) {
      const sName =
        (svc.Номенклатура_Key ? nomenclatureById.get(svc.Номенклатура_Key) : "") ||
        (svc.НоменклатураСоставаУслуги_Key ? nomenclatureById.get(svc.НоменклатураСоставаУслуги_Key) : "") ||
        "";
      if (
        isTechnicalTemplateNomenclature(svc.Номенклатура_Key, sName) ||
        isTechnicalTemplateNomenclature(svc.НоменклатураСоставаУслуги_Key, sName)
      ) continue;
      if (sName) serviceNames.push(sName);
    }
    const isAbl90Doc =
      ABL90_CONTEXT_RE.test(templateName) || serviceNames.some(sn => ABL90_CONTEXT_RE.test(sn));

    for (const r of rows) {
      const resolved = resolveLabFlag({
        value: r.Значение,
        min: r.ЗначениеМинимум,
        max: r.ЗначениеМаксимум,
        registerFlag: r.Флаг,
        docHasDeviation: r.бит_ЕстьОтклонениеОтНормы,
        docNormText: r.бит_Норма,
      });
      const rawParamName = labParamsById.get(r.Показатель_Key) || "მაჩვენებელი";
      const parameterName = cleanLabParameterDisplayName(rawParamName) || rawParamName;
      const rawUnit = (r.ЕдиницаИзмерения_Key ? unitsById.get(r.ЕдиницаИзмерения_Key) ?? "" : "").trim();
      const unit = rawUnit === "-" ? "" : rawUnit;
      const isAbl90 =
        isAbl90Doc ||
        /ABL\s*90/i.test(r.бит_Норма ?? "") ||
        (!templateName && isAbl90ExclusiveParameter(rawParamName));
      if (isAbl90) hasAbl90 = true;

      const specimen = isAbl90
        ? "blood"
        : inferLabSpecimen({ parameterName, rawName: rawParamName, templateName, serviceNames });

      points.push({
        date: meta.Date ?? "",
        dateFormatted: formatDateGe(meta.Date),
        timeFormatted: formatTimeGe(meta.Date),
        documentId: doc.Ref_Key,
        episodeId,
        parameterId: r.Показатель_Key,
        parameterName,
        value: (r.Значение ?? "").trim(),
        numericValue: resolved.numericValue,
        unit,
        min: (r.ЗначениеМинимум ?? "").trim(),
        max: (r.ЗначениеМаксимум ?? "").trim(),
        normText: resolved.cleanNormText,
        flag: resolved.flag,
        flagLabelGe: resolved.labelGe,
        flagSource: resolved.source,
        sourceAnalyzer: isAbl90 ? "ABL90" : undefined,
        sourceLabel: isAbl90 ? "ABL90 (სისხლის გაზები)" : "ლაბორატორია",
        specimen,
      });
    }
  }

  if (validDocCount === 0 && !hasUnverifiedDocs) return emptyWardLabSummary();

  const { columns, rowGroups } = groupLabPointsIntoRows(points);
  let abnormalCount = 0;
  let unknownCount = 0;
  let totalCount = 0;
  const deviations: Array<{ item: WardLabDeviationItem; pinnedRank: number; secRank: number }> = [];

  for (const group of rowGroups) {
    let latestCell: PatientLabPoint[] | undefined;
    for (const col of columns) {
      const cell = group.byColumnKey.get(col.colKey);
      if (cell && cell.length > 0) {
        latestCell = cell;
        break;
      }
    }
    if (!latestCell) continue;
    totalCount++;
    const flag = resolveDominantCellFlag(latestCell);
    if (isPathologicalLabFlag(flag)) {
      abnormalCount++;
      const rep = latestCell.find(p => isPathologicalLabFlag(p.flag)) ?? latestCell[0]!;
      const pRank = getPinnedBiomarkerRank({
        code: group.code,
        parameterName: group.parameterName,
        unit: group.unit,
        specimen: group.specimen,
      });
      const repNorm =
        rep.normText ||
        (rep.min && rep.max
          ? `${rep.min} – ${rep.max}`
          : rep.min
            ? `≥ ${rep.min}`
            : rep.max
              ? `≤ ${rep.max}`
              : "");
      deviations.push({
        pinnedRank: pRank ?? 999,
        secRank: secondaryVascularRank(group.code, group.parameterName),
        item: {
          parameterName: group.parameterName,
          code: group.code,
          value: rep.value,
          unit: group.unit,
          flag,
          normText: repNorm,
          date: rep.date,
          dateFormatted: rep.dateFormatted,
          timeFormatted: rep.timeFormatted,
          sourceAnalyzer: rep.sourceAnalyzer,
        },
      });
    } else if (flag === "unknown") {
      unknownCount++;
    }
  }

  deviations.sort((a, b) => {
    if (a.pinnedRank !== b.pinnedRank) return a.pinnedRank - b.pinnedRank;
    if (a.secRank !== b.secRank) return a.secRank - b.secRank;
    return b.item.date.localeCompare(a.item.date);
  });

  let status: WardLabStatus;
  if (abnormalCount > 0) status = "abnormal";
  else if (unknownCount > 0 || hasUnverifiedDocs || totalCount === 0) status = "unknown";
  else status = "normal";

  const today = tbilisiDayKey(now);
  return {
    status,
    latestDate,
    latestDateFormatted: formatDateGe(latestDate),
    latestTimeFormatted: formatTimeGe(latestDate),
    isToday: Boolean(latestDate && tbilisiDayKey(latestDate) === today),
    abnormalCount,
    unknownCount,
    totalCount,
    hasUnverifiedDocs,
    hasAbl90,
    topDeviations: deviations.slice(0, 3).map(d => d.item),
  };
}
