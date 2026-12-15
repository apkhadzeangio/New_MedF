import http from "node:http";
import https from "node:https";

export class ReadOnlyViolationError extends Error {
  constructor(method: string) {
    super(
      `1C-ში ჩაწერა აკრძალულია (ეტაპი 0): OData კლიენტი უშვებს მხოლოდ GET მეთოდს (მიღებულია: ${method})`
    );
    this.name = "ReadOnlyViolationError";
  }
}

export interface ODataLogEntry {
  entity: string;
  durationMs: number;
  recordCount: number;
  bytes: number;
  status: number;
  attempt: number;
  slow: boolean;
}

export interface ODataLogger {
  info(meta: ODataLogEntry, msg: string): void;
  warn(meta: ODataLogEntry, msg: string): void;
  error(meta: Record<string, unknown>, msg: string): void;
}

export interface ODataClientConfig {
  baseUrl: string;
  username: string;
  password: string;
  timeoutMs?: number;
  maxConcurrency?: number;
  maxRetries?: number;
  slowThresholdMs?: number;
  logger?: ODataLogger;
  fetchImpl?: typeof fetch;
}

class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private peakObserved = 0;
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      if (this.active > this.peakObserved) this.peakObserved = this.active;
      return;
    }
    await new Promise<void>(resolve => this.queue.push(resolve));
    this.active++;
    if (this.active > this.peakObserved) this.peakObserved = this.active;
  }

  release(): void {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }

  get peak(): number {
    return this.peakObserved;
  }
}

const defaultLogger: ODataLogger = {
  info: (meta, msg) => console.info(`[OData] ${msg}`, JSON.stringify(meta)),
  warn: (meta, msg) => console.warn(`[OData][SLOW] ${msg}`, JSON.stringify(meta)),
  error: (meta, msg) => console.error(`[OData][ERR] ${msg}`, JSON.stringify(meta)),
};

/**
 * Extracts ONLY the 1C OData entity/resource name without GUIDs or $filter parameters
 * so patient PII never enters logs.
 */
export function extractSafeEntityName(relPathAndQuery: string): string {
  const withoutQuery = relPathAndQuery.split("?")[0] ?? "";
  const withoutKey = withoutQuery.replace(/\([^)]*\)/g, "");
  return withoutKey.replace(/^\/+/, "") || "$root";
}

function createNodeKeepAliveFetch(
  defaultTimeoutMs: number,
  maxSockets: number
): typeof fetch {
  const httpAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 30_000,
    maxSockets,
  });
  const httpsAgent = new https.Agent({
    keepAlive: true,
    keepAliveMsecs: 30_000,
    maxSockets,
  });

  return ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET") {
      return Promise.reject(new ReadOnlyViolationError(method));
    }
    const urlObj =
      typeof input === "string"
        ? new URL(input)
        : input instanceof URL
          ? input
          : new URL(input.url);
    const isHttps = urlObj.protocol === "https:";
    const mod = isHttps ? https : http;
    const agent = isHttps ? httpsAgent : httpAgent;

    const reqHeaders: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        reqHeaders[k] = v;
      });
    }

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      const doneErr = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const req = mod.request(
        urlObj,
        {
          method: "GET",
          headers: reqHeaders,
          agent,
        },
        res => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
          res.on("error", doneErr);
          res.on("end", () => {
            if (settled) return;
            settled = true;
            const bodyBuf = Buffer.concat(chunks);
            const respHeaders = new Headers();
            for (const [k, val] of Object.entries(res.headers)) {
              if (Array.isArray(val)) {
                for (const item of val) respHeaders.append(k, item);
              } else if (typeof val === "string") {
                respHeaders.set(k, val);
              }
            }
            resolve(
              new Response(bodyBuf, {
                status: res.statusCode ?? 200,
                statusText: res.statusMessage ?? "",
                headers: respHeaders,
              })
            );
          });
        }
      );

      const timer = setTimeout(() => {
        req.destroy(new Error(`1C OData timeout after ${defaultTimeoutMs}ms`));
      }, defaultTimeoutMs);
      timer.unref?.();

      const cleanup = () => clearTimeout(timer);
      req.on("close", cleanup);
      req.on("error", err => {
        cleanup();
        doneErr(err);
      });

      if (init?.signal) {
        if (init.signal.aborted) {
          cleanup();
          req.destroy();
          doneErr(new Error("Aborted"));
          return;
        }
        init.signal.addEventListener(
          "abort",
          () => {
            cleanup();
            req.destroy();
            doneErr(new Error("Aborted"));
          },
          { once: true }
        );
      }

      req.end();
    });
  }) as typeof fetch;
}

export class ODataClient {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly slowThresholdMs: number;
  private readonly semaphore: Semaphore;
  private readonly logger: ODataLogger;
  private readonly fetchFn: typeof fetch;

  private readonly cookies = new Map<string, string>();
  private sessionInitialized = false;
  private sessionInitInFlight: Promise<void> | null = null;

