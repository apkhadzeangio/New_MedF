import { useEffect, useMemo, useState } from "react";
import type {
  DocumentCategoryGe, EpisodeSummary, MedicalDocumentItem, PatientClinicalStatusResponse,
  PatientDiagnosesResponse, PatientDocumentsResponse, PatientLabsResponse,
} from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { labView } from "./labPresentation.ts";
import { LatestLabRows } from "./LatestLabRows.tsx";
import { ReadError } from "./ReadError.tsx";
import { OverviewDocsSkeleton, OverviewLabsSkeleton } from "./LoadingStates.tsx";
import { computePanelFreshness, isAuthErrorMessage } from "./freshness.ts";
import { getSummaryCompleteRowKeys, selectOverviewLabRows } from "./patientSummary.ts";
import { OverviewDiagnosesCard, OverviewProceduresCard, OverviewRecentDocsCard } from "./OverviewCards.tsx";
import { ClinicalStatusStrip } from "./ClinicalStatusStrip.tsx";
import { shouldMuteMissingText } from "./TimelineTab.tsx";

const categories: DocumentCategoryGe[] = [
  "ექიმის ჩანაწერი", "კვლევა", "ოპერაცია და ანესთეზია", "კონსულტაცია", "ეპიკრიზი და გაწერა",
];

interface SummaryProps {
  docs: ReadResult<PatientDocumentsResponse>;
  all: boolean;
  open: (id?: string) => void;
  dischargeOnly?: boolean;
}

export function LatestDocuments({ docs, all, open, dischargeOnly }: SummaryProps) {
  if (docs.loading) return <OverviewDocsSkeleton dischargeOnly={dischargeOnly} onRetry={docs.retry} />;
  if (docs.error) return <ReadError label="დოკუმენტები" retry={docs.retry} reason={docs.error} status={docs.errorStatus} />;
  const items = docs.data?.documents ?? [];
  return (
    <div className="recent-docs">
      {categories.filter(c => !dischargeOnly || c === "ეპიკრიზი და გაწერა").map(category => {
        const doc = items.find(d => d.category === category);
        return (
          <div className="recent-doc" key={category}>
            <div className="recent-meta"><strong>{category}</strong>
              {doc && <span>{all && `ისტ. ${doc.episodeNumber || "უცნობია"} · `}{doc.dateFormatted} {doc.timeFormatted}</span>}
            </div>
            {doc ? <DocumentLink doc={doc} open={open} /> : <small>ჩანაწერი არ მოიძებნა</small>}
          </div>
        );
      })}
    </div>
  );
}

function DocumentLink({ doc, open }: { doc: MedicalDocumentItem; open: (id: string) => void }) {
  return (
    <button type="button" className="clinical-link" onClick={() => open(doc.id)}>
      {doc.templateName} {doc.posted ? <small className="posted-label">გატარებული</small> : <span className="draft-badge">დრაფტი</span>}
      {shouldMuteMissingText(doc) && <span className="no-text-badge">უტექსტო</span>} ›
    </button>
  );
}

interface OverviewProps extends SummaryProps {
  labs: ReadResult<PatientLabsResponse>;
  diagnoses: ReadResult<PatientDiagnosesResponse>;
  clinicalStatus?: ReadResult<PatientClinicalStatusResponse>;
  episodes: EpisodeSummary[];
  episode?: EpisodeSummary;
  showLabs: (filter?: "recent", row?: string) => void;
  showDiagnoses: () => void;
  showOrders?: () => void;
}

