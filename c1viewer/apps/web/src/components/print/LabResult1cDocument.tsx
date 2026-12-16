import { useMemo } from "react";
import type { DocumentDetailResponse, MedicalDocumentItem } from "@1c-to-1r/shared";
import {
  LAB_FACSIMILE_DRAWING,
  LAB_RESULT_LAYOUT,
  LAB_STAMP_DRAWING,
  labResultValues,
} from "@1c-to-1r/shared/lab-result-1c";
import { MxlPrintDocument } from "./MxlPrintDocument.tsx";

export interface LabResult1cDocumentProps {
  doc: Pick<MedicalDocumentItem, "dateFormatted" | "timeFormatted" | "templateName">;
  detail: DocumentDetailResponse;
  patient: { fullName: string; cardNumber: string; age: string; sex: string };
  /** Lab stamp and the performer's facsimile from the server; missing ones stay blank. */
  assets?: { stamp: string | null; facsimile: string | null } | null;
}

/** A lab result exactly as 1C prints it (one sheet per lab document). */
export function LabResult1cDocument({ doc, detail, patient, assets }: LabResult1cDocumentProps) {
  const values = useMemo(() => labResultValues({
    fullName: patient.fullName,
    cardNumber: patient.cardNumber,
    age: patient.age,
    sex: patient.sex,
    testDate: [doc.dateFormatted, doc.timeFormatted].filter(Boolean).join(" "),
    testTitle: detail.templateName || doc.templateName,
    performer: detail.performerName ?? "",
    rows: (detail.labRows ?? []).map(r => ({
      name: r.parameterName,
      value: r.value,
      norm: r.normText || (r.min && r.max ? `${r.min} - ${r.max}` : r.min || r.max),
      unit: r.unit,
    })),
  }), [doc, detail, patient]);
  const overrides = useMemo(() => {
    const o: Record<string, string> = {};
    if (assets?.stamp) o[LAB_STAMP_DRAWING] = assets.stamp;
    if (assets?.facsimile) o[LAB_FACSIMILE_DRAWING] = assets.facsimile;
    return o;
  }, [assets]);
  return <MxlPrintDocument layout={LAB_RESULT_LAYOUT} values={values} slug="lab" drawingOverrides={overrides} />;
}
