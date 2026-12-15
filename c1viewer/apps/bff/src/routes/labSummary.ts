import {
  EMPTY_GUID,
  buildLabRowKey,
  cleanLabParameterDisplayName,
  getPinnedBiomarkerRank,
  inferLabSpecimen,
  isTechnicalTemplateNomenclature,
  type PatientLabPoint,
  type PatientLabsResponse,
} from "@1c-to-1r/shared";
import type { ODataClient } from "../odata/odataClient.ts";

export const MED_DOC_TYPE = "StandardODATA.Document_МедицинскийДокумент";
const ABL90_CONTEXT_RE = /ABL\s*90|\b[av]?BGE\b|სისხლის გაზები/i;
const MAX_DELETION_FALLBACK_ROUNDS = 4;

export interface RawRegisterLabRow {
  Recorder: string;
  Recorder_Type: string;
  Period: string;
  LineNumber: string | number;
  Active?: boolean;
  МедицинскаяКарта_Key: string;
  Пациент_Key: string;
  ВидРезультата_Key: string;
  НомерПП?: number | string;
  ЕдиницаИзмерения_Key: string;
  ЗначениеПоказателяЗдоровья: string;
  ЗначениеПоказателяЗдоровьяМинимум: string;
  ЗначениеПоказателяЗдоровьяМаксимум: string;
  Флаг: string;
  НеВыводитьНаПечать?: boolean;
}

export interface RawDocWithLabTabular {
  Ref_Key: string;
  DeletionMark?: boolean;
  ШаблонМедицинскогоДокумента_Key?: string;
  ВыполненныеУслуги?: Array<{ Номенклатура_Key?: string; НоменклатураСоставаУслуги_Key?: string }>;
  ПоказателиЗдоровья?: Array<{
    LineNumber: string | number;
    Показатель_Key: string;
    ЕдиницаИзмерения_Key?: string;
    Значение?: string;
    ЗначениеМинимум?: string;
    ЗначениеМаксимум?: string;
    Флаг?: string;
    бит_Норма?: string;
    бит_ЕстьОтклонениеОтНормы?: boolean;
  }>;
}

