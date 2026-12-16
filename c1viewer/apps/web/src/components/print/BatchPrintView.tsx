import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import type {
  Code128Encoded, DocumentDetailResponse, EpisodeSummary, MedicalDocumentItem,
  PatientHeaderResponse, PrintTemplateLayoutResponse, PrintTemplateSummary, TitleSheetResponse,
} from "@1c-to-1r/shared";
import { ApiError, fetchDocumentDetail, fetchPrintTemplateLayout } from "../../api/client.ts";
import type { ReadResult } from "../../hooks/useRead.ts";
import {
  batchStudyKey, batchTemplateKey, buildDefaultBatchSelection, computeBatchPrintReadiness,
} from "../clinicalStatusHelpers.ts";
import { ReadError } from "../ReadError.tsx";
import { BokhuaPrintHeader } from "./BokhuaLetterhead.tsx";
import type { NormalizedLabPrintRow } from "./LabPrintReport.tsx";
import { LabResults1cStack } from "./LabResults1cStack.tsx";
import { MxlPrintDocument } from "./MxlPrintDocument.tsx";
import { buildMxlDefaultValues, findLatestDocForTemplate } from "./printMappers.ts";
import { TitleSheet1cDocument } from "./TitleSheet1cDocument.tsx";
import { useTitleSheetSources } from "./useTitleSheetSources.ts";

