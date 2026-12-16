import type {
  EpisodeSummary,
  MedicalDocumentItem,
  MxlFieldValues,
  PatientHeaderResponse,
  TitleSheetResponse,
} from "@1c-to-1r/shared";
import { formatTbilisiDateTime } from "../freshness.ts";

const STUDY_EXCLUDE_RE = /ანესთეზ|анестез|(?:^|[^\d])066(?:$|[^\d])/i;
const STUDY_NAME_RE =
  /დუპლექსსკანირება|დუპლექს|დოპლეროგრაფია|დოპლერ|ექოკარდიოგრაფია|ექოკარდიო|რენტგენოგრაფია|რენტგენ|ელექტროკარდიოგრაფია|ანგიოგრაფია|კომპიუტერული\s*ტომოგრაფია|ულტრაბგერ|(?:^|[\s.,;:()/\-])(?:ეკგ|კტ|მრტ)(?:$|[\s.,;:()/\-])/i;
const STUDY_CATEGORIES = new Set(["ინსტრუმენტული კვლევა", "კვლევა", "დიაგნოსტიკა"]);

const ANGIOLOGY_SLUG_PREFIXES: Record<string, string> = {
  mkurnali: "7e669975",
  preop: "05766c81",
  catlab2: "7b796165",
  opnew: "1eb75733",
  diary: "ffc257c8",
  f100a: "1eb34062",
};

const CLINIC_ORG_GE = "აკად. ნ. ბოხუას სახელობის კარდიოვასკულარული ცენტრი";

/** Formats a card number into evenly spaced characters (`"1001/26"` -> `"1 0 0 1 / 2 6"`). */
export function formatSpacedCardNumber(cardNumber: string | null | undefined): string {
  const compact = String(cardNumber ?? "").replace(/\s+/g, "").trim();
  return compact ? compact.split("").join(" ") : "";
}

function formatSexLong(sex: string | null | undefined): string {
  const s = (sex ?? "").trim();
  if (s === "მ") return "მამრობითი";
  if (s === "ჟ") return "მდედრობითი";
  return s;
}

/**
 * 1C stores the anesthesia kind (`Анестезия`, EnumRef.ВидыАнестезии) as a Russian enum value
 * ("Местная", "Общая" …); the paper history is in Georgian.
 */
const ANESTHESIA_GE: Array<[RegExp, string]> = [
  [/без\s*анестез|безанестез|не\s*проводил|отсутств|გარეშე/i, "გაუტკივარების გარეშე"],
  [/комбинир|сочетан|combined|კომბინ/i, "კომბინირებული"],
  [/спинал|spinal|სპინალ/i, "სპინალური"],
  [/эпидурал|epidural|ეპიდურ/i, "ეპიდურული"],
  [/регионар|regional|რეგიონ/i, "რეგიონული"],
  [/проводник|блокад|გამტარ/i, "გამტარებლობითი"],
  [/седац|sedat|სედაც/i, "სედაცია"],
  [/внутривен|intraven|ინტრავენ/i, "ინტრავენური"],
  [/эндотрахеал|интубац|масочн|ингаляц|общ|наркоз|general|ზოგად/i, "ზოგადი"],
  [/местн|инфильтрац|аппликац|терминал|local|ადგილობრ/i, "ადგილობრივი"],
];

/** Georgian name of a 1C anesthesia kind; unknown values are returned unchanged. */
export function anesthesiaGe(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  for (const [re, ge] of ANESTHESIA_GE) if (re.test(s)) return ge;
  return s;
}

/** Template fields that hold 1C enum values and are printed in Georgian. */
const GEORGIAN_ENUM_FIELDS: Record<string, (v: string) => string> = { анестезия: anesthesiaGe };

/**
 * Merges auto-filled 1C MOXCEL demographic/episode parameters with `full1cFields`.
 * Saved document clinical content takes precedence, while empty identity fields fall back to demographics.
 */
