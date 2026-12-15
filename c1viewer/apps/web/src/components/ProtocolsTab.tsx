import React, { useEffect, useMemo, useState } from "react";
import type { MedicalDocumentItem } from "@1c-to-1r/shared";
import { DocumentViewerPane } from "./DocumentViewerPane.tsx";
import { shouldMuteMissingText } from "./TimelineTab.tsx";

interface ProtocolsTabProps {
  documents: MedicalDocumentItem[];
  loading: boolean;
  showEpisodeBadge: boolean;
  onShowAllEpisodes?: () => void;
}

export function ProtocolsTab({
  documents,
  loading,
  showEpisodeBadge,
  onShowAllEpisodes,
}: ProtocolsTabProps) {
  // Protocols view excludes automatic lab imports AND service orders (orders belong to Timeline), keeping real clinical notes/protocols/studies/consultations
  const protocols = useMemo(
    () => documents.filter(d => !d.isLab && !d.isOrder),
    [documents]
  );

  // §5 rule: duplicate templates (same Description, different Ref_Key) merged by templateName!
  const templateGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of protocols) {
      counts.set(p.templateName, (counts.get(p.templateName) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ka"));
  }, [protocols]);

  const [selectedTemplateName, setSelectedTemplateName] = useState<string>("all");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  const visibleProtocols = useMemo(() => {
    if (selectedTemplateName === "all") return protocols;
    return protocols.filter(p => p.templateName === selectedTemplateName);
  }, [protocols, selectedTemplateName]);

  // Auto-select newest protocol so 1 click on [ოქმები] opens text immediately
  useEffect(() => {
    if (visibleProtocols.length === 0) {
      setSelectedDocId(null);
      return;
    }
    if (!selectedDocId || !visibleProtocols.some(p => p.id === selectedDocId)) {
      setSelectedDocId(visibleProtocols[0]!.id);
    }
  }, [visibleProtocols, selectedDocId]);

  // Reset template filter if no longer present
  useEffect(() => {
    if (
      selectedTemplateName !== "all" &&
      !templateGroups.some(g => g.name === selectedTemplateName)
    ) {
      setSelectedTemplateName("all");
    }
  }, [templateGroups, selectedTemplateName]);

  if (loading) {
    return (
      <div className="panel-skeleton">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-block" />
      </div>
    );
  }

  if (protocols.length === 0) {
    return (
      <div className="empty-state-box">
        <p>არჩეულ ისტორიაში ოქმები არ მოიძებნა.</p>
        {onShowAllEpisodes && (
          <button
            type="button"
            className="secondary-action-btn"
            onClick={onShowAllEpisodes}
          >
            ყველა ისტორიის ოქმების ჩვენება
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="protocols-container">
      {/* გაერთიანებული შაბლონების ფილტრი */}
      <div className="filter-pills-bar" role="toolbar" aria-label="შაბლონების ფილტრი">
        <button
          type="button"
          className={`filter-pill ${selectedTemplateName === "all" ? "is-active" : ""}`}
          onClick={() => setSelectedTemplateName("all")}
        >
          <span>ყველა ოქმი</span>
          <span className="filter-pill-count">{protocols.length}</span>
        </button>
        {templateGroups.map(g => (
          <button
            key={g.name}
            type="button"
            className={`filter-pill ${selectedTemplateName === g.name ? "is-active" : ""}`}
            onClick={() => setSelectedTemplateName(g.name)}
          >
            <span>{g.name}</span>
            <span className="filter-pill-count">{g.count}</span>
          </button>
        ))}
      </div>

      <div className="protocols-master-detail">
        <ul className="protocols-list">
          {visibleProtocols.map(doc => {
            const active = doc.id === selectedDocId;
            const mutedNoText = shouldMuteMissingText(doc);
            return (
              <li key={doc.id}>
                <button
                  type="button"
                  className={`protocol-list-item ${active ? "is-selected" : ""} ${
                    mutedNoText ? "is-no-text" : ""
                  }`}
                  onClick={() => setSelectedDocId(doc.id)}
                >
                  <div className="protocol-item-title">
                    <span>{doc.templateName}</span>
                    <span className="protocol-item-badges">
                      {mutedNoText && (
                        <span
                          className="no-text-badge"
                          title="ოქმის ტექსტი 1C-ში არ არის შევსებული"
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
                    </span>
                  </div>
                  <div className="protocol-item-meta">
                    <span>
                      {doc.dateFormatted} {doc.timeFormatted}
                    </span>
                    {showEpisodeBadge && doc.episodeNumber && (
                      <span className="tl-episode-chip">
                        ისტ. {doc.episodeNumber}
                      </span>
                    )}
                  </div>
                  <div className="protocol-item-author">{doc.authorName}</div>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="protocols-viewer-col">
          <DocumentViewerPane documentId={selectedDocId} />
        </div>
      </div>
    </div>
  );
}
