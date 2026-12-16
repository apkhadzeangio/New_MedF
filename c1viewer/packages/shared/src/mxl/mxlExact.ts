import type {
  MxlBorderLine, MxlCell, MxlDrawing, MxlFieldValues, MxlFont, MxlLayout, MxlMerge, MxlRow, MxlStyle,
} from "../print/printTypes.ts";
import { buildLowerMap, findRepeatingItems, formatScalar, lookupVal } from "./mxlValues.ts";

/**
 * "1C-exact" MOXCEL renderer.
 *
 * Reproduces the geometry of a 1C spreadsheet print instead of approximating it:
 * - one 1C column-width unit prints as 0.66 pt (measured on 1C's own PDF output);
 * - fixed row heights are 1/4 pt (→ px = height / 3); rows without a height are as tall as their
 *   largest font's line (Sylfaen 10 pt → 13.08 pt), empty ones 12 pt;
 * - fonts keep their real point size (1C does not scale the sheet), borders follow the line table;
 * - unwrapped text overflows into the empty cells on its right, as in 1C;
 * - embedded pictures (logo, barcode) are anchored to their cells; "real size" pictures keep their
 *   natural pixel size, centred in their box;
 * - only a sheet wider than the printable width is scaled down to fit.
 */

export interface MxlExactOptions {
  /** Drop trailing rows that carry no text, border or picture (default true). */
  trimTrailingEmpty?: boolean;
  /** Replace a named picture (e.g. `КартинкаШтрихкода`) with a data URL; `""` hides it. */
  drawingOverrides?: Record<string, string>;
  /** Printable width override in mm (default: A4 width minus the document's margins). */
  printableWidthMm?: number;
}

export interface MxlExactResult {
  html: string;
  /** Natural sheet width in px before scaling. */
  widthPx: number;
  /** Scale applied to fit the printable width. */
  zoom: number;
  marginsMm: { top: number; right: number; bottom: number; left: number };
}

