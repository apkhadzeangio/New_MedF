import { useMemo } from "react";
import type { DiagnosisItem, EpisodeSummary, PatientDiagnosesResponse, PatientDocumentsResponse } from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { computePanelFreshness } from "./freshness.ts";
import { extractOverviewProcedures, selectOverviewRecentDocs } from "./patientSummary.ts";
import { OverviewDocsSkeleton } from "./LoadingStates.tsx";
import { ReadError } from "./ReadError.tsx";
import { categoryBadgeClass, shouldMuteMissingText } from "./TimelineTab.tsx";

const diagText = (d: DiagnosisItem) => d.description || d.icd10Name || d.icd10Code || "—";

export function OverviewDiagnosesCard({ diagnoses, episode, now, onShowAll }: {
  diagnoses: ReadResult<PatientDiagnosesResponse>; episode?: EpisodeSummary; now: Date; onShowAll: () => void;
}) {
  const freshness = computePanelFreshness(diagnoses.data?.fetchedAt, now);
  const summary = diagnoses.data?.summary ?? null;
  const items = diagnoses.data?.items ?? [];
  const totalCount = items.length;
  const episodeFallback = episode?.clinicalDiagnosis?.trim() || "";
  const showEpisodeImmediate = Boolean(episodeFallback) && (diagnoses.loading || (!summary && totalCount === 0));

  return (
    <section className="summary-panel overview-area-diag" aria-label="დიაგნოზის შეჯამება">
      <header>
        <div className="summary-heading-group"><h2>დიაგნოზი</h2></div>
        <div className="clinical-actions">
          {freshness.text && !diagnoses.loading && (
            <span className={`summary-freshness ${freshness.isStale ? "is-stale" : ""}`} title={freshness.title}>{freshness.text}</span>
          )}
          <button className="clinical-link" type="button" disabled={diagnoses.loading} onClick={diagnoses.retry}>↻ განახლება</button>
          <button className="summary-jump-btn" type="button" onClick={onShowAll}>
            {totalCount > 0 ? `ყველა (${totalCount}) →` : "დიაგნოზები →"}
          </button>
        </div>
      </header>
      <div className="overview-card-body">
        {showEpisodeImmediate && (
          <div className="ov-diag-primary">
            <span className="ov-diag-kind-tag">ეპიზოდის დიაგნოზი</span>
            <strong>{episodeFallback}</strong>
          </div>
        )}
        {diagnoses.loading ? (
          <div aria-busy="true">
            <span className="sr-only-status" role="status">დიაგნოზები იტვირთება…</span>
            {!episodeFallback && <span className="sk-bar" style={{ width: "84%", height: "16px" }} aria-hidden="true" />}
            <span className="sk-bar sk-bar-sm" style={{ width: "58%" }} aria-hidden="true" />
          </div>
        ) : diagnoses.error ? (
          <ReadError label="დიაგნოზები" retry={diagnoses.retry} reason={diagnoses.error} status={diagnoses.errorStatus} />
        ) : summary ? (
          <>
            {summary.primary.map(d => (
              <div className="ov-diag-primary" key={d.id}>
                {d.icd10Code && <span className="ov-icd-chip">{d.icd10Code}</span>}
                {summary.primaryIsInitialFallback && <span className="ov-diag-kind-tag">პირველადი</span>}
                <strong>{diagText(d)}</strong>
              </div>
            ))}
            {summary.complications.length > 0 && (
              <div className="ov-diag-chips" aria-label="გართულებები">
                {summary.complications.map(c => (
                  <span className="ov-comp-chip" key={c.id} title={diagText(c)}>{c.icd10Code ? `${c.icd10Code} · ` : ""}{diagText(c)}</span>
                ))}
              </div>
            )}
            {summary.comorbidities.length > 0 && (
              <div className="ov-diag-chips" aria-label="თანმხლები დაავადებები">
                {summary.comorbidities.slice(0, 5).map(c => (
                  <span className="ov-comorb-chip" key={c.id} title={diagText(c)}>{c.icd10Code ? `${c.icd10Code} · ` : ""}{diagText(c)}</span>
                ))}
                {summary.comorbidities.length > 5 && (
                  <button type="button" className="summary-jump-btn" onClick={onShowAll}>+{summary.comorbidities.length - 5}</button>
                )}
              </div>
            )}
            <div className="ov-diag-meta">{[summary.snapshotDateFormatted, summary.snapshotSourceGe].filter(Boolean).join(" · ")}</div>
          </>
        ) : totalCount > 0 ? (
          <div className="ov-diag-primary">
            {items[0]!.icd10Code && <span className="ov-icd-chip">{items[0]!.icd10Code}</span>}
            <strong>{diagText(items[0]!)}</strong>
          </div>
        ) : !episodeFallback ? (
          <p className="overview-muted">რეგისტრირებული დიაგნოზი არ მოიძებნა.</p>
        ) : null}
      </div>
    </section>
  );
}

