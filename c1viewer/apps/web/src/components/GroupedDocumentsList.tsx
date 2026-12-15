import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DocumentCategoryGe, MedicalDocumentItem } from "@1c-to-1r/shared";
import { groupDocumentsByCategory } from "./patientSummary.ts";
import { categoryBadgeClass, shouldMuteMissingText } from "./TimelineTab.tsx";

interface GroupedDocumentsListProps {
  documents: MedicalDocumentItem[];
  openedDocId: string | null;
  setOpenedDocId: (id: string | null) => void;
  showOrders: boolean;
  setShowOrders: (on: boolean) => void;
  showEmptyOrders: boolean;
  setShowEmptyOrders: (on: boolean) => void;
  showEpisodeBadge: boolean;
  onShowAllEpisodes?: () => void;
}

function isOrderDoc(doc: MedicalDocumentItem): boolean {
  return Boolean(doc.isOrder || doc.category === "დანიშნულება");
}

function categoryToExpandFor(
  documents: MedicalDocumentItem[],
  openedDocId: string | null,
  showOrders: boolean,
  showEmptyOrders: boolean
): DocumentCategoryGe | null {
  if (!openedDocId) return null;
  const match = documents.find(d => d.id === openedDocId);
  if (!match) return null;
  const effOrders = showOrders || isOrderDoc(match);
  const effEmpty = showEmptyOrders || Boolean(match.isEmptyOrder);
  const filtered = documents.filter(d => (!d.isEmptyOrder || effEmpty) && (effOrders || !isOrderDoc(d)));
  for (const g of groupDocumentsByCategory(filtered)) {
    if (g.items.findIndex(d => d.id === openedDocId) > 0) return g.category;
  }
  return null;
}

