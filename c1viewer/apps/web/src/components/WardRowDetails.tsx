import { useCallback, useEffect, useId, useState } from "react";
import type { MedicalDocumentItem, WardPatientItem } from "@1c-to-1r/shared";
import { fetchPatientDocuments, fetchPatientLabs } from "../api/client.ts";
import { forEpisode, useRead } from "../hooks/useRead.ts";
import { LabValue } from "./LatestLabRows.tsx";
import { labView, type LabRow } from "./labPresentation.ts";
import type { PatientTarget } from "./PatientScreen.tsx";
import { ReadError } from "./ReadError.tsx";
import { SlowLoadingHint } from "./LoadingStates.tsx";
import { formatTbilisiCompactTime } from "./freshness.ts";

export type PreviewMode = "labs" | "docs";
type Open = (target?: PatientTarget) => void;
interface Snapshot {
  time: string;
  mode: PreviewMode;
  label: string;
}
interface Props {
  patient: WardPatientItem;
  mode?: PreviewMode;
  open: Open;
  toggle: (mode: PreviewMode) => void;
  nameRef: (el: HTMLButtonElement | null) => void;
}

function clock() {
  return formatTbilisiCompactTime(new Date().toISOString());
}

function summary(rows: LabRow[]) {
  if (!rows.length) return "გადახრა არ არის მონიშნული";
  const label = rows.slice(0, 2).map(r => {
    const name = r.group.code || r.group.parameterName;
    const val = r.latest.map(p => `${p.value} ${p.unit}${p.flag === "high" ? " ↑" : p.flag === "low" ? " ↓" : p.flag === "abnormal" ? " !" : ""}`).join(" / ");
    return `${name} ${val}`;
  }).join(" · ");
  return rows.length > 2 ? `${label} +${rows.length - 2}` : label;
}

function WardRowDetails({ patient, mode, open, update }: {
  patient: WardPatientItem; mode: PreviewMode; open: Open; update: (info: Snapshot) => void;
}) {
  const { patientId, episodeId } = patient;
  const { data, loading, error, errorStatus, retry } = useRead(useCallback(async (signal: AbortSignal, attempt: number) => {
    if (!episodeId) throw new Error("ისტორია არ არის არჩეული");
    const opts = { mode: "summary" as const, refresh: attempt > 0 };
    if (mode === "labs") {
      const res = await forEpisode(fetchPatientLabs(patientId, episodeId, signal, opts), patientId, episodeId);
      const view = labView(res.points);
      const label = view.rows.length ? summary(view.recent) : "პასუხები არ მოიძებნა";
      return { view, info: { mode, label, time: clock() } };
    }
    const res = await forEpisode(fetchPatientDocuments(patientId, episodeId, signal, opts), patientId, episodeId);
    const docs = res.documents.filter(d => !d.isEmptyOrder).slice(0, 4);
    const label = docs.length ? `${docs[0].templateName} · ${docs[0].dateFormatted} ${docs[0].timeFormatted}` : "ჩანაწერი არ მოიძებნა";
    return { docs, info: { mode, label, time: clock() } };
  }, [patientId, episodeId, mode]));
  useEffect(() => { if (data) update(data.info); }, [data, update]);

  if (loading) {
    return (
      <div aria-busy="true">
        <span role="status">იტვირთება…</span>
        <SlowLoadingHint onRetry={retry} />
      </div>
    );
  }
  if (error || !data) {
    return (
      <ReadError
        label={mode === "labs" ? "ანალიზები" : "ჩანაწერები"}
        retry={retry}
        reason={error}
        status={errorStatus}
      />
    );
  }
  return (
    <div className="ward-details-inner">
      <div className="preview-heading">
        <strong>{data.view ? "ბოლო გადახრები" : "ბოლო ჩანაწერები"}</strong>
        <small>ისტ. {patient.episodeNumber}</small>
        <button type="button" className="clinical-link" onClick={retry}>განახლება</button>
      </div>
      <div className="preview-items">
        {data.view ? <>
          {data.view.recent.length === 0 && <span>{data.info.label}</span>}
          {data.view.recent.map(({ group, latest }) => (
            <div className="preview-reading" key={group.rowKey}>
              <strong>{group.parameterName}</strong>
              <LabValue points={latest} />
              <small>{latest[0].dateFormatted} {latest[0].timeFormatted}</small>
            </div>
          ))}
          {data.view.rows.some(r => r.flag === "unknown") && <span>ზოგი პასუხის შეფასება უცნობია.</span>}
        </> : data.docs.length ? data.docs.map((d: MedicalDocumentItem) => (
          <button type="button" className="clinical-link preview-document" key={d.id}
            onClick={() => open({ tab: "documents", documentId: d.id })}>
            {d.templateName} {!d.posted && <span className="draft-badge">დრაფტი</span>}
            <small>დოკუმენტის თარიღი · {d.dateFormatted} {d.timeFormatted} · {d.authorName}{d.posted && " · გატარებული"}</small>
          </button>
        )) : <span>ჩანაწერები არ მოიძებნა.</span>}
      </div>
      <button type="button" className="secondary-action-btn" onClick={() => open({ tab: data.view ? "labs" : "documents" })}>
        {data.view ? "ყველა ანალიზი →" : "ყველა დოკუმენტი →"}
      </button>
    </div>
  );
}

