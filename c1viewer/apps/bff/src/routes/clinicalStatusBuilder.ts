import {
  EMPTY_GUID, cleanServiceNomenclatureName, formatDateGe, formatTimeGe,
  isTechnicalTemplateNomenclature, tbilisiDayKey,
  type ClinicalOrderSummary, type ClinicalServiceOrderItem, type DischargeEhrStatus,
  type EhrSubmissionState, type EpisodeTransferItem, type MedicationOrderItem,
  type PatientConditionInfo, type RadiationRecordItem,
} from "@1c-to-1r/shared";
import {
  FORM_100_TEMPLATE_RE, cleanPersonName, cleanText, formatNumericField, formatOptionalDateTimeGe,
  lookupDeptName, lookupStr, mapConditionToGe, mapOrderStatus, mapTransportabilityToGe,
  nonEmptyIso, parseRadiationMicroSv, pickBestDischarge, pickBestForm066, validGuid,
  type EpisodeDocMeta, type RawAdditionalMedDocRow, type RawDischargeClinicalRow,
  type RawDocNumberingRow, type RawEhrHistoryRow, type RawEpisodeTransferRow,
  type RawForm066ClinicalRow, type RawMedicationRow, type RawPatientStationaryRow,
  type RawServiceStatusOrderRow, type TerraLabOrderInfo,
} from "./clinicalStatusMappers.ts";

export {
  FORM_100_TEMPLATE_RE, mapConditionToGe, mapOrderStatus, mapTransportabilityToGe,
  parseRadiationMicroSv, pickBestDischarge, pickBestForm066, selectEpisodeDocsForRegisters, validGuid,
  type EpisodeDocMeta, type RawAdditionalMedDocRow, type RawDischargeClinicalRow,
  type RawDocNumberingRow, type RawEhrHistoryRow, type RawEpisodeTransferRow,
  type RawForm066ClinicalRow, type RawMedDocRow, type RawMedicationRow,
  type RawPatientStationaryRow, type RawServiceStatusOrderRow, type TerraLabOrderInfo,
} from "./clinicalStatusMappers.ts";

export function buildPatientConditionInfo(rows: RawPatientStationaryRow[]): PatientConditionInfo | null {
  const latest = [...rows].filter(r => r.Active !== false)
    .sort((a, b) => String(b.Period ?? "").localeCompare(String(a.Period ?? "")))[0];
  if (!latest) return null;
  const conditionRaw = cleanText(latest.Состояние), transportabilityRaw = cleanText(latest.Транспортабельность);
  const needsSickLeave = Boolean(latest.ТребуетсяЛН);
  if (!conditionRaw && !transportabilityRaw && !needsSickLeave) return null;
  const mapped = mapConditionToGe(conditionRaw);
  return {
    conditionRaw, conditionGe: mapped.label, severityTone: mapped.tone,
    transportabilityRaw, transportabilityGe: mapTransportabilityToGe(transportabilityRaw),
    needsSickLeave, recordedAtFormatted: formatOptionalDateTimeGe(latest.Period),
  };
}

function medCompletenessScore(m: MedicationOrderItem): number {
  return Number(m.drugName !== "მედიკამენტი") + Number(Boolean(m.activeSubstance)) + Number(Boolean(m.schedule)) +
    Number(Boolean(m.route)) + Number(Boolean(m.dose)) + Number(Boolean(m.endDate)) +
    Number(Boolean(m.recipeNumber)) + Number(Boolean(m.comment)) + Number(Boolean(m.unid));
}

