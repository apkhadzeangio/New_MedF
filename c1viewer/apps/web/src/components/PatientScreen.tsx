import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EpisodeSummary, PatientSearchItem } from "@1c-to-1r/shared";
import { fetchPatientDocuments, fetchPatientEpisodes, fetchPatientHeader, fetchPatientLabs } from "../api/client.ts";
import { forEpisode, useRead } from "../hooks/useRead.ts";
import { ReadError } from "./ReadError.tsx";
import { OverviewTab, LatestDocuments } from "./OverviewTab.tsx";
import { resolveEpisode } from "./episodeSelection.ts";
import { EpisodePicker } from "./EpisodePicker.tsx";
import { DocumentsTab } from "./DocumentsTab.tsx";
import { LabsTab } from "./LabsTab.tsx";
import { DiagnosesTab } from "./DiagnosesTab.tsx";
import { PresetFillerModal } from "./PresetFillerModal.tsx";

const TABS = { overview: "მიმოხილვა", labs: "ანალიზები", documents: "დოკუმენტები", diagnoses: "დიაგნოზები" };
export type PatientTabKey = keyof typeof TABS;
export interface PatientTarget {
  // undefined = ordinary search; null = ward entry with no verified episode.
  episodeId?: string | null;
  tab?: PatientTabKey;
  documentId?: string;
}
interface PatientScreenProps {
  patientId: string;
  initial: PatientTarget;
  onBack: () => void;
  onPick: (id: string) => void;
  onPatientLoaded: (item: PatientSearchItem) => void;
}

export function PatientScreen({ patientId, initial, onBack, onPick, onPatientLoaded }: PatientScreenProps) {
  const header = useRead(useCallback((signal: AbortSignal) => fetchPatientHeader(patientId, signal), [patientId]));
  const histories = useRead(useCallback((signal: AbortSignal) => fetchPatientEpisodes(patientId, signal), [patientId]));
  const [picked, setPicked] = useState<string | null | undefined>(initial.episodeId);
  const [activeTab, setActiveTab] = useState<PatientTabKey>(initial.tab ?? "overview");
  const [preset, setPreset] = useState(false);
  const [requestedDoc, setRequestedDoc] = useState({ id: initial.documentId, revision: 0 });
  const [labTarget, setLabTarget] = useState<{ filter?: "recent"; row?: string }>({});
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    if (window.matchMedia("(max-width: 640px)").matches) {
      document.querySelector(".patient-context")?.scrollIntoView({ block: "start" });
    }
  }, [activeTab, header.data, histories.data]);
  const patient = header.data;
  const episodes = histories.data?.episodes ?? [];
  const selected = resolveEpisode(histories.data, picked);
  const episode = episodes.find(e => e.id === selected);
  const hasIdentity = patient?.id === patientId && histories.data?.patientId === patientId;
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current || !patient || patient.id !== patientId) return;
    reported.current = true;
    onPatientLoaded({ id: patient.id, fullName: patient.fullName, cards: patient.cards });
  }, [patient, patientId, onPatientLoaded]);

  function choose(id: string) {
    setPicked(id);
    onPick(id);
    setPreset(false);
    setRequestedDoc({ id: undefined, revision: 0 });
    setLabTarget({});
    window.scrollTo(0, 0);
  }

  return (
    <section className="patient-card-shell">
      <div className="patient-context">
        <header className="patient-banner">
          <div className="patient-banner-row">
            <button type="button" className="back-to-ward-btn" onClick={onBack}>← პალატა</button>
            {patient?.id === patientId && (
              <div className="patient-banner-main">
                <h1 className="patient-title">{patient.fullName}</h1>
                <div className="patient-submeta">
                  {[patient.birthDateFormatted, patient.ageYears != null ? `${patient.ageYears} წ.` : "", patient.sex].filter(Boolean).join(" · ")}
                </div>
              </div>
            )}
            {hasIdentity && (
              <>
                {episode ? (
                  <span className={`banner-episode-badge ${episode.isOpen ? "is-open" : ""}`}>
                    ისტ. {episode.number} · {episode.status || (episode.isOpen ? "ღია" : "დახურული")}
                  </span>
                ) : selected === "all" && <strong className="scope-note">ყველა ისტორია</strong>}
                <EpisodePicker episodes={episodes} selected={selected} onPick={choose} />
                {episode?.isStationary && (
                  <button type="button" className="btn-open-preset-filler" onClick={() => setPreset(true)}>
                    ტექსტის მომზადება
                  </button>
                )}
              </>
            )}
          </div>
          {hasIdentity && episode && <EpisodeLine episode={episode} />}
          {hasIdentity && selected === "all" && episodes.some(e => e.isStationary) && (
            <div className="scope-note">ტექსტის მოსამზადებლად აირჩიეთ სტაციონარული ისტორია.</div>
          )}
          {hasIdentity && !episodes.length && <div>პაციენტს ისტორია არ აქვს მითითებული.</div>}
        </header>
        {hasIdentity && selected && (
          <nav className="tabs-bar" aria-label="პაციენტის ჩანართები">
            {(Object.keys(TABS) as PatientTabKey[]).map(tab => (
              <button type="button" key={tab} aria-pressed={activeTab === tab}
                className={`tab-btn ${activeTab === tab ? "is-active" : ""}`}
                onClick={() => { setLabTarget({}); setActiveTab(tab); window.scrollTo(0, 0); }}>{TABS[tab]}</button>
            ))}
          </nav>
        )}
      </div>
      {(header.loading || histories.loading) && <div className="panel-skeleton" role="status">იტვირთება…</div>}
      {(header.error || (patient && patient.id !== patientId)) && <ReadError label="პაციენტის ბარათი" retry={header.retry} reason={header.error} />}
      {(histories.error || (histories.data && histories.data.patientId !== patientId)) && <ReadError label="ისტორიები" retry={histories.retry} reason={histories.error} />}
      {hasIdentity && !selected && <div role="alert" className="alert-error">პალატიდან ისტორია ვერ დადასტურდა.{" "}
        {episodes.length ? "აირჩიეთ ისტორია." :
          <button type="button" className="clinical-link" onClick={() => choose("all")}>ყველა ჩანაწერის ნახვა</button>}
      </div>}
      {hasIdentity && selected && (
        <EpisodeView key={selected} patientId={patientId} episodeId={selected === "all" ? null : selected}
          episodes={episodes} activeTab={activeTab} onShowAll={() => choose("all")} requestedDoc={requestedDoc}
          labTarget={labTarget}
          showLabs={(filter, row) => { setLabTarget({ filter, row }); setActiveTab("labs"); }}
          open={id => { setRequestedDoc(prev => ({ id, revision: prev.revision + 1 })); setActiveTab("documents"); }} />
      )}
      {preset && hasIdentity && patient && episode?.isStationary &&
        <PresetFillerModal key={`preset-${episode.id}`} patient={patient} episode={episode} onClose={() => setPreset(false)} />}
    </section>
  );
}

