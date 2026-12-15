import {
  EMPTY_GUID, computeAgeYears, computeBedDays, formatDateGe, formatTimeGe,
  isEmpty1cDate, mapSexToGe, type TitleSheetMaritalStatus,
  type TitleSheetOperationRow, type TitleSheetOutcome, type TitleSheetResponse,
} from "@1c-to-1r/shared";
import type {
  CachedCard, CachedIcd10, CachedNcsp, CachedPatient, CachedRoom,
} from "../cache/referenceCache.ts";
import {
  buildPatientDiagnoses,
  type RawDiagnosisRegisterRow,
  type RawHospitalizationLinkRow,
} from "./diagnosisBuilder.ts";
import { isDischargedVirtualRoom } from "./wardBuilder.ts";

export type RawRow = Record<string, unknown>;

export interface TitleSheetBuildInput {
  patientId: string; episodeId: string; fetchedAt: string; now?: Date;
  patient: CachedPatient; card: CachedCard | undefined; patientCards: CachedCard[];
  isStationaryCard: (card: CachedCard) => boolean;
  demographics: RawRow[]; passports: RawRow[]; contacts: RawRow[]; addresses: RawRow[];
  form066: RawRow | null; hospitalization: RawRow | null; admission: RawRow | null; discharge: RawRow | null;
  transfers: RawRow[]; movements: RawRow[]; diagnoses: RawDiagnosisRegisterRow[];
  hospitalizationLinks: RawHospitalizationLinkRow[]; agreements: RawRow[];
  operationDocs: RawRow[]; attendingRows: RawRow[];
  departmentsById: Map<string, { id: string; name: string; parentId: string; deleted: boolean }>;
  roomsById: Map<string, CachedRoom>; employeesById: Map<string, string>; usersById: Map<string, string>;
  icd10ById: Map<string, CachedIcd10>; ncspById: Map<string, CachedNcsp>;
  nomenclatureById: Map<string, string>; cardsById: Map<string, CachedCard>;
  classifiersById: Map<string, string>; agreementsById: Map<string, string>;
  operationsCatalogById: Map<string, string>; contractorsById: Map<string, string>;
  departmentHead: string;
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const validGuid = (v: unknown) => { const s = str(v).toLowerCase(); return s && s !== EMPTY_GUID && GUID_RE.test(s) ? s : ""; };
const getById = <T>(m: Map<string, T>, k: string): T | undefined => (k ? (m.get(k) ?? m.get(k.toLowerCase())) : undefined);
const pickDate = (...vals: unknown[]) => vals.map(str).find(s => s && !isEmpty1cDate(s)) ?? "";

function pickStr(row: RawRow | null | undefined, keys: readonly string[]): string {
  if (!row) return "";
  for (const k of keys) { const v = str(row[k]); if (v && !GUID_RE.test(v)) return v; }
  return "";
}

function pickKey(row: RawRow | null | undefined, keys: readonly string[]): string {
  if (!row) return "";
  for (const k of keys) { const g = validGuid(row[k]); if (g) return g; }
  return "";
}

function sortLatestActive(rows: RawRow[]): RawRow[] {
  return rows.filter(r => r.Active !== false && r.DeletionMark !== true)
    .sort((a, b) => str(b.Period ?? b.Date).localeCompare(str(a.Period ?? a.Date)));
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso || isEmpty1cDate(iso)) return "";
  const d = formatDateGe(iso);
  const t = formatTimeGe(iso);
  return d ? (t && t !== "00:00" ? `${d} ${t}` : d) : "";
}

function resolvePerson(key: string, emp: Map<string, string>, usr: Map<string, string>): string {
  const raw = (getById(emp, key) || getById(usr, key) || "").trim();
  return !raw || raw === "<Не указан>" || raw === "<არ არის მითითებული>" ? "" : raw;
}

