import {
  EMPTY_GUID, type BffHealthResponse, type DepartmentItem, type DocumentDetailResponse,
  type PatientClinicalStatusResponse, type PatientDiagnosesResponse, type PatientDocumentsResponse,
  type PatientEpisodesResponse, type PatientHeaderResponse, type PatientLabsResponse,
  type PatientSearchItem, type PatientSearchResponse, type PresetDetailResponse, type PresetListItem,
  type PresetRenderRequest, type PresetRenderResponse, type PrintTemplateLayoutResponse,
  type PrintTemplateSummary, type TitleSheetResponse, type WardListResponse,
  type WardMovementsResponse, type WardMovementTabKind,
} from "@1c-to-1r/shared";

const RECENT_PATIENTS_KEY = "1c-1r:recent-patients:v1";
const MAX_RECENT_PATIENTS = 10;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMEOUT_RE = /timeout|დროულად/i;

export interface EpisodeReadOptions {
  mode?: "summary" | "full";
  refresh?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly isAuthError: boolean;
  readonly isTimeout: boolean;
  readonly isNetwork: boolean;

  constructor(
    message: string,
    opts: { status: number; isAuthError?: boolean; isTimeout?: boolean; isNetwork?: boolean }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = opts.status;
    this.isAuthError = opts.isAuthError ?? opts.status === 401;
    this.isTimeout = opts.isTimeout ?? (opts.status === 504 || TIMEOUT_RE.test(message));
    this.isNetwork = opts.isNetwork ?? false;
  }
}

function isValidGuid(value: string | null | undefined): value is string {
  return typeof value === "string" && GUID_RE.test(value) && value !== EMPTY_GUID;
}

