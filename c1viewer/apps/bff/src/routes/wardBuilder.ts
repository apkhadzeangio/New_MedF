import {
  EMPTY_GUID,
  computeAgeYears,
  computeBedDays,
  decodeXmlEntities,
  formatDateGe,
  isEmpty1cDate,
  type PatientSexGe,
  type WardListResponse,
  type WardPatientItem,
} from "@1c-to-1r/shared";
import type {
  CachedCard,
  CachedIcd10,
  CachedPatient,
  CachedRoom,
  ReferenceCache,
} from "../cache/referenceCache.ts";
import { stripTrailingIcdCode } from "./diagnoses.ts";
import {
  emptyWardDocSummary,
  emptyWardLabSummary,
  formatBedDisplay,
  type WardCardSignals,
} from "./wardSignals.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ScopedDepartment {
  id: string;
  name: string;
  physicalBeds: number | null;
}

export interface CachedDemographics {
  birthDate: string | null;
  sex: PatientSexGe;
}

export interface RawWardMovementRow {
  Period: string;
  Active?: boolean;
  Пациент_Key: string;
  МедицинскаяКарта_Key: string;
  ТипДвижения: string;
  Подразделение_Key: string;
  Палата_Key: string;
  Койка_Key?: string;
}

export interface RawWardForm066Row {
  Ref_Key: string;
  DeletionMark?: boolean;
  МедицинскаяКарта_Key: string;
  ДатаПоступления?: string;
  ДатаВыписки?: string;
  бит_КлиническийДиагноз?: string;
  бит_ОтброшеннаяИстория?: boolean;
}

export interface RawWardDischargeRow {
  Ref_Key: string;
  DeletionMark?: boolean;
  МедицинскаяКарта_Key: string;
  ДатаВыписки?: string;
  бит_КлиническийДиагноз?: string;
}

export interface RawWardHospRow {
  Ref_Key: string;
  DeletionMark?: boolean;
  МедицинскаяКарта_Key: string;
  ДатаГоспитализации?: string;
}

export interface RawPatientDemographicsRow {
  Period: string;
  Active?: boolean;
  Пациент_Key: string;
  ДатаРождения?: string;
  Пол?: string;
}

export interface RawWardDiagRegRow {
  Period: string;
  Active?: boolean;
  LineNumber: string | number;
  МедицинскаяКарта_Key: string;
  ТипДиагноза: string;
  Диагноз_Key: string;
  ДиагнозПроизвольно: string;
}

export interface RawWardMedDocRow {
  Ref_Key: string;
  Date: string;
  МедицинскаяКарта_Key: string;
  ШаблонМедицинскогоДокумента_Key: string;
  CDAДокумент_Key: string;
  DeletionMark?: boolean;
}

export function resolveScopedDepartment(
  departmentId: string,
  cache: ReferenceCache
): ScopedDepartment | null {
  const normId = departmentId.trim().toLowerCase();
  const match = cache.getActiveDepartments().find(d => d.id.toLowerCase() === normId);
  return match ? { id: match.id, name: match.name, physicalBeds: match.physicalBeds ?? null } : null;
}

export function isDischargedVirtualRoom(room: CachedRoom | undefined): boolean {
  return Boolean(room && (room.shortCode.trim().toLowerCase() === "x" || /გაწერილი\s+პაციენტი/i.test(room.name)));
}

export function isPreOpVirtualRoom(room: CachedRoom | undefined): boolean {
  return Boolean(room && (room.shortCode.trim().toLowerCase() === "p" || /წინასაოპერაციო/i.test(room.name)));
}

export function extractRoomSortOrder(roomName: string, isPreOpRoom: boolean): number {
  if (isPreOpRoom) return 9_000;
  if (!roomName || roomName === "—") return 8_500;
  const m = roomName.match(/(\d+)/);
  return m?.[1] ? Number(m[1]) : 8_000;
}

