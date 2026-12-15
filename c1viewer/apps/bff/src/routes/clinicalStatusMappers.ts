import {
  EMPTY_GUID, LAB_SYSTEM_USER_ID, formatDateGe, formatTimeGe, isEmpty1cDate,
  type ClinicalOrderStatusCode, type PatientConditionInfo,
} from "@1c-to-1r/shared";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FORM_100_TEMPLATE_RE = /IV[–-]?100|100\/ა|ფორმა\s*(?:N\s*)?100/i;
const LAB_OR_ORDER_TEMPLATE_RE =
  /ლაბორატორ|ლაბ\.|ABL\s*90|\b[av]?BGE\b|სისხლის გაზები|ბიოქიმ|ჰემატოლ|კოაგულოგრამ|მომსახურებების დანიშვნა|TerraLab/i;
const MED_SHEET_TEMPLATE_RE = /დანიშნულების\s*ფურცელი/i;
const HIGH_PRIORITY_DOC_RE =
  /კატლაბ|კათ\.?\s*ლაბ|ანგიოგრაფ|ოპერაციის ოქმი|ჩარევის ოქმი|სტენტირ|იმპლანტაც|IV[–-]?100|100\/ა|ფორმა\s*(?:N\s*)?100|დანიშნულების\s*ფურცელი/i;
const MEDIUM_PRIORITY_DOC_RE = /დღიური|მკურნალი ექიმის ჩანაწერი|ეპიკრიზი/i;

export interface RawMedDocRow {
  Ref_Key?: string; Date?: string; Posted?: boolean; ШаблонМедицинскогоДокумента_Key?: string;
  CDAДокумент_Key?: string; бит_Автор_Key?: string; Ответственный_Key?: string;
}
export interface RawMedicationRow {
  МедицинскийДокумент_Key?: string; Назначение?: string; Назначение_Key?: string;
  Назначение_Type?: string; Идентификатор?: string; ДействующееВещество_Key?: string;
  ГрафикНазначения_Key?: string; ДатаНачалаНазначения?: string; ДатаОкончанияНазначения?: string;
  ЕдиницаИзмерения_Key?: string; Комментарий?: string; СпособПрименения_Key?: string;
  РазоваяДозаНазначено?: number | string | null; ЛекарствЗаКурсЛечения?: number | string | null;
  НомерРецепта?: string; UNID?: string;
}
export interface RawServiceStatusOrderRow {
  УникальныйИдентификаторУслуги?: string; СтатусУслуги?: string; Номенклатура_Key?: string;
  ЗапланированноеВремя?: string; ДатаВыполнения?: string; ЦИТО?: boolean;
  Документ?: string; Документ_Type?: string; МедицинскийДокумент_Key?: string;
}
export interface TerraLabOrderInfo { status: string; barcode: string; }
export interface RawDocNumberingRow { Документ_Key?: string; Номер?: string; ДатаСоздания?: string; }
export interface EpisodeDocMeta { date: string; templateName: string; }
export interface RawForm066ClinicalRow {
  Ref_Key?: string; Date?: string; Posted?: boolean; DeletionMark?: boolean;
  ДатаВыписки?: string; бит_EHRID?: string; бит_ДатаУспешнойОтправки?: string;
  бит_СтатусИстории_Key?: string; бит_ОтброшеннаяИстория?: boolean;
}
export interface RawEhrHistoryRow {
  Period?: string; Документ?: string; УспешнаяОтправка?: boolean;
  ОтветСодержитОшибки?: boolean; ТекстОшибки?: string; EHRID?: string;
}
export interface RawDischargeClinicalRow {
  Ref_Key?: string; Date?: string; Posted?: boolean; DeletionMark?: boolean;
  ДатаВыписки?: string; бит_Заблокировано?: boolean; Комментарий?: string;
}
export interface RawAdditionalMedDocRow { МедицинскийДокумент_Key?: string; Радиация?: string; ФИОВрача3_Key?: string; }
export interface RawPatientStationaryRow {
  Period?: string; Active?: boolean; Состояние?: string; Транспортабельность?: string; ТребуетсяЛН?: boolean;
}
export interface RawEpisodeTransferRow {
  Ref_Key?: string; Date?: string; Posted?: boolean; DeletionMark?: boolean;
  ПодразделениеПриемник_Key?: string; Статус?: string; Комментарий?: string;
}

