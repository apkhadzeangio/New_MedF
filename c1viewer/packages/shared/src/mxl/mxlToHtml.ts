import type {
  MxlArea, MxlBorderLine, MxlCell, MxlFieldValue, MxlFieldValues,
  MxlFont, MxlLayout, MxlMerge, MxlRow, MxlStyle,
} from "../print/printTypes.ts";

export interface MxlRenderOptions { trimTrailingEmpty?: boolean; }

const EMPTY_PLACEHOLDER_RE = /^пустая\s+область$/i;
const SIG_ROW_RE = /ხელმოწერა|სამსახურის\s+უფროსი|ხელმძღვანელ|ბეჭდის\s+ადგილი/i;
const VALID_H_ALIGN = new Set<string>(["left", "right", "center", "justify"]);
const VALID_V_ALIGN = new Set<string>(["top", "middle", "bottom"]);

const BORDER_CSS: Record<MxlBorderLine, string> = {
  solid: "1px solid #000",
  dotted: "1px dotted #000",
  dashed: "1px dashed #000",
  double: "3px double #000",
  thick: "2px solid #000",
};

const safeBorderCss = (b: MxlBorderLine | undefined): string =>
  b && Object.prototype.hasOwnProperty.call(BORDER_CSS, b) ? BORDER_CSS[b] : "";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function formatScalar(val: MxlFieldValue | undefined): string {
  return typeof val === "boolean" ? (val ? "☑" : "☐") : typeof val === "string" ? val : "";
}

function buildLowerMap(values: MxlFieldValues): Map<string, string> {
  const m = new Map<string, string>();
  for (const k of Object.keys(values)) if (!m.has(k.toLowerCase())) m.set(k.toLowerCase(), k);
  return m;
}

function lookupVal(name: string, values: MxlFieldValues, lower: Map<string, string>): MxlFieldValue | undefined {
  if (Object.prototype.hasOwnProperty.call(values, name)) return values[name];
  const ci = lower.get(name.toLowerCase());
  return ci !== undefined ? values[ci] : undefined;
}

function findRepeatingItems(area: MxlArea, values: MxlFieldValues, lower: Map<string, string>): Record<string, string>[] | null {
  if (area.name === "_" && !Array.isArray(values["_"])) return null;
  const direct = lookupVal(area.name, values, lower);
  if (Array.isArray(direct) && direct.length > 0) return direct;
  if (area.name.endsWith("_ТЧ")) {
    const alias = lookupVal(area.name.slice(0, -3), values, lower);
    if (Array.isArray(alias) && alias.length > 0) return alias;
  }
  return null;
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
  };
}

const borderSig = (st: MxlStyle) =>
  `${st.borderLeft ?? ""}|${st.borderTop ?? ""}|${st.borderRight ?? ""}|${st.borderBottom ?? ""}`;
const hasBorder = (st: MxlStyle) =>
  Boolean(st.borderLeft || st.borderTop || st.borderRight || st.borderBottom);

function resolveCellText(
  cell: MxlCell | undefined,
  st: MxlStyle,
  values: MxlFieldValues,
  lower: Map<string, string>
): { text: string; strippedPlaceholder: boolean } {
  if (!cell) return { text: "", strippedPlaceholder: false };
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
  if (EMPTY_PLACEHOLDER_RE.test(resolved.trim())) {
    return { text: "", strippedPlaceholder: true };
  }
  return { text: resolved, strippedPlaceholder: false };
}

function buildCellCss(
  st: MxlStyle,
  fonts: MxlFont[],
  defaultFontIdx: number | undefined,
  text: string
): string {
  const parts: string[] = [];
  const bl = safeBorderCss(st.borderLeft);
  const bt = safeBorderCss(st.borderTop);
  const br = safeBorderCss(st.borderRight);
  const bb = safeBorderCss(st.borderBottom);
  if (bl && bl === bt && bl === br && bl === bb) {
    parts.push(`border:${bl}`);
  } else {
    if (bl) parts.push(`border-left:${bl}`);
    if (bt) parts.push(`border-top:${bt}`);
    if (br) parts.push(`border-right:${br}`);
    if (bb) parts.push(`border-bottom:${bb}`);
  }
  if (text.length > 0) {
    const fIdx = st.fontIndex ?? defaultFontIdx;
    const font = fIdx !== undefined ? fonts[fIdx] : undefined;
    if (font) {
      if (Number.isFinite(font.sizePt) && font.sizePt > 0 && font.sizePt <= 72) {
        const scaledPt = Number((font.sizePt * 0.92).toFixed(1));
        parts.push(`font-size:${scaledPt}pt`);
      }
      if (font.bold) parts.push("font-weight:600");
      if (font.italic) parts.push("font-style:italic");
      if (font.underline) parts.push("text-decoration:underline");
    }
    if (st.hAlign && st.hAlign !== "left" && VALID_H_ALIGN.has(st.hAlign)) {
      parts.push(`text-align:${st.hAlign}`);
    }
    if (st.vAlign && VALID_V_ALIGN.has(st.vAlign)) {
      parts.push(`vertical-align:${st.vAlign}`);
    }
    const trimmed = text.trim();
    const noWrap =
      !text.includes("\n") &&
      (trimmed.length <= 5 || (!st.wrap && trimmed.length <= 44));
    if (noWrap) {
      parts.push("white-space:nowrap;overflow:visible");
    } else if (st.wrap) {
      parts.push("white-space:normal;word-break:break-word");
    }
  }
  return parts.join(";");
}

