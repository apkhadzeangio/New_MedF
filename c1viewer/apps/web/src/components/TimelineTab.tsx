import React, { useEffect, useMemo, useState } from "react";
import {
  DOCUMENT_CATEGORIES_GE,
  type DocumentCategoryGe,
  type MedicalDocumentItem,
} from "@1c-to-1r/shared";
import { DocumentViewerPane } from "./DocumentViewerPane.tsx";

const CATEGORY_FILTERS: Array<{ key: "all" | DocumentCategoryGe; label: string }> = [
  { key: "all", label: "ყველა" },
  ...DOCUMENT_CATEGORIES_GE.map(cat => ({ key: cat, label: cat })),
];

export function categoryBadgeClass(cat: DocumentCategoryGe): string {
  switch (cat) {
    case "ექიმის ჩანაწერი":
      return "cat-note";
    case "დანიშნულება":
      return "cat-order";
    case "კონსულტაცია":
      return "cat-consult";
    case "ოპერაცია და ანესთეზია":
      return "cat-surgery";
    case "ეპიკრიზი და გაწერა":
      return "cat-epicrisis";
    case "კვლევა":
      return "cat-study";
    case "ლაბორატორია":
      return "cat-lab";
    case "პროცედურა":
      return "cat-procedure";
    case "სხვა":
      return "cat-other";
  }
}

export function shouldMuteMissingText(doc: MedicalDocumentItem): boolean {
  if (doc.hasText || doc.isOrder) return false;
  if (
    doc.templateName === "მომსახურებების დანიშვნა" ||
    doc.templateName === "1. მომსახურებების დანიშვნა" ||
    doc.templateName === "დანიშნულების ფურცელი"
  ) {
    return false;
  }
  return true;
}

function isOrderCategoryDoc(doc: MedicalDocumentItem): boolean {
  return Boolean(doc.isOrder || doc.category === "დანიშნულება");
}

interface TimelineTabProps {
  initialDoc?: string;
  documents: MedicalDocumentItem[];
  loading: boolean;
  showEpisodeBadge: boolean;
  onShowAllEpisodes?: () => void;
}

