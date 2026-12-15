import { useMemo, useState } from "react";
import type { ClinicalOrderStatusCode, PatientClinicalStatusResponse } from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import {
  filterClinicalOrders, filterMedications, formatMicroSv,
  summarizeDischargeBadge, summarizeEhrBadge, type ClinicalOrdersFilter,
} from "./clinicalStatusHelpers.ts";
import { computePanelFreshness } from "./freshness.ts";
import { SlowLoadingHint } from "./LoadingStates.tsx";
import { ReadError } from "./ReadError.tsx";

export interface OrdersMedsTabProps {
  result: ReadResult<PatientClinicalStatusResponse>;
  all: boolean;
  openDoc: (id?: string) => void;
}

function orderStatusTone(code: ClinicalOrderStatusCode): string {
  if (code === "done") return "is-ok";
  if (code === "in_progress") return "is-info";
  if (code === "pending") return "is-warn";
  return "is-muted";
}

function formatMedRegimen(m: { dose: string; unit: string; schedule: string; route: string; totalCourse: string }): string {
  const doseUnit = [m.dose, m.unit].filter(Boolean).join(" ").trim();
  const base = [doseUnit, m.schedule, m.route].filter(Boolean).join(" · ");
  if (m.totalCourse) return base ? `${base} (კურსი: ${m.totalCourse})` : `კურსი: ${m.totalCourse}`;
  return base || "—";
}

