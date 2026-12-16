import type {
  MedicalDocumentItem,
  MxlFieldValue,
  MxlFieldValues,
  TitleSheetOperationRow,
  TitleSheetResponse,
} from "@1c-to-1r/shared";
import { docMatchesTemplate } from "./printMappers.ts";

/**
 * Fills the title sheet (Form 108/ნ) from the history's own documents, as the department does on
 * paper: diagnoses, attending doctor, discharge date and bed-days from Form 100/a; allergies from
 * the attending doctor's note; operations from the operation / cath-lab protocols.
 * Field names: `docs/templates/angio/fields.json`.
 */

export const DEPARTMENT_HEAD_NAME = "ყიფიანი კონსტანტინე";
export const NO_ALLERGY_TEXT = "არ აღნიშნავს";
export const NO_COMPLICATION_TEXT = "არ აღნიშნულა";

const OPERATION_SLUGS = new Set(["opnew", "catlab2"]);

export interface TitleSheetSourceDocs {
  f100: MedicalDocumentItem | null;
  mkurnali: MedicalDocumentItem | null;
  operations: MedicalDocumentItem[];
}

export interface TitleSheetSourceData {
  f100?: MxlFieldValues | null;
  mkurnali?: MxlFieldValues | null;
  /** Operation / cath-lab protocols with the fields of each saved document. */
  operations?: ReadonlyArray<{ doc: MedicalDocumentItem; fields: MxlFieldValues | null | undefined }>;
  /** Lab results, used for the blood group when the card has none. */
  labRows?: ReadonlyArray<{ parameterName: string; value: string }>;
}

/** Picks the documents the title sheet is filled from: latest F-100 and admission note, every operation. */
export function selectTitleSheetSourceDocs(
  templates: readonly { slug: string; templateId: string }[],
  docs: readonly MedicalDocumentItem[]
): TitleSheetSourceDocs {
  const candidates = docs.filter(d => !d.isLab && !d.isOrder);
  const of = (slug: string) => {
    const tpl = templates.find(t => t.slug === slug);
    return candidates
      .filter(d => docMatchesTemplate(d, tpl?.templateId ?? "", slug))
      .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  };
  const latest = (list: MedicalDocumentItem[]) => list[list.length - 1] ?? null;
  const operations = [...OPERATION_SLUGS].flatMap(of).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  return { f100: latest(of("f100a")), mkurnali: latest(of("mkurnali")), operations };
}

export function titleSheetSourceIds(src: TitleSheetSourceDocs): string[] {
  return [src.f100, src.mkurnali, ...src.operations].flatMap(d => (d ? [d.id] : []));
}

function field(values: MxlFieldValues | null | undefined, ...names: string[]): MxlFieldValue | undefined {
  if (!values) return undefined;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(values, name)) return values[name];
    const key = Object.keys(values).find(k => k.toLowerCase() === name.toLowerCase());
    if (key) return values[key];
  }
  return undefined;
}

const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();

function text(values: MxlFieldValues | null | undefined, ...names: string[]): string {
  const v = field(values, ...names);
  return typeof v === "string" ? clean(v) : "";
}

/** Rows of a 1C tabular field as text lines (`ICD10Осн_Таблица`, `NCSP_Таблица`, …). */
function tableLines(values: MxlFieldValues | null | undefined, name: string): string[] {
  const v = field(values, name);
  if (!Array.isArray(v)) return [];
  return v
    .map(row => Object.values(row).map(c => (c ?? "").trim()).filter(Boolean).join(" "))
    .filter(Boolean);
}

