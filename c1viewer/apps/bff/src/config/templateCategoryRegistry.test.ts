import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TemplateCategoryRegistry } from "./templateCategoryRegistry.ts";

test("TemplateCategoryRegistry: isLab->ლაბორატორია, unmapped->სხვა + warn once, სატესტოო->hidden, fs.watch hot-reload", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tmpl-cat-test-"));
  const cfgFile = path.join(tmpDir, "template-categories.json");
  fs.writeFileSync(
    cfgFile,
    JSON.stringify({
      "ფორმა N IV–100/ა": "ეპიკრიზი და გაწერა",
      "მომსახურებების დანიშვნა": "დანიშნულება",
    }),
    "utf8"
  );

  const warnings: string[] = [];
  const registry = new TemplateCategoryRegistry(cfgFile, {
    info: () => {},
    warn: msg => warnings.push(msg),
    error: () => {},
  });
  registry.startWatching();

  try {
    // 1. isLab=true always -> ლაბორატორია even if template is unmapped
    assert.deepEqual(registry.classify("უცნობი ლაბ შაბლონი", true), {
      hidden: false,
      category: "ლაბორატორია",
    });
    assert.equal(warnings.length, 0);

    // 2. Mapped template
    assert.deepEqual(registry.classify("ფორმა N IV–100/ა", false), {
      hidden: false,
      category: "ეპიკრიზი და გაწერა",
    });

    // 3. სატესტოო is completely hidden
    assert.deepEqual(registry.classify("სატესტოო", false), { hidden: true });
    assert.equal(registry.isHidden("  სატესტოო "), true);

    // 4. Unmapped template -> "სხვა" + warns ONCE even on repeated calls
    assert.deepEqual(registry.classify("ახალი უცნობი ფორმა", false), {
      hidden: false,
      category: "სხვა",
    });
    assert.deepEqual(registry.classify("ახალი უცნობი ფორმა", false), {
      hidden: false,
      category: "სხვა",
    });
    assert.equal(warnings.length, 1);

    // 5. Hot-reload via fs.watch without recreating registry
    fs.writeFileSync(
      cfgFile,
      JSON.stringify({
        "ფორმა N IV–100/ა": "ეპიკრიზი და გაწერა",
        "ახალი უცნობი ფორმა": "კონსულტაცია",
      }),
      "utf8"
    );

    // Wait up to 600ms for fs.watch + 80ms debounce
    let updated = false;
    for (let i = 0; i < 15; i++) {
      await new Promise(r => setTimeout(r, 40));
      const res = registry.classify("ახალი უცნობი ფორმა", false);
      if (!res.hidden && res.category === "კონსულტაცია") {
        updated = true;
        break;
      }
    }
    assert.equal(updated, true, "Expected fs.watch to hot-reload updated JSON");
  } finally {
    registry.stopWatching();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
