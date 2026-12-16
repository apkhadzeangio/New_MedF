import { useMemo } from "react";
import type { TitleSheetResponse } from "@1c-to-1r/shared";
import { TITLE_SHEET_108_LAYOUT, titleSheet108Values } from "@1c-to-1r/shared/title-sheet-108";
import { MxlPrintDocument } from "./MxlPrintDocument.tsx";

/**
 * Title sheet (Form 108/ნ, "სტაციონარული პაციენტის სამედიცინო ბარათი") in 1C's own MOXCEL
 * geometry — the same page 1C prints. The React `TitleSheetDocument` stays as a fallback.
 */
export function TitleSheet1cDocument({ data }: { data: TitleSheetResponse }) {
  const values = useMemo(() => titleSheet108Values(data), [data]);
  return <MxlPrintDocument layout={TITLE_SHEET_108_LAYOUT} values={values} slug="title-sheet" cardNumber={data.cardNumber} />;
}
