import { useMemo } from "react";
import type { Code128Encoded } from "@1c-to-1r/shared";
import { C1_LOGO_PNG_BASE64 } from "@1c-to-1r/shared/c1-header";
import { code128ToParsedBarcode, parseSafeBarcodeSvg, type BarcodeRect, type ParsedBarcode } from "./printHelpers.ts";

export type { BarcodeRect, ParsedBarcode };
export { code128ToParsedBarcode, parseSafeBarcodeSvg };

export interface BokhuaPrintHeaderProps {
  barcode?: ParsedBarcode | Code128Encoded | null;
  barcodeSvg?: string | null;
  barcodeLabel?: string;
  documentNumber?: string;
  rightDecreeLines?: readonly string[];
  className?: string;
}

/**
 * The clinic logo exactly as 1C prints it on every medical document (the PNG embedded in 1C's
 * print header: BOKHUA MEMORIAL CARDIOVASCULAR CENTER · member of vivo medical, with the
 * contacts Chachava Street # 1 · 032 2 51 70 08 · info@angio.ge · 401945605).
 */
const C1_LOGO_SRC = `data:image/png;base64,${C1_LOGO_PNG_BASE64}`;

function ClinicLogo() {
  return (
    <img
      className="bokhua-logo-img"
      src={C1_LOGO_SRC}
      alt="Bokhua Memorial Cardiovascular Center — member of vivo medical · Chachava Street # 1 · 032 2 51 70 08 · info@angio.ge · 401945605"
    />
  );
}

export function BokhuaPrintHeader({
  barcode, barcodeSvg, barcodeLabel, documentNumber, rightDecreeLines, className,
}: BokhuaPrintHeaderProps) {
  const parsedBarcode = useMemo(() => {
    if (barcode) {
      return "bars" in barcode ? code128ToParsedBarcode(barcode, { label: barcodeLabel }) : barcode;
    }
    return parseSafeBarcodeSvg(barcodeSvg);
  }, [barcode, barcodeLabel, barcodeSvg]);
  const label = barcodeLabel ?? parsedBarcode?.label;
  const hasRightBlock = Boolean(parsedBarcode || documentNumber || rightDecreeLines?.length);

  return (
    <header className={className ? `bokhua-print-header ${className}` : "bokhua-print-header"}>
      <div className="bokhua-logo-block bokhua-left-block">
        <ClinicLogo />
      </div>

      {hasRightBlock && (
        <div className="bokhua-right-block">
          {parsedBarcode && (
            <div className="bokhua-barcode-wrap">
              <svg
                className="bokhua-barcode-svg"
                viewBox={parsedBarcode.viewBox}
                preserveAspectRatio="xMaxYMid meet"
                role="img"
                aria-label={label ? `შტრიხკოდი ${label}` : "დოკუმენტის შტრიხკოდი"}
              >
                {parsedBarcode.rects.map((bar, idx) => (
                  <rect key={idx} x={bar.x} y={bar.y} width={bar.width} height={bar.height} fill="#000" />
                ))}
              </svg>
              {label && <div className="bokhua-barcode-label">{label}</div>}
            </div>
          )}
          {documentNumber && <div className="bokhua-doc-number">{documentNumber}</div>}
          {rightDecreeLines && rightDecreeLines.length > 0 && (
            <div className="bokhua-decree-lines">
              {rightDecreeLines.map((line, idx) => <div key={idx}>{line}</div>)}
            </div>
          )}
        </div>
      )}
    </header>
  );
}

export const BokhuaLetterhead = BokhuaPrintHeader;
