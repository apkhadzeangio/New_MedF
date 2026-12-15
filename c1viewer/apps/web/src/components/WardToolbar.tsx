import type React from "react";
import type { WardClinicalFilter, WardFilterCounts } from "./wardFilters.ts";

export type WardRoomScope = "in-room" | "pre-op" | "all";

interface WardToolbarProps {
  onlyMine: boolean;
  onToggleMine: () => void;
  selectedDoctor: string;
  doctors: string[];
  onSelectDoctor: (doctorName: string) => void;
  hasPinned: boolean;
  clinicalFilter: WardClinicalFilter;
  onSelectClinicalFilter: (filter: WardClinicalFilter) => void;
  counts: WardFilterCounts;
  effectiveScope: WardRoomScope;
  onSelectRoomScope: (scope: WardRoomScope) => void;
  preOpCount: number;
  inRoomCount: number;
  totalCount: number;
  roomChips: Array<{ name: string; count: number }>;
  selectedRoom: string;
  onSelectRoom: (room: string) => void;
  roomsOpen: boolean;
  onToggleRooms: () => void;
  filterText: string;
  onFilterTextChange: (value: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onResetAll: () => void;
}

const STAGE_ITEMS: Array<{ key: WardClinicalFilter; label: string; countKey: keyof WardFilterCounts }> = [
  { key: "all", label: "ყველა", countKey: "all" },
  { key: "pre-op", label: "ოპერაციის წინ", countKey: "preOp" },
  { key: "post-op", label: "ოპერაციის შემდეგ", countKey: "postOp" },
  { key: "discharge", label: "დღეს გასაწერი", countKey: "discharge" },
];

export function WardToolbar({
  onlyMine, onToggleMine, selectedDoctor, doctors, onSelectDoctor, hasPinned,
  clinicalFilter, onSelectClinicalFilter, counts,
  effectiveScope, onSelectRoomScope, preOpCount, inRoomCount, totalCount,
  roomChips, selectedRoom, onSelectRoom, roomsOpen, onToggleRooms,
  filterText, onFilterTextChange, searchInputRef, onResetAll,
}: WardToolbarProps) {
  const showDoctorSelect = onlyMine || doctors.length > 0;
  const hasRoomSelection = selectedRoom !== "ALL";
  const showRoomsControl = roomChips.length > 1 || preOpCount > 0 || hasRoomSelection;
  const roomToggleLabel = hasRoomSelection
    ? selectedRoom
    : preOpCount > 0 && effectiveScope === "in-room"
      ? "პალატებში"
      : preOpCount > 0 && effectiveScope === "pre-op"
        ? "წ/ო"
        : "პალატა";
  const roomToggleTitle = hasRoomSelection
    ? `არჩეული პალატა: ${selectedRoom}`
    : preOpCount > 0 && effectiveScope === "in-room"
      ? `ნაჩვენებია მხოლოდ პალატები · წ/ო: ${preOpCount}`
      : preOpCount > 0 && effectiveScope === "pre-op"
        ? "ნაჩვენებია მხოლოდ წინასაოპერაციო"
        : "პალატის ფილტრი";

  let noteText = "";
  if (onlyMine && !selectedDoctor && !hasPinned) {
    noteText = "აირჩიეთ მკურნალი ექიმი ან მონიშნეთ პაციენტები ვარსკვლავით (☆).";
  } else if (onlyMine && counts.unassignedDoctorCount > 0) {
    noteText = `1C-ში მკურნალი ექიმი არ უფიქსირდება: ${counts.unassignedDoctorCount} პაციენტს`;
  } else if ((clinicalFilter === "pre-op" || clinicalFilter === "post-op") && counts.unknownSurgicalPhaseCount > 0) {
    noteText = `ფილტრი ეყრდნობა 1C დოკუმენტებს · სტატუსის გარეშეა ${counts.unknownSurgicalPhaseCount} პაციენტი`;
  } else if (clinicalFilter === "discharge") {
    noteText = "1C გაწერის დოკუმენტი (ფორმა 100/ა, რეკომენდაციები) + დღეს მონიშნულები";
  }

  return (
    <>
      <div className="ward-toolbar">
        <div className="ward-mine-group">
          <button type="button" aria-pressed={onlyMine}
            className={`ward-filter-pill is-mine ${onlyMine ? "is-active" : ""}`} onClick={onToggleMine}>
            <span aria-hidden="true">{onlyMine ? "★" : "☆"}</span>
            <span>ჩემი<span className="ward-pill-long"> პაციენტები</span></span>
            <span className="ward-pill-count">{counts.mine}</span>
          </button>

          {showDoctorSelect && (
            <select className="ward-doctor-select" aria-label="მკურნალი ექიმი" value={selectedDoctor}
              onChange={e => onSelectDoctor(e.target.value)}>
              <option value="">ექიმი: არჩევა</option>
              {selectedDoctor && !doctors.includes(selectedDoctor) && <option value={selectedDoctor}>{selectedDoctor}</option>}
              {doctors.map(doc => <option key={doc} value={doc}>{doc}</option>)}
            </select>
          )}
        </div>

        <div className="ward-stage-group" role="group" aria-label="შემოვლის ფილტრი">
          {STAGE_ITEMS.map(item => {
            const active = clinicalFilter === item.key;
            return (
              <button key={item.key} type="button" aria-pressed={active}
                className={`ward-filter-pill ${active ? "is-active" : ""}`}
                onClick={() => onSelectClinicalFilter(active && item.key !== "all" ? "all" : item.key)}>
                <span>{item.label}</span>
                <span className="ward-pill-count">{counts[item.countKey]}</span>
              </button>
            );
          })}
        </div>

        {showRoomsControl && (
          <div className="ward-mine-group">
            <button type="button" className={`ward-room-toggle ${hasRoomSelection || roomsOpen || effectiveScope === "pre-op" ? "is-active" : ""}`}
              aria-expanded={roomsOpen} aria-controls="ward-room-strip" title={roomToggleTitle} onClick={onToggleRooms}>
              <span className="ward-room-toggle-label">{roomToggleLabel}</span>
              <span aria-hidden="true">{roomsOpen ? "▴" : "▾"}</span>
            </button>
            {hasRoomSelection && (
              <button type="button" className="ward-room-clear" aria-label="პალატის ფილტრის მოხსნა"
                title="ყველა პალატა" onClick={() => onSelectRoom("ALL")}>✕</button>
            )}
          </div>
        )}

        <div className="ward-search-box">
          <input ref={searchInputRef} type="search" className="ward-search-input" value={filterText}
            onChange={e => onFilterTextChange(e.target.value)} placeholder="ფილტრი: გვარი, პალატა, დიაგნოზი"
            aria-label="განყოფილების პაციენტების ფილტრი" />
          {filterText ? (
            <button type="button" className="ward-search-clear" aria-label="ფილტრის გასუფთავება"
              onClick={() => { onFilterTextChange(""); searchInputRef.current?.focus(); }}>✕</button>
          ) : (
            <kbd className="ward-kbd-hint" aria-hidden="true">/</kbd>
          )}
        </div>
      </div>

      {roomsOpen && showRoomsControl && (
        <div id="ward-room-strip" className="ward-room-strip" role="group" aria-label="პალატების ფილტრი">
          {preOpCount > 0 && (
            <>
              <button type="button" className={`filter-pill ${effectiveScope === "in-room" ? "is-active" : ""}`}
                onClick={() => { onSelectRoomScope("in-room"); onSelectRoom("ALL"); }}>
                <span>პალატებში</span><span className="pill-count">{inRoomCount}</span>
              </button>
              <button type="button" className={`filter-pill ${effectiveScope === "pre-op" ? "is-active" : ""}`}
                onClick={() => { onSelectRoomScope("pre-op"); onSelectRoom("ALL"); }}>
                <span>წ/ო</span><span className="pill-count">{preOpCount}</span>
              </button>
              <button type="button" className={`filter-pill ${effectiveScope === "all" ? "is-active" : ""}`}
                onClick={() => { onSelectRoomScope("all"); onSelectRoom("ALL"); }}>
                <span>ყველა</span><span className="pill-count">{totalCount}</span>
              </button>
              <span className="ward-strip-divider" aria-hidden="true" />
            </>
          )}
          <button type="button" className={`filter-pill ${selectedRoom === "ALL" ? "is-active" : ""}`}
            onClick={() => onSelectRoom("ALL")}>
            <span>ყველა პალატა</span>
            <span className="pill-count">{roomChips.reduce((sum, r) => sum + r.count, 0)}</span>
          </button>
          {roomChips.map(rc => (
            <button key={rc.name} type="button" className={`filter-pill ${selectedRoom === rc.name ? "is-active" : ""}`}
              onClick={() => onSelectRoom(selectedRoom === rc.name ? "ALL" : rc.name)}>
              <span>{rc.name}</span><span className="pill-count">{rc.count}</span>
            </button>
          ))}
        </div>
      )}

      {noteText && (
        <div className="ward-filter-note" role="status">
          <span>{noteText}</span>
          <button type="button" className="ward-note-reset" onClick={onResetAll}>ყველას ნახვა</button>
        </div>
      )}
    </>
  );
}