export function OverviewTab({
  docs, labs, diagnoses, clinicalStatus, all, episodes, episode, open, showLabs, showDiagnoses, showOrders,
}: OverviewProps) {
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const model = useMemo(() => labView(labs.data?.points ?? []), [labs.data]);
  const { rows: visibleLabs, hiddenAbnormalCount } = useMemo(() => selectOverviewLabRows(model, 12), [model]);
  const summaryCompleteKeys = useMemo(
    () => (labs.data?.summaryOnly ? getSummaryCompleteRowKeys(model) : undefined),
    [labs.data?.summaryOnly, model]
  );
  const unknown = model.rows.filter(r => r.flag === "unknown").length;
  const now = useMemo(() => new Date(nowTick), [nowTick]);
  const labFreshness = computePanelFreshness(labs.data?.fetchedAt, now);

  const authReads = clinicalStatus ? [diagnoses, docs, labs, clinicalStatus] : [diagnoses, docs, labs];
  const authFailure = authReads.find(r => r.errorStatus === 401 || isAuthErrorMessage(r.error));
  if (authFailure) {
    return (
      <ReadError
        label="პაციენტის მონაცემები"
        retry={() => { diagnoses.retry(); docs.retry(); labs.retry(); clinicalStatus?.retry(); }}
        reason={authFailure.error}
        status={401}
        variant="banner"
      />
    );
  }

  return (
    <>
      {!all && clinicalStatus && showOrders && (
        <ClinicalStatusStrip result={clinicalStatus} openDoc={open} showOrders={showOrders} />
      )}
      <div className="overview-grid">
        <OverviewDiagnosesCard diagnoses={diagnoses} episode={all ? undefined : episode} now={now} onShowAll={showDiagnoses} />
        <OverviewProceduresCard docs={docs} episode={episode} all={all} now={now} open={open} />

      <section className="summary-panel overview-area-labs" aria-label="ბოლო ანალიზები">
        <header>
          <div className="summary-heading-group">
            <h2>ბოლო ანალიზები</h2>
            {labs.data?.summaryOnly !== false && <span className="summary-scope-badge">სწრაფი შეჯამება</span>}
          </div>
          <div className="clinical-actions">
            {labFreshness.text && !labs.loading && (
              <span className={`summary-freshness ${labFreshness.isStale ? "is-stale" : ""}`} title={labFreshness.title}>
                {labFreshness.text}
              </span>
            )}
            <button className="clinical-link" type="button" disabled={labs.loading} onClick={labs.retry}>↻ განახლება</button>
            <button className="summary-jump-btn" type="button" onClick={() => showLabs()}>ყველა ანალიზი →</button>
          </div>
        </header>
        {labs.loading ? (
          <OverviewLabsSkeleton onRetry={labs.retry} />
        ) : labs.error ? (
          <ReadError label="ანალიზები" retry={labs.retry} reason={labs.error} status={labs.errorStatus} />
        ) : !visibleLabs.length ? (
          <p>ლაბორატორიული პასუხები არ მოიძებნა.</p>
        ) : (
          <>
            <LatestLabRows
              rows={visibleLabs}
              compact
              splitInspector
              completeTrendRowKeys={summaryCompleteKeys}
              all={all}
              episodes={episodes}
              onSelect={key => showLabs(undefined, key)}
            />
            {hiddenAbnormalCount > 0 && (
              <button className="ov-extra-abnormal-btn" type="button" onClick={() => showLabs("recent")}>
                <span>+{hiddenAbnormalCount} გადახრა</span>
                <span>ყველა ანალიზი →</span>
              </button>
            )}
            {unknown > 0 && (
              <button type="button" className="clinical-link unknown-count" onClick={() => showLabs()}>
                შეფასება უცნობია ({unknown})
              </button>
            )}
            <footer className="summary-panel-footer">
              <span>{labs.data?.isComplete ? "ნაჩვენებია ყველა ბოლო მაჩვენებელი" : "ნაჩვენებია ძირითადი და გადახრილი ანალიზები"}</span>
              <button className="summary-jump-btn" type="button" onClick={() => showLabs()}>ყველა ანალიზი →</button>
            </footer>
          </>
        )}
      </section>

      <OverviewRecentDocsCard docs={docs} all={all} now={now} open={open} />
      </div>
    </>
  );
}