/** `dd.MM.yyyy[ HH:mm]` → ISO (local), for bed-day arithmetic. */
function geToIso(s: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}T${(m[4] ?? "00").padStart(2, "0")}:${m[5] ?? "00"}:00`;
}

/** Bed-days as 1C counts them: calendar days between admission and discharge, at least 1. */
export function bedDaysBetween(admission: string, discharge: string): number | null {
  const a = geToIso(admission);
  const b = geToIso(discharge);
  if (!a || !b) return null;
  const day = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  const diff = Math.floor((day(b) - day(a)) / 86_400_000);
  return diff < 0 ? null : Math.max(1, diff);
}

const ANESTHESIA_GE: Array<[RegExp, string]> = [
  [/общ|наркоз|general|ზოგად/i, "ზოგადი"],
  [/местн|инфильтрац|local|ადგილობრ/i, "ადგილობრივი"],
  [/спинал|spinal|სპინალ/i, "სპინალური"],
  [/эпидурал|epidural|ეპიდურ/i, "ეპიდურული"],
  [/проводник|регионар|блокад|გამტარ|რეგიონ/i, "გამტარებლობითი"],
  [/внутривен|intraven|ინტრავენ/i, "ინტრავენური"],
  [/седац|sedat|სედაც/i, "სედაცია"],
  [/комбинир|combined|კომბინ/i, "კომბინირებული"],
];

export function anesthesiaGe(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  for (const [re, ge] of ANESTHESIA_GE) if (re.test(s)) return ge;
  return s;
}

/** "08.12.2026 15:20 – 15:40" (or two full stamps when the operation crosses midnight). */
export function operationTimeRange(start: string, end: string): string {
  const s = start.trim();
  const e = end.trim();
  if (!s) return e;
  if (!e || e === s) return s;
  const [sd, st] = s.split(/\s+/);
  const [ed, et] = e.split(/\s+/);
  return sd === ed && st && et ? `${sd} ${st} – ${et}` : `${s} – ${e}`;
}

function operationRow(doc: MedicalDocumentItem, fields: MxlFieldValues | null | undefined): TitleSheetOperationRow {
  const name =
    text(fields, "НаименованиеОперации") ||
    text(fields, "NCSP") ||
    tableLines(fields, "NCSP_Таблица").join("; ") ||
    doc.templateName;
  const start = text(fields, "ВремяНачалаОперации") || [doc.dateFormatted, doc.timeFormatted].filter(Boolean).join(" ");
  const end = text(fields, "ВремяОкончанияОперации");
  return {
    name,
    dateRange: operationTimeRange(start, end),
    anesthesia: anesthesiaGe(text(fields, "Анестезия")),
    complications: NO_COMPLICATION_TEXT,
  };
}

const BLOOD_GROUP_RE = /ჯგუფ|ABO|группа\s*крови|blood\s*group/i;
const RH_RE = /რეზუს|\bRh\b|резус/i;

function bloodFromLabs(rows: TitleSheetSourceData["labRows"]): string {
  if (!rows?.length) return "";
  const pick = (re: RegExp, not?: RegExp) =>
    rows.find(r => re.test(r.parameterName) && !(not && not.test(r.parameterName)) && r.value && r.value !== "—")?.value.trim() ?? "";
  const group = pick(BLOOD_GROUP_RE, RH_RE);
  const rh = pick(RH_RE);
  const both = !group && !rh ? pick(BLOOD_GROUP_RE) : "";
  if (both) return both;
  if (group && rh) return /rh/i.test(group) ? group : `${group} Rh (${rh})`;
  return group || (rh ? `Rh (${rh})` : "");
}

const joinLines = (...parts: string[]) => parts.map(p => p.trim()).filter(Boolean).join("\n");

/** Returns the title sheet filled from the history's documents (BFF values stay as fallbacks). */
export function enrichTitleSheet(base: TitleSheetResponse, src: TitleSheetSourceData): TitleSheetResponse {
  const f = src.f100;
  const main = text(f, "ЗаключениеОСостоянииЗдоровья", "ОсновноеЗаболевание") || tableLines(f, "ICD10Осн_Таблица").join("\n");
  const concomitant = text(f, "СопутствующиеЗаболевания") || tableLines(f, "ICD10Сопут_Таблица").join("\n");
  const complications = text(f, "Осложнения") || tableLines(f, "ICD10Осл_Таблица").join("\n");
  const hasF100Diagnosis = Boolean(main || concomitant);
  const combined = joinLines(main, concomitant);

  const admission = text(f, "ДатаГоспитализацияВСтационар") || base.admissionDateTime;
  const discharge = text(f, "ДатаВыписка") || base.dischargeDateTime;
  const bedDays = (f ? bedDaysBetween(admission, discharge) : null) ?? base.bedDays;

  const operations = src.operations?.length
    ? src.operations.map(o => operationRow(o.doc, o.fields))
    : base.operations;

  const allergyNote = text(src.mkurnali, "Alergies", "Аллергия", "АллергологическийАнамнез");
  const allergies = allergyNote || base.allergies || NO_ALLERGY_TEXT;

  return {
    ...base,
    bloodGroupRh: base.bloodGroupRh || bloodFromLabs(src.labRows),
    allergies,
    personalId: base.personalId || text(f, "ЛичныйНомер"),
    address: base.address || text(f, "Адрес"),
    birthDateFormatted: base.birthDateFormatted || text(f, "ДатаРождения"),
    occupation: base.occupation || text(f, "РабочееМестоДолжность"),
    admissionDateTime: base.admissionDateTime || admission,
    admissionDiagnosis: hasF100Diagnosis ? combined : base.admissionDiagnosis,
    clinicalDiagnosis: hasF100Diagnosis ? combined : base.clinicalDiagnosis,
    finalPrimaryDiagnosis: hasF100Diagnosis ? main : base.finalPrimaryDiagnosis,
    finalConcomitant: hasF100Diagnosis ? concomitant : base.finalConcomitant,
    finalComplications: complications || base.finalComplications,
    operations,
    dischargeDateTime: discharge,
    bedDays,
    attendingDoctor: text(f, "ЛечащийВрач") || base.attendingDoctor,
    departmentHead: DEPARTMENT_HEAD_NAME,
  };
}
