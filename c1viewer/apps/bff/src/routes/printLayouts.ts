import type { FastifyInstance } from "fastify";
import {
  extractMxlFromEpf,
  parseMxl,
  unwrapValueStorage,
  type PrintTemplateLayoutResponse,
  type PrintTemplateSlug,
  type PrintTemplateSummary,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_PRINT_LAYOUT_TTL_MS = 6 * 3_600_000;
const MAX_PRINT_LAYOUT_CACHE = 40;
const MAX_GEN_KEYS = 200;

export const ANGIOLOGY_PRINT_TEMPLATES: readonly {
  slug: PrintTemplateSlug;
  /** First 8 hex digits of the template's Ref_Key in Catalog_ШаблоныМедицинскихДокументов. */
  prefix: string;
  fallbackTitle: string;
  /** Used when the Ref_Key is not known: the template is found by its title in 1C. */
  titleRe?: RegExp;
}[] = [
  { slug: "mkurnali", prefix: "7e669975", fallbackTitle: "მკურნალი ექიმის ჩანაწერი" },
  { slug: "preop", prefix: "05766c81", fallbackTitle: "წინასაოპერაციო ეპიკრიზი" },
  { slug: "catlab2", prefix: "7b796165", fallbackTitle: "ოპერაციის ოქმი (კატლაბი)" },
  { slug: "opnew", prefix: "1eb75733", fallbackTitle: "ოპერაციის ოქმი" },
  { slug: "diary", prefix: "ffc257c8", fallbackTitle: "დღიური" },
  { slug: "f100a", prefix: "1eb34062", fallbackTitle: "ფორმა N IV–100/ა" },
  { slug: "echo", prefix: "", fallbackTitle: "ტრანსთორაკალური ექოკარდიოგრაფია", titleRe: /ტრანსთორაკალ|ექოკარდიოგრაფ/i },
];

interface RawTemplateEntity {
  Ref_Key: string;
  Description?: string;
  DataVersion?: string;
  DeletionMark?: boolean;
  Шаблон_Base64Data?: string;
}

class PrintLayoutError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "PrintLayoutError";
    this.statusCode = statusCode;
  }
}

function classifyODataError(err: unknown): "not-found" | "timeout" | "upstream" {
  const msg = err instanceof Error ? err.message : String(err);
  if (/HTTP\s+404\b/i.test(msg)) return "not-found";
  if (/timeout|aborted|HTTP\s+504\b/i.test(msg)) return "timeout";
  return "upstream";
}

function findTemplateByPrefix(
  templatesById: Map<string, string>,
  prefix: string,
  titleRe?: RegExp
): { id: string; title: string } | null {
  const p = prefix.toLowerCase();
  if (p) {
    for (const [id, desc] of templatesById.entries()) {
      if (id.toLowerCase().startsWith(p)) return { id: id.toLowerCase(), title: desc.trim() };
    }
  }
  if (titleRe) {
    const hits = [...templatesById.entries()]
      .filter(([, desc]) => titleRe.test(desc))
      .sort((a, b) => a[1].trim().length - b[1].trim().length || a[0].localeCompare(b[0]));
    if (hits[0]) return { id: hits[0][0].toLowerCase(), title: hits[0][1].trim() };
  }
  return null;
}

/**
 * Strictly READ-ONLY EPF MOXCEL print template catalog & layout routes:
 * - `GET /api/print/templates`
 * - `GET /api/print/templates/:slugOrKey`
 */
