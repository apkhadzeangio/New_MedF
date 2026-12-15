import type {
  MxlArea, MxlBorderLine, MxlCell, MxlFillType, MxlFont,
  MxlHAlign, MxlLayout, MxlMerge, MxlRow, MxlStyle, MxlVAlign,
} from "../print/printTypes.ts";

type BraceNode = string | BraceNode[];
const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";
const IDENTIFIER_RE = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;
const BORDER_MAP: Record<number, MxlBorderLine> = {
  0: "solid", 1: "dotted", 2: "dashed", 3: "double", 4: "thick",
};

function toInt(val: BraceNode | undefined, fallback = 0): number {
  if (typeof val !== "string" || val === "") return fallback;
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** Iterative stack-based parser for 1C brace-delimited trees (`{a,b,"c",{d}}`). */
export function parseBraceTree(src: string): BraceNode {
  let i = 0;
  const len = src.length;
  const stack: BraceNode[][] = [];
  let root: BraceNode | undefined;

  const skipWs = () => {
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff) i++;
      else break;
    }
  };
  const push = (node: BraceNode) => {
    if (stack.length > 0) stack[stack.length - 1]!.push(node);
    else root = node;
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;
    const ch = src[i]!;
    if (ch === "{") {
      i++;
      const arr: BraceNode[] = [];
      push(arr);
      stack.push(arr);
    } else if (ch === "}") {
      i++;
      stack.pop();
      if (stack.length === 0) break;
    } else if (ch === ",") {
      i++;
      skipWs();
      if (i < len && (src[i] === "," || src[i] === "}")) push("");
    } else if (ch === '"') {
      i++;
      let out = "";
      while (i < len) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') { out += '"'; i += 2; continue; }
          i++;
          break;
        }
        out += src[i++];
      }
      push(out);
    } else {
      const start = i;
      while (i < len && src[i] !== "," && src[i] !== "}" && src[i] !== "\r" && src[i] !== "\n") i++;
      push(src.slice(start, i).trim());
    }
  }
  return root ?? [];
}

function decodeBorder(raw: string | undefined): MxlBorderLine | undefined {
  if (!raw) return undefined;
  const code = Number.parseInt(raw, 10);
  return Number.isFinite(code) && code >= 0 ? (BORDER_MAP[code] ?? "solid") : undefined;
}

function decodeHAlign(raw: string | undefined): MxlHAlign | undefined {
  if (!raw) return undefined;
  const code = Number.parseInt(raw, 10);
  if (code === 6) return "center";
  if (code === 1 || code === 2) return "right";
  if (code === 4) return "justify";
  return "left";
}

function decodeVAlign(raw: string | undefined): MxlVAlign | undefined {
  if (!raw) return undefined;
  const code = Number.parseInt(raw, 10);
  return code === 24 ? "middle" : code === 8 ? "bottom" : "top";
}

function decodeFillType(raw: string | undefined): MxlFillType | undefined {
  if (!raw) return undefined;
  const code = Number.parseInt(raw, 10);
  return code === 1 ? "parameter" : code === 2 ? "template" : "text";
}

function decodeStyleTuple(tuple: BraceNode | undefined): MxlStyle {
  if (!Array.isArray(tuple) || tuple.length === 0) return {};
  let mask = 0n;
  try { mask = BigInt(typeof tuple[0] === "string" ? tuple[0] : "0"); } catch { return {}; }

  const st: MxlStyle = {};
  let vi = 1;
  for (let bit = 0; bit < 48 && vi < tuple.length; bit++) {
    if (((mask >> BigInt(bit)) & 1n) === 0n) continue;
    const raw = tuple[vi++];
    const val = typeof raw === "string" ? raw : undefined;
    if (bit === 0 && val !== undefined) st.fontIndex = toInt(val, 0);
    else if (bit === 1) st.borderLeft = decodeBorder(val);
    else if (bit === 2) st.borderTop = decodeBorder(val);
    else if (bit === 3) st.borderRight = decodeBorder(val);
    else if (bit === 4) st.borderBottom = decodeBorder(val);
    else if (bit === 6 && val !== undefined) st.height = toInt(val, 0);
    else if (bit === 7 && val !== undefined) st.width = toInt(val, 0);
    else if (bit === 8) st.hAlign = decodeHAlign(val);
    else if (bit === 9) st.vAlign = decodeVAlign(val);
    else if (bit === 14) st.wrap = toInt(val, 0) === 3;
    else if (bit === 15) st.fillType = decodeFillType(val);
  }
  return st;
}

