import { useMemo } from "react";
import type { MedicalDocumentItem } from "@1c-to-1r/shared";
import { shouldMuteMissingText } from "./TimelineTab.tsx";

interface ProtocolsTabProps {
  protocols: MedicalDocumentItem[];
  visibleProtocols: MedicalDocumentItem[];
  selectedTemplateName: string;
  setSelectedTemplateName: (name: string) => void;
  selectedDocId: string | null;
  setSelectedDocId: (id: string) => void;
  showEpisodeBadge: boolean;
  onShowAllEpisodes?: () => void;
}

export function ProtocolsTab({
  protocols, visibleProtocols, selectedTemplateName, setSelectedTemplateName, selectedDocId, setSelectedDocId,
  showEpisodeBadge,
  onShowAllEpisodes,
}: ProtocolsTabProps) {
  const templateGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of protocols) {
      counts.set(p.templateName, (counts.get(p.templateName) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ka"));
  }, [protocols]);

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
                  data-doc={doc.id}
                  aria-pressed={active}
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

      </div>
    </div>
  );
}
