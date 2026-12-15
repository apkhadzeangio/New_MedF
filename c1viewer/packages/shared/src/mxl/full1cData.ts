import type { MxlFieldValue, MxlFieldValues } from "../print/printTypes.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ENTITY_MAP: Record<string, string> = {
  lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00A0", amp: "&",
};

interface XmlNode { localName: string; attrs: Record<string, string>; children: XmlNode[]; text: string; }

const isSafeKey = (key: string): boolean => Boolean(key) && !UNSAFE_KEYS.has(key);

function decodeEntities(s: string): string {
  return s.replace(/&(lt|gt|quot|apos|nbsp|amp|#\d+|#x[0-9a-fA-F]+);/g, (f, e: string) => {
    if (Object.prototype.hasOwnProperty.call(ENTITY_MAP, e)) return ENTITY_MAP[e]!;
    const cp = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : f;
  });
}

function parseMiniXml(xml: string): XmlNode {
  const root: XmlNode = { localName: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^<>/"'=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    const [, cdata, closeTag, openTag, attrStr, selfClose, txt] = m;
    const parent = stack[stack.length - 1]!;
    if (cdata !== undefined) parent.text += cdata;
    else if (txt !== undefined) parent.text += decodeEntities(txt);
    else if (openTag !== undefined) {
      const localName = openTag.includes(":") ? openTag.slice(openTag.indexOf(":") + 1) : openTag;
      const attrs: Record<string, string> = Object.create(null);
      if (attrStr) {
        for (const am of attrStr.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
          if (isSafeKey(am[1]!)) attrs[am[1]!] = decodeEntities(am[2] ?? am[3] ?? "");
        }
      }
      const node: XmlNode = { localName, attrs, children: [], text: "" };
      parent.children.push(node);
      if (selfClose !== "/") stack.push(node);
    } else if (closeTag !== undefined) {
      const closeLocal = closeTag.includes(":") ? closeTag.slice(closeTag.indexOf(":") + 1) : closeTag;
      for (let i = stack.length - 1; i > 0; i--) if (stack[i]!.localName === closeLocal) { stack.length = i; break; }
    }
  }
  return root;
}

function cleanScalar(raw: string, xsiType: string): string | boolean | null {
  const trimmed = raw.replace(/\\\.br\\/gi, "\n").trim();
  if (!trimmed || GUID_RE.test(trimmed)) return null;
  if (/(?:^|:)boolean$/i.test(xsiType)) {
    const low = trimmed.toLowerCase();
    if (low === "true" || low === "false") return low === "true";
  }
  const dt = ISO_DT_RE.exec(trimmed);
  if (dt) {
    if (trimmed.startsWith("0001-01-01")) return null;
    const d = `${dt[3]}.${dt[2]}.${dt[1]}`;
    return `${dt[4]}:${dt[5]}` === "00:00" ? d : `${d} ${dt[4]}:${dt[5]}`;
  }
  return trimmed;
}

const toCellStr = (v: MxlFieldValue | null): string | null =>
  typeof v === "string" ? v : typeof v === "boolean" ? (v ? "☑" : "☐") : null;

function extractValue(valNode: XmlNode): MxlFieldValue | null {
  if (valNode.attrs["xsi:nil"] === "true" || valNode.attrs["nil"] === "true") return null;
  const rowNodes = valNode.children.filter(c => c.localName.toLowerCase() === "row");
  if (rowNodes.length > 0) {
    const cols = valNode.children
      .filter(c => c.localName.toLowerCase() === "column")
      .map((cn, i) => cn.children.find(c => c.localName.toLowerCase() === "name")?.text.trim() || `Col${i}`);
    const rows = rowNodes.map(rn => {
      const obj: Record<string, string> = {};
      rn.children.filter(c => c.localName === "Value").forEach((cv, i) => {
        const key = cols[i] ?? `Col${i}`;
        const s = toCellStr(extractValue(cv));
        if (s !== null && isSafeKey(key)) obj[key] = s;
      });
      return obj;
    }).filter(o => Object.keys(o).length > 0);
    return rows.length > 0 ? rows : null;
  }
  const pres = valNode.children.find(c => c.localName === "Presentation" || c.localName === "Description" || c.localName === "Name");
  if (pres) return cleanScalar(pres.text, "");

  const nested = valNode.children.filter(c => c.localName === "Value");
  if (nested.length > 0) {
    const rows = nested.map(item => {
      const obj: Record<string, string> = {};
      for (const p of item.children.filter(c => c.localName === "Property")) {
        const pv = p.children.find(c => c.localName === "Value");
        const key = (p.attrs.name ?? "").trim();
        const s = key && pv ? toCellStr(extractValue(pv)) : null;
        if (s !== null && isSafeKey(key)) obj[key] = s;
      }
      return obj;
    }).filter(o => Object.keys(o).length > 0);
    if (rows.length > 0) return rows;
  }
  return cleanScalar(valNode.text, valNode.attrs["xsi:type"] ?? valNode.attrs["type"] ?? "");
}

/** Extracts `<entry1C>` / `Full1CData` `<Property name="...">` fields from decoded 1C CDA XML. */
export function extractFull1CData(cdaXml: string): MxlFieldValues {
  const result: MxlFieldValues = {};
  if (!cdaXml) return result;
  const blocks = [...cdaXml.matchAll(/<(?:[\w.-]+:)?(entry1C|Full1CData)\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?\1>/gi)].map(m => m[0]);
  const walk = (node: XmlNode) => {
    if (node.localName === "Property" && node.attrs.name) {
      const key = node.attrs.name.trim();
      const valEl = node.children.find(c => c.localName === "Value");
      const extracted = valEl && isSafeKey(key) ? extractValue(valEl) : null;
      if (extracted !== null) result[key] = extracted;
      return;
    }
    for (const ch of node.children) walk(ch);
  };
  for (const src of blocks.length > 0 ? blocks : [cdaXml]) walk(parseMiniXml(src));
  return result;
}
