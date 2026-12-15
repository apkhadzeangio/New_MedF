import { useEffect, useMemo, useState } from "react";
import type { DocumentCategoryGe, EpisodeSummary, MedicalDocumentItem, PatientDocumentsResponse, PatientLabsResponse } from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { labView } from "./labPresentation.ts";
import { LatestLabRows } from "./LatestLabRows.tsx";
import { ReadError } from "./ReadError.tsx";
import { OverviewDocsSkeleton, OverviewLabsSkeleton } from "./LoadingStates.tsx";
import { computePanelFreshness } from "./freshness.ts";
import { shouldMuteMissingText } from "./TimelineTab.tsx";

const categories: DocumentCategoryGe[] = ["ექიმის ჩანაწერი", "კვლევა", "ოპერაცია და ანესთეზია", "კონსულტაცია", "ეპიკრიზი და გაწერა"];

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
  episodes: EpisodeSummary[];
  showLabs: (filter?: "recent", row?: string) => void;
}

export function OverviewTab({ docs, labs, all, episodes, open, showLabs }: OverviewProps) {
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const model = useMemo(() => labView(labs.data?.points ?? []), [labs.data]);
  const pinned = model.rows.filter(r => r.group.pinnedRank !== null);
  const visible = pinned.length ? pinned : model.rows.slice(0, 6);
  const extra = model.recent.filter(r => !visible.includes(r));
  const unknown = model.rows.filter(r => r.flag === "unknown").length;

  const now = new Date(nowTick);
  const labFreshness = computePanelFreshness(labs.data?.fetchedAt, now);
  const docFreshness = computePanelFreshness(docs.data?.fetchedAt, now);
  const docCount = docs.data?.documents.length ?? 0;
  const totalDocs = typeof docs.data?.totalCount === "number" && docs.data.totalCount >= docCount
    ? docs.data.totalCount
    : undefined;
  const jumpDocsLabel = totalDocs != null ? `ყველა (${totalDocs}) →` : "ყველა დოკუმენტი →";
  const jumpDocsTitle = totalDocs != null ? `ყველა დოკუმენტის ნახვა (სულ ${totalDocs})` : "ყველა დოკუმენტის ნახვა";

  return (
    <div className="clinical-overview">
      <section className="summary-panel">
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
        ) : !visible.length ? (
          <p>ლაბორატორიული პასუხები არ მოიძებნა.</p>
        ) : (
          <>
            <LatestLabRows rows={visible} compact all={all} episodes={episodes} onSelect={key => showLabs(undefined, key)} />
            {model.recent.length > 0 && (
              <button className="more-abnormal" type="button" onClick={() => showLabs("recent")}>
                <strong>ბოლო გადახრები ({model.recent.length}) →</strong>
                {extra.length > 0 && (
                  <span>
                    დამატებით · {extra.slice(0, 2).map(r => r.group.parameterName).join(", ")}
                    {extra.length > 2 && ` +${extra.length - 2}`}
                  </span>
                )}
              </button>
            )}
            {unknown > 0 && (
              <button type="button" className="clinical-link unknown-count" onClick={() => showLabs()}>
                შეფასება უცნობია ({unknown})
              </button>
            )}
            <footer className="summary-panel-footer">
              <span>{labs.data?.isComplete ? "ნაჩვენებია ყველა ბოლო მაჩვენებელი" : "ნაჩვენებია ბოლო ანალიზების შეჯამება"}</span>
              <button className="summary-jump-btn" type="button" onClick={() => showLabs()}>ყველა ანალიზი →</button>
            </footer>
          </>
        )}
      </section>

      <section className="summary-panel">
        <header>
          <div className="summary-heading-group">
            <h2>ბოლო დოკუმენტები</h2>
            <span className="summary-scope-badge">კატეგორიის ბოლო</span>
          </div>
          <div className="clinical-actions">
            {docFreshness.text && !docs.loading && (
              <span className={`summary-freshness ${docFreshness.isStale ? "is-stale" : ""}`} title={docFreshness.title}>
                {docFreshness.text}
              </span>
            )}
            <button className="clinical-link" type="button" disabled={docs.loading} onClick={docs.retry}>↻ განახლება</button>
            <button className="summary-jump-btn" type="button" title={jumpDocsTitle} onClick={() => open()}>{jumpDocsLabel}</button>
          </div>
        </header>
        <LatestDocuments docs={docs} all={all} open={open} />
        {!docs.loading && !docs.error && (
          <footer className="summary-panel-footer">
            <span>{totalDocs != null ? `სულ ისტორიაში: ${totalDocs} დოკუმენტი` : "ნაჩვენებია კატეგორიის ბოლო ჩანაწერები"}</span>
            <button className="summary-jump-btn" type="button" title={jumpDocsTitle} onClick={() => open()}>{jumpDocsLabel}</button>
          </footer>
        )}
      </section>
    </div>
  );
}