export function buildMedicationsList(params: {
  rows: RawMedicationRow[]; drugNames: Map<string, string>; mnnNames: Map<string, string>;
  scheduleNames: Map<string, string>; routeNames: Map<string, string>; unitNames: Map<string, string>;
  nomenclatureById?: Map<string, string>; now?: Date;
}): MedicationOrderItem[] {
  const { rows, drugNames, mnnNames, scheduleNames, routeNames, unitNames, nomenclatureById, now = new Date() } = params;
  const todayKey = tbilisiDayKey(now);
  const dedupByIdent = new Map<string, MedicationOrderItem>();
  const anonymous: MedicationOrderItem[] = [];

  rows.forEach((row, idx) => {
    const documentId = validGuid(row.МедицинскийДокумент_Key);
    const rawDrug = (row.Назначение ?? row.Назначение_Key ?? "").trim();
    const drugGuid = validGuid(rawDrug);
    const activeSubstance = lookupStr(mnnNames, row.ДействующееВещество_Key);
    const resolvedDrug = drugGuid
      ? lookupStr(drugNames, drugGuid) || lookupStr(nomenclatureById, drugGuid)
      : rawDrug && rawDrug.toLowerCase() !== EMPTY_GUID ? rawDrug : "";
    const startDate = nonEmptyIso(row.ДатаНачалаНазначения);
    const endDate = nonEmptyIso(row.ДатаОкончанияНазначения);
    const endKey = endDate ? tbilisiDayKey(endDate) : "";
    const rawIdent = (row.Идентификатор ?? "").trim();
    const ident = rawIdent && rawIdent.toLowerCase() !== EMPTY_GUID ? rawIdent : "";

    const item: MedicationOrderItem = {
      id: ident || `${documentId || "med"}:${idx}`,
      documentId, drugName: resolvedDrug || activeSubstance || "მედიკამენტი", activeSubstance,
      schedule: lookupStr(scheduleNames, row.ГрафикНазначения_Key), route: lookupStr(routeNames, row.СпособПрименения_Key),
      dose: formatNumericField(row.РазоваяДозаНазначено), totalCourse: formatNumericField(row.ЛекарствЗаКурсЛечения),
      unit: lookupStr(unitNames, row.ЕдиницаИзмерения_Key),
      startDate, startDateFormatted: formatDateGe(startDate), endDate, endDateFormatted: formatDateGe(endDate),
      comment: cleanText(row.Комментарий), recipeNumber: (row.НомерРецепта ?? "").trim(),
      unid: (row.UNID ?? "").trim(), isActive: !endDate || !endKey || !todayKey || endKey >= todayKey,
    };

    if (!ident) { anonymous.push(item); return; }
    const k = ident.toLowerCase();
    const prev = dedupByIdent.get(k);
    if (!prev) { dedupByIdent.set(k, item); return; }
    const dCmp = (item.startDate ?? "").localeCompare(prev.startDate ?? "");
    if (dCmp > 0 || (dCmp === 0 && medCompletenessScore(item) > medCompletenessScore(prev))) {
      dedupByIdent.set(k, item);
    }
  });

  const usedIds = new Set<string>();
  const items = [...dedupByIdent.values(), ...anonymous].map(item => {
    let uid = item.id;
    let n = 2;
    while (usedIds.has(uid)) { uid = `${item.id}#${n++}`; }
    usedIds.add(uid);
    return uid === item.id ? item : { ...item, id: uid };
  });

  return items.sort((a, b) => {
    if (a.isActive !== b.isActive) return Number(b.isActive) - Number(a.isActive);
    const d = (b.startDate ?? "").localeCompare(a.startDate ?? "");
    return d !== 0 ? d : a.drugName.localeCompare(b.drugName, "ka");
  });
}

function orderSortRank(item: ClinicalServiceOrderItem): number {
  if (item.statusCode === "pending") return item.cito ? 0 : 1;
  if (item.statusCode === "in_progress") return item.cito ? 2 : 3;
  return item.statusCode === "unknown" ? 4 : item.statusCode === "done" ? 5 : 6;
}
function orderProgressScore(item: ClinicalServiceOrderItem): number {
  const s = item.statusCode === "done" ? 4 : item.statusCode === "in_progress" ? 3 : item.statusCode === "pending" ? 2 : item.statusCode === "cancelled" ? 1 : 0;
  return s * 10 + Number(Boolean(item.documentId)) * 2 + Number(Boolean(item.terralabBarcode));
}