function decodeFontTuple(tuple: BraceNode | undefined): MxlFont {
  if (!Array.isArray(tuple)) {
    return { name: "Sylfaen", sizePt: 10, bold: false, italic: false, underline: false };
  }
  const rawSize = Number(tuple[3] ?? 100);
  const sizePt = Number.isFinite(rawSize) && rawSize !== 0 ? Math.round(Math.abs(rawSize) / 10) : 10;
  return {
    name: typeof tuple[16] === "string" && tuple[16] ? tuple[16] : "Sylfaen",
    sizePt,
    bold: Number(tuple[7] ?? 400) >= 700,
    italic: Number(tuple[8] ?? 0) !== 0,
    underline: Number(tuple[9] ?? 0) !== 0,
  };
}

function decodeLocalizedStrings(node: BraceNode | undefined): Map<string, string> {
  const langs = new Map<string, string>();
  if (!Array.isArray(node)) return langs;
  for (let i = 2; i < node.length; i++) {
    const pair = node[i];
    if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") {
      langs.set(pair[0].toLowerCase(), pair[1]);
    }
  }
  return langs;
}

function decodeTextSource(input: Uint8Array | string): string {
  if (typeof input === "string") {
    const idx = input.indexOf("{");
    return idx >= 0 ? input.slice(idx) : input;
  }
  const start = input.indexOf(0x7b);
  return new TextDecoder("utf-8").decode(start >= 0 ? input.subarray(start) : input);
}

/**
 * Parses a 1C MOXCEL spreadsheet layout (`{8,1,8,...}` / `{8,1,9,...}`) into `MxlLayout`.
 * Browser-safe and Node-safe.
 */
