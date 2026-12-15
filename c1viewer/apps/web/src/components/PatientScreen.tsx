import React, { useEffect, useRef, useState } from "react";
import type {
  EpisodeSummary,
  MedicalDocumentItem,
  PatientHeaderResponse,
  PatientSearchItem,
} from "@1c-to-1r/shared";
import {
  fetchPatientDocuments,
  fetchPatientEpisodes,
  fetchPatientHeader,
} from "../api/client.ts";
import { TimelineTab } from "./TimelineTab.tsx";
import { ProtocolsTab } from "./ProtocolsTab.tsx";
import { LabsTab } from "./LabsTab.tsx";
import { DiagnosesTab } from "./DiagnosesTab.tsx";
import { PresetFillerModal } from "./PresetFillerModal.tsx";

export type PatientTabKey = "timeline" | "protocols" | "labs" | "diagnoses";

const TABS: Array<{ key: PatientTabKey; label: string }> = [
  { key: "timeline", label: "ქრონოლოგია" },
  { key: "protocols", label: "ოქმები" },
  { key: "labs", label: "ანალიზები" },
  { key: "diagnoses", label: "დიაგნოზები" },
];

interface PatientScreenProps {
  patientId: string;
  onPatientLoaded?: (summary: PatientSearchItem) => void;
}

