import { useEffect, useMemo, useState } from "react";
import type { DocumentDetailResponse, MedicalDocumentItem } from "@1c-to-1r/shared";
import { fetchDocumentDetail } from "../../api/client.ts";
import {
  selectTitleSheetSourceDocs,
  titleSheetSourceIds,
  type TitleSheetSourceData,
} from "./titleSheetSources.ts";

/**
 * Loads the documents the title sheet is filled from (F-100, admission note, operation protocols).
 * `preloaded` details (the history print already has them) are used without fetching again.
 * Returns `null` while loading; a document that fails to load is simply left out.
 */
export function useTitleSheetSources(
  templates: readonly { slug: string; templateId: string }[],
  docs: readonly MedicalDocumentItem[],
  labRows: TitleSheetSourceData["labRows"],
  preloaded?: Readonly<Record<string, DocumentDetailResponse | undefined>>,
  enabled = true
): TitleSheetSourceData | null {
  const sel = useMemo(() => selectTitleSheetSourceDocs(templates, docs), [templates, docs]);
  const ids = useMemo(() => titleSheetSourceIds(sel), [sel]);
  const [fetched, setFetched] = useState<Record<string, DocumentDetailResponse | null>>({});

  const missing = ids.filter(id => !preloaded?.[id] && !(id in fetched));
  const missingKey = missing.join(",");
  useEffect(() => {
    if (!enabled || !missingKey) return;
    const ctrl = new AbortController();
    for (const id of missingKey.split(",")) {
      fetchDocumentDetail(id, ctrl.signal)
        .then(res => { if (!ctrl.signal.aborted) setFetched(p => ({ ...p, [id]: res.id === id ? res : null })); })
        .catch(() => { if (!ctrl.signal.aborted) setFetched(p => ({ ...p, [id]: null })); });
    }
    return () => ctrl.abort();
  }, [enabled, missingKey]);

  return useMemo(() => {
    if (!enabled || missing.length > 0) return null;
    const fieldsOf = (d: MedicalDocumentItem | null) =>
      d ? (preloaded?.[d.id] ?? fetched[d.id] ?? null)?.full1cFields ?? null : null;
    return {
      f100: fieldsOf(sel.f100),
      mkurnali: fieldsOf(sel.mkurnali),
      operations: sel.operations.map(doc => ({ doc, fields: fieldsOf(doc) })),
      labRows,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, missing.length, sel, preloaded, fetched, labRows]);
}
