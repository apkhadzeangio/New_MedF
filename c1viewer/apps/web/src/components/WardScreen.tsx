import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  POSTOP_ICU_DEPARTMENT_ID, TARGET_WARD_DEPARTMENTS,
  type PatientSearchItem, type WardListResponse, type WardMovementTabKind, type WardPatientItem,
} from "@1c-to-1r/shared";
import type { PatientTarget } from "./PatientScreen.tsx";
import { useWardViewState, type WardView } from "../hooks/useWardViewState.ts";
import { useWardKeyboard } from "../hooks/useWardKeyboard.ts";
import { WardRow } from "./WardRow.tsx";
import type { PreviewMode } from "./WardRowDetails.tsx";
import { WardToolbar, type WardRoomScope } from "./WardToolbar.tsx";
import { WardMovementsView } from "./WardMovementsView.tsx";
import { ReadError } from "./ReadError.tsx";
import { WardTableSkeleton } from "./LoadingStates.tsx";
import { computeWardFreshness, isAuthErrorMessage } from "./freshness.ts";
import { ApiError, fetchWardPatients } from "../api/client.ts";
import {
  computeWardFilterCounts, extractWardDoctors, getTbilisiDayKey, isPatientDischargeToday,
  isPatientMine, loadDischargeMarked, loadMyDoctor, loadPinnedPatients, matchesClinicalFilter,
  saveMyDoctor, toggleDischargeMarked, togglePinnedPatient, type WardClinicalFilter,
} from "./wardFilters.ts";

type WardMode = "active" | WardMovementTabKind;
interface WardScreenProps {
  departmentId: string;
  memory: Map<string, WardView>;
  onSelectPatient: (item: PatientSearchItem, target: PatientTarget) => void;
}

