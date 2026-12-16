import type { MxlDrawing, MxlLayout, MxlPicture } from "../print/printTypes.ts";
import { renderCode128Svg, sanitizeCode128BText } from "../print/code128.ts";
import { C1_LOGO_PNG_BASE64 } from "./c1Logo.ts";

export { C1_LOGO_PNG_BASE64 };

/**
 * 1C prints every medical document as: standard header (rows 0–5: clinic logo on the left,
 * Code-128 card barcode on the right) followed by the template body. Medical-document
 * templates (EPF) carry only the body, so this adds the header with the geometry measured
 * on documents saved from 1C (57 columns × 14 units: logo 0…380.5 px, barcode 630…785.5 px).
 */

export const C1_BARCODE_DRAWING = "КартинкаШтрихкода";
export const C1_HEADER_ROWS = 6;
const LOGO_RIGHT_PX = 380.5;
const LOGO_BOTTOM = { row: 5, offset: 42 };
const BARCODE_LEFT_PX = 630;
const BARCODE_RIGHT_GAP_PX = 12.5;
const BARCODE_TOP = { row: 0, offset: 21 };
const BARCODE_BOTTOM = { row: 4, offset: 6 };

function toBase64Ascii(text: string): string {
  if (typeof btoa === "function") return btoa(text);
  return "";
}

/** 1C-style barcode picture (bars + spaced caption) for the card/history number, as a data URL. */
export function c1BarcodeDataUrl(cardNumber: string | null | undefined): string {
  const clean = sanitizeCode128BText(String(cardNumber ?? ""));
  if (!clean) return "";
  const svg = renderCode128Svg(clean, { barHeight: 26, moduleWidth: 1, quietModules: 2, fontSize: 15 })
    .replace("<svg ", '<svg preserveAspectRatio="none" ');
  const b64 = svg ? toBase64Ascii(svg) : "";
  return b64 ? `data:image/svg+xml;base64,${b64}` : "";
}

export function hasOwnC1Header(layout: MxlLayout): boolean {
  return (layout.drawings?.length ?? 0) > 0 || layout.areas.some(a => a.name === "Шапка");
}

/**
 * Returns the layout with 1C's standard header rows prepended (logo + barcode placeholder).
 * Layouts that already contain a header (documents saved from 1C) are returned unchanged.
 */
export function withC1StandardHeader(layout: MxlLayout): MxlLayout {
  if (hasOwnC1Header(layout)) return layout;
  const shift = C1_HEADER_ROWS;
  const colX: number[] = [0];
  for (let i = 0; i < layout.columnCount; i++) colX.push(colX[i]! + (layout.columnWidths[i] && layout.columnWidths[i]! > 0 ? layout.columnWidths[i]! : 14));
  const total = colX[colX.length - 1]!;
  const anchor = (px: number) => {
    const x = Math.max(0, Math.min(total, px));
    let col = 0;
    while (col < layout.columnCount - 1 && colX[col + 1]! <= x) col++;
    return { col, offset: Math.round((x - colX[col]!) * 2) };
  };

  const pictures: MxlPicture[] = [
    ...(layout.pictures ?? []),
    { mime: "image/png", base64: C1_LOGO_PNG_BASE64, widthPx: 701, heightPx: 207 },
  ];
  const logoIdx = pictures.length - 1;
  // Barcode slot (1C prints its barcode at 111×45 px): a transparent GIF that `drawingOverrides[КартинкаШтрихкода]` replaces.
  pictures.push({ mime: "image/gif", base64: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", widthPx: 111, heightPx: 45 });
  const barcodeIdx = pictures.length - 1;

  const logoRight = anchor(Math.min(LOGO_RIGHT_PX, total * 0.48));
  const barcodeLeft = anchor(Math.max(total - (798 - BARCODE_LEFT_PX), total * 0.6));
  const barcodeRight = anchor(total - BARCODE_RIGHT_GAP_PX);
  const shiftedDrawings = (layout.drawings ?? []).map(d => ({ ...d, top: d.top + shift, bottom: d.bottom + shift }));
  const barcode: MxlDrawing = {
    pictureIndex: barcodeIdx,
    left: barcodeLeft.col, top: BARCODE_TOP.row, leftOffset: barcodeLeft.offset, topOffset: BARCODE_TOP.offset,
    right: barcodeRight.col, bottom: BARCODE_BOTTOM.row, rightOffset: barcodeRight.offset, bottomOffset: BARCODE_BOTTOM.offset,
    sizeMode: 0,
  };
  const logo: MxlDrawing = {
    pictureIndex: logoIdx,
    left: 0, top: 0, leftOffset: 0, topOffset: 0,
    right: logoRight.col, bottom: LOGO_BOTTOM.row, rightOffset: logoRight.offset, bottomOffset: LOGO_BOTTOM.offset,
    sizeMode: 4,
  };
  const drawings = [...shiftedDrawings, barcode, logo];
  const namedDrawings: Record<string, number> = { ...(layout.namedDrawings ?? {}), [C1_BARCODE_DRAWING]: shiftedDrawings.length };

  return {
    ...layout,
    rows: layout.rows.map(r => ({ ...r, index: r.index + shift })),
    merges: layout.merges.map(m => ({ ...m, top: m.top + shift, bottom: m.bottom + shift })),
    areas: [
      { name: "Шапка", startRow: 0, endRow: shift - 1, startCol: -1, endCol: -1 },
      ...layout.areas.map(a => ({ ...a, startRow: a.startRow + shift, endRow: a.endRow + shift })),
    ],
    pictures,
    drawings,
    namedDrawings,
    declaredRowCount: layout.declaredRowCount ? layout.declaredRowCount + shift : undefined,
  };
}