/**
 * Renders a parsed 1C MOXCEL `MxlLayout` with supplied field values into clean,
 * XSS-escaped A4-ready HTML (`<table class="mxl-table">`).
 */
export function renderMxlToHtml(
  layout: MxlLayout,
  values: MxlFieldValues = {},
  opts: MxlRenderOptions = {}
): string {
  const colCount = Math.max(1, layout.columnCount || 57);
  const widths = Array.from({ length: colCount }, (_, i) => (layout.columnWidths[i] && layout.columnWidths[i]! > 0 ? layout.columnWidths[i]! : 14));
  const totalW = widths.reduce((a, b) => a + b, 0);
  const colgroup = `<colgroup>${widths.map(w => `<col style="width:${((w / totalW) * 100).toFixed(3)}%"/>`).join("")}</colgroup>`;

  const topLower = buildLowerMap(values);
  const rowByIdx = new Map<number, MxlRow>();
  let maxOrigRow = 0;
  for (const r of layout.rows) { rowByIdx.set(r.index, r); if (r.index > maxOrigRow) maxOrigRow = r.index; }
  for (const m of layout.merges) if (m.bottom > maxOrigRow) maxOrigRow = m.bottom;

  const repeatByStart = new Map<number, { area: MxlArea; items: Record<string, string>[] }>();
  const repeatingSet = new Set<number>();
  for (const area of layout.areas) {
    const items = findRepeatingItems(area, values, topLower);
    if (!items || area.startRow < 0 || area.endRow < area.startRow || repeatByStart.has(area.startRow)) continue;
    repeatByStart.set(area.startRow, { area, items });
    for (let r = area.startRow; r <= area.endRow; r++) repeatingSet.add(r);
  }

  const expandedRows: Array<{ rowStyle: MxlStyle; cellsByCol: Map<number, MxlCell>; values: MxlFieldValues; lower: Map<string, string> }> = [];
  const expandedMerges: MxlMerge[] = [];
  const toMap = (row: MxlRow | undefined) => {
    const m = new Map<number, MxlCell>();
    if (row) for (const c of row.cells) m.set(c.col, c);
    return m;
  };

  for (let r = 0; r <= maxOrigRow; r++) {
    const rep = repeatByStart.get(r);
    if (rep) {
      const innerMerges = layout.merges.filter(m => m.top >= rep.area.startRow && m.bottom <= rep.area.endRow);
      for (const item of rep.items) {
        const mergedVals: MxlFieldValues = { ...values, ...item };
        const mergedLower = buildLowerMap(mergedVals);
        const baseOut = expandedRows.length;
        for (let sr = rep.area.startRow; sr <= rep.area.endRow; sr++) {
          const tpl = rowByIdx.get(sr);
          expandedRows.push({ rowStyle: layout.styles[tpl?.styleIndex ?? 0] ?? {}, cellsByCol: toMap(tpl), values: mergedVals, lower: mergedLower });
        }
        for (const m of innerMerges) {
          expandedMerges.push({ left: m.left, right: m.right, top: baseOut + m.top - rep.area.startRow, bottom: baseOut + m.bottom - rep.area.startRow });
        }
      }
      r = rep.area.endRow;
      continue;
    }
    const outIdx = expandedRows.length;
    const tpl = rowByIdx.get(r);
    expandedRows.push({ rowStyle: layout.styles[tpl?.styleIndex ?? 0] ?? {}, cellsByCol: toMap(tpl), values, lower: topLower });
    const delta = outIdx - r;
    for (const m of layout.merges) {
      if (m.top === r && !repeatingSet.has(r)) {
        expandedMerges.push({ left: m.left, right: m.right, top: m.top + delta, bottom: m.bottom + delta });
      }
    }
  }

  const resolvedRows = expandedRows.map(er => {
    const texts = new Map<number, string>();
    const effStyles = new Map<number, MxlStyle>();
    let nonEmpty = false;
    let hadPlaceholder = false;
    for (const [col, cell] of er.cellsByCol.entries()) {
      const eff = mergeStyles(er.rowStyle, layout.styles[cell.styleIndex]);
      effStyles.set(col, eff);
      const { text: txt, strippedPlaceholder } = resolveCellText(cell, eff, er.values, er.lower);
      if (strippedPlaceholder) hadPlaceholder = true;
      if (txt.trim().length > 0) { texts.set(col, txt); nonEmpty = true; }
      if (hasBorder(eff)) nonEmpty = true;
    }
    return { er, texts, effStyles, nonEmpty, hadPlaceholder };
  });

  let rowLimit = resolvedRows.length;
  if (opts.trimTrailingEmpty !== false) {
    let lastUsed = -1;
    for (let r = 0; r < resolvedRows.length; r++) if (resolvedRows[r]!.nonEmpty) lastUsed = r;
    for (const m of expandedMerges) {
      if (m.top <= lastUsed && m.bottom > lastUsed && resolvedRows[m.top]?.nonEmpty) {
        lastUsed = Math.min(resolvedRows.length - 1, m.bottom);
      }
    }
    rowLimit = lastUsed + 1;
  }
  if (rowLimit === 0) return `<table class="mxl-table">${colgroup}<tbody></tbody></table>`;

  const mergeByOrigin = new Map<string, { colspan: number; rowspan: number }>();
  const covered = new Set<string>();
  for (const m of expandedMerges) {
    if (m.top < 0 || m.top >= rowLimit || m.left < 0 || m.left >= colCount) continue;
    const right = Math.min(colCount - 1, Math.max(m.left, m.right));
    const bottom = Math.min(rowLimit - 1, Math.max(m.top, m.bottom));
    mergeByOrigin.set(`${m.top}:${m.left}`, { colspan: right - m.left + 1, rowspan: bottom - m.top + 1 });
    for (let rr = m.top; rr <= bottom; rr++) {
      for (let cc = m.left; cc <= right; cc++) if (rr !== m.top || cc !== m.left) covered.add(`${rr}:${cc}`);
    }
  }

  const defaultFontIdx = layout.styles[0]?.fontIndex;
  const trs: string[] = [];
  for (let r = 0; r < rowLimit; r++) {
    const { er, texts, effStyles, nonEmpty, hadPlaceholder } = resolvedRows[r]!;
    if (hadPlaceholder && !nonEmpty) {
      let spansRow = false;
      for (let c = 0; c < colCount; c++) {
        const k = `${r}:${c}`;
        if (covered.has(k) || (mergeByOrigin.get(k)?.rowspan ?? 1) > 1) { spansRow = true; break; }
      }
      if (!spansRow) continue;
    }

    const tds: string[] = [];
    for (let c = 0; c < colCount; ) {
      const key = `${r}:${c}`;
      if (covered.has(key)) { c++; continue; }
      const explicit = mergeByOrigin.get(key);
      let colspan = explicit?.colspan ?? 1;
      const rowspan = explicit?.rowspan ?? 1;
      const eff = effStyles.get(c) ?? er.rowStyle;
      const text = texts.get(c) ?? "";
      const hasText = text.length > 0;

      if (!explicit && hasText && eff.hAlign !== "right" && eff.hAlign !== "center") {
        while (c + colspan < colCount) {
          const nc = c + colspan;
          if (covered.has(`${r}:${nc}`) || mergeByOrigin.has(`${r}:${nc}`) || texts.has(nc) || hasBorder(effStyles.get(nc) ?? er.rowStyle)) break;
          colspan++;
        }
      } else if (!explicit && !hasText) {
        const sig = borderSig(eff);
        while (c + colspan < colCount) {
          const nc = c + colspan;
          if (covered.has(`${r}:${nc}`) || mergeByOrigin.has(`${r}:${nc}`) || texts.has(nc) || borderSig(effStyles.get(nc) ?? er.rowStyle) !== sig) break;
          colspan++;
        }
      }

      const attrs: string[] = [];
      if (!hasText && !hasBorder(eff)) attrs.push('class="mxl-e"');
      if (colspan > 1) attrs.push(`colspan="${colspan}"`);
      if (rowspan > 1) attrs.push(`rowspan="${rowspan}"`);
      const css = buildCellCss(eff, layout.fonts, defaultFontIdx, text);
      if (css) attrs.push(`style="${css}"`);
      tds.push(`<td${attrs.length ? " " + attrs.join(" ") : ""}>${hasText ? escapeHtml(text).replace(/\r?\n/g, "<br/>") : ""}</td>`);
      c += colspan;
    }

    const isSigRow = [...texts.values()].some(t => SIG_ROW_RE.test(t));
    const trClass = isSigRow ? ' class="mxl-sig-row"' : "";
    trs.push(`<tr${trClass} style="page-break-inside:avoid;break-inside:avoid;">${tds.join("")}</tr>`);
  }
  return `<table class="mxl-table">${colgroup}<tbody>${trs.join("")}</tbody></table>`;
}