function mapMaritalStatus(raw: string): TitleSheetMaritalStatus {
  const s = raw.toLowerCase();
  if (!s) return null;
  if (/не\s*замуж|не\s*состоит|холост|развед|вдов|დასაოჯახ|უცოლო|გასათხოვ|single|unmarried/.test(s)) return "single";
  if (/женат|замуж|состоит\s+в\s+брак|брак|დაოჯახ|ქორწინ|married/.test(s)) return "married";
  return null;
}

function mapOutcome(raw: string): TitleSheetOutcome {
  const s = raw.toLowerCase();
  if (!s) return null;
  if (/выздоровлен|გამოჯანმრთელ/.test(s)) return "recovered";
  if (/улучшен|გაუმჯობეს/.test(s)) return "improved";
  if (/без\s*перемен|безперемен|უცვლელ/.test(s)) return "unchanged";
  if (/ухудшен|გაუარეს/.test(s)) return "worsened";
  return null;
}

function mapTransportGe(raw: string): string {
  const low = raw.trim().toLowerCase();
  if (!low) return "";
  if (/каталк/.test(low)) return "საკაცე";
  if (/кресл|коляск/.test(low)) return "ეტლი";
  if (/самостоятель|может\s*идти|пешк/.test(low)) return "შეუძლია სიარული";
  return raw.trim();
}

function mapBroughtByGe(raw: string): string {
  const low = raw.trim().toLowerCase();
  if (!low) return "";
  if (/скор|смп|112/.test(low)) return "სასწრაფო დახმარება";
  if (/самообращ/.test(low)) return "თვითდინება";
  if (/направлен/.test(low)) return "მიმართვით";
  return raw.trim();
}

function resolveUrgency(rows: Array<RawRow | null>): { urgent: boolean | null; planned: boolean | null } {
  for (const r of rows) {
    if (!r) continue;
    if (typeof r.ЭкстреннаяГоспитализация === "boolean") return { urgent: r.ЭкстреннаяГоспитализация, planned: !r.ЭкстреннаяГоспитализация };
    if (typeof r.ПлановаяГоспитализация === "boolean") return { urgent: !r.ПлановаяГоспитализация, planned: r.ПлановаяГоспитализация };
    const k = pickStr(r, ["ВидГоспитализации", "ПорядокГоспитализации", "ТипГоспитализации", "Срочность"]).toLowerCase();
    if (/экстрен|неотлож|срочн|გადაუდებ|სასწრაფ/.test(k)) return { urgent: true, planned: false };
    if (/планов|გეგმ/.test(k)) return { urgent: false, planned: true };
  }
  return { urgent: null, planned: null };
}

function extractPersonalId(passports: RawRow[]): string {
  const active = sortLatestActive(passports);
  for (const p of active) {
    const direct = pickStr(p, ["ЛичныйНомер", "ИдентификационныйНомер", "ПерсональныйНомер", "бит_ЛичныйНомер"]);
    if (direct) return direct;
    if (/^\d{11}$/.test(str(p.Номер))) return str(p.Номер);
  }
  return active[0] ? [str(active[0].Серия), str(active[0].Номер)].filter(Boolean).join(" ").trim() : "";
}

function extractAddress(addresses: RawRow[]): string {
  for (const a of sortLatestActive(addresses)) {
    const rep = pickStr(a, ["Представление", "АдресПредставление", "Адрес", "Значение"]);
    if (rep) return rep;
    const parts = [a.Регион, a.Район, a.Город, a.НаселенныйПункт, a.Улица, a.Дом, a.Квартира].map(str).filter(Boolean);
    if (parts.length > 0) return parts.join(", ");
  }
  return "";
}

function extractPhone(contacts: RawRow[]): string {
  const isPhone = (r: RawRow) => /телефон|phone|моб|ტელ/i.test(`${str(r.Тип)} ${str(r.Вид)} ${str(r.Представление)}`);
  for (const c of [...sortLatestActive(contacts)].sort((a, b) => Number(isPhone(b)) - Number(isPhone(a)))) {
    const v = pickStr(c, ["Представление", "Телефон", "НомерТелефона", "Значение", "Поле1"]);
    if (v) return v;
  }
  return "";
}

