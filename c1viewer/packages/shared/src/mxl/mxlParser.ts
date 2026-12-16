import type {
  MxlArea, MxlBorderLine, MxlCell, MxlDrawing, MxlFillType, MxlFont,
  MxlHAlign, MxlLayout, MxlMerge, MxlPageSetup, MxlPicture, MxlRow, MxlStyle, MxlVAlign,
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

/**
 * Document line table (`{count, ref, {4,0,{0},type,width,…}, 0, …}`): border values in styles are
 * indices into it. Line type 1 is the ordinary thin solid line; 0 is "no line".
 */
type LineTable = Array<MxlBorderLine | null> | null;
const LINE_TYPE_MAP: Record<number, MxlBorderLine | null> = {
  0: null, 1: "solid", 2: "dotted", 3: "dashed", 4: "dashed", 5: "double", 6: "dotted", 7: "dashed",
};

function decodeLineTable(node: BraceNode | undefined): LineTable {
  if (!Array.isArray(node) || toInt(node[0], 0) <= 0) return null;
  const out: Array<MxlBorderLine | null> = [];
  for (const item of node.slice(1)) {
    if (!Array.isArray(item) || item.length < 5) continue;
    const type = toInt(item[3], 1);
    const width = toInt(item[4], 1);
    const base = Object.prototype.hasOwnProperty.call(LINE_TYPE_MAP, type) ? LINE_TYPE_MAP[type]! : "solid";
    out.push(base === "solid" && width >= 2 ? "thick" : base);
  }
  return out.length ? out : null;
}

function decodeBorder(raw: string | undefined, lines: LineTable): MxlBorderLine | undefined {
  if (!raw) return undefined;
  const code = Number.parseInt(raw, 10);
  if (!Number.isFinite(code) || code < 0) return undefined;
  if (lines) {
    const line = lines[code];
    return line === undefined ? "solid" : (line ?? undefined);
  }
  return BORDER_MAP[code] ?? "solid";
}

function decodeHAlign(raw: string | undefined): MxlHAlign | undefined {
  if (!raw) return undefined;
  const code = Number.parseInt(raw, 10);
  if (code === 6) return "center";
  if (code === 1 || code === 2) return "right";
  if (code === 3 || code === 4) return "justify";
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

function decodeStyleTuple(tuple: BraceNode | undefined, lines: LineTable = null): MxlStyle {
  if (!Array.isArray(tuple) || tuple.length === 0) return {};
  let mask = 0n;
  try { mask = BigInt(typeof tuple[0] === "string" ? tuple[0] : "0"); } catch { return {}; }

  const st: MxlStyle = {};
  let vi = 1;
  for (let bit = 0; bit < 64 && vi < tuple.length; bit++) {
    if (((mask >> BigInt(bit)) & 1n) === 0n) continue;
    const raw = tuple[vi++];
    const val = typeof raw === "string" ? raw : undefined;
    if (bit === 0 && val !== undefined) st.fontIndex = toInt(val, 0);
    else if (bit === 1) st.borderLeft = decodeBorder(val, lines);
    else if (bit === 2) st.borderTop = decodeBorder(val, lines);
    else if (bit === 3) st.borderRight = decodeBorder(val, lines);
    else if (bit === 4) st.borderBottom = decodeBorder(val, lines);
    else if (bit === 6 && val !== undefined) st.height = toInt(val, 0);
    else if (bit === 7 && val !== undefined) st.width = toInt(val, 0);
    else if (bit === 8) st.hAlign = decodeHAlign(val);
    else if (bit === 9) st.vAlign = decodeVAlign(val);
    else if (bit === 14) st.wrap = toInt(val, 0) === 3;
    else if (bit === 15) st.fillType = decodeFillType(val);
    else if (bit === 24 && val !== undefined) st.formatIndex = toInt(val, 0);
  }
  for (const k of ["borderLeft", "borderTop", "borderRight", "borderBottom"] as const) {
    if (st[k] === undefined) delete st[k];
  }
  return st;
}

const isSafeName = (name: string): boolean =>
  name.length > 0 && name !== "__proto__" && name !== "constructor" && name !== "prototype";

const isCountedBlock = (n: BraceNode | undefined, itemMinLen: number): boolean => {
  if (!Array.isArray(n) || n.length === 0 || typeof n[0] !== "string" || !/^\d+$/.test(n[0])) return false;
  const count = toInt(n[0], -1);
  if (count !== n.length - 1) return false;
  return n.slice(1).every(x => Array.isArray(x) && x.length >= itemMinLen);
};

const isAreaBlock = (n: BraceNode | undefined): boolean => {
  if (!Array.isArray(n) || typeof n[0] !== "string") return false;
  const count = toInt(n[0], -1);
  return count >= 0 && n.length === 1 + count * 2;
};

const isFontTuple = (n: BraceNode | undefined): boolean =>
  Array.isArray(n) && n.length >= 17 && n[0] === "7" && typeof n[16] === "string" && n[16].length > 0;

function isStyleTable(parsed: BraceNode[], idx: number): boolean {
  const count = toInt(parsed[idx], -1);
  if (count < 0 || typeof parsed[idx] !== "string") return false;
  for (let s = 1; s <= count; s++) {
    const t = parsed[idx + s];
    if (!Array.isArray(t) || typeof t[0] !== "string" || !/^\d+$/.test(t[0])) return false;
  }
  const fontCount = toInt(parsed[idx + 1 + count], -1);
  return fontCount === 0 || (fontCount > 0 && isFontTuple(parsed[idx + 2 + count]));
}

/** Printer parameters `{{0,N,key,{type,value},…}}`: keys 6..9 are left/top/right/bottom margins in 1/100 mm. */
function decodePageSetup(node: BraceNode | undefined): MxlPageSetup | undefined {
  const inner = Array.isArray(node) && Array.isArray(node[0]) ? node[0] : undefined;
  if (!inner || inner.length < 4) return undefined;
  const vals = new Map<number, string>();
  for (let i = 2; i + 1 < inner.length; i += 2) {
    const key = toInt(inner[i], -1);
    const v = inner[i + 1];
    if (key >= 0 && Array.isArray(v) && typeof v[1] === "string") vals.set(key, v[1]);
  }
  if (!vals.size) return undefined;
  const mm = (k: number, fb: number) => {
    const v = Number(vals.get(k));
    return Number.isFinite(v) && v >= 0 && v <= 10_000 ? v / 100 : fb;
  };
  const scale = Number(vals.get(2));
  return {
    landscape: vals.get(1) === "2",
    scalePercent: Number.isFinite(scale) && scale > 0 && scale <= 400 ? scale : 100,
    marginLeftMm: mm(6, 10),
    marginTopMm: mm(7, 10),
    marginRightMm: mm(8, 10),
    marginBottomMm: mm(9, 10),
  };
}

function sniffImage(bytes: Uint8Array): { mime: MxlPicture["mime"]; w?: number; h?: number } | null {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const w = (bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!;
    const h = (bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!;
    return { mime: "image/png", w, h };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1]!;
      const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: "image/jpeg", h: (bytes[i + 5]! << 8) | bytes[i + 6]!, w: (bytes[i + 7]! << 8) | bytes[i + 8]! };
      }
      i += 2 + len;
    }
    return { mime: "image/jpeg" };
  }
  if (bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { mime: "image/gif", w: bytes[6]! | (bytes[7]! << 8), h: bytes[8]! | (bytes[9]! << 8) };
  }
  if (bytes.length > 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const w = bytes[18]! | (bytes[19]! << 8) | (bytes[20]! << 16) | (bytes[21]! << 24);
    const h = bytes[22]! | (bytes[23]! << 8) | (bytes[24]! << 16) | (bytes[25]! << 24);
    return { mime: "image/bmp", w, h: Math.abs(h) };
  }
  return null;
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(0);
}

