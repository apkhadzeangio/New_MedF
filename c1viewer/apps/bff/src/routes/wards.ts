import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID,
  TARGET_WARD_DEPARTMENTS,
  computeAgeYears,
  computeBedDays,
  decode1cCdaBody,
  decodeXmlEntities,
  formatDateGe,
  isEmpty1cDate,
  mapSexToGe,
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
import type { ODataClient } from "../odata/odataClient.ts";
import { stripTrailingIcdCode } from "./diagnoses.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

interface RawPatientDemographicsRow {
  Period: string;
  Active?: boolean;
  Пациент_Key: string;
  ДатаРождения?: string;
  Пол?: string;
}

interface RawWardDiagRegRow {
  Period: string;
  Active?: boolean;
  LineNumber: string | number;
  МедицинскаяКарта_Key: string;
  ТипДиагноза: string;
  Диагноз_Key: string;
  ДиагнозПроизвольно: string;
}

interface RawWardMedDocRow {
  Ref_Key: string;
  Date: string;
  МедицинскаяКарта_Key: string;
  ШаблонМедицинскогоДокумента_Key: string;
  CDAДокумент_Key: string;
  DeletionMark?: boolean;
}

/**
 * Checks whether a department belongs to the explicit Angiology + Post-Op ICU scope.
 */
export function resolveScopedDepartment(
  departmentId: string,
  cache: ReferenceCache
): { id: string; name: string; physicalBeds: number | null } | null {
  const normId = departmentId.trim().toLowerCase();
  const activeScoped = cache.getActiveDepartments();
  const match = activeScoped.find(d => d.id.toLowerCase() === normId);
  if (!match) return null;
  return {
    id: match.id,
    name: match.name,
    physicalBeds: match.physicalBeds ?? null,
  };
}

export function isDischargedVirtualRoom(room: CachedRoom | undefined): boolean {
  if (!room) return false;
  if (room.shortCode.trim().toLowerCase() === "x") return true;
  return /გაწერილი\s+პაციენტი/i.test(room.name);
}

export function isPreOpVirtualRoom(room: CachedRoom | undefined): boolean {
  if (!room) return false;
  if (room.shortCode.trim().toLowerCase() === "p") return true;
  return /წინასაოპერაციო/i.test(room.name);
}

export function extractRoomSortOrder(
  roomName: string,
  isPreOpRoom: boolean
): number {
  if (isPreOpRoom) return 9_000;
  if (!roomName || roomName === "—") return 8_500;
  const m = roomName.match(/(\d+)/);
  if (m?.[1]) return Number(m[1]);
  return 8_000;
}

export function mapMovementTypeGe(rawMove: string | undefined): string {
  switch ((rawMove ?? "").trim()) {
    case "Госпитализация":
      return "ჰოსპიტალიზაცია";
    case "ПоступлениеВСтационар":
      return "შემოსვლა";
    case "ПереводВнутриОтделения":
      return "პალატაში განთავსება";
    case "ПереводВДругоеОтделение":
      return "გადმოყვანა";
    default:
      return rawMove || "—";
  }
}

/**
 * Ordered priority list of `<entry1C>` `<Property name="...">` fields carrying the primary/clinical
 * diagnosis across Angiology & Post-Op ICU CDA templates (`docs/angio_fields_2026-12-12.md`).
 */
const CDA_DIAGNOSIS_PROPERTIES = [
  "ЗаключениеОСостоянииЗдоровья", // ფორმა N IV–100/ა (ძირითადი დაავადება, 97%)
  "КлиническийДиагноз", // წინასაოპერაციო ეპიკრიზი (ანგიოლოგია) (კლინიკური დიაგნოზი, 100%)
  "ОсновнойДиагноз",
  "ОсновноеЗаболевание",
  "ИнтраоперационныйДиагноз", // ოპერაციის ოქმი (ახალი) (93%)
  "Диагноз", // ოპერაციის ოქმი კატლაბი 2 / კონსულტაცია (87%)
  "DS", // მკურნალი ექიმის ჩანაწერი (ანგიოლოგია) / მიმღები (100%)
  "ICD10", // ოპერაციის ოქმი (ახალი) fallback
] as const;

