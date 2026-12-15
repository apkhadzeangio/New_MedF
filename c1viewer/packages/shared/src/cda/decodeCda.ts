import zlib from "node:zlib";

export type CdaWireFormat =
  | "empty"
  | "xdto-string"
  | "xdto-valuestorage"
  | "raw-xml"
  | "deflate"
  | "unknown";

export interface DecodedCdaXml {
  format: CdaWireFormat;
  rawBytes: number;
  xml: string;
}

export interface RenderedCdaHtml {
  title: string;
  html: string;
  plainTextSample: string;
  sectionCount: number;
  tableCount: number;
  hasGeorgian: boolean;
}

export interface CdaRenderOptions {
  warn?: (message: string) => void;
}

const warnedCyrillicSectionTitles = new Set<string>();

export function resetWarnedCdaSectionTitles(): void {
  warnedCyrillicSectionTitles.clear();
}

interface XmlNode {
  type: "element" | "text";
  name?: string;
  localName?: string;
  attrs?: Record<string, string>;
  children?: XmlNode[];
  text?: string;
}

export function decodeXmlEntities(input: string): string {
  return input.replace(
    /&(lt|gt|quot|apos|nbsp|amp|#\d+|#x[0-9a-fA-F]+);/g,
    (full, ent: string) => {
      switch (ent) {
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        case "nbsp":
          return "\u00A0";
        case "amp":
          return "&";
        default:
          if (ent.startsWith("#x") || ent.startsWith("#X")) {
            const cp = Number.parseInt(ent.slice(2), 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
          }
          if (ent.startsWith("#")) {
            const cp = Number.parseInt(ent.slice(1), 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
          }
          return full;
      }
    }
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Decodes 1C:Медицина OData Base64 CDA body (`Catalog_CDAДокументы.ТелоДокумента_Base64Data`
 * or legacy `Document_МедицинскийДокумент.ТелоМедицинскогоДокумента_удалить_Base64Data`)
 * into unwrapped HL7 CDA / ClinicalDocument1C XML string.
 */
export function decode1cCdaBody(base64Data: string | null | undefined): DecodedCdaXml {
  if (!base64Data || base64Data.trim().length === 0) {
    return { format: "empty", rawBytes: 0, xml: "" };
  }

  const buf = Buffer.from(base64Data, "base64");
  const utf8 = buf.toString("utf8").replace(/^\uFEFF/, "").trim();

  // 1. Primary 1C 8.3.7 OData format (ТелоДокумента_Type = "application/xml+xdto"):
  // <String xmlns="http://www.w3.org/2001/XMLSchema" ...>&lt;ClinicalDocument1C ...&gt;</String>
  const xdtoStringMatch = utf8.match(
    /^<(?:[\w.-]+:)?String\b[^>]*>([\s\S]*)<\/(?:[\w.-]+:)?String>$/
  );
  if (xdtoStringMatch) {
    const xml = decodeXmlEntities(xdtoStringMatch[1]).replace(/^\uFEFF/, "").trim();
    return { format: "xdto-string", rawBytes: buf.length, xml };
  }

  // 2. XDTO <ValueStorage> nested base64 wrapper
  const vsMatch = utf8.match(
    /^<(?:[\w.-]+:)?ValueStorage\b[^>]*>([\s\S]*)<\/(?:[\w.-]+:)?ValueStorage>$/
  );
  if (vsMatch) {
    const nested = decode1cCdaBody(vsMatch[1].trim());
    return {
      format: nested.format === "empty" ? "empty" : "xdto-valuestorage",
      rawBytes: buf.length,
      xml: nested.xml,
    };
  }

  // 3. Direct unwrapped XML
  if (
    utf8.startsWith("<?xml") ||
    utf8.startsWith("<ClinicalDocument") ||
    utf8.startsWith("<n1:ClinicalDocument")
  ) {
    return { format: "raw-xml", rawBytes: buf.length, xml: utf8 };
  }

  // 4. Fallback: binary 1C ValueStorage with deflate stream at standard header offsets
  for (const offset of [0, 2, 4, 8, 12, 16, 20, 24]) {
    if (offset >= buf.length) continue;
    const slice = buf.subarray(offset);
    for (const inflate of [zlib.inflateRawSync, zlib.inflateSync]) {
      try {
        const inflated = inflate(slice).toString("utf8").replace(/^\uFEFF/, "").trim();
        if (
          inflated.includes("ClinicalDocument") ||
          inflated.startsWith("<?xml")
        ) {
          return { format: "deflate", rawBytes: buf.length, xml: inflated };
        }
      } catch {
        // try next offset/method
      }
    }
  }

  return { format: "unknown", rawBytes: buf.length, xml: "" };
}

function parseXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of attrSource.matchAll(attrRe)) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

function parseXmlTree(xml: string): XmlNode {
  const root: XmlNode = { type: "element", name: "#root", localName: "#root", children: [] };
  const stack: XmlNode[] = [root];

  const tokenRe =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^<>/"'=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)/g;

  for (const tok of xml.matchAll(tokenRe)) {
    const [, cdata, closeTag, openTag, attrStr, selfClosing, textNode] = tok;
    const parent = stack[stack.length - 1];

    if (cdata !== undefined) {
      parent.children!.push({ type: "text", text: cdata });
    } else if (textNode !== undefined) {
      parent.children!.push({ type: "text", text: decodeXmlEntities(textNode) });
    } else if (openTag !== undefined) {
      const colonIdx = openTag.indexOf(":");
      const localName = colonIdx >= 0 ? openTag.slice(colonIdx + 1) : openTag;
      const node: XmlNode = {
        type: "element",
        name: openTag,
        localName,
        attrs: attrStr ? parseXmlAttributes(attrStr) : {},
        children: [],
      };
      parent.children!.push(node);
      if (selfClosing !== "/") {
        stack.push(node);
      }
    } else if (closeTag !== undefined) {
      const colonIdx = closeTag.indexOf(":");
      const closeLocal = colonIdx >= 0 ? closeTag.slice(colonIdx + 1) : closeTag;
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].localName === closeLocal) {
          stack.length = i;
          break;
        }
      }
    }
  }

  return root;
}

function collectText(node: XmlNode): string {
  if (node.type === "text") return node.text ?? "";
  let out = "";
  for (const ch of node.children ?? []) {
    if (ch.type === "element" && (ch.localName === "entry" || ch.localName === "entry1C")) {
      continue;
    }
    if (ch.type === "element" && ch.localName === "content" && ch.attrs?.revised === "delete") {
      continue;
    }
    out += collectText(ch);
  }
  return out;
}

function stripPustayaOblast(input: string): string {
  return input.replace(/Пустая\s+область/gi, "");
}

function isInternalCamelCaseIdentifier(title: string): boolean {
  // Matches 1-2 space-free identifier tokens (Latin/Cyrillic) containing internal CamelCase, e.g. "ТаблицаПоказателей ШапкаТаблицы"
  if (!/^[A-Za-zА-Яа-яЁё]+(?:\s[A-Za-zА-Яа-яЁё]+)?$/.test(title)) {
    return false;
  }
  return title.split(/\s+/).some(tok => /[a-zа-яё][A-ZА-ЯЁ]/.test(tok));
}

/**
 * Normalizes/translates/hides 1C Russian service section titles (`section/title`):
 * - "Протокол операции" -> null (repeats document title)
 * - "Пустая область" -> null
 * - "Основная информация об операции" -> "ოპერაციის ძირითადი მონაცემები"
 * - "Заключение" -> "დასკვნა"
 * - Internal CamelCase identifier ("ТаблицаПоказателей ШапкаТаблицы") -> null
 * - Other Cyrillic titles -> kept as-is + warn logged once per unique title text.
 */
export function normalizeCdaSectionTitle(
  rawTitle: string,
  warnFn: (message: string) => void = console.warn
): string | null {
  const cleaned = stripPustayaOblast(rawTitle).replace(/[\u00A0\s]+/g, " ").trim();
  if (!cleaned) return null;

  if (/^Протокол\s+операции$/i.test(cleaned)) return null;
  if (/^Основная\s+информация\s+об\s+операции$/i.test(cleaned)) {
    return "ოპერაციის ძირითადი მონაცემები";
  }
  if (/^Заключение$/i.test(cleaned)) {
    return "დასკვნა";
  }
  if (isInternalCamelCaseIdentifier(cleaned)) {
    return null;
  }

  if (/[А-Яа-яЁё]/.test(cleaned)) {
    if (!warnedCyrillicSectionTitles.has(cleaned)) {
      warnedCyrillicSectionTitles.add(cleaned);
      warnFn(`[CDA] უთარგმნელი კირილიცური სექციის სათაური: "${cleaned}"`);
    }
  }

  return cleaned;
}

interface CellBorderSides {
  t: boolean;
  b: boolean;
  l: boolean;
  r: boolean;
}

function getCellBorders(styleCode: string | undefined): CellBorderSides {
  const tokens = new Set((styleCode ?? "").split(/\s+/).filter(Boolean));
  return {
    t: tokens.has("Toprule"),
    b: tokens.has("Botrule"),
    l: tokens.has("Lrule"),
    r: tokens.has("Rrule"),
  };
}

function hasAnyCellBorder(cell: XmlNode): boolean {
  const b = getCellBorders(cell.attrs?.styleCode);
  return b.t || b.b || b.l || b.r;
}

function isTableCellNode(n: XmlNode): boolean {
  return n.type === "element" && (n.localName === "td" || n.localName === "th");
}

function hasRenderMultiMediaNode(node: XmlNode): boolean {
  if (node.type !== "element") return false;
  if (node.localName === "entry" || node.localName === "entry1C") return false;
  if (node.localName === "content" && node.attrs?.revised === "delete") return false;
  if (node.localName === "renderMultiMedia") return true;
  return (node.children ?? []).some(hasRenderMultiMediaNode);
}

function collectVisibleNarrativeText(node: XmlNode): string {
  if (node.type === "text") {
    return stripPustayaOblast(node.text ?? "");
  }
  if (node.localName === "entry" || node.localName === "entry1C") return "";
  if (node.localName === "content" && node.attrs?.revised === "delete") return "";
  let out = "";
  for (const ch of node.children ?? []) {
    out += collectVisibleNarrativeText(ch);
  }
  return out;
}

function isCellBlank(cell: XmlNode): boolean {
  if (hasRenderMultiMediaNode(cell)) return false;
  const txt = collectVisibleNarrativeText(cell).replace(/[\u00A0\s]+/g, "");
  return txt.length === 0;
}

function getCellColSpan(cell: XmlNode): number {
  const raw = cell.attrs?.colspan ?? cell.attrs?.colSpan;
  if (raw && /^\d+$/.test(raw)) {
    const n = Number.parseInt(raw, 10);
    return n >= 1 ? n : 1;
  }
  return 1;
}

function setCellColSpan(cell: XmlNode, span: number): void {
  if (!cell.attrs) cell.attrs = {};
  delete cell.attrs.colSpan;
  if (span > 1) {
    cell.attrs.colspan = String(span);
  } else {
    delete cell.attrs.colspan;
  }
}

function getCellRowSpan(cell: XmlNode): number {
  const raw = cell.attrs?.rowspan ?? cell.attrs?.rowSpan;
  if (raw && /^\d+$/.test(raw)) {
    const n = Number.parseInt(raw, 10);
    return n >= 1 ? n : 1;
  }
  return 1;
}

/**
 * Normalizes a 1C 57-column grid `<tr>` XmlNode prior to HTML serialization:
 * (a) Spillover: non-blank cells absorb rightward blank, borderless, rowspan=1 cells.
 * (b) Empty bordered runs: >=2 consecutive blank, bordered, rowspan=1 cells merge into one cell
 *     retaining only outer borders (top/bottom if all have them, left from first, right from last).
 * Preserves total `colspan` sum across the row.
 */
function normalizeCdaTableRow(trNode: XmlNode): void {
  const cells = (trNode.children ?? []).filter(isTableCellNode);
  if (cells.length === 0) {
    trNode.children = [];
    return;
  }

  // (a) Spillover
  const afterSpillover: XmlNode[] = [];
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!;
    if (isCellBlank(c)) {
      afterSpillover.push(c);
      continue;
    }
    let span = getCellColSpan(c);
    let j = i + 1;
    while (j < cells.length) {
      const n = cells[j]!;
      if (!isCellBlank(n) || hasAnyCellBorder(n) || getCellRowSpan(n) > 1) {
        break;
      }
      span += getCellColSpan(n);
      j++;
    }
    setCellColSpan(c, span);
    afterSpillover.push(c);
    i = j - 1;
  }

  // (b) Consecutive empty bordered cells (rowspan === 1)
  const isEB = (c: XmlNode): boolean =>
    isCellBlank(c) && hasAnyCellBorder(c) && getCellRowSpan(c) === 1;

  const afterBorderMerge: XmlNode[] = [];
  let idx = 0;
  while (idx < afterSpillover.length) {
    const cur = afterSpillover[idx]!;
    if (!isEB(cur)) {
      afterBorderMerge.push(cur);
      idx++;
      continue;
    }
    let end = idx;
    while (end + 1 < afterSpillover.length && isEB(afterSpillover[end + 1]!)) {
      end++;
    }
    if (end > idx) {
      const run = afterSpillover.slice(idx, end + 1);
      const sides = run.map(c => getCellBorders(c.attrs?.styleCode));
      const first = run[0]!;
      const totalSpan = run.reduce((sum, c) => sum + getCellColSpan(c), 0);
      setCellColSpan(first, totalSpan);

      const nonRuleTokens = (first.attrs?.styleCode ?? "")
        .split(/\s+/)
        .filter(
          tok =>
            Boolean(tok) &&
            tok !== "Lrule" &&
            tok !== "Rrule" &&
            tok !== "Toprule" &&
            tok !== "Botrule"
        );
      const ruleTokens: string[] = [];
      if (sides[0]!.l) ruleTokens.push("Lrule");
      if (sides[sides.length - 1]!.r) ruleTokens.push("Rrule");
      if (sides.every(x => x.t)) ruleTokens.push("Toprule");
      if (sides.every(x => x.b)) ruleTokens.push("Botrule");

      if (!first.attrs) first.attrs = {};
      const mergedStyle = [...nonRuleTokens, ...ruleTokens].join(" ");
      if (mergedStyle) {
        first.attrs.styleCode = mergedStyle;
      } else {
        delete first.attrs.styleCode;
      }
      afterBorderMerge.push(first);
    } else {
      afterBorderMerge.push(cur);
    }
    idx = end + 1;
  }

  trNode.children = afterBorderMerge;
}