export function buildOrdersList(params: {
  rows: RawServiceStatusOrderRow[]; nomenclatureById: Map<string, string>; terralabByUid?: Map<string, TerraLabOrderInfo>;
}): { orders: ClinicalServiceOrderItem[]; summary: ClinicalOrderSummary } {
  const { rows, nomenclatureById, terralabByUid } = params;
  const dedupByUid = new Map<string, ClinicalServiceOrderItem>();
  const anonymous: ClinicalServiceOrderItem[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const serviceId = (row.Номенклатура_Key ?? "").trim().toLowerCase();
    const rawName = lookupStr(nomenclatureById, row.Номенклатура_Key);
    if (isTechnicalTemplateNomenclature(serviceId, rawName)) continue;

    const rawUid = (row.УникальныйИдентификаторУслуги ?? "").trim().toLowerCase();
    const realUid = rawUid && rawUid !== EMPTY_GUID ? rawUid : "";
    const statusRaw = (row.СтатусУслуги ?? "").trim();
    const { code: statusCode, label: statusLabelGe } = mapOrderStatus(statusRaw);
    const cito = Boolean(row.ЦИТО);
    const plannedAt = nonEmptyIso(row.ЗапланированноеВремя);
    const executedAt = nonEmptyIso(row.ДатаВыполнения);
    const docType = (row.Документ_Type ?? "").trim();
    const isMedDocRef = docType === "StandardODATA.Document_МедицинскийДокумент" || docType === "Document_МедицинскийДокумент";
    const documentId = (isMedDocRef ? validGuid(row.Документ) : "") || validGuid(row.МедицинскийДокумент_Key) || null;
    const tl = realUid ? terralabByUid?.get(realUid) : undefined;

    const item: ClinicalServiceOrderItem = {
      uid: realUid || `order:${serviceId || "svc"}:${i}`,
      serviceId: serviceId || EMPTY_GUID,
      serviceName: cleanServiceNomenclatureName(rawName) || rawName || "მომსახურება",
      statusRaw, statusCode, statusLabelGe, cito,
      plannedAt, plannedAtFormatted: formatOptionalDateTimeGe(plannedAt),
      executedAt, executedAtFormatted: formatOptionalDateTimeGe(executedAt), documentId,
      ...(tl?.status ? { terralabStatus: tl.status } : {}),
      ...(tl?.barcode ? { terralabBarcode: tl.barcode } : {}),
    };

    if (!realUid) { anonymous.push(item); continue; }
    const prev = dedupByUid.get(realUid);
    if (!prev) { dedupByUid.set(realUid, item); continue; }
    const pDiff = orderProgressScore(item) - orderProgressScore(prev);
    const tCmp = (item.executedAt ?? item.plannedAt ?? "").localeCompare(prev.executedAt ?? prev.plannedAt ?? "");
    if (pDiff > 0 || (pDiff === 0 && tCmp > 0)) dedupByUid.set(realUid, item);
  }

  const usedUids = new Set<string>();
  const orders = [...dedupByUid.values(), ...anonymous].map(item => {
    let uid = item.uid;
    let n = 2;
    while (usedUids.has(uid)) { uid = `${item.uid}#${n++}`; }
    usedUids.add(uid);
    return uid === item.uid ? item : { ...item, uid };
  });

  const summary: ClinicalOrderSummary = { total: 0, pending: 0, inProgress: 0, done: 0, cancelled: 0, citoPending: 0 };
  for (const item of orders) {
    summary.total++;
    if (item.statusCode === "pending") summary.pending++;
    else if (item.statusCode === "in_progress") summary.inProgress++;
    else if (item.statusCode === "done") summary.done++;
    else if (item.statusCode === "cancelled") summary.cancelled++;
    if (item.cito && (item.statusCode === "pending" || item.statusCode === "in_progress")) summary.citoPending++;
  }
  orders.sort((a, b) => {
    const r = orderSortRank(a) - orderSortRank(b);
    if (r !== 0) return r;
    const t = (b.executedAt ?? b.plannedAt ?? "").localeCompare(a.executedAt ?? a.plannedAt ?? "");
    return t !== 0 ? t : a.serviceName.localeCompare(b.serviceName, "ka");
  });
  return { orders, summary };
}

