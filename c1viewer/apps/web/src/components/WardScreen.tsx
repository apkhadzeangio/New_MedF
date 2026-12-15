import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  TARGET_WARD_DEPARTMENTS,
  type PatientSearchItem,
  type WardListResponse,
  type WardPatientItem,
} from "@1c-to-1r/shared";
import type { PatientTarget } from "./PatientScreen.tsx";
import { useWardViewState, type WardView } from "../hooks/useWardViewState.ts";
import { WardRow, type PreviewMode } from "./WardRowDetails.tsx";
import { ReadError } from "./ReadError.tsx";
import { fetchWardPatients } from "../api/client.ts";

interface WardScreenProps {
  departmentId: string;
  memory: Map<string, WardView>;
  onSelectPatient: (item: PatientSearchItem, target: PatientTarget) => void;
}

type WardRoomScope = "in-room" | "pre-op" | "all";

function wardKey(p: WardPatientItem) {
  return `${p.patientId}:${p.episodeId ?? "none"}`;
}

export function WardScreen({
  departmentId, memory,
  onSelectPatient,
}: WardScreenProps) {
  const [ward, setWard] = useState<WardListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { roomScope, setRoomScope, selectedRoom, setSelectedRoom, filterText, setFilterText,
    notice, setNotice, buttons, mark } = useWardViewState(departmentId, memory, !!ward);
  const [expanded, setExpanded] = useState<{ key: string; mode: PreviewMode } | null>(null);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let pending: AbortController | null = null;
    async function read(force: boolean, background = false) {
      if (background && (pending || document.visibilityState !== "visible")) return;
      pending?.abort();
      const ctrl = new AbortController();
      pending = ctrl;
      if (force && !background) setRefreshing(true);
      try {
        const data = await fetchWardPatients(departmentId, { refresh: force, signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (data.departmentId !== departmentId) throw new Error("განყოფილება არ ემთხვევა");
        setWard(data);
        setError(null);
      } catch (err) {
        if (!ctrl.signal.aborted) setError(err instanceof Error && err.message ? err.message : "სია ვერ განახლდა");
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
          pending = null;
        }
      }
    }
    refresh.current = () => void read(true);
    const poll = () => void read(true, true);
    void read(false);
    const timer = window.setInterval(poll, 60_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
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
      ward && selectedRoom !== "ALL" &&
      !roomChips.some(r => r.name === selectedRoom)
    ) {
      setSelectedRoom("ALL");
      setNotice("არჩეული პალატა სიაში აღარ არის.");
    }
  }, [ward, selectedRoom, roomChips, setNotice, setSelectedRoom]);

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

  // Filtering out a row or removing it on refresh also closes its on-demand request.
  useEffect(() => {
    if (expanded && !visiblePatients.some(p => wardKey(p) === expanded.key)) setExpanded(null);
  }, [visiblePatients, expanded]);

  function handleOpenPatient(p: WardPatientItem, key: string, target?: PatientTarget) {
    mark(key);
    onSelectPatient({ id: p.patientId, fullName: p.fullName, cards: [] }, { ...target, episodeId: p.episodeId || null });
  }

  return (
    <section className="ward-screen" aria-label="განყოფილების პაციენტების სია">
      <div className="ward-card-shell">
        <header className="ward-header">
          <h1>{TARGET_WARD_DEPARTMENTS.find(d => d.id === departmentId)?.name}</h1>
          {ward && <span className="ward-freshness">
            {error ? "ბოლო სია" : "სია განახლდა"} · {new Date(ward.fetchedAt).toLocaleString("en-GB", {
              timeZone: "Asia/Tbilisi", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
            })}
          </span>}
          {ward && error && <strong className="text-danger" role="alert">{error}</strong>}
          <div className="ward-header-actions">
            {ward && !loading && (
              <div className="ward-summary-badges">
                <span className="ward-stat-pill is-beds">
                  პალატებში: <b>{ward.inRoomCount}</b>
                  {ward.physicalBeds && ward.inRoomCount <= ward.physicalBeds
                    ? ` / ${ward.physicalBeds} საწოლი`
                    : ""}
                </span>
              </div>
            )}

            <button
              type="button"
              className="ward-refresh-btn"
              disabled={loading || refreshing}
              onClick={() => refresh.current()}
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
        ) : error && !ward ? (
          <ReadError label="განყოფილების სია" retry={() => refresh.current()} reason={error} />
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
                  placeholder="ამ სიაში · გვარი, პალატა, დიაგნოზი"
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

            {notice && <div className="scope-note" role="status">{notice} <button type="button" className="clinical-link" onClick={() => setNotice("")}>დახურვა</button></div>}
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
                      <th className="ward-col-adm">შემოსვლა</th>
                      <th className="ward-col-diag">ძირითადი დიაგნოზი</th>
                      <th className="ward-col-lab">ანალიზები</th>
                      <th className="ward-col-doc">დოკუმენტები</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePatients.map(p => {
                      const key = wardKey(p);
                      return <WardRow key={key} patient={p} mode={expanded?.key === key ? expanded.mode : undefined}
                        open={target => handleOpenPatient(p, key, target)}
                        nameRef={el => { if (el) buttons.current.set(key, el); else buttons.current.delete(key); }}
                        toggle={mode => setExpanded(prev => prev?.key === key && prev.mode === mode ? null : { key, mode })} />;
                    })}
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
