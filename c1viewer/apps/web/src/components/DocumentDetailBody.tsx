import type React from "react";
import type { DocumentDetailResponse } from "@1c-to-1r/shared";
import { flagText, pointNorm } from "./labPresentation.ts";

interface DocumentDetailBodyProps {
  detail: DocumentDetailResponse;
  sanitizedHtml: string;
  inModal: boolean;
  hasWideOverflow: boolean;
  inlineSheetRef: React.RefObject<HTMLDivElement | null>;
  onExpand: () => void;
  onOpenOrderResult: (resultDocId: string, serviceName: string) => void;
}

export function DocumentDetailBody({
  detail,
  sanitizedHtml,
  inModal,
  hasWideOverflow,
  inlineSheetRef,
  onExpand,
  onOpenOrderResult,
}: DocumentDetailBodyProps) {
  return (
    <>
      {detail.note && (
        <div className="doc-note-banner">
          <b>შენიშვნა:</b> {detail.note}
        </div>
      )}

      {detail.missingProtocolText && (
        <div className="doc-missing-text-banner" role="status">
          <strong>დოკუმენტი შექმნილია, მაგრამ ოქმი 1C-ში არ შევსებულა</strong>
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
            onClick={onExpand}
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
                <tr key={`${row.parameterId}-${idx}`} className={`lab-row is-${row.flag}`}>
                  <td className="lab-param-cell">{row.parameterName}</td>
                  <td className="lab-val-cell">{row.value || "—"}</td>
                  <td className="lab-unit-cell">{row.unit || "—"}</td>
                  <td className="lab-norm-cell">{pointNorm(row)}</td>
                  <td className="lab-flag-cell">
                    <span className={`lab-flag-badge is-${row.flag}`}>{flagText[row.flag]}</span>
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
                    <td>{row.cito ? <span className="cito-badge">CITO</span> : "—"}</td>
                    <td>
                      <span className={`order-status-badge is-${row.statusCode}`}>
                        {row.statusLabelGe}
                      </span>
                    </td>
                    <td className="order-exec-time">{row.executedAtFormatted || "—"}</td>
                    <td className="order-result-cell">
                      {row.resultDocumentId ? (
                        <button
                          type="button"
                          className="order-result-link"
                          onClick={() => onOpenOrderResult(row.resultDocumentId!, row.serviceName)}
                        >
                          შედეგის ნახვა →
                        </button>
                      ) : row.resultNoteGe ? (
                        <span className="order-no-protocol-note">{row.resultNoteGe}</span>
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
            ეს ჩანაწერი ასახავს <b>შესრულებულ მომსახურებას</b> (ოქმის ტექსტის გარეშე).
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
}
