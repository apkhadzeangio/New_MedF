import { useLayoutEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import {
  renderMxlExact,
  type MxlFieldValues,
  type MxlLayout,
} from "@1c-to-1r/shared";
import { C1_BARCODE_DRAWING, c1BarcodeDataUrl, withC1StandardHeader } from "@1c-to-1r/shared/c1-header";
import { fitZoomToSaveSheet, unbreakableBlockHeights } from "./pageFit.ts";
import { withTemplateDocumentNumber } from "./printMappers.ts";

export interface MxlPrintDocumentProps {
  layout: MxlLayout;
  values: MxlFieldValues;
  slug?: string;
  cardNumber?: string;
  documentNumber?: string;
  /** Extra named pictures (e.g. the lab stamp / facsimile) as data URLs. */
  drawingOverrides?: Record<string, string>;
}

/**
 * A medical document printed exactly as 1C prints it: 1C's standard header (logo + card barcode)
 * followed by the MOXCEL template filled with the document's values, laid out with the
 * template's own column widths, row heights, fonts and borders (`renderMxlExact`).
 */
export function MxlPrintDocument({ layout, values, slug, cardNumber, documentNumber, drawingOverrides }: MxlPrintDocumentProps) {
  const resolved = useMemo(
    () => withTemplateDocumentNumber(values, slug, documentNumber),
    [values, slug, documentNumber]
  );
  const prepared = useMemo(() => withC1StandardHeader(layout), [layout]);
  const barcodeUrl = useMemo(() => c1BarcodeDataUrl(cardNumber), [cardNumber]);
  const sanitizedHtml = useMemo(() => {
    const { html } = renderMxlExact(prepared, resolved.values, {
      trimTrailingEmpty: true,
      drawingOverrides: { [C1_BARCODE_DRAWING]: barcodeUrl, ...drawingOverrides },
    });
    return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  }, [prepared, resolved.values, barcodeUrl, drawingOverrides]);

  // Paper saving: if only a small tail (signatures, stamp) spills onto the last sheet, scale the
  // form down just enough (never below 85 %) to print it on one sheet fewer.
  const hostRef = useRef<HTMLDivElement>(null);
  const [fitZoom, setFitZoom] = useState(1);
  useLayoutEffect(() => {
    const host = hostRef.current;
    const sheet = host?.querySelector<HTMLElement>(".mxl-x-sheet");
    if (!host || !sheet) return;
    const baseZoom = Number.parseFloat(sheet.style.zoom || "1") || 1;
    let cancelled = false;
    const fit = () => {
      if (cancelled) return;
      sheet.style.zoom = String(baseZoom);
      // Printed heights (CSS px, at the sheet's own zoom) of the blocks the browser never splits
      // across pages: single rows, and rows joined by a cell spanning several of them.
      const trs = Array.from(sheet.querySelectorAll<HTMLTableRowElement>("table.mxl-x > tbody > tr"));
      const z = fitZoomToSaveSheet(unbreakableBlockHeights(
        trs.map(tr => tr.getBoundingClientRect().height),
        trs.map(tr => Math.max(1, ...Array.from(tr.cells, td => td.rowSpan || 1)))
      ));
      sheet.style.zoom = String(Math.round(baseZoom * z * 10000) / 10000);
      setFitZoom(z);
    };
    fit();
    // Row heights depend on the fonts; measure again once they are loaded.
    void document.fonts?.ready.then(fit);
    return () => { cancelled = true; };
  }, [sanitizedHtml]);

  return (
    <article className="mxl-x-page mxl-x-frame" data-print-doc={slug || undefined} data-fit-zoom={fitZoom < 1 ? fitZoom : undefined}>
      {fitZoom < 1 && (
        <div className="mxl-x-fit-note print-studio-no-print">
          ქაღალდის დაზოგვა: ფორმა {Math.round(fitZoom * 100)}%-ით დაიბეჭდება, რომ ბოლო ფურცელზე მხოლოდ ხელმოწერა არ გადავიდეს.
        </div>
      )}
      <div ref={hostRef} dangerouslySetInnerHTML={{ __html: sanitizedHtml }} />
    </article>
  );
}