export function parseMxl(input: Uint8Array | string): MxlLayout {
  const parsed = parseBraceTree(decodeTextSource(input).replace(/^\uFEFF/, "").trim());
  if (!Array.isArray(parsed) || parsed.length < 20 || parsed[0] !== "8" || parsed[1] !== "1") {
    throw new Error("Invalid MOXCEL payload: expected {8,1,...} root structure");
  }

  const defaultStyle = decodeStyleTuple(parsed[4]);
  const rawRows: Array<{
    index: number;
    styleIndex: number;
    cells: Array<{ col: number; styleIndex: number; locNode: BraceNode | undefined }>;
  }> = [];

  let pos = 15;
  const storedRowCount = toInt(parsed[pos++], 0);
  for (let r = 0; r < storedRowCount && pos < parsed.length; r++) {
    const rowIndex = toInt(parsed[pos++], r);
    const rowStyleIdx = toInt(parsed[pos++], 0);
    const cellCount = toInt(parsed[pos++], 0);
    const cells: (typeof rawRows)[number]["cells"] = [];
    for (let c = 0; c < cellCount && pos + 1 < parsed.length; c++) {
      const col = toInt(parsed[pos++], 0);
      const cellTuple = parsed[pos++];
      if (Array.isArray(cellTuple)) {
        cells.push({
          col,
          styleIndex: toInt(cellTuple[1], 0),
          locNode: cellTuple.length > 2 ? cellTuple[2] : undefined,
        });
      }
    }
    rawRows.push({ index: rowIndex, styleIndex: rowStyleIdx, cells });
  }

  let colIdx = pos;
  const isColBlock = (n: BraceNode | undefined) =>
    Array.isArray(n) && n.length >= 4 && n[2] === EMPTY_GUID;
  if (!isColBlock(parsed[colIdx])) {
    const found = parsed.findIndex((n, idx) => idx >= 15 && isColBlock(n));
    if (found >= 0) colIdx = found;
  }

  const colBlock = Array.isArray(parsed[colIdx]) ? (parsed[colIdx] as BraceNode[]) : [];
  const columnCount = Math.max(1, toInt(colBlock[0], 57));

  const merges: MxlMerge[] = [];
  const mergeBlock = parsed[colIdx + 10];
  if (Array.isArray(mergeBlock)) {
    const mergeCount = toInt(mergeBlock[0], 0);
    for (let m = 1; m <= mergeCount && m < mergeBlock.length; m++) {
      const t = mergeBlock[m];
      if (Array.isArray(t) && t.length >= 4) {
        merges.push({ left: toInt(t[0]), top: toInt(t[1]), right: toInt(t[2]), bottom: toInt(t[3]) });
      }
    }
  }

  const areas: MxlArea[] = [];
  const areaBlock = parsed[colIdx + 13];
  if (Array.isArray(areaBlock)) {
    const areaCount = toInt(areaBlock[0], 0);
    for (let a = 0; a < areaCount; a++) {
      const nameNode = areaBlock[1 + a * 2];
      const descNode = areaBlock[2 + a * 2];
      const rect = Array.isArray(descNode) ? descNode[1] : undefined;
      if (typeof nameNode === "string" && Array.isArray(rect) && rect.length >= 5) {
        areas.push({
          name: nameNode,
          startCol: toInt(rect[1], -1),
          startRow: toInt(rect[2], 0),
          endCol: toInt(rect[3], -1),
          endRow: toInt(rect[4], 0),
        });
      }
    }
  }

  const styleCountIdx = colIdx + 27;
  const styleCount = toInt(parsed[styleCountIdx], 0);
  const styles: MxlStyle[] = [defaultStyle];
  for (let s = 1; s <= styleCount && styleCountIdx + s < parsed.length; s++) {
    styles.push(decodeStyleTuple(parsed[styleCountIdx + s]));
  }

  const fontCountIdx = styleCountIdx + 1 + styleCount;
  const fontCount = toInt(parsed[fontCountIdx], 0);
  const fonts: MxlFont[] = [];
  for (let f = 1; f <= fontCount && fontCountIdx + f < parsed.length; f++) {
    fonts.push(decodeFontTuple(parsed[fontCountIdx + f]));
  }

  const defaultColW = defaultStyle.width && defaultStyle.width > 0 ? defaultStyle.width : 14;
  const columnWidths = new Array<number>(columnCount).fill(defaultColW);
  const colStylePairs = toInt(colBlock[3], 0);
  for (let p = 0; p < colStylePairs; p++) {
    const cNum = toInt(colBlock[4 + p * 2], -1);
    const w = styles[toInt(colBlock[5 + p * 2], 0)]?.width;
    if (cNum >= 0 && cNum < columnCount && w && w > 0) columnWidths[cNum] = w;
  }

  const parameters: string[] = [];
  const paramSet = new Set<string>();
  const addParam = (name: string) => {
    const clean = name.trim();
    if (clean && !paramSet.has(clean)) { paramSet.add(clean); parameters.push(clean); }
  };

  const rows: MxlRow[] = rawRows.map(raw => {
    const cells: MxlCell[] = raw.cells.map(rc => {
      const fillType = styles[rc.styleIndex]?.fillType ?? "text";
      const langs = decodeLocalizedStrings(rc.locNode);
      if (fillType === "parameter") {
        const paramName = (langs.get("") ?? langs.get("ka") ?? langs.get("ru") ?? "").trim();
        addParam(paramName);
        return { col: rc.col, styleIndex: rc.styleIndex, text: "", paramName: paramName || undefined };
      }
      if (fillType === "template") {
        const tpl = langs.get("ka") ?? langs.get("ru") ?? langs.get("") ?? "";
        for (const m of tpl.matchAll(/\[([^\[\]]+)\]/g)) if (m[1]) addParam(m[1]);
        return { col: rc.col, styleIndex: rc.styleIndex, text: tpl };
      }
      const emptyVal = langs.get("");
      if (emptyVal !== undefined && !langs.has("ka") && !langs.has("ru") && IDENTIFIER_RE.test(emptyVal.trim())) {
        const paramName = emptyVal.trim();
        addParam(paramName);
        return { col: rc.col, styleIndex: rc.styleIndex, text: "", paramName };
      }
      return { col: rc.col, styleIndex: rc.styleIndex, text: langs.get("ka") ?? langs.get("ru") ?? emptyVal ?? "" };
    });
    return { index: raw.index, styleIndex: raw.styleIndex, cells };
  });

  return { columnCount, columnWidths, rows, merges, areas, styles, fonts, parameters };
}