export function validGuid(v: unknown): string {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s && s !== EMPTY_GUID && GUID_RE.test(s) ? s : "";
}
export function lookupStr(map: Map<string, string> | undefined, rawKey: string | undefined): string {
  const t = (rawKey ?? "").trim();
  return !map || !t || t.toLowerCase() === EMPTY_GUID ? "" : (map.get(t) ?? map.get(t.toLowerCase()) ?? "").trim();
}
export function lookupDeptName(map: Map<string, { name: string }>, rawKey: string | undefined): string {
  const t = (rawKey ?? "").trim();
  return !t || t.toLowerCase() === EMPTY_GUID ? "" : (map.get(t)?.name ?? map.get(t.toLowerCase())?.name ?? "").trim();
}
export function cleanText(raw: string | null | undefined): string { return (raw ?? "").replace(/\s+/g, " ").trim(); }
export function cleanPersonName(raw: string): string {
  const s = cleanText(raw);
  return s === "<Не указан>" || s === "<არ არის მითითებული>" ? "" : s;
}
export function nonEmptyIso(raw: string | null | undefined): string | null { return raw && !isEmpty1cDate(raw) ? raw : null; }
export function formatOptionalDateTimeGe(iso: string | null | undefined): string {
  if (!iso || isEmpty1cDate(iso)) return "";
  const d = formatDateGe(iso), t = formatTimeGe(iso);
  return !t || t === "00:00" ? d : `${d} ${t}`.trim();
}
export function formatNumericField(raw: number | string | null | undefined): string {
  if (raw === null || raw === undefined || raw === "") return "";
  const num = typeof raw === "number" ? raw : Number(String(raw).trim().replace(",", "."));
  return Number.isFinite(num) ? (num === 0 ? "" : String(Number(num.toFixed(4)))) : String(raw).trim();
}
function normKey(raw: string | null | undefined): string {
  return (raw ?? "").toLowerCase().replace(/ё/g, "е").replace(/[\s-]+/g, "");
}

/** Shared active Form 066 selector: excludes deleted & discarded (`бит_ОтброшеннаяИстория`), ranks EHR-sent > Posted > newest Date. */
export function pickBestForm066(rows: RawForm066ClinicalRow[]): RawForm066ClinicalRow | null {
  const isSent = (r: RawForm066ClinicalRow) => Boolean((r.бит_EHRID ?? "").trim() || nonEmptyIso(r.бит_ДатаУспешнойОтправки));
  return [...rows]
    .filter(r => r.DeletionMark !== true && r.бит_ОтброшеннаяИстория !== true)
    .sort((a, b) => {
      const sDiff = Number(isSent(b)) - Number(isSent(a));
      if (sDiff !== 0) return sDiff;
      const pDiff = Number(Boolean(b.Posted)) - Number(Boolean(a.Posted));
      return pDiff !== 0 ? pDiff : String(b.Date ?? "").localeCompare(String(a.Date ?? ""));
    })[0] ?? null;
}

/** Shared active Discharge selector: excludes deleted, ranks Posted > newest Date. */
export function pickBestDischarge(rows: RawDischargeClinicalRow[]): RawDischargeClinicalRow | null {
  return [...rows]
    .filter(r => r.DeletionMark !== true)
    .sort((a, b) => {
      const pDiff = Number(Boolean(b.Posted)) - Number(Boolean(a.Posted));
      return pDiff !== 0 ? pDiff : String(b.Date ?? "").localeCompare(String(a.Date ?? ""));
    })[0] ?? null;
}

/**
 * Excludes automated lab imports & service-order docs BEFORE capping `MAX_MED_RAD_DOCS`,
 * and prioritizes CathLab / operation / Form 100 / medication sheets / diaries when clinical docs exceed the cap.
 */
export function selectEpisodeDocsForRegisters(
  docs: RawMedDocRow[], templatesById: Map<string, string>, maxMedRad = 24, maxNumMd = 12
): { docMetaById: Map<string, EpisodeDocMeta>; medRadDocIds: string[]; numMdDocIds: string[] } {
  const sorted = [...docs].sort((a, b) => String(b.Date ?? "").localeCompare(String(a.Date ?? "")));
  const docMetaById = new Map<string, EpisodeDocMeta>();
  const clinical: Array<{ id: string; date: string; priority: number }> = [];
  const form100Ids: string[] = [];

  for (const d of sorted) {
    const id = validGuid(d.Ref_Key);
    if (!id || docMetaById.has(id)) continue;
    const tplName = lookupStr(templatesById, d.ШаблонМедицинскогоДокумента_Key);
    const date = (d.Date ?? "").trim();
    docMetaById.set(id, { date, templateName: tplName });

    if (FORM_100_TEMPLATE_RE.test(tplName)) form100Ids.push(id);

    const hasCda = Boolean(validGuid(d.CDAДокумент_Key));
    const isSystemAuthor =
      validGuid(d.бит_Автор_Key) === LAB_SYSTEM_USER_ID || validGuid(d.Ответственный_Key) === LAB_SYSTEM_USER_ID;
    const isLabDoc = isSystemAuthor || LAB_OR_ORDER_TEMPLATE_RE.test(tplName) || (!hasCda && !MED_SHEET_TEMPLATE_RE.test(tplName));
    if (isLabDoc) continue;

    const priority = HIGH_PRIORITY_DOC_RE.test(tplName) ? 3 : MEDIUM_PRIORITY_DOC_RE.test(tplName) ? 2 : 1;
    clinical.push({ id, date, priority });
  }

  const prioritized = clinical.length <= maxMedRad
    ? clinical
    : [...clinical].sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : b.date.localeCompare(a.date)));
  const medRadDocIds = prioritized.slice(0, maxMedRad).map(c => c.id);
  const numMdDocIds = [...new Set([...form100Ids, ...clinical.map(c => c.id)])].slice(0, maxNumMd);
  return { docMetaById, medRadDocIds, numMdDocIds };
}