export function cleanWardDiagnosisText(raw: string): string {
  const collapsed = raw
    .replace(/\\\.br\\/gi, "; ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) return "";
  return collapsed;
}

/**
 * Extracts the clinical diagnosis string from a decoded 1C CDA XML (`<entry1C>` `<Property name="...">`).
 */
export function extractDiagnosisFromCdaXml(xml: string): string {
  if (!xml) return "";

  const propValues = new Map<string, string>();
  const propRe =
    /<(?:[A-Za-z0-9_]+:)?Property\s+name="([^"]+)"[^>]*>[\s\S]*?<(?:[A-Za-z0-9_]+:)?Value\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?Value>/gi;

  let m: RegExpExecArray | null;
  while ((m = propRe.exec(xml)) !== null) {
    const propName = (m[1] ?? "").trim();
    const valAttrs = m[2] ?? "";
    if (/xsi:nil\s*=\s*"true"/i.test(valAttrs)) continue;
    const rawBody = m[3] ?? "";
    // Skip nested XML structures/tables inside Value
    if (rawBody.includes("<")) continue;
    const decoded = cleanWardDiagnosisText(decodeXmlEntities(rawBody));
    if (decoded && !GUID_RE.test(decoded)) {
      propValues.set(propName, decoded);
    }
  }

  for (const candidate of CDA_DIAGNOSIS_PROPERTIES) {
    const val = propValues.get(candidate);
    if (val) return val;
  }
  return "";
}

/**
 * Scores medical document templates so we fetch at most 1–2 diagnostic CDA documents per active episode
 * (skipping daily progress notes `დღიური`, labs, and service orders).
 */
export function rankDiagnosticTemplate(templateName: string): number {
  const t = templateName.trim();
  if (!t) return 0;
  if (/დღიური|დანიშვნა|დანიშნულების|ტემპერატურ|სატესტო/i.test(t)) return 0;
  if (/IV[–-]100|100\/ა|კლინიკური დიაგნოზი|გაწერის ეპიკრიზი/i.test(t)) return 100;
  if (/წინასაოპერაციო ეპიკრიზი/i.test(t)) return 95;
  if (/მკურნალი ექიმის ჩანაწერი|მიმღები/i.test(t)) return 85;
  if (/ოპერაციის ოქმი|კატლაბი/i.test(t)) return 75;
  if (/ეპიკრიზი|ანესთეზ|კონსულტაცია/i.test(t)) return 55;
  return 0;
}