/** Picture node `{4,3,{0},"",-1,-1,0,{"#base64:…", "…"},0,""}`. */
function decodePicture(node: BraceNode | undefined): MxlPicture | null {
  if (!Array.isArray(node)) return null;
  const isHolder = (x: BraceNode): x is BraceNode[] =>
    Array.isArray(x) && typeof x[0] === "string" && x[0].startsWith("#base64:");
  let holder: BraceNode[] | undefined;
  for (const x of node) {
    if (isHolder(x)) { holder = x; break; }
    if (Array.isArray(x)) { const inner = x.find(isHolder); if (inner && isHolder(inner)) { holder = inner; break; } }
  }
  if (!holder) return null;
  const b64 = holder.filter((x): x is string => typeof x === "string").join("").replace(/^#base64:/, "").replace(/[^A-Za-z0-9+/=]/g, "");
  if (!b64) return null;
  const head = base64ToBytes(b64.slice(0, 4096 - (4096 % 4)));
  const kind = sniffImage(head);
  if (!kind) return null;
  const pic: MxlPicture = { mime: kind.mime, base64: b64 };
  if (kind.w && kind.h && kind.w > 0 && kind.h > 0) { pic.widthPx = kind.w; pic.heightPx = kind.h; }
  return pic;
}

/** Drawing `{{0,style},5,col1,row1,dx1,dy1,col2,row2,dx2,dy2,picture(1-based),…}` (5 = picture). */
function decodeDrawing(node: BraceNode[]): MxlDrawing | null {
  if (node.length < 11 || toInt(node[1], -1) !== 5) return null;
  const n = (i: number) => toInt(node[i], 0);
  return {
    left: n(2), top: n(3), leftOffset: n(4), topOffset: n(5),
    right: n(6), bottom: n(7), rightOffset: n(8), bottomOffset: n(9),
    pictureIndex: n(10) - 1,
    sizeMode: n(12),
  };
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
  const declaredRowCount = toInt(parsed[colIdx + 1], 0);

  // Drawings (pictures anchored to cells) sit between the column block and the merge list:
  // colBlock, rowCount, 0, 0, <flag>, <drawingCount>, drawing×N, 0, 0, 0, 0, merges
  const rawDrawings: BraceNode[][] = [];
  const drawCount = toInt(parsed[colIdx + 5], 0);
  let mergeIdx = colIdx + 10;
  if (drawCount > 0 && drawCount < 1000 && Array.isArray(parsed[colIdx + 6])) {
    for (let d = 0; d < drawCount; d++) {
      const node = parsed[colIdx + 6 + d];
      if (Array.isArray(node)) rawDrawings.push(node);
    }
    mergeIdx = colIdx + 6 + drawCount + 4;
  }
  if (!isCountedBlock(parsed[mergeIdx], 1)) {
    const found = parsed.findIndex((n, idx) => idx > colIdx && isCountedBlock(n, 1) && isAreaBlock(parsed[idx + 3]));
    if (found >= 0) mergeIdx = found;
  }

  const merges: MxlMerge[] = [];
  const mergeBlock = parsed[mergeIdx];
  if (Array.isArray(mergeBlock)) {
    const mergeCount = toInt(mergeBlock[0], 0);
    for (let m = 1; m <= mergeCount && m < mergeBlock.length; m++) {
      const t = mergeBlock[m];
      if (Array.isArray(t) && t.length >= 4) {
        merges.push({ left: toInt(t[0]), top: toInt(t[1]), right: toInt(t[2]), bottom: toInt(t[3]) });
      }
    }
  }

  const areaIdx = mergeIdx + 3;
  const areas: MxlArea[] = [];
  const namedDrawingRefs: Array<[string, number]> = [];
  const areaBlock = parsed[areaIdx];
  if (Array.isArray(areaBlock)) {
    const areaCount = toInt(areaBlock[0], 0);
    for (let a = 0; a < areaCount; a++) {
      const nameNode = areaBlock[1 + a * 2];
      const descNode = areaBlock[2 + a * 2];
      if (typeof nameNode === "string" && Array.isArray(descNode) && descNode[0] === "2" && typeof descNode[1] === "string") {
        namedDrawingRefs.push([nameNode, toInt(descNode[1], 0) - 1]);
        continue;
      }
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

  const page = decodePageSetup(parsed[areaIdx + 2]);

  let styleCountIdx = areaIdx + 14;
  if (!isStyleTable(parsed, styleCountIdx)) {
    const fontAt = parsed.findIndex((n, idx) => idx > areaIdx && isFontTuple(n));
    if (fontAt > 0) {
      let k = fontAt - 2; // fontAt-1 is the font count
      while (k > areaIdx && Array.isArray(parsed[k])) k--;
      styleCountIdx = k;
    }
  }
  const styleCount = toInt(parsed[styleCountIdx], 0);
  const lineTypes = decodeLineTable(parsed[5]);
  const styles: MxlStyle[] = [decodeStyleTuple(parsed[4], lineTypes)];
  for (let s = 1; s <= styleCount && styleCountIdx + s < parsed.length; s++) {
    styles.push(decodeStyleTuple(parsed[styleCountIdx + s], lineTypes));
  }

  const fontCountIdx = styleCountIdx + 1 + styleCount;
  const fontCount = toInt(parsed[fontCountIdx], 0);
  const fonts: MxlFont[] = [];
  for (let f = 1; f <= fontCount && fontCountIdx + f < parsed.length; f++) {
    fonts.push(decodeFontTuple(parsed[fontCountIdx + f]));
  }

  // After fonts: formatCount, format×N, 0, 0, colorCount, color×N, pictureCount, picture×N
  const formats: string[] = [];
  const pictures: MxlPicture[] = [];
  let tail = fontCountIdx + 1 + fontCount;
  const formatCount = toInt(parsed[tail], 0);
  if (formatCount >= 0 && formatCount < 1000) {
    for (let f = 1; f <= formatCount; f++) {
      const langs = decodeLocalizedStrings(parsed[tail + f]);
      formats.push(langs.get("#") ?? langs.get("") ?? langs.get("ka") ?? langs.get("ru") ?? "");
    }
    tail += 1 + formatCount + 2;
    const colorCount = toInt(parsed[tail], 0);
    if (colorCount >= 0 && colorCount < 1000) {
      tail += 1 + colorCount;
      const pictureCount = toInt(parsed[tail], 0);
      for (let p = 1; p <= pictureCount && p < 1000; p++) {
        const pic = decodePicture(parsed[tail + p]);
        if (pic) pictures.push(pic);
        else pictures.push({ mime: "image/png", base64: "" });
      }
    }
  }
  const drawings: MxlDrawing[] = [];
  const namedDrawings: Record<string, number> = {};
  rawDrawings.forEach((d, rawIdx) => {
    const dr = decodeDrawing(d);
    if (!dr || dr.pictureIndex < 0 || dr.pictureIndex >= pictures.length || !pictures[dr.pictureIndex]!.base64) return;
    for (const [name, ref] of namedDrawingRefs) if (ref === rawIdx && isSafeName(name)) namedDrawings[name] = drawings.length;
    drawings.push(dr);
  });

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
        const paramName = (langs.get("") ?? langs.get("#") ?? langs.get("ka") ?? langs.get("ru") ?? "").trim();
        addParam(paramName);
        return { col: rc.col, styleIndex: rc.styleIndex, text: "", paramName: paramName || undefined };
      }
      if (fillType === "template") {
        const tpl = langs.get("ka") ?? langs.get("#") ?? langs.get("ru") ?? langs.get("") ?? "";
        for (const m of tpl.matchAll(/\[([^\[\]]+)\]/g)) if (m[1]) addParam(m[1]);
        return { col: rc.col, styleIndex: rc.styleIndex, text: tpl };
      }
      const emptyVal = langs.get("");
      if (emptyVal !== undefined && !langs.has("ka") && !langs.has("ru") && IDENTIFIER_RE.test(emptyVal.trim())) {
        const paramName = emptyVal.trim();
        addParam(paramName);
        return { col: rc.col, styleIndex: rc.styleIndex, text: "", paramName };
      }
      return { col: rc.col, styleIndex: rc.styleIndex, text: langs.get("ka") ?? langs.get("#") ?? langs.get("ru") ?? emptyVal ?? "" };
    });
    const height = styles[raw.styleIndex]?.height;
    return height && height > 0
      ? { index: raw.index, styleIndex: raw.styleIndex, cells, height }
      : { index: raw.index, styleIndex: raw.styleIndex, cells };
  });

  const layout: MxlLayout = { columnCount, columnWidths, rows, merges, areas, styles, fonts, parameters };
  if (formats.length) layout.formats = formats;
  if (pictures.some(p => p.base64)) layout.pictures = pictures;
  if (drawings.length) layout.drawings = drawings;
  if (Object.keys(namedDrawings).length) layout.namedDrawings = namedDrawings;
  if (page) layout.page = page;
  if (declaredRowCount > 0) layout.declaredRowCount = declaredRowCount;
  return layout;
}
