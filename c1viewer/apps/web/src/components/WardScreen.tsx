import React, { useEffect, useMemo, useState } from "react";
import {
  TARGET_WARD_DEPARTMENTS,
  type PatientSearchItem,
  type WardListResponse,
  type WardPatientItem,
} from "@1c-to-1r/shared";
import { fetchWardPatients } from "../api/client.ts";

interface WardScreenProps {
  departmentId: string;
  onChangeDepartment: (departmentId: string) => void;
  onSelectPatient: (item: PatientSearchItem) => void;
  recentPatients: PatientSearchItem[];
}

type WardRoomScope = "in-room" | "pre-op" | "all";

export function WardScreen({
  departmentId,
  onChangeDepartment,
  onSelectPatient,
  recentPatients,
}: WardScreenProps) {
  const [ward, setWard] = useState<WardListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Default to physical ward rooms ("პალატებში") when pre-op room exists so bed-fund matches 1:1
  const [roomScope, setRoomScope] = useState<WardRoomScope>("in-room");
  const [selectedRoom, setSelectedRoom] = useState<string>("ALL");
  const [filterText, setFilterText] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    const isManualRefresh = reloadNonce > 0;
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);

    fetchWardPatients(departmentId, {
      refresh: isManualRefresh,
      signal: ctrl.signal,
    })
      .then(res => {
        setWard(res);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(
          err instanceof Error
            ? err.message
            : "განყოფილების სიის ჩატვირთვის შეცდომა"
        );
      })
      .finally(() => {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      });

    return () => ctrl.abort();
  }, [departmentId, reloadNonce]);

  // Silent 60s background refresh while WardScreen is visible so newly admitted patients appear automatically
  useEffect(() => {
    let activeCtrl: AbortController | null = null;

    const pollSilently = () => {
      if (document.visibilityState !== "visible") return;
      activeCtrl?.abort();
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      fetchWardPatients(departmentId, { refresh: true, signal: ctrl.signal })
        .then(res => {
          if (!ctrl.signal.aborted) setWard(res);
        })
        .catch(() => {
          // Keep current ward list intact on transient background poll failure
        });
    };

    const intervalId = window.setInterval(pollSilently, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") pollSilently();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
      activeCtrl?.abort();
    };
  }, [departmentId]);

  // Reset room filters when switching between ანგიოლოგია and პოსტოპერაციული
  useEffect(() => {
    setRoomScope("in-room");
    setSelectedRoom("ALL");
    setFilterText("");
  }, [departmentId]);

  const effectiveScope: WardRoomScope =
    ward && ward.preOpCount === 0 ? "all" : roomScope;

  const scopedPatients = useMemo(() => {
    if (!ward) return [];
    if (effectiveScope === "in-room") {
      return ward.patients.filter(p => !p.isPreOpRoom);
    }
    if (effectiveScope === "pre-op") {
      return ward.patients.filter(p => p.isPreOpRoom);
    }
    return ward.patients;
  }, [ward, effectiveScope]);

  const roomChips = useMemo(() => {
    const counts = new Map<string, { count: number; order: number }>();
    for (const p of scopedPatients) {
      const prev = counts.get(p.roomName);
      if (prev) prev.count++;
      else counts.set(p.roomName, { count: 1, order: p.roomSortOrder });
    }
    return [...counts.entries()]
      .sort((a, b) => {
        if (a[1].order !== b[1].order) return a[1].order - b[1].order;
        return a[0].localeCompare(b[0], "ka");
      })
      .map(([name, info]) => ({ name, count: info.count }));
  }, [scopedPatients]);

  useEffect(() => {
    if (
      selectedRoom !== "ALL" &&
      !roomChips.some(r => r.name === selectedRoom)
    ) {
      setSelectedRoom("ALL");
    }
  }, [selectedRoom, roomChips]);

  const visiblePatients = useMemo(() => {
    let list = scopedPatients;
    if (selectedRoom !== "ALL") {
      list = list.filter(p => p.roomName === selectedRoom);
    }
    const q = filterText.trim().toLowerCase();
    if (q) {
      list = list.filter(
        p =>
          p.fullName.toLowerCase().includes(q) ||
          p.roomName.toLowerCase().includes(q) ||
          p.episodeNumber.toLowerCase().includes(q) ||
          p.primaryDiagnosis.toLowerCase().includes(q)
      );
    }
    return list;
  }, [scopedPatients, selectedRoom, filterText]);

  function handleOpenPatient(p: WardPatientItem) {
    onSelectPatient({
      id: p.patientId,
      fullName: p.fullName,
      cards: p.episodeId
        ? [
            {
              id: p.episodeId,
              number: p.episodeNumber || "უ/ნ",
              type: "სტაციონარი",
              isStationary: true,
              isOpen: true,
              openedDate: p.admissionDate,
            },
          ]
        : [],
    });
  }

  return (
    <section className="ward-screen" aria-label="განყოფილების პაციენტების სია">
      {recentPatients.length > 0 && (
        <div className="ward-recent-strip" aria-label="ბოლო ნანახი პაციენტები">
          <span className="ward-recent-label">ბოლო ნანახი:</span>
          <div className="ward-recent-chips">
            {recentPatients.slice(0, 6).map(p => (
              <button
                key={p.id}
                type="button"
                className="ward-recent-chip"
                onClick={() => onSelectPatient(p)}
              >
                {p.fullName}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="ward-card-shell">
        <header className="ward-header">
          <div className="ward-tabs-group" role="tablist" aria-label="განყოფილების არჩევა">
            {TARGET_WARD_DEPARTMENTS.map(dept => {
              const active = dept.id === departmentId;
              return (
                <button
                  key={dept.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`ward-dept-tab ${active ? "is-active" : ""}`}
                  onClick={() => onChangeDepartment(dept.id)}
                >
                  <span className="ward-dept-tab-title">{dept.name}</span>
                  {active && ward && !loading && (
                    <span className="ward-dept-tab-count">
                      {ward.inRoomCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="ward-header-actions">
            {ward && !loading && (
              <div className="ward-summary-badges">
                <span className="ward-stat-pill is-beds">
                  პალატებში: <b>{ward.inRoomCount}</b>
                  {ward.physicalBeds && ward.inRoomCount <= ward.physicalBeds
                    ? ` / ${ward.physicalBeds} საწოლი`
                    : ""}
                </span>
                {ward.preOpCount > 0 && (
                  <span className="ward-stat-pill is-preop">
                    წინასაოპერაციო კვლევები: <b>{ward.preOpCount}</b>
                  </span>
                )}
              </div>
            )}

            <button
              type="button"
              className="ward-refresh-btn"
              disabled={loading || refreshing}
              onClick={() => setReloadNonce(n => n + 1)}
              title="განყოფილების სიის განახლება 1C-დან"
            >
              {refreshing ? "განახლება…" : "↻ განახლება"}
            </button>
          </div>
        </header>

        {loading ? (
          <div className="ward-skeleton-wrap" aria-busy="true">
            <div className="skeleton skeleton-block" />
            <div className="skeleton skeleton-block" />
            <div className="skeleton skeleton-block" />
          </div>
        ) : error ? (
          <div className="alert-error ward-error-box" role="alert">
            <strong>განყოფილების სია ვერ ჩაიტვირთა:</strong> {error}
          </div>
        ) : ward ? (
          <div className="ward-body">
            <div className="ward-filters-bar">
              {ward.preOpCount > 0 && (
                <div
                  className="ward-scope-segmented"
                  role="group"
                  aria-label="პალატის რეჟიმი"
                >
                  <button
                    type="button"
                    className={`ward-scope-btn ${
                      effectiveScope === "in-room" ? "is-active" : ""
                    }`}
                    onClick={() => {
                      setRoomScope("in-room");
                      setSelectedRoom("ALL");
                    }}
                  >
                    პალატებში ({ward.inRoomCount})
                  </button>
                  <button
                    type="button"
                    className={`ward-scope-btn ${
                      effectiveScope === "pre-op" ? "is-active" : ""
                    }`}
                    onClick={() => {
                      setRoomScope("pre-op");
                      setSelectedRoom("ALL");
                    }}
                  >
                    წინასაოპერაციო კვლევები ({ward.preOpCount})
                  </button>
                  <button
                    type="button"
                    className={`ward-scope-btn ${
                      effectiveScope === "all" ? "is-active" : ""
                    }`}
                    onClick={() => {
                      setRoomScope("all");
                      setSelectedRoom("ALL");
                    }}
                  >
                    ყველა ({ward.totalCount})
                  </button>
                </div>
              )}

              <div className="ward-inline-search-wrap">
                <input
                  type="search"
                  className="ward-inline-search"
                  value={filterText}
                  onChange={e => setFilterText(e.target.value)}
                  placeholder="ფილტრი პალატით, გვარით, დიაგნოზით…"
                  aria-label="განყოფილების პაციენტების ფილტრი"
                />
              </div>
            </div>

            {roomChips.length > 1 && (
              <div className="filter-pills-bar ward-room-pills">
                <button
                  type="button"
                  className={`filter-pill ${
                    selectedRoom === "ALL" ? "is-active" : ""
                  }`}
                  onClick={() => setSelectedRoom("ALL")}
                >
                  <span>ყველა პალატა</span>
                  <span className="pill-count">{scopedPatients.length}</span>
                </button>
                {roomChips.map(rc => (
                  <button
                    key={rc.name}
                    type="button"
                    className={`filter-pill ${
                      selectedRoom === rc.name ? "is-active" : ""
                    }`}
                    onClick={() =>
                      setSelectedRoom(prev =>
                        prev === rc.name ? "ALL" : rc.name
                      )
                    }
                  >
                    <span>{rc.name}</span>
                    <span className="pill-count">{rc.count}</span>
                  </button>
                ))}
              </div>
            )}

            {visiblePatients.length === 0 ? (
              <div className="empty-state-box">
                <p>არჩეული ფილტრით განყოფილებაში პაციენტი არ მოიძებნა.</p>
              </div>
            ) : (
              <div className="ward-table-wrap">
                <table className="ward-table">
                  <thead>
                    <tr>
                      <th className="ward-col-room">პალატა</th>
                      <th className="ward-col-name">პაციენტი</th>
                      <th className="ward-col-age">ასაკი</th>
                      <th className="ward-col-adm">შემოსვლის თარიღი</th>
                      <th className="ward-col-days">საწოლ-დღე</th>
                      <th className="ward-col-diag">ძირითადი დიაგნოზი</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePatients.map(p => (
                      <tr
                        key={`${p.patientId}-${p.episodeId ?? "no-card"}`}
                        className={`ward-row ${
                          p.isPreOpRoom ? "is-preop-row" : ""
                        }`}
                        tabIndex={0}
                        role="button"
                        onClick={() => handleOpenPatient(p)}
                        onKeyDown={e => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleOpenPatient(p);
                          }
                        }}
                      >
                        <td className="ward-cell-room">
                          <span
                            className={`ward-room-badge ${
                              p.isPreOpRoom ? "is-preop" : ""
                            }`}
                          >
                            {p.roomName}
                          </span>
                        </td>
                        <td className="ward-cell-name">
                          <div className="ward-patient-name">{p.fullName}</div>
                          {p.episodeNumber && (
                            <span className="ward-ep-number">
                              ისტ. {p.episodeNumber}
                            </span>
                          )}
                        </td>
                        <td className="ward-cell-age">
                          {p.ageYears !== null ? `${p.ageYears} წ` : "—"}
                          {p.sex ? (
                            <span className="ward-sex-tag"> · {p.sex}</span>
                          ) : null}
                        </td>
                        <td className="ward-cell-adm">
                          {p.admissionDateFormatted || "—"}
                        </td>
                        <td className="ward-cell-days">
                          <span
                            className={`ward-beddays-chip ${
                              p.bedDays >= 14 ? "is-long" : ""
                            }`}
                          >
                            {p.bedDays} დღე
                          </span>
                        </td>
                        <td
                          className="ward-cell-diag"
                          title={p.primaryDiagnosis || undefined}
                        >
                          {p.primaryDiagnosis ? (
                            <span className="ward-diag-text">
                              {p.primaryDiagnosis}
                            </span>
                          ) : (
                            <span className="ward-diag-empty">
                              დიაგნოზი ჯერ არ არის შეტანილი
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