/**
 * Pure builder applying the verified §6.2 active inpatient rule (`docs/odata-findings.md` §6.2)
 * + virtual room `"გაწერილი პაციენტი"` exclusion + room-by-room sorting.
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
  demographicsByPatientId: Map<
    string,
    { birthDate: string | null; sex: PatientSexGe }
  >;
  form066ByCardId: Map<string, RawWardForm066Row>;
  dischargeByCardId: Map<string, RawWardDischargeRow>;
  hospDateByCardId: Map<string, string>;
  diagnosisByCardId: Map<string, string>;
  now?: Date;
}): WardListResponse {
  const {
    departmentId,
    departmentName,
    physicalBeds,
    movements,
    patientsById,
    cardsById,
    isCardOpen,
    roomsById,
    demographicsByPatientId,
    form066ByCardId,
    dischargeByCardId,
    hospDateByCardId,
    diagnosisByCardId,
    now = new Date(),
  } = params;

  const MS_PER_DAY = 86_400_000;
  const maxCardAgeMs = 90 * MS_PER_DAY;
  const maxCardlessAgeMs = 14 * MS_PER_DAY;
  const nowMs = now.getTime();

  // Deduplicate by Пациент_Key (keeping latest Period if SliceLast ever returns >1 row)
  const latestByPatient = new Map<string, RawWardMovementRow>();
  for (const row of movements) {
    if (row.Active === false) continue;
    const moveType = (row.ТипДвижения ?? "").trim();
    if (moveType === "Выписка" || moveType === "ОтказВГоспитализации") continue;

    const pid = (row.Пациент_Key ?? "").trim().toLowerCase();
    if (!pid || pid === EMPTY_GUID) continue;

    const prev = latestByPatient.get(pid);
    if (!prev || (row.Period ?? "") > (prev.Period ?? "")) {
      latestByPatient.set(pid, row);
    }
  }

  const patients: WardPatientItem[] = [];

  for (const [patientId, move] of latestByPatient.entries()) {
    const cachedPat = patientsById.get(patientId);
    if (!cachedPat || cachedPat.departed) continue;

    const room =
      move.Палата_Key && move.Палата_Key !== EMPTY_GUID
        ? roomsById.get(move.Палата_Key)
        : undefined;

    // Exclude nurses' virtual discharge room ("გაწერილი პაციენტი", Палата="x")
    if (isDischargedVirtualRoom(room)) continue;

    const moveMs = Date.parse(move.Period);
    if (Number.isNaN(moveMs)) continue;
    const ageSinceMoveMs = nowMs - moveMs;

    const rawCardId = (move.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
    const hasCard = Boolean(rawCardId && rawCardId !== EMPTY_GUID);

    if (!hasCard) {
      if (ageSinceMoveMs > maxCardlessAgeMs) continue;
    } else {
      if (ageSinceMoveMs > maxCardAgeMs) continue;
    }

    let episodeId: string | null = null;
    let episodeNumber = "";
    let cardOpenedDate: string | null = null;

    if (hasCard) {
      const card = cardsById.get(rawCardId);
      // Card must exist (DeletionMark == false) and still be open
      if (!card || !isCardOpen(card)) continue;

      const f66 = form066ByCardId.get(rawCardId);
      if (f66) {
        if (f66.бит_ОтброшеннаяИстория) continue;
        if (f66.ДатаВыписки && !isEmpty1cDate(f66.ДатаВыписки)) continue;
      }

      const vyp = dischargeByCardId.get(rawCardId);
      if (vyp && vyp.ДатаВыписки && !isEmpty1cDate(vyp.ДатаВыписки)) {
        continue;
      }

      episodeId = card.id;
      episodeNumber = card.number || "უ/ნ";
      cardOpenedDate = card.openedDate;
    }

    const f66 = episodeId ? form066ByCardId.get(episodeId) : undefined;
    const vyp = episodeId ? dischargeByCardId.get(episodeId) : undefined;
    const hospAdm = episodeId ? hospDateByCardId.get(episodeId) : undefined;

    const admissionDate =
      (f66?.ДатаПоступления && !isEmpty1cDate(f66.ДатаПоступления)
        ? f66.ДатаПоступления
        : null) ||
      (hospAdm && !isEmpty1cDate(hospAdm) ? hospAdm : null) ||
      cardOpenedDate ||
      move.Period;

    const bedDays = computeBedDays(admissionDate, null, now) ?? 1;
    const dem = demographicsByPatientId.get(patientId);

    const roomName = room?.name || "—";
    const isPreOpRoom = isPreOpVirtualRoom(room);
    const roomSortOrder = extractRoomSortOrder(roomName, isPreOpRoom);

    const primaryDiagnosis = cleanWardDiagnosisText(
      (episodeId ? diagnosisByCardId.get(episodeId) : "") ||
        vyp?.бит_КлиническийДиагноз ||
        f66?.бит_КлиническийДиагноз ||
        ""
    );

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
      admissionDate,
      admissionDateFormatted: formatDateGe(admissionDate),
      bedDays,
      primaryDiagnosis,
      movementDate: move.Period,
      movementType: move.ТипДвижения,
      movementTypeGe: mapMovementTypeGe(move.ТипДвижения),
    });
  }

  // Sort: physical rooms naturally (პალატა 01 -> 02 -> ... -> 18; ბლოკი 1 -> 2),
  // then pre-op workup ("წინასაოპერაციო კვლევები"), then Georgian fullName.
  patients.sort((a, b) => {
    if (a.isPreOpRoom !== b.isPreOpRoom) return a.isPreOpRoom ? 1 : -1;
    if (a.roomSortOrder !== b.roomSortOrder) {
      return a.roomSortOrder - b.roomSortOrder;
    }
    const roomCmp = a.roomName.localeCompare(b.roomName, "ka");
    if (roomCmp !== 0) return roomCmp;
    if (a.isPreOpRoom) {
      return b.admissionDate.localeCompare(a.admissionDate);
    }
    return a.fullName.localeCompare(b.fullName, "ka");
  });

  const preOpCount = patients.filter(p => p.isPreOpRoom).length;
  const inRoomCount = patients.length - preOpCount;

  return {
    departmentId,
    departmentName,
    physicalBeds,
    inRoomCount,
    preOpCount,
    totalCount: patients.length,
    fetchedAt: now.toISOString(),
    patients,
  };
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

export function registerWardRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; odata: ODataClient }
): { warmTargetWards: () => Promise<void> } {
  const { cache, odata } = deps;

  // Immutable / long-lived per-GUID caches to keep ward refreshes < 400ms
  const demographicsCache = new Map<
    string,
    { birthDate: string | null; sex: PatientSexGe }
  >();
  const cdaDiagnosisCache = new Map<string, string>();
  const MAX_CDA_DIAG_CACHE = 800;

  // Short-lived (15s) ward response cache + concurrent in-flight deduplication
  const WARD_TTL_MS = 15_000;
  const wardCache = new Map<string, { expiresAt: number; data: WardListResponse }>();
  const wardInFlight = new Map<string, Promise<WardListResponse>>();

  function formatRegisterDiag(
    row: RawWardDiagRegRow,
    icd10ById: Map<string, CachedIcd10>
  ): string {
    const icd =
      row.Диагноз_Key && row.Диагноз_Key !== EMPTY_GUID
        ? icd10ById.get(row.Диагноз_Key)
        : undefined;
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

  async function loadWardLive(dept: {
    id: string;
    name: string;
    physicalBeds: number | null;
  }): Promise<WardListResponse> {
    const snap = cache.data;

    const movements = await odata.getCollection<RawWardMovementRow>(
      "InformationRegister_ДвижениеПациентовВСтационаре_RecordType/SliceLast()",
      {
        filter: `Подразделение_Key eq guid'${dept.id}' and ТипДвижения ne 'Выписка' and ТипДвижения ne 'ОтказВГоспитализации'`,
        select: [
          "Period",
          "Active",
          "Пациент_Key",
          "МедицинскаяКарта_Key",
          "ТипДвижения",
          "Подразделение_Key",
          "Палата_Key",
        ],
      }
    );

    // Ensure any patient/card admitted moments ago (not yet in reference cache) is fetched immediately!
    const now = new Date();
    const nowMs = now.getTime();
    const MS_PER_DAY = 86_400_000;

    const uncachedWardPatientIds = new Set<string>();
    const uncachedWardCardIds = new Set<string>();
    for (const m of movements) {
      if (m.Active === false) continue;
      const moveMs = Date.parse(m.Period);
      if (Number.isNaN(moveMs) || nowMs - moveMs > 90 * MS_PER_DAY) continue;
      const pid = (m.Пациент_Key ?? "").trim().toLowerCase();
      if (pid && pid !== EMPTY_GUID && !snap.patientsById.has(pid)) {
        uncachedWardPatientIds.add(pid);
      }
      const cid = (m.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      if (cid && cid !== EMPTY_GUID && !snap.cardsById.has(cid)) {
        uncachedWardCardIds.add(cid);
      }
    }

    if (uncachedWardPatientIds.size > 0 || uncachedWardCardIds.size > 0) {
      await cache.ensureEntitiesById({
        patientIds: [...uncachedWardPatientIds],
        cardIds: [...uncachedWardCardIds],
      });
    }

    const candidatePatientIds = new Set<string>();
    const candidateCardIds = new Set<string>();

    for (const m of movements) {
      if (m.Active === false) continue;
      const pid = (m.Пациент_Key ?? "").trim().toLowerCase();
      const pat = snap.patientsById.get(pid);
      if (!pat || pat.departed) continue;

      const room =
        m.Палата_Key && m.Палата_Key !== EMPTY_GUID
          ? snap.roomsById.get(m.Палата_Key)
          : undefined;
      if (isDischargedVirtualRoom(room)) continue;

      const moveMs = Date.parse(m.Period);
      if (Number.isNaN(moveMs)) continue;

      const cid = (m.МедицинскаяКарта_Key ?? "").trim().toLowerCase();
      const hasCard = Boolean(cid && cid !== EMPTY_GUID);
      if (!hasCard) {
        if (nowMs - moveMs > 14 * MS_PER_DAY) continue;
        candidatePatientIds.add(pid);
      } else {
        if (nowMs - moveMs > 90 * MS_PER_DAY) continue;
        const card = snap.cardsById.get(cid);
        if (!card || !cache.isCardOpen(card)) continue;
        candidatePatientIds.add(pid);
        candidateCardIds.add(cid);
      }
    }

    const cardIdList = [...candidateCardIds];
    const missingDemPatientIds = [...candidatePatientIds].filter(
      pid => !demographicsCache.has(pid)
    );

    const form066ByCardId = new Map<string, RawWardForm066Row>();
    const dischargeByCardId = new Map<string, RawWardDischargeRow>();
    const hospDateByCardId = new Map<string, string>();
    const diagnosisByCardId = new Map<string, string>();

    // Batch card-scoped lookups in safe <=4 GUID OR filters (encoded URL << 1100 chars)
    const cardChunks = chunkArray(cardIdList, 4);
    const patChunks = chunkArray(missingDemPatientIds, 5);

    await Promise.all([
      // 1. Demographics (birthDate + sex) for uncached patients
      (async () => {
        for (const group of patChunks) {
          const filter = group.map(id => `Пациент_Key eq guid'${id}'`).join(" or ");
          const rows = await odata.getCollection<RawPatientDemographicsRow>(
            "InformationRegister_ДанныеПациентов_RecordType",
            {
              filter,
              select: ["Period", "Active", "Пациент_Key", "ДатаРождения", "Пол"],
            }
          );
          const byPat = new Map<string, RawPatientDemographicsRow[]>();
          for (const r of rows) {
            if (r.Active === false) continue;
            const pid = (r.Пациент_Key ?? "").trim().toLowerCase();
            const arr = byPat.get(pid);
            if (arr) arr.push(r);
            else byPat.set(pid, [r]);
          }
          for (const pid of group) {
            const arr = byPat.get(pid) ?? [];
            arr.sort((a, b) => (b.Period ?? "").localeCompare(a.Period ?? ""));
            const latest = arr[0];
            demographicsCache.set(pid, {
              birthDate:
                latest?.ДатаРождения && !isEmpty1cDate(latest.ДатаРождения)
                  ? latest.ДатаРождения
                  : null,
              sex: mapSexToGe(latest?.Пол),
            });
          }
        }
      })(),

      // 2. Document_Форма066у + Document_ВыпискаИзСтационара + Document_Госпитализация + СведенияОДиагнозах
      (async () => {
        for (const group of cardChunks) {
          const cardFilter =
            "(" +
            group.map(id => `МедицинскаяКарта_Key eq guid'${id}'`).join(" or ") +
            ") and DeletionMark eq false";
          const regFilter =
            "(" +
            group.map(id => `МедицинскаяКарта_Key eq guid'${id}'`).join(" or ") +
            ") and Active eq true";

          const [f66Rows, vypRows, hospRows, diagRows] = await Promise.all([
            odata.getChunkedSelect<RawWardForm066Row>(
              "Document_Форма066у",
              [
                "Ref_Key",
                "DeletionMark",
                "МедицинскаяКарта_Key",
                "ДатаПоступления",
                "ДатаВыписки",
                "бит_КлиническийДиагноз",
                "бит_ОтброшеннаяИстория",
              ],
              { filter: cardFilter }
            ),
            odata.getCollection<RawWardDischargeRow>(
              "Document_ВыпискаИзСтационара",
              {
                filter: cardFilter,
                select: [
                  "Ref_Key",
                  "DeletionMark",
                  "МедицинскаяКарта_Key",
                  "ДатаВыписки",
                  "бит_КлиническийДиагноз",
                ],
              }
            ),
            odata.getCollection<RawWardHospRow>("Document_Госпитализация", {
              filter: cardFilter,
              select: [
                "Ref_Key",
                "DeletionMark",
                "МедицинскаяКарта_Key",
                "ДатаГоспитализации",
              ],
            }),
            odata.getCollection<RawWardDiagRegRow>(
              "InformationRegister_СведенияОДиагнозахПациентов_RecordType",
              {
                filter: regFilter,
                select: [
                  "Period",
                  "Active",
                  "LineNumber",
                  "МедицинскаяКарта_Key",
                  "ТипДиагноза",
                  "Диагноз_Key",
                  "ДиагнозПроизвольно",
                ],
              }
            ),
          ]);

          for (const r of f66Rows) {
            const cid = r.МедицинскаяКарта_Key?.toLowerCase();
            if (cid) form066ByCardId.set(cid, r);
          }
          for (const r of vypRows) {
            const cid = r.МедицинскаяКарта_Key?.toLowerCase();
            if (cid) dischargeByCardId.set(cid, r);
          }
          for (const r of hospRows) {
            const cid = r.МедицинскаяКарта_Key?.toLowerCase();
            if (cid && r.ДатаГоспитализации && !isEmpty1cDate(r.ДатаГоспитализации)) {
              hospDateByCardId.set(cid, r.ДатаГоспитализации);
            }
          }

          // Group register diagnoses by card and pick first Основной (or Первичный fallback)
          const byCard = new Map<string, RawWardDiagRegRow[]>();
          for (const d of diagRows) {
            const hasIcd = d.Диагноз_Key && d.Диагноз_Key !== EMPTY_GUID;
            const hasFree = Boolean((d.ДиагнозПроизвольно ?? "").trim());
            if (!hasIcd && !hasFree) continue;
            const cid = d.МедицинскаяКарта_Key?.toLowerCase();
            if (!cid) continue;
            const arr = byCard.get(cid);
            if (arr) arr.push(d);
            else byCard.set(cid, [d]);
          }
          for (const [cid, arr] of byCard.entries()) {
            arr.sort((a, b) => {
              const rank = (t: string) =>
                t === "Основной" ? 1 : t === "Первичный" ? 2 : 3;
              const rd = rank(a.ТипДиагноза) - rank(b.ТипДиагноза);
              if (rd !== 0) return rd;
              return (Number(a.LineNumber) || 0) - (Number(b.LineNumber) || 0);
            });
            const best = arr[0];
            if (best) {
              const formatted = formatRegisterDiag(best, snap.icd10ById);
              if (formatted) diagnosisByCardId.set(cid, formatted);
            }
          }
        }
      })(),
    ]);

    // 3. For open inpatient cards without a register/066 diagnosis (the common case while still hospitalized!),
    // resolve diagnosis from the episode's highest-priority diagnostic CDA `<entry1C>` XML (cached by CDA GUID).
    const cardsNeedingCdaDiag = cardIdList.filter(cid => {
      if (diagnosisByCardId.get(cid)) return false;
      const f66 = form066ByCardId.get(cid);
      if (f66?.бит_ОтброшеннаяИстория) return false;
      if (f66?.ДатаВыписки && !isEmpty1cDate(f66.ДатаВыписки)) return false;
      if (f66?.бит_КлиническийДиагноз?.trim()) return false;
      const vyp = dischargeByCardId.get(cid);
      if (vyp?.ДатаВыписки && !isEmpty1cDate(vyp.ДатаВыписки)) return false;
      if (vyp?.бит_КлиническийДиагноз?.trim()) return false;
      return true;
    });

    const candidateDocsByCard = new Map<
      string,
      Array<{ cdaId: string; rank: number; date: string }>
    >();

    for (const group of chunkArray(cardsNeedingCdaDiag, 4)) {
      const docFilter =
        "(" +
        group.map(id => `МедицинскаяКарта_Key eq guid'${id}'`).join(" or ") +
        ") and DeletionMark eq false";
      const medDocs = await odata.getCollection<RawWardMedDocRow>(
        "Document_МедицинскийДокумент",
        {
          filter: docFilter,
          select: [
            "Ref_Key",
            "Date",
            "МедицинскаяКарта_Key",
            "ШаблонМедицинскогоДокумента_Key",
            "CDAДокумент_Key",
            "DeletionMark",
          ],
        }
      );

      for (const doc of medDocs) {
        if (doc.DeletionMark) continue;
        if (!doc.CDAДокумент_Key || doc.CDAДокумент_Key === EMPTY_GUID) continue;
        const tplName =
          snap.templatesById.get(doc.ШаблонМедицинскогоДокумента_Key) ?? "";
        const rank = rankDiagnosticTemplate(tplName);
        if (rank <= 0) continue;
        const cid = doc.МедицинскаяКарта_Key.toLowerCase();
        const arr = candidateDocsByCard.get(cid) ?? [];
        arr.push({
          cdaId: doc.CDAДокумент_Key,
          rank,
          date: doc.Date ?? "",
        });
        candidateDocsByCard.set(cid, arr);
      }
    }

    await Promise.all(
      [...candidateDocsByCard.entries()].map(async ([cid, candidates]) => {
        candidates.sort((a, b) => {
          if (b.rank !== a.rank) return b.rank - a.rank;
          return b.date.localeCompare(a.date);
        });
        // Check at most top 2 ranked diagnostic CDA documents per open episode
        for (const cand of candidates.slice(0, 2)) {
          let extracted = cdaDiagnosisCache.get(cand.cdaId);
          if (extracted === undefined) {
            try {
              const cdaRow = await odata.getEntityByGuid<{
                Ref_Key: string;
                ТелоДокумента_Base64Data?: string;
              }>("Catalog_CDAДокументы", cand.cdaId, [
                "Ref_Key",
                "ТелоДокумента_Base64Data",
              ]);
              const decoded = decode1cCdaBody(cdaRow.ТелоДокумента_Base64Data ?? "");
              extracted = extractDiagnosisFromCdaXml(decoded.xml);
            } catch {
              extracted = "";
            }
            if (cdaDiagnosisCache.size >= MAX_CDA_DIAG_CACHE) {
              const oldest = cdaDiagnosisCache.keys().next().value;
              if (oldest) cdaDiagnosisCache.delete(oldest);
            }
            cdaDiagnosisCache.set(cand.cdaId, extracted);
          }
          if (extracted) {
            diagnosisByCardId.set(cid, extracted);
            break;
          }
        }
      })
    );

    return buildWardPatientList({
      departmentId: dept.id,
      departmentName: dept.name,
      physicalBeds: dept.physicalBeds,
      movements,
      patientsById: snap.patientsById,
      cardsById: snap.cardsById,
      isCardOpen: c => cache.isCardOpen(c),
      roomsById: snap.roomsById,
      demographicsByPatientId: demographicsCache,
      form066ByCardId,
      dischargeByCardId,
      hospDateByCardId,
      diagnosisByCardId,
      now,
    });
  }

  async function getWardCached(
    dept: { id: string; name: string; physicalBeds: number | null },
    forceRefresh: boolean
  ): Promise<WardListResponse> {
    const key = dept.id.toLowerCase();
    if (!forceRefresh) {
      const hit = wardCache.get(key);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.data;
      }
    }

    const existing = wardInFlight.get(key);
    if (existing) return existing;

    const promise = loadWardLive(dept)
      .then(data => {
        wardCache.set(key, {
          expiresAt: Date.now() + WARD_TTL_MS,
          data,
        });
        return data;
      })
      .finally(() => {
        wardInFlight.delete(key);
      });

    wardInFlight.set(key, promise);
    return promise;
  }

  /**
   * Background pre-warmer for Angiology & Post-Op ICU right after BFF reference cache finishes loading.
   */
  async function warmTargetWards(): Promise<void> {
    if (cache.status !== "ready") return;
    for (const target of TARGET_WARD_DEPARTMENTS) {
      const resolved = resolveScopedDepartment(target.id, cache);
      if (!resolved) continue;
      try {
        const res = await getWardCached(resolved, true);
        console.info(
          `[Ward] Pre-warmed ${resolved.name}: inRoom=${res.inRoomCount}, preOp=${res.preOpCount}, total=${res.totalCount}`
        );
      } catch (err) {
        console.warn(
          `[Ward] Pre-warm warning on ${resolved.name}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  }

  /**
   * §5 GET /api/wards/:departmentId
   * Strictly scoped to Angiology (`ანგიოლოგია`) and Post-Operative ICU (`პოსტოპერაციული ინტენსიური`).
   */
  app.get<{
    Params: { departmentId: string };
    Querystring: { refresh?: string };
  }>("/api/wards/:departmentId", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }

    const departmentId = req.params.departmentId.trim().toLowerCase();
    if (!GUID_RE.test(departmentId)) {
      return reply
        .status(400)
        .send({ error: "არასწორი განყოფილების იდენტიფიკატორი" });
    }

    const scopedDept = resolveScopedDepartment(departmentId, cache);
    if (!scopedDept) {
      return reply.status(404).send({
        error:
          "ეს განყოფილება სისტემის არეალში არ შედის (ხელმისაწვდომია მხოლოდ ანგიოლოგია და პოსტოპერაციული ინტენსიური)",
      });
    }

    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    return getWardCached(scopedDept, forceRefresh);
  });

  return { warmTargetWards };
}
