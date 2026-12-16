import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EpisodeSummary, PatientHeaderResponse, PatientSearchItem } from "@1c-to-1r/shared";
import {
  fetchClinicalStatus, fetchPatientDiagnoses, fetchPatientDocuments, fetchPatientEpisodes,
  fetchPatientHeader, fetchPatientLabs,
} from "../api/client.ts";
import { forEpisode, useRead } from "../hooks/useRead.ts";
import { ReadError } from "./ReadError.tsx";
import { OverviewTab, LatestDocuments } from "./OverviewTab.tsx";
import { resolveEpisode } from "./episodeSelection.ts";
import { EpisodePicker } from "./EpisodePicker.tsx";
import { DocumentsTab } from "./DocumentsTab.tsx";
import { LabsTab } from "./LabsTab.tsx";
import { DiagnosesTab } from "./DiagnosesTab.tsx";
import { OrdersMedsTab } from "./OrdersMedsTab.tsx";
import { PresetFillerModal } from "./PresetFillerModal.tsx";
import { DocumentsTabSkeleton, LabsTabSkeleton, OverviewDocsSkeleton, OverviewLabsSkeleton } from "./LoadingStates.tsx";
import { isAuthErrorMessage } from "./freshness.ts";
import { PatientQuickActions } from "./PatientQuickActions.tsx";
import { isBehindSite } from "./siteLinks.ts";
import { PrintStudioModal } from "./print/PrintStudioModal.tsx";
import { formatPrintAgeSex } from "./print/printHelpers.ts";

const TABS = { overview: "მიმოხილვა", labs: "ანალიზები", orders: "დანიშნულება", documents: "დოკუმენტები", diagnoses: "დიაგნოზები" };
export type PatientTabKey = keyof typeof TABS;
export interface PatientTarget {
  // undefined = ordinary search; null = ward entry with no verified episode.
  episodeId?: string | null;
  tab?: PatientTabKey;
  documentId?: string;
  knownName?: string;
}
interface PatientScreenProps {
  patientId: string;
  initial: PatientTarget;
  onBack: () => void;
  onPick: (id: string) => void;
  onPatientLoaded: (item: PatientSearchItem) => void;
}