export function WardRow({ patient: p, mode, open, toggle, nameRef }: Props) {
  const id = useId();
  const [snapshots, setSnapshots] = useState<Partial<Record<PreviewMode, Snapshot>>>({});
  const update = useCallback((info: Snapshot) => setSnapshots(prev => ({ ...prev, [info.mode]: info })), []);
  const [full, setFull] = useState(false);
  function action(key: PreviewMode, label: string) {
    const seen = snapshots[key];
    return (
      <button type="button" className="clinical-link preview-button" aria-expanded={mode === key}
        aria-controls={mode === key ? id : undefined} onClick={() => toggle(key)}>
        {mode === key ? "დაკეცვა ▴" : seen ? <><span>{seen.label}</span><small>ნანახია {seen.time}</small></> : label}
      </button>
    );
  }
  return (
    <>
      <tr className={`ward-row ${mode ? "opened" : ""}`}>
        <td className="ward-cell-room"><span className={`ward-room-badge ${p.isPreOpRoom ? "is-preop" : ""}`}>{p.roomName}</span></td>
        <td className="ward-cell-name">
          <button ref={nameRef} type="button" className="clinical-link ward-patient-name" onClick={() => open()}>{p.fullName}</button>
          <span className="ward-ep-number">{[p.episodeNumber ? `ისტ. ${p.episodeNumber}` : "", p.ageYears != null ? `${p.ageYears} წ.` : "", p.sex].filter(Boolean).join(" · ")}</span>
        </td>
        <td className="ward-cell-adm"><strong>{p.admissionDateFormatted || "—"}</strong><small>{p.bedDays} საწოლ-დღე</small></td>
        <td className="ward-cell-diag">
          {p.primaryDiagnosis ? <button type="button" className="ward-diagnosis" aria-expanded={full} onClick={() => setFull(!full)}>
            <span className={full ? "" : "ward-diag-text"}>{p.primaryDiagnosis}</span>
          </button> : "დიაგნოზი არ ჩანს"}
        </td>
        {p.episodeId ? <>
          <td className="ward-labs">{action("labs", "ანალიზების ნახვა ›")}</td>
          <td className="ward-docs">{action("docs", "ჩანაწერების ნახვა ›")}</td>
        </> : <td className="ward-select-episode" colSpan={2}><button type="button" className="clinical-link" onClick={() => open()}>ისტორიის არჩევა</button></td>}
      </tr>
      {mode && p.episodeId && <tr className="ward-details"><td colSpan={6} id={id}>
        <WardRowDetails patient={p} mode={mode} open={open} update={update} />
      </td></tr>}
    </>
  );
}
