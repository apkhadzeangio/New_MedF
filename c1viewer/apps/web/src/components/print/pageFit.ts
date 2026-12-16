/**
 * Paper saving for 1C forms: when only a small tail of a form (signature lines, the stamp place,
 * a few rows) spills onto its last sheet, the whole form is scaled down just enough to end one
 * sheet earlier. Never below `minZoom`, so text stays readable; otherwise the form stays at 100 %.
 */

/** Printable height of an A4 page with 1C's 10 mm margins, in CSS px (277 mm at 96 dpi). */
export const A4_PRINTABLE_HEIGHT_PX = (277 * 96) / 25.4;
/** Smallest scale used to save a sheet (10 pt text → 8.5 pt). */
export const MIN_FIT_ZOOM = 0.85;
/** Head-room against rounding in the browser's page breaks. */
const SAFETY = 0.985;

/**
 * Joins rows that a cell spans (`rowSpan`) into one block: the browser keeps such rows together.
 * `spans[i]` is the largest rowSpan of a cell starting in row `i`.
 */
export function unbreakableBlockHeights(heights: readonly number[], spans: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < heights.length; ) {
    let end = i + Math.max(1, spans[i] ?? 1) - 1;
    let h = 0;
    let j = i;
    for (; j <= end && j < heights.length; j++) {
      h += heights[j]!;
      end = Math.max(end, j + Math.max(1, spans[j] ?? 1) - 1);
    }
    out.push(h);
    i = j;
  }
  return out;
}

/** Sheets needed when rows (which never split across pages) are packed at `zoom`. */
export function countPages(rowHeights: readonly number[], pageHeight: number, zoom = 1): number {
  const page = pageHeight * SAFETY;
  let pages = 1;
  let used = 0;
  for (const raw of rowHeights) {
    const h = raw * zoom;
    if (used > 0 && used + h > page) {
      pages++;
      used = 0;
    }
    used += h;
    // A row taller than a page continues on the next sheets.
    while (used > page) {
      pages++;
      used -= page;
    }
  }
  return pages;
}

/**
 * The largest zoom (≤ 1, ≥ `minZoom`) that prints the rows on one sheet fewer than at 100 %,
 * or 1 when one sheet cannot be saved within that limit.
 */
export function fitZoomToSaveSheet(
  rowHeights: readonly number[],
  pageHeight = A4_PRINTABLE_HEIGHT_PX,
  minZoom = MIN_FIT_ZOOM
): number {
  if (rowHeights.length === 0 || pageHeight <= 0) return 1;
  const pages = countPages(rowHeights, pageHeight, 1);
  if (pages < 2) return 1;
  const target = pages - 1;
  if (countPages(rowHeights, pageHeight, minZoom) > target) return 1;
  let lo = minZoom;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (countPages(rowHeights, pageHeight, mid) <= target) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 1000) / 1000;
}
