import { useEffect, useMemo, useState } from "react";
import type { DocumentDetailResponse, MedicalDocumentItem } from "@1c-to-1r/shared";
import { fetchDocumentDetail, fetchLabPrintAssets } from "../../api/client.ts";
import { LabAssetsPanel } from "./LabAssetsPanel.tsx";
import { LabResult1cDocument } from "./LabResult1cDocument.tsx";

type Assets = { stamp: string | null; facsimile: string | null };
type Item = { detail: DocumentDetailResponse; assets: Assets } | { error: string };

/** Every lab result of the episode, each on its own sheet exactly as 1C prints it. */
export function LabResults1cStack({ docs, patient }: {
  docs: readonly MedicalDocumentItem[];
  patient: { fullName: string; cardNumber: string; age: string; sex: string };
}) {
  const labDocs = useMemo(
    () => docs.filter(d => d.isLab && !d.isOrder).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "")),
    [docs]
  );
  const [items, setItems] = useState<Record<string, Item>>({});
  const [assetsVersion, setAssetsVersion] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    const assetsByPerformer = new Map<string, Promise<Assets>>();
    const assetsFor = (performer: string) => {
      let p = assetsByPerformer.get(performer);
      if (!p) {
        p = fetchLabPrintAssets(performer, ctrl.signal).catch(() => ({ stamp: null, facsimile: null }));
        assetsByPerformer.set(performer, p);
      }
      return p;
    };
    let next = 0;
    const worker = async () => {
      while (next < labDocs.length && !ctrl.signal.aborted) {
        const doc = labDocs[next++]!;
        try {
          const detail = await fetchDocumentDetail(doc.id, ctrl.signal);
          const assets = await assetsFor(detail.performerName ?? "");
          if (!ctrl.signal.aborted) setItems(p => ({ ...p, [doc.id]: { detail, assets } }));
        } catch (err) {
          if (!ctrl.signal.aborted) setItems(p => ({ ...p, [doc.id]: { error: err instanceof Error ? err.message : "ვერ ჩაიტვირთა" } }));
        }
      }
    };
    void Promise.all([worker(), worker(), worker()]);
    return () => ctrl.abort();
  }, [labDocs, assetsVersion]);

  if (labDocs.length === 0) return <div className="print-studio-status">ამ ისტორიაში ლაბორატორიული კვლევა არ არის.</div>;
  const loaded = labDocs.filter(d => items[d.id]).length;
  return (
    <div className="history-print-stack">
      <LabAssetsPanel
        performers={labDocs.flatMap(d => { const it = items[d.id]; return it && !("error" in it) ? [it.detail.performerName ?? ""] : []; })}
        onChanged={() => setAssetsVersion(v => v + 1)}
      />
      {loaded < labDocs.length && (
        <div className="print-studio-status print-studio-no-print">იტვირთება ანალიზები… {loaded}/{labDocs.length}</div>
      )}
      {labDocs.map(doc => {
        const it = items[doc.id];
        if (!it) return null;
        if ("error" in it || !it.detail.labRows?.length) {
          return <div key={doc.id} className="history-print-missing print-studio-no-print">{doc.templateName}: {"error" in it ? it.error : "შედეგები არ არის"}</div>;
        }
        return (
          <div key={doc.id} className="history-print-section">
            <LabResult1cDocument doc={doc} detail={it.detail} assets={it.assets} patient={patient} />
          </div>
        );
      })}
    </div>
  );
}