export function buildDischargeEhrStatus(params: {
  numberingRows: RawDocNumberingRow[]; form066Rows: RawForm066ClinicalRow[];
  ehrHistoryRows?: RawEhrHistoryRow[]; dischargeRows: RawDischargeClinicalRow[];
  statusesById: Map<string, string>; docMetaById?: Map<string, EpisodeDocMeta>;
}): DischargeEhrStatus {
  const { numberingRows, form066Rows, ehrHistoryRows = [], dischargeRows, statusesById, docMetaById } = params;
  const rankedNum = [...numberingRows]
    .filter(r => {
      if ((r.Номер ?? "").trim().length === 0) return false;
      const tpl = docMetaById?.get(validGuid(r.Документ_Key))?.templateName?.trim() ?? "";
      return !tpl || FORM_100_TEMPLATE_RE.test(tpl);
    })
    .sort((a, b) => {
      const aId = validGuid(a.Документ_Key), bId = validGuid(b.Документ_Key);
      return (nonEmptyIso(b.ДатаСоздания) || docMetaById?.get(bId)?.date || "")
        .localeCompare(nonEmptyIso(a.ДатаСоздания) || docMetaById?.get(aId)?.date || "");
    })[0];

  const form100DocId = validGuid(rankedNum?.Документ_Key) || null;
  const form066 = pickBestForm066(form066Rows);
  const form066Ref = validGuid(form066?.Ref_Key);
  const ehrId = (form066?.бит_EHRID ?? "").trim() || null;
  const ehrSentAt = nonEmptyIso(form066?.бит_ДатаУспешнойОтправки);

  let ehrErrorText: string | null = null;
  if (form066Ref && !ehrId && !ehrSentAt) {
    const latestHist = [...ehrHistoryRows].filter(r => validGuid(r.Документ) === form066Ref)
      .sort((a, b) => String(b.Period ?? "").localeCompare(String(a.Period ?? "")))[0];
    if (latestHist && (latestHist.УспешнаяОтправка !== true || latestHist.ОтветСодержитОшибки === true)) {
      const errRaw = cleanText(latestHist.ТекстОшибки);
      if (errRaw) ehrErrorText = errRaw.slice(0, 500);
      else if (latestHist.ОтветСодержитОшибки === true || latestHist.УспешнаяОтправка === false) {
        ehrErrorText = "EHR გაგზავნის შეცდომა";
      }
    }
  }
  const ehrState: EhrSubmissionState = !form066 ? "no_form066"
    : ehrId || ehrSentAt ? "sent" : ehrErrorText ? "error" : "not_sent";
  const discharge = pickBestDischarge(dischargeRows);

  return {
    form100Number: (rankedNum?.Номер ?? "").trim() || null,
    form100DateFormatted: formatDateGe(rankedNum?.ДатаСоздания) || (form100DocId ? formatDateGe(docMetaById?.get(form100DocId)?.date) : ""),
    form100DocumentId: form100DocId,
    form066Exists: Boolean(form066), form066Posted: Boolean(form066?.Posted),
    form066DateFormatted: formatDateGe(form066?.ДатаВыписки) || formatDateGe(form066?.Date),
    form066StatusName: lookupStr(statusesById, form066?.бит_СтатусИстории_Key),
    ehrId, ehrSentAtFormatted: formatOptionalDateTimeGe(ehrSentAt), ehrState, ehrErrorText,
    dischargeExists: Boolean(discharge), dischargePosted: Boolean(discharge?.Posted),
    dischargeLocked: Boolean(discharge?.бит_Заблокировано),
    dischargeDateFormatted: formatDateGe(discharge?.ДатаВыписки) || formatDateGe(discharge?.Date),
    dischargeComment: cleanText(discharge?.Комментарий),
  };
}

export function buildRadiationSummary(params: {
  rows: RawAdditionalMedDocRow[]; docMetaById: Map<string, EpisodeDocMeta>;
  employeesById: Map<string, string>; usersById: Map<string, string>;
}): { records: RadiationRecordItem[]; totalMicroSv: number | null } {
  const { rows, docMetaById, employeesById, usersById } = params;
  const records: Array<RadiationRecordItem & { _sortDate: string }> = [];
  let sum = 0, numericCount = 0;
  for (const row of rows) {
    const rawValue = cleanText(row.Радиация);
    if (!rawValue) continue;
    const documentId = validGuid(row.МедицинскийДокумент_Key);
    const meta = documentId ? docMetaById.get(documentId) : undefined;
    const numericMicroSv = parseRadiationMicroSv(rawValue);
    if (numericMicroSv !== null) { sum += numericMicroSv; numericCount++; }
    records.push({
      documentId, templateName: meta?.templateName ?? "", dateFormatted: formatDateGe(meta?.date),
      rawValue, numericMicroSv, _sortDate: meta?.date ?? "",
      thirdDoctorName: cleanPersonName(lookupStr(employeesById, row.ФИОВрача3_Key) || lookupStr(usersById, row.ФИОВрача3_Key)),
    });
  }
  records.sort((a, b) => b._sortDate.localeCompare(a._sortDate));
  return {
    records: records.map(({ _sortDate: _, ...item }) => item),
    totalMicroSv: numericCount > 0 ? Math.round(sum * 100) / 100 : null,
  };
}

export function buildTransfersList(params: {
  rows: RawEpisodeTransferRow[]; departmentsById: Map<string, { name: string }>;
}): EpisodeTransferItem[] {
  return [...params.rows].filter(r => r.DeletionMark !== true)
    .sort((a, b) => String(b.Date ?? "").localeCompare(String(a.Date ?? "")))
    .map(r => {
      const date = (r.Date ?? "").trim();
      return {
        id: validGuid(r.Ref_Key) || (r.Ref_Key ?? "").trim().toLowerCase(),
        date, dateFormatted: formatDateGe(date), timeFormatted: formatTimeGe(date),
        posted: Boolean(r.Posted),
        destinationDepartmentName: lookupDeptName(params.departmentsById, r.ПодразделениеПриемник_Key),
        status: (r.Статус ?? "").trim(), comment: cleanText(r.Комментарий),
      };
    });
}
