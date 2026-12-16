import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { parseMxl } from "@1c-to-1r/shared";
import {
  extractLabPrintAssets,
  facsimileFileStem,
  type ExtractedLabPrintAssets,
} from "@1c-to-1r/shared/lab-print-assets";

export { facsimileFileStem };

/**
 * Images 1C prints on lab results that must not live in the (public) repository: the lab stamp
 * and each performer's facsimile signature. They are kept on the server in PRINT_ASSETS_DIR
 * (default /etc/medf/print-assets):
 *   lab-stamp.png|jpg                  — the lab stamp
 *   facsimile/<performer name>.png|jpg — e.g. "facsimile/მაია მეფარიშვილი.jpg"
 * They are taken out of lab results saved from 1C (.mxl), uploaded from the print window
 * (POST /api/print/lab-assets/import) or with scripts/extract-print-assets.ts.
 */
export const DEFAULT_PRINT_ASSETS_DIR = "/etc/medf/print-assets";
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_IMPORT_FILES = 40;
const EXT_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
const MIME_EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg" };

function readImage(dir: string, stem: string): string | null {
  for (const ext of Object.keys(EXT_MIME)) {
    const file = path.join(dir, stem + ext);
    if (path.dirname(file) !== path.resolve(dir)) continue;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size === 0 || st.size > MAX_BYTES) continue;
      return `data:${EXT_MIME[ext]};base64,${fs.readFileSync(file).toString("base64")}`;
    } catch { /* not there */ }
  }
  return null;
}

export function readLabPrintAssets(baseDir: string, performer: string): { stamp: string | null; facsimile: string | null } {
  const dir = path.resolve(baseDir);
  const stem = facsimileFileStem(performer);
  return {
    stamp: readImage(dir, "lab-stamp"),
    facsimile: stem ? readImage(path.join(dir, "facsimile"), stem) : null,
  };
}

/** What is on the server: whether the stamp is there, and whose facsimiles. */
export function labPrintAssetsStatus(baseDir: string): { stamp: boolean; facsimiles: string[] } {
  const dir = path.resolve(baseDir);
  let facsimiles: string[] = [];
  try {
    facsimiles = fs.readdirSync(path.join(dir, "facsimile"))
      .filter(f => EXT_MIME[path.extname(f).toLowerCase()])
      .map(f => f.slice(0, -path.extname(f).length).normalize("NFC"))
      .sort((a, b) => a.localeCompare(b, "ka"));
  } catch { /* no folder yet */ }
  return { stamp: readImage(dir, "lab-stamp") !== null, facsimiles: [...new Set(facsimiles)] };
}

/** Writes a file atomically (temp + rename), replacing other extensions of the same image. */
function writeImage(dir: string, stem: string, mime: string, base64: string): void {
  const ext = MIME_EXT[mime];
  const bytes = Buffer.from(base64, "base64");
  if (!ext || bytes.length === 0 || bytes.length > MAX_BYTES) return;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, stem + ext);
  if (path.dirname(target) !== path.resolve(dir)) return;
  const tmp = path.join(dir, `.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, bytes, { mode: 0o640 });
  fs.renameSync(tmp, target);
  for (const other of Object.keys(EXT_MIME)) {
    const f = path.join(dir, stem + other);
    if (f !== target) fs.rmSync(f, { force: true });
  }
}

export function saveLabPrintAssets(baseDir: string, a: ExtractedLabPrintAssets): { stamp: boolean; facsimile: string | null } {
  const dir = path.resolve(baseDir);
  let facsimile: string | null = null;
  if (a.stamp) writeImage(dir, "lab-stamp", a.stamp.mime, a.stamp.base64);
  if (a.facsimile) {
    const stem = facsimileFileStem(a.facsimile.performer);
    if (stem) {
      writeImage(path.join(dir, "facsimile"), stem, a.facsimile.mime, a.facsimile.base64);
      facsimile = stem;
    }
  }
  return { stamp: Boolean(a.stamp), facsimile };
}

export function registerPrintAssetRoutes(app: FastifyInstance, opts: { dir?: string } = {}): void {
  const dir = opts.dir ?? process.env.PRINT_ASSETS_DIR ?? DEFAULT_PRINT_ASSETS_DIR;

  app.get<{ Querystring: { performer?: string } }>("/api/print/lab-assets", async (req, reply) => {
    const performer = String(req.query.performer ?? "").slice(0, 120);
    reply.header("Cache-Control", "no-store");
    return readLabPrintAssets(dir, performer);
  });

  app.get("/api/print/lab-assets/status", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return labPrintAssetsStatus(dir);
  });

  // Lab results saved from 1C (.mxl, base64): their stamp and facsimiles are stored on the server.
  app.post<{ Body: { files?: Array<{ name?: string; base64?: string }> } }>(
    "/api/print/lab-assets/import",
    { bodyLimit: 32 * 1024 * 1024 },
    async (req, reply) => {
      const files = Array.isArray(req.body?.files) ? req.body.files.slice(0, MAX_IMPORT_FILES) : [];
      if (files.length === 0) return reply.status(400).send({ error: "ფაილი არ არის არჩეული" });
      const results: Array<{ name: string; stamp: boolean; facsimile: string | null; error?: string }> = [];
      for (const f of files) {
        const name = String(f.name ?? "").slice(0, 200);
        try {
          const bytes = Buffer.from(String(f.base64 ?? ""), "base64");
          if (bytes.length < 16 || bytes.length > 8 * 1024 * 1024) throw new Error("ფაილი ცარიელია ან ძალიან დიდია");
          const extracted = extractLabPrintAssets(parseMxl(new Uint8Array(bytes)));
          if (!extracted.stamp && !extracted.facsimile) throw new Error("ბეჭედი ან ხელმოწერა ვერ მოიძებნა (საჭიროა 1C-დან შენახული ლაბორატორიული .mxl)");
          results.push({ name, ...saveLabPrintAssets(dir, extracted) });
        } catch (err) {
          const message = err instanceof Error ? err.message : "ფაილი ვერ დამუშავდა";
          if (/EACCES|EPERM|EROFS/.test(message)) {
            return reply.status(500).send({ error: `სერვერზე საქაღალდეში ჩაწერა ვერ ხერხდება (${dir})` });
          }
          results.push({ name, stamp: false, facsimile: null, error: message });
        }
      }
      return { results, status: labPrintAssetsStatus(dir) };
    }
  );
}
