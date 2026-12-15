import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  PatientSearchItem, WardMovementListItem, WardMovementsResponse, WardMovementTabKind,
} from "@1c-to-1r/shared";
import { ApiError, fetchWardMovements } from "../api/client.ts";
import { filterWardMovements } from "./clinicalStatusHelpers.ts";
import { computePanelFreshness, isAuthErrorMessage } from "./freshness.ts";
import { SlowLoadingHint } from "./LoadingStates.tsx";
import type { PatientTarget } from "./PatientScreen.tsx";
import { ReadError } from "./ReadError.tsx";

export interface WardMovementsViewProps {
  departmentId: string;
  kind: WardMovementTabKind;
  onSelectPatient: (item: PatientSearchItem, target: PatientTarget) => void;
}

const SKELETON_ROWS = [72, 60, 80, 66, 76, 58];

export function WardMovementsView({ departmentId, kind, onSelectPatient }: WardMovementsViewProps) {
  const [data, setData] = useState<WardMovementsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const reloadRef = useRef<() => void>(() => {});
  const label = kind === "discharged" ? "გაწერილი პაციენტები (14 დღე)" : "გადაყვანილი პაციენტები (14 დღე)";

  useEffect(() => {
    let ctrl: AbortController | null = null;
    let loaded = false;
    async function load(forceRefresh: boolean) {
      ctrl?.abort();
      const nextCtrl = new AbortController();
      ctrl = nextCtrl;
      if (loaded) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await fetchWardMovements(departmentId, kind, { days: 14, refresh: forceRefresh, signal: nextCtrl.signal });
        if (nextCtrl.signal.aborted) return;
        if (res.departmentId !== departmentId || res.kind !== kind) throw new Error("განყოფილების მოძრაობის სია არ ემთხვევა");
        loaded = true;
        setData(res);
        setError(null);
        setErrorStatus(null);
      } catch (err) {
        if (!nextCtrl.signal.aborted) {
          const status = err instanceof ApiError ? err.status : null;
          const isAuth = isAuthErrorMessage(err) || status === 401;
          setError(err instanceof Error && err.message ? err.message : "სია ვერ ჩაიტვირთა");
          setErrorStatus(isAuth ? 401 : status);
        }
      } finally {
        if (!nextCtrl.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }
    reloadRef.current = () => { void load(true); };
    void load(false);
    return () => { ctrl?.abort(); };
  }, [departmentId, kind]);

  const validData = data && data.departmentId === departmentId && data.kind === kind ? data : null;
  const isAuth = errorStatus === 401 || isAuthErrorMessage(error);
  const freshness = computePanelFreshness(validData?.fetchedAt);
  const visibleItems = useMemo(() => filterWardMovements(validData?.items ?? [], query), [validData, query]);

  const openPatient = useCallback((item: WardMovementListItem) => {
    onSelectPatient(
      { id: item.patientId, fullName: item.fullName, cards: [] },
      { episodeId: item.episodeId || null, knownName: item.fullName }
    );
  }, [onSelectPatient]);
  const handleRetry = useCallback(() => reloadRef.current(), []);

  return (
    <div className="ward-body ward-movements-view" role="tabpanel" aria-label={label}>
      {refreshing && <div className="refresh-progress-bar" role="progressbar" aria-label="სია ახლდება" />}

      <div className="ward-movements-toolbar">
        <div className="ward-search-box ward-movements-search">
          <input
            type="search"
            className="ward-search-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="ძებნა: პაციენტი, ბარათი №, განყოფილება…"
            aria-label="ძებნა მოძრაობის სიაში"
          />
          {query && (
            <button type="button" className="ward-search-clear" onClick={() => setQuery("")} aria-label="ძებნის გასუფთავება">
              ✕
            </button>
          )}
        </div>
        {validData && (
          <span className="ward-movements-count">ნაჩვენებია <b>{visibleItems.length}</b> / {validData.totalCount}</span>
        )}
        {freshness.text && !loading && (
          <span className={`summary-freshness ${freshness.isStale ? "is-stale" : ""}`} title={freshness.title}>{freshness.text}</span>
        )}
        <button
          type="button"
          className="ward-refresh-btn"
          disabled={loading || refreshing || isAuth}
          onClick={handleRetry}
          title="მოძრაობის სიის განახლება 1C-დან"
        >
          {refreshing ? "განახლება…" : "↻ განახლება"}
        </button>
      </div>

      {validData && error && (
        <ReadError label={label} retry={handleRetry} reason={error} status={isAuth ? 401 : errorStatus} variant="banner" staleDataVisible={!isAuth} />
      )}

      {loading && !validData ? (
        <div className="ward-skeleton-table" aria-busy="true">
          <span className="sr-only-status" role="status">{label} იტვირთება…</span>
          <table className="ward-movements-table" aria-hidden="true">
            <thead>
              <tr><th>თარიღი</th><th>პაციენტი</th><th>ბარათი №</th><th>სტატუსი / სად გადავიდა</th></tr>
            </thead>
            <tbody>
              {SKELETON_ROWS.map((w, idx) => (
                <tr key={idx}>
                  <td><span className="sk-bar" style={{ width: "84px" }} /></td>
                  <td><span className="sk-bar" style={{ width: `${w}%` }} /></td>
                  <td><span className="sk-bar" style={{ width: "68px" }} /></td>
                  <td><span className="sk-bar" style={{ width: "74%" }} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <SlowLoadingHint label={label} onRetry={handleRetry} />
        </div>
      ) : error && !validData ? (
        <ReadError label={label} retry={handleRetry} reason={error} status={isAuth ? 401 : errorStatus} />
      ) : visibleItems.length === 0 ? (
        <div className="empty-state-box">
          <p>
            {query.trim()
              ? "ძებნის მოთხოვნით პაციენტი არ მოიძებნა."
              : kind === "discharged"
                ? "ბოლო 14 დღეში გაწერილი პაციენტები არ მოიძებნა."
                : "ბოლო 14 დღეში სხვა განყოფილებაში გადაყვანილი პაციენტები არ მოიძებნა."}
          </p>
          {query.trim() && (
            <button type="button" className="secondary-action-btn" onClick={() => setQuery("")}>ძებნის გასუფთავება</button>
          )}
        </div>
      ) : (
        <div className="ward-table-wrap">
          <table className="ward-movements-table">
            <thead>
              <tr>
                <th className="wm-col-date">თარიღი</th>
                <th className="wm-col-name">პაციენტი</th>
                <th className="wm-col-card">ბარათი №</th>
                <th className="wm-col-dest">სტატუსი / სად გადავიდა</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map(item => (
                <tr key={`${item.patientId}:${item.episodeId}:${item.period}`} className="wm-row" onClick={() => openPatient(item)}>
                  <td className="wm-cell-date">
                    <span className="wm-date">{item.dateFormatted}</span>
                    {item.timeFormatted && <small className="wm-time">{item.timeFormatted}</small>}
                  </td>
                  <td className="wm-cell-name">
                    <button
                      type="button"
                      className="ward-patient-name"
                      onClick={e => { e.stopPropagation(); openPatient(item); }}
                    >
                      {item.fullName}
                    </button>
                  </td>
                  <td className="wm-cell-card">{item.episodeNumber || "—"}</td>
                  <td className="wm-cell-dest">
                    <span className={`cs-chip ${kind === "discharged" ? "is-ok" : "is-info"}`}>
                      {item.movementLabelGe || (kind === "discharged" ? "გაწერა" : "გადაყვანა")}
                    </span>
                    {item.destinationDepartmentName && <span className="wm-dest-dept">→ {item.destinationDepartmentName}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
