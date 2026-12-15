import type { PatientClinicalStatusResponse } from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import {
  formatMicroSv,
  summarizeDischargeBadge,
  summarizeEhrBadge,
} from "./clinicalStatusHelpers.ts";

export interface ClinicalStatusStripProps {
  result: ReadResult<PatientClinicalStatusResponse>;
  openDoc: (id?: string) => void;
  showOrders: () => void;
}

function conditionToneClass(tone: "normal" | "warn" | "danger" | "neutral"): string {
  if (tone === "normal") return "is-ok";
  if (tone === "warn") return "is-warn";
  if (tone === "danger") return "is-danger";
  return "is-muted";
}

export function ClinicalStatusStrip({ result, openDoc, showOrders }: ClinicalStatusStripProps) {
  if (result.loading) {
    return (
      <div className="clinical-status-strip is-loading" role="status" aria-label="კლინიკური სტატუსი იტვირთება">
        <span className="sk-bar cs-sk-pill" style={{ width: "130px" }} aria-hidden="true" />
        <span className="sk-bar cs-sk-pill" style={{ width: "110px" }} aria-hidden="true" />
        <span className="sk-bar cs-sk-pill" style={{ width: "118px" }} aria-hidden="true" />
        <span className="sk-bar cs-sk-pill" style={{ width: "96px" }} aria-hidden="true" />
        <span className="sk-bar cs-sk-pill" style={{ width: "136px" }} aria-hidden="true" />
      </div>
    );
  }

  if (result.error || !result.data) {
    return (
      <div className="clinical-status-strip cs-strip-error" role="status">
        <span>
          კლინიკური სტატუსი ვერ ჩაიტვირთა
          {result.error ? ` — ${result.error}` : ""}
        </span>
        <button type="button" className="clinical-link cs-inline-retry" onClick={result.retry}>
          ↻ ხელახლა ცდა
        </button>
      </div>
    );
  }

  const { condition, dischargeEhr, radiation, medications, orderSummary } = result.data;
  const ehrBadge = summarizeEhrBadge(dischargeEhr);
  const dischargeBadge = summarizeDischargeBadge(dischargeEhr);
  const pendingCount = orderSummary.pending + orderSummary.inProgress;
  const activeMedsCount = medications.filter(m => m.isActive).length;
  const radiationLabel = formatMicroSv(
    radiation.totalMicroSv,
    radiation.records[0]?.rawValue ?? ""
  );

  const conditionText = condition
    ? [condition.conditionGe || condition.conditionRaw, condition.transportabilityGe]
        .filter(Boolean)
        .join(" · ")
    : "";

  const dischargeTitle = [
    dischargeEhr.dischargeDateFormatted ? `თარიღი: ${dischargeEhr.dischargeDateFormatted}` : "",
    dischargeEhr.dischargeComment,
  ]
    .filter(Boolean)
    .join(" · ");

  const ordersTone =
    orderSummary.citoPending > 0 ? "is-danger" : pendingCount > 0 ? "is-warn" : "is-muted";

  return (
    <section className="clinical-status-strip" aria-label="ეპიზოდის კლინიკური სტატუსი">
      {condition && conditionText && (
        <span
          className={`cs-chip ${conditionToneClass(condition.severityTone)}`}
          title={condition.recordedAtFormatted ? `დაფიქსირებულია: ${condition.recordedAtFormatted}` : undefined}
        >
          მდგომარეობა: {conditionText}
        </span>
      )}

      {condition?.needsSickLeave && (
        <span className="cs-chip is-warn" title="პაციენტს საჭიროებს საავადმყოფო ფურცელი (ბიულეტენი)">
          ბიულეტენი
        </span>
      )}

      {dischargeEhr.form100DocumentId ? (
        <button
          type="button"
          className="cs-chip is-info is-clickable"
          onClick={() => openDoc(dischargeEhr.form100DocumentId!)}
          title={
            dischargeEhr.form100DateFormatted
              ? `ფორმა 100/ა გახსნა (${dischargeEhr.form100DateFormatted})`
              : "ფორმა 100/ა გახსნა"
          }
        >
          ფორმა 100/ა: № {dischargeEhr.form100Number || "—"} ›
        </button>
      ) : dischargeEhr.form100Number ? (
        <span className="cs-chip is-info" title={dischargeEhr.form100DateFormatted || undefined}>
          ფორმა 100/ა: № {dischargeEhr.form100Number}
        </span>
      ) : (
        <span className="cs-chip is-muted">ფორმა 100 არ არის</span>
      )}

      {dischargeEhr.ehrState === "error" ? (
        <button
          type="button"
          className="cs-chip is-danger is-clickable"
          title={ehrBadge.title}
          onClick={showOrders}
        >
          ⚠ {ehrBadge.label} ›
        </button>
      ) : (
        <span className={`cs-chip is-${ehrBadge.tone}`} title={ehrBadge.title}>
          {ehrBadge.label}
        </span>
      )}

      <span className={`cs-chip is-${dischargeBadge.tone}`} title={dischargeTitle || undefined}>
        {dischargeBadge.label}
      </span>

      {radiation.records.length > 0 && (
        <button
          type="button"
          className="cs-chip is-warn is-clickable"
          onClick={showOrders}
          title={`კათლაბის დასხივება (${radiation.records.length} პროტოკოლი) — დეტალების ნახვა`}
        >
          ☢ {radiationLabel}
        </button>
      )}

      <span className="cs-strip-spacer" aria-hidden="true" />

      <button
        type="button"
        className="cs-chip is-nav is-clickable"
        onClick={showOrders}
        title={
          activeMedsCount !== medications.length
            ? `აქტიური: ${activeMedsCount} / სულ: ${medications.length}`
            : `დანიშნული მედიკამენტები (${medications.length})`
        }
      >
        მედიკამენტები ({medications.length})
      </button>

      <button
        type="button"
        className={`cs-chip ${ordersTone} is-clickable`}
        onClick={showOrders}
        title={`სულ კვლევები: ${orderSummary.total} · შესრულებული: ${orderSummary.done}`}
      >
        კვლევები: მოლოდინში {pendingCount}
        {orderSummary.citoPending > 0 ? ` · CITO ${orderSummary.citoPending}` : ""}
      </button>
    </section>
  );
}
