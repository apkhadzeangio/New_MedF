import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(TESTS_DIR, "../src");
const FONTS_DIR = path.join(WEB_SRC, "fonts");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

test("all 6 bundled Noto Sans Georgian woff2 fonts and OFL license exist in src/fonts/", () => {
  const expectedFiles = [
    "noto-sans-georgian-georgian-400-normal.woff2",
    "noto-sans-georgian-georgian-600-normal.woff2",
    "noto-sans-georgian-georgian-700-normal.woff2",
    "noto-sans-georgian-latin-400-normal.woff2",
    "noto-sans-georgian-latin-600-normal.woff2",
    "noto-sans-georgian-latin-700-normal.woff2",
    "NotoSansGeorgian-OFL.txt",
  ];
  for (const name of expectedFiles) {
    const filePath = path.join(FONTS_DIR, name);
    assert.ok(fs.existsSync(filePath), `Missing font asset: ${name}`);
    assert.ok(fs.statSync(filePath).size > 0, `Empty font asset: ${name}`);
  }
});

test("unified.css declares shared clinical tokens, ICU parity, WCAG AA, relative fonts, focus, reduced motion, and 44px touch targets", () => {
  const css = readSrc("unified.css");
  for (const token of [
    "--clin-normal:",
    "--clin-attention:",
    "--clin-danger:",
    "--clin-icu:",
    "--clin-focus:",
    ".skip-link",
    ":focus-visible",
    "prefers-reduced-motion: reduce",
    "overflow-x: clip",
    "min-height: 44px",
  ]) {
    assert.ok(css.includes(token), `unified.css missing expected rule/token: ${token}`);
  }
  assert.ok(css.includes(".ward-search-input { padding-right: 46px; }"));
  assert.ok(css.includes(".search-clear-btn::after"));
  assert.ok(css.includes(".ward-room-toggle-label"));
  assert.ok(css.includes(".print-only-patient-bar { display: none; }"));
  assert.match(css, /url\("\.\/fonts\/noto-sans-georgian-georgian-400-normal\.woff2"\)/);
  assert.match(css, /url\("\.\/fonts\/noto-sans-georgian-latin-700-normal\.woff2"\)/);
  assert.ok(!/url\(["']?\/(?:fonts|assets)\//.test(css), "unified.css must NEVER use absolute /fonts/ or /assets/ URLs");
});

test("print.css hides UI chrome, unclips clinical containers, expands open documents, and paginates tables cleanly", () => {
  const css = readSrc("print.css");
  assert.match(css, /@media print/);
  for (const selector of [
    ".topbar",
    ".patient-quick-actions",
    ".ward-toolbar",
    ".preset-modal-backdrop",
    ".print-action-btn",
    ".doc-viewer-body",
    ".labs-matrix-wrap",
    ".patient-context",
    ".document-layout.with-document",
    ".doc-modal-backdrop",
    ".doc-viewer-card",
    ".doc-modal-dialog",
    "display: block !important;",
    ".print-only-patient-bar",
    "thead { display: table-header-group; }",
  ]) {
    assert.ok(css.includes(selector), `print.css missing expected print rule: ${selector}`);
  }
  const breakBlock = css.match(/([^{]+)\{[^}]*break-inside:\s*avoid;[^}]*\}/);
  assert.ok(breakBlock, "print.css must contain a break-inside: avoid rule");
  assert.ok(!breakBlock[1]!.includes(".summary-panel"), ".summary-panel must NOT be in break-inside: avoid");
  assert.ok(!breakBlock[1]!.includes(".doc-group-card"), ".doc-group-card must NOT be in break-inside: avoid");
});

test("main.tsx imports unified.css and print.css last after patient.css", () => {
  const main = readSrc("main.tsx");
  const idxPatient = main.indexOf('import "./patient.css"');
  const idxUnified = main.indexOf('import "./unified.css"');
  const idxPrint = main.indexOf('import "./print.css"');
  assert.ok(idxPatient > 0 && idxUnified > idxPatient && idxPrint > idxUnified);
});

test("App, PatientScreen, WardToolbar, PatientQuickActions, and DocumentViewerPane include Sprint 4 a11y and print hooks", () => {
  const app = readSrc("App.tsx");
  assert.ok(app.includes('className="skip-link" href="#main-content"'));
  assert.ok(app.includes('id="main-content" tabIndex={-1}'));
  assert.ok(app.includes('aria-live="polite"'));

  const patient = readSrc("components/PatientScreen.tsx");
  assert.ok(patient.includes('role="tablist"'));
  assert.ok(patient.includes('role="tab"'));
  assert.ok(patient.includes("id={`patient-tab-${tab}`}"));
  assert.ok(patient.includes("aria-selected={activeTab === tab}"));
  assert.ok(patient.includes('role="tabpanel" id="patient-tabpanel" aria-labelledby={`patient-tab-${activeTab}`}'));

  const toolbar = readSrc("components/WardToolbar.tsx");
  assert.ok(toolbar.includes('id="ward-room-strip" className="ward-room-strip" role="group"'));
  assert.ok(toolbar.includes('className="ward-room-toggle-label"'));

  const quick = readSrc("components/PatientQuickActions.tsx");
  assert.ok(quick.includes("იხსნება ახალ ფანჯარაში"));

  const viewer = readSrc("components/DocumentViewerPane.tsx");
  assert.ok(viewer.includes("print-action-btn"));
  assert.ok(viewer.includes("window.print()"));
  assert.ok(viewer.includes("print-only-patient-bar"));
});
