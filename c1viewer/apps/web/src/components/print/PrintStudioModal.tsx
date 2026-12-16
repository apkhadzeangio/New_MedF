import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import {
  encodeCode128B,
  type EpisodeSummary,
  type MedicalDocumentItem,
  type PatientHeaderResponse,
  type PatientLabPoint,
  type PrintTemplateSlug,
} from "@1c-to-1r/shared";
import {
  fetchDocumentDetail,
  fetchPatientDocuments,
  fetchPatientLabs,
  fetchPrintTemplateLayout,
  fetchPrintTemplates,
  fetchTitleSheet,
} from "../../api/client.ts";
import { useDialogFocus } from "../../hooks/useDialogFocus.ts";
import { forEpisode, useRead } from "../../hooks/useRead.ts";
import { labView } from "../labPresentation.ts";
import { ReadError } from "../ReadError.tsx";
import { BokhuaPrintHeader } from "./BokhuaLetterhead.tsx";
import { labRowsFromLatest } from "./LabPrintReport.tsx";
import { LabResults1cStack } from "./LabResults1cStack.tsx";
import { MxlPrintDocument } from "./MxlPrintDocument.tsx";
import {
  buildMxlDefaultValues,
  findLatestDocForTemplate,
  formatSpacedCardNumber,
  isPrintableStudyDoc,
} from "./printMappers.ts";
import { BatchPrintView } from "./BatchPrintView.tsx";
import { HistoryPrintView } from "./HistoryPrintView.tsx";
import { TitleSheet1cDocument } from "./TitleSheet1cDocument.tsx";
import { useTitleSheetSources } from "./useTitleSheetSources.ts";

type StudioSelection =
  | { kind: "history" }
  | { kind: "batch" }
  | { kind: "title-sheet" }
  | { kind: "template"; slug: PrintTemplateSlug; templateId: string; title: string }
  | { kind: "labs" }
  | { kind: "study"; doc: MedicalDocumentItem };

export interface PrintStudioModalProps {
  patient: PatientHeaderResponse;
  episode: EpisodeSummary;
  initialDocs?: readonly MedicalDocumentItem[];
  initialLabs?: readonly PatientLabPoint[];
  /** "history": open straight on the one-click history print and print as soon as it is ready. */
  initialMode?: "history";
  onClose: () => void;
}

