import { useCallback, useEffect, useState } from "react";

export interface ReadResult<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

// Require a stable loader (useCallback). A change of identity invalidates
// the snapshot during render, before the previous effect is cleaned up.
export function useRead<T>(load: (signal: AbortSignal) => Promise<T>, enabled = true): ReadResult<T> {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: typeof load;
    attempt: number;
    data: T | null;
    error: string | null;
  } | null>(null);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    load(ctrl.signal).then(data => {
      if (!ctrl.signal.aborted) setResult({ load, attempt, data, error: null });
    }).catch(err => {
      if (!ctrl.signal.aborted) setResult({
        load, attempt, data: null,
        error: err instanceof Error ? err.message : "მოთხოვნა ვერ შესრულდა",
      });
    });
    return () => ctrl.abort();
  }, [load, attempt, enabled]);
  const current = enabled && result?.load === load && result.attempt === attempt ? result : null;
  return { data: current?.data ?? null, loading: enabled && !current, error: current?.error ?? null, retry };
}

// Never display a response for another patient or a different history.
export async function forEpisode<T extends { patientId: string; episodeId: string | null }>(
  request: Promise<T>, patientId: string, episodeId: string | null
) {
  const response = await request;
  if (response.patientId !== patientId || response.episodeId !== episodeId) {
    throw new Error("ისტორია არ ემთხვევა");
  }
  return response;
}