function indexObservationMedia(
  node: XmlNode,
  mediaMap: Map<string, { mediaType: string; base64?: string; ref?: string }>
): void {
  if (node.type !== "element") return;
  if (node.localName === "observationMedia" && node.attrs?.ID) {
    const valNode = (node.children ?? []).find(
      c => c.type === "element" && c.localName === "value"
    );
    if (valNode) {
      const mediaType = valNode.attrs?.mediaType ?? "";
      const refNode = (valNode.children ?? []).find(
        c => c.type === "element" && c.localName === "reference"
      );
      const inlineText = collectText(valNode).trim();
      mediaMap.set(node.attrs.ID, {
        mediaType,
        base64: !refNode && inlineText.length > 0 ? inlineText : undefined,
        ref: refNode?.attrs?.value,
      });
    }
  }
  for (const ch of node.children ?? []) {
    indexObservationMedia(ch, mediaMap);
  }
}

function styleCodeToCss(styleCode: string | undefined, isCell: boolean): {
  css: string;
  bold: boolean;
  italics: boolean;
  underline: boolean;
} {
  const tokens = new Set((styleCode ?? "").split(/\s+/).filter(Boolean));
  const styles: string[] = [];
  if (isCell) {
    const allBorders =
      tokens.has("Lrule") &&
      tokens.has("Rrule") &&
      tokens.has("Toprule") &&
      tokens.has("Botrule");
    if (allBorders) {
      styles.push("border:1px solid #334155");
    } else {
      if (tokens.has("Lrule")) styles.push("border-left:1px solid #334155");
      if (tokens.has("Rrule")) styles.push("border-right:1px solid #334155");
      if (tokens.has("Toprule")) styles.push("border-top:1px solid #334155");
      if (tokens.has("Botrule")) styles.push("border-bottom:1px solid #334155");
    }
  }
  return {
    css: styles.join(";"),
    bold: tokens.has("Bold"),
    italics: tokens.has("Italics"),
    underline: tokens.has("Underline"),
  };
}