export function PatientScreen({ patientId, initial, onBack, onPick, onPatientLoaded }: PatientScreenProps) {
  const episodeHint = initial.episodeId;
  const header = useRead(useCallback((signal: AbortSignal) => fetchPatientHeader(patientId, signal), [patientId]));
  const histories = useRead(
    useCallback((signal: AbortSignal) => fetchPatientEpisodes(patientId, signal, episodeHint), [patientId, episodeHint])
  );
  const [picked, setPicked] = useState<string | null | undefined>(initial.episodeId);
  const [activeTab, setActiveTab] = useState<PatientTabKey>(initial.tab ?? "overview");
  const [preset, setPreset] = useState(false);
  const [printStudio, setPrintStudio] = useState<false | "forms" | "history">(false);
  const [requestedDoc, setRequestedDoc] = useState({ id: initial.documentId, revision: 0 });
  const [labTarget, setLabTarget] = useState<{ filter?: "recent"; row?: string }>({});

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    if (window.matchMedia("(max-width: 640px)").matches) {
      document.querySelector(".patient-context")?.scrollIntoView({ block: "start" });
    }
  }, [patientId, activeTab]);

  const patient = header.data;
  const validPatient = patient?.id === patientId ? patient : null;
  const episodes = histories.data?.episodes ?? [];
  const selected = resolveEpisode(histories.data, picked);
  const episode = episodes.find(e => e.id === selected);
  const hasIdentity = Boolean(validPatient && histories.data?.patientId === patientId);
  const reported = useRef(false);

  useEffect(() => {
    if (reported.current || !validPatient) return;
    reported.current = true;
    onPatientLoaded({ id: validPatient.id, fullName: validPatient.fullName, cards: validPatient.cards });
  }, [validPatient, onPatientLoaded]);

  function choose(id: string) {
    setPicked(id);
    onPick(id);
    setPreset(false);
    setPrintStudio(false);
    setRequestedDoc({ id: undefined, revision: 0 });
    setLabTarget({});
    window.scrollTo(0, 0);
  }

  const headerMismatch = Boolean(patient && patient.id !== patientId);
  const historiesMismatch = Boolean(histories.data && histories.data.patientId !== patientId);
  const anyAuthError = header.errorStatus === 401 || histories.errorStatus === 401
    || isAuthErrorMessage(header.error) || isAuthErrorMessage(histories.error);
  const hasBlockingError = anyAuthError || Boolean(header.error) || Boolean(histories.error) || headerMismatch || historiesMismatch;
  const retryIdentity = () => {
    if (header.error || headerMismatch) header.retry();
    if (histories.error || historiesMismatch) histories.retry();
  };
  const primaryBadge = !hasIdentity ? validPatient?.primaryEpisode ?? null : null;
  const showHeaderSkeleton = header.loading && !anyAuthError && !header.error;
  const showQuickActions = Boolean(validPatient && typeof window !== "undefined" && isBehindSite(window.location.pathname));
  const showTabs = !(hasIdentity && !selected);

  return (
    <section className={`patient-card-shell ${showQuickActions ? "has-quick-actions" : ""}`}>
      <div className="patient-context">
        <header className="patient-banner">
          <div className="patient-banner-row">
            <button type="button" className="back-to-ward-btn" onClick={onBack}>← პალატა</button>
            <div className="patient-banner-main">
              {validPatient ? (
                <>
                  <h1 className="patient-title">{validPatient.fullName}</h1>
                  <div className="patient-submeta">
                    {[validPatient.birthDateFormatted, validPatient.ageYears != null ? `${validPatient.ageYears} წ.` : "", validPatient.sex].filter(Boolean).join(" · ")}
                  </div>
                </>
              ) : initial.knownName ? (
                <>
                  <h1 className="patient-title">{initial.knownName}</h1>
                  {showHeaderSkeleton && <span className="sk-bar sk-subtitle" aria-hidden="true" />}
                </>
              ) : showHeaderSkeleton ? (
                <div role="status" aria-label="პაციენტის მონაცემები იტვირთება">
                  <span className="sk-bar sk-title" aria-hidden="true" />
                  <span className="sk-bar sk-subtitle" aria-hidden="true" />
                </div>
              ) : (
                <h1 className="patient-title">პაციენტის ბარათი</h1>
              )}
            </div>
            {hasIdentity ? (
              <>
                {episode ? (
                  <span className={`banner-episode-badge ${episode.isOpen ? "is-open" : ""}`}>
                    ისტ. {episode.number} · {episode.status || (episode.isOpen ? "ღია" : "დახურული")}
                  </span>
                ) : selected === "all" && <strong className="scope-note">ყველა ისტორია</strong>}
                <EpisodePicker episodes={episodes} selected={selected} onPick={choose} />
                {episode && (
                  <>
                    <button type="button" className="btn-open-print-studio btn-print-history" onClick={() => setPrintStudio("history")}
                      title="ისტორიის ყველა ფორმა 1C-ის ფორმით, ერთი ბეჭდვით">
                      🖨 ისტორიის ბეჭდვა
                    </button>
                    <button type="button" className="btn-open-print-studio" onClick={() => setPrintStudio("forms")}>
                      ფორმები / თავფურცელი
                    </button>
                  </>
                )}
                {episode?.isStationary && (
                  <button type="button" className="btn-open-preset-filler" onClick={() => setPreset(true)}>ტექსტის მომზადება</button>
                )}
              </>
            ) : (
              <>
                {primaryBadge && (
                  <span className={`banner-episode-badge ${primaryBadge.isOpen ? "is-open" : ""}`}>
                    ისტ. {primaryBadge.number} · {primaryBadge.isOpen ? "ღია" : "დახურული"}
                  </span>
                )}
                {histories.loading && !anyAuthError && <span className="episode-loading-chip" role="status">ისტორიები…</span>}
              </>
            )}
          </div>
          {hasIdentity && episode && <EpisodeLine episode={episode} />}
          {hasIdentity && selected === "all" && episodes.some(e => e.isStationary) && (
            <div className="scope-note">ტექსტის მოსამზადებლად აირჩიეთ სტაციონარული ისტორია.</div>
          )}
          {hasIdentity && !episodes.length && <div>პაციენტს ისტორია არ აქვს მითითებული.</div>}
        </header>
        {(showTabs || showQuickActions) && (
          <div className="patient-nav-row">
            {showTabs && (
              <div className="tabs-bar" role="tablist" aria-label="პაციენტის განყოფილებები">
                {(Object.keys(TABS) as PatientTabKey[]).map(tab => (
                  <button type="button" key={tab} id={`patient-tab-${tab}`} role="tab" aria-selected={activeTab === tab}
                    aria-controls="patient-tabpanel"
                    className={`tab-btn ${activeTab === tab ? "is-active" : ""}`}
                    onClick={() => { setLabTarget({}); setActiveTab(tab); window.scrollTo(0, 0); }}>{TABS[tab]}</button>
                ))}
              </div>
            )}
            {showQuickActions && validPatient && (
              <PatientQuickActions
                fullName={validPatient.fullName}
                birthDateFormatted={validPatient.birthDateFormatted}
                episodeNumber={hasIdentity ? episode?.number : undefined}
              />
            )}
          </div>
        )}
      </div>

      {anyAuthError ? (
        <ReadError label="პაციენტის ბარათი" retry={retryIdentity} reason={header.error ?? histories.error} status={401} variant="banner" />
      ) : (
        <>
          {(header.error || headerMismatch) && <ReadError label="პაციენტის ბარათი" retry={header.retry} reason={header.error} status={header.errorStatus} />}
          {(histories.error || historiesMismatch) && <ReadError label="ისტორიები" retry={histories.retry} reason={histories.error} status={histories.errorStatus} />}
        </>
      )}

      {!hasIdentity && !hasBlockingError && (header.loading || histories.loading) && (
        <PatientStageSkeleton activeTab={activeTab} onRetry={retryIdentity} />
      )}

      {hasIdentity && !selected && (
        <div role="alert" className="alert-error">პალატიდან ისტორია ვერ დადასტურდა.{" "}
          {episodes.length ? "აირჩიეთ ისტორია." :
            <button type="button" className="clinical-link" onClick={() => choose("all")}>ყველა ჩანაწერის ნახვა</button>}
        </div>
      )}

      {hasIdentity && selected && validPatient && (
        <EpisodeView key={selected} patientId={patientId} patient={validPatient} episodeId={selected === "all" ? null : selected}
          patientPrintLabel={[validPatient.fullName, validPatient.birthDateFormatted, episode ? `ისტ. ${episode.number}` : ""].filter(Boolean).join(" · ")}
          activeEpisode={episode} episodes={episodes} activeTab={activeTab} onShowAll={() => choose("all")}
          requestedDoc={requestedDoc} labTarget={labTarget}
          printStudio={printStudio} onClosePrintStudio={() => setPrintStudio(false)}
          showLabs={(filter, row) => { setLabTarget({ filter, row }); setActiveTab("labs"); }}
          showDiagnoses={() => setActiveTab("diagnoses")} showOrders={() => setActiveTab("orders")}
          open={id => { setRequestedDoc(prev => ({ id, revision: prev.revision + 1 })); setActiveTab("documents"); }} />
      )}

      {preset && hasIdentity && validPatient && episode?.isStationary &&
        <PresetFillerModal key={`preset-${episode.id}`} patient={validPatient} episode={episode} onClose={() => setPreset(false)} />}
    </section>
  );
}

