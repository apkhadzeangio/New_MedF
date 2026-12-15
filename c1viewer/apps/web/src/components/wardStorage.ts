export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const MY_DOCTOR_KEY = "1c-1r:ward-my-doctor:v1";
export const PINNED_PATIENTS_KEY = "1c-1r:ward-pinned:v1";
export const DISCHARGE_TODAY_KEY = "1c-1r:ward-discharge-today:v1";

const PIN_MAX_AGE_MS = 90 * 86_400_000;
const TBILISI_DAY_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tbilisi", year: "numeric", month: "2-digit", day: "2-digit",
});

interface PinnedEntry {
  patientId: string;
  pinnedAt: number;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function getTbilisiDayKey(now: Date = new Date()): string {
  const parts = TBILISI_DAY_FMT.formatToParts(now);
  const pick = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

export function loadMyDoctor(storage: StorageLike | null = defaultStorage()): string {
  if (!storage) return "";
  try {
    const raw = storage.getItem(MY_DOCTOR_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as { doctorName?: unknown };
    return typeof parsed?.doctorName === "string" ? parsed.doctorName.trim() : "";
  } catch {
    return "";
  }
}

export function saveMyDoctor(doctorName: string, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  const trimmed = doctorName.trim();
  try {
    if (!trimmed) storage.removeItem(MY_DOCTOR_KEY);
    else storage.setItem(MY_DOCTOR_KEY, JSON.stringify({ doctorName: trimmed }));
  } catch {
    // ignore quota/private mode errors
  }
}

function readPinnedEntries(storage: StorageLike | null, now: Date): PinnedEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PINNED_PATIENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = now.getTime() - PIN_MAX_AGE_MS;
    const valid = parsed.filter(
      (item): item is PinnedEntry =>
        Boolean(item) && typeof item.patientId === "string" && item.patientId.length > 0 &&
        typeof item.pinnedAt === "number" && item.pinnedAt >= cutoff
    );
    if (valid.length !== parsed.length) storage.setItem(PINNED_PATIENTS_KEY, JSON.stringify(valid));
    return valid;
  } catch {
    return [];
  }
}

export function loadPinnedPatients(storage: StorageLike | null = defaultStorage(), now: Date = new Date()): Set<string> {
  return new Set(readPinnedEntries(storage, now).map(e => e.patientId));
}

export function togglePinnedPatient(
  patientId: string,
  storage: StorageLike | null = defaultStorage(),
  now: Date = new Date()
): Set<string> {
  const entries = readPinnedEntries(storage, now);
  const exists = entries.some(e => e.patientId === patientId);
  const next = exists
    ? entries.filter(e => e.patientId !== patientId)
    : [...entries, { patientId, pinnedAt: now.getTime() }];
  if (storage) {
    try {
      if (next.length) storage.setItem(PINNED_PATIENTS_KEY, JSON.stringify(next));
      else storage.removeItem(PINNED_PATIENTS_KEY);
    } catch {
      // ignore storage errors
    }
  }
  return new Set(next.map(e => e.patientId));
}

export function loadDischargeMarked(storage: StorageLike | null = defaultStorage(), now: Date = new Date()): Set<string> {
  if (!storage) return new Set();
  const todayKey = getTbilisiDayKey(now);
  try {
    const raw = storage.getItem(DISCHARGE_TODAY_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as { dayKey?: unknown; patientIds?: unknown };
    if (parsed?.dayKey !== todayKey || !Array.isArray(parsed.patientIds)) {
      storage.removeItem(DISCHARGE_TODAY_KEY);
      return new Set();
    }
    return new Set(parsed.patientIds.filter((id): id is string => typeof id === "string" && id.length > 0));
  } catch {
    return new Set();
  }
}

export function toggleDischargeMarked(
  patientId: string,
  storage: StorageLike | null = defaultStorage(),
  now: Date = new Date()
): Set<string> {
  const next = loadDischargeMarked(storage, now);
  if (next.has(patientId)) next.delete(patientId);
  else next.add(patientId);
  if (storage) {
    try {
      if (next.size) {
        storage.setItem(DISCHARGE_TODAY_KEY, JSON.stringify({ dayKey: getTbilisiDayKey(now), patientIds: [...next] }));
      } else {
        storage.removeItem(DISCHARGE_TODAY_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
  return next;
}
