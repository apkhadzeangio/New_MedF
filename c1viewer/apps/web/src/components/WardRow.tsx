import { useCallback, useId, useState } from "react";
import type { WardPatientItem } from "@1c-to-1r/shared";
import { formatCompactRoom, formatDocSignal, formatLabSignal } from "./wardFilters.ts";
import { WardRowDetails, type PreviewMode, type PreviewSnapshot, type WardOpenFn } from "./WardRowDetails.tsx";

interface WardRowProps {
  patient: WardPatientItem;
  rowDomId: string;
  isIcu: boolean;
  isPinned: boolean;
  isDischargeToday: boolean;
  isDischargeMarked: boolean;
  isSelected: boolean;
  mode?: PreviewMode;
  open: WardOpenFn;
  toggle: (mode: PreviewMode) => void;
  onTogglePin: () => void;
  onToggleDischarge: () => void;
  onSelectRow: () => void;
  nameRef: (el: HTMLButtonElement | null) => void;
}

export function WardRow({
  patient: p, rowDomId, isIcu, isPinned, isDischargeToday, isDischargeMarked, isSelected,
  mode, open, toggle, onTogglePin, onToggleDischarge, onSelectRow, nameRef,
}: WardRowProps) {
  const detailsId = useId();
  const [snapshots, setSnapshots] = useState<Partial<Record<PreviewMode, PreviewSnapshot>>>({});
  const update = useCallback((info: PreviewSnapshot) => setSnapshots(prev => ({ ...prev, [info.mode]: info })), []);
  const [diagExpanded, setDiagExpanded] = useState(false);

  const compactRoom = formatCompactRoom(p.roomName, p.bedDisplay, p.isPreOpRoom);
  const fullRoomTitle = [p.roomName, p.bedName || (p.bedDisplay ? `საწოლი ${p.bedDisplay}` : "")].filter(Boolean).join(" · ");
  const ageSex = [p.ageYears != null ? `${p.ageYears} წ.` : "", p.sex].filter(Boolean).join(" · ");
  const nameTitle = [
    p.fullName,
    p.attendingDoctorName ? `მკურნალი ექიმი: ${p.attendingDoctorName}` : "",
    p.episodeNumber ? `ისტ. №${p.episodeNumber}` : "",
  ].filter(Boolean).join("\n");

  const opTitle = p.lastOperationDateFormatted
    ? [p.lastOperationTemplate || "ოპერაცია", p.lastOperationDateFormatted, p.lastOperationPosted === false ? "დრაფტი" : ""].filter(Boolean).join(" · ")
    : undefined;
  const dischargeTitle = p.hasDischargePrepDoc
    ? [p.dischargePrepDocName || "გაწერის დოკუმენტი", p.dischargePrepDocDateFormatted, p.dischargePrepDocTimeFormatted].filter(Boolean).join(" · ")
    : "დღეს გასაწერად მონიშნულია";

  const labSig = formatLabSignal(p, snapshots.labs?.label);
  const docSig = formatDocSignal(p, snapshots.docs?.label);
  const rowClass = ["ward-row", mode ? "opened" : "", isSelected ? "is-kbd-active" : ""].filter(Boolean).join(" ");

  return (
    <>
      <tr id={rowDomId} className={rowClass} aria-current={isSelected ? "true" : undefined} onClick={onSelectRow}>
        <td className="ward-cell-room">
          <span className={`ward-room-chip ${p.isPreOpRoom ? "is-preop" : isIcu ? "is-icu" : ""}`} title={fullRoomTitle}>
            {compactRoom}
          </span>
        </td>

        <td className="ward-cell-name">
          <div className="ward-name-cell-inner">
            <button
              type="button"
              className={`ward-star-btn ${isPinned ? "is-pinned" : ""}`}
              aria-pressed={isPinned}
              aria-label={isPinned ? `${p.fullName} — ჩემი პაციენტებიდან მოხსნა` : `${p.fullName} — ჩემს პაციენტებში დამატება`}
              title={isPinned ? "ჩემი პაციენტებიდან მოხსნა" : "ჩემს პაციენტებში დამატება"}
              onClick={e => { e.stopPropagation(); onTogglePin(); }}
            >
              {isPinned ? "★" : "☆"}
            </button>
            <button ref={nameRef} type="button" className="ward-patient-name" title={nameTitle}
              onClick={e => { e.stopPropagation(); open(); }}>
              {p.fullName}
            </button>
            {(ageSex || p.episodeNumber) && (
              <span className="ward-name-meta">
                {ageSex}
                {p.episodeNumber && <span className="ward-ep-tag">{ageSex ? " · " : ""}№{p.episodeNumber}</span>}
              </span>
            )}
          </div>
        </td>

        <td className="ward-cell-days">
          <div className="ward-days-cell-inner">
            <span className="ward-day-num" title={`შემოსვლა: ${p.admissionDateFormatted || "—"}`}>დღე {p.bedDays}</span>
            {p.postOpDays === 0 ? (
              <span className="ward-po-pill is-attention" title={opTitle}>ოპ. დღე</span>
            ) : p.postOpDays != null && p.postOpDays > 0 ? (
              <span className="ward-po-pill" title={opTitle}>პ/ო {p.postOpDays}</span>
            ) : null}
            {isDischargeToday && <span className="ward-discharge-pill" title={dischargeTitle}>↗ გაწერა</span>}
          </div>
        </td>

        <td className="ward-cell-diag">
          {p.primaryDiagnosis ? (
            <button type="button" className={`ward-diag-btn ${diagExpanded ? "is-expanded" : ""}`}
              aria-expanded={diagExpanded} title={p.primaryDiagnosis}
              onClick={e => { e.stopPropagation(); setDiagExpanded(v => !v); }}>
              {p.primaryDiagnosis}
            </button>
          ) : (
            <span className="ward-diag-empty">დიაგნოზი არ ჩანს</span>
          )}
        </td>

        {p.episodeId ? (
          <>
            <td className="ward-labs">
              <button type="button" className={`ward-signal-pill is-${labSig.tone} ${mode === "labs" ? "is-open" : ""}`}
                aria-expanded={mode === "labs"} aria-controls={mode === "labs" ? detailsId : undefined}
                title={labSig.title} onClick={e => { e.stopPropagation(); toggle("labs"); }}>
                <span className="ward-signal-text">{mode === "labs" ? "დაკეცვა ▴" : labSig.label}</span>
              </button>
            </td>
            <td className="ward-docs">
              <button type="button" className={`ward-signal-pill is-${docSig.tone} ${mode === "docs" ? "is-open" : ""}`}
                aria-expanded={mode === "docs"} aria-controls={mode === "docs" ? detailsId : undefined}
                title={docSig.title} onClick={e => { e.stopPropagation(); toggle("docs"); }}>
                <span className="ward-signal-text">{mode === "docs" ? "დაკეცვა ▴" : docSig.label}</span>
              </button>
            </td>
          </>
        ) : (
          <td className="ward-select-episode" colSpan={2}>
            <button type="button" className="clinical-link" onClick={e => { e.stopPropagation(); open(); }}>
              ისტორიის არჩევა
            </button>
          </td>
        )}
      </tr>

      {mode && p.episodeId && (
        <tr className="ward-details">
          <td colSpan={6} id={detailsId}>
            <WardRowDetails
              patient={p} mode={mode} open={open} update={update}
              isDischargeMarked={isDischargeMarked} onToggleDischarge={onToggleDischarge}
            />
          </td>
        </tr>
      )}
    </>
  );
}
