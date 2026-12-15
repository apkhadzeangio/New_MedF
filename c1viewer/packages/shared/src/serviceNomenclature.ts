import { extractLabBiomarkerCode } from "./labGrouping.ts";

/**
 * Technical 1C service nomenclature rows attached to `ВыполненныеУслуги` on almost every templated document
 * representing the act of creating a templated document (NOT a real clinical service).
 */
export const TEMPLATE_TECH_NOMENCLATURE_IDS = new Set<string>([
  "4f796faf-a7e2-11e5-917a-bcee7bdf6978", // შაბლონების ნომენკლატურა
  "79f30fbb-b9bf-11e5-bc44-bcee7bdf6978", // შაბლონების ნომენკლატურა2
]);

export function isTechnicalTemplateNomenclature(
  nomenclatureId: string | undefined | null,
  nomenclatureName?: string | undefined | null
): boolean {
  if (
    nomenclatureId &&
    TEMPLATE_TECH_NOMENCLATURE_IDS.has(nomenclatureId.trim().toLowerCase())
  ) {
    return true;
  }
  if (
    nomenclatureName &&
    /^\s*შაბლონების\s+ნომენკლატურა\d*\s*$/i.test(nomenclatureName)
  ) {
    return true;
  }
  return false;
}

/**
 * Cleans `Catalog_Номенклатура` service names for UI display by stripping trailing
 * Georgian MoH lab/diagnostic tariff codes (`'BL.9.3`, `'UR.7; UR.3`, `' MB.9.VIR.9`)
 * and trailing NCSP procedure codes (`- FXF000`, `- ZYZX90`, `- GCE012`).
 */
export function cleanServiceNomenclatureName(rawName: string): string {
  return rawName
    .replace(/,?\s*'[\u00A0\s]*[A-Za-z0-9][A-Za-z0-9.;/\u00A0\s-]*$/u, "")
    .replace(
      /\s*(?:-\/-|-|–)\s*[A-Z]{2,5}[0-9A-Z]*(?:\s+[A-Z]{2,5}[0-9A-Z]*)*-?\s*$/,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Produces a concise clinical token (`CBC`, `CREA`, `K+`, `CRP`, `ეკგ`, `შარდის ს/ა`, etc.)
 * for timeline order summary lines (`დანიშნა: CBC, CREA, K+, CRP +5 · 9/9 შესრულდა`).
 */
export function abbreviateServiceForOrderSummary(cleanedName: string): string {
  const s = cleanedName.replace(/^კვლევა\s*-\s*/i, "").trim();
  if (!s) return "მომსახურება";

  if (/\bCBC\b|სისხლის საერთო ანალიზი/i.test(s)) return "CBC";
  if (/Urinal[iy]s[iy]s|შარდის საერთო ანალიზი/i.test(s)) return "შარდის ს/ა";
  if (/კოაგულოგრამა/i.test(s)) return "კოაგულოგრამა";
  if (/ელექტრო\s*კარდიოგრაფია/i.test(s)) return "ეკგ";
  if (/რენტგენოგრაფია/i.test(s)) return "რენტგენი";
  if (/ტრანსეზოფაგური ექოკარდიოგრაფია/i.test(s)) return "TEE";
  if (/ტრანსს?თორაკალური ექოკარდიოგრაფია/i.test(s)) return "ექოკარდიოგრაფია";
  if (/დუპლექს/i.test(s)) return "დუპლექსი";

  const code = extractLabBiomarkerCode(s);
  if (code && code.length <= 15) {
    return code;
  }

  return s.length <= 24 ? s : `${s.slice(0, 22).trim()}…`;
}

export function buildOrderSummaryText(params: {
  serviceNames: string[];
  doneCount: number;
  maxPreview?: number;
}): string {
  const { serviceNames, doneCount, maxPreview = 4 } = params;
  const total = serviceNames.length;
  if (total === 0) {
    return "ცარიელი დანიშვნა (0 მომსახურება)";
  }
  const tokens = serviceNames.map(n =>
    abbreviateServiceForOrderSummary(cleanServiceNomenclatureName(n))
  );
  const preview = tokens.slice(0, maxPreview).join(", ");
  const extra = total > maxPreview ? ` +${total - maxPreview}` : "";
  return `დანიშნა: ${preview}${extra} · ${doneCount}/${total} შესრულდა`;
}