/** Height of an empty auto-height 1C row (12 pt) in CSS px. */
export const MXL_DEFAULT_ROW_PX = 16;
/** CSS px per 1C column-width unit (0.66 pt). */
export const MXL_UNIT_PX = 0.88;
/** Line height of 1C's text rows relative to the font size (Sylfaen: 13.08 pt at 9.96 pt). */
export const MXL_LINE_FACTOR = 1.313;
const PX_PER_MM = 96 / 25.4;
const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const EMPTY_PLACEHOLDER_RE = /^пустая\s+область$/i;
const SIG_ROW_RE = /ხელმოწერა|სამსახურის\s+უფროსი|ხელმძღვანელ|ბეჭდის\s+ადგილი/i;
const SAFE_FONT_RE = /^[A-Za-z0-9 _-]{1,40}$/;
const SAFE_DATA_URL_RE = /^data:image\/(png|jpeg|gif|bmp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

const BORDER_CSS: Record<MxlBorderLine, string> = {
  solid: "1px solid #000",
  dotted: "1px dotted #000",
  dashed: "1px dashed #000",
  double: "3px double #000",
  thick: "2px solid #000",
};

function borderCss(b: MxlBorderLine | undefined): string {
  return b && Object.prototype.hasOwnProperty.call(BORDER_CSS, b) ? BORDER_CSS[b] : "";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function mergeStyles(base: MxlStyle | undefined, cell: MxlStyle | undefined): MxlStyle {
  if (!base) return cell ?? {};
  if (!cell) return base;
  return {
    fontIndex: cell.fontIndex ?? base.fontIndex,
    borderLeft: cell.borderLeft ?? base.borderLeft,
    borderTop: cell.borderTop ?? base.borderTop,
    borderRight: cell.borderRight ?? base.borderRight,
    borderBottom: cell.borderBottom ?? base.borderBottom,
    hAlign: cell.hAlign ?? base.hAlign,
    vAlign: cell.vAlign ?? base.vAlign,
    wrap: cell.wrap ?? base.wrap,
    fillType: cell.fillType ?? base.fillType,
    formatIndex: cell.formatIndex ?? base.formatIndex,
  };
}

const hasBorder = (st: MxlStyle | undefined) =>
  Boolean(st && (st.borderLeft || st.borderTop || st.borderRight || st.borderBottom));

/** 1C prints tabs as plain spacing and ignores trailing blanks on a line. */
function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .split("\n")
    .map(line => line.replace(/\s+$/u, ""))
    .join("\n")
    .replace(/\n+$/u, "");
}

function resolveCellText(cell: MxlCell | undefined, st: MxlStyle, values: MxlFieldValues, lower: Map<string, string>): string {
  if (!cell) return "";
  let resolved = "";
  if (cell.paramName) {
    resolved = formatScalar(lookupVal(cell.paramName, values, lower));
  } else if (cell.text) {
    resolved =
      st.fillType === "template" || cell.text.includes("[")
        ? cell.text.replace(/\[([^\[\]]+)\]/g, (full, rawKey: string) => {
            const val = lookupVal(rawKey.trim(), values, lower);
            return val !== undefined ? formatScalar(val) : st.fillType === "template" ? "" : full;
          })
        : cell.text;
  }
  return EMPTY_PLACEHOLDER_RE.test(resolved.trim()) ? "\u0000placeholder" : normalizeText(resolved);
}

function fontCss(font: MxlFont | undefined): string[] {
  if (!font) return [];
  const out: string[] = [];
  if (SAFE_FONT_RE.test(font.name)) out.push(`font-family:'${font.name}','Noto Sans Georgian',sans-serif`);
  if (Number.isFinite(font.sizePt) && font.sizePt > 0 && font.sizePt <= 72) out.push(`font-size:${font.sizePt}pt`);
  out.push(`font-weight:${font.bold ? 700 : 400}`);
  if (font.italic) out.push("font-style:italic");
  if (font.underline) out.push("text-decoration:underline");
  return out;
}

interface OutRow {
  source: MxlRow | undefined;
  origIndex: number;
  rowStyle: MxlStyle;
  cellsByCol: Map<number, MxlCell>;
  values: MxlFieldValues;
  lower: Map<string, string>;
}

/** Renders a parsed MOXCEL layout as a 1C-faithful HTML sheet (XSS-escaped, inline styles only). */
export function renderMxlExact(layout: MxlLayout, values: MxlFieldValues = {}, opts: MxlExactOptions = {}): MxlExactResult {
  const colCount = Math.max(1, layout.columnCount || 1);
  const widths = Array.from({ length: colCount }, (_, i) => {
    const w = layout.columnWidths[i];
    return Math.round((w && w > 0 && w < 10_000 ? w : 14) * MXL_UNIT_PX * 100) / 100;
  });
  const colX: number[] = [0];
  for (const w of widths) colX.push(colX[colX.length - 1]! + w);
  const totalW = Math.round(colX[colCount]! * 100) / 100;

  const page = layout.page;
  const margins = {
    top: page?.marginTopMm ?? 10,
    right: page?.marginRightMm ?? 10,
    bottom: page?.marginBottomMm ?? 10,
    left: page?.marginLeftMm ?? 10,
  };
  const pageW = page?.landscape ? A4_HEIGHT_MM : A4_WIDTH_MM;
  const printableMm = opts.printableWidthMm ?? pageW - margins.left - margins.right;
  const fitZoom = (printableMm * PX_PER_MM) / totalW;
  const zoom = Number(Math.min(1, fitZoom, (page?.scalePercent ?? 100) / 100).toFixed(4));

  const topLower = buildLowerMap(values);
  const rowByIdx = new Map<number, MxlRow>();
  let maxOrigRow = -1;
  for (const r of layout.rows) { rowByIdx.set(r.index, r); if (r.index > maxOrigRow) maxOrigRow = r.index; }
  for (const m of layout.merges) if (m.bottom > maxOrigRow) maxOrigRow = m.bottom;
  for (const d of layout.drawings ?? []) if (d.bottom > maxOrigRow) maxOrigRow = d.bottom;

  // Expand repeating areas (tabular sections) with their item values.
  const repeatByStart = new Map<number, { startRow: number; endRow: number; items: Record<string, string>[] }>();
  const repeatingSet = new Set<number>();
  for (const area of layout.areas) {
    const items = findRepeatingItems(area, values, topLower);
    if (!items || area.startRow < 0 || area.endRow < area.startRow || repeatByStart.has(area.startRow)) continue;
    repeatByStart.set(area.startRow, { startRow: area.startRow, endRow: area.endRow, items });
    for (let r = area.startRow; r <= area.endRow; r++) repeatingSet.add(r);
  }

  const rows: OutRow[] = [];
  const merges: MxlMerge[] = [];
  const origToOut = new Map<number, number>();
  const toMap = (row: MxlRow | undefined) => {
    const m = new Map<number, MxlCell>();
    if (row) for (const c of row.cells) m.set(c.col, c);
    return m;
  };
  for (let r = 0; r <= maxOrigRow; r++) {
    const rep = repeatByStart.get(r);
    if (rep) {
      const inner = layout.merges.filter(m => m.top >= rep.startRow && m.bottom <= rep.endRow);
      for (const item of rep.items) {
        const vals: MxlFieldValues = { ...values, ...item };
        const lower = buildLowerMap(vals);
        const base = rows.length;
        for (let sr = rep.startRow; sr <= rep.endRow; sr++) {
          const tpl = rowByIdx.get(sr);
          if (!origToOut.has(sr)) origToOut.set(sr, rows.length);
          rows.push({ source: tpl, origIndex: sr, rowStyle: layout.styles[tpl?.styleIndex ?? 0] ?? {}, cellsByCol: toMap(tpl), values: vals, lower });
        }
        for (const m of inner) merges.push({ left: m.left, right: m.right, top: base + m.top - rep.startRow, bottom: base + m.bottom - rep.startRow });
      }
      r = rep.endRow;
      continue;
    }
    const out = rows.length;
    origToOut.set(r, out);
    const tpl = rowByIdx.get(r);
    rows.push({ source: tpl, origIndex: r, rowStyle: layout.styles[tpl?.styleIndex ?? 0] ?? {}, cellsByCol: toMap(tpl), values, lower: topLower });
    for (const m of layout.merges) {
      if (m.top === r && !repeatingSet.has(r)) merges.push({ left: m.left, right: m.right, top: m.top + out - r, bottom: m.bottom + out - r });
    }
  }

  // Resolve texts and effective styles.
  const resolved = rows.map(row => {
    const texts = new Map<number, string>();
    const eff = new Map<number, MxlStyle>();
    let content = false;
    let placeholder = false;
    for (const [col, cell] of row.cellsByCol) {
      const st = mergeStyles(row.rowStyle, layout.styles[cell.styleIndex]);
      eff.set(col, st);
      const txt = resolveCellText(cell, st, row.values, row.lower);
      if (txt === "\u0000placeholder") { placeholder = true; continue; }
      if (txt.trim()) { texts.set(col, txt); content = true; }
      if (hasBorder(st)) content = true;
    }
    return { texts, eff, content, placeholder };
  });

  // Pictures are anchored to output rows; resolve which ones are drawn.
  const named = new Map<number, string>();
  for (const [name, idx] of Object.entries(layout.namedDrawings ?? {})) named.set(idx, name);
  const pictures = (layout.drawings ?? []).flatMap((d, i) => {
    const name = named.get(i);
    const override = name !== undefined && opts.drawingOverrides && Object.prototype.hasOwnProperty.call(opts.drawingOverrides, name)
      ? opts.drawingOverrides[name]!
      : undefined;
    let src = "";
    const natural = layout.pictures?.[d.pictureIndex];
    if (override !== undefined) src = SAFE_DATA_URL_RE.test(override) ? override : "";
    else {
      const pic = layout.pictures?.[d.pictureIndex];
      if (pic?.base64) {
        const url = `data:${pic.mime};base64,${pic.base64}`;
        src = SAFE_DATA_URL_RE.test(url) ? url : "";
      }
    }
    const outRow = origToOut.get(d.top);
    const size = natural?.widthPx && natural.heightPx ? { w: natural.widthPx, h: natural.heightPx } : undefined;
    return src && outRow !== undefined ? [{ d, src, outRow, size }] : [];
  });
  const picturesByRow = new Map<number, Array<{ d: MxlDrawing; src: string; size?: { w: number; h: number } }>>();
  for (const p of pictures) {
    const list = picturesByRow.get(p.outRow) ?? [];
    list.push(p);
    picturesByRow.set(p.outRow, list);
  }

  const defaultFontIdx = layout.styles[0]?.fontIndex;
  const rowHeightPx = (i: number): number => {
    const h = rows[i]?.source?.height;
    if (h && h > 0) return Math.max(1, Math.round((h / 3) * 100) / 100);
    // Auto height: the line of the largest font used in the row (1C sizes rows this way).
    let maxPt = 0;
    for (const st of [rows[i]?.rowStyle ?? {}, ...(resolved[i]?.eff.values() ?? [])]) {
      const f = layout.fonts[st.fontIndex ?? defaultFontIdx ?? -1];
      if (f && Number.isFinite(f.sizePt) && f.sizePt > maxPt && f.sizePt <= 72) maxPt = f.sizePt;
    }
    return Math.max(MXL_DEFAULT_ROW_PX, Math.round(maxPt * MXL_LINE_FACTOR * (4 / 3) * 100) / 100);
  };

  let rowLimit = rows.length;
  if (opts.trimTrailingEmpty !== false) {
    let last = -1;
    for (let r = 0; r < rows.length; r++) if (resolved[r]!.content || picturesByRow.has(r)) last = r;
    for (const m of merges) if (m.top <= last && m.bottom > last && resolved[m.top]?.content) last = Math.min(rows.length - 1, m.bottom);
    for (const p of pictures) {
      const bottomOut = origToOut.get(p.d.bottom);
      if (bottomOut !== undefined && bottomOut > last) last = bottomOut;
    }
    rowLimit = last + 1;
  }

  const mergeAt = new Map<string, { colspan: number; rowspan: number; right: number; bottom: number }>();
  const covered = new Set<string>();
  for (const m of merges) {
    if (m.top < 0 || m.top >= rowLimit || m.left < 0 || m.left >= colCount) continue;
    const right = Math.min(colCount - 1, Math.max(m.left, m.right));
    const bottom = Math.min(rowLimit - 1, Math.max(m.top, m.bottom));
    const key = `${m.top}:${m.left}`;
    if (covered.has(key) || mergeAt.has(key)) continue;
    mergeAt.set(key, { colspan: right - m.left + 1, rowspan: bottom - m.top + 1, right, bottom });
    for (let rr = m.top; rr <= bottom; rr++) {
      for (let cc = m.left; cc <= right; cc++) if (rr !== m.top || cc !== m.left) covered.add(`${rr}:${cc}`);
    }
  }

  const trs: string[] = [];
  for (let r = 0; r < rowLimit; r++) {
    const { texts, eff, content, placeholder } = resolved[r]!;
    const row = rows[r]!;
    if (placeholder && !content && !picturesByRow.has(r)) {
      let spans = false;
      for (let c = 0; c < colCount && !spans; c++) {
        const k = `${r}:${c}`;
        if (covered.has(k) || (mergeAt.get(k)?.rowspan ?? 1) > 1) spans = true;
      }
      if (!spans) continue;
    }

    const tds: string[] = [];
    let firstCell = true;
    for (let c = 0; c < colCount; ) {
      const key = `${r}:${c}`;
      if (covered.has(key)) { c++; continue; }
      const merge = mergeAt.get(key);
      const st = eff.get(c) ?? row.rowStyle;
      const text = texts.get(c) ?? "";
      let colspan = merge?.colspan ?? 1;
      const rowspan = merge?.rowspan ?? 1;

      // Coalesce runs of plain empty cells into one <td> to keep the markup small.
      if (!merge && !text && !hasBorder(st)) {
        while (c + colspan < colCount) {
          const nk = `${r}:${c + colspan}`;
          if (covered.has(nk) || mergeAt.has(nk) || texts.has(c + colspan) || hasBorder(eff.get(c + colspan))) break;
          colspan++;
        }
      }

      const css: string[] = [];
      let bRight = st.borderRight;
      let bBottom = st.borderBottom;
      if (merge) {
        bRight = (eff.get(merge.right) ?? st).borderRight ?? bRight;
        bBottom = (resolved[merge.bottom]?.eff.get(c) ?? st).borderBottom ?? bBottom;
      }
      const bl = borderCss(st.borderLeft), bt = borderCss(st.borderTop), br = borderCss(bRight), bb = borderCss(bBottom);
      if (bl) css.push(`border-left:${bl}`);
      if (bt) css.push(`border-top:${bt}`);
      if (br) css.push(`border-right:${br}`);
      if (bb) css.push(`border-bottom:${bb}`);
      if (text) {
        const fIdx = st.fontIndex ?? defaultFontIdx;
        css.push(...fontCss(fIdx !== undefined ? layout.fonts[fIdx] : undefined));
        if (st.hAlign === "center" || st.hAlign === "right" || st.hAlign === "justify") css.push(`text-align:${st.hAlign}`);
        css.push(st.wrap || merge ? "white-space:pre-wrap;overflow-wrap:break-word" : "white-space:pre");
      }
      // 1C lets unwrapped text spill over neighbouring empty cells: right-aligned text spills to the
      // left, centred text to both sides. A flex line reproduces that overflow direction.
      const spill = Boolean(text) && !(st.wrap || merge);
      const justify = st.hAlign === "right" ? "flex-end" : st.hAlign === "center" ? "center" : "flex-start";
      css.push(`vertical-align:${st.vAlign === "middle" ? "middle" : st.vAlign === "top" ? "top" : "bottom"}`);

      let inner = text
        ? spill && justify !== "flex-start"
          ? `<div class="mxl-x-spill" style="display:flex;justify-content:${justify}">${escapeHtml(text)}</div>`
          : escapeHtml(text)
        : "";
      const pics = firstCell ? picturesByRow.get(r) : undefined;
      if (pics?.length) {
        css.push("position:relative");
        inner = pics.map(({ d, src, size }) => {
          let top = d.topOffset / 3;
          let height = -top + d.bottomOffset / 3;
          for (let rr = d.top; rr < d.bottom; rr++) {
            const out = origToOut.get(rr);
            height += out !== undefined ? rowHeightPx(out) : MXL_DEFAULT_ROW_PX;
          }
          let left = colX[Math.min(d.left, colCount)]! + (d.leftOffset / 2) * MXL_UNIT_PX - colX[c]!;
          let width = colX[Math.min(d.right, colCount)]! + (d.rightOffset / 2) * MXL_UNIT_PX - colX[Math.min(d.left, colCount)]! - (d.leftOffset / 2) * MXL_UNIT_PX;
          if (width <= 0 || height <= 0) return "";
          // sizeMode 0 = "real size": the picture keeps its pixel size, centred in its box.
          if (!d.sizeMode && size) {
            left += (width - size.w) / 2;
            top += (height - size.h) / 2;
            width = size.w;
            height = size.h;
          }
          top = Math.round(top * 100) / 100;
          const fit = d.sizeMode ? "contain" : "fill";
          return `<img class="mxl-x-pic" alt="" src="${src}" style="position:absolute;left:${left.toFixed(2)}px;top:${top}px;width:${width.toFixed(2)}px;height:${height.toFixed(2)}px;object-fit:${fit};object-position:center"/>`;
        }).join("") + inner;
      }

      const attrs: string[] = [];
      if (colspan > 1) attrs.push(`colspan="${colspan}"`);
      if (rowspan > 1) attrs.push(`rowspan="${rowspan}"`);
      if (css.length) attrs.push(`style="${css.join(";")}"`);
      tds.push(`<td${attrs.length ? " " + attrs.join(" ") : ""}>${inner}</td>`);
      firstCell = false;
      c += colspan;
    }

    const sig = [...texts.values()].some(t => SIG_ROW_RE.test(t));
    trs.push(`<tr${sig ? ' class="mxl-sig-row"' : ""} style="height:${rowHeightPx(r)}px">${tds.join("")}</tr>`);
  }

  const colgroup = `<colgroup>${widths.map(w => `<col style="width:${w}px"/>`).join("")}</colgroup>`;
  const html =
    `<div class="mxl-x-sheet" style="width:${totalW}px;zoom:${zoom}">` +
    `<table class="mxl-x" style="width:${totalW}px">${colgroup}<tbody>${trs.join("")}</tbody></table></div>`;
  return { html, widthPx: totalW, zoom, marginsMm: margins };
}
