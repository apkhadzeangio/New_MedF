import type { Code128Encoded, LabFlagCode, LabRowDetail } from "@1c-to-1r/shared";
import { formatTbilisiDateTime } from "../freshness.ts";
import { pointNorm, type LabRow } from "../labPresentation.ts";

export interface BarcodeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ParsedBarcode {
  viewBox: string;
  rects: BarcodeRect[];
  label?: string;
}

const SKIP_FILL_RE = /^(?:#fff(?:fff)?|white|none|transparent)$/i;
const VIEWBOX_RE = /^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*$/;

function readAttr(tagAttrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const match = tagAttrs.match(re);
  return match ? (match[1] ?? match[2] ?? "") : null;
}

function parseCoord(raw: string | null, fallback?: number): number | null {
  if (raw == null || raw.trim() === "") return fallback ?? null;
  if (raw.includes("%")) return null;
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) ? num : null;
}

function unescapeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Safely parses an inline Code-128 SVG string into pure numeric `<rect>` primitives
 * so `BokhuaPrintHeader` never uses `dangerouslySetInnerHTML`.
 */
export function parseSafeBarcodeSvg(svg: string | null | undefined): ParsedBarcode | null {
  if (!svg || typeof svg !== "string") return null;

  const svgOpen = svg.match(/<svg\b([^>]*)>/i);
  const svgAttrs = svgOpen?.[1] ?? "";
  const rawViewBox = readAttr(svgAttrs, "viewBox");
  const validViewBox = rawViewBox && VIEWBOX_RE.test(rawViewBox) ? rawViewBox.trim().replace(/\s+/g, " ") : null;

  const rects: BarcodeRect[] = [];
  const rectRe = /<rect\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = rectRe.exec(svg)) !== null) {
    const attrs = match[1] ?? "";
    const fill = readAttr(attrs, "fill")?.trim();
    if (fill && SKIP_FILL_RE.test(fill)) continue;

    const x = parseCoord(readAttr(attrs, "x"), 0);
    const y = parseCoord(readAttr(attrs, "y"), 0);
    const width = parseCoord(readAttr(attrs, "width"));
    const height = parseCoord(readAttr(attrs, "height"));
    if (x == null || y == null || width == null || height == null) continue;
    if (x < 0 || y < 0 || width <= 0 || height <= 0) continue;
    rects.push({ x, y, width, height });
  }

  if (rects.length === 0) return null;

  let viewBox = validViewBox;
  if (!viewBox) {
    const w = parseCoord(readAttr(svgAttrs, "width"));
    const h = parseCoord(readAttr(svgAttrs, "height"));
    if (w && h && w > 0 && h > 0) {
      viewBox = `0 0 ${w} ${h}`;
    } else {
      const maxX = Math.max(...rects.map(r => r.x + r.width));
      const maxY = Math.max(...rects.map(r => r.y + r.height));
      viewBox = `0 0 ${maxX} ${maxY}`;
    }
  }

  const textMatch = svg.match(/<text\b[^>]*>([^<]+)<\/text>/i);
  const label = textMatch?.[1] ? unescapeXmlEntities(textMatch[1]).trim() || undefined : undefined;
  return { viewBox, rects, label };
}

export function code128ToParsedBarcode(
  encoded: Code128Encoded | null | undefined,
  opts?: { barHeight?: number; moduleWidth?: number; quietModules?: number; label?: string }
): ParsedBarcode | null {
  if (!encoded || !Array.isArray(encoded.bars) || encoded.bars.length === 0) return null;
  const barHeight = opts?.barHeight ?? 36;
  const modW = opts?.moduleWidth ?? 1.5;
  const quiet = opts?.quietModules ?? 10;
  const totalWidth = Number(((encoded.totalModules + quiet * 2) * modW).toFixed(2));
  const rects: BarcodeRect[] = [];
  let cursor = quiet;
  for (let i = 0; i < encoded.bars.length; i++) {
    const w = encoded.bars[i]!;
    if (i % 2 === 0 && w > 0) {
      rects.push({ x: Number((cursor * modW).toFixed(2)), y: 0, width: Number((w * modW).toFixed(2)), height: barHeight });
    }
    cursor += w;
  }
  return rects.length > 0 ? { viewBox: `0 0 ${totalWidth} ${barHeight}`, rects, label: opts?.label } : null;
}

export interface NormalizedLabPrintRow {
  key: string;
  parameterName: string;
  value: string;
  unit: string;
  normText: string;
  flag: LabFlagCode;
  dateText: string;
  sourceNote?: string;
}

export interface LabPrintPatientMeta {
  fullName: string;
  ageYears?: number | null;
  sex?: string;
  birthDateFormatted?: string;
  episodeNumber?: string;
  department?: string;
  reportDate?: string;
}

function cleanPrintNorm(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "არ არის მითითებული" || trimmed === "რეფერენსი არ არის მითითებული") {
    return "—";
  }
  return trimmed;
}

export function labRowsFromDocument(
  labRows: readonly LabRowDetail[],
  docDateFormatted?: string
): NormalizedLabPrintRow[] {
  const dateText = docDateFormatted?.trim() || "—";
  return labRows.map((row, idx) => ({
    key: `${row.parameterId || row.parameterName}-${row.lineNumber}-${idx}`,
    parameterName: row.parameterName,
    value: row.value || "—",
    unit: row.unit || "—",
    normText: cleanPrintNorm(pointNorm(row)),
    flag: row.flag,
    dateText,
  }));
}

export function labRowsFromLatest(rows: readonly LabRow[]): NormalizedLabPrintRow[] {
  return rows.map(row => {
    const first = row.latest[0];
    const norms = [
      ...new Set(row.latest.map(pointNorm).map(cleanPrintNorm).filter(n => n !== "—")),
    ];
    const dateText = first
      ? [first.dateFormatted, first.timeFormatted].filter(Boolean).join(" ") || "—"
      : "—";
    return {
      key: row.group.rowKey,
      parameterName: row.group.parameterName,
      value: row.latest.map(p => p.value?.trim() || "—").join(" / ") || "—",
      unit: row.group.unit || first?.unit || "—",
      normText: norms.length > 0 ? norms.join(" / ") : "—",
      flag: row.flag,
      dateText,
      sourceNote: row.latest.some(p => p.sourceAnalyzer === "ABL90") ? "ABL90" : undefined,
    };
  });
}

export function formatPrintAgeSex(ageYears?: number | null, sex?: string): string {
  const agePart = ageYears != null ? `${ageYears} წ.` : "";
  const sexRaw = sex?.trim() ?? "";
  const sexPart = sexRaw === "მ" ? "მამრ." : sexRaw === "ჟ" ? "მდედრ." : sexRaw;
  return [agePart, sexPart].filter(Boolean).join(" / ") || "—";
}

export function formatPrintTimestamp(now: Date = new Date()): string {
  return formatTbilisiDateTime(now.toISOString());
}
