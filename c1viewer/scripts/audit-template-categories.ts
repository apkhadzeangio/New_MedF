import {
  TemplateCategoryRegistry,
  normalizeTemplateName,
} from "../apps/bff/src/config/templateCategoryRegistry.ts";
import { isLabDocumentRow } from "../apps/bff/src/routes/documents.ts";
import { ODataClient } from "../apps/bff/src/odata/odataClient.ts";

async function main() {
  const odata = new ODataClient({
    baseUrl: process.env.ODATA_URL ?? "",
    username: process.env.ODATA_USER ?? "",
    password: process.env.ODATA_PASSWORD ?? "",
    logger: { info: () => {}, warn: () => {}, error: console.error },
  });

  const warnings: string[] = [];
  const registry = new TemplateCategoryRegistry(undefined, {
    info: () => {},
    warn: msg => warnings.push(msg),
    error: console.error,
  });

  const templatesRaw = await odata.getCollection<{
    Ref_Key: string;
    Description: string;
  }>("Catalog_ШаблоныМедицинскихДокументов", {
    select: ["Ref_Key", "Description"],
  });
  const tmplById = new Map(
    templatesRaw.map(t => [t.Ref_Key, normalizeTemplateName(t.Description)])
  );

  // Rolling 12-month window ending today (2025-12-12 .. 2026-12-13)
  const windows: Array<[string, string]> = [
    ["2025-12-12T00:00:00", "2026-01-01T00:00:00"],
    ["2026-01-01T00:00:00", "2026-02-01T00:00:00"],
    ["2026-02-01T00:00:00", "2026-03-01T00:00:00"],
    ["2026-03-01T00:00:00", "2026-04-01T00:00:00"],
    ["2026-04-01T00:00:00", "2026-05-01T00:00:00"],
    ["2026-05-01T00:00:00", "2026-06-01T00:00:00"],
    ["2026-06-01T00:00:00", "2026-07-01T00:00:00"],
    ["2026-07-01T00:00:00", "2026-08-01T00:00:00"],
    ["2026-08-01T00:00:00", "2026-09-01T00:00:00"],
    ["2026-09-01T00:00:00", "2026-10-01T00:00:00"],
    ["2026-10-01T00:00:00", "2026-11-01T00:00:00"],
    ["2026-11-01T00:00:00", "2026-12-01T00:00:00"],
    ["2026-12-01T00:00:00", "2026-12-13T00:00:00"],
  ];

  let totalDocs = 0;
  let hiddenDocs = 0;
  const byCategory = new Map<string, number>();
  const otherBreakdown = new Map<string, number>();

  for (const [from, to] of windows) {
    const rows = await odata.getCollection<{
      ШаблонМедицинскогоДокумента_Key: string;
      CDAДокумент_Key: string;
      бит_Автор_Key: string;
      Ответственный_Key: string;
    }>("Document_МедицинскийДокумент", {
      filter: `Date ge datetime'${from}' and Date lt datetime'${to}' and DeletionMark eq false`,
      select: [
        "ШаблонМедицинскогоДокумента_Key",
        "CDAДокумент_Key",
        "бит_Автор_Key",
        "Ответственный_Key",
      ],
    });

    totalDocs += rows.length;

    for (const r of rows) {
      const isLab = isLabDocumentRow(r);
      const rawTemplate = tmplById.get(r.ШаблонМедицинскогоДокумента_Key) ?? "";
      const res = registry.classify(rawTemplate, isLab);

      if (res.hidden) {
        hiddenDocs++;
        continue;
      }

      byCategory.set(res.category, (byCategory.get(res.category) ?? 0) + 1);
      if (res.category === "სხვა") {
        const label = rawTemplate || "(ცარიელი შაბლონი — Шаблон_Key = 0000…)";
        otherBreakdown.set(label, (otherBreakdown.get(label) ?? 0) + 1);
      }
    }
  }

  console.log("=== ბოლო 12 თვის (12.12.2025 – 12.12.2026) კატეგორიზაციის აუდიტი ===");
  console.log(`სულ დოკუმენტი (DeletionMark = false): ${totalDocs}`);
  console.log(`დამალული („სატესტოო“ და სხვ.): ${hiddenDocs}`);
  console.log("\nკატეგორიების განაწილება:");
  for (const [cat, cnt] of [...byCategory.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  - ${cat}: ${cnt}`);
  }

  const otherTotal = byCategory.get("სხვა") ?? 0;
  console.log(`\n„სხვა“ კატეგორიაში მოხვედრილი დოკუმენტები: ${otherTotal} (${((otherTotal / totalDocs) * 100).toFixed(2)}%)`);
  console.log(`ერთჯერადი warn ლოგების რაოდენობა: ${warnings.length}`);
  for (const [tmpl, cnt] of [...otherBreakdown.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(cnt).padStart(5, " ")}x  ${tmpl}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