const MOVEMENT_TYPE_GE: Record<string, string> = {
  Госпитализация: "ჰოსპიტალიზაცია",
  ПоступлениеВСтационар: "შემოსვლა",
  ПереводВнутриОтделения: "პალატაში განთავსება",
  ПереводВДругоеОтделение: "გადმოყვანა",
};

export function mapMovementTypeGe(rawMove: string | undefined): string {
  const trimmed = (rawMove ?? "").trim();
  return MOVEMENT_TYPE_GE[trimmed] ?? (trimmed || "—");
}

const CDA_DIAGNOSIS_PROPERTIES = [
  "ЗаключениеОСостоянииЗдоровья", "КлиническийДиагноз", "ОсновнойДиагноз",
  "ОсновноеЗаболевание", "ИнтраоперационныйДиагноз", "Диагноз", "DS", "ICD10",
] as const;

export function cleanWardDiagnosisText(raw: string): string {
  return raw.replace(/\\\.br\\/gi, "; ").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

export function extractDiagnosisFromCdaXml(xml: string): string {
  if (!xml) return "";
  const propValues = new Map<string, string>();
  const propRe =
    /<(?:[A-Za-z0-9_]+:)?Property\s+name="([^"]+)"[^>]*>[\s\S]*?<(?:[A-Za-z0-9_]+:)?Value\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?Value>/gi;

  let m: RegExpExecArray | null;
  while ((m = propRe.exec(xml)) !== null) {
    const propName = (m[1] ?? "").trim();
    if (/xsi:nil\s*=\s*"true"/i.test(m[2] ?? "")) continue;
    const rawBody = m[3] ?? "";
    if (rawBody.includes("<")) continue;
    const decoded = cleanWardDiagnosisText(decodeXmlEntities(rawBody));
    if (decoded && !GUID_RE.test(decoded)) propValues.set(propName, decoded);
  }
  for (const candidate of CDA_DIAGNOSIS_PROPERTIES) {
    const val = propValues.get(candidate);
    if (val) return val;
  }
  return "";
}

export function rankDiagnosticTemplate(templateName: string): number {
  const t = templateName.trim();
  if (!t || /დღიური|დანიშვნა|დანიშნულების|ტემპერატურ|სატესტო/i.test(t)) return 0;
  if (/IV[–-]100|100\/ა|კლინიკური დიაგნოზი|გაწერის ეპიკრიზი/i.test(t)) return 100;
  if (/წინასაოპერაციო ეპიკრიზი/i.test(t)) return 95;
  if (/მკურნალი ექიმის ჩანაწერი|მიმღები/i.test(t)) return 85;
  if (/ოპერაციის ოქმი|კატლაბი/i.test(t)) return 75;
  if (/ეპიკრიზი|ანესთეზ|კონსულტაცია/i.test(t)) return 55;
  return 0;
}

export function formatRegisterDiag(
  row: RawWardDiagRegRow,
  icd10ById: Map<string, CachedIcd10>
): string {
  const icd =
    row.Диагноз_Key && row.Диагноз_Key !== EMPTY_GUID ? icd10ById.get(row.Диагноз_Key) : undefined;
  const code = icd?.code ?? "";
  const rawFree = cleanWardDiagnosisText(row.ДиагнозПроизвольно ?? "");
  const cleanText = rawFree
    ? stripTrailingIcdCode(rawFree, code)
    : icd
      ? stripTrailingIcdCode(icd.description, code)
      : "";
  if (code && cleanText) return `${code} — ${cleanText}`;
  return cleanText || code;
}

/**
 * Pure builder applying the verified §6.2 active inpatient rule + virtual room exclusion
 * + room-by-room sorting + Sprint 1 clinical ward signals (strictly episode-isolated).
 */
