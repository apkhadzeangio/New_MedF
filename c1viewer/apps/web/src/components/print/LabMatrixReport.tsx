import { useMemo } from "react";
import type { Code128Encoded, MedicalDocumentItem, PatientLabPoint } from "@1c-to-1r/shared";
import { BokhuaPrintHeader } from "./BokhuaLetterhead.tsx";
import { buildLabMatrixPanels } from "./labMatrix.ts";
import { formatPrintAgeSex, type LabPrintPatientMeta } from "./printHelpers.ts";

export interface LabMatrixReportProps {
  patient: LabPrintPatientMeta;
  points: readonly PatientLabPoint[];
  docs: readonly Pick<MedicalDocumentItem, "id" | "templateName">[];
  doctorName?: string;
  barcode?: Code128Encoded | null;
  barcodeLabel?: string;
}

/**
 * Lab results of the episode as matrices (parameters × dates), one panel per kind of analysis,
 * as many panels per A4 sheet as fit. Design: Figma "medf — ანალიზების მატრიცა".
 */
export function LabMatrixReport({ patient, points, docs, doctorName, barcode, barcodeLabel }: LabMatrixReportProps) {
  const panels = useMemo(() => buildLabMatrixPanels(points, docs), [points, docs]);
  const ageSex = formatPrintAgeSex(patient.ageYears, patient.sex);
  const first = panels[0]?.range.split(" – ")[0];
  const lastPanelRange = panels.reduce((acc, p) => (p.range > acc ? p.range : acc), "");

  return (
    <article className="a4-sheet lab-matrix-sheet">
      <BokhuaPrintHeader barcode={barcode} barcodeLabel={barcodeLabel} />
      <h1 className="lab-matrix-title">ლაბორატორიული ანალიზები</h1>
      <div className="lab-matrix-meta">
        <span>პაციენტი: <strong>{patient.fullName || "—"}</strong></span>
        <span>ისტორია № {patient.episodeNumber || "—"}</span>
        {ageSex && <span>{ageSex}</span>}
        {patient.department && <span>განყოფილება: {patient.department}</span>}
        {first && lastPanelRange && <span>{panels.length === 1 ? panels[0]!.range : `${first} – ${lastPanelRange.split(" – ").pop()}`}</span>}
      </div>
      <div className="lab-matrix-legend">↑ ნორმაზე მაღალი · ↓ ნორმაზე დაბალი · მუქად — ნორმიდან გადახრა · „—“ — ამ დღეს არ გაზომილა</div>

      {panels.length === 0 ? (
        <p className="lab-print-empty">ლაბორატორიული მაჩვენებლები არ მოიძებნა.</p>
      ) : panels.map(panel => (
        <section key={panel.key} className="lab-matrix-panel">
          <div className="lab-matrix-panel-title">
            <strong>{panel.title}{panel.part > 0 ? " (გაგრძელება)" : ""}</strong>
            <span>{panel.measurementCount} გაზომვა · {panel.range}</span>
          </div>
          <table className="lab-matrix-table">
            <colgroup>
              <col className="lab-matrix-col-name" />
              <col className="lab-matrix-col-norm" />
              <col className="lab-matrix-col-unit" />
              {panel.columns.map(c => <col key={c.key} className="lab-matrix-col-date" />)}
            </colgroup>
            <thead>
              <tr>
                <th className="is-name">მაჩვენებელი</th>
                <th>ნორმა</th>
                <th>ერთ.</th>
                {panel.columns.map(c => <th key={c.key}>{c.date}<br />{c.time}</th>)}
              </tr>
            </thead>
            <tbody>
              {panel.rows.map(row => (
                <tr key={row.key}>
                  <td className="is-name">{row.name}</td>
                  <td className="is-muted">{row.norm}</td>
                  <td className="is-muted">{row.unit}</td>
                  {row.cells.map((cell, i) => (
                    <td key={panel.columns[i]!.key} className={cell ? (cell.abnormal ? "is-abnormal" : "") : "is-empty"}>
                      {cell ? cell.text : "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}

      <footer className="lab-matrix-footer">
        <span>მკურნალი ექიმი: {doctorName || "____________________"}</span>
        <span>ხელმოწერა: ____________________</span>
      </footer>
    </article>
  );
}
