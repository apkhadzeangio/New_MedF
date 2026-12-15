import { useMemo } from "react";
import DOMPurify from "dompurify";
import {
  encodeCode128B,
  renderMxlToHtml,
  type MxlFieldValues,
  type MxlLayout,
} from "@1c-to-1r/shared";
import { BokhuaPrintHeader } from "./BokhuaLetterhead.tsx";
import { formatSpacedCardNumber, withTemplateDocumentNumber } from "./printMappers.ts";

export interface MxlPrintDocumentProps {
  layout: MxlLayout;
  values: MxlFieldValues;
  slug?: string;
  cardNumber?: string;
  documentNumber?: string;
  rightDecreeLines?: readonly string[];
}

export function MxlPrintDocument({
  layout,
  values,
  slug,
  cardNumber,
  documentNumber,
  rightDecreeLines,
}: MxlPrintDocumentProps) {
  const barcode = useMemo(
    () => (cardNumber ? encodeCode128B(cardNumber) : null),
    [cardNumber]
  );
  const spacedCard = useMemo(() => formatSpacedCardNumber(cardNumber), [cardNumber]);
  const resolved = useMemo(
    () => withTemplateDocumentNumber(values, slug, documentNumber),
    [values, slug, documentNumber]
  );
  const sanitizedTableHtml = useMemo(() => {
    const raw = renderMxlToHtml(layout, resolved.values, { trimTrailingEmpty: true });
    return DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } });
  }, [layout, resolved.values]);

  return (
    <article className="a4-sheet a4-page-frame mxl-sheet">
      <BokhuaPrintHeader
        barcode={barcode}
        barcodeLabel={spacedCard || undefined}
        documentNumber={resolved.headerDocumentNumber}
        rightDecreeLines={rightDecreeLines}
      />
      <div
        className="mxl-body"
        dangerouslySetInnerHTML={{ __html: sanitizedTableHtml }}
      />
    </article>
  );
}