export function buildMxlDefaultValues(
  patient: PatientHeaderResponse | null | undefined,
  episode: EpisodeSummary | null | undefined,
  titleSheet?: TitleSheetResponse | null,
  full1cFields?: MxlFieldValues | null,
  now: Date = new Date()
): MxlFieldValues {
  const dtNow = formatTbilisiDateTime(now.toISOString());
  const dateOnly = dtNow.split(" ")[0] ?? "";
  const fullName = titleSheet?.fullName || patient?.fullName || "";
  const cardNumber = titleSheet?.cardNumber || episode?.number || "";
  const ageYears = titleSheet?.ageYears ?? patient?.ageYears;
  const ageStr = ageYears != null ? String(ageYears) : "";
  const sex = titleSheet?.sex || formatSexLong(patient?.sex);
  const birthDate = titleSheet?.birthDateFormatted || patient?.birthDateFormatted || "";
  const admission = titleSheet?.admissionDateTime || episode?.admissionDateFormatted || episode?.openedDateFormatted || "";
  const discharge = titleSheet?.dischargeDateTime || episode?.dischargeDateFormatted || episode?.closedDateFormatted || "";
  const diagnosis = titleSheet?.clinicalDiagnosis || episode?.clinicalDiagnosis || "";

  const defaults: Record<string, string> = {
    ФИОПациента: fullName,
    Пациент: fullName,
    ФИО: fullName,
    НомерМК: cardNumber,
    НомерКарты: cardNumber,
    НомерИстории: cardNumber,
    Возраст: ageStr,
    Пол: sex,
    ДатаРождения: birthDate,
    ЛичныйНомер: titleSheet?.personalId || "",
    Адрес: titleSheet?.address || "",
    Телефон: titleSheet?.phone || "",
    МестоРаботы: titleSheet?.occupation || "",
    Отделение: titleSheet?.departmentName || "",
    Подразделение: titleSheet?.departmentName || "",
    Палата: titleSheet?.roomName || "",
    ДатаПоступления: admission,
    ДатаВыписки: discharge,
    ЛечащийВрач: titleSheet?.attendingDoctor || "",
    Врач: titleSheet?.attendingDoctor || "",
    ЗаведующийОтделением: titleSheet?.departmentHead || "",
    Диагноз: diagnosis,
    КлиническийДиагноз: diagnosis,
    Дата: dateOnly,
    ДатаВремя: dtNow,
    Организация: CLINIC_ORG_GE,
  };

  const out: MxlFieldValues = {};
  const lowerKeyMap = new Map<string, string>();
  for (const [k, v] of Object.entries(defaults)) {
    if (v) {
      out[k] = v;
      lowerKeyMap.set(k.toLowerCase(), k);
    }
  }

  if (full1cFields) {
    for (const [k, v] of Object.entries(full1cFields)) {
      const existingKey = lowerKeyMap.get(k.toLowerCase());
      const isEmptyString = typeof v === "string" && v.trim() === "";
      const isEmptyArray = Array.isArray(v) && v.length === 0;
      if ((isEmptyString || isEmptyArray) && existingKey && out[existingKey]) continue;
      const toGe = typeof v === "string" ? GEORGIAN_ENUM_FIELDS[k.toLowerCase()] : undefined;
      out[k] = toGe ? toGe(v as string) : v;
      lowerKeyMap.set(k.toLowerCase(), k);
    }
  }
  return out;
}

/** Identifies printable instrumental diagnostic studies while excluding anesthesia protocols and Form 066. */
export function isPrintableStudyDoc(
  doc: Pick<MedicalDocumentItem, "templateName" | "category" | "isLab" | "isOrder">
): boolean {
  if (doc.isLab || doc.isOrder) return false;
  const name = (doc.templateName ?? "").trim();
  if (!name || STUDY_EXCLUDE_RE.test(name)) return false;
  if (STUDY_NAME_RE.test(name)) return true;
  return STUDY_CATEGORIES.has((doc.category ?? "").trim());
}

/** Matches the patient's newest saved document for an Angiology EPF template by ID/prefix or title hint. */
export function findLatestDocForTemplate(
  docs: readonly MedicalDocumentItem[],
  templateId: string,
  titleHint: string,
  slug?: string
): MedicalDocumentItem | null {
  const candidates = docs.filter(d => !d.isLab && !d.isOrder);
  if (candidates.length === 0) return null;

  const sortNewest = (list: MedicalDocumentItem[]) =>
    [...list].sort((a, b) => {
      const cmp = (b.date ?? "").localeCompare(a.date ?? "");
      if (cmp !== 0) return cmp;
      return Number(b.hasCda || b.hasText) - Number(a.hasCda || a.hasText);
    });

  const cleanId = templateId.trim().toLowerCase();
  const prefix = cleanId.length >= 8 ? cleanId.slice(0, 8) : (slug ? ANGIOLOGY_SLUG_PREFIXES[slug] ?? "" : "");

  if (cleanId) {
    const exact = candidates.filter(d => d.templateId.trim().toLowerCase() === cleanId);
    if (exact.length > 0) return sortNewest(exact)[0]!;
  }
  if (prefix) {
    const byPrefix = candidates.filter(d => d.templateId.trim().toLowerCase().startsWith(prefix));
    if (byPrefix.length > 0) return sortNewest(byPrefix)[0]!;
  }
  const cleanTitle = titleHint.trim().toLowerCase();
  if (cleanTitle) {
    const byTitle = candidates.filter(d => d.templateName.trim().toLowerCase().includes(cleanTitle));
    if (byTitle.length > 0) return sortNewest(byTitle)[0]!;
  }
  return null;
}

/**
 * Prevents duplicate `НомерДокумента` on Form 100/a (`f100a`), whose MOXCEL row 0 already
 * renders the document number directly above the Ministry N 338/ნ decree.
 */
