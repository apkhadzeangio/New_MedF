import { useMemo } from "react";
import type { Code128Encoded } from "@1c-to-1r/shared";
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

function ClinicLogoSvg() {
  return (
    <svg
      className="bokhua-logo-svg"
      viewBox="0 0 198 72"
      role="img"
      aria-label="Bokhua Memorial Cardiovascular Center — member of vivo medical"
    >
      <path
        d="M 10 37 C 8 17, 25 5, 51 6 C 75 7, 93 15, 98 33 C 103 50, 86 64, 59 66 C 31 68, 12 56, 10 37 Z"
        fill="#F4BECB"
      />
      <g fontFamily="'Noto Sans Georgian', Arial, Helvetica, sans-serif">
        <text x="23" y="23.5" fontSize="12.8" fontWeight="700" letterSpacing="0.65" fill="#3D4145">BOKHUA MEMORIAL</text>
        <text x="23" y="38.5" fontSize="12.8" fontWeight="600" letterSpacing="0.65" fill="#4A4E53">CARDIOVASCULAR</text>
        <text x="23" y="53" fontSize="12.8" fontWeight="600" letterSpacing="0.95" fill="#4A4E53">CENTER</text>
        <text x="23" y="66.5" fontSize="8.4" fontWeight="500" letterSpacing="0.3" fill="#5A5F65">
          <tspan fill="#B8647A" fontWeight="700">+</tspan> member of vivo medical
        </text>
      </g>
    </svg>
  );
}

function ContactIcon({ kind }: { kind: "pin" | "phone" | "at" | "code" }) {
  return (
    <svg className="bokhua-contact-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {kind === "pin" && (
        <>
          <path d="M8 1.5C5.2 1.5 3 3.7 3 6.5c0 3.7 5 8 5 8s5-4.3 5-8c0-2.8-2.2-5-5-5Z" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="8" cy="6.4" r="1.7" stroke="currentColor" strokeWidth="1.3" />
        </>
      )}
      {kind === "phone" && (
        <path
          d="M4.3 2.2 6.2 2c.4 0 .8.3.9.7l.6 2.1c.1.4 0 .8-.3 1.1l-1 .9c.8 1.5 2 2.7 3.5 3.5l.9-1c.3-.3.7-.4 1.1-.3l2.1.6c.4.1.7.5.7.9l-.2 1.9c0 .6-.6 1.1-1.2 1.1C7.3 13.5 2.5 8.7 2.5 2.7c0-.6.5-1.1 1.1-1.1Z"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      )}
      {kind === "at" && (
        <>
          <circle cx="8" cy="8" r="2.3" stroke="currentColor" strokeWidth="1.3" />
          <path d="M10.3 8v1.1a1.5 1.5 0 0 0 3 0V8a5.3 5.3 0 1 0-2.2 4.3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </>
      )}
      {kind === "code" && (
        <path d="M5.2 4.3 1.8 8l3.4 3.7M10.8 4.3 14.2 8l-3.4 3.7M9.1 3.2 6.9 12.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

const CONTACT_ITEMS: ReadonlyArray<{ kind: "pin" | "phone" | "at" | "code"; text: string }> = [
  { kind: "pin", text: "Chachava Street # 1" },
  { kind: "phone", text: "032 2 51 70 08" },
  { kind: "at", text: "info@angio.ge" },
  { kind: "code", text: "401945605" },
];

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
        <ClinicLogoSvg />
        <div className="bokhua-contacts" aria-label="კლინიკის საკონტაქტო მონაცემები">
          {CONTACT_ITEMS.map(item => (
            <div key={item.kind} className="bokhua-contact-row">
              <ContactIcon kind={item.kind} />
              <span>{item.text}</span>
            </div>
          ))}
        </div>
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
