import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import type {
  Code128Encoded,
  DocumentDetailResponse,
  EpisodeSummary,
  MedicalDocumentItem,
  PatientHeaderResponse,
  PrintTemplateLayoutResponse,
  PrintTemplateSummary,
  TitleSheetResponse,
} from "@1c-to-1r/shared";
import { fetchDocumentDetail, fetchLabPrintAssets, fetchPrintTemplateLayout } from "../../api/client.ts";
import { BokhuaPrintHeader } from "./BokhuaLetterhead.tsx";
import { LabAssetsPanel } from "./LabAssetsPanel.tsx";
import { LabResult1cDocument } from "./LabResult1cDocument.tsx";
import type { NormalizedLabPrintRow } from "./printHelpers.ts";
import { MxlPrintDocument } from "./MxlPrintDocument.tsx";
import { buildHistoryPrintPlan, buildMxlDefaultValues, type HistoryPrintEntry } from "./printMappers.ts";
import { TitleSheet1cDocument } from "./TitleSheet1cDocument.tsx";
import { selectTitleSheetSourceDocs, titleSheetSourceIds } from "./titleSheetSources.ts";
import { useTitleSheetSources } from "./useTitleSheetSources.ts";

const MAX_PARALLEL = 4;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface HistoryPrintViewProps {
  patient: PatientHeaderResponse;
  episode: EpisodeSummary;
  titleSheet: TitleSheetResponse | null;
  titleSheetLoading: boolean;
  titleSheetError: string | null;
  templates: readonly PrintTemplateSummary[];
  templatesLoading: boolean;
  docs: readonly MedicalDocumentItem[];
  docsLoading: boolean;
  labsLoading: boolean;
  /** Latest lab values (only used for the title sheet's blood group). */
  labRows: readonly NormalizedLabPrintRow[];
  cardNumber: string;
  cardBarcode: Code128Encoded | null;
  spacedCard: string;
  /** Open the browser print dialog as soon as everything is laid out. */
  autoPrint: boolean;
  onReadyChange: (ready: boolean) => void;
}

type Loaded<T> = { status: "ok"; data: T } | { status: "error"; message: string };