function EpisodeLine({ episode: e }: { episode: EpisodeSummary }) {
  const from = e.admissionDateFormatted || e.openedDateFormatted;
  const until = e.dischargeDateFormatted || e.closedDateFormatted;
  return (
    <div className="episode-line">
      <span>{[e.type, from, until, e.bedDays != null ? `${e.bedDays} საწოლ-დღე` : "", e.outcome].filter(Boolean).join(" · ")}</span>
      {e.clinicalDiagnosis && <strong>{e.clinicalDiagnosis}</strong>}
    </div>
  );
}

interface EpisodeViewProps {
  patientId: string;
  episodeId: string | null;
  episodes: EpisodeSummary[];
  activeTab: PatientTabKey;
  onShowAll: () => void;
  requestedDoc: { id?: string; revision: number };
  showLabs: (filter?: "recent", row?: string) => void;
  labTarget: { filter?: "recent"; row?: string };
  open: (id?: string) => void;
}

function EpisodeView({ patientId, episodeId, episodes, activeTab, onShowAll, requestedDoc, labTarget, showLabs, open }: EpisodeViewProps) {
  const docs = useRead(useCallback((signal: AbortSignal) => forEpisode(fetchPatientDocuments(patientId, episodeId, signal), patientId, episodeId), [patientId, episodeId]));
  const needsLabs = activeTab === "overview" || activeTab === "labs";
  const [seenLabs, setSeenLabs] = useState(false);
  useEffect(() => { if (needsLabs) setSeenLabs(true); }, [needsLabs]);
  const labs = useRead(useCallback((signal: AbortSignal) => forEpisode(fetchPatientLabs(patientId, episodeId, signal), patientId, episodeId), [patientId, episodeId]), seenLabs || needsLabs);
  const onShowAllEpisodes = episodeId && episodes.length > 1 ? onShowAll : undefined;

  return (
    <div className="tab-content-area">
      {activeTab === "overview" ? (
        <OverviewTab docs={docs} labs={labs} episodes={episodes} all={!episodeId} open={open} showLabs={showLabs} />
      ) : activeTab === "labs" ? (
        <LabsTab initialFilter={labTarget.filter} initialRow={labTarget.row} result={labs} episodes={episodes} all={!episodeId} onShowAllEpisodes={onShowAllEpisodes} />
      ) : activeTab === "diagnoses" ? (
        <>
          {episodeId && <LatestDocuments docs={docs} all={false} open={open} dischargeOnly />}
          <DiagnosesTab patientId={patientId} episodeId={episodeId} hasMultipleEpisodes={episodes.length > 1}
            showEpisodeBadge={!episodeId} onShowAllEpisodes={onShowAllEpisodes} />
        </>
      ) : null}
      <DocumentsTab key={requestedDoc.revision} initialDoc={requestedDoc.id} active={activeTab === "documents"}
        docs={docs} showEpisodeBadge={!episodeId} onShowAllEpisodes={onShowAllEpisodes} />
    </div>
  );
}
