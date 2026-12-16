import { useMemo } from "react";
import DOMPurify from "dompurify";
import {
  renderMxlExact,
  type MxlFieldValues,
  type MxlLayout,
} from "@1c-to-1r/shared";
import { C1_BARCODE_DRAWING, c1BarcodeDataUrl, withC1StandardHeader } from "@1c-to-1r/shared/c1-header";
import { withTemplateDocumentNumber } from "./printMappers.ts";

export interface MxlPrintDocumentProps {
  layout: MxlLayout;
  values: MxlFieldValues;
  slug?: string;
  cardNumber?: string;
  documentNumber?: string;
}

/**
 * A medical document printed exactly as 1C prints it: 1C's standard header (logo + card barcode)
 * followed by the MOXCEL template filled with the document's values, laid out with the
 * template's own column widths, row heights, fonts and borders (`renderMxlExact`).
 */
export function MxlPrintDocument({ layout, values, slug, cardNumber, documentNumber }: MxlPrintDocumentProps) {
  const resolved = useMemo(
    () => withTemplateDocumentNumber(values, slug, documentNumber),
    [values, slug, documentNumber]
  );
  const prepared = useMemo(() => withC1StandardHeader(layout), [layout]);
  const barcodeUrl = useMemo(() => c1BarcodeDataUrl(cardNumber), [cardNumber]);
  const sanitizedHtml = useMemo(() => {
    const { html } = renderMxlExact(prepared, resolved.values, {
      trimTrailingEmpty: true,
      drawingOverrides: { [C1_BARCODE_DRAWING]: barcodeUrl },
    });
    return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  }, [prepared, resolved.values, barcodeUrl]);

  return (
    <article className="mxl-x-page mxl-x-frame" data-print-doc={slug || undefined}>
      <div dangerouslySetInnerHTML={{ __html: sanitizedHtml }} />
    </article>
  );
}
