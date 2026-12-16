import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { facsimileFileStem, readLabPrintAssets } from "./printAssets.ts";

test("lab print assets are read from the server folder by performer name, never outside it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assets-"));
  fs.mkdirSync(path.join(dir, "facsimile"));
  const png = Buffer.from("89504e470d0a1a0a0000", "hex");
  fs.writeFileSync(path.join(dir, "lab-stamp.png"), png);
  fs.writeFileSync(path.join(dir, "facsimile", "მაია მეფარიშვილი.jpg"), png);
  fs.writeFileSync(path.join(dir, "secret.png"), png);

  const a = readLabPrintAssets(dir, "  მაია   მეფარიშვილი ");
  assert.match(a.stamp ?? "", /^data:image\/png;base64,/);
  assert.match(a.facsimile ?? "", /^data:image\/jpeg;base64,/);
  assert.equal(readLabPrintAssets(dir, "სხვა პირი").facsimile, null);
  assert.equal(readLabPrintAssets(dir, "../secret").facsimile, null, "no path traversal");
  assert.equal(facsimileFileStem("../../etc/passwd"), "etc passwd");
  assert.equal(readLabPrintAssets(path.join(dir, "missing"), "x").stamp, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("uploading a 1C lab result stores its stamp and the performer's facsimile; status lists them", async () => {
  const { default: Fastify } = await import("fastify");
  const { registerPrintAssetRoutes, saveLabPrintAssets, labPrintAssetsStatus } = await import("./printAssets.ts");
  const { extractLabPrintAssets } = await import("@1c-to-1r/shared/lab-print-assets");
  const { LAB_RESULT_LAYOUT } = await import("@1c-to-1r/shared/lab-result-1c");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assets-"));

  // A filled lab sheet: performer name next to "კვლევა ჩაატარა:", real images in the two slots.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==";
  const filled = structuredClone(LAB_RESULT_LAYOUT);
  filled.pictures = filled.pictures!.map(p => ({ ...p, mime: "image/png", base64: png }));
  for (const r of filled.rows) for (const c of r.cells) if (c.paramName === "performer") { c.text = "სატესტო ლაბორანტი"; delete c.paramName; }
  const extracted = extractLabPrintAssets(filled);
  assert.ok(extracted.stamp);
  assert.equal(extracted.facsimile?.performer, "სატესტო ლაბორანტი");
  assert.deepEqual(saveLabPrintAssets(dir, extracted), { stamp: true, facsimile: "სატესტო ლაბორანტი" });
  assert.deepEqual(labPrintAssetsStatus(dir), { stamp: true, facsimiles: ["სატესტო ლაბორანტი"] });

  const app = Fastify();
  registerPrintAssetRoutes(app, { dir });
  const bad = await app.inject({ method: "POST", url: "/api/print/lab-assets/import", payload: { files: [{ name: "x.mxl", base64: Buffer.from("not an mxl file at all").toString("base64") }] } });
  assert.equal(bad.statusCode, 200);
  assert.ok(bad.json().results[0].error);
  const empty = await app.inject({ method: "POST", url: "/api/print/lab-assets/import", payload: { files: [] } });
  assert.equal(empty.statusCode, 400);
  const status = await app.inject({ method: "GET", url: "/api/print/lab-assets/status" });
  assert.deepEqual(status.json(), { stamp: true, facsimiles: ["სატესტო ლაბორანტი"] });
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
