import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import { encodeCode128B } from "@1c-to-1r/shared";
import { fetchDocumentDetail } from "../api/client.ts";
import { useDialogFocus } from "../hooks/useDialogFocus.ts";
import { useRead } from "../hooks/useRead.ts";
import { DocumentDetailBody } from "./DocumentDetailBody.tsx";
import { ReadError } from "./ReadError.tsx";
import { BokhuaPrintHeader } from "./print/BokhuaLetterhead.tsx";
import { formatSpacedCardNumber } from "./print/printMappers.ts";

interface DocumentViewerPaneProps {
  documentId: string | null;
  patientPrintLabel?: string;
  cardNumber?: string;
  patientName?: string;
  documentNumber?: string;
  onClose?: () => void;
}

export function DocumentViewerPane({
  documentId,
  patientPrintLabel,
  cardNumber,
  patientName,
  documentNumber,
  onClose,
}: DocumentViewerPaneProps) {
  const [activeDocId, setActiveDocId] = useState<string | null>(documentId);
  const [originOrder, setOriginOrder] = useState<{
    id: string;
    serviceName: string;
  } | null>(null);

  const { data: detail, loading, error, errorStatus, retry } = useRead(useCallback(
    async (signal: AbortSignal) => {
      const response = await fetchDocumentDetail(activeDocId!, signal);
      if (response.id !== activeDocId) throw new Error("დოკუმენტი არ ემთხვევა");
      return response;
    }, [activeDocId]
  ), !!activeDocId);
  const [isExpanded, setIsExpanded] = useState(false);
  const modalRef = useDialogFocus(isExpanded);
  const [hasWideOverflow, setHasWideOverflow] = useState(false);
  const inlineSheetRef = useRef<HTMLDivElement | null>(null);

  // Sync when parent selects a different document from Timeline or Protocols list
  useEffect(() => {
    setActiveDocId(documentId);
    setOriginOrder(null);
    if (!documentId) setIsExpanded(false);
  }, [documentId]);

  // Escape closes expanded modal first (without closing inline viewer underneath)
  useEffect(() => {
    if (!isExpanded) return;
    function onKeyDownCapture(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        e.preventDefault();
        setIsExpanded(false);
      }
    }
    window.addEventListener("keydown", onKeyDownCapture, true);
    return () => window.removeEventListener("keydown", onKeyDownCapture, true);
  }, [isExpanded]);

  const sanitizedHtml = useMemo(() => {
    if (!detail?.html) return "";
    return DOMPurify.sanitize(detail.html, { USE_PROFILES: { html: true } });
  }, [detail?.html]);
  const cardBarcode = useMemo(() => (cardNumber ? encodeCode128B(cardNumber) : null), [cardNumber]);
  const spacedCard = useMemo(() => formatSpacedCardNumber(cardNumber), [cardNumber]);

  // Auto-detect when any `.cda-table-wrap` overflows inline panel (`scrollWidth > clientWidth`)
  useEffect(() => {
    if (loading || detail?.kind !== "cda" || !sanitizedHtml) {
      setHasWideOverflow(false);
      return;
    }
    const el = inlineSheetRef.current;
    if (!el) return;

    const checkOverflow = () => {
      const wraps = el.querySelectorAll<HTMLElement>(".cda-table-wrap");
      let wide = false;
      for (const w of wraps) {
        if (w.scrollWidth > w.clientWidth + 2) {
          wide = true;
          break;
        }
      }
      setHasWideOverflow(wide);
    };

    checkOverflow();
    const raf = requestAnimationFrame(checkOverflow);
    const ro = new ResizeObserver(checkOverflow);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [loading, detail?.id, detail?.kind, sanitizedHtml]);

  if (!activeDocId) {
    return (
      <div className="doc-viewer-placeholder">
        აირჩიეთ დოკუმენტი სიიდან ტექსტის სანახავად
      </div>
    );
  }

  const isCurrentLoaded = Boolean(detail && detail.id === activeDocId);
  const canExpandCda =
    !loading && isCurrentLoaded && detail?.kind === "cda" && Boolean(sanitizedHtml);

  const openResultInSameView = (resultDocId: string, serviceName: string) => {
    if (!detail) return;
    setOriginOrder({ id: detail.id, serviceName });
    setActiveDocId(resultDocId);
  };

  const returnToOriginOrder = () => {
    if (!originOrder) return;
    const targetOrderId = originOrder.id;
    setOriginOrder(null);
    setActiveDocId(targetOrderId);
  };

  const renderHeaderContent = (inModal: boolean) => (
    <div className="doc-viewer-header">
      <div className="doc-viewer-title-group">
        {originOrder && (
          <div className="doc-origin-back-row">
            <button
              type="button"
              className="doc-back-to-order-btn"
              onClick={returnToOriginOrder}
            >
              ← დანიშვნაზე დაბრუნება
            </button>
            <span className="doc-origin-service-hint">
              ({originOrder.serviceName})
            </span>
          </div>
        )}

        <h3 className="doc-viewer-title">
          {loading && !isCurrentLoaded
            ? "იტვირთება დოკუმენტი…"
            : detail?.templateName || "სამედიცინო დოკუმენტი"}
          {isCurrentLoaded && !detail!.posted && (
            <span
              className="draft-badge"
              title="გაუტარებელი დოკუმენტი (Posted = false)"
            >
              დრაფტი
            </span>
          )}
        </h3>

        {isCurrentLoaded && detail && (
          <div className="doc-viewer-meta">
            <span>თარიღი: <b>{detail.dateFormatted}</b></span>
            <span>·</span>
            <span>ავტორი: <b>{detail.authorName}</b></span>
          </div>
        )}

        {isCurrentLoaded && detail?.kind === "order" && detail.orderCounts && (
          <div className="doc-order-counts-summary">
            <b>{detail.orderCounts.total}</b> დანიშნული ·{" "}
            <span className="cnt-done"><b>{detail.orderCounts.done}</b> შესრულდა</span> ·{" "}
            <span className="cnt-pending"><b>{detail.orderCounts.pending}</b> ელოდება</span> ·{" "}
            <span className="cnt-cancelled"><b>{detail.orderCounts.cancelled}</b> გაუქმდა</span>
          </div>
        )}
      </div>

      <div className="doc-viewer-actions">
        {isCurrentLoaded && !loading && !error && (
          <button
            type="button"
            className="doc-viewer-expand-btn print-action-btn"
            onClick={() => window.print()}
            title="დოკუმენტის ბეჭდვა"
          >
            🖨 ბეჭდვა
          </button>
        )}
        {!inModal && canExpandCda && (
          <button
            type="button"
            className={`doc-viewer-expand-btn ${hasWideOverflow ? "is-suggested" : ""}`}
            onClick={() => setIsExpanded(true)}
            title="დოკუმენტის სრულ სიგანეზე გაშლა (≥1100 px)"
          >
            ⤢ გაშლა
          </button>
        )}
        {inModal && (
          <button
            type="button"
            className="doc-viewer-expand-btn"
            onClick={() => setIsExpanded(false)}
            title="ჩვეულებრივ ხედზე დაბრუნება (Esc)"
          >
            ⤡ დაპატარავება
          </button>
        )}
        {(inModal || onClose) && (
          <button
            type="button"
            data-initial-focus={inModal || undefined}
            className="doc-viewer-close"
            onClick={inModal ? () => setIsExpanded(false) : onClose}
            aria-label={inModal ? "გაშლილი ხედის დახურვა" : "დოკუმენტის დახურვა"}
            title="დახურვა (Esc)"
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );

  const renderDocumentBody = (inModal: boolean) => {
    if (loading) {
      return (
        <div className="doc-viewer-skeleton">
          <div className="skeleton skeleton-title" />
          <div className="skeleton skeleton-block" />
          <div className="skeleton skeleton-block" />
        </div>
      );
    }
    if (error) {
      return <ReadError label="დოკუმენტი" retry={retry} reason={error} status={errorStatus} />;
    }
    if (!detail) return null;

    return (
      <DocumentDetailBody
        detail={detail}
        sanitizedHtml={sanitizedHtml}
        inModal={inModal}
        hasWideOverflow={hasWideOverflow}
        inlineSheetRef={inlineSheetRef}
        onExpand={() => setIsExpanded(true)}
        onOpenOrderResult={openResultInSameView}
      />
    );
  };

  const printPatientLine =
    patientPrintLabel || [patientName, cardNumber ? `ისტ. № ${cardNumber}` : ""].filter(Boolean).join(" · ");
  const renderPrintLetterhead = () => (
    <div className="doc-print-letterhead">
      <BokhuaPrintHeader
        barcode={cardBarcode}
        barcodeLabel={spacedCard || undefined}
        documentNumber={originOrder ? undefined : documentNumber}
      />
      {printPatientLine && <div className="doc-print-patient-meta">{printPatientLine}</div>}
    </div>
  );

  return (
    <>
      <div className="doc-viewer-card">
        {renderPrintLetterhead()}
        {renderHeaderContent(false)}
        <div className="doc-viewer-body">{renderDocumentBody(false)}</div>
      </div>

      {isExpanded &&
        detail &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={modalRef}
            tabIndex={-1}
            className="doc-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={detail.templateName || "სამედიცინო დოკუმენტი"}
            onClick={e => {
              if (e.target === e.currentTarget) setIsExpanded(false);
            }}
          >
            <div className="doc-modal-dialog">
              {renderPrintLetterhead()}
              {patientPrintLabel && <div className="print-only-patient-bar">{patientPrintLabel}</div>}
              {renderHeaderContent(true)}
              <div className="doc-modal-body">{renderDocumentBody(true)}</div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