function formatDiagList(items: Array<{ icd10Code: string; description: string }>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of items) {
    const label = it.icd10Code && it.description ? `${it.icd10Code} — ${it.description}` : it.description || it.icd10Code;
    if (label && !seen.has(label.toLowerCase())) { seen.add(label.toLowerCase()); out.push(label); }
  }
  return out.join("; ");
}

function buildOperations(input: TitleSheetBuildInput): TitleSheetOperationRow[] {
  const rows: TitleSheetOperationRow[] = [];
  const seen = new Set<string>();
  const addOp = (r: RawRow) => {
    const opKey = pickKey(r, ["ОперативноеВмешательство_Key", "Операция_Key", "Вмешательство_Key", "Номенклатура_Key"]);
    const ncsp = getById(input.ncspById, opKey);
    const name =
      (opKey ? getById(input.operationsCatalogById, opKey) || (ncsp ? `${ncsp.code} ${ncsp.description}`.trim() : "") || getById(input.nomenclatureById, opKey) || "" : "") ||
      pickStr(r, ["НаименованиеОперации", "Операция", "ОперацияПроизвольно", "Наименование"]);
    const s = fmtDateTime(str(r.ДатаНачала ?? r.ДатаОперации ?? r.Date));
    const e = fmtDateTime(str(r.ДатаОкончания));
    const dateRange = s && e && e !== s ? `${s} – ${e}` : s || e;
    const anKey = pickKey(r, ["ВидОбезболивания_Key", "ВидАнестезии_Key", "Анестезия_Key"]);
    const anesthesia = (getById(input.classifiersById, anKey) ?? "") || pickStr(r, ["ВидАнестезии", "Анестезия", "МетодОбезболивания", "Обезболивание"]);
    const complications = pickStr(r, ["Осложнения", "Осложнение"]);
    const key = `${name.toLowerCase()}|${dateRange}`;
    if ((!name && !dateRange) || seen.has(key)) return;
    seen.add(key);
    rows.push({ name, dateRange, anesthesia, complications });
  };

  [...input.operationDocs]
    .filter(r => r.DeletionMark !== true)
    .sort((a, b) => str(a.ДатаНачала ?? a.Date).localeCompare(str(b.ДатаНачала ?? b.Date)))
    .forEach(addOp);
  for (const tab of [input.discharge?.ДанныеОпераций, input.form066?.ХирургическиеОперации]) {
    if (Array.isArray(tab)) for (const item of tab) if (item && typeof item === "object") addOp(item as RawRow);
  }
  return rows;
}

