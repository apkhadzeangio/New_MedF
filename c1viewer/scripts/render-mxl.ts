/**
 * Renders saved 1C MOXCEL files (.mxl) with the 1C-exact renderer to HTML (and PDF/PNG with
 * Playwright when available). Used to compare medf prints against documents saved from 1C.
 *
 *   node scripts/render-mxl.ts <out-dir> file1.mxl [file2.mxl …] [--pdf] [--png]
 *
 * The pseudo file `@title-sheet-108` renders the built-in 108/ნ title sheet with demo data.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parseMxl, renderMxlExact } from "../packages/shared/src/index.ts";
import type { MxlFieldValues, MxlLayout, TitleSheetResponse } from "../packages/shared/src/index.ts";
import { C1_BARCODE_DRAWING, c1BarcodeDataUrl } from "../packages/shared/src/mxl/c1Header.ts";
import { TITLE_SHEET_108_LAYOUT, titleSheet108Values } from "../packages/shared/src/mxl/titleSheet108.ts";

const DEMO_TITLE_SHEET = {
  patientId: "demo", episodeId: "demo", cardNumber: "1234/26", fetchedAt: "", bloodGroupRh: "A (II) Rh (+)",
  allergies: "", dangerousInfections: "", fullName: "სატესტო პაციენტი", sex: "მდედრობითი", birthDateFormatted: "01.01.1960",
  ageYears: 66, maritalStatus: "married", personalId: "00000000000", address: "თბილისი", phone: "000000000", occupation: "",
  insuranceCompany: "საყოველთაო ჯანდაცვა", policyNumber: "", admissionDateTime: "01.12.2026 10:00", departmentName: "ანგიოლოგია",
  roomName: "პალატა 01", transfersText: "", transportType: "შეუძლია სიარული", broughtBy: "თვითდინება", referredBy: "",
  urgentAdmission: false, hoursSinceOnset: "", hoursSinceTrauma: "", plannedAdmission: true, referralDiagnosis: "",
  admissionDiagnosis: "I70.2 კიდურების არტერიების ათეროსკლეროზი", clinicalDiagnosis: "", clinicalDiagnosisDate: "",
  finalPrimaryDiagnosis: "", finalComplications: "", finalConcomitant: "", hospitalizedThisYear: "",
  operations: [{ name: "ბარძაყის არტერიის შუნტირება", dateRange: "02.12.2026 9:00 - 02.12.2026 11:30", anesthesia: "ზოგადი", complications: "" }],
  sickLeaveNumber: "", sickLeaveFrom: "", sickLeaveTo: "", outcome: "improved", deathDate: "", transferredToFacility: "",
  otherNotes: "", dischargeDateTime: "", bedDays: null, attendingDoctor: "ექიმი ექიმიძე", departmentHead: "უფროსი უფროსიძე",
} satisfies TitleSheetResponse;

const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith("--")));
const [outDir, ...files] = args.filter(a => !a.startsWith("--"));
if (!outDir || files.length === 0) {
  console.error("usage: node scripts/render-mxl.ts <out-dir> file.mxl [...] [--pdf] [--png]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const root = resolve(import.meta.dirname, "..");
const fontDir = pathToFileURL(join(root, "apps/web/src/fonts")).href;
const css = readFileSync(join(root, "apps/web/src/print-forms.css"), "utf8");
const fontCss = [400, 700].map(w => `@font-face{font-family:"Noto Sans Georgian";font-weight:${w};src:url("${fontDir}/noto-sans-georgian-georgian-${w}-normal.woff2") format("woff2");unicode-range:U+10A0-10FF,U+1C90-1CBF,U+2D00-2D2F;}
@font-face{font-family:"Noto Sans Georgian";font-weight:${w};src:url("${fontDir}/noto-sans-georgian-latin-${w}-normal.woff2") format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;}`).join("\n");

const pages: string[] = [];
for (const file of files) {
  const demo = file === "@title-sheet-108";
  const layout: MxlLayout = demo ? TITLE_SHEET_108_LAYOUT : parseMxl(new Uint8Array(readFileSync(file)));
  const values: MxlFieldValues = demo ? titleSheet108Values(DEMO_TITLE_SHEET) : {};
  const overrides = demo ? { [C1_BARCODE_DRAWING]: c1BarcodeDataUrl(DEMO_TITLE_SHEET.cardNumber) } : {};
  const { html } = renderMxlExact(layout, values, { drawingOverrides: overrides });
  const name = demo ? "title-sheet-108" : basename(file).replace(/\.mxl$/i, "");
  const doc = `<!doctype html><html lang="ka"><head><meta charset="utf-8"><title>${name}</title><style>${fontCss}\n${css}\nbody{margin:0;background:#fff}</style></head><body><section class="mxl-x-page">${html}</section></body></html>`;
  const out = join(outDir, `${name}.html`);
  writeFileSync(out, doc);
  pages.push(out);
  console.log("html", out);
}

if (flags.has("--pdf") || flags.has("--png")) {
  // Playwright is a dev-only tool here: resolve it from the project or from the global install.
  const req = createRequire(import.meta.url);
  let pwPath: string;
  try { pwPath = req.resolve("playwright"); } catch { pwPath = createRequire(process.execPath).resolve("playwright", { paths: [process.env.NODE_PATH ?? "", "/opt/node-tools/node_modules"] }); }
  const { chromium } = req(pwPath) as typeof import("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 1 });
  for (const html of pages) {
    await page.goto(pathToFileURL(resolve(html)).href);
    await page.evaluate(() => document.fonts.ready);
    if (flags.has("--pdf")) {
      const pdf = html.replace(/\.html$/, ".pdf");
      await page.pdf({ path: pdf, format: "A4", preferCSSPageSize: true, printBackground: true });
      console.log("pdf", pdf);
    }
    if (flags.has("--png")) {
      const png = html.replace(/\.html$/, ".png");
      await page.emulateMedia({ media: "print" });
      await page.screenshot({ path: png, fullPage: true });
      console.log("png", png);
    }
  }
  await browser.close();
}