export function withTemplateDocumentNumber(
  values: MxlFieldValues,
  slug?: string,
  documentNumber?: string
): { values: MxlFieldValues; headerDocumentNumber?: string } {
  const cleanNum = documentNumber?.trim() || undefined;
  if (slug !== "f100a") {
    return { values, headerDocumentNumber: cleanNum };
  }
  const existingKey = Object.keys(values).find(k => k.toLowerCase() === "номердокумента");
  const hasExisting =
    existingKey !== undefined &&
    typeof values[existingKey] === "string" &&
    (values[existingKey] as string).trim() !== "";
  if (!cleanNum || hasExisting) {
    return { values, headerDocumentNumber: undefined };
  }
  return {
    values: { ...values, НомерДокумента: cleanNum },
    headerDocumentNumber: undefined,
  };
}

/** One printable item of the one-click "history print", in print order. */
export type HistoryPrintEntry =
  | { kind: "title-sheet"; key: string; label: string }
  | { kind: "template"; key: string; label: string; slug: string; templateId: string; doc: MedicalDocumentItem }
  | { kind: "study"; key: string; label: string; doc: MedicalDocumentItem }
  | { kind: "lab-doc"; key: string; label: string; doc: MedicalDocumentItem };

export interface HistoryPrintPlan {
  entries: HistoryPrintEntry[];
  /** Forms of the history that have no saved document (shown on screen, never printed). */
  missing: string[];
}

/**
 * Print order of the paper history: title sheet → Form 100/a → admission note → pre-op →
 * operation and cath-lab protocols (by date) → diaries → diagnostics (echo, studies) →
 * lab results (each on its own 1C sheet, by date).
 */
const HISTORY_GROUP: Record<string, number> = {
  f100a: 1, mkurnali: 2, preop: 3, opnew: 4, catlab2: 4, diary: 5, echo: 6,
};
const STUDY_GROUP = 6;
const LABS_GROUP = 7;

export function docMatchesTemplate(doc: MedicalDocumentItem, templateId: string, slug: string): boolean {
  const id = doc.templateId.trim().toLowerCase();
  const tpl = templateId.trim().toLowerCase();
  if (tpl && id === tpl) return true;
  const prefix = tpl.length >= 8 ? tpl.slice(0, 8) : ANGIOLOGY_SLUG_PREFIXES[slug] ?? "";
  return Boolean(prefix) && id.startsWith(prefix);
}

/**
 * Builds the one-click history print: every saved document of the episode (all diaries, all
 * operation protocols, …) in the fixed paper-history order, each group chronological.
 */
export function buildHistoryPrintPlan(
  templates: readonly { slug: string; templateId: string; title: string }[],
  docs: readonly MedicalDocumentItem[],
  opts: { includeTitleSheet?: boolean } = {}
): HistoryPrintPlan {
  const candidates = docs.filter(d => !d.isLab && !d.isOrder);
  const used = new Set<string>();
  const ranked: Array<{ group: number; date: string; entry: HistoryPrintEntry }> = [];
  const missing: string[] = [];

  for (const tpl of templates) {
    const group = HISTORY_GROUP[tpl.slug];
    if (group === undefined) continue;
    const matched = candidates.filter(d => !used.has(d.id) && docMatchesTemplate(d, tpl.templateId, tpl.slug));
    if (matched.length === 0) {
      if (tpl.slug !== "echo") missing.push(tpl.title);
      continue;
    }
    for (const doc of matched) {
      used.add(doc.id);
      ranked.push({
        group,
        date: doc.date ?? "",
        entry: {
          kind: "template", key: `tpl:${doc.id}`, slug: tpl.slug, templateId: tpl.templateId, doc,
          label: `${tpl.title}${doc.dateFormatted ? ` · ${doc.dateFormatted}` : ""}`,
        },
      });
    }
  }
  for (const doc of candidates) {
    if (used.has(doc.id) || !isPrintableStudyDoc(doc)) continue;
    used.add(doc.id);
    ranked.push({
      group: STUDY_GROUP,
      date: doc.date ?? "",
      entry: { kind: "study", key: `study:${doc.id}`, doc, label: `${doc.templateName}${doc.dateFormatted ? ` · ${doc.dateFormatted}` : ""}` },
    });
  }
  // Every lab result as its own 1C sheet, chronologically.
  for (const doc of docs) {
    if (!doc.isLab || doc.isOrder) continue;
    ranked.push({
      group: LABS_GROUP,
      date: doc.date ?? "",
      entry: { kind: "lab-doc", key: `lab:${doc.id}`, doc, label: `${doc.templateName || "ლაბორატორიული კვლევა"}${doc.dateFormatted ? ` · ${doc.dateFormatted}` : ""}` },
    });
  }

  ranked.sort((a, b) => a.group - b.group || a.date.localeCompare(b.date));
  const entries: HistoryPrintEntry[] = [];
  if (opts.includeTitleSheet !== false) entries.push({ kind: "title-sheet", key: "title-sheet", label: "სამედიცინო ბარათის ყდა (108/ნ)" });
  entries.push(...ranked.map(r => r.entry));
  return { entries, missing };
}