export function buildWardPatientList(params: {
  departmentId: string;
  departmentName: string;
  physicalBeds: number | null;
  movements: RawWardMovementRow[];
  patientsById: Map<string, CachedPatient>;
  cardsById: Map<string, CachedCard>;
  isCardOpen: (card: CachedCard) => boolean;
  roomsById: Map<string, CachedRoom>;
  demographicsByPatientId: Map<string, CachedDemographics>;
  form066ByCardId: Map<string, RawWardForm066Row>;
  dischargeByCardId: Map<string, RawWardDischargeRow>;
  hospDateByCardId: Map<string, string>;
  diagnosisByCardId: Map<string, string>;
  bedsById?: Map<string, string>;
  registerDoctorByCardId?: Map<string, string>;
  signalsByCardId?: Map<string, WardCardSignals>;
  now?: Date;
}): WardListResponse {
  const {
    departmentId, departmentName, physicalBeds, movements, patientsById, cardsById, isCardOpen,
    roomsById, demographicsByPatientId, form066ByCardId, dischargeByCardId, hospDateByCardId,
    diagnosisByCardId, bedsById, registerDoctorByCardId, signalsByCardId, now = new Date(),
  } = params;

  const MS_PER_DAY = 86_400_000;
  const maxCardAgeMs = 90 * MS_PER_DAY;
  const maxCardlessAgeMs = 14 * MS_PER_DAY;
  const nowMs = now.getTime();

  const latestByPatient = new Map<string, RawWardMovementRow>();
  for (const row of movements) {
    if (row.Active === false) continue;
    const moveType = (row.ТипДвижения ?? "").trim();
    if (moveType === "Выписка" || moveType === "ОтказВГоспитализации") continue;
    const pid = (row.Пациент_Key ?? "").trim().toLowerCase();
    if (!pid || pid === EMPTY_GUID) continue;
    const prev = latestByPatient.get(pid);
    if (!prev || (row.Period ?? "") > (prev.Period ?? "")) latestByPatient.set(pid, row);
  }

  const patients: WardPatientItem[] = [];

  for (const [patientId, move] of latestByPatient.entries()) {
    const cachedPat = patientsById.get(patientId);
    if (!cachedPat || cachedPat.departed) continue;

    const room =
      move.Палата_Key && move.Палата_Key !== EMPTY_GUID ? roomsById.get(move.Палата_Key) : undefined;
    if (isDischargedVirtualRoom(room)) continue;

    const moveMs = Date.parse(move.Period);
    if (Number.isNaN(moveMs)) continue;
    const ageSinceMoveMs = nowMs - moveMs;

    const rawCardId = (move.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
    const hasCard = Boolean(rawCardId && rawCardId !== EMPTY_GUID);
    if (!hasCard ? ageSinceMoveMs > maxCardlessAgeMs : ageSinceMoveMs > maxCardAgeMs) continue;

    let episodeId: string | null = null;
    let episodeNumber = "";
    let cardOpenedDate: string | null = null;

    if (hasCard) {
      const card = cardsById.get(rawCardId);
      if (!card || !isCardOpen(card)) continue;
      const f66 = form066ByCardId.get(rawCardId);
      if (f66?.бит_ОтброшеннаяИстория) continue;
      if (f66?.ДатаВыписки && !isEmpty1cDate(f66.ДатаВыписки)) continue;
      const vyp = dischargeByCardId.get(rawCardId);
      if (vyp?.ДатаВыписки && !isEmpty1cDate(vyp.ДатаВыписки)) continue;

      episodeId = card.id;
      episodeNumber = card.number || "უ/ნ";
      cardOpenedDate = card.openedDate;
    }

    const f66 = episodeId ? form066ByCardId.get(episodeId) : undefined;
    const vyp = episodeId ? dischargeByCardId.get(episodeId) : undefined;
    const hospAdm = episodeId ? hospDateByCardId.get(episodeId) : undefined;

    const admissionDate =
      (f66?.ДатаПоступления && !isEmpty1cDate(f66.ДатаПоступления) ? f66.ДатаПоступления : null) ||
      (hospAdm && !isEmpty1cDate(hospAdm) ? hospAdm : null) ||
      cardOpenedDate ||
      move.Period;

    const bedDays = computeBedDays(admissionDate, null, now) ?? 1;
    const dem = demographicsByPatientId.get(patientId);
    const roomName = room?.name || "—";
    const isPreOpRoom = isPreOpVirtualRoom(room);
    const roomSortOrder = extractRoomSortOrder(roomName, isPreOpRoom);

    const bedKey = (move.Койка_Key ?? "").trim().toLowerCase();
    const bedName = bedKey && bedKey !== EMPTY_GUID ? bedsById?.get(bedKey) ?? "" : "";
    const bedDisplay = formatBedDisplay(roomName, bedName);

    const primaryDiagnosis = cleanWardDiagnosisText(
      (episodeId ? diagnosisByCardId.get(episodeId) : "") ||
        vyp?.бит_КлиническийДиагноз ||
        f66?.бит_КлиническийДиагноз ||
        ""
    );

    const sig = episodeId ? signalsByCardId?.get(episodeId) : undefined;
    const regDoctor = episodeId ? registerDoctorByCardId?.get(episodeId) ?? "" : "";
    const docDoctor = sig?.attendingDocAuthor ?? "";
    const attendingDoctorName = episodeId ? regDoctor || docDoctor : "";
    const attendingDoctorSource = !episodeId
      ? "none"
      : regDoctor
        ? "register"
        : docDoctor
          ? "document"
          : "none";

    patients.push({
      patientId,
      fullName: cachedPat.fullName,
      ageYears: computeAgeYears(dem?.birthDate ?? null, now),
      sex: dem?.sex ?? "",
      episodeId,
      episodeNumber,
      roomName,
      roomSortOrder,
      isPreOpRoom,
      bedName,
      bedDisplay,
      admissionDate,
      admissionDateFormatted: formatDateGe(admissionDate),
      bedDays,
      primaryDiagnosis,
      movementDate: move.Period,
      movementType: move.ТипДвижения,
      movementTypeGe: mapMovementTypeGe(move.ТипДвижения),
      attendingDoctorName,
      attendingDoctorSource,
      surgicalPhase: sig?.surgicalPhase ?? (isPreOpRoom ? "pre-op" : "unknown"),
      hasPreOpSignal: sig?.hasPreOpSignal ?? isPreOpRoom,
      lastOperationDate: sig?.lastOperationDate ?? null,
      lastOperationDateFormatted: sig?.lastOperationDateFormatted ?? "",
      lastOperationTemplate: sig?.lastOperationTemplate ?? "",
      lastOperationPosted: sig?.lastOperationPosted ?? false,
      postOpDays: sig?.postOpDays ?? null,
      operationCount: sig?.operationCount ?? 0,
      hasDischargePrepDoc: sig?.hasDischargePrepDoc ?? false,
      dischargePrepDocName: sig?.dischargePrepDocName ?? "",
      dischargePrepDocDateFormatted: sig?.dischargePrepDocDateFormatted ?? "",
      dischargePrepDocTimeFormatted: sig?.dischargePrepDocTimeFormatted ?? "",
      labSummary: sig?.labSummary ?? emptyWardLabSummary(),
      docSummary: sig?.docSummary ?? emptyWardDocSummary(),
    });
  }

  patients.sort((a, b) => {
    if (a.isPreOpRoom !== b.isPreOpRoom) return a.isPreOpRoom ? 1 : -1;
    if (a.roomSortOrder !== b.roomSortOrder) return a.roomSortOrder - b.roomSortOrder;
    const roomCmp = a.roomName.localeCompare(b.roomName, "ka");
    if (roomCmp !== 0) return roomCmp;
    return a.isPreOpRoom
      ? b.admissionDate.localeCompare(a.admissionDate)
      : a.fullName.localeCompare(b.fullName, "ka");
  });

  const preOpCount = patients.filter(p => p.isPreOpRoom).length;
  return {
    departmentId,
    departmentName,
    physicalBeds,
    inRoomCount: patients.length - preOpCount,
    preOpCount,
    totalCount: patients.length,
    fetchedAt: now.toISOString(),
    patients,
  };
}