export function TimelineTab({
  initialDoc,
  documents,
  loading,
  showEpisodeBadge,
  onShowAllEpisodes,
}: TimelineTabProps) {
  const [selectedCategory, setSelectedCategory] = useState<
    "all" | DocumentCategoryGe
  >("all");
  // Requirement 5: 1-click toggle to include/exclude orders ("დანიშნულებები", ~21% of timeline)
  const [showOrders, setShowOrders] = useState<boolean>(true);
  // Requirement 5: 0-service empty orders (~23% of orders) hidden by default
  const [showEmptyOrders, setShowEmptyOrders] = useState<boolean>(false);
  const [openedDocId, setOpenedDocId] = useState<string | null>(initialDoc ?? null);

  const emptyOrdersCount = useMemo(
    () => documents.filter(d => d.isEmptyOrder).length,
    [documents]
  );

  const nonEmptyOrderCount = useMemo(
    () =>
      documents.filter(d => isOrderCategoryDoc(d) && (!d.isEmptyOrder || showEmptyOrders))
        .length,
    [documents, showEmptyOrders]
  );

  // Base set after hiding 0-service orders (unless "ცარიელი დანიშვნების ჩვენება" is enabled)
  const baseDocs = useMemo(
    () => documents.filter(d => !d.isEmptyOrder || showEmptyOrders),
    [documents, showEmptyOrders]
  );

  const countsByCategory = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const d of baseDocs) {
      const excludedByOrdersToggle = !showOrders && isOrderCategoryDoc(d);
      if (!excludedByOrdersToggle) {
        counts.all = (counts.all ?? 0) + 1;
      }
      counts[d.category] = (counts[d.category] ?? 0) + 1;
    }
    return counts;
  }, [baseDocs, showOrders]);

  const filteredDocs = useMemo(() => {
    return baseDocs.filter(d => {
      if (selectedCategory === "all") {
        if (!showOrders && isOrderCategoryDoc(d)) return false;
        return true;
      }
      return d.category === selectedCategory;
    });
  }, [baseDocs, selectedCategory, showOrders]);

  // Reset opened doc if it disappears from underlying patient documents
  useEffect(() => {
    if (!loading && openedDocId && !documents.some(d => d.id === openedDocId)) {
      setOpenedDocId(null);
    }
  }, [documents, openedDocId, loading]);

  // Close inline viewer on Escape
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && openedDocId) {
        setOpenedDocId(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openedDocId]);

  // Group chronologically by day (`დდ.თთ.წწწწ`)
  const groupedByDay = useMemo(() => {
    const groups: Array<{
      dayKey: string;
      dateFormatted: string;
      items: MedicalDocumentItem[];
    }> = [];
    const indexByDay = new Map<string, number>();

    for (const doc of filteredDocs) {
      const key = doc.dayKey || "unknown";
      const existingIdx = indexByDay.get(key);
      if (existingIdx !== undefined) {
        groups[existingIdx]!.items.push(doc);
      } else {
        indexByDay.set(key, groups.length);
        groups.push({
          dayKey: key,
          dateFormatted: doc.dateFormatted || key,
          items: [doc],
        });
      }
    }
    return groups;
  }, [filteredDocs]);

  if (loading) {
    return (
      <div className="panel-skeleton">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-block" />
        <div className="skeleton skeleton-block" />
      </div>
    );
  }

  return (
    <div className="timeline-container">
      {/* §6.2 ფილტრი ტიპით + დანიშნულებების სწრაფი ჩართვა/გამორთვა */}
      <div className="timeline-toolbar-wrap">
        <div
          className="filter-pills-bar"
          role="toolbar"
          aria-label="დოკუმენტის ტიპის ფილტრი"
        >
          {CATEGORY_FILTERS.map(f => {
            const count = countsByCategory[f.key] ?? 0;
            const active = selectedCategory === f.key;
            return (
              <button
                key={f.key}
                type="button"
                className={`filter-pill ${active ? "is-active" : ""}`}
                onClick={() => {
                  if (f.key === "დანიშნულება") {
                    setShowOrders(true);
                  }
                  setSelectedCategory(prev =>
                    prev === f.key && f.key !== "all" ? "all" : f.key
                  );
                }}
              >
                <span>{f.label}</span>
                <span className="filter-pill-count">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="timeline-order-toggles">
          <button
            type="button"
            className={`order-quick-toggle ${showOrders ? "is-on" : "is-off"}`}
            aria-pressed={showOrders}
            onClick={() => {
              setShowOrders(prev => {
                const next = !prev;
                if (!next && selectedCategory === "დანიშნულება") {
                  setSelectedCategory("all");
                }
                return next;
              });
            }}
            title="დანიშნულებების ჩვენება / დამალვა ქრონოლოგიაში ერთი დაწკაპებით"
          >
            <span>{showOrders ? "✓" : "+"} დანიშნულებები</span>
            <span className="filter-pill-count">{nonEmptyOrderCount}</span>
          </button>

          {emptyOrdersCount > 0 && (
            <label className="empty-orders-checkbox">
              <input
                type="checkbox"
                checked={showEmptyOrders}
                onChange={e => setShowEmptyOrders(e.target.checked)}
              />
              <span>ცარიელი დანიშვნების ჩვენება ({emptyOrdersCount})</span>
            </label>
          )}
        </div>
      </div>

      {documents.length === 0 ? (
        <div className="empty-state-box">
          <p>არჩეულ ისტორიაში სამედიცინო დოკუმენტები არ მოიძებნა.</p>
          {onShowAllEpisodes && (
            <button
              type="button"
              className="secondary-action-btn"
              onClick={onShowAllEpisodes}
            >
              ყველა ისტორიის დოკუმენტების ჩვენება
            </button>
          )}
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="empty-state-box">
          <p>არჩეული ფილტრის პირობებში ჩანაწერი არ არის.</p>
        </div>
      ) : (
        <div className={`timeline-split ${openedDocId ? "has-viewer" : ""}`}>
          <div className="timeline-days-list">
            {groupedByDay.map(group => (
              <div key={group.dayKey} className="timeline-day-group">
                <div className="timeline-day-header">
                  <span className="timeline-day-date">{group.dateFormatted}</span>
                  <span className="timeline-day-count">
                    {group.items.length} ჩანაწერი
                  </span>
                </div>

                <ul className="timeline-rows">
                  {group.items.map(doc => {
                    const isSelected = doc.id === openedDocId;
                    const mutedNoText = shouldMuteMissingText(doc);
                    const rowTitle =
                      doc.isOrder && doc.orderSummary
                        ? doc.orderSummary
                        : doc.templateName;

                    return (
                      <li key={doc.id}>
                        <button
                          type="button"
                          className={`timeline-row-btn ${
                            isSelected ? "is-selected" : ""
                          } ${mutedNoText ? "is-no-text" : ""} ${
                            doc.isEmptyOrder ? "is-empty-order" : ""
                          }`}
                          onClick={() =>
                            setOpenedDocId(prev =>
                              prev === doc.id ? null : doc.id
                            )
                          }
                          title={rowTitle}
                        >
                          <span className="tl-time">
                            {doc.timeFormatted || "—:—"}
                          </span>
                          <span
                            className={`tl-cat-badge ${categoryBadgeClass(
                              doc.category
                            )}`}
                          >
                            {doc.category}
                          </span>
                          <span className="tl-title">{rowTitle}</span>
                          {mutedNoText && (
                            <span
                              className="no-text-badge"
                              title="დოკუმენტი შექმნილია, მაგრამ ოქმი 1C-ში არ შევსებულა"
                            >
                              უტექსტო
                            </span>
                          )}
                          {!doc.posted && (
                            <span
                              className="draft-badge"
                              title="გაუტარებელი დოკუმენტი (Posted = false)"
                            >
                              დრაფტი
                            </span>
                          )}
                          {showEpisodeBadge && doc.episodeNumber && (
                            <span className="tl-episode-chip">
                              ისტ. {doc.episodeNumber}
                            </span>
                          )}
                          <span className="tl-author">{doc.authorName}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>

          {openedDocId && documents.some(d => d.id === openedDocId) && (
            <div className="timeline-viewer-col">
              <DocumentViewerPane
                key={openedDocId} documentId={openedDocId}
                onClose={() => setOpenedDocId(null)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