  constructor(cfg: ODataClientConfig) {
    if (!cfg.baseUrl) {
      throw new Error("ODataClient requires baseUrl (ODATA_URL)");
    }
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, "") + "/";
    this.authHeader =
      "Basic " +
      Buffer.from(`${cfg.username}:${cfg.password}`, "utf8").toString("base64");
    this.timeoutMs = cfg.timeoutMs ?? 120_000;
    // Mandatory hard cap: at most 3 concurrent requests to 1C
    const requestedConc = cfg.maxConcurrency ?? 3;
    const cappedConc = Math.min(3, Math.max(1, requestedConc));
    this.semaphore = new Semaphore(cappedConc);
    this.maxRetries = cfg.maxRetries ?? 1;
    this.slowThresholdMs = cfg.slowThresholdMs ?? 2_000;
    this.logger = cfg.logger ?? defaultLogger;
    this.fetchFn =
      cfg.fetchImpl ?? createNodeKeepAliveFetch(this.timeoutMs, cappedConc);
  }

  get peakConcurrency(): number {
    return this.semaphore.peak;
  }

  /**
   * Central HTTP execution guard: any method other than GET immediately throws ReadOnlyViolationError.
   */
  async executeRaw<T = unknown>(
    method: string,
    relPathAndQuery: string
  ): Promise<{ data: T; bytes: number; durationMs: number; recordCount: number }> {
    if (method.toUpperCase() !== "GET") {
      throw new ReadOnlyViolationError(method);
    }

    const fullUrl = this.baseUrl + relPathAndQuery.replace(/^\/+/, "");
    if (fullUrl.length > 2040) {
      throw new Error(
        `OData encoded URL exceeds IIS 2048-char limit (${fullUrl.length} chars) on ${extractSafeEntityName(relPathAndQuery)}`
      );
    }

    // Ensure 1C IBSession is initialized once before normal pooled requests
    if (!this.sessionInitialized) {
      await this.ensureSession();
    }

    return this.runWithRetry<T>(fullUrl, extractSafeEntityName(relPathAndQuery), false);
  }

  private async ensureSession(): Promise<void> {
    if (this.sessionInitialized) return;
    if (this.sessionInitInFlight) {
      await this.sessionInitInFlight;
      return;
    }
    this.sessionInitInFlight = (async () => {
      try {
        const initRel =
          "Catalog_ТипыМедицинскихКарт?$top=1&$select=Ref_Key&$format=" +
          encodeURIComponent("application/json;odata=nometadata");
        await this.runWithRetry(
          this.baseUrl + initRel,
          "IBSession_Start(Catalog_ТипыМедицинскихКарт)",
          true
        );
        this.sessionInitialized = true;
      } finally {
        this.sessionInitInFlight = null;
      }
    })();
    await this.sessionInitInFlight;
  }

  private storeResponseCookies(headers: Headers): void {
    const rawList: string[] =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : headers.get("set-cookie")
          ? [headers.get("set-cookie")!]
          : [];
    for (const raw of rawList) {
      const pair = raw.split(";")[0]?.trim();
      if (!pair) continue;
      const eq = pair.indexOf("=");
      if (eq > 0) {
        this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  }

  private buildCookieHeader(): string {
    if (this.cookies.size === 0) return "";
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  private async runWithRetry<T>(
    fullUrl: string,
    entityName: string,
    isSessionStart: boolean
  ): Promise<{ data: T; bytes: number; durationMs: number; recordCount: number }> {
    let lastError: unknown;
    let forceStartHeader = isSessionStart;

    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
      await this.semaphore.acquire();
      const t0 = Date.now();
      try {
        const headers: Record<string, string> = {
          Authorization: this.authHeader,
          Accept: "application/json;odata=nometadata",
          Connection: "keep-alive",
        };
        if (forceStartHeader) {
          headers["IBSession"] = "start";
        } else {
          const cookieHdr = this.buildCookieHeader();
          if (cookieHdr) headers["Cookie"] = cookieHdr;
        }

        const res = await this.fetchFn(fullUrl, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        this.storeResponseCookies(res.headers);
        const text = await res.text();
        const durationMs = Date.now() - t0;
        const bytes = Buffer.byteLength(text, "utf8");

        // Handle expired 1C IBSession cookie by restarting session on retry
        if (
          !forceStartHeader &&
          attempt <= this.maxRetries &&
          (res.status === 401 ||
            res.status === 403 ||
            (res.status === 400 && /сеанс|session|ibsession/i.test(text)))
        ) {
          this.cookies.clear();
          this.sessionInitialized = false;
          forceStartHeader = true;
          lastError = new Error(`1C session expired (HTTP ${res.status}), restarting IBSession`);
          continue;
        }

        if (!res.ok) {
          const logMeta: ODataLogEntry = {
            entity: entityName,
            durationMs,
            recordCount: 0,
            bytes,
            status: res.status,
            attempt,
            slow: durationMs > this.slowThresholdMs,
          };
          this.logger.warn(logMeta, `1C OData non-200 HTTP ${res.status}`);

          // Retry once on transient 5xx
          if (res.status >= 500 && res.status !== 501 && attempt <= this.maxRetries) {
            lastError = new Error(`1C OData HTTP ${res.status} on ${entityName}`);
            continue;
          }
          throw new Error(`1C OData HTTP ${res.status} on ${entityName}`);
        }

        const parsed = JSON.parse(text) as T;
        const recordCount = Array.isArray((parsed as { value?: unknown[] })?.value)
          ? ((parsed as { value: unknown[] }).value.length)
          : Array.isArray((parsed as { RecordSet?: unknown[] })?.RecordSet)
            ? ((parsed as { RecordSet: unknown[] }).RecordSet.length)
            : parsed
              ? 1
              : 0;

        const logMeta: ODataLogEntry = {
          entity: entityName,
          durationMs,
          recordCount,
          bytes,
          status: res.status,
          attempt,
          slow: durationMs > this.slowThresholdMs,
        };
        if (logMeta.slow) {
          this.logger.warn(logMeta, "Slow 1C OData request (>2s)");
        } else {
          this.logger.info(logMeta, "1C OData request");
        }

        if (forceStartHeader) {
          this.sessionInitialized = true;
        }

        return { data: parsed, bytes, durationMs, recordCount };
      } catch (err) {
        const durationMs = Date.now() - t0;
        lastError = err;
        if (attempt <= this.maxRetries) {
          this.logger.warn(
            {
              entity: entityName,
              durationMs,
              recordCount: 0,
              bytes: 0,
              status: 0,
              attempt,
              slow: durationMs > this.slowThresholdMs,
            },
            "1C OData request failed, retrying once"
          );
          continue;
        }
        this.logger.error(
          {
            entity: entityName,
            durationMs,
            attempt,
            error: err instanceof Error ? err.message : String(err),
          },
          "1C OData request failed permanently"
        );
        throw err;
      } finally {
        this.semaphore.release();
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async getCollection<T = Record<string, unknown>>(
    entityOrPath: string,
    opts?: {
      select?: string[];
      filter?: string;
      top?: number;
    }
  ): Promise<T[]> {
    const params: string[] = [];
    if (opts?.select && opts.select.length > 0) {
      params.push(`$select=${encodeURIComponent(opts.select.join(","))}`);
    }
    if (opts?.filter) {
      params.push(`$filter=${encodeURIComponent(opts.filter)}`);
    }
    if (typeof opts?.top === "number") {
      params.push(`$top=${opts.top}`);
    }
    params.push(`$format=${encodeURIComponent("application/json;odata=nometadata")}`);

    const rel = `${entityOrPath}?${params.join("&")}`;
    const res = await this.executeRaw<{ value?: T[] }>("GET", rel);
    return res.data?.value ?? [];
  }

  async getEntityByGuid<T = Record<string, unknown>>(
    entitySet: string,
    guid: string,
    select?: string[]
  ): Promise<T> {
    const params: string[] = [];
    if (select && select.length > 0) {
      params.push(`$select=${encodeURIComponent(select.join(","))}`);
    }
    params.push(`$format=${encodeURIComponent("application/json;odata=nometadata")}`);
    const rel = `${entitySet}(guid'${guid}')?${params.join("&")}`;
    const res = await this.executeRaw<T>("GET", rel);
    return res.data;
  }

  /**
   * §2 URL-chunked $select helper: splits Cyrillic field lists so each encoded URL stays <= 1100 chars,
   * then merges rows by `keyField` (default `Ref_Key`).
   */
  async getChunkedSelect<T = Record<string, unknown>>(
    entitySet: string,
    fields: string[],
    opts?: {
      filter?: string;
      top?: number;
      keyField?: string;
      maxEncodedUrlLen?: number;
    }
  ): Promise<T[]> {
    const keyField = opts?.keyField ?? "Ref_Key";
    const maxLen = opts?.maxEncodedUrlLen ?? 1100;
    const uniqueFields = [keyField, ...fields.filter(f => f !== keyField)];

    const buildRel = (sel: string[]) => {
      const p: string[] = [`$select=${encodeURIComponent(sel.join(","))}`];
      if (opts?.filter) p.push(`$filter=${encodeURIComponent(opts.filter)}`);
      if (typeof opts?.top === "number") p.push(`$top=${opts.top}`);
      p.push(`$format=${encodeURIComponent("application/json;odata=nometadata")}`);
      return `${entitySet}?${p.join("&")}`;
    };

    const chunks: string[][] = [];
    let current: string[] = [keyField];
    for (const field of uniqueFields.slice(1)) {
      const candidate = [...current, field];
      if ((this.baseUrl + buildRel(candidate)).length > maxLen && current.length > 1) {
        chunks.push(current);
        current = [keyField, field];
      } else {
        current = candidate;
      }
    }
    if (current.length > 0) chunks.push(current);

    const merged = new Map<string, Record<string, unknown>>();
    for (const chunk of chunks) {
      const res = await this.executeRaw<{ value?: Record<string, unknown>[] }>(
        "GET",
        buildRel(chunk)
      );
      for (const row of res.data?.value ?? []) {
        const id = String(row[keyField] ?? "");
        if (!id) continue;
        merged.set(id, { ...(merged.get(id) ?? {}), ...row });
      }
    }

    return [...merged.values()] as T[];
  }
}
