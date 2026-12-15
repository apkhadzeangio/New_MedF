import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import {
  PresetRegistry,
  PresetValidationError,
  defaultFieldsDictPath,
  defaultPresetsDirPath,
  type CatalogCodeLookup,
} from "./presetRegistry.ts";
import { registerPresetRoutes } from "../routes/presets.ts";
import type { ReferenceCache } from "../cache/referenceCache.ts";

const LIVE_CATALOG_FIXTURE: CatalogCodeLookup = {
  findIcd10ByCode(codeRaw: string) {
    const map: Record<string, { refKey: string; code: string; name: string }> = {
      "T82.4": {
        refKey: "7be2a2c7-ae31-11e5-8fd1-bcee7bdf6978",
        code: "T82.4",
        name: "სისხლძარღვოვანი სადიალიზო კათეტერის მექანიკური გართულება",
      },
      "T82.7": {
        refKey: "7be2a2cd-ae31-11e5-8fd1-bcee7bdf6978",
        code: "T82.7",
        name: "გულისა და სისხლძარღვების სხვა საპროთეზო მოწყობილობათა, იმპლანტანტთა და ტრანსპლანტატთა ინფექცია და ანთებითი რეაქცია",
      },
      "T82.8": {
        refKey: "7be2a2ce-ae31-11e5-8fd1-bcee7bdf6978",
        code: "T82.8",
        name: "გულისა და სისხლძარღვების საპროთეზო მოწყობილობათა, იმპლანტანტთა და ტრანსპლანტატთა სხვა დაზუსტებული გართულებები",
      },
      "T85.6": {
        refKey: "880e8c0d-ae31-11e5-8fd1-bcee7bdf6978",
        code: "T85.6",
        name: "სხვა დაზუსტებული შინაგანი საპროთეზო მოწყობილობების, იმპლანტანტებისა და ტრანსპლანტატების მექანიკური გართულება",
      },
      "N18.0": {
        refKey: "c53a01fb-97d8-11f1-8276-000c297bcadb",
        code: "N18.0",
        name: "თირკმლის ქრონიკული დაავადება, ტერმინალური სტადია",
      },
      "N18.5": {
        refKey: "fcf48b9a-ae2c-11e5-8fd1-bcee7bdf6978",
        code: "N18.5",
        name: "თირკმლის ქრონიკული დაავადება, სტადია 5",
      },
    };
    return map[codeRaw.trim().toUpperCase()] ?? null;
  },
  findNcspByCode(codeRaw: string) {
    const map: Record<string, { refKey: string; code: string; name: string }> = {
      PHXA50: {
        refKey: "b3592990-ae35-11e5-8fd1-bcee7bdf6978",
        code: "PHXA50",
        name: "ორსანათურიანი დიალიზის კათეტერის შეყვანა ან გამოცვლა (PHXA50)",
      },
    };
    return map[codeRaw.trim().toUpperCase()] ?? null;
  },
  findTemplateIdByPrefix(prefix: string) {
    const map: Record<string, string> = {
      "7e669975": "7e669975-0000-11e6-8000-bcee7bdf6978",
      "05766c81": "05766c81-0000-11e6-8000-bcee7bdf6978",
      "7b796165": "7b796165-0000-11e6-8000-bcee7bdf6978",
      ffc257c8: "ffc257c8-0000-11e6-8000-bcee7bdf6978",
      "1eb34062": "1eb34062-0000-11e6-8000-bcee7bdf6978",
    };
    return map[prefix] ?? null;
  },
};

function baseValues(overrides?: Record<string, string>): Record<string, string> {
  return {
    მხარე: "მარჯვენა",
    კათეტერი: "Medcomp",
    სიგრძე: "28",
    ოპერაციის_თარიღი: "12.12.2026",
    დიალიზის_თარიღი: "12.12.2026",
    გაწერის_თარიღი: "13.12.2026",
    AD: "130/80",
    P: "76",
    t: "36.6",
    R: "17",
    დოზები: "",
    დანიშნულება: "Tab. Amlodipine 5 მგ — 1 ტაბ. დღეში ერთხელ.",
    ...overrides,
  };
}

