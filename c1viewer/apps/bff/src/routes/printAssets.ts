import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import path from "node:path";

/**
 * Images 1C prints on lab results that must not live in the (public) repository: the lab stamp
 * and each performer's facsimile signature. They are kept on the server in PRINT_ASSETS_DIR
 * (default /etc/medf/print-assets):
 *   lab-stamp.png|jpg                 — the lab stamp
 *   facsimile/<performer name>.png|jpg — e.g. "facsimile/მაია მეფარიშვილი.jpg"
 * `node scripts/extract-print-assets.ts <dir> <lab .mxl saved from 1C>…` fills the folder.
 */
export const DEFAULT_PRINT_ASSETS_DIR = "/etc/medf/print-assets";
const MAX_BYTES = 3 * 1024 * 1024;
const EXT_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

/** File-system-safe performer name: no path characters, single spaces. */
export function facsimileFileStem(name: string): string {
  return name.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\.{2,}/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+\s*/, "");
}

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

export function registerPrintAssetRoutes(app: FastifyInstance, opts: { dir?: string } = {}): void {
  const dir = opts.dir ?? process.env.PRINT_ASSETS_DIR ?? DEFAULT_PRINT_ASSETS_DIR;
  app.get<{ Querystring: { performer?: string } }>("/api/print/lab-assets", async (req, reply) => {
    const performer = String(req.query.performer ?? "").slice(0, 120);
    reply.header("Cache-Control", "private, max-age=300");
    return readLabPrintAssets(dir, performer);
  });
}