export function isAbl90ExclusiveParameter(rawName: string): boolean {
  const stripped = rawName
    .replace(/\s*'[-A-Za-z0-9.;/\u00A0 ]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  // Radiometer ABL90 Flex blood-gas parameters use analyzer-specific names without serum/MoH suffix
  return (
    /^კალიუმი\s*\(K\+\)$/i.test(stripped) ||
    /^ნატრიუმი\s*\(Na\+\)$/i.test(stripped) ||
    /^იონიზებული კალციუმი\s*\(Ca2\+\)$/i.test(stripped) ||
    /^ქლორი\s*\(Cl-\)$/i.test(stripped) ||
    /^მჟა?ვა-ტუტოვანი ხარისხი\s*\(pH\)$/i.test(stripped) ||
    /\((?:ctHb|pCO2|pO2|Hctc|sO2|FO2Hb|FCOHb|FHHb|FMetHb|cGlu|cLac|ctBil|ctO2C|p50C)\)/i.test(
      stripped
    ) ||
    /HCO3-\s*\(c|cBase\s*\(Ecf\)c/i.test(stripped)
  );
}

export interface LabRecorderSelection {
  targetRecorderIds: Set<string>;
  allMedDocRecorderIds: Set<string>;
}

function recordCol(colMap: Map<string, Set<string>>, colKey: string, recId?: string): void {
  let set = colMap.get(colKey);
  if (!set) {
    set = new Set<string>();
    colMap.set(colKey, set);
  }
  if (recId) set.add(recId);
}

function addTopTwoCols(colMap: Map<string, Set<string>>, target: Set<string>): void {
  for (const colKey of [...colMap.keys()].sort((a, b) => b.localeCompare(a)).slice(0, 2)) {
    for (const id of colMap.get(colKey) ?? []) target.add(id);
  }
}

/**
 * Selects the minimal `Document_МедицинскийДокумент` Recorder IDs needed for Overview accuracy:
 * - every parameter's latest reading across the entire episode (never misses an older abnormal)
 * - latest + previous distinct column for all 6 pinned vascular biomarkers (CREA, HGB, PLT, INR, APTT, K+)
 * - OR, when 0 pinned biomarkers exist, latest + previous for the first 6 non-pinned rows sorted by ka locale.
 */
export function selectTargetLabRecorders(params: {
  registerRows: RawRegisterLabRow[];
  labParamsById: Map<string, string>;
  unitsById: Map<string, string>;
  excludedRecorderIds?: Set<string>;
  excludedRecordersByParamUnit?: Map<string, Set<string>>;
}): LabRecorderSelection {
  const {
    registerRows, labParamsById, unitsById,
    excludedRecorderIds = new Set<string>(),
    excludedRecordersByParamUnit,
  } = params;

  const allMedDocRecorderIds = new Set<string>();
  const latestByParamUnit = new Map<string, { colKey: string; recorders: Set<string> }>();
  const pinnedColsByRowKey = new Map<string, Map<string, Set<string>>>();
  const nonPinnedByRowKey = new Map<
    string,
    { parameterName: string; colMap: Map<string, Set<string>> }
  >();

  for (const r of registerRows) {
    if (r.Active === false || r.НеВыводитьНаПечать === true) continue;

    const isMedDoc =
      r.Recorder_Type === MED_DOC_TYPE && Boolean(r.Recorder) && r.Recorder !== EMPTY_GUID;
    if (isMedDoc) allMedDocRecorderIds.add(r.Recorder);
    if (isMedDoc && excludedRecorderIds.has(r.Recorder)) continue;

    const colKey = (r.Period ?? "").slice(0, 16);
    const rawUnit = (unitsById.get(r.ЕдиницаИзмерения_Key) ?? "").trim();
    const unit = rawUnit === "-" ? "" : rawUnit;
    const paramUnitKey = `${r.ВидРезультата_Key}||${unit}`;
    if (isMedDoc && excludedRecordersByParamUnit?.get(paramUnitKey)?.has(r.Recorder)) continue;

    const recId = isMedDoc ? r.Recorder : undefined;
    const prevLatest = latestByParamUnit.get(paramUnitKey);
    if (!prevLatest || colKey > prevLatest.colKey) {
      latestByParamUnit.set(paramUnitKey, { colKey, recorders: new Set(recId ? [recId] : []) });
    } else if (colKey === prevLatest.colKey && recId) {
      prevLatest.recorders.add(recId);
    }

    const rawParamName = labParamsById.get(r.ВидРезультата_Key) || "მაჩვენებელი";
    const parameterName = cleanLabParameterDisplayName(rawParamName) || rawParamName;
    const specimen = isAbl90ExclusiveParameter(rawParamName)
      ? "blood"
      : inferLabSpecimen({ parameterName, rawName: rawParamName });
    const { rowKey, code } = buildLabRowKey({ parameterName, unit, specimen });

    if (getPinnedBiomarkerRank({ code, parameterName, unit, specimen }) !== null) {
      let colMap = pinnedColsByRowKey.get(rowKey);
      if (!colMap) {
        colMap = new Map<string, Set<string>>();
        pinnedColsByRowKey.set(rowKey, colMap);
      }
      recordCol(colMap, colKey, recId);
    } else {
      let entry = nonPinnedByRowKey.get(rowKey);
      if (!entry) {
        entry = { parameterName, colMap: new Map<string, Set<string>>() };
        nonPinnedByRowKey.set(rowKey, entry);
      }
      recordCol(entry.colMap, colKey, recId);
    }
  }

  const targetRecorderIds = new Set<string>();
  for (const entry of latestByParamUnit.values()) {
    for (const id of entry.recorders) targetRecorderIds.add(id);
  }

  if (pinnedColsByRowKey.size > 0) {
    for (const colMap of pinnedColsByRowKey.values()) addTopTwoCols(colMap, targetRecorderIds);
  } else {
    // OverviewTab fallback: when 0 pinned biomarkers exist, top 6 non-pinned rows (sorted by ka locale)
    // display latest + previous (`წინა`), so include their true top-2 distinct columns.
    const topSix = [...nonPinnedByRowKey.values()]
      .sort((a, b) => a.parameterName.localeCompare(b.parameterName, "ka"))
      .slice(0, 6);
    for (const entry of topSix) addTopTwoCols(entry.colMap, targetRecorderIds);
  }

  return { targetRecorderIds, allMedDocRecorderIds };
}

const TARGETED_LAB_DOC_SELECT = [
  "Ref_Key", "DeletionMark", "ШаблонМедицинскогоДокумента_Key",
  "ВыполненныеУслуги", "ПоказателиЗдоровья",
];

/**
 * Fetches `Document_МедицинскийДокумент` ONLY for targeted Recorder IDs in safe `<=4` GUID chunks
 * (encoded URL ~820 chars << 2040), inspecting `DeletionMark` inline with 0 extra deleted-docs GETs.
 */
export async function fetchTargetedLabDocs(
  odata: ODataClient,
  docIds: string[]
): Promise<RawDocWithLabTabular[]> {
  const out: RawDocWithLabTabular[] = [];
  for (let i = 0; i < docIds.length; i += 4) {
    const chunk = docIds.slice(i, i + 4);
    const filter = chunk.map(id => `Ref_Key eq guid'${id}'`).join(" or ");
    const rows = await odata.getCollection<RawDocWithLabTabular>("Document_МедицинскийДокумент", {
      filter,
      select: TARGETED_LAB_DOC_SELECT,
    });
    for (const row of rows) out.push(row);
  }
  return out;
}

/**
 * Detects cross-specimen collisions where a fetched non-blood doc (urine/effusion/csf) carried
 * a generic parameter whose name did not indicate non-blood (e.g. generic `გლუკოზა`, `pH`, `CREA`),
 * so an earlier abnormal blood result sharing the same `ВидРезультата_Key` is never overwritten.
 */
function detectNonBloodCollisions(params: {
  registerRows: RawRegisterLabRow[];
  docRows: RawDocWithLabTabular[];
  labParamsById: Map<string, string>;
  unitsById: Map<string, string>;
  templatesById: Map<string, string>;
  nomenclatureById: Map<string, string>;
}): Map<string, Set<string>> {
  const { registerRows, docRows, labParamsById, unitsById, templatesById, nomenclatureById } = params;
  const docCtxById = new Map<string, { templateName: string; serviceNames: string[]; isAbl90Doc: boolean }>();

  for (const doc of docRows) {
    if (doc.DeletionMark) continue;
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
      ) {
        continue;
      }
      if (sName) serviceNames.push(sName);
    }
    const isAbl90Doc =
      ABL90_CONTEXT_RE.test(templateName) || serviceNames.some(sn => ABL90_CONTEXT_RE.test(sn));
    docCtxById.set(doc.Ref_Key, { templateName, serviceNames, isAbl90Doc });
  }

  const excludedByParamUnit = new Map<string, Set<string>>();
  for (const r of registerRows) {
    if (r.Active === false || r.НеВыводитьНаПечать === true) continue;
    if (r.Recorder_Type !== MED_DOC_TYPE || !r.Recorder) continue;
    const docCtx = docCtxById.get(r.Recorder);
    if (!docCtx || docCtx.isAbl90Doc) continue;

    const rawParamName = labParamsById.get(r.ВидРезультата_Key) || "მაჩვენებელი";
    const parameterName = cleanLabParameterDisplayName(rawParamName) || rawParamName;
    const paramOnly = isAbl90ExclusiveParameter(rawParamName)
      ? "blood"
      : inferLabSpecimen({ parameterName, rawName: rawParamName });
    if (paramOnly !== "blood") continue;

    const docAware = inferLabSpecimen({
      parameterName, rawName: rawParamName,
      templateName: docCtx.templateName, serviceNames: docCtx.serviceNames,
    });
    if (docAware !== "blood") {
      const rawUnit = (unitsById.get(r.ЕдиницаИзмерения_Key) ?? "").trim();
      const paramUnitKey = `${r.ВидРезультата_Key}||${rawUnit === "-" ? "" : rawUnit}`;
      let recSet = excludedByParamUnit.get(paramUnitKey);
      if (!recSet) {
        recSet = new Set<string>();
        excludedByParamUnit.set(paramUnitKey, recSet);
      }
      recSet.add(r.Recorder);
    }
  }
  return excludedByParamUnit;
}

