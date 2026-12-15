import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DocumentCategoryGe, MedicalDocumentItem, PatientDocumentsResponse } from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { ReadError } from "./ReadError.tsx";
import { DocumentsTabSkeleton } from "./LoadingStates.tsx";
import { computePanelFreshness } from "./freshness.ts";
import { DocumentViewerPane } from "./DocumentViewerPane.tsx";
import { GroupedDocumentsList } from "./GroupedDocumentsList.tsx";
import { ProtocolsTab } from "./ProtocolsTab.tsx";
import { TimelineTab } from "./TimelineTab.tsx";

interface Props {
  docs: ReadResult<PatientDocumentsResponse>;
  previewDocs?: MedicalDocumentItem[];
  patientPrintLabel?: string;
  cardNumber?: string;
  patientName?: string;
  active: boolean;
  initialDoc?: string;
  showEpisodeBadge: boolean;
  onShowAllEpisodes?: () => void;
}

type DocMode = "grouped" | "timeline" | "protocols";

// Selections and list positions live for one episode. Only an active reader loads a document.
export function DocumentsTab({ docs, previewDocs, patientPrintLabel, cardNumber, patientName, active, initialDoc, showEpisodeBadge, onShowAllEpisodes }: Props) {
  const [mode, setMode] = useState<DocMode>("grouped");
  const [category, setCategory] = useState<"all" | DocumentCategoryGe>("all");
  const [showOrders, setShowOrders] = useState(true);
  const [showEmpty, setShowEmpty] = useState(false);
  const [timelineId, setTimelineId] = useState<string | null>(initialDoc ?? null);
  const [template, setTemplate] = useState("all");
  // undefined means auto-select the newest matching protocol. null means explicitly closed.
  const [protocolId, setProtocolId] = useState<string | null>();
  const [nowTick, setNowTick] = useState(() => Date.now());
  const list = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const scroll = useRef({ grouped: 0, timeline: 0, protocols: 0 });
  const returnTo = useRef<string | null>(null);
  const documents = docs.data?.documents;
  const hasLoadedList = Boolean(documents && !docs.loading);
  const protocols = useMemo(() => documents?.filter(d => !d.isLab && !d.isOrder) ?? [], [documents]);
  const visible = useMemo(() => template === "all" ? protocols : protocols.filter(d => d.templateName === template), [protocols, template]);
  const id = mode === "protocols" ? (protocolId === undefined ? visible[0]?.id ?? null : protocolId) : timelineId;
  const inPreview = Boolean(id && previewDocs?.some(d => d.id === id));
  const found = Boolean(id && (hasLoadedList ? documents!.some(d => d.id === id) : inPreview));

  const close = useCallback(() => {
    returnTo.current = id;
    if (mode === "protocols") setProtocolId(null);
    else setTimelineId(null);
  }, [id, mode]);

  useEffect(() => {
    const t = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!active || !id) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[aria-modal="true"]')) close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, id, close]);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !active) return;
    el.scrollTop = scroll.current[mode];
    const target = returnTo.current ?? id;
    const button = Array.from(el.querySelectorAll<HTMLButtonElement>("button[data-doc]"))
      .find(b => b.dataset.doc === target);
    if (button && el.clientHeight) {
      if (returnTo.current || document.activeElement === document.body) button.focus({ preventScroll: true });
      const row = button.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      if (row.top < bounds.top || row.bottom > bounds.bottom) el.scrollTop += row.top - bounds.top - 8;
    }
    if (found && !el.clientHeight) {
      reader.current?.querySelector("button")?.focus({ preventScroll: true });
      if (window.innerWidth <= 640) reader.current?.scrollIntoView({ block: "start" });
    }
    returnTo.current = null;
  }, [active, mode, id, found, documents]);

  if (!active) return null;
  if (!hasLoadedList && !found) {
    if (docs.error) return <ReadError label="დოკუმენტები" retry={docs.retry} reason={docs.error} status={docs.errorStatus} />;
    return <DocumentsTabSkeleton onRetry={docs.retry} />;
  }

  const freshness = computePanelFreshness(docs.data?.fetchedAt, new Date(nowTick));
  const shared = { showEpisodeBadge, onShowAllEpisodes };
  return (
    <section className="documents-tab">
      <div className="document-modes">
        <button type="button" className="filter-pill" aria-pressed={mode === "grouped"}
          disabled={!hasLoadedList} onClick={() => setMode("grouped")}>ჯგუფებით</button>
        <button type="button" className="filter-pill" aria-pressed={mode === "timeline"}
          disabled={!hasLoadedList} onClick={() => setMode("timeline")}>ქრონოლოგია</button>
        <button type="button" className="filter-pill" aria-pressed={mode === "protocols"}
          disabled={!hasLoadedList} onClick={() => setMode("protocols")}>ოქმები</button>
        <div className="document-modes-actions">
          {freshness.text && hasLoadedList && (
            <span className={`summary-freshness ${freshness.isStale ? "is-stale" : ""}`} title={freshness.title}>
              {freshness.text}
            </span>
          )}
          <button type="button" className="clinical-link" disabled={docs.loading} onClick={docs.retry}>
            ↻ განახლება
          </button>
        </div>
      </div>
      {hasLoadedList && id && !found && <div role="status">არჩეული დოკუმენტი სიაში აღარ არის.</div>}
      <div className={`document-layout ${found ? "with-document" : ""}`}>
        <div className="document-scroll" ref={list} key={mode}
          onScroll={e => { if (e.currentTarget.clientHeight) scroll.current[mode] = e.currentTarget.scrollTop; }}>
          {!hasLoadedList ? (
            docs.error
              ? <ReadError label="დოკუმენტების სია" retry={docs.retry} reason={docs.error} status={docs.errorStatus} variant="banner" />
              : <DocumentsTabSkeleton compact onRetry={docs.retry} />
          ) : mode === "grouped" ? (
            <GroupedDocumentsList {...shared} documents={documents!} openedDocId={timelineId} setOpenedDocId={setTimelineId}
              showOrders={showOrders} setShowOrders={setShowOrders} showEmptyOrders={showEmpty} setShowEmptyOrders={setShowEmpty} />
          ) : mode === "timeline" ? (
            <TimelineTab {...shared} documents={documents!} openedDocId={timelineId} setOpenedDocId={setTimelineId}
              selectedCategory={category} setSelectedCategory={setCategory} showOrders={showOrders}
              setShowOrders={setShowOrders} showEmptyOrders={showEmpty} setShowEmptyOrders={setShowEmpty} />
          ) : (
            <ProtocolsTab {...shared} protocols={protocols} visibleProtocols={visible}
              selectedDocId={id} setSelectedDocId={setProtocolId} selectedTemplateName={template}
              setSelectedTemplateName={name => { setTemplate(name); setProtocolId(undefined); }} />
          )}
        </div>
        {found && id && (
          <div className="document-reader" ref={reader}>
            <button type="button" className="clinical-link document-back" onClick={close}>← სიაში</button>
            <DocumentViewerPane
              key={id}
              documentId={id}
              patientPrintLabel={patientPrintLabel}
              cardNumber={cardNumber}
              patientName={patientName}
              documentNumber={(documents ?? previewDocs ?? []).find(d => d.id === id)?.number || undefined}
              onClose={close}
            />
          </div>
        )}
      </div>
    </section>
  );
}
