/**
 * Fills the server's print-assets folder from lab results saved from 1C (.mxl): the lab stamp
 * and each performer's facsimile signature, which the 1C lab sheet prints and which must not be
 * kept in the (public) repository.
 *
 *   node --experimental-strip-types scripts/extract-print-assets.ts /etc/medf/print-assets lab1.mxl [lab2.mxl …]
 *
 * Writes <dir>/lab-stamp.<ext> and <dir>/facsimile/<performer name>.<ext>.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseMxl } from "../packages/shared/src/mxl/mxlParser.ts";

const [dir, ...files] = process.argv.slice(2);
if (!dir || files.length === 0) {
  console.error("usage: node --experimental-strip-types scripts/extract-print-assets.ts <dir> lab.mxl [...]");
  process.exit(2);
}
const ext = (mime: string) => (mime === "image/png" ? ".png" : mime === "image/jpeg" ? ".jpg" : "");
const stem = (name: string) => name.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\.{2,}/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+\s*/, "");
mkdirSync(join(dir, "facsimile"), { recursive: true });

for (const file of files) {
  const l = parseMxl(new Uint8Array(readFileSync(file)));
  const facIdx = l.namedDrawings?.["Факсимилье"];
  // Performer: the text right after "კვლევა ჩაატარა:" on the same row.
  let performer = "";
  for (const r of l.rows) {
    const label = r.cells.find(c => /კვლევა\s+ჩაატარა/.test(c.text));
    if (!label) continue;
    performer = r.cells.filter(c => c.col > label.col && c.text.trim()).sort((a, b) => a.col - b.col)[0]?.text.trim() ?? "";
  }
  const drawings = l.drawings ?? [];
  drawings.forEach((d, i) => {
    const pic = l.pictures?.[d.pictureIndex];
    if (!pic?.base64 || !ext(pic.mime)) return;
    if (i === facIdx) {
      if (!performer) return console.warn(`${file}: facsimile without a performer name — skipped`);
      const out = join(dir, "facsimile", stem(performer) + ext(pic.mime));
      writeFileSync(out, Buffer.from(pic.base64, "base64"));
      console.log("facsimile", out);
    } else if (d.top > 6) {
      // Below the header: the lab stamp (the logo sits in the header rows).
      const out = join(dir, "lab-stamp" + ext(pic.mime));
      writeFileSync(out, Buffer.from(pic.base64, "base64"));
      console.log("stamp", out);
    }
  });
}