export function OverviewProceduresCard({ docs, episode, all, now, open }: {
  docs: ReadResult<PatientDocumentsResponse>; episode?: EpisodeSummary; all: boolean; now: Date; open: (id?: string) => void;
}) {
  const model = useMemo(() => extractOverviewProcedures(docs.data?.documents ?? [], all ? null : episode, now), [docs.data, all, episode, now]);
  return (
    <section className="summary-panel overview-area-proc" aria-label="ოპერაციები და პროცედურები">
      <header>
        <div className="summary-heading-group"><h2>ოპერაციები / პროცედურები</h2></div>
        <button className="summary-jump-btn" type="button" onClick={() => open()}>დოკუმენტები →</button>
      </header>
      {docs.loading ? (
        <div className="overview-card-body" aria-busy="true">
          <span className="sr-only-status" role="status">ოპერაციები იტვირთება…</span>
          <span className="sk-bar" style={{ width: "76%" }} aria-hidden="true" />
          <span className="sk-bar sk-bar-sm" style={{ width: "52%" }} aria-hidden="true" />
        </div>
      ) : docs.error ? (
        <ReadError label="ოპერაციები" retry={docs.retry} reason={docs.error} status={docs.errorStatus} />
      ) : model.operations.length > 0 || model.procedures.length > 0 ? (
        <div className="ov-proc-list">
          {model.operations.map(({ doc, postOpDays }) => (
            <button type="button" key={doc.id} className="ov-proc-btn" onClick={() => open(doc.id)}>
              <span className="ov-proc-main">
                <span className="ov-proc-title">{doc.templateName}</span>
                {postOpDays === 0 ? <span className="ward-po-pill is-attention">ოპ. დღე</span>
                  : postOpDays != null && postOpDays > 0 ? <span className="ward-po-pill">პ/ო {postOpDays}</span> : null}
                {!doc.posted && <span className="draft-badge">დრაფტი</span>}
                {shouldMuteMissingText(doc) && <span className="no-text-badge">უტექსტო</span>}
              </span>
              <span className="ov-proc-meta">{doc.dateFormatted} {doc.timeFormatted}</span>
            </button>
          ))}
          {model.procedures.map(doc => (
            <button type="button" key={doc.id} className="ov-proc-btn" onClick={() => open(doc.id)}>
              <span className="ov-proc-main">
                <span className="doc-cat-badge cat-procedure">პროცედურა</span>
                <span className="ov-proc-title">{doc.templateName}</span>
                {!doc.posted && <span className="draft-badge">დრაფტი</span>}
              </span>
              <span className="ov-proc-meta">{doc.dateFormatted} {doc.timeFormatted}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="ov-preop-box">
          <p className="overview-muted">ჩატარებული ოპერაცია არ ჩანს.</p>
          {model.preOpDoc && (
            <button type="button" className="ov-preop-link" onClick={() => open(model.preOpDoc!.id)}>
              <span>წინასაოპერაციო: {model.preOpDoc.templateName}</span>
              <span>· {model.preOpDoc.dateFormatted} ›</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function OverviewRecentDocsCard({ docs, all, now, open }: {
  docs: ReadResult<PatientDocumentsResponse>; all: boolean; now: Date; open: (id?: string) => void;
}) {
  const recent = useMemo(() => selectOverviewRecentDocs(docs.data?.documents ?? [], 5), [docs.data]);
  const freshness = computePanelFreshness(docs.data?.fetchedAt, now);
  const docCount = docs.data?.documents.length ?? 0;
  const totalDocs = typeof docs.data?.totalCount === "number" && docs.data.totalCount >= docCount ? docs.data.totalCount : undefined;
  const jumpLabel = totalDocs != null ? `ყველა (${totalDocs}) →` : "ყველა დოკუმენტი →";
  const jumpTitle = totalDocs != null ? `ყველა დოკუმენტის ნახვა (სულ ${totalDocs})` : "ყველა დოკუმენტის ნახვა";

  return (
    <section className="summary-panel overview-area-docs" aria-label="ბოლო დოკუმენტები">
      <header>
        <div className="summary-heading-group">
          <h2>ბოლო დოკუმენტები</h2>
          <span className="summary-scope-badge">კლინიკური</span>
        </div>
        <div className="clinical-actions">
          {freshness.text && !docs.loading && (
            <span className={`summary-freshness ${freshness.isStale ? "is-stale" : ""}`} title={freshness.title}>{freshness.text}</span>
          )}
          <button className="clinical-link" type="button" disabled={docs.loading} onClick={docs.retry}>↻ განახლება</button>
          <button className="summary-jump-btn" type="button" title={jumpTitle} onClick={() => open()}>{jumpLabel}</button>
        </div>
      </header>
      {docs.loading ? <OverviewDocsSkeleton onRetry={docs.retry} />
        : docs.error ? <ReadError label="დოკუმენტები" retry={docs.retry} reason={docs.error} status={docs.errorStatus} />
        : recent.length === 0 ? <div className="overview-card-body"><p className="overview-muted">ჩანაწერები არ მოიძებნა.</p></div>
        : (
          <div className="ov-doc-list">
            {recent.map(doc => (
              <button type="button" key={doc.id} className="ov-doc-btn" onClick={() => open(doc.id)}>
                <span className="ov-doc-main">
                  <span className={`doc-cat-badge ${categoryBadgeClass(doc.category)}`}>{doc.category}</span>
                  <span className="ov-doc-title">{doc.templateName}</span>
                  {!doc.posted && <span className="draft-badge">დრაფტი</span>}
                  {shouldMuteMissingText(doc) && <span className="no-text-badge">უტექსტო</span>}
                </span>
                <span className="ov-doc-meta">
                  {all && `ისტ. ${doc.episodeNumber || "უცნობია"} · `}{doc.dateFormatted} {doc.timeFormatted}
                  {doc.authorName ? ` · ${doc.authorName}` : ""}
                </span>
              </button>
            ))}
          </div>
        )}
      {!docs.loading && !docs.error && (
        <footer className="summary-panel-footer">
          <span>{totalDocs != null ? `სულ ისტორიაში: ${totalDocs} დოკუმენტი` : "ნაჩვენებია ბოლო კლინიკური ჩანაწერები"}</span>
          <button className="summary-jump-btn" type="button" title={jumpTitle} onClick={() => open()}>{jumpLabel}</button>
        </footer>
      )}
    </section>
  );
}