test("PresetRegistry: exhaustive 5x2x2x3 = 60 combinations leave zero '{{' and keep ЛекарственныеНазначения empty []", () => {
  const registry = new PresetRegistry();
  assert.equal(registry.size, 1);

  const scenarios = ["T82.4", "T82.8", "T82.7", "N18.0", "T85.6"];
  const sides = ["მარჯვენა", "მარცხენა"];
  const catheters = ["Medcomp", "Merit"];
  const lengths = ["24", "28", "32"];

  let comboCount = 0;

  for (const scenario of scenarios) {
    for (const side of sides) {
      for (const catheter of catheters) {
        for (const length of lengths) {
          comboCount++;
          const res = registry.renderPreset(
            "quinton_jugular",
            {
              cardId: "card-test-guid",
              scenario,
              values: baseValues({
                მხარე: side,
                კათეტერი: catheter,
                სიგრძე: length,
              }),
            },
            LIVE_CATALOG_FIXTURE
          );

          assert.equal(
            res.warnings.length,
            0,
            `Unexpected warnings for ${scenario}/${side}/${catheter}/${length}: ${res.warnings.join("; ")}`
          );
          assert.equal(res.documents.length, 5);
          assert.deepEqual(
            res.documents.map(d => d.key),
            ["mkurnali", "preop", "catlab2", "diary", "f100a"]
          );

          for (const doc of res.documents) {
            assert.equal(doc.posted, false);
            assert.ok(
              !JSON.stringify(doc.thinApiFields).includes("{{"),
              `Leftover {{ in thinApiFields of ${doc.key} (${scenario}/${side}/${catheter}/${length})`
            );

            for (const f of doc.fields) {
              assert.ok(
                !f.name.includes("{{"),
                `Leftover {{ in field name ${doc.key}.${f.name}`
              );
              assert.ok(
                !f.displayText.includes("{{"),
                `Leftover {{ in displayText ${doc.key}.${f.name}`
              );
              assert.ok(
                !f.copyText.includes("{{"),
                `Leftover {{ in copyText ${doc.key}.${f.name}`
              );
              assert.ok(
                !JSON.stringify(f.value).includes("{{"),
                `Leftover {{ in value ${doc.key}.${f.name}`
              );

              if (f.name === "ЛекарственныеНазначения") {
                assert.deepEqual(f.value, []);
                assert.deepEqual(doc.thinApiFields["ЛекарственныеНазначения"], []);
              }
            }
          }

          // Verify diary & f100a explicitly carry ЛекарственныеНазначения = []
          const diaryDoc = res.documents.find(d => d.key === "diary")!;
          const f100aDoc = res.documents.find(d => d.key === "f100a")!;
          assert.deepEqual(diaryDoc.thinApiFields["ЛекарственныеНазначения"], []);
          assert.deepEqual(f100aDoc.thinApiFields["ЛекарственныеНазначения"], []);
        }
      }
    }
  }

  assert.equal(comboCount, 60);
});

test("PresetRegistry: საცობი lookup table for all 6 pairs + doctor manual override", () => {
  const registry = new PresetRegistry();
  const expectedLocks: Record<string, string> = {
    "Medcomp|24": "2.0–2.0",
    "Medcomp|28": "2.0–2.0",
    "Medcomp|32": "2.2–2.2",
    "Merit|24": "2.0–2.1",
    "Merit|28": "2.2–2.3",
    "Merit|32": "2.3–2.4",
  };

  for (const [pair, expected] of Object.entries(expectedLocks)) {
    const [catheter, length] = pair.split("|");
    const res = registry.renderPreset("quinton_jugular", {
      scenario: "T82.4",
      values: baseValues({ კათეტერი: catheter!, სიგრძე: length! }),
    });
    assert.equal(res.resolvedVariables["საცობი"], expected);

    const catlab = res.documents.find(d => d.key === "catlab2")!;
    const intervention = String(catlab.thinApiFields["Intervention"]);
    assert.ok(
      intervention.includes(`ჰეპარინის საცობი (${expected} მლ)`),
      `Expected ${expected} in catlab2.Intervention for ${pair}`
    );
  }

  // Doctor manual override of საცობი
  const overridden = registry.renderPreset("quinton_jugular", {
    scenario: "T82.4",
    values: baseValues({
      კათეტერი: "Merit",
      სიგრძე: "24",
      საცობი: "2.1–2.1",
    }),
  });
  assert.equal(overridden.resolvedVariables["საცობი"], "2.1–2.1");
  const f100a = overridden.documents.find(d => d.key === "f100a")!;
  assert.ok(
    String(f100a.thinApiFields["ЛечебныеТрудовыеРекомендации"]).includes(
      "(Merit 24 cm: 2.1–2.1 მლ)"
    )
  );
});

