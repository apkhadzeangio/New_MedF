import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/client.ts";

type Loader<T> = (signal: AbortSignal, attempt: number) => Promise<T>;

export interface ReadResult<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  errorStatus: number | null;
  retry: () => void;
}

// Require a stable loader (useCallback). A change of identity invalidates
// the snapshot during render, before the previous effect is cleaned up.
export function useRead<T>(load: Loader<T>, enabled = true): ReadResult<T> {
  const [retryState, setRetryState] = useState<{ load: Loader<T>; count: number }>(() => ({ load, count: 0 }));
  const attempt = retryState.load === load ? retryState.count : 0;
  const [result, setResult] = useState<{
    load: Loader<T>;
    attempt: number;
    data: T | null;
    error: string | null;
    errorStatus: number | null;
  } | null>(null);

  const retry = useCallback(() => {
    setRetryState(prev => ({ load, count: prev.load === load ? prev.count + 1 : 1 }));
  }, [load]);

  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    load(ctrl.signal, attempt).then(data => {
      if (!ctrl.signal.aborted) setResult({ load, attempt, data, error: null, errorStatus: null });
    }).catch(err => {
      if (!ctrl.signal.aborted) {
        setResult({
          load, attempt, data: null,
          errorStatus: err instanceof ApiError ? err.status : null,
          error: err instanceof Error ? err.message : "მოთხოვნა ვერ შესრულდა",
        });
      }
    });
    return () => ctrl.abort();
  }, [load, attempt, enabled]);

  const current = enabled && result?.load === load && result.attempt === attempt ? result : null;
  return {
    data: current?.data ?? null,
    loading: enabled && !current,
    error: current?.error ?? null,
    errorStatus: current?.errorStatus ?? null,
    retry,
  };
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
