import type { MxlLayout } from "../print/printTypes.ts";

/** An image 1C prints on a lab sheet, taken out of a lab result saved from 1C (.mxl). */
export interface LabPrintImage { mime: "image/png" | "image/jpeg"; base64: string }

export interface ExtractedLabPrintAssets {
  stamp: LabPrintImage | null;
  /** The performer's facsimile with the name printed next to "კვლევა ჩაატარა:". */
  facsimile: (LabPrintImage & { performer: string }) | null;
}

const imageOf = (mime: string, base64: string): LabPrintImage | null =>
  (mime === "image/png" || mime === "image/jpeg") && base64 ? { mime, base64 } : null;

/**
 * The lab stamp and the performer's facsimile of a lab result saved from 1C: the facsimile is the
 * drawing named "Факсимилье", the stamp the other picture below the header (the logo sits in it).
 */
export function extractLabPrintAssets(l: MxlLayout): ExtractedLabPrintAssets {
  const facIdx = l.namedDrawings?.["Факсимилье"];
  let performer = "";
  for (const r of l.rows) {
    const label = r.cells.find(c => /კვლევა\s+ჩაატარა/.test(c.text));
    if (!label) continue;
    performer = r.cells.filter(c => c.col > label.col && c.text.trim()).sort((a, b) => a.col - b.col)[0]?.text.trim() ?? "";
  }
  const out: ExtractedLabPrintAssets = { stamp: null, facsimile: null };
  (l.drawings ?? []).forEach((d, i) => {
    const pic = l.pictures?.[d.pictureIndex];
    const img = pic ? imageOf(pic.mime, pic.base64) : null;
    if (!img) return;
    if (i === facIdx) {
      if (performer) out.facsimile = { ...img, performer };
    } else if (d.top > 6) {
      out.stamp = img;
    }
  });
  return out;
}

/** File-system-safe performer name: no path characters, single spaces. */
export function facsimileFileStem(name: string): string {
  return name.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\.{2,}/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+\s*/, "");
}
