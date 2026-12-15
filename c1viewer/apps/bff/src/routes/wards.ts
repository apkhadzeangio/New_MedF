import type { FastifyInstance } from "fastify";
import { TARGET_WARD_DEPARTMENTS, type WardListResponse } from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  resolveScopedDepartment,
  type ScopedDepartment,
} from "./wardBuilder.ts";
import { DemographicsCache, createWardLoader } from "./wardLoader.ts";

export {
  buildWardPatientList,
  cleanWardDiagnosisText,
  extractDiagnosisFromCdaXml,
  extractRoomSortOrder,
  formatRegisterDiag,
  isDischargedVirtualRoom,
  isPreOpVirtualRoom,
  mapMovementTypeGe,
  rankDiagnosticTemplate,
  resolveScopedDepartment,
  type CachedDemographics,
  type RawPatientDemographicsRow,
  type RawWardDiagRegRow,
  type RawWardDischargeRow,
  type RawWardForm066Row,
  type RawWardHospRow,
  type RawWardMedDocRow,
  type RawWardMovementRow,
  type ScopedDepartment,
} from "./wardBuilder.ts";
export {
  DEFAULT_DEMOGRAPHICS_TTL_MS,
  DemographicsCache,
  createWardLoader,
} from "./wardLoader.ts";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_WARD_TTL_MS = 75_000;

function resolveWardTtlMs(overrideMs?: number): number {
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs) && overrideMs > 0) {
    return overrideMs;
  }
  const envVal = Number(process.env.WARD_CACHE_TTL_MS ?? "");
  if (Number.isFinite(envVal) && envVal > 0) {
    return envVal;
  }
  return DEFAULT_WARD_TTL_MS;
}

export function registerWardRoutes(
  app: FastifyInstance,
  deps: {
    cache: ReferenceCache;
    odata: ODataClient;
    templateCategories?: TemplateCategoryRegistry;
    demographicsCache?: DemographicsCache;
    wardTtlMs?: number;
    now?: () => number;
  }
): {
  warmTargetWards: () => Promise<void>;
  demographicsCache: DemographicsCache;
  invalidateWardCache: (departmentId?: string) => void;
} {
  const { cache, odata, templateCategories, now = () => Date.now() } = deps;
  const demographicsCache = deps.demographicsCache ?? new DemographicsCache();
  const wardTtlMs = resolveWardTtlMs(deps.wardTtlMs);
  const loader = createWardLoader({ cache, odata, demographicsCache, templateCategories, now });

  // 75s ward response cache + strict concurrent in-flight deduplication
  const wardCache = new Map<string, { expiresAt: number; data: WardListResponse }>();
  const wardInFlight = new Map<string, Promise<WardListResponse>>();

  function invalidateWardCache(departmentId?: string): void {
    if (departmentId) {
      wardCache.delete(departmentId.trim().toLowerCase());
    } else {
      wardCache.clear();
    }
  }

  async function getWardCached(
    dept: ScopedDepartment,
    forceRefresh: boolean
  ): Promise<WardListResponse> {
    const key = dept.id.toLowerCase();
    if (!forceRefresh) {
      const hit = wardCache.get(key);
      if (hit && hit.expiresAt > now()) {
        return { ...hit.data, fromCache: true };
      }
    }

    const existing = wardInFlight.get(key);
    if (existing) return existing;

    const promise = loader
      .loadWardLive(dept, forceRefresh)
      .then(data => {
        wardCache.set(key, {
          expiresAt: now() + wardTtlMs,
          data,
        });
        return { ...data, fromCache: false };
      })
      .finally(() => {
        wardInFlight.delete(key);
      });

    wardInFlight.set(key, promise);
    return promise;
  }

  /**
   * Background pre-warmer for Angiology & Post-Op ICU right after BFF reference cache finishes loading.
   */
  async function warmTargetWards(): Promise<void> {
    if (cache.status !== "ready") return;
    for (const target of TARGET_WARD_DEPARTMENTS) {
      const resolved = resolveScopedDepartment(target.id, cache);
      if (!resolved) continue;
      try {
        const res = await getWardCached(resolved, true);
        console.info(
          `[Ward] Pre-warmed ${resolved.name}: inRoom=${res.inRoomCount}, preOp=${res.preOpCount}, total=${res.totalCount}`
        );
      } catch (err) {
        console.warn(
          `[Ward] Pre-warm warning on ${resolved.name}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  }

  /**
   * §5 GET /api/wards/:departmentId
   * Strictly scoped to Angiology (`ანგიოლოგია`) and Post-Operative ICU (`პოსტოპერაციული ინტენსიური`).
   */
  app.get<{
    Params: { departmentId: string };
    Querystring: { refresh?: string };
  }>("/api/wards/:departmentId", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }

    const departmentId = req.params.departmentId.trim().toLowerCase();
    if (!GUID_RE.test(departmentId)) {
      return reply
        .status(400)
        .send({ error: "არასწორი განყოფილების იდენტიფიკატორი" });
    }

    const scopedDept = resolveScopedDepartment(departmentId, cache);
    if (!scopedDept) {
      return reply.status(404).send({
        error:
          "ეს განყოფილება სისტემის არეალში არ შედის (ხელმისაწვდომია მხოლოდ ანგიოლოგია და პოსტოპერაციული ინტენსიური)",
      });
    }

    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    return getWardCached(scopedDept, forceRefresh);
  });

  return { warmTargetWards, demographicsCache, invalidateWardCache };
}