export async function loadLabSummaryLive(params: {
  patientId: string;
  episodeFilter: string | null;
  regFilter: string;
  odata: ODataClient;
  labParamsById: Map<string, string>;
  unitsById: Map<string, string>;
  templatesById: Map<string, string>;
  nomenclatureById: Map<string, string>;
  now: () => number;
  buildPoints: (args: {
    registerRows: RawRegisterLabRow[];
    docRows: RawDocWithLabTabular[];
    deletedDocIds?: Set<string>;
    labParamsById: Map<string, string>;
    unitsById: Map<string, string>;
    templatesById?: Map<string, string>;
    nomenclatureById?: Map<string, string>;
  }) => PatientLabPoint[];
}): Promise<PatientLabsResponse> {
  const {
    patientId, episodeFilter, regFilter, odata,
    labParamsById, unitsById, templatesById, nomenclatureById, now, buildPoints,
  } = params;

  const registerRows = await odata.getCollection<RawRegisterLabRow>(
    "InformationRegister_ПоказателиЗдоровья_RecordType",
    { filter: regFilter }
  );

  const sel1 = selectTargetLabRecorders({ registerRows, labParamsById, unitsById });
  const fetchedIds = new Set<string>(sel1.targetRecorderIds);
  const allDocRows = await fetchTargetedLabDocs(odata, [...sel1.targetRecorderIds]);
  const deletedDocIds = new Set<string>();
  for (const doc of allDocRows) if (doc.DeletionMark) deletedDocIds.add(doc.Ref_Key);

  const fetchMore = async (ids: string[]) => {
    const docs = await fetchTargetedLabDocs(odata, ids);
    for (const id of ids) fetchedIds.add(id);
    const prevDeleted = deletedDocIds.size;
    for (const doc of docs) {
      allDocRows.push(doc);
      if (doc.DeletionMark) deletedDocIds.add(doc.Ref_Key);
    }
    return deletedDocIds.size - prevDeleted;
  };

  const runDeletionFallbackLoop = async (
    excludedRecordersByParamUnit?: Map<string, Set<string>>
  ) => {
    let round = 0;
    let newlyDeleted = deletedDocIds.size;
    while (newlyDeleted > 0 && round < MAX_DELETION_FALLBACK_ROUNDS) {
      round++;
      const nextSel = selectTargetLabRecorders({
        registerRows, labParamsById, unitsById,
        excludedRecorderIds: deletedDocIds,
        excludedRecordersByParamUnit,
      });
      const replacementIds = [...nextSel.targetRecorderIds].filter(id => !fetchedIds.has(id));
      if (replacementIds.length === 0) break;
      newlyDeleted = await fetchMore(replacementIds);
    }
  };

  // Multi-round bounded DeletionMark=true fallback (handles 2+ consecutive deleted lab docs)
  await runDeletionFallbackLoop();

  // Cross-specimen overwrite protection (bounded <=3 rounds; 0 extra OData calls when no collision)
  for (let crossRound = 0; crossRound < 3; crossRound++) {
    const nonBloodCollisions = detectNonBloodCollisions({
      registerRows, docRows: allDocRows, labParamsById, unitsById, templatesById, nomenclatureById,
    });
    if (nonBloodCollisions.size === 0) break;
    const bloodSel = selectTargetLabRecorders({
      registerRows, labParamsById, unitsById,
      excludedRecorderIds: deletedDocIds,
      excludedRecordersByParamUnit: nonBloodCollisions,
    });
    const extraBloodIds = [...bloodSel.targetRecorderIds].filter(id => !fetchedIds.has(id));
    if (extraBloodIds.length === 0) break;
    if ((await fetchMore(extraBloodIds)) > 0) {
      await runDeletionFallbackLoop(nonBloodCollisions);
    }
  }

  const allRecordersFetched = [...sel1.allMedDocRecorderIds].every(id => fetchedIds.has(id));
  const scopedRegisterRows = allRecordersFetched
    ? registerRows
    : registerRows.filter(
        r => r.Recorder_Type !== MED_DOC_TYPE || !r.Recorder || fetchedIds.has(r.Recorder)
      );

  const points = buildPoints({
    registerRows: scopedRegisterRows,
    docRows: allDocRows,
    deletedDocIds,
    labParamsById,
    unitsById,
    templatesById,
    nomenclatureById,
  });

  return {
    patientId,
    episodeId: episodeFilter,
    points,
    summaryOnly: !allRecordersFetched,
    isComplete: allRecordersFetched,
    fetchedAt: new Date(now()).toISOString(),
  };
}
