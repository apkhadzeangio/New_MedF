import { useMemo } from "react";
import type { DocumentCategoryGe, EpisodeSummary, MedicalDocumentItem, PatientDocumentsResponse, PatientLabsResponse } from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { labView } from "./labPresentation.ts";
import { LatestLabRows } from "./LatestLabRows.tsx";
import { ReadError } from "./ReadError.tsx";
import { shouldMuteMissingText } from "./TimelineTab.tsx";

const categories: DocumentCategoryGe[] = ["ექიმის ჩანაწერი", "კვლევა", "ოპერაცია და ანესთეზია", "კონსულტაცია", "ეპიკრიზი და გაწერა"];

interface SummaryProps {
  docs: ReadResult<PatientDocumentsResponse>;
  all: boolean;
  open: (id?: string) => void;
  dischargeOnly?: boolean;
}

export function LatestDocuments({ docs, all, open, dischargeOnly }: SummaryProps) {
  if (docs.loading) return <p role="status">ჩანაწერები იტვირთება…</p>;
  if (docs.error) return <ReadError label="დოკუმენტები" retry={docs.retry} reason={docs.error} />;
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
  const model = useMemo(() => labView(labs.data?.points ?? []), [labs.data]);
  const pinned = model.rows.filter(r => r.group.pinnedRank !== null);
  const visible = pinned.length ? pinned : model.rows.slice(0, 6);
  const extra = model.recent.filter(r => !visible.includes(r));
  const unknown = model.rows.filter(r => r.flag === "unknown").length;
  return (
    <div className="clinical-overview">
      <section className="summary-panel">
        <header>
          <h2>ბოლო ანალიზები</h2>
          <div className="clinical-actions">
            <button className="clinical-link" type="button" disabled={labs.loading} onClick={labs.retry}>განახლება</button>
            <button className="clinical-link" type="button" onClick={() => showLabs()}>ყველა ანალიზი →</button>
          </div>
        </header>
        {labs.loading ? <p role="status">ანალიზები იტვირთება…</p>
          : labs.error ? <ReadError label="ანალიზები" retry={labs.retry} reason={labs.error} />
          : !visible.length ? <p>ლაბორატორიული პასუხები არ მოიძებნა.</p>
          : <>
            <LatestLabRows rows={visible} compact all={all} episodes={episodes} onSelect={key => showLabs(undefined, key)} />
            {model.recent.length > 0 && <button className="more-abnormal" type="button" onClick={() => showLabs("recent")}>
              <strong>ბოლო გადახრები ({model.recent.length}) →</strong>
              {extra.length > 0 && <span>დამატებით · {extra.slice(0, 2).map(r => r.group.parameterName).join(", ")}
                {extra.length > 2 && ` +${extra.length - 2}`}</span>}
            </button>}
            {unknown > 0 && <button type="button" className="clinical-link unknown-count" onClick={() => showLabs()}>შეფასება უცნობია ({unknown})</button>}
          </>}
      </section>
      <section className="summary-panel">
        <header>
          <h2>ბოლო დოკუმენტები</h2>
          <div className="clinical-actions">
            <button className="clinical-link" type="button" disabled={docs.loading} onClick={docs.retry}>განახლება</button>
            <button className="clinical-link" type="button" onClick={() => open()}>ყველა დოკუმენტი →</button>
          </div>
        </header>
        <LatestDocuments docs={docs} all={all} open={open} />
      </section>
    </div>
  );
}