const wardKey = (p: WardPatientItem) => `${p.patientId}:${p.episodeId ?? "none"}`;
const rowDomId = (key: string) => `ward-row-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

export function WardScreen({ departmentId, memory, onSelectPatient }: WardScreenProps) {
  const [wardMode, setWardMode] = useState<WardMode>("active");
  const [ward, setWard] = useState<WardListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [roomsOpen, setRoomsOpen] = useState(false);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => loadPinnedPatients());
  const [selectedDoctor, setSelectedDoctor] = useState<string>(() => loadMyDoctor());
  const [dischargeIds, setDischargeIds] = useState<Set<string>>(() => loadDischargeMarked());
  const dischargeDayRef = useRef(getTbilisiDayKey());
  useEffect(() => { setWardMode("active"); }, [departmentId]);

  const {
    roomScope, setRoomScope, selectedRoom, setSelectedRoom, filterText, setFilterText,
    onlyMine, setOnlyMine, clinicalFilter, setClinicalFilter, selectedKey, setSelectedKey,
    notice, setNotice, buttons, mark,
  } = useWardViewState(departmentId, memory, !!ward);

  const [expanded, setExpanded] = useState<{ key: string; mode: PreviewMode } | null>(null);
  const refresh = useRef<() => void>(() => {});
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const selectedViaArrows = useRef(false);

  useEffect(() => {
    const id = window.setInterval(() => {
      const now = new Date();
      setNowTick(now.getTime());
      const nextDay = getTbilisiDayKey(now);
      if (nextDay !== dischargeDayRef.current) {
        dischargeDayRef.current = nextDay;
        setDischargeIds(loadDischargeMarked(undefined, now));
      }
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let pending: AbortController | null = null;
    let hasWard = false;
    let stoppedForAuth = false;
    let timer = 0;
    async function read(force: boolean, background = false) {
      if (background && (stoppedForAuth || pending || document.visibilityState !== "visible")) return;
      pending?.abort();
      const ctrl = new AbortController();
      pending = ctrl;
      if (!background) {
        if (hasWard) setRefreshing(true);
        else setLoading(true);
      }
      try {
        const data = await fetchWardPatients(departmentId, { refresh: force, signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (data.departmentId !== departmentId) throw new Error("განყოფილება არ ემთხვევა");
        hasWard = true;
        setWard(data);
        setError(null);
        setErrorStatus(null);
        setAuthExpired(false);
        setNowTick(Date.now());
      } catch (err) {
        if (!ctrl.signal.aborted) {
          const status = err instanceof ApiError ? err.status : null;
          const msg = err instanceof Error && err.message ? err.message : "სია ვერ განახლდა";
          const isAuth = isAuthErrorMessage(err) || status === 401;
          setError(msg);
          setErrorStatus(isAuth ? 401 : status);
          if (isAuth) {
            stoppedForAuth = true;
            setAuthExpired(true);
            window.clearInterval(timer);
          }
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
          pending = null;
        }
      }
    }
    refresh.current = () => { stoppedForAuth = false; void read(true, false); };
    const poll = () => { if (!stoppedForAuth) void read(false, true); };
    void read(false, false);
    timer = window.setInterval(poll, 60_000);
    document.addEventListener("visibilitychange", poll);
    return () => { pending?.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", poll); };
  }, [departmentId]);

  const allPatients = ward?.patients ?? [];
  const effectiveScope: WardRoomScope = ward && ward.preOpCount === 0 ? "all" : roomScope;
  const doctors = useMemo(() => extractWardDoctors(allPatients), [allPatients]);

  const scopedPatients = useMemo(() => {
    if (!ward) return [];
    if (effectiveScope === "in-room") return ward.patients.filter(p => !p.isPreOpRoom);
    if (effectiveScope === "pre-op") return ward.patients.filter(p => p.isPreOpRoom);
    return ward.patients;
  }, [ward, effectiveScope]);

  const counts = useMemo(() => {
    const base = computeWardFilterCounts(allPatients, { pinnedIds, selectedDoctor, dischargeIds, onlyMine });
    const scopedAll = onlyMine
      ? scopedPatients.filter(p => isPatientMine(p, pinnedIds, selectedDoctor)).length
      : scopedPatients.length;
    return { ...base, all: scopedAll };
  }, [allPatients, scopedPatients, pinnedIds, selectedDoctor, dischargeIds, onlyMine]);

  const roomChips = useMemo(() => {
    const map = new Map<string, { count: number; order: number }>();
    for (const p of scopedPatients) {
      const prev = map.get(p.roomName);
      if (prev) prev.count++;
      else map.set(p.roomName, { count: 1, order: p.roomSortOrder });
    }
    return [...map.entries()]
      .sort((a, b) => (a[1].order !== b[1].order ? a[1].order - b[1].order : a[0].localeCompare(b[0], "ka")))
      .map(([name, info]) => ({ name, count: info.count }));
  }, [scopedPatients]);

  useEffect(() => {
    if (ward && selectedRoom !== "ALL" && !roomChips.some(r => r.name === selectedRoom)) {
      setSelectedRoom("ALL");
      setNotice("არჩეული პალატა სიაში აღარ არის.");
    }
  }, [ward, selectedRoom, roomChips, setNotice, setSelectedRoom]);

  const visiblePatients = useMemo(() => {
    let list = scopedPatients;
    if (onlyMine) list = list.filter(p => isPatientMine(p, pinnedIds, selectedDoctor));
    if (clinicalFilter !== "all") list = list.filter(p => matchesClinicalFilter(p, clinicalFilter, dischargeIds));
    if (selectedRoom !== "ALL") list = list.filter(p => p.roomName === selectedRoom);
    const q = filterText.trim().toLowerCase();
    if (q) {
      list = list.filter(p =>
        p.fullName.toLowerCase().includes(q) || p.roomName.toLowerCase().includes(q) ||
        (p.bedName ?? "").toLowerCase().includes(q) || p.episodeNumber.toLowerCase().includes(q) ||
        p.primaryDiagnosis.toLowerCase().includes(q) || (p.attendingDoctorName ?? "").toLowerCase().includes(q)
      );
    }
    return list;
  }, [scopedPatients, onlyMine, pinnedIds, selectedDoctor, clinicalFilter, dischargeIds, selectedRoom, filterText]);

  const visibleKeys = useMemo(() => visiblePatients.map(wardKey), [visiblePatients]);

  useEffect(() => {
    if (expanded && !visibleKeys.includes(expanded.key)) setExpanded(null);
  }, [visibleKeys, expanded]);

  const handleOpenPatient = useCallback((p: WardPatientItem, key: string, target?: PatientTarget) => {
    mark(key);
    onSelectPatient({ id: p.patientId, fullName: p.fullName, cards: [] }, { ...target, episodeId: p.episodeId || null, knownName: p.fullName });
  }, [mark, onSelectPatient]);

  const handleToggleMine = useCallback(() => {
    const next = !onlyMine;
    setOnlyMine(next);
    if (next && effectiveScope !== "all") {
      const hasOutside = allPatients.some(p => isPatientMine(p, pinnedIds, selectedDoctor) && !scopedPatients.includes(p));
      if (hasOutside) {
        setRoomScope("all");
        setSelectedRoom("ALL");
      }
    }
  }, [onlyMine, setOnlyMine, effectiveScope, allPatients, scopedPatients, pinnedIds, selectedDoctor, setRoomScope, setSelectedRoom]);

  const handleSelectDoctor = useCallback((name: string) => {
    setSelectedDoctor(name);
    saveMyDoctor(name);
    if (onlyMine && effectiveScope !== "all") {
      const hasOutside = allPatients.some(p => isPatientMine(p, pinnedIds, name) && !scopedPatients.includes(p));
      if (hasOutside) {
        setRoomScope("all");
        setSelectedRoom("ALL");
      }
    }
  }, [onlyMine, effectiveScope, allPatients, scopedPatients, pinnedIds, setRoomScope, setSelectedRoom]);

  const handleSelectClinicalFilter = useCallback((next: WardClinicalFilter) => {
    setClinicalFilter(next);
    if (next !== "all" && effectiveScope !== "all") {
      const hasOutside = allPatients.some(
        p => (!onlyMine || isPatientMine(p, pinnedIds, selectedDoctor)) &&
          matchesClinicalFilter(p, next, dischargeIds) && !scopedPatients.includes(p)
      );
      if (hasOutside) {
        setRoomScope("all");
        setSelectedRoom("ALL");
      }
    }
  }, [setClinicalFilter, effectiveScope, allPatients, scopedPatients, onlyMine, pinnedIds, selectedDoctor, dischargeIds, setRoomScope, setSelectedRoom]);

  const resetFilters = useCallback(() => {
    setOnlyMine(false);
    setClinicalFilter("all");
    setSelectedRoom("ALL");
    setRoomScope("all");
    setFilterText("");
    selectedViaArrows.current = false;
  }, [setOnlyMine, setClinicalFilter, setSelectedRoom, setRoomScope, setFilterText]);

  const closeExpanded = useCallback(() => setExpanded(null), []);
  const closeRooms = useCallback(() => setRoomsOpen(false), []);
  const clearFilterText = useCallback(() => setFilterText(""), [setFilterText]);
  const hasActiveFilters = onlyMine || clinicalFilter !== "all" || selectedRoom !== "ALL" || effectiveScope === "pre-op" || Boolean(filterText.trim());
  const hasPinnedOnWard = useMemo(() => allPatients.some(p => pinnedIds.has(p.patientId)), [allPatients, pinnedIds]);

  useWardKeyboard({
    visibleKeys, visiblePatients, wardKey, rowDomId, selectedKey, setSelectedKey,
    selectedViaArrows, searchInputRef, expanded: Boolean(expanded), closeExpanded,
    roomsOpen, closeRooms, filterText, clearFilterText,
    hasActiveFilters: onlyMine || clinicalFilter !== "all" || selectedRoom !== "ALL" || effectiveScope === "pre-op",
    resetFilters, onOpenPatient: handleOpenPatient, enabled: wardMode === "active",
  });

  const freshness = computeWardFreshness({
    fetchedAt: ward?.fetchedAt, fromCache: ward?.fromCache,
    loading, refreshing, error, isAuthExpired: authExpired, now: new Date(nowTick),
  });
  const isIcu = departmentId === POSTOP_ICU_DEPARTMENT_ID;

  return (
    <section className="ward-screen" aria-label="განყოფილების პაციენტების სია">
      <div className="ward-card-shell">
        <header className="ward-header">
          <h1>{TARGET_WARD_DEPARTMENTS.find(d => d.id === departmentId)?.name}</h1>
          {wardMode === "active" && (
            <span className={`ward-freshness-pill is-${freshness.state}`} title={freshness.title} role="status">
              <span className="freshness-dot" aria-hidden="true" />
              {freshness.label}
            </span>
          )}
          <div className="ward-header-actions">
            {wardMode === "active" && ward && !loading && (
              <div className="ward-summary-badges">
                <span className="ward-stat-pill is-beds">
                  პალატებში: <b>{ward.inRoomCount}</b>
                  {ward.physicalBeds && ward.inRoomCount <= ward.physicalBeds ? ` / ${ward.physicalBeds} საწოლი` : ""}
                </span>
              </div>
            )}
            <button type="button" className="ward-refresh-btn print-action-btn ward-print-btn"
              onClick={() => window.print()} title="განყოფილების სიის ბეჭდვა">
              🖨 ბეჭდვა
            </button>
            {wardMode === "active" && (
              <button type="button" className="ward-refresh-btn" disabled={loading || refreshing || authExpired}
                onClick={() => refresh.current()} title="განყოფილების სიის განახლება 1C-დან">
                {refreshing ? "განახლება…" : "↻ განახლება"}
              </button>
            )}
          </div>
        </header>

        <div className="ward-mode-strip" role="tablist" aria-label="განყოფილების ხედი">
          {(["active", "discharged", "transferred"] as const).map(mode => (
            <button key={mode} type="button" role="tab" aria-selected={wardMode === mode}
              className={`ward-mode-tab ${wardMode === mode ? "is-active" : ""}`}
              onClick={() => setWardMode(mode)}>
              {mode === "active" ? "განყოფილებაში" : mode === "discharged" ? "გაწერილი (14 დღე)" : "გადაყვანილი (14 დღე)"}
            </button>
          ))}
        </div>

        {wardMode !== "active" ? (
          <WardMovementsView key={`${departmentId}:${wardMode}`} departmentId={departmentId} kind={wardMode} onSelectPatient={onSelectPatient} />
        ) : (
        <>
        {refreshing && <div className="refresh-progress-bar" role="progressbar" aria-label="სია ახლდება" />}

        {ward && (authExpired || error) && (
          <ReadError label="განყოფილების სია" retry={() => refresh.current()} reason={error}
            status={authExpired ? 401 : errorStatus} variant="banner" staleDataVisible={!authExpired} />
        )}

        {loading && !ward ? (
          <WardTableSkeleton onRetry={() => refresh.current()} />
        ) : (error || authExpired) && !ward ? (
          <ReadError label="განყოფილების სია" retry={() => refresh.current()} reason={error}
            status={authExpired ? 401 : errorStatus} />
        ) : ward ? (
          <div className="ward-body">
            <WardToolbar
              onlyMine={onlyMine} onToggleMine={handleToggleMine}
              selectedDoctor={selectedDoctor} doctors={doctors} onSelectDoctor={handleSelectDoctor}
              hasPinned={hasPinnedOnWard} clinicalFilter={clinicalFilter}
              onSelectClinicalFilter={handleSelectClinicalFilter} counts={counts}
              effectiveScope={effectiveScope} onSelectRoomScope={setRoomScope}
              preOpCount={ward.preOpCount} inRoomCount={ward.inRoomCount} totalCount={ward.totalCount}
              roomChips={roomChips} selectedRoom={selectedRoom} onSelectRoom={setSelectedRoom}
              roomsOpen={roomsOpen} onToggleRooms={() => setRoomsOpen(v => !v)}
              filterText={filterText} onFilterTextChange={v => { setFilterText(v); selectedViaArrows.current = false; }}
              searchInputRef={searchInputRef} onResetAll={resetFilters}
            />

            {notice && (
              <div className="scope-note" role="status">
                {notice} <button type="button" className="clinical-link" onClick={() => setNotice("")}>დახურვა</button>
              </div>
            )}

            {visiblePatients.length === 0 ? (
              <div className="empty-state-box">
                <p>არჩეული ფილტრით განყოფილებაში პაციენტი არ მოიძებნა.</p>
                {hasActiveFilters && (
                  <button type="button" className="secondary-action-btn" onClick={resetFilters}>ფილტრების გასუფთავება</button>
                )}
              </div>
            ) : (
              <div className="ward-table-wrap">
                <table className="ward-table">
                  <thead>
                    <tr>
                      <th className="ward-col-room">პალატა</th>
                      <th className="ward-col-name">პაციენტი</th>
                      <th className="ward-col-days">დღე</th>
                      <th className="ward-col-diag">ძირითადი დიაგნოზი</th>
                      <th className="ward-col-lab">ანალიზები</th>
                      <th className="ward-col-doc">დოკუმენტები</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePatients.map(p => {
                      const key = wardKey(p);
                      return (
                        <WardRow
                          key={key} patient={p} rowDomId={rowDomId(key)} isIcu={isIcu}
                          isPinned={pinnedIds.has(p.patientId)}
                          isDischargeToday={isPatientDischargeToday(p, dischargeIds)}
                          isDischargeMarked={dischargeIds.has(p.patientId)}
                          isSelected={selectedKey === key}
                          mode={expanded?.key === key ? expanded.mode : undefined}
                          open={target => handleOpenPatient(p, key, target)}
                          toggle={mode => setExpanded(prev => prev?.key === key && prev.mode === mode ? null : { key, mode })}
                          onTogglePin={() => setPinnedIds(togglePinnedPatient(p.patientId))}
                          onToggleDischarge={() => setDischargeIds(toggleDischargeMarked(p.patientId))}
                          onSelectRow={() => { setSelectedKey(key); selectedViaArrows.current = false; }}
                          nameRef={el => { if (el) buttons.current.set(key, el); else buttons.current.delete(key); }}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <footer className="ward-footer">
              <span>ნაჩვენებია <b>{visiblePatients.length}</b> / {ward.totalCount} პაციენტი</span>
              <span className="ward-kbd-legend" aria-hidden="true">
                <span><kbd>/</kbd> ძებნა</span>
                <span><kbd>↑</kbd><kbd>↓</kbd> არჩევა</span>
                <span><kbd>Enter</kbd> გახსნა</span>
                <span><kbd>Esc</kbd> გასუფთავება</span>
              </span>
            </footer>
          </div>
        ) : null}
        </>)}
      </div>
    </section>
  );
}