function PatientStageSkeleton({ activeTab, onRetry }: { activeTab: PatientTabKey; onRetry: () => void }) {
  return (
    <div className="tab-content-area" role="tabpanel" id="patient-tabpanel" aria-labelledby={`patient-tab-${activeTab}`}>
      {activeTab === "overview" ? (
        <div className="overview-grid">
          <section className="summary-panel overview-area-diag">
            <header><h2>დიაგნოზი</h2></header>
            <div className="overview-card-body" aria-busy="true">
              <span className="sk-bar" style={{ width: "80%" }} aria-hidden="true" />
              <span className="sk-bar sk-bar-sm" style={{ width: "54%" }} aria-hidden="true" />
            </div>
          </section>
          <section className="summary-panel overview-area-proc">
            <header><h2>ოპერაციები / პროცედურები</h2></header>
            <div className="overview-card-body" aria-busy="true">
              <span className="sk-bar" style={{ width: "74%" }} aria-hidden="true" />
              <span className="sk-bar sk-bar-sm" style={{ width: "48%" }} aria-hidden="true" />
            </div>
          </section>
          <section className="summary-panel overview-area-labs">
            <header><div className="summary-heading-group"><h2>ბოლო ანალიზები</h2><span className="summary-scope-badge">სწრაფი შეჯამება</span></div></header>
            <OverviewLabsSkeleton onRetry={onRetry} />
          </section>
          <section className="summary-panel overview-area-docs">
            <header><div className="summary-heading-group"><h2>ბოლო დოკუმენტები</h2><span className="summary-scope-badge">კლინიკური</span></div></header>
            <OverviewDocsSkeleton onRetry={onRetry} />
          </section>
        </div>
      ) : activeTab === "labs" ? <LabsTabSkeleton onRetry={onRetry} /> : <DocumentsTabSkeleton onRetry={onRetry} />}
    </div>
  );
}