const RAD_SPLIT_RE = /^([\d\s\u00A0.,]+?)(?:\s*([A-Za-zµμА-Яа-яЁёა-ჰ]+)\.?)?$/;
const RAD_NUM_RE = /^(?:(\d{1,3}(?:[\s\u00A0]\d{3})+)(?:[.,](\d+))?|(\d{1,3}(?:,\d{3})+)\.(\d+)|(\d{1,3}(?:,\d{3}){2,})|(\d{1,3}(?:\.\d{3})+),(\d+)|(\d+)(?:[.,](\d+))?)$/;
const RAD_UNIT_MULT = new Map<string, number>([
  ["", 1], ["µsv", 1], ["μsv", 1], ["usv", 1], ["мкзв", 1], ["მკზვ", 1],
  ["msv", 1000], ["мзв", 1000], ["მზვ", 1000],
]);

/** Anchored radiation parser converting µSv/mSv into µSv; rejects negatives, dates, multi-numbers, and incompatible units (mGy/Gy/mR). */
export function parseRadiationMicroSv(raw: string | null | undefined): number | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const split = s.match(RAD_SPLIT_RE);
  if (!split) return null;
  const mult = RAD_UNIT_MULT.get((split[2] ?? "").toLowerCase());
  if (mult === undefined) return null;
  const nm = split[1]!.trim().match(RAD_NUM_RE);
  if (!nm) return null;
  const normalized =
    nm[1] !== undefined ? nm[1].replace(/[\s\u00A0]+/g, "") + (nm[2] !== undefined ? "." + nm[2] : "")
      : nm[3] !== undefined ? nm[3].replace(/,/g, "") + "." + nm[4]
        : nm[5] !== undefined ? nm[5].replace(/,/g, "")
          : nm[6] !== undefined ? nm[6].replace(/\./g, "") + "." + nm[7]
            : nm[8] + (nm[9] !== undefined ? "." + nm[9] : "");
  const num = Number(normalized);
  return Number.isFinite(num) && num >= 0 ? Math.round(num * mult * 10_000) / 10_000 : null;
}

const CONDITION_MAP: Record<string, { label: string; tone: PatientConditionInfo["severityTone"] }> = {
  удовлетворительное: { label: "დამაკმაყოფილებელი", tone: "normal" },
  среднейтяжести: { label: "საშუალო სიმძიმის", tone: "warn" },
  тяжелое: { label: "მძიმე", tone: "danger" },
  крайнетяжелое: { label: "უკიდურესად მძიმე", tone: "danger" },
};
export function mapConditionToGe(raw: string | null | undefined): { label: string; tone: PatientConditionInfo["severityTone"] } {
  const t = cleanText(raw);
  return t ? (CONDITION_MAP[normKey(t)] ?? { label: t, tone: "neutral" }) : { label: "", tone: "neutral" };
}

const TRANSPORTABILITY_MAP: Record<string, string> = {
  ходячие: "მოსიარულე", накреслекаталке: "ეტლით", сидячие: "ეტლით",
  накаталке: "საკაცით / მწოლიარე", лежачие: "საკაცით / მწოლიარე",
  нетранспортабельный: "საკაცით / მწოლიარე", нетранспортабельные: "საკაცით / მწოლიარე",
};
export function mapTransportabilityToGe(raw: string | null | undefined): string {
  const t = cleanText(raw);
  return t ? (TRANSPORTABILITY_MAP[normKey(t)] ?? t) : "";
}

const STATUS_DONE = { code: "done" as const, label: "შესრულდა" };
const STATUS_IN_PROG = { code: "in_progress" as const, label: "მუშავდება" };
const STATUS_PENDING = { code: "pending" as const, label: "ელოდება" };
const STATUS_CANCELLED = { code: "cancelled" as const, label: "გაუქმდა" };
const ORDER_STATUS_MAP: Record<string, { code: ClinicalOrderStatusCode; label: string }> = {
  выполнена: STATUS_DONE,
  вработе: STATUS_IN_PROG, зарегистрированбиоматериал: STATUS_IN_PROG, выгружен: STATUS_IN_PROG, отправлена: STATUS_IN_PROG,
  назначена: STATUS_PENDING, запланирована: STATUS_PENDING, невыполнена: STATUS_PENDING, новая: STATUS_PENDING, навыполнение: STATUS_PENDING,
  отменена: STATUS_CANCELLED,
};
export function mapOrderStatus(raw: string | null | undefined): { code: ClinicalOrderStatusCode; label: string } {
  const t = (raw ?? "").trim();
  return t ? (ORDER_STATUS_MAP[normKey(t)] ?? { code: "unknown", label: t }) : { code: "unknown", label: "უცნობია" };
}