function wrapInlineTypography(
  innerHtml: string,
  flags: { bold: boolean; italics: boolean; underline: boolean }
): string {
  let res = innerHtml;
  if (flags.underline) res = `<u>${res}</u>`;
  if (flags.italics) res = `<i>${res}</i>`;
  if (flags.bold) res = `<b>${res}</b>`;
  return res;
}

/**
 * Converts unwrapped 1C HL7 CDA (`<ClinicalDocument1C>` / `<ClinicalDocument>`) XML
 * into clean, XSS-safe semantic HTML following 1C's official `Визуализатор Int v.3` XSL rules.
 */
export function cdaXmlToHtml(
  cdaXml: string,
  options?: CdaRenderOptions
): RenderedCdaHtml {
  const warnFn = options?.warn ?? console.warn;
  if (!cdaXml || cdaXml.trim().length === 0) {
    return {
      title: "",
      html: "",
      plainTextSample: "",
      sectionCount: 0,
      tableCount: 0,
      hasGeorgian: false,
    };
  }

  const tree = parseXmlTree(cdaXml);
  const docEl = (tree.children ?? []).find(
    c =>
      c.type === "element" &&
      (c.localName === "ClinicalDocument1C" || c.localName === "ClinicalDocument")
  );

  if (!docEl) {
    const escaped = escapeHtml(cdaXml.slice(0, 10_000));
    return {
      title: "",
      html: `<pre class="cda-raw-fallback">${escaped}</pre>`,
      plainTextSample: cdaXml.slice(0, 200).trim(),
      sectionCount: 0,
      tableCount: 0,
      hasGeorgian: /[\u10A0-\u10FF]/.test(cdaXml),
    };
  }

  const mediaMap = new Map<string, { mediaType: string; base64?: string; ref?: string }>();
  indexObservationMedia(docEl, mediaMap);

  const titleEl = (docEl.children ?? []).find(
    c => c.type === "element" && c.localName === "title"
  );
  const rawDocTitle = titleEl ? collectText(titleEl).trim() : "";
  const docTitle = rawDocTitle
    ? normalizeCdaSectionTitle(rawDocTitle, warnFn) ?? ""
    : "";

  let sectionCount = 0;
  let tableCount = 0;
  const plainChunks: string[] = [];

  function renderChildren(nodes: XmlNode[] | undefined): string {
    if (!nodes || nodes.length === 0) return "";
    let out = "";
    for (const n of nodes) {
      out += renderNarrativeNode(n);
    }
    return out;
  }

  function renderNarrativeNode(node: XmlNode): string {
    if (node.type === "text") {
      const txt = stripPustayaOblast(node.text ?? "");
      if (txt.replace(/[\u00A0\s]+/g, "").length > 0) plainChunks.push(txt.trim());
      return escapeHtml(txt);
    }

    const ln = node.localName ?? "";
    const attrs = node.attrs ?? {};

    if (ln === "entry" || ln === "entry1C") return "";
    if (ln === "content" && attrs.revised === "delete") return "";

    switch (ln) {
      case "component":
      case "structuredBody":
      case "text":
        return renderChildren(node.children);

      case "nonXMLBody": {
        const txt = stripPustayaOblast(collectText(node)).trim();
        if (!txt) return "";
        plainChunks.push(txt);
        return `<div class="cda-nonxml">${escapeHtml(txt).replace(/\r?\n/g, "<br/>")}</div>`;
      }

      case "section": {
        const prevTableCount = tableCount;
        const prevPlainLen = plainChunks.length;
        const parts: string[] = [];
        let hasSurvivingTitle = false;

        for (const ch of node.children ?? []) {
          if (ch.type !== "element") continue;
          if (ch.localName === "title") {
            const rawSt = collectText(ch).trim();
            const normalizedTitle = normalizeCdaSectionTitle(rawSt, warnFn);
            if (normalizedTitle) {
              hasSurvivingTitle = true;
              plainChunks.push(normalizedTitle);
              parts.push(`<h3 class="cda-section-title">${escapeHtml(normalizedTitle)}</h3>`);
            }
          } else if (ch.localName === "text" || ch.localName === "component") {
            parts.push(renderNarrativeNode(ch));
          }
        }

        const innerSectionHtml = parts.join("");
        const hasVisibleTextInSection = plainChunks.length > prevPlainLen;
        const hasMediaOrBorderOrSubsection =
          innerSectionHtml.includes("<img ") ||
          innerSectionHtml.includes('style="border') ||
          innerSectionHtml.includes('class="cda-section"');

        if (!hasSurvivingTitle && !hasVisibleTextInSection && !hasMediaOrBorderOrSubsection) {
          tableCount = prevTableCount;
          return "";
        }

        sectionCount++;
        return `<section class="cda-section">${innerSectionHtml}</section>`;
      }

      case "paragraph": {
        const inner = renderChildren(node.children);
        const visibleTxt = collectVisibleNarrativeText(node).replace(/[\u00A0\s]+/g, "");
        if (!visibleTxt && !inner.includes("<img ") && !inner.includes("<table")) {
          return "";
        }
        return `<p>${inner}</p>`;
      }

      case "div":
        return `<div>${renderChildren(node.children)}</div>`;

      case "b":
        return `<b>${renderChildren(node.children)}</b>`;

      case "br":
        return `${renderChildren(node.children)}<br/>`;

      case "sup":
        return `<sup>${renderChildren(node.children)}</sup>`;

      case "sub":
        return `<sub>${renderChildren(node.children)}</sub>`;

      case "content": {
        const st = styleCodeToCss(attrs.styleCode, false);
        return wrapInlineTypography(renderChildren(node.children), st);
      }

      case "list": {
        const ordered = attrs.listType === "ordered";
        const tag = ordered ? "ol" : "ul";
        const captionEl = (node.children ?? []).find(
          c => c.type === "element" && c.localName === "caption"
        );
        const items = (node.children ?? []).filter(
          c => c.type === "element" && c.localName === "item"
        );
        const capHtml = captionEl
          ? `<div class="cda-list-caption"><b>${renderChildren(captionEl.children)}:</b></div>`
          : "";
        const itemsHtml = items.map(it => `<li>${renderChildren(it.children)}</li>`).join("");
        return `${capHtml}<${tag}>${itemsHtml}</${tag}>`;
      }

      case "table": {
        tableCount++;
        const borderAttr = attrs.border ? ' data-border="1"' : "";
        return `<div class="cda-table-wrap"><table class="cda-table"${borderAttr}>${renderChildren(node.children)}</table></div>`;
      }

      case "caption":
        return `<caption><b>${renderChildren(node.children)}</b></caption>`;

      case "colgroup":
        return `<colgroup>${renderChildren(node.children)}</colgroup>`;

      case "col": {
        // Never emit pixel `<col>` widths (`18` / `18px`), allowing `table-layout: auto` to size columns cleanly
        const w = attrs.width && /^\d+%$/.test(attrs.width.trim()) ? attrs.width.trim() : undefined;
        const wAttr = w ? ` style="width:${w}"` : "";
        return `<col${wAttr}/>`;
      }

      case "thead":
      case "tbody":
      case "tfoot":
        return `<${ln}>${renderChildren(node.children)}</${ln}>`;

      case "tr": {
        normalizeCdaTableRow(node);
        const trAttrs: string[] = [];
        if (attrs.align && /^(left|center|right|justify)$/i.test(attrs.align)) {
          trAttrs.push(`align="${attrs.align.toLowerCase()}"`);
        }
        if (attrs.valign && /^(top|middle|bottom|baseline)$/i.test(attrs.valign)) {
          trAttrs.push(`valign="${attrs.valign.toLowerCase()}"`);
        }
        return `<tr${trAttrs.length ? " " + trAttrs.join(" ") : ""}>${renderChildren(node.children)}</tr>`;
      }

      case "td":
      case "th": {
        const blank = isCellBlank(node);
        const cellAttrs: string[] = [];
        if (blank) {
          cellAttrs.push('class="cda-e"');
        }
        if (attrs.align && /^(left|center|right|justify)$/i.test(attrs.align)) {
          cellAttrs.push(`align="${attrs.align.toLowerCase()}"`);
        }
        if (attrs.valign && /^(top|middle|bottom|baseline)$/i.test(attrs.valign)) {
          cellAttrs.push(`valign="${attrs.valign.toLowerCase()}"`);
        }
        if (attrs.colspan && /^\d+$/.test(attrs.colspan)) {
          cellAttrs.push(`colspan="${attrs.colspan}"`);
        }
        if (attrs.rowspan && /^\d+$/.test(attrs.rowspan)) {
          cellAttrs.push(`rowspan="${attrs.rowspan}"`);
        }
        const st = styleCodeToCss(attrs.styleCode, true);
        if (st.css) {
          cellAttrs.push(`style="${st.css}"`);
        }
        if (blank) {
          return `<${ln}${cellAttrs.length ? " " + cellAttrs.join(" ") : ""}></${ln}>`;
        }
        const inner = wrapInlineTypography(renderChildren(node.children), st);
        return `<${ln}${cellAttrs.length ? " " + cellAttrs.join(" ") : ""}>${inner}</${ln}>`;
      }

      case "renderMultiMedia": {
        const refId = attrs.referencedObject;
        if (!refId) return "";
        const media = mediaMap.get(refId);
        if (
          media?.base64 &&
          /^[A-Za-z0-9+/=\s]+$/.test(media.base64) &&
          /^image\/(png|jpeg|gif|webp)$/i.test(media.mediaType)
        ) {
          const cleanMime = media.mediaType.toLowerCase();
          const cleanB64 = media.base64.replace(/\s+/g, "");
          return `<img class="cda-media" src="data:${cleanMime};base64,${cleanB64}" alt=""/>`;
        }
        return "";
      }

      default:
        return renderChildren(node.children);
    }
  }

  const bodyComponents = (docEl.children ?? []).filter(
    c => c.type === "element" && c.localName === "component"
  );
  const bodyHtml = renderChildren(bodyComponents);
  const joinedPlain = plainChunks.join(" ").replace(/\s+/g, " ").trim();

  return {
    title: docTitle,
    html: `<article class="cda-document">${docTitle ? `<h2 class="cda-title">${escapeHtml(docTitle)}</h2>` : ""}${bodyHtml}</article>`,
    plainTextSample: joinedPlain.slice(0, 240),
    sectionCount,
    tableCount,
    hasGeorgian: /[\u10A0-\u10FF]/.test(joinedPlain) || /[\u10A0-\u10FF]/.test(docTitle),
  };
}
