import { isPathologicalLabFlag, type Code128Encoded } from "@1c-to-1r/shared";
import { flagText } from "../labPresentation.ts";
import { BokhuaPrintHeader, type ParsedBarcode } from "./BokhuaLetterhead.tsx";
import {
  formatPrintAgeSex,
  formatPrintTimestamp,
  labRowsFromDocument,
  labRowsFromLatest,
  type LabPrintPatientMeta,
  type NormalizedLabPrintRow,
} from "./printHelpers.ts";

export type { LabPrintPatientMeta, NormalizedLabPrintRow };
export { labRowsFromDocument, labRowsFromLatest };

export interface LabPrintReportProps {
  title?: string;
  subtitle?: string;
  patient: LabPrintPatientMeta;
  rows: readonly NormalizedLabPrintRow[];
  doctorName?: string;
  printedAt?: string;
  barcode?: ParsedBarcode | Code128Encoded | null;
  barcodeSvg?: string | null;
  barcodeLabel?: string;
  documentNumber?: string;
  rightDecreeLines?: readonly string[];
}

export function LabPrintReport({
  title = "ლაბორატორიული გამოკვლევების შედეგები",
  subtitle, patient, rows, doctorName, printedAt,
  barcode, barcodeSvg, barcodeLabel, documentNumber, rightDecreeLines,
}: LabPrintReportProps) {
  const ageSex = formatPrintAgeSex(patient.ageYears, patient.sex);
  const stamp = printedAt?.trim() || formatPrintTimestamp();
  const reportDate = patient.reportDate?.trim() || stamp;

  return (
    <article className="a4-sheet lab-print-sheet">
      <BokhuaPrintHeader
        barcode={barcode} barcodeSvg={barcodeSvg} barcodeLabel={barcodeLabel}
        documentNumber={documentNumber} rightDecreeLines={rightDecreeLines}
      />

      <div className="lab-print-heading">
        <h1 className="lab-print-title">{title}</h1>
        {subtitle && <div className="lab-print-subtitle">{subtitle}</div>}
      </div>

      <section className="lab-print-meta" aria-label="პაციენტის საიდენტიფიკაციო მონაცემები">
        <div className="lab-print-meta-item lab-print-meta-wide">
          <span className="lab-print-meta-label">პაციენტი:</span>
          <strong className="lab-print-meta-value">{patient.fullName || "—"}</strong>
        </div>
        <div className="lab-print-meta-item">
          <span className="lab-print-meta-label">ასაკი / სქესი:</span>
          <span className="lab-print-meta-value">
            {patient.birthDateFormatted ? `${patient.birthDateFormatted} · ${ageSex}` : ageSex}
          </span>
        </div>
        <div className="lab-print-meta-item">
          <span className="lab-print-meta-label">ისტორია №:</span>
          <strong className="lab-print-meta-value">{patient.episodeNumber || "—"}</strong>
        </div>
        <div className="lab-print-meta-item">
          <span className="lab-print-meta-label">განყოფილება:</span>
          <span className="lab-print-meta-value">{patient.department || "—"}</span>
        </div>
        <div className="lab-print-meta-item">
          <span className="lab-print-meta-label">თარიღი:</span>
          <span className="lab-print-meta-value">{reportDate}</span>
        </div>
      </section>

      <table className="lab-print-table">
        <thead>
          <tr>
            <th className="lab-col-param">მაჩვენებელი</th>
            <th className="lab-col-val">შედეგი</th>
            <th className="lab-col-unit">ერთეული</th>
            <th className="lab-col-norm">ნორმა</th>
            <th className="lab-col-flag">შეფასება</th>
            <th className="lab-col-date">თარიღი</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={6} className="lab-print-empty">ლაბორატორიული მაჩვენებლები არ მოიძებნა.</td></tr>
          ) : rows.map(row => {
            const abnormal = isPathologicalLabFlag(row.flag);
            return (
              <tr key={row.key} className={abnormal ? "lab-print-row is-abnormal" : "lab-print-row"}>
                <td className="lab-col-param">
                  {row.parameterName}
                  {row.sourceNote && <span className="lab-print-source"> ({row.sourceNote})</span>}
                </td>
                <td className="lab-col-val">{row.value}</td>
                <td className="lab-col-unit">{row.unit}</td>
                <td className="lab-col-norm">{row.normText}</td>
                <td className="lab-col-flag">
                  <span className={`lab-print-flag is-${row.flag}`}>{flagText[row.flag]}</span>
                </td>
                <td className="lab-col-date">{row.dateText}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <footer className="lab-print-footer">
        <div className="lab-print-sig">
          <span>ექიმი:</span>
          <span className="lab-print-sig-line">{doctorName || ""}</span>
        </div>
        <div className="lab-print-sig">
          <span>ხელმოწერა:</span>
          <span className="lab-print-sig-line" />
        </div>
        <div className="lab-print-timestamp">ბეჭდვა: {stamp}</div>
      </footer>
    </article>
  );
}
