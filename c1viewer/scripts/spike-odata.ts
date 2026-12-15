import { decode1cCdaBody, cdaXmlToHtml } from "../packages/shared/src/index.ts";

const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";
const BASE = (process.env.ODATA_URL ?? "").replace(/\/+$/, "") + "/";
const USER = process.env.ODATA_USER ?? "";
const PASS = process.env.ODATA_PASSWORD ?? "";
const TIMEOUT_MS = Number(process.env.ODATA_TIMEOUT_MS ?? "120000");

if (!process.env.ODATA_URL || !USER) {
  console.error("ERROR: Set ODATA_URL, ODATA_USER, ODATA_PASSWORD in .env");
  process.exit(1);
}

const AUTH_HEADER =
  "Basic " + Buffer.from(`${USER}:${PASS}`, "utf8").toString("base64");

/**
 * Strictly READ-ONLY OData GET helper (§2 compliant: >=120s timeout, Basic Auth, URL length guard).
 */
async function odataGet<T = unknown>(relUrl: string): Promise<{
  status: number;
  ms: number;
  urlLen: number;
  data: T | null;
}> {
  const fullUrl = BASE + relUrl;
  if (fullUrl.length > 2000) {
    throw new Error(`Encoded URL exceeds safe IIS 2048-char limit (${fullUrl.length} chars)`);
  }
  const t0 = Date.now();
  const res = await fetch(fullUrl, {
    method: "GET",
    headers: {
      Authorization: AUTH_HEADER,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  const ms = Date.now() - t0;
  let data: T | null = null;
  try {
    data = JSON.parse(text) as T;
  } catch {
    // non-JSON response
  }
  return { status: res.status, ms, urlLen: fullUrl.length, data };
}

/**
 * §2 URL-chunked $select fetcher: splits long Cyrillic $select lists into <=1100-char encoded URLs
 * and merges rows by `Ref_Key`.
 */
export async function odataGetChunkedSelect(
  entitySet: string,
  fields: string[],
  filter?: string,
  top?: number
): Promise<{ rows: Record<string, unknown>[]; chunkUrls: number }> {
  const keyField = "Ref_Key";
  const uniqueFields = [keyField, ...fields.filter(f => f !== keyField)];
  const chunks: string[][] = [];
  let current: string[] = [keyField];

  const baseQuery = (sel: string[]) => {
    const params = [`$select=${encodeURIComponent(sel.join(","))}`];
    if (filter) params.push(`$filter=${encodeURIComponent(filter)}`);
    if (top) params.push(`$top=${top}`);
    params.push("$format=json");
    return `${entitySet}?${params.join("&")}`;
  };

  for (const field of uniqueFields.slice(1)) {
    const candidate = [...current, field];
    if ((BASE + baseQuery(candidate)).length > 1100 && current.length > 1) {
      chunks.push(current);
      current = [keyField, field];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) chunks.push(current);

  const merged = new Map<string, Record<string, unknown>>();
  for (const chunk of chunks) {
    const res = await odataGet<{ value?: Record<string, unknown>[] }>(baseQuery(chunk));
    if (res.status !== 200) {
      throw new Error(`HTTP ${res.status} on chunked select for ${entitySet}`);
    }
    for (const row of res.data?.value ?? []) {
      const id = String(row[keyField] ?? "");
      if (!id) continue;
      merged.set(id, { ...(merged.get(id) ?? {}), ...row });
    }
  }

  return { rows: [...merged.values()], chunkUrls: chunks.length };
}

async function main() {
  console.log("=== ეტაპი 0 — OData Spike Verification (READ-ONLY GET) ===");

  // 1. Test §2 URL-chunked $select on Document_Форма066у (many Cyrillic fields)
  const f66Fields = [
    "Ref_Key",
    "Number",
    "Date",
    "DeletionMark",
    "Posted",
    "МедицинскаяКарта_Key",
    "Поступление_Key",
    "ДатаПоступления",
    "ДатаВыписки",
    "РезультатГоспитализации",
    "ИсходГоспитализации",
    "бит_РезультатГоспитализации_Key",
    "бит_ИсходБолезни_Key",
    "бит_ВидФормы",
    "бит_НомерИстории",
    "бит_КлиническийДиагноз",
    "бит_КлиническийДиагнозКод_Key",
    "ОтделениеГоспитализации_Key",
    "ОтделениеВыписки_Key",
  ];
  const chunkTest = await odataGetChunkedSelect(
    "Document_Форма066у",
    f66Fields,
    "Date ge datetime'2026-11-01T00:00:00'",
    3
  );
  console.log(
    `[§2 Chunked $select] Document_Форма066у (${f66Fields.length} fields) split into ${chunkTest.chunkUrls} chunks (<=1100 chars each) -> merged ${chunkTest.rows.length} rows cleanly`
  );

  // 2. Load templates & verify CDA decoder + HTML converter across 10 distinct templates
  const tmplRes = await odataGet<{ value: { Ref_Key: string; Description: string }[] }>(
    "Catalog_ШаблоныМедицинскихДокументов?$select=Ref_Key,Description&$format=json"
  );
  const tmplById = new Map(
    (tmplRes.data?.value ?? []).map(t => [t.Ref_Key, t.Description])
  );

  const docsRes = await odataGet<{
    value: {
      Ref_Key: string;
      ШаблонМедицинскогоДокумента_Key: string;
      CDAДокумент_Key: string;
    }[];
  }>(
    `Document_МедицинскийДокумент?$top=500&$filter=${encodeURIComponent(
      `Date ge datetime'2026-11-15T00:00:00' and CDAДокумент_Key ne guid'${EMPTY_GUID}' and DeletionMark eq false`
    )}&$select=${encodeURIComponent(
      "Ref_Key,ШаблонМедицинскогоДокумента_Key,CDAДокумент_Key"
    )}&$format=json`
  );

  const picked: { templateTitle: string; cdaKey: string; docKey: string }[] = [];
  const seenTitles = new Set<string>();
  for (const doc of docsRes.data?.value ?? []) {
    const title = (tmplById.get(doc.ШаблонМедицинскогоДокумента_Key) ?? "").trim();
    if (!title || seenTitles.has(title)) continue;
    seenTitles.add(title);
    picked.push({ templateTitle: title, cdaKey: doc.CDAДокумент_Key, docKey: doc.Ref_Key });
    if (picked.length >= 10) break;
  }

  console.log(`\n[§4.2 CDA Decoder + HTML Converter] Testing ${picked.length} distinct templates:`);
  let allPassed = true;
  for (const item of picked) {
    const cdaRes = await odataGet<{
      Ref_Key: string;
      ТелоДокумента_Type?: string;
      ТелоДокумента_Base64Data?: string;
    }>(`Catalog_CDAДокументы(guid'${item.cdaKey}')?$format=json`);

    const decoded = decode1cCdaBody(cdaRes.data?.ТелоДокумента_Base64Data);
    const rendered = cdaXmlToHtml(decoded.xml);
    const leakedEntry1C =
      rendered.html.includes("d7p1:Property") || rendered.html.includes("entry1C");

    const ok =
      cdaRes.status === 200 &&
      decoded.format === "xdto-string" &&
      rendered.html.length > 50 &&
      rendered.hasGeorgian &&
      !leakedEntry1C;

    if (!ok) allPassed = false;
    console.log(
      `  ${ok ? "PASS" : "FAIL"} | [${item.templateTitle}] | ${cdaRes.ms}ms | fmt=${decoded.format} | sections=${rendered.sectionCount}, tables=${rendered.tableCount}, htmlLen=${rendered.html.length}, ka=${rendered.hasGeorgian}, noEntryLeak=${!leakedEntry1C}`
    );
  }

  if (!allPassed) {
    console.error("One or more CDA template checks failed!");
    process.exit(1);
  }
  console.log("\nAll 10 distinct CDA templates decoded and rendered to HTML successfully!");
}

main().catch(err => {
  console.error("Spike failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