test("PresetRegistry: O1/P1 access checkbox, dextra/sinistra, მარცხენამხრივი, single-line dx, and ESRD N18.5 vs N18.0", () => {
  const registry = new PresetRegistry();

  // Left side + T82.4 (has N18.5 secondary)
  const leftRes = registry.renderPreset(
    "quinton_jugular",
    {
      scenario: "T82.4",
      values: baseValues({ მხარე: "მარცხენა" }),
    },
    LIVE_CATALOG_FIXTURE
  );

  const mkurnaliLeft = leftRes.documents.find(d => d.key === "mkurnali")!;
  assert.equal(
    mkurnaliLeft.thinApiFields["Жалобы"],
    "პაციენტი ჩივილებს არ აღნიშნავს."
  );
  assert.ok(
    String(mkurnaliLeft.thinApiFields["DS"]).startsWith(
      "მარცხენამხრივი ტრანსიუგულარული დროებითი სადიალიზო კათეტერის თრომბოზი (T82.4)"
    )
  );
  assert.ok(
    String(mkurnaliLeft.thinApiFields["AnamnesisMorbi"]).includes(
      "v. jugularis interna sinistra"
    )
  );

  const catlabLeft = leftRes.documents.find(d => d.key === "catlab2")!;
  assert.equal(catlabLeft.thinApiFields["P1"], true);
  assert.equal(catlabLeft.thinApiFields["O1"], undefined);
  assert.equal(catlabLeft.thinApiFields["A11"], "ტრანსიუგულარული მარცხენა");
  assert.equal(
    catlabLeft.thinApiFields["Диагноз"],
    "მარცხენამხრივი ტრანსიუგულარული დროებითი სადიალიზო კათეტერის თრომბოზი (T82.4)"
  );
  assert.deepEqual(catlabLeft.thinApiFields["NCSP_Таблица"], [
    {
      NCSP: "b3592990-ae35-11e5-8fd1-bcee7bdf6978",
      code: "PHXA50",
      name: "ორსანათურიანი დიალიზის კათეტერის შეყვანა ან გამოცვლა (PHXA50)",
    },
  ]);

  const f100Left = leftRes.documents.find(d => d.key === "f100a")!;
  assert.equal(
    f100Left.thinApiFields["СопутствующиеЗаболевания"],
    "თირკმლის ქრონიკული დაავადება, ტერმინალური სტადია, პროგრამული დიალიზი (N18.5)"
  );
  assert.deepEqual(f100Left.thinApiFields["ICD10Сопут_Таблица"], [
    {
      ICD10: "fcf48b9a-ae2c-11e5-8fd1-bcee7bdf6978",
      code: "N18.5",
      name: "თირკმლის ქრონიკული დაავადება, სტადია 5",
    },
  ]);

  // Right side + N18.0 (no icdSecondary, transfers N18.0 symptoms into mkurnali.Жалобы too)
  const rightN180 = registry.renderPreset(
    "quinton_jugular",
    {
      scenario: "N18.0",
      values: baseValues({ მხარე: "მარჯვენა" }),
    },
    LIVE_CATALOG_FIXTURE
  );
  const mkurnaliN180 = rightN180.documents.find(d => d.key === "mkurnali")!;
  const preopN180 = rightN180.documents.find(d => d.key === "preop")!;
  assert.equal(
    mkurnaliN180.thinApiFields["Жалобы"],
    "პაციენტი უჩივის ზოგად სისუსტეს, ადინამიას, გულისრევასა და ღებინებას."
  );
  assert.equal(
    preopN180.thinApiFields["Жалобы"],
    "პაციენტი უჩივის ზოგად სისუსტეს, ადინამიას, გულისრევასა და ღებინებას."
  );

  const detail = registry.getPresetDetail("quinton_jugular")!;
  assert.ok(
    detail.variables.some(
      v => v.name === "გაწერის_თარიღი" && v.type === "date" && v.required
    )
  );

  const catlabRight = rightN180.documents.find(d => d.key === "catlab2")!;
  assert.equal(catlabRight.thinApiFields["O1"], true);
  assert.equal(catlabRight.thinApiFields["P1"], undefined);
  assert.equal(catlabRight.thinApiFields["A11"], "ტრანსიუგულარული მარჯვენა");

  const f100N180 = rightN180.documents.find(d => d.key === "f100a")!;
  assert.equal(f100N180.thinApiFields["СопутствующиеЗаболевания"], "");
  assert.deepEqual(f100N180.thinApiFields["ICD10Сопут_Таблица"], []);
});