function EpisodeLine({ episode: e }: { episode: EpisodeSummary }) {
  const from = e.admissionDateFormatted || e.openedDateFormatted;
  const until = e.dischargeDateFormatted || e.closedDateFormatted;
  return (
    <div className="episode-line">
      <span>{[e.type, from, until, e.bedDays != null ? `${e.bedDays} საწოლ-დღე` : "", e.outcome].filter(Boolean).join(" · ")}</span>
      {e.clinicalDiagnosis && <strong title={e.clinicalDiagnosis}>{e.clinicalDiagnosis}</strong>}
    </div>
  );
}

interface EpisodeViewProps {
  patientId: string;
  patient: PatientHeaderResponse;
  episodeId: string | null;
  patientPrintLabel: string;
  activeEpisode?: EpisodeSummary;
  episodes: EpisodeSummary[];
  activeTab: PatientTabKey;
  onShowAll: () => void;
  requestedDoc: { id?: string; revision: number };
  printStudio: false | "forms" | "history";
  onClosePrintStudio: () => void;
  showLabs: (filter?: "recent", row?: string) => void;
  showDiagnoses: () => void;
  showOrders: () => void;
  labTarget: { filter?: "recent"; row?: string };
  open: (id?: string) => void;
}

function EpisodeView({
  patientId, patient, episodeId, patientPrintLabel, activeEpisode, episodes, activeTab, onShowAll,
  requestedDoc, printStudio, onClosePrintStudio, labTarget, showLabs, showDiagnoses, showOrders, open,
}: EpisodeViewProps) {
  const needsSummaryDocs = activeTab === "overview" || activeTab === "diagnoses";
  const needsSummaryLabs = activeTab === "overview";
  const needsDiagnoses = activeTab === "overview" || activeTab === "diagnoses";
  const needsClinicalStatus = Boolean(episodeId) && (activeTab === "overview" || activeTab === "orders");
  const [seenSummaryDocs, setSeenSummaryDocs] = useState(needsSummaryDocs);
  const [seenSummaryLabs, setSeenSummaryLabs] = useState(needsSummaryLabs);
  const [seenDiagnoses, setSeenDiagnoses] = useState(needsDiagnoses);
  const [seenClinicalStatus, setSeenClinicalStatus] = useState(needsClinicalStatus);
  const [seenDocs, setSeenDocs] = useState(activeTab === "documents");
  const [forceFullLabs, setForceFullLabs] = useState(false);

  useEffect(() => { if (needsSummaryDocs) setSeenSummaryDocs(true); }, [needsSummaryDocs]);
  useEffect(() => { if (needsSummaryLabs) setSeenSummaryLabs(true); }, [needsSummaryLabs]);
  useEffect(() => { if (needsDiagnoses) setSeenDiagnoses(true); }, [needsDiagnoses]);
  useEffect(() => { if (needsClinicalStatus) setSeenClinicalStatus(true); }, [needsClinicalStatus]);
  useEffect(() => { if (activeTab === "documents") setSeenDocs(true); }, [activeTab]);

  const summaryDocs = useRead(useCallback((signal: AbortSignal, attempt: number) =>
    forEpisode(fetchPatientDocuments(patientId, episodeId, signal, { mode: "summary", refresh: attempt > 0 }), patientId, episodeId),
  [patientId, episodeId]), seenSummaryDocs || needsSummaryDocs);
  const summaryLabs = useRead(useCallback((signal: AbortSignal, attempt: number) =>
    forEpisode(fetchPatientLabs(patientId, episodeId, signal, { mode: "summary", refresh: attempt > 0 }), patientId, episodeId),
  [patientId, episodeId]), seenSummaryLabs || needsSummaryLabs);
  const diagnoses = useRead(useCallback((signal: AbortSignal, attempt: number) =>
    forEpisode(fetchPatientDiagnoses(patientId, episodeId, signal, { refresh: attempt > 0 }), patientId, episodeId),
  [patientId, episodeId]), seenDiagnoses || needsDiagnoses);
  const clinicalStatus = useRead(useCallback((signal: AbortSignal, attempt: number) =>
    forEpisode(fetchClinicalStatus(patientId, episodeId!, { refresh: attempt > 0, signal }), patientId, episodeId),
  [patientId, episodeId]), Boolean(episodeId) && (seenClinicalStatus || needsClinicalStatus));
  const fullDocs = useRead(useCallback((signal: AbortSignal, attempt: number) =>
    forEpisode(fetchPatientDocuments(patientId, episodeId, signal, { mode: "full", refresh: attempt > 0 }), patientId, episodeId),
  [patientId, episodeId]), seenDocs || activeTab === "documents");

  const reuseSummaryLabs = !forceFullLabs && summaryLabs.data?.isComplete === true && !summaryLabs.error;
  const needsFullLabsNow = activeTab === "labs" && !reuseSummaryLabs;
  const [seenFullLabs, setSeenFullLabs] = useState(needsFullLabsNow);
  useEffect(() => { if (needsFullLabsNow) setSeenFullLabs(true); }, [needsFullLabsNow]);

  const fullLabs = useRead(useCallback((signal: AbortSignal, attempt: number) =>
    forEpisode(fetchPatientLabs(patientId, episodeId, signal, { mode: "full", refresh: forceFullLabs || attempt > 0 }), patientId, episodeId),
  [patientId, episodeId, forceFullLabs]), (seenFullLabs || needsFullLabsNow) && !reuseSummaryLabs);
  const triggerFullLabs = useCallback(() => setForceFullLabs(true), []);
  const labsForTab = useMemo(() => (reuseSummaryLabs ? { ...summaryLabs, retry: triggerFullLabs } : fullLabs), [reuseSummaryLabs, summaryLabs, triggerFullLabs, fullLabs]);
  const refreshOverviewDocs = useCallback(() => {
    summaryDocs.retry();
    if (seenDocs) fullDocs.retry();
  }, [summaryDocs.retry, seenDocs, fullDocs.retry]);
  const refreshOverviewLabs = useCallback(() => {
    summaryLabs.retry();
    if (seenFullLabs) fullLabs.retry();
  }, [summaryLabs.retry, seenFullLabs, fullLabs.retry]);
  const overviewDocs = useMemo(() => ({ ...summaryDocs, retry: refreshOverviewDocs }), [summaryDocs, refreshOverviewDocs]);
  const overviewLabs = useMemo(() => ({ ...summaryLabs, retry: refreshOverviewLabs }), [summaryLabs, refreshOverviewLabs]);
  const handleOpenDoc = useCallback((id?: string) => {
    if (id && fullDocs.data && !fullDocs.data.documents.some(d => d.id === id)) {
      fullDocs.retry();
    }
    open(id);
  }, [fullDocs.data, fullDocs.retry, open]);
  const onShowAllEpisodes = episodeId && episodes.length > 1 ? onShowAll : undefined;

  const patientPrintInfo = useMemo(() => ({
    fullName: patient.fullName,
    cardNumber: activeEpisode?.number ?? "",
    ageSex: formatPrintAgeSex(patient.ageYears, patient.sex),
  }), [patient.fullName, patient.ageYears, patient.sex, activeEpisode?.number]);

  return (
    <div className="tab-content-area" role="tabpanel" id="patient-tabpanel" aria-labelledby={`patient-tab-${activeTab}`}>
      {activeTab === "overview" ? (
        <OverviewTab docs={overviewDocs} labs={overviewLabs} diagnoses={diagnoses}
          clinicalStatus={episodeId ? clinicalStatus : undefined} episodes={episodes} episode={activeEpisode} all={!episodeId}
          open={handleOpenDoc} showLabs={showLabs} showDiagnoses={showDiagnoses} showOrders={showOrders} />
      ) : activeTab === "labs" ? (
        <LabsTab initialFilter={labTarget.filter} initialRow={labTarget.row} result={labsForTab} episodes={episodes}
          all={!episodeId} patientPrintInfo={patientPrintInfo} onShowAllEpisodes={onShowAllEpisodes} />
      ) : activeTab === "orders" ? (
        <OrdersMedsTab result={clinicalStatus} all={!episodeId} openDoc={handleOpenDoc} />
      ) : activeTab === "diagnoses" ? (
        <>
          {episodeId && <LatestDocuments docs={overviewDocs} all={false} open={handleOpenDoc} dischargeOnly />}
          <DiagnosesTab result={diagnoses} episodeId={episodeId} hasMultipleEpisodes={episodes.length > 1}
            showEpisodeBadge={!episodeId} onShowAllEpisodes={onShowAllEpisodes} />
        </>
      ) : null}
      <DocumentsTab key={requestedDoc.revision} initialDoc={requestedDoc.id} active={activeTab === "documents"}
        docs={fullDocs} previewDocs={summaryDocs.data?.documents} patientPrintLabel={patientPrintLabel}
        cardNumber={activeEpisode?.number} patientName={patient.fullName}
        showEpisodeBadge={!episodeId} onShowAllEpisodes={onShowAllEpisodes} />
      {printStudio && activeEpisode && (
        <PrintStudioModal
          key={`print-${patient.id}-${activeEpisode.id}`}
          patient={patient}
          episode={activeEpisode}
          initialDocs={fullDocs.data?.documents}
          initialLabs={labsForTab.data?.isComplete !== false ? labsForTab.data?.points : undefined}
          initialMode={printStudio === "history" ? "history" : undefined}
          onClose={onClosePrintStudio}
        />
      )}
    </div>
  );
}
