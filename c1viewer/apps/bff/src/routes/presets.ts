import type { FastifyInstance } from "fastify";
import type { PresetRenderRequest } from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import {
  PresetRegistry,
  PresetValidationError,
  type CatalogCodeLookup,
} from "../presets/presetRegistry.ts";

export function registerPresetRoutes(
  app: FastifyInstance,
  deps: { cache: ReferenceCache; presets: PresetRegistry }
): void {
  const { cache, presets } = deps;

  function makeCatalogLookup(): CatalogCodeLookup | undefined {
    if (cache.status !== "ready") return undefined;
    const snap = cache.data;
    return {
      findIcd10ByCode(code: string) {
        const hit = snap.icd10ByCode.get(code.trim().toUpperCase());
        if (!hit) return null;
        return { refKey: hit.id, code: hit.code, name: hit.description };
      },
      findNcspByCode(code: string) {
        const hit = snap.ncspByCode.get(code.trim().toUpperCase());
        if (!hit) return null;
        return { refKey: hit.id, code: hit.code, name: hit.description };
      },
      findTemplateIdByPrefix(prefix: string) {
        const p = prefix.trim().toLowerCase();
        if (!p) return null;
        for (const id of snap.templatesById.keys()) {
          if (id.toLowerCase().startsWith(p)) return id;
        }
        return null;
      },
    };
  }

  /**
   * GET /api/presets?template=...
   */
  app.get<{ Querystring: { template?: string } }>("/api/presets", async req => {
    const items = presets.listPresets(req.query.template, makeCatalogLookup());
    return { items };
  });

  /**
   * GET /api/presets/:id
   */
  app.get<{ Params: { id: string } }>("/api/presets/:id", async (req, reply) => {
    const detail = presets.getPresetDetail(req.params.id, makeCatalogLookup());
    if (!detail) {
      return reply.status(404).send({ error: "პრესეტი ვერ მოიძებნა" });
    }
    return detail;
  });

  /**
   * POST /api/presets/:id/render
   * Strictly local in-memory calculation (0 requests/writes to 1C).
   */
  app.post<{
    Params: { id: string };
    Body: PresetRenderRequest;
  }>("/api/presets/:id/render", async (req, reply) => {
    try {
      const body = (req.body ?? {}) as PresetRenderRequest;
      return presets.renderPreset(req.params.id, body, makeCatalogLookup());
    } catch (err) {
      if (err instanceof PresetValidationError) {
        return reply.status(err.statusCode).send({
          error: err.message,
          missingFields: err.missingFields,
        });
      }
      throw err;
    }
  });
}