test("POST /api/presets/:id/render returns 400 on missing AD/P/t/R or invalid scenario (0 calls to 1C)", async () => {
  const registry = new PresetRegistry();
  const app = Fastify();
  const fakeCache = {
    status: "ready",
    data: {
      icd10ByCode: new Map(),
      ncspByCode: new Map(),
      templatesById: new Map(),
    },
  } as unknown as ReferenceCache;

  registerPresetRoutes(app, { cache: fakeCache, presets: registry });

  // Individual missing vitals
  for (const vital of ["AD", "P", "t", "R"] as const) {
    const vals = baseValues({ [vital]: "   " });
    const resp = await app.inject({
      method: "POST",
      url: "/api/presets/quinton_jugular/render",
      payload: { scenario: "T82.4", values: vals },
    });
    assert.equal(resp.statusCode, 400, `Expected 400 when ${vital} is empty`);
    const body = resp.json() as { error: string; missingFields: string[] };
    assert.deepEqual(body.missingFields, [vital]);
  }

  // All 4 vitals missing
  const allMissingResp = await app.inject({
    method: "POST",
    url: "/api/presets/quinton_jugular/render",
    payload: {
      scenario: "T82.4",
      values: baseValues({ AD: "", P: "", t: "", R: "" }),
    },
  });
  assert.equal(allMissingResp.statusCode, 400);
  assert.deepEqual(allMissingResp.json().missingFields, ["AD", "P", "t", "R"]);

  // Invalid scenario code -> 400
  const badScenarioResp = await app.inject({
    method: "POST",
    url: "/api/presets/quinton_jugular/render",
    payload: {
      scenario: "INVALID_ICD",
      values: baseValues(),
    },
  });
  assert.equal(badScenarioResp.statusCode, 400);

  await app.close();
});