function buildEpisodeQuery(episodeId: string | null, opts?: EpisodeReadOptions): string {
  const params = new URLSearchParams();
  if (episodeId) params.set("episode", episodeId);
  if (opts?.mode) params.set("mode", opts.mode);
  if (opts?.refresh) params.set("refresh", "1");
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: "GET", headers: { Accept: "application/json" }, signal });
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw err;
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || TIMEOUT_RE.test(err.message));
    if (isTimeout) {
      throw new ApiError("სერვერმა დროულად არ უპასუხა", { status: 504, isTimeout: true });
    }
    throw new ApiError("სერვერთან კავშირი ვერ დამყარდა", { status: 0, isNetwork: true });
  }
  if (!res.ok) {
    let errMsg = `შეცდომა (HTTP ${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) errMsg = body.error;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(errMsg, {
      status: res.status,
      isAuthError: res.status === 401,
      isTimeout: res.status === 504 || TIMEOUT_RE.test(errMsg),
    });
  }
  return (await res.json()) as T;
}

export function fetchHealth(signal?: AbortSignal): Promise<BffHealthResponse> {
  return apiGet<BffHealthResponse>("api/health", signal);
}

export function searchPatientsApi(query: string, signal?: AbortSignal): Promise<PatientSearchResponse> {
  return apiGet<PatientSearchResponse>(`api/patients?q=${encodeURIComponent(query)}`, signal);
}

export function fetchPatientHeader(patientId: string, signal?: AbortSignal): Promise<PatientHeaderResponse> {
  return apiGet<PatientHeaderResponse>(`api/patients/${encodeURIComponent(patientId)}`, signal);
}

export function fetchPatientEpisodes(
  patientId: string,
  signal?: AbortSignal,
  episodeHint?: string | null
): Promise<PatientEpisodesResponse> {
  const qs = isValidGuid(episodeHint) ? `?episode=${encodeURIComponent(episodeHint)}` : "";
  return apiGet<PatientEpisodesResponse>(`api/patients/${encodeURIComponent(patientId)}/episodes${qs}`, signal);
}

export function fetchPatientDocuments(
  patientId: string,
  episodeId: string | null,
  signal?: AbortSignal,
  opts?: EpisodeReadOptions
): Promise<PatientDocumentsResponse> {
  const qs = buildEpisodeQuery(episodeId, opts);
  return apiGet<PatientDocumentsResponse>(`api/patients/${encodeURIComponent(patientId)}/documents${qs}`, signal);
}

export function fetchDocumentDetail(documentId: string, signal?: AbortSignal): Promise<DocumentDetailResponse> {
  return apiGet<DocumentDetailResponse>(`api/documents/${encodeURIComponent(documentId)}`, signal);
}

export function fetchPatientLabs(
  patientId: string,
  episodeId: string | null,
  signal?: AbortSignal,
  opts?: EpisodeReadOptions
): Promise<PatientLabsResponse> {
  const qs = buildEpisodeQuery(episodeId, opts);
  return apiGet<PatientLabsResponse>(`api/patients/${encodeURIComponent(patientId)}/labs${qs}`, signal);
}

export function fetchPatientDiagnoses(
  patientId: string,
  episodeId: string | null,
  signal?: AbortSignal,
  opts?: { refresh?: boolean }
): Promise<PatientDiagnosesResponse> {
  const qs = buildEpisodeQuery(episodeId, opts);
  return apiGet<PatientDiagnosesResponse>(`api/patients/${encodeURIComponent(patientId)}/diagnoses${qs}`, signal);
}

export function fetchTitleSheet(
  patientId: string,
  episodeId: string,
  opts?: { refresh?: boolean; signal?: AbortSignal }
): Promise<TitleSheetResponse> {
  const qs = opts?.refresh === true ? "?refresh=1" : "";
  return apiGet<TitleSheetResponse>(
    `api/patients/${encodeURIComponent(patientId)}/episodes/${encodeURIComponent(episodeId)}/title-sheet${qs}`,
    opts?.signal
  );
}

export async function fetchPrintTemplates(
  opts?: { signal?: AbortSignal }
): Promise<{ templates: PrintTemplateSummary[] }> {
  const data = await apiGet<{ items?: PrintTemplateSummary[]; templates?: PrintTemplateSummary[] }>(
    "api/print/templates",
    opts?.signal
  );
  const templates = Array.isArray(data.templates)
    ? data.templates
    : Array.isArray(data.items)
      ? data.items
      : [];
  return { templates };
}

export function fetchPrintTemplateLayout(
  slugOrKey: string,
  opts?: { refresh?: boolean; signal?: AbortSignal }
): Promise<PrintTemplateLayoutResponse> {
  const qs = opts?.refresh === true ? "?refresh=1" : "";
  return apiGet<PrintTemplateLayoutResponse>(
    `api/print/templates/${encodeURIComponent(slugOrKey)}${qs}`,
    opts?.signal
  );
}

/** Lab stamp and the performer's facsimile, kept on the server (never in the repository). */
export function fetchLabPrintAssets(
  performer: string,
  signal?: AbortSignal
): Promise<{ stamp: string | null; facsimile: string | null }> {
  return apiGet<{ stamp: string | null; facsimile: string | null }>(
    `api/print/lab-assets?performer=${encodeURIComponent(performer)}`,
    signal
  );
}

export interface LabPrintAssetsStatus { stamp: boolean; facsimiles: string[] }

export function fetchLabPrintAssetsStatus(signal?: AbortSignal): Promise<LabPrintAssetsStatus> {
  return apiGet<LabPrintAssetsStatus>("api/print/lab-assets/status", signal);
}

/**
 * Sends one lab result saved from 1C (.mxl) to the server, which keeps its stamp and the
 * performer's facsimile for printing (nothing is written to 1C).
 */
export async function importLabPrintAssetsFile(file: File): Promise<{
  results: Array<{ name: string; stamp: boolean; facsimile: string | null; error?: string }>;
  status: LabPrintAssetsStatus;
}> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const res = await fetch("api/print/lab-assets/import", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ files: [{ name: file.name, base64: btoa(bin) }] }),
  });
  if (!res.ok) {
    let msg = `შეცდომა (HTTP ${res.status})`;
    try { const b = (await res.json()) as { error?: string }; if (b?.error) msg = b.error; } catch { /* not json */ }
    throw new ApiError(msg, { status: res.status });
  }
  return res.json();
}

export function fetchScopedDepartments(signal?: AbortSignal): Promise<{ items: DepartmentItem[] }> {
  return apiGet<{ items: DepartmentItem[] }>("api/departments", signal);
}

export function fetchWardPatients(
  departmentId: string,
  opts?: { refresh?: boolean; signal?: AbortSignal }
): Promise<WardListResponse> {
  const qs = opts?.refresh === true ? "?refresh=1" : "";
  return apiGet<WardListResponse>(`api/wards/${encodeURIComponent(departmentId)}${qs}`, opts?.signal);
}

export function fetchClinicalStatus(
  patientId: string,
  episodeId: string,
  opts?: { refresh?: boolean; signal?: AbortSignal }
): Promise<PatientClinicalStatusResponse> {
  const qs = opts?.refresh === true ? "?refresh=1" : "";
  return apiGet<PatientClinicalStatusResponse>(
    `api/patients/${encodeURIComponent(patientId)}/episodes/${encodeURIComponent(episodeId)}/clinical-status${qs}`,
    opts?.signal
  );
}

export function fetchWardMovements(
  departmentId: string,
  kind: WardMovementTabKind,
  opts?: { days?: number; refresh?: boolean; signal?: AbortSignal }
): Promise<WardMovementsResponse> {
  const params = new URLSearchParams({ kind, days: String(opts?.days ?? 14) });
  if (opts?.refresh === true) params.set("refresh", "1");
  return apiGet<WardMovementsResponse>(
    `api/wards/${encodeURIComponent(departmentId)}/movements?${params.toString()}`,
    opts?.signal
  );
}

export class PresetApiError extends Error {
  readonly statusCode: number;
  readonly missingFields?: string[];

  constructor(statusCode: number, message: string, missingFields?: string[]) {
    super(message);
    this.name = "PresetApiError";
    this.statusCode = statusCode;
    this.missingFields = missingFields;
  }
}

export function fetchPresets(template?: string, signal?: AbortSignal): Promise<{ items: PresetListItem[] }> {
  const qs = template ? `?template=${encodeURIComponent(template)}` : "";
  return apiGet<{ items: PresetListItem[] }>(`api/presets${qs}`, signal);
}

export function fetchPresetDetail(presetId: string, signal?: AbortSignal): Promise<PresetDetailResponse> {
  return apiGet<PresetDetailResponse>(`api/presets/${encodeURIComponent(presetId)}`, signal);
}

/**
 * Pure local BFF template rendering (0 writes/requests to 1C).
 */
export async function renderPresetApi(
  presetId: string,
  payload: PresetRenderRequest,
  signal?: AbortSignal
): Promise<PresetRenderResponse> {
  const res = await fetch(`api/presets/${encodeURIComponent(presetId)}/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    let errMsg = `შეცდომა (HTTP ${res.status})`;
    let missingFields: string[] | undefined;
    try {
      const body = (await res.json()) as { error?: string; missingFields?: string[] };
      if (body?.error) errMsg = body.error;
      if (Array.isArray(body?.missingFields)) missingFields = body.missingFields;
    } catch {
      // ignore non-json body
    }
    throw new PresetApiError(res.status, errMsg, missingFields);
  }
  return (await res.json()) as PresetRenderResponse;
}

export function loadRecentPatients(): PatientSearchItem[] {
  try {
    const raw = localStorage.getItem(RECENT_PATIENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_PATIENTS) : [];
  } catch {
    return [];
  }
}

export function saveRecentPatient(item: PatientSearchItem): PatientSearchItem[] {
  const current = loadRecentPatients().filter(p => p.id !== item.id);
  const updated = [item, ...current].slice(0, MAX_RECENT_PATIENTS);
  try {
    localStorage.setItem(RECENT_PATIENTS_KEY, JSON.stringify(updated));
  } catch {
    // ignore storage quota errors
  }
  return updated;
}

/** Every key this screen keeps in the browser starts with this (recent patients, template drafts). */
export const LOCAL_KEY_PREFIX = "1c-1r:";

/**
 * Forget the patient data this screen kept in the browser. Called when the user signs out of 1C,
 * so the next person on a shared clinic computer does not see the last patients or drafts.
 */
export function clearLocalPatientData(storage: Pick<Storage, "length" | "key" | "removeItem"> = localStorage): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(LOCAL_KEY_PREFIX)) keys.push(k);
    }
    keys.forEach(k => storage.removeItem(k));
  } catch {
    // storage blocked (private window): nothing was kept
  }
}
