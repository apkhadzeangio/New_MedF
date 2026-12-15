import { useEffect, useMemo, useState } from "react";
import type { DiagnosisItem, DiagnosisKindCode, PatientDiagnosesResponse } from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { computePanelFreshness } from "./freshness.ts";
import { ReadError } from "./ReadError.tsx";

interface DiagnosesTabProps {
  result: ReadResult<PatientDiagnosesResponse>;
  episodeId: string | null;
  hasMultipleEpisodes: boolean;
  showEpisodeBadge: boolean;
  onShowAllEpisodes?: () => void;
}

const FILTER_ORDER: Array<{ code: DiagnosisKindCode; label: string }> = [
  { code: "primary", label: "ძირითადი" },
  { code: "complication", label: "გართულება" },
  { code: "comorbidity", label: "თანმხლები" },
  { code: "initial", label: "პირველადი" },
  { code: "referral", label: "მიმართვის" },
  { code: "pathological", label: "პათოლოგანატომიური" },
  { code: "other", label: "სხვა" },
];

export function DiagnosesTab({
  result,
  episodeId,
  hasMultipleEpisodes,
  showEpisodeBadge,
  onShowAllEpisodes,
}: DiagnosesTabProps) {
  const { data, loading, error, errorStatus, retry } = result;
  const items = data?.items ?? [];
  const summary = data?.summary;
  const [kindFilter, setKindFilter] = useState<"ALL" | DiagnosisKindCode>("ALL");
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Reset active filter if switching episodes removes that kind
  const countsByKind = useMemo(() => {
    const map = new Map<DiagnosisKindCode, number>();
    for (const item of items) {
      map.set(item.kindCode, (map.get(item.kindCode) ?? 0) + 1);
    }
    return map;
  }, [items]);

  useEffect(() => {
    if (kindFilter !== "ALL" && !countsByKind.get(kindFilter)) {
      setKindFilter("ALL");
    }
  }, [kindFilter, countsByKind]);

  const filteredItems = useMemo(() => {
    if (kindFilter === "ALL") return items;
    return items.filter(x => x.kindCode === kindFilter);
  }, [items, kindFilter]);

  if (loading) {
    return (
      <div className="panel-skeleton" aria-busy="true">
        <div className="skeleton skeleton-block" />
        <div className="skeleton skeleton-block" />
      </div>
    );
  }

  if (error) return <ReadError label="დიაგნოზები" retry={retry} reason={error} status={errorStatus} />;

  const freshness = computePanelFreshness(data?.fetchedAt, new Date(nowTick));
  const toolbar = (
    <div className="diag-toolbar">
      {freshness.text && (
        <span className={`summary-freshness ${freshness.isStale ? "is-stale" : ""}`} title={freshness.title}>
          {freshness.text}
        </span>
      )}
      <button type="button" className="clinical-link" disabled={loading} onClick={retry}>↻ განახლება</button>
    </div>
  );

  if (items.length === 0) {
    return (
      <div className="diagnoses-container">
        {toolbar}
        <div className="empty-state-box">
          <p>არჩეულ ისტორიაში რეგისტრირებული დიაგნოზები არ მოიძებნა.</p>
          {episodeId && hasMultipleEpisodes && onShowAllEpisodes && (
            <button
              type="button"
              className="btn-secondary-link"
              onClick={onShowAllEpisodes}
            >
              ყველა ისტორიის დიაგნოზების ნახვა
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="diagnoses-container">
      {toolbar}
      {/* §6.2 ბოლო ძირითადი + თანმხლები + გართულებები, ICD-10 კოდით */}
      {summary && (
        <section
          className="diag-summary-section"
          aria-label="ბოლო კლინიკური დიაგნოზების შეჯამება"
        >
          <div className="diag-section-header">
            <h3 className="diag-section-title">ბოლო კლინიკური დიაგნოზი</h3>
            <span className="diag-snapshot-meta">
              {[
                summary.snapshotDateFormatted,
                summary.snapshotEpisodeNumber
                  ? `ისტ. ${summary.snapshotEpisodeNumber}`
                  : "",
                summary.snapshotSourceGe,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>

          <div className="diag-summary-card is-primary-card">
            <div className="diag-card-heading">
              <span className="diag-kind-badge is-primary">
                {summary.primaryIsInitialFallback
                  ? "პირველადი (შემოსვლისას)"
                  : "ძირითადი დიაგნოზი"}
              </span>
              <span className="diag-card-count">{summary.primary.length}</span>
            </div>
            <ul className="diag-summary-list is-primary-list">
              {summary.primary.map(d => (
                <li key={d.id} className="diag-summary-row">
                  {d.icd10Code && (
                    <span className="icd10-badge is-lg">{d.icd10Code}</span>
                  )}
                  <span className="diag-summary-text">{d.description}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="diag-summary-grid-two">
            <div className="diag-summary-card is-complication-card">
              <div className="diag-card-heading">
                <span className="diag-kind-badge is-complication">
                  გართულებები
                </span>
                <span className="diag-card-count">
                  {summary.complications.length}
                </span>
              </div>
              {summary.complications.length > 0 ? (
                <ul className="diag-summary-list">
                  {summary.complications.map(d => (
                    <li key={d.id} className="diag-summary-row">
                      {d.icd10Code && (
                        <span className="icd10-badge">{d.icd10Code}</span>
                      )}
                      <span className="diag-summary-text">{d.description}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="diag-card-empty">
                  გართულება არ არის რეგისტრირებული
                </div>
              )}
            </div>

            <div className="diag-summary-card is-comorbidity-card">
              <div className="diag-card-heading">
                <span className="diag-kind-badge is-comorbidity">
                  თანმხლები დაავადებები
                </span>
                <span className="diag-card-count">
                  {summary.comorbidities.length}
                </span>
              </div>
              {summary.comorbidities.length > 0 ? (
                <ul className="diag-summary-list">
                  {summary.comorbidities.map(d => (
                    <li key={d.id} className="diag-summary-row">
                      {d.icd10Code && (
                        <span className="icd10-badge">{d.icd10Code}</span>
                      )}
                      <span className="diag-summary-text">{d.description}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="diag-card-empty">
                  თანმხლები დაავადება არ არის რეგისტრირებული
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* §5 დიაგნოზები ქრონოლოგიურად */}
      <section
        className="diag-history-section"
        aria-label="დიაგნოზების ქრონოლოგია"
      >
        <div className="diag-history-toolbar">
          <h3 className="diag-section-title">
            ქრონოლოგიური ისტორია ({filteredItems.length})
          </h3>
          {episodeId && hasMultipleEpisodes && onShowAllEpisodes && (
            <button
              type="button"
              className="btn-inline-all"
              onClick={onShowAllEpisodes}
            >
              ყველა ისტორიის ჩვენება
            </button>
          )}
        </div>

        <div className="filter-pills-bar" role="toolbar" aria-label="დიაგნოზის ტიპის ფილტრი">
          <button
            type="button"
            className={`filter-pill ${kindFilter === "ALL" ? "is-active" : ""}`}
            onClick={() => setKindFilter("ALL")}
          >
            <span>ყველა</span>
            <span className="pill-count">{items.length}</span>
          </button>
          {FILTER_ORDER.map(f => {
            const cnt = countsByKind.get(f.code) ?? 0;
            if (cnt === 0) return null;
            return (
              <button
                key={f.code}
                type="button"
                className={`filter-pill ${kindFilter === f.code ? "is-active" : ""}`}
                onClick={() =>
                  setKindFilter(prev => (prev === f.code ? "ALL" : f.code))
                }
              >
                <span>{f.label}</span>
                <span className="pill-count">{cnt}</span>
              </button>
            );
          })}
        </div>

        <div className="diag-table-wrap">
          <table className="diag-history-table">
            <thead>
              <tr>
                <th className="diag-col-date">თარიღი</th>
                {showEpisodeBadge && <th className="diag-col-ep">ისტორია</th>}
                <th className="diag-col-kind">ტიპი</th>
                <th className="diag-col-code">ICD-10</th>
                <th className="diag-col-desc">დიაგნოზი</th>
                <th className="diag-col-src">წყარო</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map(d => (
                <tr key={d.id} className={`diag-history-row is-${d.kindCode}`}>
                  <td className="diag-cell-date">
                    <span className="diag-date-main">{d.dateFormatted}</span>
                    {d.timeFormatted && (
                      <span className="diag-date-time">{d.timeFormatted}</span>
                    )}
                  </td>
                  {showEpisodeBadge && (
                    <td className="diag-cell-ep">
                      {d.episodeNumber ? (
                        <span className="tl-episode-chip">{d.episodeNumber}</span>
                      ) : (
                        "—"
                      )}
                    </td>
                  )}
                  <td className="diag-cell-kind">
                    <span className={`diag-kind-badge is-${d.kindCode}`}>
                      {d.kindGe}
                    </span>
                  </td>
                  <td className="diag-cell-code">
                    {d.icd10Code ? (
                      <span className="icd10-badge">{d.icd10Code}</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="diag-cell-desc">{d.description}</td>
                  <td className="diag-cell-src">{d.sourceLabelGe}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