export interface BatchPrintViewProps {
  patient: PatientHeaderResponse; episode: EpisodeSummary;
  titleSheetRead: ReadResult<TitleSheetResponse>;
  templates: readonly PrintTemplateSummary[]; templatesLoading: boolean;
  templatesError: string | null; templatesErrorStatus: number | null; onRetryTemplates: () => void;
  allDocs: readonly MedicalDocumentItem[]; docsLoading: boolean;
  docsError: string | null; docsErrorStatus: number | null; onRetryDocs: () => void;
  studyDocs: readonly MedicalDocumentItem[];
  labsLoading: boolean; labsError: string | null; labsErrorStatus: number | null;
  onRetryLabs: () => void; labRows: readonly NormalizedLabPrintRow[];
  cardNumber: string; cardBarcode: Code128Encoded | null; spacedCard: string;
  onReadyChange: (ready: boolean) => void;
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The 1C template id a study prints through (its document's template), if it is a real id. */
function studyTemplateKey(doc: MedicalDocumentItem): string | null {
  return GUID_RE.test(doc.templateId) ? doc.templateId.toLowerCase() : null;
}

export function BatchPrintView({
  patient, episode, titleSheetRead, templates, templatesLoading, templatesError, templatesErrorStatus, onRetryTemplates,
  allDocs, docsLoading, docsError, docsErrorStatus, onRetryDocs, studyDocs,
  labsLoading, labsError, labsErrorStatus, onRetryLabs,
  labRows, cardNumber, cardBarcode, spacedCard, onReadyChange,
}: BatchPrintViewProps) {
  const scopeKey = `${patient.id}:${episode.id}`;
  const defaultKeys = useMemo(
    () => buildDefaultBatchSelection(templates, allDocs, labRows.length > 0),
    [templates, allDocs, labRows.length]
  );
  const [userTouched, setUserTouched] = useState(false);
  const [manualKeys, setManualKeys] = useState<Set<string>>(() => new Set());
  const selectedKeys = userTouched ? manualKeys : defaultKeys;

  const [layoutCache, setLayoutCache] = useState<Record<string, PrintTemplateLayoutResponse>>({});
  const [layoutErrors, setLayoutErrors] = useState<Record<string, string>>({});
  const [layoutErrorStatuses, setLayoutErrorStatuses] = useState<Record<string, number | null>>({});
  const [docCache, setDocCache] = useState<Record<string, DocumentDetailResponse>>({});
  const [docErrors, setDocErrors] = useState<Record<string, string>>({});
  const [docErrorStatuses, setDocErrorStatuses] = useState<Record<string, number | null>>({});
  const inFlightRef = useRef<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);
  const prevScopeRef = useRef(scopeKey);

  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      setUserTouched(false);
      setManualKeys(new Set());
      setLayoutCache({});
      setLayoutErrors({});
      setLayoutErrorStatuses({});
      setDocCache({});
      setDocErrors({});
      setDocErrorStatuses({});
      inFlightRef.current.clear();
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    return () => { ctrl.abort(); inFlightRef.current.clear(); onReadyChange(false); };
  }, [scopeKey, onReadyChange]);

  const titleSheetSources = useTitleSheetSources(templates, allDocs, labRows, docCache, selectedKeys.has("title-sheet"));
  const templateMatches = useMemo(() => {
    const map = new Map<string, MedicalDocumentItem | null>();
    for (const tpl of templates) map.set(tpl.slug, findLatestDocForTemplate(allDocs, tpl.templateId, tpl.title, tpl.slug));
    return map;
  }, [templates, allDocs]);

  const selectedTemplates = useMemo(() => templates.filter(t => selectedKeys.has(batchTemplateKey(t.slug))), [templates, selectedKeys]);
  const selectedStudies = useMemo(() => studyDocs.filter(d => selectedKeys.has(batchStudyKey(d.id))), [studyDocs, selectedKeys]);

  useEffect(() => {
    const signal = abortRef.current?.signal;
    if (!signal || signal.aborted) return;

    const neededLayouts: string[] = [];
    const neededDocs = new Set<string>();
    for (const tpl of selectedTemplates) {
      if (!layoutCache[tpl.slug] && !layoutErrors[tpl.slug] && !inFlightRef.current.has(`l:${tpl.slug}`)) neededLayouts.push(tpl.slug);
      const matched = templateMatches.get(tpl.slug);
      if (matched && !docCache[matched.id] && !docErrors[matched.id] && !inFlightRef.current.has(`d:${matched.id}`)) neededDocs.add(matched.id);
    }
    for (const doc of selectedStudies) {
      if (!docCache[doc.id] && !docErrors[doc.id] && !inFlightRef.current.has(`d:${doc.id}`)) neededDocs.add(doc.id);
      // Studies (echo, Doppler, …) print through their own 1C template when 1C has one.
      const key = studyTemplateKey(doc);
      if (key && !layoutCache[key] && !layoutErrors[key] && !inFlightRef.current.has(`l:${key}`) && !neededLayouts.includes(key)) neededLayouts.push(key);
    }

    for (const slug of neededLayouts) {
      const k = `l:${slug}`;
      inFlightRef.current.add(k);
      fetchPrintTemplateLayout(slug, { signal })
        .then(res => { if (!signal.aborted) setLayoutCache(prev => ({ ...prev, [slug]: res })); })
        .catch(err => {
          if (!signal.aborted) {
            setLayoutErrors(prev => ({ ...prev, [slug]: err instanceof Error ? err.message : "მაკეტი ვერ ჩაიტვირთა" }));
            setLayoutErrorStatuses(prev => ({ ...prev, [slug]: err instanceof ApiError ? err.status : null }));
          }
        })
        .finally(() => { if (!signal.aborted) inFlightRef.current.delete(k); });
    }
    for (const requestedId of neededDocs) {
      const k = `d:${requestedId}`;
      inFlightRef.current.add(k);
      fetchDocumentDetail(requestedId, signal)
        .then(res => {
          if (res.id !== requestedId) throw new Error("დოკუმენტი არ ემთხვევა");
          if (!signal.aborted) setDocCache(prev => ({ ...prev, [requestedId]: res }));
        })
        .catch(err => {
          if (!signal.aborted) {
            setDocErrors(prev => ({ ...prev, [requestedId]: err instanceof Error ? err.message : "დოკუმენტი ვერ ჩაიტვირთა" }));
            setDocErrorStatuses(prev => ({ ...prev, [requestedId]: err instanceof ApiError ? err.status : null }));
          }
        })
        .finally(() => { if (!signal.aborted) inFlightRef.current.delete(k); });
    }
  }, [scopeKey, selectedTemplates, selectedStudies, templateMatches, layoutCache, layoutErrors, docCache, docErrors]);

  const sanitizedStudyHtmlMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const doc of selectedStudies) {
      const rawHtml = docCache[doc.id]?.html;
      if (rawHtml) out[doc.id] = DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } });
    }
    return out;
  }, [selectedStudies, docCache]);

  const selectedTemplateMatchedDocIds = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const tpl of selectedTemplates) map[tpl.slug] = templateMatches.get(tpl.slug)?.id ?? null;
    return map;
  }, [selectedTemplates, templateMatches]);

  const readiness = useMemo(() => computeBatchPrintReadiness({
    selectedKeys, userTouched, templatesLoading, templatesError, templatesErrorStatus,
    docsLoading, docsError, docsErrorStatus,
    titleSheetLoading: titleSheetRead.loading, titleSheetHasData: Boolean(titleSheetRead.data),
    titleSheetError: titleSheetRead.error, titleSheetErrorStatus: titleSheetRead.errorStatus,
    labsLoading, labsError, labsErrorStatus,
    selectedTemplateSlugs: selectedTemplates.map(t => t.slug),
    selectedTemplateMatchedDocIds,
    selectedStudyIds: selectedStudies.map(d => d.id),
    layoutLoadedSlugs: layoutCache, layoutErrors, layoutErrorStatuses,
    docLoadedIds: docCache, docErrors, docErrorStatuses,
  }), [
    selectedKeys, userTouched, templatesLoading, templatesError, templatesErrorStatus,
    docsLoading, docsError, docsErrorStatus, titleSheetRead.loading, titleSheetRead.data,
    titleSheetRead.error, titleSheetRead.errorStatus, labsLoading, labsError, labsErrorStatus,
    selectedTemplates, selectedTemplateMatchedDocIds, selectedStudies,
    layoutCache, layoutErrors, layoutErrorStatuses, docCache, docErrors, docErrorStatuses,
  ]);

  // A study's own 1C template must be loaded (or known to be missing) before printing.
  const studyLayoutsPending = selectedStudies.some(d => {
    const key = studyTemplateKey(d);
    return Boolean(key && !layoutCache[key] && !layoutErrors[key]);
  });
  useEffect(() => { onReadyChange(readiness.isReady && !studyLayoutsPending); }, [onReadyChange, readiness.isReady, studyLayoutsPending]);

  const retryLayout = useCallback((slug: string) => {
    setLayoutErrors(p => { const n = { ...p }; delete n[slug]; return n; });
    setLayoutErrorStatuses(p => { const n = { ...p }; delete n[slug]; return n; });
  }, []);
  const retryDoc = useCallback((id: string) => {
    setDocErrors(p => { const n = { ...p }; delete n[id]; return n; });
    setDocErrorStatuses(p => { const n = { ...p }; delete n[id]; return n; });
  }, []);
  const retryAll = useCallback(() => {
    if (titleSheetRead.error) titleSheetRead.retry();
    if (templatesError) onRetryTemplates();
    if (docsError) onRetryDocs();
    if (labsError) onRetryLabs();
    setLayoutErrors({}); setLayoutErrorStatuses({});
    setDocErrors({}); setDocErrorStatuses({});
  }, [titleSheetRead, templatesError, onRetryTemplates, docsError, onRetryDocs, labsError, onRetryLabs]);

  function toggleKey(key: string) {
    const next = new Set(userTouched ? manualKeys : defaultKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setManualKeys(next);
    setUserTouched(true);
  }

  return (
    <div className="batch-print-view">
      {readiness.any401 && (
        <div className="batch-print-item-error print-studio-no-print">
          <ReadError label="ბარათის პაკეტი" retry={retryAll} reason={readiness.authReason} status={401} variant="banner" />
        </div>
      )}

      <div className="batch-print-controls print-studio-no-print" aria-label="ბარათის პაკეტის არჩევა">
        <div className="batch-print-controls-head">
          <div>
            <strong>ბარათის პაკეტი</strong>
            <span className="batch-print-summary"> · მონიშნულია {selectedKeys.size}</span>
            {(readiness.pendingCount > 0 || templatesLoading || docsLoading) && (
              <span className="batch-print-progress" role="status"> · იტვირთება {readiness.pendingCount || "…"} დოკუმენტი…</span>
            )}
            {!readiness.any401 && readiness.selectedErrorCount > 0 && (
              <span className="batch-print-err-note" role="status"> · შეცდომა ({readiness.selectedErrorCount}) — გაასწორეთ ან მოხსენით მონიშვნა</span>
            )}
          </div>
          <div className="batch-print-actions">
            <button type="button" className="print-studio-btn" onClick={() => { setManualKeys(new Set(defaultKeys)); setUserTouched(true); }}>
              არსებულების მონიშვნა
            </button>
            <button type="button" className="print-studio-btn" onClick={() => { setManualKeys(new Set()); setUserTouched(true); }}>
              გასუფთავება
            </button>
          </div>
        </div>

        {!readiness.any401 && templatesError && (
          <ReadError label="შაბლონები" retry={onRetryTemplates} reason={templatesError} status={templatesErrorStatus} variant="banner" />
        )}
        {!readiness.any401 && docsError && (
          <ReadError label="დოკუმენტები" retry={onRetryDocs} reason={docsError} status={docsErrorStatus} variant="banner" />
        )}

        <div className="batch-print-grid">
          <label className="batch-print-check">
            <input type="checkbox" checked={selectedKeys.has("title-sheet")} onChange={() => toggleKey("title-sheet")} />
            <span>სამედიცინო ბარათის თავფურცელი (108/ნ)</span>
          </label>
          {templates.map(tpl => {
            const key = batchTemplateKey(tpl.slug);
            const hasDoc = Boolean(templateMatches.get(tpl.slug));
            return (
              <label key={key} className="batch-print-check">
                <input type="checkbox" checked={selectedKeys.has(key)} onChange={() => toggleKey(key)} />
                <span>{tpl.title}</span>
                <small className={`batch-check-tag ${hasDoc ? "is-saved" : ""}`}>{hasDoc ? "შენახული" : "ცარიელი"}</small>
              </label>
            );
          })}
          <label className="batch-print-check">
            <input type="checkbox" checked={selectedKeys.has("labs")} onChange={() => toggleKey("labs")} />
            <span>ლაბორატორიული ანალიზები (A4)</span>
            <small className="batch-check-tag">{labsLoading ? "იტვირთება…" : `${labRows.length} მაჩვ.`}</small>
          </label>
          {studyDocs.map(doc => {
            const key = batchStudyKey(doc.id);
            return (
              <label key={key} className="batch-print-check">
                <input type="checkbox" checked={selectedKeys.has(key)} onChange={() => toggleKey(key)} />
                <span>{doc.templateName}</span>
                <small className="batch-check-tag">{doc.dateFormatted}</small>
              </label>
            );
          })}
        </div>
      </div>

      {selectedKeys.size === 0 ? (
        <div className="print-studio-status">მონიშნეთ მინიმუმ ერთი დოკუმენტი პაკეტური ბეჭდვისთვის.</div>
      ) : (
        <div className="batch-print-stack">
          {selectedKeys.has("title-sheet") && (
            <div className="batch-print-section">
              {titleSheetRead.loading ? (
                <div className="print-studio-status">იტვირთება თავფურცელი (108/ნ)…</div>
              ) : titleSheetRead.error || !titleSheetRead.data ? (
                <div className="batch-print-item-error">
                  <ReadError label="თავფურცელი (108/ნ)" retry={titleSheetRead.retry} reason={titleSheetRead.error} status={titleSheetRead.errorStatus} />
                </div>
              ) : !titleSheetSources ? (
                <div className="print-studio-status">თავფურცლის მონაცემები ისტორიიდან იტვირთება…</div>
              ) : <TitleSheet1cDocument data={titleSheetRead.data} sources={titleSheetSources} />}
            </div>
          )}

          {selectedTemplates.map(tpl => {
            const matched = templateMatches.get(tpl.slug);
            const layout = layoutCache[tpl.slug];
            const lErr = layoutErrors[tpl.slug];
            const dErr = matched ? docErrors[matched.id] : undefined;
            const docDetail = matched ? docCache[matched.id] : undefined;
            return (
              <div key={batchTemplateKey(tpl.slug)} className="batch-print-section">
                {lErr ? (
                  <div className="batch-print-item-error"><ReadError label={tpl.title} retry={() => retryLayout(tpl.slug)} reason={lErr} status={layoutErrorStatuses[tpl.slug]} variant="banner" /></div>
                ) : dErr && matched ? (
                  <div className="batch-print-item-error"><ReadError label={tpl.title} retry={() => retryDoc(matched.id)} reason={dErr} status={docErrorStatuses[matched.id]} variant="banner" /></div>
                ) : !layout || (matched && !docDetail) ? (
                  <div className="print-studio-status">იტვირთება: {tpl.title}…</div>
                ) : (
                  <MxlPrintDocument
                    layout={layout.layout}
                    values={buildMxlDefaultValues(patient, episode, titleSheetRead.data, docDetail?.full1cFields)}
                    slug={tpl.slug} cardNumber={cardNumber} documentNumber={matched?.number || undefined}
                  />
                )}
              </div>
            );
          })}

          {selectedKeys.has("labs") && (
            <div className="batch-print-section">
              {labsLoading ? (
                <div className="print-studio-status">იტვირთება ლაბორატორიული ანალიზები…</div>
              ) : labsError ? (
                <div className="batch-print-item-error"><ReadError label="ანალიზები" retry={onRetryLabs} reason={labsError} status={labsErrorStatus} variant="banner" /></div>
              ) : (
                <LabResults1cStack docs={allDocs} patient={{ fullName: titleSheetRead.data?.fullName || patient.fullName, cardNumber, age: patient.ageYears == null ? "" : String(patient.ageYears), sex: titleSheetRead.data?.sex || (patient.sex === "მ" ? "მამრობითი" : patient.sex === "ჟ" ? "მდედრობითი" : "") }} />
              )}
            </div>
          )}

          {selectedStudies.map(doc => {
            const detail = docCache[doc.id];
            const err = docErrors[doc.id];
            const html = sanitizedStudyHtmlMap[doc.id] ?? "";
            const key = studyTemplateKey(doc);
            const studyLayout = key ? layoutCache[key] : undefined;
            const layoutPending = Boolean(key && !studyLayout && !layoutErrors[key]);
            return (
              <div key={batchStudyKey(doc.id)} className="batch-print-section">
                {err ? (
                  <div className="batch-print-item-error"><ReadError label={doc.templateName} retry={() => retryDoc(doc.id)} reason={err} status={docErrorStatuses[doc.id]} variant="banner" /></div>
                ) : !detail || layoutPending ? (
                  <div className="print-studio-status">იტვირთება კვლევის ოქმი: {doc.templateName}…</div>
                ) : studyLayout ? (
                  <MxlPrintDocument
                    layout={studyLayout.layout}
                    values={buildMxlDefaultValues(patient, episode, titleSheetRead.data, detail.full1cFields)}
                    slug={key!} cardNumber={cardNumber} documentNumber={doc.number || undefined}
                  />
                ) : (
                  <article className="a4-sheet a4-page-frame">
                    <BokhuaPrintHeader barcode={cardBarcode} barcodeLabel={spacedCard || undefined} documentNumber={doc.number || undefined} />
                    <div className="doc-print-patient-meta">
                      <strong>{patient.fullName}</strong> · ისტ. № {cardNumber} · {detail.dateFormatted}
                      {detail.authorName ? ` · ${detail.authorName}` : ""}
                    </div>
                    {html ? <div className="cda-sheet" dangerouslySetInnerHTML={{ __html: html }} /> : <p className="print-studio-muted">ამ კვლევას ტექსტური ოქმი არ ახლავს.</p>}
                  </article>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