/** Pure builder assembling Georgian Form N 108/ნ (`TitleSheetResponse`) from 1C OData records. */
export function buildTitleSheet(input: TitleSheetBuildInput): TitleSheetResponse {
  const { form066: f66, hospitalization: hosp, admission: adm, discharge: vyp } = input;
  const nowDate = input.now ?? new Date();
  const latestDem = sortLatestActive(input.demographics)[0];
  const birthIso = latestDem && !isEmpty1cDate(str(latestDem.ДатаРождения)) ? str(latestDem.ДатаРождения) : null;
  const sexCode = mapSexToGe(str(latestDem?.Пол));

  const maritalKey = pickKey(latestDem, ["СемейноеПоложение_Key"]) || pickKey(f66, ["СемейноеПоложение_Key"]);
  const maritalRaw = (getById(input.classifiersById, maritalKey) ?? "") || pickStr(latestDem, ["СемейноеПоложение", "бит_СемейноеПоложение"]) || pickStr(f66, ["СемейноеПоложение"]);
  const bloodKey = pickKey(f66, ["бит_ГруппаКровиРезус_Key", "ГруппаКровиРезус_Key", "ГруппаКрови_Key"]) || pickKey(hosp, ["бит_ГруппаКровиРезус_Key", "ГруппаКрови_Key"]);

  const rawAdmission = pickDate(adm?.ДатаПоступления, hosp?.ДатаГоспитализации, f66?.ДатаПоступления, adm?.Date, input.card?.openedDate);
  const rawDischarge = pickDate(f66?.ДатаВыписки, vyp?.ДатаВыписки, input.card?.closedDate);
  const sortedMoves = sortLatestActive(input.movements);
  const deptKey = pickKey(hosp, ["Подразделение_Key", "Отделение_Key"]) || pickKey(adm, ["Подразделение_Key", "Отделение_Key"]) ||
    pickKey(f66, ["Подразделение_Key", "Отделение_Key"]) || pickKey(sortedMoves[0], ["Подразделение_Key"]);

  let roomName = "";
  for (const r of [hosp, adm, f66, ...sortedMoves]) {
    const room = getById(input.roomsById, pickKey(r, ["Палата_Key"]));
    if (room && !isDischargedVirtualRoom(room) && room.name) { roomName = room.name; break; }
  }

  const transfersText = [...input.transfers]
    .filter(t => t.DeletionMark !== true)
    .sort((a, b) => str(a.ДатаПеревода ?? a.Date).localeCompare(str(b.ДатаПеревода ?? b.Date)))
    .map(t => {
      const dt = formatDateGe(str(t.ДатаПеревода ?? t.Date));
      const fromD = getById(input.departmentsById, pickKey(t, ["ОтделениеИз_Key", "ПодразделениеОтправитель_Key", "ИсходноеПодразделение_Key"]))?.name ?? "";
      const toD = getById(input.departmentsById, pickKey(t, ["ОтделениеВ_Key", "ПодразделениеПолучатель_Key", "Подразделение_Key", "Отделение_Key"]))?.name ?? "";
      return [dt, [fromD, toD].filter(Boolean).join(" → ")].filter(Boolean).join(": ");
    }).filter(Boolean).join("; ");

  const latestAgr = sortLatestActive(input.agreements)[0];
  const agrKey = pickKey(latestAgr, ["Соглашение_Key"]) || pickKey(hosp, ["Соглашение_Key"]) || pickKey(f66, ["Соглашение_Key"]);
  const insKey = pickKey(f66, ["Страховщик_Key", "СтраховаяОрганизация_Key", "СтраховаяКомпания_Key"]);
  const trKey = pickKey(adm, ["ВидТранспортировки_Key", "СпособТранспортировки_Key"]) || pickKey(hosp, ["ВидТранспортировки_Key"]);
  const brKey = pickKey(adm, ["КемДоставлен_Key", "КаналГоспитализации_Key"]) || pickKey(hosp, ["КемДоставлен_Key", "КаналГоспитализации_Key"]);
  const refKey = pickKey(adm, ["КемНаправлен_Key", "НаправившаяОрганизация_Key", "НаправившееУчреждение_Key"]) ||
    pickKey(hosp, ["КемНаправлен_Key", "НаправившееУчреждение_Key"]) || pickKey(f66, ["КемНаправлен_Key", "НаправившееУчреждение_Key"]);

  const { urgent: urgentAdmission, planned: plannedAdmission } = resolveUrgency([adm, hosp, f66]);
  const nonZero = (s: string) => (s && s !== "0" ? s : "");

  const diagResult = buildPatientDiagnoses({
    registerRows: input.diagnoses, hospitalizations: input.hospitalizationLinks,
    icd10ById: input.icd10ById, cardsById: input.cardsById, episodeFilterId: input.episodeId,
  });
  const byKind = (k: string) => diagResult.items.filter(d => d.kindCode === k);
  const primaryList = byKind("primary");
  const clinicalDiagnosis = pickStr(f66, ["бит_КлиническийДиагноз"]) || pickStr(vyp, ["бит_КлиническийДиагноз"]) || formatDiagList(primaryList);

  const admYear = rawAdmission.slice(0, 4);
  const sameYearCount = admYear ? input.patientCards.filter(c => input.isStationaryCard(c) && (c.openedDate ?? "").startsWith(admYear)).length : 0;
  const outcomeRaw = pickStr(f66, ["РезультатГоспитализации", "ИсходГоспитализации"]) || pickStr(vyp, ["РезультатГоспитализации", "ИсходЗаболевания"]);
  const latestAtt = sortLatestActive(input.attendingRows)[0];

  return {
    patientId: input.patientId,
    episodeId: input.episodeId,
    cardNumber: input.card?.number || pickStr(f66, ["бит_НомерИстории"]) || "უ/ნ",
    fetchedAt: input.fetchedAt,
    bloodGroupRh: (getById(input.classifiersById, bloodKey) ?? "") || pickStr(f66, ["бит_ГруппаКровиРезус", "ГруппаКровиРезус", "ГруппаКрови"]) || pickStr(hosp, ["ГруппаКровиРезус", "ГруппаКрови"]),
    allergies: pickStr(hosp, ["Аллергия", "Непереносимость", "ПобочноеДействиеЛекарств", "бит_Аллергия"]) || pickStr(f66, ["Аллергия", "Непереносимость", "ПобочноеДействиеЛекарств", "бит_Аллергия"]),
    dangerousInfections: pickStr(hosp, ["ОпасныеИнфекции", "Инфекции", "бит_ОпасныеИнфекции"]) || pickStr(f66, ["ОпасныеИнфекции", "Инфекции", "бит_ОпасныеИнфекции"]),
    fullName: input.patient.fullName || [latestDem?.Фамилия, latestDem?.Имя, latestDem?.Отчество].map(str).filter(Boolean).join(" "),
    sex: sexCode === "მ" ? "მამრობითი" : sexCode === "ჟ" ? "მდედრობითი" : "",
    birthDateFormatted: formatDateGe(birthIso),
    ageYears: computeAgeYears(birthIso, nowDate),
    maritalStatus: mapMaritalStatus(maritalRaw),
    personalId: extractPersonalId(input.passports),
    address: extractAddress(input.addresses),
    phone: extractPhone(input.contacts),
    occupation: [pickStr(f66, ["МестоРаботы"]), pickStr(f66, ["Должность"])].filter(Boolean).join(", "),
    insuranceCompany: (getById(input.agreementsById, agrKey) ?? "") || (getById(input.contractorsById, insKey) ?? "") || pickStr(f66, ["Страховщик", "СтраховаяКомпания", "СтраховаяОрганизация"]),
    policyNumber: pickStr(f66, ["СерияНомерПолиса", "НомерПолиса", "Полис"]) || pickStr(latestAgr, ["СерияНомерПолиса", "НомерПолиса"]),
    admissionDateTime: fmtDateTime(rawAdmission),
    departmentName: getById(input.departmentsById, deptKey)?.name ?? "",
    roomName,
    transfersText,
    transportType: mapTransportGe((getById(input.classifiersById, trKey) ?? "") || pickStr(adm, ["ВидТранспортировки", "СпособТранспортировки", "Транспортировка"]) || pickStr(hosp, ["ВидТранспортировки", "СпособТранспортировки"])),
    broughtBy: mapBroughtByGe((getById(input.classifiersById, brKey) ?? getById(input.contractorsById, brKey) ?? "") || pickStr(adm, ["КемДоставлен", "КаналГоспитализации", "СпособДоставки"]) || pickStr(hosp, ["КемДоставлен", "КаналГоспитализации"])),
    referredBy: (getById(input.contractorsById, refKey) ?? getById(input.classifiersById, refKey) ?? "") || pickStr(adm, ["КемНаправлен", "НаправившееУчреждение", "НаправившаяОрганизация"]) || pickStr(hosp, ["КемНаправлен", "НаправившееУчреждение"]) || pickStr(f66, ["КемНаправлен", "НаправившееУчреждение"]),
    urgentAdmission,
    hoursSinceOnset: nonZero(pickStr(adm, ["ЧерезСколькоЧасовОтНачалаЗаболевания", "ЧасовОтНачалаЗаболевания", "ВремяОтНачалаЗаболевания"]) || pickStr(hosp, ["ЧерезСколькоЧасовОтНачалаЗаболевания", "ЧасовОтНачалаЗаболевания"])),
    hoursSinceTrauma: nonZero(pickStr(adm, ["ЧерезСколькоЧасовПослеТравмы", "ЧасовПослеТравмы", "ВремяПослеТравмы"]) || pickStr(hosp, ["ЧерезСколькоЧасовПослеТравмы", "ЧасовПослеТравмы"])),
    plannedAdmission,
    referralDiagnosis: formatDiagList(byKind("referral")) || pickStr(adm, ["ДиагнозНаправившегоУчреждения"]) || pickStr(hosp, ["ДиагнозНаправившегоУчреждения"]) || pickStr(f66, ["ДиагнозНаправившегоУчреждения"]),
    admissionDiagnosis: formatDiagList(byKind("initial")) || pickStr(adm, ["ДиагнозПриПоступлении"]) || pickStr(hosp, ["ДиагнозПриПоступлении"]) || pickStr(f66, ["ДиагнозПриПоступлении"]),
    clinicalDiagnosis,
    clinicalDiagnosisDate: formatDateGe(str(f66?.ДатаУстановленияКлиническогоДиагноза)) || primaryList[0]?.dateFormatted || "",
    finalPrimaryDiagnosis: pickStr(vyp, ["ЗаключительныйДиагноз", "бит_КлиническийДиагноз"]) || pickStr(f66, ["ЗаключительныйДиагноз"]) || formatDiagList(primaryList) || clinicalDiagnosis,
    finalComplications: formatDiagList(byKind("complication")) || pickStr(f66, ["Осложнения"]),
    finalConcomitant: formatDiagList(byKind("comorbidity")) || pickStr(f66, ["СопутствующиеЗаболевания"]),
    hospitalizedThisYear: pickStr(f66, ["ПоступилВДанномГоду", "ГоспитализированВДанномГоду"]) || (sameYearCount > 1 ? `განმეორებით (${sameYearCount})` : sameYearCount === 1 ? "პირველად" : ""),
    operations: buildOperations(input),
    sickLeaveNumber: pickStr(vyp, ["ЛистокНетрудоспособностиНомер", "НомерЛисткаНетрудоспособности"]) || pickStr(f66, ["ЛистокНетрудоспособностиНомер", "НомерЛисткаНетрудоспособности"]),
    sickLeaveFrom: formatDateGe(str(vyp?.ЛистокНетрудоспособностиС ?? f66?.ЛистокНетрудоспособностиС)),
    sickLeaveTo: formatDateGe(str(vyp?.ЛистокНетрудоспособностиПо ?? f66?.ЛистокНетрудоспособностиПо)),
    outcome: mapOutcome(outcomeRaw),
    deathDate: fmtDateTime(str(vyp?.ДатаСмерти)) || fmtDateTime(str(f66?.ДатаСмерти)) || (/умер|смерт|леталь|გარდაცვ/i.test(outcomeRaw) ? fmtDateTime(rawDischarge) : ""),
    transferredToFacility: pickStr(vyp, ["ПереведенВДругойСтационар", "КудаПереведен"]) || pickStr(f66, ["ПереведенВДругойСтационар", "КудаПереведен"]),
    otherNotes: pickStr(f66, ["ПрочиеОтметки", "Примечание"]) || pickStr(vyp, ["Примечание", "Комментарий"]),
    dischargeDateTime: fmtDateTime(rawDischarge),
    bedDays: computeBedDays(rawAdmission || null, rawDischarge || null, nowDate),
    attendingDoctor: resolvePerson(pickKey(latestAtt, ["ЛечащийВрач_Key"]), input.employeesById, input.usersById) || resolvePerson(pickKey(vyp, ["ЛечащийВрач_Key"]), input.employeesById, input.usersById) || resolvePerson(pickKey(f66, ["ЛечащийВрач_Key"]), input.employeesById, input.usersById) || resolvePerson(pickKey(hosp, ["ЛечащийВрач_Key"]), input.employeesById, input.usersById),
    departmentHead: input.departmentHead || resolvePerson(pickKey(f66, ["ЗаведующийОтделением_Key"]), input.employeesById, input.usersById),
  };
}