test("PresetRegistry validation rejects presets with unknown field, unknown {{ცვლადი}}, or non-empty ЛекарственныеНазначения", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "preset-reg-test-"));
  const errors: string[] = [];
  const logger = {
    info: () => {},
    warn: () => {},
    error: (msg: string) => errors.push(msg),
  };

  try {
    const validRaw = JSON.parse(
      fs.readFileSync(
        path.join(defaultPresetsDirPath(), "quinton_v1.json"),
        "utf8"
      )
    );

    // Case 1: Unknown field name in mkurnali
    const badFieldPreset = structuredClone(validRaw);
    badFieldPreset.id = "bad_field";
    badFieldPreset.fields.mkurnali.NonExistentField123 = "ტესტი";
    fs.writeFileSync(
      path.join(tmpDir, "bad_field.json"),
      JSON.stringify(badFieldPreset),
      "utf8"
    );

    // Case 2: Unknown {{ცვლადი}} in preop
    const badVarPreset = structuredClone(validRaw);
    badVarPreset.id = "bad_var";
    badVarPreset.fields.preop.Жалобы = "პაციენტი {{უცნობი_ცვლადი}}";
    fs.writeFileSync(
      path.join(tmpDir, "bad_var.json"),
      JSON.stringify(badVarPreset),
      "utf8"
    );

    // Case 3: Non-empty ЛекарственныеНазначения
    const badMedPreset = structuredClone(validRaw);
    badMedPreset.id = "bad_med";
    badMedPreset.fields.f100a.ЛекарственныеНазначения = [{ Назначение: "x" }];
    fs.writeFileSync(
      path.join(tmpDir, "bad_med.json"),
      JSON.stringify(badMedPreset),
      "utf8"
    );

    const reg = new PresetRegistry({
      presetsDir: tmpDir,
      fieldsDictPath: defaultFieldsDictPath(),
      logger,
    });

    assert.equal(reg.size, 0, "No invalid preset may be loaded");
    assert.equal(errors.length, 3);
    assert.ok(errors.some(e => e.includes("NonExistentField123")));
    assert.ok(errors.some(e => e.includes("{{უცნობი_ცვლადი}}")));
    assert.ok(errors.some(e => e.includes("ЛекарственныеНазначения")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Snapshot: T82.4 / მარჯვენა / Medcomp 28 matches doctor review snapshot file", () => {
  const registry = new PresetRegistry();
  const rendered = registry.renderPreset(
    "quinton_jugular",
    {
      cardId: "snapshot-card-t82-4",
      scenario: "T82.4",
      values: {
        მხარე: "მარჯვენა",
        კათეტერი: "Medcomp",
        სიგრძე: "28",
        ოპერაციის_თარიღი: "12.12.2026",
        დიალიზის_თარიღი: "12.12.2026",
        გაწერის_თარიღი: "13.12.2026",
        AD: "130/80",
        P: "76",
        t: "36.6",
        R: "17",
        დოზები: "12.4 მგრ | 1.85 გრ·სმ² | 00:42 | 15 მლ",
        დანიშნულება:
          "Tab. Amlodipine 5 მგ — 1 ტაბ. დღეში ერთხელ (არტერიული წნევის კონტროლით).",
      },
    },
    LIVE_CATALOG_FIXTURE
  );

  assert.equal(rendered.warnings.length, 0);
  assert.equal(rendered.documents.length, 5);

  const snapshotDir = path.join(defaultPresetsDirPath(), "snapshots");
  const snapshotJsonPath = path.join(
    snapshotDir,
    "quinton_T82.4_right_Medcomp28.json"
  );
  const snapshotMdPath = path.join(
    snapshotDir,
    "quinton_T82.4_right_Medcomp28.md"
  );

  const expectedJson = JSON.stringify(rendered, null, 2) + "\n";

  if (!fs.existsSync(snapshotJsonPath) || process.env.UPDATE_SNAPSHOTS === "1") {
    fs.mkdirSync(snapshotDir, { recursive: true });
    fs.writeFileSync(snapshotJsonPath, expectedJson, "utf8");

    const mdLines: string[] = [
      "# სნაპშოტი ექიმის შესამოწმებლად — `quinton_jugular` (`v1.1-draft`)",
      "",
      "- **სცენარი:** `T82.4` — არსებული სადიალიზო კათეტერის მექანიკური დისფუნქცია (თრომბოზი)",
      "- **მხარე:** `მარჯვენა` (`dextra`, წვდომა: `O1 = true`, `A11 = ტრანსიუგულარული მარჯვენა`)",
      "- **კათეტერი და სიგრძე:** `Medcomp` · `28 სმ` → **ჰეპარინის საცობი:** `2.0–2.0 მლ`",
      "- **თარიღები:** ოპერაცია `12.12.2026` · დიალიზი `12.12.2026` · გაწერა `13.12.2026`",
      "- **სასიცოცხლო მაჩვენებლები:** `AD = 130/80` · `P = 76` · `t° = 36.6` · `R = 17`",
      "- **დოზები:** `12.4 მგრ | 1.85 გრ·სმ² | 00:42 | 15 მლ`",
      "- **ჩაწერის სტატუსი (ეტაპი 1):** მხოლოდ წაკითხვა/კოპირება (`Posted = false`, `ЛекарственныеНазначения = []` ყველგან)",
      "",
      "---",
      "",
    ];

    rendered.documents.forEach((doc, idx) => {
      mdLines.push(
        `## ${idx + 1}. ${doc.templateName} (\`${doc.key}\`, შაბლონი \`${doc.template}\`)`
      );
      mdLines.push("");
      for (const f of doc.fields) {
        mdLines.push(`### ${f.label} (\`${f.name}\`)`);
        if (f.refs && f.refs.length > 0) {
          for (const r of f.refs) {
            mdLines.push(
              `- **1C ცნობარი (\`${r.catalog}\`):** \`${r.code}\` → \`${r.refKey}\` (${r.name})`
            );
          }
        }
        mdLines.push("```text");
        mdLines.push(f.displayText);
        mdLines.push("```");
        mdLines.push("");
      }
      mdLines.push("---");
      mdLines.push("");
    });

    fs.writeFileSync(snapshotMdPath, mdLines.join("\n"), "utf8");
  }

  const savedJson = fs.readFileSync(snapshotJsonPath, "utf8");
  assert.equal(savedJson, expectedJson);
  assert.ok(fs.existsSync(snapshotMdPath));
});

test("PresetRegistry fs.watch hot-reloads valid preset updates without BFF restart", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "preset-watch-test-"));
  const reg = new PresetRegistry({
    presetsDir: tmpDir,
    fieldsDictPath: defaultFieldsDictPath(),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });

  try {
    assert.equal(reg.size, 0);
    reg.startWatching();

    const validRaw = JSON.parse(
      fs.readFileSync(
        path.join(defaultPresetsDirPath(), "quinton_v1.json"),
        "utf8"
      )
    );
    validRaw.id = "quinton_hot_reload_copy";
    fs.writeFileSync(
      path.join(tmpDir, "hot.json"),
      JSON.stringify(validRaw),
      "utf8"
    );

    // Wait up to 800ms for fs.watch debounce (80ms)
    const deadline = Date.now() + 800;
    while (reg.size === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 40));
    }
    assert.equal(reg.size, 1);
    assert.ok(reg.getPresetDetail("quinton_hot_reload_copy") !== null);
  } finally {
    reg.stopWatching();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