export function GroupedDocumentsList({
  documents, openedDocId, setOpenedDocId,
  showOrders, setShowOrders, showEmptyOrders, setShowEmptyOrders,
  showEpisodeBadge, onShowAllEpisodes,
}: GroupedDocumentsListProps) {
  const baseId = useId();
  const [expandedGroups, setExpandedGroups] = useState<Set<DocumentCategoryGe>>(() => {
    const cat = categoryToExpandFor(documents, openedDocId, showOrders, showEmptyOrders);
    return cat ? new Set([cat]) : new Set();
  });
  const lastRevealedIdRef = useRef<string | null>(null);

  const emptyOrdersCount = useMemo(() => documents.filter(d => d.isEmptyOrder).length, [documents]);
  const orderCount = useMemo(
    () => documents.filter(d => isOrderDoc(d) && (!d.isEmptyOrder || showEmptyOrders)).length,
    [documents, showEmptyOrders]
  );

  // Reveal a newly opened document once without overriding later manual toggles or collapse clicks
  useLayoutEffect(() => {
    if (!openedDocId) {
      lastRevealedIdRef.current = null;
      return;
    }
    if (openedDocId === lastRevealedIdRef.current) return;
    const match = documents.find(d => d.id === openedDocId);
    if (!match) return;
    lastRevealedIdRef.current = openedDocId;

    const needOrders = isOrderDoc(match) && !showOrders;
    const needEmpty = Boolean(match.isEmptyOrder) && !showEmptyOrders;
    if (needOrders) setShowOrders(true);
    if (needEmpty) setShowEmptyOrders(true);

    const cat = categoryToExpandFor(documents, openedDocId, showOrders || needOrders, showEmptyOrders || needEmpty);
    if (cat) {
      setExpandedGroups(prev => (prev.has(cat) ? prev : new Set([...prev, cat])));
    }
  }, [openedDocId, documents, showOrders, setShowOrders, showEmptyOrders, setShowEmptyOrders]);

  const filtered = useMemo(() => {
    return documents.filter(d => {
      if (d.isEmptyOrder && !showEmptyOrders) return false;
      if (!showOrders && isOrderDoc(d)) return false;
      return true;
    });
  }, [documents, showOrders, showEmptyOrders]);

  const groups = useMemo(() => groupDocumentsByCategory(filtered), [filtered]);
  const expandableCategories = useMemo(
    () => groups.filter(g => g.items.length > 1).map(g => g.category),
    [groups]
  );

  const allExpanded = expandableCategories.length > 0 && expandableCategories.every(c => expandedGroups.has(c));

  function toggleCategory(cat: DocumentCategoryGe) {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  }

  function toggleAll() {
    setExpandedGroups(allExpanded ? new Set() : new Set(expandableCategories));
  }

  return (
    <div className="grouped-docs-wrap">
      <div className="doc-groups-toolbar">
        {expandableCategories.length > 0 && (
          <button type="button" className="filter-pill" onClick={toggleAll}>
            {allExpanded ? "ყველას დაკეცვა" : "ყველას გაშლა"}
          </button>
        )}
        {orderCount > 0 && (
          <button type="button" className={`filter-pill ${showOrders ? "is-active" : ""}`}
            aria-pressed={showOrders} onClick={() => setShowOrders(!showOrders)}>
            {showOrders ? "✓" : "+"} დანიშნულებები ({orderCount})
          </button>
        )}
        {emptyOrdersCount > 0 && (
          <button type="button" className={`filter-pill ${showEmptyOrders ? "is-active" : ""}`}
            aria-pressed={showEmptyOrders} onClick={() => setShowEmptyOrders(!showEmptyOrders)}>
            ცარიელი დანიშვნების ჩვენება ({emptyOrdersCount})
          </button>
        )}
      </div>

      {groups.length === 0 ? (
        <div className="empty-state-box">
          <p>არჩეული ფილტრით დოკუმენტები არ მოიძებნა.</p>
          {onShowAllEpisodes && (
            <button type="button" className="secondary-action-btn" onClick={onShowAllEpisodes}>
              ყველა ისტორიის ნახვა
            </button>
          )}
        </div>
      ) : (
        <div className="doc-groups-grid">
          {groups.map((group, idx) => {
            const isExpanded = expandedGroups.has(group.category);
            const listId = `${baseId}-grp-${idx}`;
            const visibleItems = isExpanded ? group.items : group.items.slice(0, 1);
            return (
              <section key={group.category} className="doc-group-card">
                <header className="doc-group-header">
                  <div className="doc-group-title">
                    <span className={`doc-cat-badge ${categoryBadgeClass(group.category)}`}>{group.category}</span>
                    <span className="doc-group-count">({group.items.length})</span>
                  </div>
                  {group.items.length > 1 && (
                    <button type="button" className="doc-group-toggle" aria-expanded={isExpanded}
                      aria-controls={listId} onClick={() => toggleCategory(group.category)}>
                      {isExpanded ? "დაკეცვა ▴" : `ყველა (${group.items.length}) ▾`}
                    </button>
                  )}
                </header>
                <div className="doc-group-items" id={listId}>
                  {visibleItems.map(doc => {
                    const selected = doc.id === openedDocId;
                    const muted = shouldMuteMissingText(doc);
                    return (
                      <button key={doc.id} type="button" data-doc={doc.id}
                        className={`doc-group-item ${selected ? "is-selected" : ""} ${muted ? "is-muted" : ""}`}
                        aria-current={selected ? "true" : undefined} onClick={() => setOpenedDocId(doc.id)}>
                        <div className="doc-group-item-top">
                          <span className="doc-group-item-name">{doc.templateName || "უსათაურო ჩანაწერი"}</span>
                          <span className="doc-group-item-date">{doc.dateFormatted} {doc.timeFormatted}</span>
                        </div>
                        <div className="doc-group-item-sub">
                          {showEpisodeBadge && <span>ისტ. {doc.episodeNumber || "უცნობია"}</span>}
                          {doc.authorName && <span>{doc.authorName}</span>}
                          {!doc.posted && <span className="draft-badge">დრაფტი</span>}
                          {muted && <span className="no-text-badge">უტექსტო</span>}
                          {doc.orderSummary && <span>{doc.orderSummary}</span>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
