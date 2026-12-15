import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  EMPTY_GUID,
  cdaXmlToHtml,
  decode1cCdaBody,
  resetWarnedCdaSectionTitles,
} from "../packages/shared/src/index.ts";
import {
  TemplateCategoryRegistry,
  normalizeTemplateName,
} from "../apps/bff/src/config/templateCategoryRegistry.ts";
import { ODataClient } from "../apps/bff/src/odata/odataClient.ts";

const CHROME_BIN = "/home/dr/.local/bin/google-chrome";

async function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

interface CdaDocRow {
  Ref_Key: string;
  Date: string;
  Пациент_Key: string;
  МедицинскаяКарта_Key: string;
  ШаблонМедицинскогоДокумента_Key: string;
  CDAДокумент_Key: string;
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", ev => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: unknown;
      };
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      }
    });
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs<T>(expression: string): Promise<T> {
    const res = (await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as {
      result?: { value?: T };
      exceptionDetails?: unknown;
    };
    if (res.exceptionDetails) {
      throw new Error("JS eval error: " + JSON.stringify(res.exceptionDetails));
    }
    return res.result?.value as T;
  }
}

function sumRawXmlRowColspans(xml: string): number[] {
  // Extract <tr> blocks ignoring nested tables (1C CDA tables are flat 57-col grids)
  const trs = [...xml.matchAll(/<tr(?:\s[^/>]*)?>([\s\S]*?)<\/tr>|<tr\s*\/>/gi)];
  return trs.map(m => {
    const body = m[1] ?? "";
    const cells = [...body.matchAll(/<t[dh]\b([^>]*?)(?:\/>|>)/gi)];
    return cells.reduce((sum, cm) => {
      const cs = cm[1]!.match(/colspan\s*=\s*["'](\d+)["']/i);
      return sum + (cs ? Math.max(1, Number(cs[1])) : 1);
    }, 0);
  });
}

function sumHtmlRowColspans(html: string): number[] {
  const trs = [...html.matchAll(/<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/gi)];
  return trs.map(m => {
    const body = m[1] ?? "";
    const cells = [...body.matchAll(/<t[dh]\b([^>]*)>/gi)];
    return cells.reduce((sum, cm) => {
      const cs = cm[1]!.match(/colspan="(\d+)"/i);
      return sum + (cs ? Math.max(1, Number(cs[1])) : 1);
    }, 0);
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p))
  );
  return sorted[idx]!;
}

async function main() {
  const odata = new ODataClient({
    baseUrl: process.env.ODATA_URL ?? "",
    username: process.env.ODATA_USER ?? "",
    password: process.env.ODATA_PASSWORD ?? "",
    logger: { info: () => {}, warn: () => {}, error: console.error },
  });

  const registry = new TemplateCategoryRegistry(undefined, {
    info: () => {},
    warn: () => {},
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

  // Rolling 12-month window matching scripts/audit-template-categories.ts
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

  const countByTemplate = new Map<string, number>();
  const samplesByTemplate = new Map<string, CdaDocRow[]>();

  for (const [from, to] of windows) {
    const rows = await odata.getCollection<CdaDocRow>(
      "Document_МедицинскийДокумент",
      {
        filter: `Date ge datetime'${from}' and Date lt datetime'${to}' and DeletionMark eq false and CDAДокумент_Key ne guid'${EMPTY_GUID}'`,
        select: [
          "Ref_Key",
          "Date",
          "Пациент_Key",
          "МедицинскаяКарта_Key",
          "ШаблонМедицинскогоДокумента_Key",
          "CDAДокумент_Key",
        ],
      }
    );

    for (const r of rows) {
      const tName = tmplById.get(r.ШаблонМедицинскогоДокумента_Key) ?? "";
      if (!tName || registry.isHidden(tName)) continue;
      countByTemplate.set(tName, (countByTemplate.get(tName) ?? 0) + 1);

      // Keep a small reservoir across the year (earliest + latest) so we can pick 2 distinct docs per template
      let arr = samplesByTemplate.get(tName);
      if (!arr) {
        arr = [r];
        samplesByTemplate.set(tName, arr);
      } else if (arr.length < 6) {
        arr.push(r);
      } else {
        arr[arr.length - 1] = r;
      }
    }
  }

  const top70Templates = [...countByTemplate.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 70);

  const selectedDocs: Array<{ templateName: string; freq: number; row: CdaDocRow }> = [];
  for (const [tName, freq] of top70Templates) {
    const pool = (samplesByTemplate.get(tName) ?? []).sort((a, b) =>
      b.Date.localeCompare(a.Date)
    );
    if (pool[0]) selectedDocs.push({ templateName: tName, freq, row: pool[0] });
    if (pool.length >= 2) {
      const second = pool[Math.min(pool.length - 1, Math.floor(pool.length / 2))]!;
      if (second.Ref_Key !== pool[0]!.Ref_Key) {
        selectedDocs.push({ templateName: tName, freq, row: second });
      }
    }
  }

  // Save a sample Cathlab-2 document pointer (no PII, GUIDs only) for live UI screenshot test
  const cathlabPool = samplesByTemplate.get("ოპერაციის ოქმი კატლაბი 2") ?? [];
  if (cathlabPool[0]) {
    console.log(
      `Sample [ოპერაციის ოქმი კატლაბი 2]: docId=${cathlabPool[0].Ref_Key} patientId=${cathlabPool[0].Пациент_Key} episodeId=${cathlabPool[0].МедицинскаяКарта_Key}`
    );
  }

  console.log(
    `Selected ${top70Templates.length} top CDA templates -> ${selectedDocs.length} CDA documents for 560px auditBox() regression.`
  );

  // Fetch CDA bodies & render HTML via decodeCda.ts
  resetWarnedCdaSectionTitles();
  const cyrillicWarnings: string[] = [];
  let colspanInvariantCheckedRows = 0;
  let colspanInvariantMismatches = 0;

  const renderedDocs: Array<{
    templateName: string;
    docId: string;
    html: string;
  }> = [];

  for (let i = 0; i < selectedDocs.length; i += 3) {
    const batch = selectedDocs.slice(i, i + 3);
    const results = await Promise.all(
      batch.map(async item => {
        const cda = await odata.getEntityByGuid<{
          Ref_Key: string;
          ТелоДокумента_Base64Data?: string;
        }>("Catalog_CDAДокументы", item.row.CDAДокумент_Key, [
          "Ref_Key",
          "ТелоДокумента_Base64Data",
        ]);
        const decoded = decode1cCdaBody(cda.ТелоДокумента_Base64Data);
        const rendered = cdaXmlToHtml(decoded.xml, {
          warn: msg => cyrillicWarnings.push(`${item.templateName}: ${msg}`),
        });

        // Check colspan sum invariant when no sections were omitted
        const rawSums = sumRawXmlRowColspans(decoded.xml);
        const htmlSums = sumHtmlRowColspans(rendered.html);
        if (rawSums.length === htmlSums.length) {
          for (let rIdx = 0; rIdx < rawSums.length; rIdx++) {
            colspanInvariantCheckedRows++;
            if (rawSums[rIdx] !== htmlSums[rIdx]) {
              colspanInvariantMismatches++;
            }
          }
        } else {
          // If a "Пустая область" 1-row section table was removed, check all surviving rows are 57 (or matching)
          for (const hs of htmlSums) {
            colspanInvariantCheckedRows++;
            if (!rawSums.includes(hs)) colspanInvariantMismatches++;
          }
        }

        return {
          templateName: item.templateName,
          docId: item.row.Ref_Key,
          html: rendered.html,
        };
      })
    );
    renderedDocs.push(...results);
  }

  // Launch headless Chrome and measure every document in a 560px `.cda-sheet` box with production styles.css
  const cssContent = fs.readFileSync(
    path.resolve(process.cwd(), "apps/web/src/styles.css"),
    "utf8"
  );

  const port = 9366;
  const proc = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      `--user-data-dir=/tmp/chrome-cda-audit-${Date.now()}`,
      `--remote-debugging-port=${port}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  try {
    let pageWsUrl: string | null = null;
    for (let i = 0; i < 30; i++) {
      try {
        const list = (await fetch(`http://127.0.0.1:${port}/json/list`).then(r =>
          r.json()
        )) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
        const page = list.find(x => x.type === "page");
        if (page?.webSocketDebuggerUrl) {
          pageWsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // retry
      }
      await sleep(200);
    }
    if (!pageWsUrl) throw new Error("Failed to connect to Chrome CDP");

    const ws = new WebSocket(pageWsUrl);
    await new Promise<void>((res, rej) => {
      ws.addEventListener("open", () => res(), { once: true });
      ws.addEventListener("error", e => rej(new Error(String(e))), {
        once: true,
      });
    });
    const cdp = new CdpSession(ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1200,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const { frameTree } = (await cdp.send("Page.getFrameTree")) as {
      frameTree: { frame: { id: string } };
    };
    await cdp.send("Page.setDocumentContent", {
      frameId: frameTree.frame.id,
      html: `<!DOCTYPE html><html lang="ka"><head><meta charset="utf-8"/><style>${cssContent}</style></head><body><div id="audit-host" class="cda-sheet" style="width:560px;background:#fff;"></div></body></html>`,
    });
    await sleep(150);

    // Inject exact `auditBox` from docs/cda-grid-prototype.js
    await cdp.evalJs(`
      (() => {
        window.__auditBox = function auditBox(box) {
          const ctx = document.createElement("canvas").getContext("2d");
          let broken = 0, tall = 0;
          for (const td of box.querySelectorAll("td,th")) {
            const txt = td.textContent.replace(/\\u00A0/g, " ").trim();
            if (!txt) continue;
            const cs = getComputedStyle(td);
            ctx.font = \`\${cs.fontWeight} \${cs.fontSize} \${cs.fontFamily}\`;
            const avail = td.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            const longest = Math.max(...txt.split(/\\s+/).map(w => ctx.measureText(w).width));
            if (longest > avail + 1) broken++;
            if (td.offsetHeight > parseFloat(cs.lineHeight || 18) * 5 && txt.length < 30) tall++;
          }
          const wraps = [...box.querySelectorAll(".cda-table-wrap")];
          const hscroll = wraps.some(w => w.scrollWidth > w.clientWidth + 1);
          const maxW = wraps.reduce((m, w) => Math.max(m, w.scrollWidth), 0);
          return { broken, tall, hscroll, maxW };
        };
      })()
    `);

    let totalTallCells = 0;
    let docsWithTall = 0;
    let totalBrokenCells = 0;
    let docsWithBroken = 0;
    let docsWithHscroll = 0;
    const maxWidths: number[] = [];
    const hscrollTemplates = new Map<string, number>();
    const tallDetails: string[] = [];
    const brokenDetails: string[] = [];

    for (const doc of renderedDocs) {
      const m = await cdp.evalJs<{
        broken: number;
        tall: number;
        hscroll: boolean;
        maxW: number;
      }>(`
        (() => {
          const host = document.getElementById("audit-host");
          host.innerHTML = ${JSON.stringify(doc.html)};
          return window.__auditBox(host);
        })()
      `);

      totalTallCells += m.tall;
      if (m.tall > 0) {
        docsWithTall++;
        tallDetails.push(`  - [${m.tall}] ${doc.templateName} (${doc.docId})`);
      }
      totalBrokenCells += m.broken;
      if (m.broken > 0) {
        docsWithBroken++;
        brokenDetails.push(`  - [${m.broken}] ${doc.templateName} (${doc.docId})`);
      }
      if (m.hscroll) {
        docsWithHscroll++;
        hscrollTemplates.set(
          doc.templateName,
          Math.max(hscrollTemplates.get(doc.templateName) ?? 0, m.maxW)
        );
      }
      if (m.maxW > 0) maxWidths.push(m.maxW);
    }

    maxWidths.sort((a, b) => a - b);

    console.log("\n=== CDA 560px auditBox() რეგრესიის შედეგები ===");
    console.log(`შაბლონები: ${top70Templates.length} | დოკუმენტები: ${renderedDocs.length}`);
    console.log(
      `colspan-ის ჯამის ინვარიანტი: შემოწმდა ${colspanInvariantCheckedRows} მწკრივი, შეუსაბამობა = ${colspanInvariantMismatches}`
    );
    console.log(
      `1) tall (ვერტიკალური ტექსტი, სამიზნე ≤ 20): სულ უჯრა = ${totalTallCells} (${docsWithTall}/${renderedDocs.length} დოკ.)`
    );
    console.log(
      `2) broken (გაჭრილი სიტყვა, სამიზნე ≤ 25): სულ უჯრა = ${totalBrokenCells} (${docsWithBroken}/${renderedDocs.length} დოკ.)`
    );
    console.log(
      `3) h-scroll (სამიზნე ≤ 25 დოკ.): ${docsWithHscroll}/${renderedDocs.length} დოკ.`
    );
    console.log(
      `4) ცხრილის სიგანე (მედიანა / 90% / მაქს.): ${percentile(maxWidths, 0.5)} / ${percentile(maxWidths, 0.9)} / ${percentile(maxWidths, 1)} px`
    );
    console.log(`5) უთარგმნელი კირილიცური სათაურების warn: ${cyrillicWarnings.length}`);
    for (const w of cyrillicWarnings) console.log(`   WARN: ${w}`);

    if (tallDetails.length > 0) {
      console.log("\ntall დეტალები:");
      for (const line of tallDetails) console.log(line);
    }
    if (brokenDetails.length > 0) {
      console.log("\nbroken დეტალები:");
      for (const line of brokenDetails) console.log(line);
    }
    if (hscrollTemplates.size > 0) {
      console.log("\nh-scroll შაბლონები (>560px):");
      for (const [t, w] of [...hscrollTemplates.entries()].sort((a, b) => b[1] - a[1])) {
        console.log(`  - ${t}: ${w} px`);
      }
    }

    ws.close();

    if (
      colspanInvariantMismatches > 0 ||
      totalTallCells > 20 ||
      totalBrokenCells > 25 ||
      docsWithHscroll > 25
    ) {
      console.error("\n[FAIL] ერთ-ერთი რეგრესიის ზღვარი გადაჭარბებულია!");
      process.exitCode = 1;
    } else {
      console.log("\n[PASS] ყველა რეგრესიის კრიტერიუმი დაკმაყოფილებულია!");
    }
  } finally {
    proc.kill("SIGKILL");
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
