import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import type { DocumentDetailResponse } from "@1c-to-1r/shared";
import { fetchDocumentDetail } from "../api/client.ts";

interface DocumentViewerPaneProps {
  documentId: string | null;
  onClose?: () => void;
}

export function DocumentViewerPane({
  documentId,
  onClose,
}: DocumentViewerPaneProps) {
  const [activeDocId, setActiveDocId] = useState<string | null>(documentId);
  const [originOrder, setOriginOrder] = useState<{
    id: string;
    serviceName: string;
  } | null>(null);

  const [detail, setDetail] = useState<DocumentDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [hasWideOverflow, setHasWideOverflow] = useState(false);

  const inlineSheetRef = useRef<HTMLDivElement | null>(null);

  // Sync when parent selects a different document from Timeline or Protocols list
  useEffect(() => {
    setActiveDocId(documentId);
    setOriginOrder(null);
    if (!documentId) {
      setIsExpanded(false);
    }
  }, [documentId]);

  useEffect(() => {
    setHasWideOverflow(false);
    if (!activeDocId) {
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }

    const ctrl = new AbortController();
    setLoading(true);
    setError(null);

    fetchDocumentDetail(activeDocId, ctrl.signal)
      .then(res => {
        setDetail(res);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(
          err instanceof Error ? err.message : "დოკუმენტის გახსნა ვერ მოხერხდა"
        );
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => ctrl.abort();
  }, [activeDocId]);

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
    return DOMPurify.sanitize(detail.html, {
      USE_PROFILES: { html: true },
    });
  }, [detail?.html]);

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
            <span>
              თარიღი: <b>{detail.dateFormatted}</b>
            </span>
            <span>·</span>
            <span>
              ავტორი: <b>{detail.authorName}</b>
            </span>
          </div>
        )}

        {isCurrentLoaded && detail?.kind === "order" && detail.orderCounts && (
          <div className="doc-order-counts-summary">
            <b>{detail.orderCounts.total}</b> დანიშნული ·{" "}
            <span className="cnt-done">
              <b>{detail.orderCounts.done}</b> შესრულდა
            </span>{" "}
            ·{" "}
            <span className="cnt-pending">
              <b>{detail.orderCounts.pending}</b> ელოდება
            </span>{" "}
            ·{" "}
            <span className="cnt-cancelled">
              <b>{detail.orderCounts.cancelled}</b> გაუქმდა
            </span>
          </div>
        )}
      </div>

      <div className="doc-viewer-actions">
        {!inModal && canExpandCda && (
          <button
            type="button"
            className={`doc-viewer-expand-btn ${
              hasWideOverflow ? "is-suggested" : ""
            }`}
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
            className="doc-viewer-close"
            onClick={inModal ? () => setIsExpanded(false) : onClose}
            aria-label={
              inModal ? "გაშლილი ხედის დახურვა" : "დოკუმენტის დახურვა"
            }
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
      return (
        <div className="alert-error" role="alert">
          {error}
        </div>
      );
    }
    if (!detail) return null;

    return (
      <>
        {detail.note && (
          <div className="doc-note-banner">
            <b>შენიშვნა:</b> {detail.note}
          </div>
        )}

        {detail.missingProtocolText && (
          <div className="doc-missing-text-banner" role="status">
            <strong>
              დოკუმენტი შექმნილია, მაგრამ ოქმი 1C-ში არ შევსებულა
            </strong>
          </div>
        )}

        {!inModal && hasWideOverflow && detail.kind === "cda" && (
          <div className="doc-wide-suggest-banner" role="status">
            <span>
              ეს ფორმა განიერია — სრულ ზომაზე სანახავად გამოიყენეთ ფართო ხედი:
            </span>
            <button
              type="button"
              className="doc-wide-suggest-btn"
              onClick={() => setIsExpanded(true)}
            >
              ⤢ გაშლა
            </button>
          </div>
        )}

        {detail.kind === "cda" && sanitizedHtml ? (
          <div
            ref={inModal ? undefined : inlineSheetRef}
            className="cda-sheet"
            dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
          />
        ) : detail.kind === "lab" && detail.labRows ? (
          <div className="lab-doc-table-wrap">
            <table className="lab-doc-table">
              <thead>
                <tr>
                  <th>მაჩვენებელი</th>
                  <th>შედეგი</th>
                  <th>ერთეული</th>
                  <th>ნორმა</th>
                  <th>შეფასება</th>
                </tr>
              </thead>
              <tbody>
                {detail.labRows.map((row, idx) => (
                  <tr
                    key={`${row.parameterId}-${idx}`}
                    className={`lab-row is-${row.flag}`}
                  >
                    <td className="lab-param-cell">{row.parameterName}</td>
                    <td className="lab-val-cell">{row.value || "—"}</td>
                    <td className="lab-unit-cell">{row.unit || "—"}</td>
                    <td className="lab-norm-cell">
                      {row.normText ||
                        (row.min || row.max
                          ? `${row.min || ""}${row.min && row.max ? " – " : ""}${row.max || ""}`
                          : "—")}
                    </td>
                    <td className="lab-flag-cell">
                      {row.flagLabelGe ? (
                        <span className={`lab-flag-badge is-${row.flag}`}>
                          {row.flagLabelGe}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : detail.kind === "order" ? (
          detail.orderRows && detail.orderRows.length > 0 ? (
            <div className="lab-doc-table-wrap">
              <table className="lab-doc-table order-services-table">
                <thead>
                  <tr>
                    <th>მომსახურება</th>
                    <th>CITO</th>
                    <th>სტატუსი</th>
                    <th>შესრულების დრო</th>
                    <th>შედეგი</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.orderRows.map((row, idx) => (
                    <tr
                      key={`${row.uid || row.serviceId}-${idx}`}
                      className={`order-row is-${row.statusCode}`}
                    >
                      <td className="order-service-name">{row.serviceName}</td>
                      <td>
                        {row.cito ? (
                          <span className="cito-badge">CITO</span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        <span
                          className={`order-status-badge is-${row.statusCode}`}
                        >
                          {row.statusLabelGe}
                        </span>
                      </td>
                      <td className="order-exec-time">
                        {row.executedAtFormatted || "—"}
                      </td>
                      <td className="order-result-cell">
                        {row.resultDocumentId ? (
                          <button
                            type="button"
                            className="order-result-link"
                            onClick={() =>
                              openResultInSameView(
                                row.resultDocumentId!,
                                row.serviceName
                              )
                            }
                          >
                            შედეგის ნახვა →
                          </button>
                        ) : row.resultNoteGe ? (
                          <span className="order-no-protocol-note">
                            {row.resultNoteGe}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="doc-empty-body">
              ამ დანიშვნაში მომსახურებები მითითებული არ არის.
            </div>
          )
        ) : detail.kind === "services" && detail.serviceRows ? (
          <div className="services-doc-wrap">
            <div className="services-fact-notice">
              ეს ჩანაწერი ასახავს <b>შესრულებულ მომსახურებას</b> (ოქმის ტექსტის
              გარეშე).
            </div>
            <div className="lab-doc-table-wrap">
              <table className="lab-doc-table services-table">
                <thead>
                  <tr>
                    <th>მომსახურება</th>
                    <th>შესრულების თარიღი</th>
                    <th>შემსრულებელი</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.serviceRows.map((srv, idx) => (
                    <tr key={`${srv.serviceId}-${idx}`}>
                      <td className="lab-param-cell">{srv.serviceName}</td>
                      <td>{srv.executedAtFormatted || "—"}</td>
                      <td>{srv.performerName || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : detail.missingProtocolText ? null : (
          <div className="doc-empty-body">
            ამ ჩანაწერს ტექსტური ოქმის სხეული (CDA) არ ახლავს.
          </div>
        )}
      </>
    );
  };

  return (
    <>
      <div className="doc-viewer-card">
        {renderHeaderContent(false)}
        <div className="doc-viewer-body">{renderDocumentBody(false)}</div>
      </div>

      {isExpanded &&
        detail &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="doc-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={detail.templateName || "სამედიცინო დოკუმენტი"}
            onClick={e => {
              if (e.target === e.currentTarget) setIsExpanded(false);
            }}
          >
            <div className="doc-modal-dialog">
              {renderHeaderContent(true)}
              <div className="doc-modal-body">{renderDocumentBody(true)}</div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