export function PrintStudioModal({
  patient, episode, initialDocs, initialLabs, initialMode, onClose,
}: PrintStudioModalProps) {
  const modalRef = useDialogFocus(true);
  const [selected, setSelected] = useState<StudioSelection>(initialMode === "history" ? { kind: "history" } : { kind: "title-sheet" });
  const [historyReady, setHistoryReady] = useState(false);
  const autoPrintHistory = initialMode === "history";
  const [templateMode, setTemplateMode] = useState<"doc" | "blank">("doc");
  const [batchReady, setBatchReady] = useState(false);

  useEffect(() => {
    function onKeyDownCapture(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDownCapture, true);
    return () => window.removeEventListener("keydown", onKeyDownCapture, true);
  }, [onClose]);

  const titleSheetRead = useRead(useCallback(
    (signal: AbortSignal, attempt: number) =>
      forEpisode(fetchTitleSheet(patient.id, episode.id, { refresh: attempt > 0, signal }), patient.id, episode.id),
    [patient.id, episode.id]
  ));
  const templatesRead = useRead(useCallback(
    (signal: AbortSignal) => fetchPrintTemplates({ signal }),
    []
  ));
  const docsRead = useRead(useCallback(
    (signal: AbortSignal, attempt: number) =>
      forEpisode(fetchPatientDocuments(patient.id, episode.id, signal, { mode: "full", refresh: attempt > 0 }), patient.id, episode.id),
    [patient.id, episode.id]
  ), !initialDocs);
  const labsRead = useRead(useCallback(
    (signal: AbortSignal, attempt: number) =>
      forEpisode(fetchPatientLabs(patient.id, episode.id, signal, { mode: "full", refresh: attempt > 0 }), patient.id, episode.id),
    [patient.id, episode.id]
  ), (selected.kind === "labs" || selected.kind === "batch" || selected.kind === "history") && !initialLabs);

  const allDocs = initialDocs ?? docsRead.data?.documents ?? [];
  const studyDocs = useMemo(() => allDocs.filter(isPrintableStudyDoc), [allDocs]);
  const templates = templatesRead.data?.templates ?? [];

  // Studies (echo, Doppler, …) print through their own 1C template when 1C has one for them.
  const studyTemplateKey = selected.kind === "study" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(selected.doc.templateId)
    ? selected.doc.templateId.toLowerCase()
    : null;
  const templateKey = selected.kind === "template" ? (selected.slug || selected.templateId) : studyTemplateKey;
  const layoutRead = useRead(useCallback(
    (signal: AbortSignal, attempt: number) =>
      fetchPrintTemplateLayout(templateKey!, { refresh: attempt > 0, signal }),
    [templateKey]
  ), !!templateKey);

  const matchedTemplateDoc = useMemo(() => {
    if (selected.kind !== "template") return null;
    return findLatestDocForTemplate(allDocs, selected.templateId, selected.title, selected.slug);
  }, [allDocs, selected]);

  const activeDocId = selected.kind === "study"
    ? selected.doc.id
    : selected.kind === "template" && templateMode === "doc" && matchedTemplateDoc
      ? matchedTemplateDoc.id
      : null;

  const docDetailRead = useRead(useCallback(
    async (signal: AbortSignal) => {
      const res = await fetchDocumentDetail(activeDocId!, signal);
      if (res.id !== activeDocId) throw new Error("დოკუმენტი არ ემთხვევა");
      return res;
    },
    [activeDocId]
  ), !!activeDocId);

  const cardNumber = titleSheetRead.data?.cardNumber || episode.number;
  const cardBarcode = useMemo(() => (cardNumber ? encodeCode128B(cardNumber) : null), [cardNumber]);
  const spacedCard = useMemo(() => formatSpacedCardNumber(cardNumber), [cardNumber]);

  const mxlValues = useMemo(() => {
    const docFields =
      selected.kind === "template" && templateMode === "doc" && docDetailRead.data?.id === activeDocId
        ? docDetailRead.data.full1cFields
        : undefined;
    return buildMxlDefaultValues(patient, episode, titleSheetRead.data, docFields);
  }, [selected.kind, templateMode, docDetailRead.data, activeDocId, patient, episode, titleSheetRead.data]);

  const labRows = useMemo(() => {
    const pts = initialLabs ?? labsRead.data?.points ?? [];
    return labRowsFromLatest(labView([...pts]).rows);
  }, [initialLabs, labsRead.data]);
  const titleSheetSources = useTitleSheetSources(templates, allDocs, labRows, undefined, selected.kind === "title-sheet");

  const sanitizedStudyHtml = useMemo(() => {
    if (selected.kind !== "study" || !docDetailRead.data?.html) return "";
    return DOMPurify.sanitize(docDetailRead.data.html, { USE_PROFILES: { html: true } });
  }, [selected.kind, docDetailRead.data?.html]);

  const activeTitle =
    selected.kind === "history" ? "ისტორიის ბეჭდვა — ყველა ფორმა"
    : selected.kind === "batch" ? "ბარათის პაკეტი — პაკეტური ბეჭდვა"
      : selected.kind === "title-sheet" ? "სამედიცინო ბარათის თავფურცელი (108/ნ)"
        : selected.kind === "template" ? selected.title
          : selected.kind === "labs" ? "ლაბორატორიული ანალიზები (A4)"
            : selected.doc.templateName;

  const templateDocsBusy = selected.kind === "template" && templateMode === "doc" && !initialDocs && docsRead.loading;
  const templateDocBusy = selected.kind === "template" && templateMode === "doc" && Boolean(activeDocId) && docDetailRead.loading;
  const templateDocErr = selected.kind === "template" && templateMode === "doc" && Boolean(activeDocId) && Boolean(docDetailRead.error);
  const isPreviewBusyOrError =
    selected.kind === "history"
      ? !historyReady
    : selected.kind === "batch"
      ? !batchReady
      : selected.kind === "title-sheet"
        ? titleSheetRead.loading || Boolean(titleSheetRead.error) || !titleSheetRead.data
        : selected.kind === "template"
          ? layoutRead.loading || templateDocsBusy || templateDocBusy || Boolean(layoutRead.error) || !layoutRead.data || templateDocErr
          : selected.kind === "labs"
            ? !initialLabs && (labsRead.loading || Boolean(labsRead.error))
            : docDetailRead.loading || Boolean(docDetailRead.error) || !docDetailRead.data;

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={modalRef}
      tabIndex={-1}
      className="print-studio-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-studio-title"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="print-studio-dialog">
        <div className="print-studio-toolbar">
          <div className="print-studio-heading">
            <h2 id="print-studio-title" className="print-studio-title">{activeTitle}</h2>
            <span className="print-studio-sub">{patient.fullName} · ისტ. {cardNumber}</span>
          </div>
          <div className="print-studio-toolbar-actions">
            {selected.kind === "template" && matchedTemplateDoc && (
              <div className="print-studio-mode-toggle" role="group" aria-label="შევსების რეჟიმი">
                <button
                  type="button"
                  aria-pressed={templateMode === "doc"}
                  className={templateMode === "doc" ? "print-studio-btn print-studio-toggle-btn is-active" : "print-studio-btn print-studio-toggle-btn"}
                  onClick={() => setTemplateMode("doc")}
                >
                  ბოლო დოკუმენტიდან
                </button>
                <button
                  type="button"
                  aria-pressed={templateMode === "blank"}
                  className={templateMode === "blank" ? "print-studio-btn print-studio-toggle-btn is-active" : "print-studio-btn print-studio-toggle-btn"}
                  onClick={() => setTemplateMode("blank")}
                >
                  ცარიელი მაკეტი
                </button>
              </div>
            )}
            {selected.kind === "title-sheet" && (
              <button type="button" className="print-studio-btn" onClick={titleSheetRead.retry}>
                ↻ განახლება
              </button>
            )}
            <button
              type="button"
              className="print-studio-primary-btn"
              disabled={isPreviewBusyOrError}
              onClick={() => window.print()}
            >
              🖨 ბეჭდვა A4
            </button>
            <button
              type="button"
              data-initial-focus
              className="print-studio-close"
              onClick={onClose}
              aria-label="დახურვა"
              title="დახურვა (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="print-studio-body">
          <aside className="print-studio-sidebar" aria-label="ბეჭდვის ფორმების სია">
            <button type="button" aria-current={selected.kind === "history" ? "true" : undefined}
              className={`print-studio-item print-studio-batch-btn ${selected.kind === "history" ? "is-active" : ""}`}
              onClick={() => setSelected({ kind: "history" })}>
              <span>🖨 მთელი ისტორია</span>
            </button>
            <button type="button" aria-current={selected.kind === "batch" ? "true" : undefined}
              className={`print-studio-item print-studio-batch-btn ${selected.kind === "batch" ? "is-active" : ""}`}
              onClick={() => setSelected({ kind: "batch" })}>
              <span>📦 პაკეტური ბეჭდვა</span>
            </button>
            <div className="print-studio-section-title">თავფურცელი</div>
            <button
              type="button"
              aria-current={selected.kind === "title-sheet" ? "true" : undefined}
              className={`print-studio-item ${selected.kind === "title-sheet" ? "is-active" : ""}`}
              onClick={() => setSelected({ kind: "title-sheet" })}
            >
              სამედიცინო ბარათის თავფურცელი (108/ნ)
            </button>

            <div className="print-studio-section-title">ანგიოლოგიის ფორმები (1C მაკეტი)</div>
            {templatesRead.loading ? (
              <div className="print-studio-muted">იტვირთება შაბლონები…</div>
            ) : templatesRead.error ? (
              <ReadError label="შაბლონები" retry={templatesRead.retry} reason={templatesRead.error} status={templatesRead.errorStatus} variant="banner" />
            ) : templates.map(tpl => {
              const hasDoc = Boolean(findLatestDocForTemplate(allDocs, tpl.templateId, tpl.title, tpl.slug));
              const isAct = selected.kind === "template" && selected.slug === tpl.slug;
              return (
                <button
                  key={tpl.slug}
                  type="button"
                  aria-current={isAct ? "true" : undefined}
                  className={`print-studio-item ${isAct ? "is-active" : ""}`}
                  onClick={() => {
                    setSelected({ kind: "template", slug: tpl.slug, templateId: tpl.templateId, title: tpl.title });
                    setTemplateMode("doc");
                  }}
                >
                  <span>{tpl.title}</span>
                  {hasDoc && <span className="print-studio-doc-dot" title="მოიძებნა შენახული დოკუმენტი">●</span>}
                </button>
              );
            })}

            <div className="print-studio-section-title">კვლევები</div>
            <button
              type="button"
              aria-current={selected.kind === "labs" ? "true" : undefined}
              className={`print-studio-item ${selected.kind === "labs" ? "is-active" : ""}`}
              onClick={() => setSelected({ kind: "labs" })}
            >
              ლაბორატორიული ანალიზები (A4)
            </button>
            {!initialDocs && docsRead.loading ? (
              <div className="print-studio-muted">იტვირთება კვლევები…</div>
            ) : !initialDocs && docsRead.error ? (
              <ReadError label="კვლევები" retry={docsRead.retry} reason={docsRead.error} status={docsRead.errorStatus} variant="banner" />
            ) : studyDocs.length === 0 ? (
              <div className="print-studio-muted">ინსტრუმენტული კვლევები არ მოიძებნა</div>
            ) : studyDocs.map(doc => {
              const isAct = selected.kind === "study" && selected.doc.id === doc.id;
              return (
                <button
                  key={doc.id}
                  type="button"
                  aria-current={isAct ? "true" : undefined}
                  className={`print-studio-item ${isAct ? "is-active" : ""}`}
                  onClick={() => setSelected({ kind: "study", doc })}
                >
                  <span>{doc.templateName}</span>
                  <small className="print-studio-item-date">{doc.dateFormatted}</small>
                </button>
              );
            })}
          </aside>

          <div className="print-studio-preview">
            {selected.kind === "history" ? (
              <HistoryPrintView
                key={`history:${patient.id}:${episode.id}`}
                patient={patient} episode={episode}
                titleSheet={titleSheetRead.data ?? null} titleSheetLoading={titleSheetRead.loading} titleSheetError={titleSheetRead.error}
                templates={templates} templatesLoading={templatesRead.loading}
                docs={allDocs} docsLoading={!initialDocs && docsRead.loading}
                labsLoading={!initialLabs && labsRead.loading}
                labRows={labRows} cardNumber={cardNumber} cardBarcode={cardBarcode} spacedCard={spacedCard}
                autoPrint={autoPrintHistory} onReadyChange={setHistoryReady}
              />
            ) : selected.kind === "batch" ? (
              <BatchPrintView
                key={`${patient.id}:${episode.id}`}
                patient={patient} episode={episode} titleSheetRead={titleSheetRead}
                templates={templates} templatesLoading={templatesRead.loading}
                templatesError={templatesRead.error} templatesErrorStatus={templatesRead.errorStatus} onRetryTemplates={templatesRead.retry}
                allDocs={allDocs} docsLoading={!initialDocs && docsRead.loading} studyDocs={studyDocs}
                docsError={!initialDocs ? docsRead.error : null} docsErrorStatus={!initialDocs ? docsRead.errorStatus : null} onRetryDocs={docsRead.retry}
                labsLoading={!initialLabs && labsRead.loading} labsError={!initialLabs ? labsRead.error : null}
                labsErrorStatus={!initialLabs ? labsRead.errorStatus : null} onRetryLabs={labsRead.retry}
                labRows={labRows} cardNumber={cardNumber} cardBarcode={cardBarcode}
                spacedCard={spacedCard} onReadyChange={setBatchReady}
              />
            ) : selected.kind === "title-sheet" ? (
              titleSheetRead.loading ? (
                <div className="print-studio-status">იტვირთება თავფურცელი (108/ნ)…</div>
              ) : titleSheetRead.error || !titleSheetRead.data ? (
                <ReadError label="თავფურცელი (108/ნ)" retry={titleSheetRead.retry} reason={titleSheetRead.error} status={titleSheetRead.errorStatus} />
              ) : !titleSheetSources ? (
                <div className="print-studio-status">თავფურცლის მონაცემები ისტორიიდან იტვირთება…</div>
              ) : (
                <TitleSheet1cDocument data={titleSheetRead.data} sources={titleSheetSources} />
              )
            ) : selected.kind === "template" ? (
              layoutRead.loading || templateDocsBusy || templateDocBusy ? (
                <div className="print-studio-status">იტვირთება EPF მაკეტი…</div>
              ) : layoutRead.error || !layoutRead.data ? (
                <ReadError label={selected.title} retry={layoutRead.retry} reason={layoutRead.error} status={layoutRead.errorStatus} />
              ) : templateDocErr ? (
                <ReadError label={selected.title} retry={docDetailRead.retry} reason={docDetailRead.error} status={docDetailRead.errorStatus} />
              ) : (
                <MxlPrintDocument
                  layout={layoutRead.data.layout}
                  values={mxlValues}
                  slug={selected.slug}
                  cardNumber={cardNumber}
                  documentNumber={templateMode === "doc" ? matchedTemplateDoc?.number || undefined : undefined}
                />
              )
            ) : selected.kind === "labs" ? (
              !initialLabs && labsRead.loading ? (
                <div className="print-studio-status">იტვირთება ლაბორატორიული ანალიზები…</div>
              ) : !initialLabs && labsRead.error ? (
                <ReadError label="ანალიზები" retry={labsRead.retry} reason={labsRead.error} status={labsRead.errorStatus} />
              ) : !initialDocs && docsRead.loading ? (
                <div className="print-studio-status">იტვირთება დოკუმენტების სია…</div>
              ) : (
                <LabResults1cStack docs={allDocs} patient={{ fullName: titleSheetRead.data?.fullName || patient.fullName, cardNumber, age: patient.ageYears == null ? "" : String(patient.ageYears), sex: titleSheetRead.data?.sex || (patient.sex === "მ" ? "მამრობითი" : patient.sex === "ჟ" ? "მდედრობითი" : "") }} />
              )
            ) : docDetailRead.loading || (studyTemplateKey && layoutRead.loading) ? (
              <div className="print-studio-status">იტვირთება კვლევის ოქმი…</div>
            ) : docDetailRead.error || !docDetailRead.data ? (
              <ReadError label={selected.doc.templateName} retry={docDetailRead.retry} reason={docDetailRead.error} status={docDetailRead.errorStatus} />
            ) : studyTemplateKey && layoutRead.data ? (
              <MxlPrintDocument
                layout={layoutRead.data.layout}
                values={buildMxlDefaultValues(patient, episode, titleSheetRead.data, docDetailRead.data.full1cFields)}
                slug={studyTemplateKey}
                cardNumber={cardNumber}
                documentNumber={selected.doc.number || undefined}
              />
            ) : (
              <article className="a4-sheet a4-page-frame">
                <BokhuaPrintHeader
                  barcode={cardBarcode}
                  barcodeLabel={spacedCard || undefined}
                  documentNumber={selected.doc.number || undefined}
                />
                <div className="doc-print-patient-meta">
                  <strong>{patient.fullName}</strong> · ისტ. № {cardNumber} · {docDetailRead.data.dateFormatted}
                  {docDetailRead.data.authorName ? ` · ${docDetailRead.data.authorName}` : ""}
                </div>
                {sanitizedStudyHtml ? (
                  <div className="cda-sheet" dangerouslySetInnerHTML={{ __html: sanitizedStudyHtml }} />
                ) : (
                  <p className="print-studio-muted">ამ კვლევას ტექსტური ოქმი არ ახლავს.</p>
                )}
              </article>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
