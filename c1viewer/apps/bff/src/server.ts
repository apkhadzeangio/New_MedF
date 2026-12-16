import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import type { BffHealthResponse } from "@1c-to-1r/shared";
import { ODataClient } from "./odata/odataClient.ts";
import { ReferenceCache } from "./cache/referenceCache.ts";
import { TemplateCategoryRegistry } from "./config/templateCategoryRegistry.ts";
import { PresetRegistry } from "./presets/presetRegistry.ts";
import { registerPatientRoutes } from "./routes/patients.ts";
import { registerDocumentRoutes } from "./routes/documents.ts";
import { registerLabRoutes } from "./routes/labs.ts";
import { registerDiagnosisRoutes } from "./routes/diagnoses.ts";
import { registerWardRoutes } from "./routes/wards.ts";
import { registerPresetRoutes } from "./routes/presets.ts";
import { registerTitleSheetRoutes } from "./routes/titleSheet.ts";
import { registerPrintAssetRoutes } from "./routes/printAssets.ts";
import { registerPrintLayoutRoutes } from "./routes/printLayouts.ts";
import { registerClinicalStatusRoutes } from "./routes/clinicalStatus.ts";
import { registerWardMovementRoutes } from "./routes/wardMovements.ts";

export function buildServer() {
  const odataUrl = process.env.ODATA_URL ?? "";
  const odataUser = process.env.ODATA_USER ?? "";
  const odataPassword = process.env.ODATA_PASSWORD ?? "";
  const timeoutMs = Number(process.env.ODATA_TIMEOUT_MS ?? "120000");
  const maxConcurrency = Number(process.env.ODATA_MAX_CONCURRENCY ?? "3");

  const app = Fastify({ logger: false });

  app.register(cors, {
    origin: true,
    methods: ["GET", "POST"],
  });

  const odata = new ODataClient({
    baseUrl: odataUrl,
    username: odataUser,
    password: odataPassword,
    timeoutMs,
    maxConcurrency,
    maxRetries: 1,
    slowThresholdMs: 2_000,
  });

  const cache = new ReferenceCache(odata);
  const templateCategories = new TemplateCategoryRegistry();
  templateCategories.startWatching();
  const presets = new PresetRegistry();
  presets.startWatching();

  app.get("/api/health", async (): Promise<BffHealthResponse> => ({
    status: cache.status,
    cacheLoadedAt: cache.loadedAt,
    lastDeltaSyncAt: cache.lastDeltaSyncAt,
    nextRefreshAt: cache.nextRefreshIso,
    counts: cache.counts,
  }));

  app.get("/api/departments", async (_req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    return { items: cache.getActiveDepartments() };
  });

  // Manual local-only cache refresh (§3: "განახლება ღამით + ხელით")
  app.post("/internal/cache/refresh", async (req, reply) => {
    const ip = req.ip;
    if (ip !== "127.0.0.1" && ip !== "::1" && ip !== "::ffff:127.0.0.1") {
      return reply.status(403).send({ error: "ნებადართულია მხოლოდ ლოკალური სერვერიდან" });
    }
    await cache.refreshAll();
    return { ok: true, loadedAt: cache.loadedAt, counts: cache.counts };
  });

  const { warmTargetWards, demographicsCache } = registerWardRoutes(app, {
    cache,
    odata,
    templateCategories,
  });
  registerPatientRoutes(app, { cache, odata, demographicsCache });
  registerDocumentRoutes(app, { cache, odata, templateCategories });
  registerLabRoutes(app, { cache, odata });
  registerDiagnosisRoutes(app, { cache, odata });
  registerPresetRoutes(app, { cache, presets });
  registerTitleSheetRoutes(app, { cache, odata });
  registerPrintLayoutRoutes(app, { cache, odata });
  registerPrintAssetRoutes(app);
  registerWardMovementRoutes(app, { cache, odata });
  registerClinicalStatusRoutes(app, { cache, odata });

  // Serve built React SPA (`apps/web/dist`) directly from BFF (:3001) for single-port IT/clinic deployment
  const webDistDir = path.resolve(import.meta.dirname, "../../web/dist");
  const MIME_BY_EXT: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  };

  app.setNotFoundHandler(async (req, reply) => {
    const rawUrl = req.url.split("?")[0] ?? "/";
    if (
      (req.method !== "GET" && req.method !== "HEAD") ||
      rawUrl.startsWith("/api/") ||
      rawUrl === "/api" ||
      rawUrl.startsWith("/internal/")
    ) {
      return reply.status(404).send({ error: "მისამართი ვერ მოიძებნა" });
    }

    const indexPath = path.join(webDistDir, "index.html");
    if (!fs.existsSync(indexPath)) {
      return reply.status(404).send({
        error: "Web UI არ არის აწყობილი (გაუშვით: npm run build)",
      });
    }

    let decodedPath = "/";
    try {
      decodedPath = decodeURIComponent(rawUrl);
    } catch {
      return reply.status(400).send({ error: "არასწორი მისამართი" });
    }

    const candidate = path.resolve(webDistDir, "." + decodedPath);
    if (
      candidate !== webDistDir &&
      !candidate.startsWith(webDistDir + path.sep)
    ) {
      return reply.status(403).send({ error: "წვდომა აკრძალულია" });
    }

    let targetFile = candidate;
    if (
      !fs.existsSync(targetFile) ||
      !fs.statSync(targetFile).isFile()
    ) {
      // Missing asset extension -> 404; SPA route -> index.html
      if (path.extname(decodedPath)) {
        return reply.status(404).send({ error: "ფაილი ვერ მოიძებნა" });
      }
      targetFile = indexPath;
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
    if (targetFile !== indexPath && decodedPath.startsWith("/assets/")) {
      reply.header("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      reply.header("Cache-Control", "no-cache");
    }
    return reply.type(contentType).send(fs.readFileSync(targetFile));
  });

  app.addHook("onClose", async () => {
    cache.stopNightlySchedule();
    templateCategories.stopWatching();
    presets.stopWatching();
  });

  return { app, cache, odata, warmTargetWards };
}

async function start() {
  const port = Number(process.env.BFF_PORT ?? "3001");
  const host = process.env.BFF_HOST ?? "127.0.0.1";
  const { app, cache, warmTargetWards } = buildServer();

  await app.listen({ port, host });
  console.info(`[BFF] Listening on http://${host}:${port} (READ-ONLY mode)`);

  // Start background §3 cache warm-up + 60s intraday delta sync (with auto-recovery if 1C was offline at boot) + 03:00 nightly full refresh
  const deltaIntervalMs = Number(process.env.CACHE_DELTA_INTERVAL_MS ?? "60000");
  cache.startNightlySchedule();
  cache.startIntradayDeltaSchedule(deltaIntervalMs, () => warmTargetWards());
  cache
    .refreshAll()
    .then(() => warmTargetWards())
    .catch(err => {
      console.error("[BFF] Initial cache load failed (will auto-retry every 60s):", err instanceof Error ? err.message : String(err));
    });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  start().catch(err => {
    console.error("[BFF] Fatal startup error:", err);
    process.exit(1);
  });
}