export function PatientScreen({
  patientId,
  onPatientLoaded,
}: PatientScreenProps) {
  const [header, setHeader] = useState<PatientHeaderResponse | null>(null);
  const [episodes, setEpisodes] = useState<EpisodeSummary[]>([]);
  // "all" means all episodes of the patient; otherwise specific episode GUID
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);
  const userPickedEpisodeRef = useRef(false);
  const [activeTab, setActiveTab] = useState<PatientTabKey>("timeline");

  const [documents, setDocuments] = useState<MedicalDocumentItem[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);

  const [loadingHeader, setLoadingHeader] = useState(true);
  const [loadingEpisodes, setLoadingEpisodes] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [presetModalOpen, setPresetModalOpen] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoadingHeader(true);
    setLoadingEpisodes(true);
    setError(null);
    setHeader(null);
    setEpisodes([]);
    setSelectedEpisodeId(null);
    setPresetModalOpen(false);
    userPickedEpisodeRef.current = false;

    // Parallel requests for header + episodes (§7: პაციენტის ეკრანი <= 2 წმ)
    fetchPatientHeader(patientId, ctrl.signal)
      .then(h => {
        setHeader(h);
        if (h.primaryEpisode && !userPickedEpisodeRef.current) {
          setSelectedEpisodeId(prev => prev ?? h.primaryEpisode!.id);
        }
        onPatientLoaded?.({
          id: h.id,
          fullName: h.fullName,
          cards: h.cards,
        });
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "პაციენტის ჩატვირთვის შეცდომა");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingHeader(false);
      });

    fetchPatientEpisodes(patientId, ctrl.signal)
      .then(epRes => {
        setEpisodes(epRes.episodes);
        if (!userPickedEpisodeRef.current) {
          if (epRes.episodes.length > 0) {
            const preferredId =
              epRes.defaultEpisodeId ?? epRes.episodes[0]?.id ?? "all";
            setSelectedEpisodeId(preferredId);
          } else {
            setSelectedEpisodeId("all");
          }
        }
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(prev =>
          prev ?? (err instanceof Error ? err.message : "ისტორიების ჩატვირთვის შეცდომა")
        );
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingEpisodes(false);
      });

    return () => ctrl.abort();
  }, [patientId]);

  // Load medical documents whenever patientId or selectedEpisodeId resolves
  useEffect(() => {
    if (!selectedEpisodeId) return;
    const ctrl = new AbortController();
    setLoadingDocs(true);

    const epParam = selectedEpisodeId === "all" ? null : selectedEpisodeId;
    fetchPatientDocuments(patientId, epParam, ctrl.signal)
      .then(res => {
        setDocuments(res.documents);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setDocuments([]);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingDocs(false);
      });

    return () => ctrl.abort();
  }, [patientId, selectedEpisodeId]);

  const isAllEpisodes = selectedEpisodeId === "all";
  const activeEpisode = isAllEpisodes
    ? null
    : episodes.find(e => e.id === selectedEpisodeId) ?? null;

  // Stationary episode eligible for Stage 1 "შაბლონიდან შევსება"
  const stationaryPresetEpisode = activeEpisode
    ? activeEpisode.isStationary
      ? activeEpisode
      : null
    : isAllEpisodes
      ? episodes.find(e => e.isStationary) ?? null
      : null;

  // Build §6.2 header banner text: `გვარი სახელი · 67 წ · მ · ისტ. A 1234/26 (სტაციონარი, ღია)`
  const bannerEpisode = activeEpisode
    ? {
        number: activeEpisode.number,
        type: activeEpisode.type,
        status: activeEpisode.status || (activeEpisode.isOpen ? "ღია" : "დახურული"),
        isOpen: activeEpisode.isOpen,
      }
    : header?.primaryEpisode
      ? {
          number: header.primaryEpisode.number,
          type: header.primaryEpisode.type,
          status: header.primaryEpisode.isOpen ? "ღია" : "დახურული",
          isOpen: header.primaryEpisode.isOpen,
        }
      : null;

  if (error && !header) {
    return (
      <div className="alert-error" role="alert">
        <strong>ვერ ჩაიტვირთა პაციენტის ბარათი:</strong> {error}
      </div>
    );
  }

  return (
    <div className="patient-card-shell">
      {/* §6.2 პაციენტის სათაური */}
      <header className="patient-banner">
        {loadingHeader ? (
          <div className="skeleton-row">
            <div className="skeleton skeleton-title" />
            <div className="skeleton skeleton-meta" />
          </div>
        ) : header ? (
          <div className="patient-banner-row">
            <div className="patient-banner-main">
              <h1 className="patient-title">
                <span className="patient-fullname">{header.fullName}</span>
                {header.ageYears !== null && (
                  <>
                    <span className="sep">·</span>
                    <span>{header.ageYears} წ</span>
                  </>
                )}
                {header.sex && (
                  <>
                    <span className="sep">·</span>
                    <span>{header.sex}</span>
                  </>
                )}
                {bannerEpisode && (
                  <>
                    <span className="sep">·</span>
                    <span
                      className={`banner-episode-badge ${
                        bannerEpisode.isOpen ? "is-open" : ""
                      }`}
                    >
                      ისტ. {bannerEpisode.number} ({bannerEpisode.type},{" "}
                      {bannerEpisode.status})
                    </span>
                  </>
                )}
              </h1>
              {header.birthDateFormatted && (
                <div className="patient-submeta">
                  დაბადების თარიღი: <b>{header.birthDateFormatted}</b> · სულ ისტორია:{" "}
                  <b>{episodes.length || header.cards.length}</b>
                </div>
              )}
            </div>

            {stationaryPresetEpisode && (
              <div className="patient-banner-actions">
                <button
                  type="button"
                  className="btn-open-preset-filler"
                  onClick={() => setPresetModalOpen(true)}
                  title={`სტაციონარული ბარათი № ${stationaryPresetEpisode.number} — 5 დოკუმენტის მომზადება და კოპირება (1C-ში ჩაწერის გარეშე)`}
                >
                  ✦ შაბლონიდან შევსება
                </button>
              </div>
            )}
          </div>
        ) : null}
      </header>

      {/* §6.2 ორსვეტიანი განლაგება: მარცხნივ ისტორიები, მარჯვნივ ჩანართები */}
      <div className="patient-workspace">
        <aside className="episodes-sidebar" aria-label="პაციენტის ისტორიები">
          <div className="sidebar-heading">
            <span>ისტორიები</span>
            {!loadingEpisodes && (
              <span className="sidebar-count">{episodes.length}</span>
            )}
          </div>

          {loadingEpisodes ? (
            <div className="episodes-skeleton-list">
              <div className="skeleton skeleton-card" />
              <div className="skeleton skeleton-card" />
              <div className="skeleton skeleton-card" />
            </div>
          ) : episodes.length === 0 ? (
            <div className="episodes-empty">
              ამ პაციენტზე სამედიცინო ბარათი არ მოიძებნა
            </div>
          ) : (
            <ul className="episodes-list">
              {episodes.length > 1 && (
                <li>
                  <button
                    type="button"
                    className={`episode-item is-all-item ${
                      isAllEpisodes ? "is-selected" : ""
                    }`}
                    onClick={() => {
                      userPickedEpisodeRef.current = true;
                      setSelectedEpisodeId("all");
                    }}
                  >
                    <div className="episode-row-top">
                      <span className="episode-number">
                        <span className="episode-arrow" aria-hidden="true">
                          {isAllEpisodes ? "▸" : " "}
                        </span>
                        ყველა ისტორია ({episodes.length})
                      </span>
                    </div>
                    <div className="episode-row-dates">
                      სრული ქრონოლოგია და ოქმები
                    </div>
                  </button>
                </li>
              )}
              {episodes.map(ep => {
                const selected = !isAllEpisodes && ep.id === (activeEpisode?.id ?? null);
                return (
                  <li key={ep.id}>
                    <button
                      type="button"
                      className={`episode-item ${selected ? "is-selected" : ""}`}
                      onClick={() => {
                        userPickedEpisodeRef.current = true;
                        setSelectedEpisodeId(ep.id);
                      }}
                    >
                      <div className="episode-row-top">
                        <span className="episode-number">
                          <span className="episode-arrow" aria-hidden="true">
                            {selected ? "▸" : " "}
                          </span>
                          {ep.number}
                        </span>
                        {ep.isOpen && (
                          <span
                            className="episode-open-dot"
                            title={`სტატუსი: ${ep.status}`}
                          >
                            ●
                          </span>
                        )}
                      </div>

                      <div className="episode-row-type">
                        <span
                          className={`type-tag ${
                            ep.isStationary ? "is-stat" : "is-amb"
                          }`}
                        >
                          {ep.type}
                        </span>
                        <span
                          className={`status-tag ${
                            ep.isOpen ? "is-open" : "is-closed"
                          }`}
                        >
                          {ep.status}
                        </span>
                      </div>

                      <div className="episode-row-dates">
                        {ep.isStationary ? (
                          <>
                            <span>
                              {ep.admissionDateFormatted ||
                                ep.openedDateFormatted ||
                                "—"}
                              {" → "}
                              {ep.dischargeDateFormatted ||
                                (ep.isOpen ? "დღემდე" : "—")}
                            </span>
                            {ep.bedDays !== null && (
                              <span className="bed-days-chip">
                                {ep.bedDays} საწოლ-დღე
                              </span>
                            )}
                          </>
                        ) : (
                          <span>
                            გახსნა: {ep.openedDateFormatted || "—"}
                            {ep.closedDateFormatted
                              ? ` · დახურვა: ${ep.closedDateFormatted}`
                              : ""}
                          </span>
                        )}
                      </div>

                      {ep.outcome && (
                        <div className="episode-row-outcome">
                          შედეგი: <b>{ep.outcome}</b>
                        </div>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className="patient-main-panel">
          <nav className="tabs-bar" role="tablist" aria-label="პაციენტის ჩანართები">
            {TABS.map(t => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={activeTab === t.key}
                className={`tab-btn ${activeTab === t.key ? "is-active" : ""}`}
                onClick={() => setActiveTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="tab-content-area">
            {activeEpisode && (
              <div className="episode-compact-strip">
                <span>
                  <b>ისტორია № {activeEpisode.number}</b> ({activeEpisode.type},{" "}
                  {activeEpisode.status})
                </span>
                {activeEpisode.isStationary ? (
                  <span>
                    შემოსვლა:{" "}
                    <b>
                      {activeEpisode.admissionDateFormatted ||
                        activeEpisode.openedDateFormatted ||
                        "—"}
                    </b>
                    {" · "}გაწერა:{" "}
                    <b>
                      {activeEpisode.dischargeDateFormatted ||
                        (activeEpisode.isOpen ? "სტაციონარშია" : "—")}
                    </b>
                    {activeEpisode.bedDays !== null
                      ? ` · ${activeEpisode.bedDays} საწოლ-დღე`
                      : ""}
                    {activeEpisode.outcome
                      ? ` · შედეგი: ${activeEpisode.outcome}`
                      : ""}
                  </span>
                ) : (
                  <span>
                    გახსნა: <b>{activeEpisode.openedDateFormatted || "—"}</b>
                    {activeEpisode.closedDateFormatted
                      ? ` · დახურვა: ${activeEpisode.closedDateFormatted}`
                      : ""}
                  </span>
                )}
                {activeEpisode.clinicalDiagnosis && (
                  <span
                    className="episode-strip-diag"
                    title={activeEpisode.clinicalDiagnosis}
                  >
                    დიაგნოზი: <b>{activeEpisode.clinicalDiagnosis}</b>
                  </span>
                )}
              </div>
            )}

            {activeTab === "timeline" ? (
              <TimelineTab
                documents={documents}
                loading={loadingDocs || (!selectedEpisodeId && loadingEpisodes)}
                showEpisodeBadge={isAllEpisodes}
                onShowAllEpisodes={
                  !isAllEpisodes && episodes.length > 0
                    ? () => {
                        userPickedEpisodeRef.current = true;
                        setSelectedEpisodeId("all");
                      }
                    : undefined
                }
              />
            ) : activeTab === "protocols" ? (
              <ProtocolsTab
                documents={documents}
                loading={loadingDocs || (!selectedEpisodeId && loadingEpisodes)}
                showEpisodeBadge={isAllEpisodes}
                onShowAllEpisodes={
                  !isAllEpisodes && episodes.length > 0
                    ? () => {
                        userPickedEpisodeRef.current = true;
                        setSelectedEpisodeId("all");
                      }
                    : undefined
                }
              />
            ) : activeTab === "labs" ? (
              <LabsTab
                patientId={patientId}
                episodeId={isAllEpisodes ? null : selectedEpisodeId}
                hasMultipleEpisodes={episodes.length > 1}
              />
            ) : (
              <DiagnosesTab
                patientId={patientId}
                episodeId={isAllEpisodes ? null : selectedEpisodeId}
                hasMultipleEpisodes={episodes.length > 1}
                showEpisodeBadge={isAllEpisodes}
                onShowAllEpisodes={
                  !isAllEpisodes && episodes.length > 1
                    ? () => {
                        userPickedEpisodeRef.current = true;
                        setSelectedEpisodeId("all");
                      }
                    : undefined
                }
              />
            )}
          </div>
        </section>
      </div>
      {presetModalOpen && header && stationaryPresetEpisode && (
        <PresetFillerModal
          patient={header}
          episode={stationaryPresetEpisode}
          onClose={() => setPresetModalOpen(false)}
        />
      )}
    </div>
  );
}
