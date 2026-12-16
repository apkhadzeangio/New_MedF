/**
 * Fills the server's print-assets folder from lab results saved from 1C (.mxl): the lab stamp
 * and each performer's facsimile signature, which the 1C lab sheet prints and which must not be
 * kept in the (public) repository. (The same can be done from the print window in the browser.)
 *
 *   node --experimental-strip-types scripts/extract-print-assets.ts /etc/medf/print-assets lab1.mxl [lab2.mxl …]
 */
import { readFileSync } from "node:fs";
import { parseMxl } from "../packages/shared/src/mxl/mxlParser.ts";
import { extractLabPrintAssets } from "../packages/shared/src/mxl/labPrintAssets.ts";
import { saveLabPrintAssets } from "../apps/bff/src/routes/printAssets.ts";

const [dir, ...files] = process.argv.slice(2);
if (!dir || files.length === 0) {
  console.error("usage: node --experimental-strip-types scripts/extract-print-assets.ts <dir> lab.mxl [...]");
  process.exit(2);
}
for (const file of files) {
  const saved = saveLabPrintAssets(dir, extractLabPrintAssets(parseMxl(new Uint8Array(readFileSync(file)))));
  console.log(file, "→", saved.stamp ? "stamp" : "", saved.facsimile ? `facsimile: ${saved.facsimile}` : "");
}
