import { useMemo } from "react";
import type { TitleSheetResponse } from "@1c-to-1r/shared";
import { TITLE_SHEET_108_LAYOUT, titleSheet108Values } from "@1c-to-1r/shared/title-sheet-108";
import { MxlPrintDocument } from "./MxlPrintDocument.tsx";
import { enrichTitleSheet, type TitleSheetSourceData } from "./titleSheetSources.ts";

/**
 * Title sheet (Form 108/ნ, "სტაციონარული პაციენტის სამედიცინო ბარათი") in 1C's own MOXCEL
 * geometry — the same page 1C prints. With `sources` it is filled from the history's documents
 * (F-100, admission note, operation protocols). The React `TitleSheetDocument` stays as a fallback.
 */
export function TitleSheet1cDocument({ data, sources }: { data: TitleSheetResponse; sources?: TitleSheetSourceData | null }) {
  const values = useMemo(() => titleSheet108Values(sources ? enrichTitleSheet(data, sources) : data), [data, sources]);
  return <MxlPrintDocument layout={TITLE_SHEET_108_LAYOUT} values={values} slug="title-sheet" cardNumber={data.cardNumber} />;
}