export function OrdersMedsTab({ result, all, openDoc }: OrdersMedsTabProps) {
  const [orderFilter, setOrderFilter] = useState<ClinicalOrdersFilter>("all");
  const [onlyActiveMeds, setOnlyActiveMeds] = useState(true);

  const data = result.data;
  const filteredOrders = useMemo(() => (data ? filterClinicalOrders(data.orders, orderFilter) : []), [data, orderFilter]);
  const filteredMeds = useMemo(() => (data ? filterMedications(data.medications, onlyActiveMeds) : []), [data, onlyActiveMeds]);

  if (all) {
    return (
      <div className="empty-state-box" role="status">
        <p>დანიშნულების, მედიკამენტების და EHR სტატუსის სანახავად ზემოთ აირჩიეთ კონკრეტული ისტორია.</p>
      </div>
    );
  }

  if (result.loading) {
    return (
      <div className="panel-table-skeleton" aria-busy="true">
        <div className="lab-stamp" role="status">დანიშნულება და კლინიკური სტატუსი იტვირთება…</div>
        {["74%", "62%", "80%", "56%", "68%", "70%"].map((w, i) => (
          <div className="panel-skeleton-row" key={i} aria-hidden="true">
            <span className="sk-bar" style={{ width: w }} />
            <span className="sk-bar" style={{ width: "52%" }} />
            <span className="sk-bar" style={{ width: "64%" }} />
          </div>
        ))}
        <SlowLoadingHint label="დანიშნულება" onRetry={result.retry} />
      </div>
    );
  }

  if (result.error || !data) {
    return <ReadError label="დანიშნულება და კლინიკური სტატუსი" retry={result.retry} reason={result.error} status={result.errorStatus} />;
  }

  const { orders, orderSummary, medications, dischargeEhr, radiation, transfers, condition, warnings } = data;
  const pendingCount = orderSummary.pending + orderSummary.inProgress;
  const citoCount = orders.filter(o => o.cito).length;
  const activeMedsCount = medications.filter(m => m.isActive).length;
  const ehrBadge = summarizeEhrBadge(dischargeEhr);
  const dischargeBadge = summarizeDischargeBadge(dischargeEhr);
  const freshness = computePanelFreshness(data.fetchedAt);

  return (
    <div className="orders-tab">
      <div className="orders-tab-topbar">
        <div className="orders-tab-meta">
          {condition && (
            <span className="cs-chip is-info">
              მდგომარეობა: {[condition.conditionGe || condition.conditionRaw, condition.transportabilityGe].filter(Boolean).join(" · ")}
              {condition.needsSickLeave ? " · ბიულეტენი" : ""}
            </span>
          )}
          {freshness.text && (
            <span className={`summary-freshness ${freshness.isStale ? "is-stale" : ""}`} title={freshness.title}>{freshness.text}</span>
          )}
        </div>
        <button type="button" className="ward-refresh-btn" onClick={result.retry}>↻ განახლება</button>
      </div>

      <section className="summary-panel" aria-label="დანიშნული კვლევები და TerraLab სტატუსი">
        <header>
          <div className="summary-heading-group">
            <h2>დანიშნული კვლევები და TerraLab სტატუსი</h2>
            <span className="summary-scope-badge">{orders.length}</span>
          </div>
          <div className="orders-filter-bar" role="group" aria-label="კვლევების ფილტრი">
            {([
              ["all", `ყველა (${orders.length})`],
              ["pending", `მოლოდინში (${pendingCount})`],
              ["cito", `CITO (${citoCount})`],
              ["done", `შესრულდა (${orderSummary.done})`],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={orderFilter === key}
                className={`ward-filter-pill ${orderFilter === key ? "is-active" : ""}`}
                onClick={() => setOrderFilter(key)}>
                {label}
              </button>
            ))}
          </div>
        </header>

        {filteredOrders.length === 0 ? (
          <p className="overview-muted orders-empty-msg">
            {orders.length === 0 ? "ამ ეპიზოდში დანიშნული კვლევები არ მოიძებნა." : "არჩეული ფილტრით კვლევა არ მოიძებნა."}
          </p>
        ) : (
          <div className="cs-table-wrap">
            <table className="cs-table">
              <thead>
                <tr><th>კვლევა / სერვისი</th><th>სტატუსი</th><th>TerraLab</th><th>დრო</th><th>შედეგი</th></tr>
              </thead>
              <tbody>
                {filteredOrders.map(item => {
                  const timeText = item.executedAtFormatted || item.plannedAtFormatted || "—";
                  const timeTitle = [
                    item.plannedAtFormatted ? `დანიშნულია: ${item.plannedAtFormatted}` : "",
                    item.executedAtFormatted ? `შესრულდა: ${item.executedAtFormatted}` : "",
                  ].filter(Boolean).join(" · ");
                  return (
                    <tr key={item.uid}>
                      <td data-label="კვლევა">
                        <div className="cs-order-name">
                          {item.cito && <span className="cs-cito-pill">CITO</span>}
                          <span>{item.serviceName}</span>
                        </div>
                      </td>
                      <td data-label="სტატუსი">
                        <span className={`cs-chip ${orderStatusTone(item.statusCode)}`}>{item.statusLabelGe || item.statusRaw || "უცნობი"}</span>
                      </td>
                      <td data-label="TerraLab">
                        {item.terralabStatus || item.terralabBarcode ? (
                          <div className="cs-terralab-cell">
                            {item.terralabStatus && <span>{item.terralabStatus}</span>}
                            {item.terralabBarcode && <code className="cs-barcode-code">{item.terralabBarcode}</code>}
                          </div>
                        ) : "—"}
                      </td>
                      <td data-label="დრო" className="cs-nowrap" title={timeTitle || undefined}>{timeText}</td>
                      <td data-label="შედეგი" className="cs-nowrap">
                        {item.documentId ? (
                          <button type="button" className="clinical-link cs-doc-btn" onClick={() => openDoc(item.documentId!)}>დოკუმენტი ›</button>
                        ) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="summary-panel" aria-label="მედიკამენტები და ელ-რეცეპტები">
        <header>
          <div className="summary-heading-group">
            <h2>მედიკამენტები და ელ-რეცეპტები</h2>
            <span className="summary-scope-badge">{medications.length}</span>
          </div>
          <div className="orders-filter-bar" role="group" aria-label="მედიკამენტების ფილტრი">
            <button type="button" aria-pressed={onlyActiveMeds}
              className={`ward-filter-pill ${onlyActiveMeds ? "is-active" : ""}`}
              onClick={() => setOnlyActiveMeds(true)}>აქტიური ({activeMedsCount})</button>
            <button type="button" aria-pressed={!onlyActiveMeds}
              className={`ward-filter-pill ${!onlyActiveMeds ? "is-active" : ""}`}
              onClick={() => setOnlyActiveMeds(false)}>ყველა ({medications.length})</button>
          </div>
        </header>

        {filteredMeds.length === 0 ? (
          <div className="orders-empty-msg">
            <p className="overview-muted">
              {medications.length === 0 ? "ამ ეპიზოდში მედიკამენტების დანიშნულება არ მოიძებნა." : "აქტიური მედიკამენტები არ არის."}
            </p>
            {onlyActiveMeds && medications.length > 0 && (
              <button type="button" className="clinical-link" onClick={() => setOnlyActiveMeds(false)}>
                ყველა მედიკამენტის ნახვა ({medications.length}) →
              </button>
            )}
          </div>
        ) : (
          <div className="cs-table-wrap">
            <table className="cs-table">
              <thead>
                <tr><th>მედიკამენტი / MNN</th><th>დოზა · რეჟიმი · გზა</th><th>თარიღები</th><th>ელ-რეცეპტი</th><th>კომენტარი</th></tr>
              </thead>
              <tbody>
                {filteredMeds.map(med => (
                  <tr key={med.id} className={med.isActive ? "" : "is-muted-row"}>
                    <td data-label="მედიკამენტი">
                      <strong className="cs-med-name">{med.drugName}</strong>
                      {med.activeSubstance && <div className="cs-med-mnn">{med.activeSubstance}</div>}
                    </td>
                    <td data-label="დოზა / რეჟიმი">{formatMedRegimen(med)}</td>
                    <td data-label="თარიღები" className="cs-nowrap">
                      <span>{[med.startDateFormatted, med.endDateFormatted].filter(Boolean).join(" – ") || "—"}</span>
                      {!med.isActive && <span className="cs-chip is-muted cs-inline-tag">დასრულებული</span>}
                    </td>
                    <td data-label="ელ-რეცეპტი" className="cs-nowrap">
                      {med.recipeNumber ? (
                        <span className="cs-chip is-ok" title={med.unid ? `UNID: ${med.unid}` : undefined}>✓ № {med.recipeNumber}</span>
                      ) : <span className="cs-chip is-muted">1C</span>}
                    </td>
                    <td data-label="კომენტარი">{med.comment || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="summary-panel" aria-label="გაწერა, EHR, კათლაბის დასხივება და გადაყვანები">
        <header><h2>გაწერა, ფორმა 066 / EHR, კათლაბის დასხივება და გადაყვანები</h2></header>
        <div className="overview-card-body">
          {dischargeEhr.ehrErrorText && (
            <div className="cs-ehr-error-box" role="alert">
              <strong>⚠ EHR-ში გაგზავნის შეცდომა (ფორმა 066):</strong>
              <p>{dischargeEhr.ehrErrorText}</p>
            </div>
          )}

          <div className="cs-status-grid">
            <div className="cs-status-item">
              <span className="cs-status-label">ფორმა 100/ა</span>
              <div className="cs-status-val">
                {dischargeEhr.form100DocumentId ? (
                  <button type="button" className="clinical-link cs-doc-btn" onClick={() => openDoc(dischargeEhr.form100DocumentId!)}>
                    № {dischargeEhr.form100Number || "დოკუმენტი"}{dischargeEhr.form100DateFormatted ? ` (${dischargeEhr.form100DateFormatted})` : ""} ›
                  </button>
                ) : dischargeEhr.form100Number ? (
                  <span>№ {dischargeEhr.form100Number} {dischargeEhr.form100DateFormatted}</span>
                ) : <span className="overview-muted">არ არის შექმნილი</span>}
              </div>
            </div>

            <div className="cs-status-item">
              <span className="cs-status-label">ფორმა 066 / EHR</span>
              <div className="cs-status-val">
                <span className={`cs-chip is-${ehrBadge.tone}`}>{ehrBadge.label}</span>
                {dischargeEhr.ehrId && <span className="cs-meta-inline">ID: {dischargeEhr.ehrId}</span>}
                {dischargeEhr.ehrSentAtFormatted && <span className="cs-meta-inline">{dischargeEhr.ehrSentAtFormatted}</span>}
                {dischargeEhr.form066StatusName && <span className="cs-meta-inline">{dischargeEhr.form066StatusName}</span>}
              </div>
            </div>

            <div className="cs-status-item">
              <span className="cs-status-label">გაწერის სტატუსი</span>
              <div className="cs-status-val">
                <span className={`cs-chip is-${dischargeBadge.tone}`}>{dischargeBadge.label}</span>
                {dischargeEhr.dischargeDateFormatted && <span className="cs-meta-inline">{dischargeEhr.dischargeDateFormatted}</span>}
                {dischargeEhr.dischargeComment && <span className="cs-meta-inline">{dischargeEhr.dischargeComment}</span>}
              </div>
            </div>
          </div>

          {radiation.records.length > 0 && (
            <div className="cs-sub-section">
              <div className="cs-sub-header">
                <h3>☢ კათლაბის დასხივება</h3>
                <span className="cs-chip is-warn">სულ ეპიზოდში: {formatMicroSv(radiation.totalMicroSv, radiation.records[0]?.rawValue ?? "")}</span>
              </div>
              <div className="cs-table-wrap">
                <table className="cs-table cs-table-compact">
                  <thead>
                    <tr><th>პროტოკოლი</th><th>თარიღი</th><th>დოზა</th><th>მე-3 ექიმი / ასისტენტი</th></tr>
                  </thead>
                  <tbody>
                    {radiation.records.map((rec, idx) => (
                      <tr key={`${rec.documentId || "rad"}:${idx}`}>
                        <td data-label="პროტოკოლი">
                          {rec.documentId ? (
                            <button type="button" className="clinical-link cs-doc-btn" onClick={() => openDoc(rec.documentId)}>{rec.templateName} ›</button>
                          ) : rec.templateName}
                        </td>
                        <td data-label="თარიღი" className="cs-nowrap">{rec.dateFormatted || "—"}</td>
                        <td data-label="დოზა" className="cs-nowrap"><strong>{formatMicroSv(rec.numericMicroSv, rec.rawValue)}</strong></td>
                        <td data-label="მე-3 ექიმი">{rec.thirdDoctorName || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {transfers.length > 0 && (
            <div className="cs-sub-section">
              <div className="cs-sub-header"><h3>განყოფილებებს შორის გადაყვანები ({transfers.length})</h3></div>
              <ul className="cs-transfer-list">
                {transfers.map(tr => (
                  <li key={tr.id} className="cs-transfer-item">
                    <span className="cs-nowrap">{tr.dateFormatted} {tr.timeFormatted}</span>
                    <strong>→ {tr.destinationDepartmentName || "განყოფილება"}</strong>
                    {tr.status && <span className="cs-chip is-info">{tr.status}</span>}
                    {!tr.posted && <span className="draft-badge">დრაფტი</span>}
                    {tr.comment && <span className="overview-muted">{tr.comment}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      {warnings.length > 0 && (
        <footer className="cs-warnings-footer" role="status">
          {warnings.map((w, idx) => <div key={idx}>შენიშვნა: {w}</div>)}
        </footer>
      )}
    </div>
  );
}