/** Runs `tasks` with at most `limit` in flight (the BFF itself talks to 1C with at most 3). */
async function runLimited(tasks: Array<() => Promise<void>>, limit: number, signal: AbortSignal): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length && !signal.aborted) {
      const task = tasks[next++]!;
      await task();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

/**
 * One-click print of the whole paper history of an episode: every saved form, in the fixed order
 * of the paper history, each laid out exactly as 1C prints it. Prints once everything is ready.
 */
export function HistoryPrintView(props: HistoryPrintViewProps) {
  const {
    patient, episode, titleSheet, titleSheetLoading, titleSheetError, templates, templatesLoading,
    docs, docsLoading, labsLoading, labRows, cardNumber, cardBarcode, spacedCard, autoPrint, onReadyChange,
  } = props;

  const planReady = !templatesLoading && !docsLoading && !labsLoading;
  const plan = useMemo(
    () => (planReady ? buildHistoryPrintPlan(templates, docs) : null),
    [planReady, templates, docs]
  );

  const [layouts, setLayouts] = useState<Record<string, Loaded<PrintTemplateLayoutResponse>>>({});
  const [details, setDetails] = useState<Record<string, Loaded<DocumentDetailResponse>>>({});
  type LabAssets = { stamp: string | null; facsimile: string | null };
  const [labAssets, setLabAssets] = useState<Record<string, LabAssets>>({});

  useEffect(() => {
    if (!plan) return;
    const ctrl = new AbortController();
    // Studies (echo, Doppler, …) print through their own 1C template when it has one.
    const slugs = [...new Set(plan.entries.flatMap(e =>
      e.kind === "template" ? [e.slug] : e.kind === "study" && GUID_RE.test(e.doc.templateId) ? [e.doc.templateId.toLowerCase()] : []))];
    const docIds = plan.entries.flatMap(e => (e.kind === "template" || e.kind === "study" || e.kind === "lab-doc" ? [e.doc.id] : []));

    const errText = (err: unknown, fb: string) => (err instanceof Error && err.message ? err.message : fb);
    const tasks: Array<() => Promise<void>> = [
      ...slugs.map(slug => async () => {
        try {
          const res = await fetchPrintTemplateLayout(slug, { signal: ctrl.signal });
          if (!ctrl.signal.aborted) setLayouts(p => ({ ...p, [slug]: { status: "ok", data: res } }));
        } catch (err) {
          if (!ctrl.signal.aborted) setLayouts(p => ({ ...p, [slug]: { status: "error", message: errText(err, "მაკეტი ვერ ჩაიტვირთა") } }));
        }
      }),
      ...docIds.map(id => async () => {
        try {
          const res = await fetchDocumentDetail(id, ctrl.signal);
          if (res.id !== id) throw new Error("დოკუმენტი არ ემთხვევა");

          if (!ctrl.signal.aborted) setDetails(p => ({ ...p, [id]: { status: "ok", data: res } }));
        } catch (err) {
          if (!ctrl.signal.aborted) setDetails(p => ({ ...p, [id]: { status: "error", message: errText(err, "დოკუმენტი ვერ ჩაიტვირთა") } }));
        }
      }),
    ];
    void runLimited(tasks, MAX_PARALLEL, ctrl.signal);
    return () => ctrl.abort();
  }, [plan]);

  const loadedDetails = useMemo(() => {
    const out: Record<string, DocumentDetailResponse> = {};
    for (const [id, d] of Object.entries(details)) if (d.status === "ok") out[id] = d.data;
    return out;
  }, [details]);
  // Wait for the history's own loads of F-100 / admission note / protocols instead of fetching twice.
  const sourceIds = useMemo(() => titleSheetSourceIds(selectTitleSheetSourceDocs(templates, docs)), [templates, docs]);
  const sourcesSettled = Boolean(plan) && sourceIds.every(id => details[id] !== undefined);
  const titleSheetSources = useTitleSheetSources(templates, docs, labRows, loadedDetails, sourcesSettled);

  // Lab stamp + each performer's facsimile (fetched once per performer; again after an upload).
  const [assetsVersion, setAssetsVersion] = useState(0);
  const labPerformers = useMemo(() => {
    const out: Record<string, string> = {};
    for (const e of plan?.entries ?? []) {
      if (e.kind !== "lab-doc") continue;
      const d = details[e.doc.id];
      if (d?.status === "ok") out[e.doc.id] = d.data.performerName ?? "";
    }
    return out;
  }, [plan, details]);
  const labPerformersKey = JSON.stringify(labPerformers);
  useEffect(() => {
    const ids = Object.keys(labPerformers);
    if (ids.length === 0) return;
    const ctrl = new AbortController();
    const byPerformer = new Map<string, Promise<LabAssets>>();
    for (const id of ids) {
      const performer = labPerformers[id]!;
      let p = byPerformer.get(performer);
      if (!p) {
        p = fetchLabPrintAssets(performer, ctrl.signal).catch(() => ({ stamp: null, facsimile: null }));
        byPerformer.set(performer, p);
      }
      void p.then(a => { if (!ctrl.signal.aborted) setLabAssets(prev => ({ ...prev, [id]: a })); });
    }
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labPerformersKey, assetsVersion]);
  // A sheet whose performer 1C does not name cannot get a facsimile: only the stamp is required.
  const labAssetsMissing = Object.keys(labPerformers).some(id => {
    const a = labAssets[id];
    return Boolean(a && (!a.stamp || (labPerformers[id]!.trim() !== "" && !a.facsimile)));
  });

  const entryState = (e: HistoryPrintEntry): "loading" | "ok" | string => {
    if (e.kind === "title-sheet") {
      if (titleSheetLoading || !titleSheetSources) return "loading";
      return titleSheetError || !titleSheet ? (titleSheetError || "ყდა ვერ ჩაიტვირთა") : "ok";
    }
    const d = details[e.doc.id];
    if (e.kind === "lab-doc") {
      if (!d) return "loading";
      if (d.status === "error") return d.message;
      if (!d.data.labRows?.length) return "შედეგები არ არის";
      return labAssets[e.doc.id] ? "ok" : "loading";
    }
    if (e.kind === "template") {
      const l = layouts[e.slug];
      if (!l || !d) return "loading";
      if (l.status === "error") return l.message;
      if (d.status === "error") return d.message;
      return "ok";
    }
    if (!d) return "loading";
    if (d.status === "error") return d.message;
    if (GUID_RE.test(e.doc.templateId) && !layouts[e.doc.templateId.toLowerCase()]) return "loading";
    return "ok";
  };

  const states = plan ? plan.entries.map(entryState) : [];
  const pending = plan ? states.filter(s => s === "loading").length : -1;
  const failed = plan ? plan.entries.filter((_, i) => states[i] !== "loading" && states[i] !== "ok") : [];
  const printable = plan ? plan.entries.filter((_, i) => states[i] === "ok") : [];
  const ready = Boolean(plan) && pending === 0 && printable.length > 0;

  useEffect(() => { onReadyChange(ready); }, [ready, onReadyChange]);
  useEffect(() => () => onReadyChange(false), [onReadyChange]);

  const printedRef = useRef(false);
  useEffect(() => {
    // The stamp / a facsimile is missing: wait for the upload (or a manual print) instead.
    if (!ready || !autoPrint || printedRef.current || labAssetsMissing) return;
    printedRef.current = true;
    let cancelled = false;
    const go = async () => {
      try { await document.fonts?.ready; } catch { /* fonts API unavailable */ }
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(".history-print-stack img"));
      await Promise.all(imgs.map(img => (img.complete ? Promise.resolve() : img.decode().catch(() => undefined))));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!cancelled) window.print();
    };
    void go();
    return () => { cancelled = true; };
  }, [ready, autoPrint, labAssetsMissing]);

  const studyHtml = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [id, d] of Object.entries(details)) {
      if (d.status === "ok" && d.data.html) out[id] = DOMPurify.sanitize(d.data.html, { USE_PROFILES: { html: true } });
    }
    return out;
  }, [details]);

  if (!plan) {
    return <div className="print-studio-status" role="status">ისტორიის დოკუმენტების სია იტვირთება…</div>;
  }

  return (
    <div className="history-print-view">
      <div className="history-print-summary print-studio-no-print" role="status" aria-live="polite">
        <strong>ისტორიის ბეჭდვა</strong>
        <span>
          {pending > 0
            ? ` · მზადდება ${plan.entries.length - pending}/${plan.entries.length} დოკუმენტი…`
            : ` · დაიბეჭდება ${printable.length} დოკუმენტი${autoPrint ? " — ბეჭდვის ფანჯარა თავად გაიხსნება" : ""}`}
        </span>
        <ol className="history-print-list">
          {plan.entries.map((e, i) => (
            <li key={e.key} className={states[i] === "ok" ? "is-ok" : states[i] === "loading" ? "is-loading" : "is-error"}>
              {e.label}
              {states[i] !== "ok" && states[i] !== "loading" && <span className="history-print-err"> — {states[i]} (არ დაიბეჭდება)</span>}
            </li>
          ))}
        </ol>
        {plan.missing.length > 0 && (
          <div className="history-print-missing">შენახული დოკუმენტი არ არის: {plan.missing.join(", ")}</div>
        )}
        {Object.keys(labPerformers).length > 0 && (
          <LabAssetsPanel performers={Object.values(labPerformers)} onChanged={() => setAssetsVersion(v => v + 1)} />
        )}
        {autoPrint && labAssetsMissing && pending === 0 && (
          <div className="history-print-missing">ავტომატური ბეჭდვა შეჩერდა: ანალიზებს ბეჭედი ან ხელმოწერა აკლია. ატვირთეთ ქვემოთ, ან დაბეჭდეთ ღილაკით.</div>
        )}
        {failed.length > 0 && pending === 0 && (
          <div className="history-print-missing">{failed.length} დოკუმენტი ვერ ჩაიტვირთა — დანარჩენი დაიბეჭდება.</div>
        )}
      </div>

      <div className="history-print-stack">
        {plan.entries.map((e, i) => {
          if (states[i] !== "ok") return null;
          if (e.kind === "title-sheet") {
            return <div key={e.key} className="history-print-section"><TitleSheet1cDocument data={titleSheet!} sources={titleSheetSources} /></div>;
          }
          if (e.kind === "lab-doc") {
            const d = details[e.doc.id];
            if (d?.status !== "ok") return null;
            return (
              <div key={e.key} className="history-print-section">
                <LabResult1cDocument
                  doc={e.doc} detail={d.data} assets={labAssets[e.doc.id]}
                  patient={{
                    fullName: titleSheet?.fullName || patient.fullName,
                    cardNumber,
                    age: patient.ageYears == null ? "" : String(patient.ageYears),
                    sex: titleSheet?.sex || (patient.sex === "მ" ? "მამრობითი" : patient.sex === "ჟ" ? "მდედრობითი" : ""),
                  }}
                />
              </div>
            );
          }
          const d = details[e.doc.id];
          const detail = d?.status === "ok" ? d.data : undefined;
          if (e.kind === "template") {
            const l = layouts[e.slug];
            if (l?.status !== "ok") return null;
            return (
              <div key={e.key} className="history-print-section">
                <MxlPrintDocument
                  layout={l.data.layout}
                  values={buildMxlDefaultValues(patient, episode, titleSheet, detail?.full1cFields)}
                  slug={e.slug} cardNumber={cardNumber} documentNumber={e.doc.number || undefined}
                />
              </div>
            );
          }
          const studyLayout = layouts[e.doc.templateId.toLowerCase()];
          if (studyLayout?.status === "ok") {
            return (
              <div key={e.key} className="history-print-section">
                <MxlPrintDocument
                  layout={studyLayout.data.layout}
                  values={buildMxlDefaultValues(patient, episode, titleSheet, detail?.full1cFields)}
                  slug={e.doc.templateId.toLowerCase()} cardNumber={cardNumber} documentNumber={e.doc.number || undefined}
                />
              </div>
            );
          }
          const html = studyHtml[e.doc.id] ?? "";
          return (
            <div key={e.key} className="history-print-section">
              <article className="a4-sheet a4-page-frame">
                <BokhuaPrintHeader barcode={cardBarcode} barcodeLabel={spacedCard || undefined} documentNumber={e.doc.number || undefined} />
                <div className="doc-print-patient-meta">
                  <strong>{patient.fullName}</strong> · ისტ. № {cardNumber} · {detail?.dateFormatted}
                  {detail?.authorName ? ` · ${detail.authorName}` : ""}
                </div>
                {html ? <div className="cda-sheet" dangerouslySetInnerHTML={{ __html: html }} /> : <p className="print-studio-muted">ამ კვლევას ტექსტური ოქმი არ ახლავს.</p>}
              </article>
            </div>
          );
        })}
      </div>
    </div>
  );
}
