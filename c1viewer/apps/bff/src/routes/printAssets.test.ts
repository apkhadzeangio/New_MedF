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
