/**
 * Pure zero-dependency ISO/IEC 15417 Code 128B barcode encoder & SVG generator.
 * Browser-safe and Node-safe; strips non-ASCII characters so SVG output is always valid and XSS-safe.
 */

const START_B = 104;
const STOP_CODE = 106;

/** Standard ISO/IEC 15417 Code 128 bar/space module width patterns (indices 0..106). */
export const CODE128_PATTERNS: readonly string[] = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

export interface Code128Encoded {
  bars: number[];
  totalModules: number;
}

export interface Code128SvgOptions {
  /** Height of barcode bars in SVG units (default 36). */
  barHeight?: number;
  /** Alias for barHeight for caller convenience. */
  height?: number;
  /** Width of a single narrow module in SVG units (default 1.5). */
  moduleWidth?: number;
  /** Alias for moduleWidth. */
  barWidth?: number;
  /** Quiet-zone width on each side in modules (default 10). */
  quietModules?: number;
  /** Whether to render spaced caption text below the bars (default true). */
  showCaption?: boolean;
  /** Caption font size in SVG units (default 11). */
  fontSize?: number;
  /** Optional safe CSS class on the root <svg>. */
  className?: string;
}

/** Keeps strictly printable ASCII characters (`0x20..0x7E`) valid for Code 128B. */
export function sanitizeCode128BText(text: string): string {
  return String(text ?? "").replace(/[^\x20-\x7e]/g, "").trim();
}

function escapeXmlText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Encodes printable ASCII text into alternating Code 128B bar/space module widths.
 * Index 0 is a black bar, index 1 is a white space, ..., ending with the stop bar.
 */
export function encodeCode128B(text: string): Code128Encoded {
  const clean = sanitizeCode128BText(text);
  if (!clean) return { bars: [], totalModules: 0 };

  const codes: number[] = [START_B];
  let checksum = START_B;
  for (let i = 0; i < clean.length; i++) {
    const val = clean.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP_CODE);

  const bars: number[] = [];
  let totalModules = 0;
  for (const code of codes) {
    const pat = CODE128_PATTERNS[code]!;
    for (let j = 0; j < pat.length; j++) {
      const w = pat.charCodeAt(j) - 48;
      bars.push(w);
      totalModules += w;
    }
  }
  return { bars, totalModules };
}

/**
 * Renders a crisp, XSS-safe Code 128B `<svg>` string with spaced caption underneath
 * (e.g. `1001/26` -> `1 0 0 1 / 2 6`) matching 1C Form N 108/ნ printouts.
 */
export function renderCode128Svg(text: string, opts: Code128SvgOptions = {}): string {
  const clean = sanitizeCode128BText(text);
  if (!clean) return "";

  const { bars, totalModules } = encodeCode128B(clean);
  if (bars.length === 0) return "";

  const barHeight = Math.max(12, opts.barHeight ?? opts.height ?? 36);
  const modW = Math.max(0.5, opts.moduleWidth ?? opts.barWidth ?? 1.5);
  const quiet = Math.max(0, opts.quietModules ?? 10);
  const showCaption = opts.showCaption !== false;
  const fontSize = Math.max(7, opts.fontSize ?? 11);
  const captionGap = showCaption ? 4 : 0;
  const captionHeight = showCaption ? Math.ceil(fontSize * 1.25) + captionGap : 0;

  const totalWidth = Number(((totalModules + quiet * 2) * modW).toFixed(2));
  const totalHeight = Number((barHeight + captionHeight).toFixed(2));

  const rects: string[] = [];
  let cursorModules = quiet;
  for (let i = 0; i < bars.length; i++) {
    const w = bars[i]!;
    if (i % 2 === 0) {
      const x = Number((cursorModules * modW).toFixed(2));
      const rw = Number((w * modW).toFixed(2));
      rects.push(`<rect x="${x}" y="0" width="${rw}" height="${barHeight}" fill="#000"/>`);
    }
    cursorModules += w;
  }

  const spacedCaption = clean.split("").join(" ");
  const safeCaption = escapeXmlText(spacedCaption);
  const safeAria = escapeXmlText(clean);
  const safeClass = opts.className
    ? opts.className.replace(/[^A-Za-z0-9_\-\s]/g, "").trim()
    : "";
  const classAttr = safeClass ? ` class="${safeClass}"` : "";

  const captionEl = showCaption
    ? `<text x="${Number((totalWidth / 2).toFixed(2))}" y="${Number((barHeight + captionGap + fontSize * 0.9).toFixed(2))}" text-anchor="middle" font-family="monospace, sans-serif" font-size="${fontSize}" fill="#000">${safeCaption}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="${totalWidth}" height="${totalHeight}" role="img" aria-label="${safeAria}" shape-rendering="crispEdges"${classAttr}>${rects.join("")}${captionEl}</svg>`;
}