export function registerPrintLayoutRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; odata: ODataClient; layoutTtlMs?: number; now?: () => number }
): void {
  const { cache, odata, layoutTtlMs = DEFAULT_PRINT_LAYOUT_TTL_MS, now = () => Date.now() } = deps;

  const layoutCache = new Map<string, { expiresAt: number; data: PrintTemplateLayoutResponse }>();
  const inFlight = new Map<string, Promise<PrintTemplateLayoutResponse | null>>();
  const refreshInFlight = new Map<string, Promise<PrintTemplateLayoutResponse | null>>();
  const generation = new Map<string, number>();

  function putLayoutCache(templateId: string, data: PrintTemplateLayoutResponse): void {
    if (layoutCache.size >= MAX_PRINT_LAYOUT_CACHE && !layoutCache.has(templateId)) {
      const oldest = layoutCache.keys().next().value;
      if (oldest) layoutCache.delete(oldest);
    }
    layoutCache.set(templateId, { expiresAt: now() + layoutTtlMs, data });
  }

  function bumpGen(key: string): void {
    if (!generation.has(key) && generation.size >= MAX_GEN_KEYS) {
      const oldest = generation.keys().next().value;
      if (oldest) generation.delete(oldest);
    }
    generation.set(key, (generation.get(key) ?? 0) + 1);
  }

  function resolveSlugOrKey(
    rawParam: string
  ): { slug: string; templateId: string; fallbackTitle: string } | "invalid" | "not-found" {
    const clean = rawParam.trim().toLowerCase();
    const snap = cache.data;

    const known = ANGIOLOGY_PRINT_TEMPLATES.find(t => t.slug === clean);
    if (known) {
      const hit = findTemplateByPrefix(snap.templatesById, known.prefix, known.titleRe);
      if (!hit) return "not-found";
      return { slug: known.slug, templateId: hit.id, fallbackTitle: hit.title || known.fallbackTitle };
    }
    if (GUID_RE.test(clean)) {
      const matchedDef = ANGIOLOGY_PRINT_TEMPLATES.find(t => t.prefix && clean.startsWith(t.prefix));
      const title =
        snap.templatesById.get(clean) ??
        [...snap.templatesById.entries()].find(([k]) => k.toLowerCase() === clean)?.[1] ??
        matchedDef?.fallbackTitle ?? "";
      return { slug: matchedDef?.slug ?? clean, templateId: clean, fallbackTitle: title.trim() };
    }
    return "invalid";
  }

  async function fetchLayoutLive(
    slug: string,
    templateId: string,
    fallbackTitle: string
  ): Promise<PrintTemplateLayoutResponse | null> {
    let entity: RawTemplateEntity;
    try {
      entity = await odata.getEntityByGuid<RawTemplateEntity>(
        "Catalog_ШаблоныМедицинскихДокументов",
        templateId,
        ["Ref_Key", "Description", "DataVersion", "DeletionMark", "Шаблон_Base64Data"]
      );
    } catch (err) {
      const kind = classifyODataError(err);
      if (kind === "not-found") return null;
      if (kind === "timeout") {
        throw new PrintLayoutError(504, "1C სერვერიდან შაბლონის მიღების დრო ამოიწურა");
      }
      throw new PrintLayoutError(502, "1C სერვერთან კავშირის შეცდომა შაბლონის წაკითხვისას");
    }
    if (!entity || entity.DeletionMark || !entity.Шаблон_Base64Data) return null;

    let layout;
    try {
      const primary = extractMxlFromEpf(unwrapValueStorage(entity.Шаблон_Base64Data))[0];
      if (!primary) return null;
      layout = parseMxl(primary.mxlBuffer);
    } catch {
      throw new PrintLayoutError(422, "შაბლონის მაკეტის დამუშავება ვერ მოხერხდა");
    }

    return {
      slug,
      templateId,
      title: (entity.Description ?? "").trim() || fallbackTitle || slug,
      layout,
      fetchedAt: new Date(now()).toISOString(),
    };
  }

  app.get("/api/print/templates", async (_req, reply) => {
    if (cache.status !== "ready") return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    const snap = cache.data;
    const nowMs = now();
    const items: PrintTemplateSummary[] = ANGIOLOGY_PRINT_TEMPLATES.flatMap(def => {
      const hit = findTemplateByPrefix(snap.templatesById, def.prefix, def.titleRe);
      // Templates known only by title are listed once 1C actually has them.
      if (!hit && !def.prefix) return [];
      const templateId = hit?.id ?? "";
      const cached = templateId ? layoutCache.get(templateId) : undefined;
      const valid = cached && cached.expiresAt > nowMs ? cached.data : undefined;
      return [{
        slug: def.slug,
        templateId,
        title: valid?.title || hit?.title || def.fallbackTitle,
        paramCount: valid?.layout.parameters.length ?? 0,
        areaNames: valid?.layout.areas.map(a => a.name) ?? [],
      }];
    });
    return { items };
  });

  app.get<{
    Params: { slugOrKey: string };
    Querystring: { refresh?: string };
  }>("/api/print/templates/:slugOrKey", async (req, reply) => {
    if (cache.status !== "ready") return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });

    const resolved = resolveSlugOrKey(req.params.slugOrKey);
    if (resolved === "invalid") return reply.status(400).send({ error: "არასწორი ბეჭდვის შაბლონის იდენტიფიკატორი" });
    if (resolved === "not-found") return reply.status(404).send({ error: "ბეჭდვის შაბლონი ვერ მოიძებნა" });

    const { slug, templateId, fallbackTitle } = resolved;
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    let promise: Promise<PrintTemplateLayoutResponse | null>;

    if (!forceRefresh) {
      const hit = layoutCache.get(templateId);
      if (hit && hit.expiresAt > now()) return hit.data;
      promise = refreshInFlight.get(templateId) ?? inFlight.get(templateId) ?? (() => {
        const genAtStart = generation.get(templateId) ?? 0;
        const p = fetchLayoutLive(slug, templateId, fallbackTitle)
          .then(res => { if (res && (generation.get(templateId) ?? 0) === genAtStart) putLayoutCache(templateId, res); return res; })
          .finally(() => { inFlight.delete(templateId); });
        inFlight.set(templateId, p);
        return p;
      })();
    } else {
      bumpGen(templateId);
      layoutCache.delete(templateId);
      promise = refreshInFlight.get(templateId) ?? (() => {
        const p = fetchLayoutLive(slug, templateId, fallbackTitle)
          .then(res => { if (res) putLayoutCache(templateId, res); return res; })
          .finally(() => { refreshInFlight.delete(templateId); });
        refreshInFlight.set(templateId, p);
        return p;
      })();
    }

    try {
      const result = await promise;
      if (!result) return reply.status(404).send({ error: "შაბლონის მაკეტი ვერ მოიძებნა ან ვერ გაიშიფრა" });
      return result;
    } catch (err) {
      if (err instanceof PrintLayoutError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });
}
