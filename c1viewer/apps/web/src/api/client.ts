import type {
  BffHealthResponse,
  DepartmentItem,
  DocumentDetailResponse,
  PatientDiagnosesResponse,
  PatientDocumentsResponse,
  PatientEpisodesResponse,
  PatientHeaderResponse,
  PatientLabsResponse,
  PatientSearchItem,
  PatientSearchResponse,
  PresetDetailResponse,
  PresetListItem,
  PresetRenderRequest,
  PresetRenderResponse,
  WardListResponse,
} from "@1c-to-1r/shared";

const RECENT_PATIENTS_KEY = "1c-1r:recent-patients:v1";
const MAX_RECENT_PATIENTS = 10;

async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal,
  });
  if (!res.ok) {
    let errMsg = `შეცდომა (HTTP ${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) errMsg = body.error;
    } catch {
      // ignore non-json error body
    }
    throw new Error(errMsg);
  }
  return (await res.json()) as T;
}

export function fetchHealth(signal?: AbortSignal): Promise<BffHealthResponse> {
  return apiGet<BffHealthResponse>("api/health", signal);
}

export function searchPatientsApi(
  query: string,
  signal?: AbortSignal
): Promise<PatientSearchResponse> {
  return apiGet<PatientSearchResponse>(
    `api/patients?q=${encodeURIComponent(query)}`,
    signal
  );
}

export function fetchPatientHeader(
  patientId: string,
  signal?: AbortSignal
): Promise<PatientHeaderResponse> {
  return apiGet<PatientHeaderResponse>(
    `api/patients/${encodeURIComponent(patientId)}`,
    signal
  );
}

export function fetchPatientEpisodes(
  patientId: string,
  signal?: AbortSignal
): Promise<PatientEpisodesResponse> {
  return apiGet<PatientEpisodesResponse>(
    `api/patients/${encodeURIComponent(patientId)}/episodes`,
    signal
  );
}

export function fetchPatientDocuments(
  patientId: string,
  episodeId: string | null,
  signal?: AbortSignal
): Promise<PatientDocumentsResponse> {
  const qs = episodeId ? `?episode=${encodeURIComponent(episodeId)}` : "";
  return apiGet<PatientDocumentsResponse>(
    `api/patients/${encodeURIComponent(patientId)}/documents${qs}`,
    signal
  );
}

export function fetchDocumentDetail(
  documentId: string,
  signal?: AbortSignal
): Promise<DocumentDetailResponse> {
  return apiGet<DocumentDetailResponse>(
    `api/documents/${encodeURIComponent(documentId)}`,
    signal
  );
}

export function fetchPatientLabs(
  patientId: string,
  episodeId: string | null,
  signal?: AbortSignal
): Promise<PatientLabsResponse> {
  const qs = episodeId ? `?episode=${encodeURIComponent(episodeId)}` : "";
  return apiGet<PatientLabsResponse>(
    `api/patients/${encodeURIComponent(patientId)}/labs${qs}`,
    signal
  );
}

export function fetchPatientDiagnoses(
  patientId: string,
  episodeId: string | null,
  signal?: AbortSignal
): Promise<PatientDiagnosesResponse> {
  const qs = episodeId ? `?episode=${encodeURIComponent(episodeId)}` : "";
  return apiGet<PatientDiagnosesResponse>(
    `api/patients/${encodeURIComponent(patientId)}/diagnoses${qs}`,
    signal
  );
}

export function fetchScopedDepartments(
  signal?: AbortSignal
): Promise<{ items: DepartmentItem[] }> {
  return apiGet<{ items: DepartmentItem[] }>("api/departments", signal);
}

export function fetchWardPatients(
  departmentId: string,
  opts?: { refresh?: boolean; signal?: AbortSignal }
): Promise<WardListResponse> {
  const qs = opts?.refresh ? "?refresh=1" : "";
  return apiGet<WardListResponse>(
    `api/wards/${encodeURIComponent(departmentId)}${qs}`,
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

export function fetchPresets(
  template?: string,
  signal?: AbortSignal
): Promise<{ items: PresetListItem[] }> {
  const qs = template ? `?template=${encodeURIComponent(template)}` : "";
  return apiGet<{ items: PresetListItem[] }>(`api/presets${qs}`, signal);
}

export function fetchPresetDetail(
  presetId: string,
  signal?: AbortSignal
): Promise<PresetDetailResponse> {
  return apiGet<PresetDetailResponse>(
    `api/presets/${encodeURIComponent(presetId)}`,
    signal
  );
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
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    let errMsg = `შეცდომა (HTTP ${res.status})`;
    let missingFields: string[] | undefined;
    try {
      const body = (await res.json()) as {
        error?: string;
        missingFields?: string[];
      };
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
