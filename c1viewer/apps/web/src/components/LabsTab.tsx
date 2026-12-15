import { useEffect, useMemo, useState } from "react";
import {
  KEY_BIOMARKERS, resolveDominantCellFlag,
  type EpisodeSummary, type PatientLabsResponse,
} from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { LabValue, LabDetails, LatestLabRows } from "./LatestLabRows.tsx";
import { ReadError } from "./ReadError.tsx";
import { LabsTabSkeleton } from "./LoadingStates.tsx";
import { computePanelFreshness } from "./freshness.ts";
import { labView, flagText, pointNorm } from "./labPresentation.ts";

interface LabsTabProps {
  result: ReadResult<PatientLabsResponse>;
  episodes: EpisodeSummary[];
  all: boolean;
  onShowAllEpisodes?: () => void;
  initialFilter?: Filter;
  initialRow?: string;
}
type Filter = "rows" | "recent" | "ever";
const labels = { rows: "ყველა", recent: "ბოლო გადახრები", ever: "გადახრა ერთხელ მაინც" };

export function LabsTab({ result, episodes, all, onShowAllEpisodes, initialFilter, initialRow }: LabsTabProps) {
  const [filter, setFilter] = useState<Filter>(initialFilter ?? "rows");
  const [matrix, setMatrix] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(initialRow ?? null);
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const model = useMemo(() => labView(result.data?.points ?? []), [result.data]);
  const { columns } = model;
  const rowGroups = useMemo(() => model.rows.map(r => r.group), [model]);
  const availablePresets = useMemo(() => {
    const out: Array<{ label: string; rowKey: string; count: number }> = [];
    const usedKeys = new Set<string>();
    for (const preset of KEY_BIOMARKERS) {
      const candidates = rowGroups
        .filter(g => {
          if (g.numericPoints.length === 0) return false;
          if (usedKeys.has(g.rowKey)) return false;
          if (preset.bloodOnly && g.specimen !== "blood") return false;
          if (preset.excludeUnit && g.unit === preset.excludeUnit) return false;
          return preset.matcher.test(g.parameterName);
        })
        .sort((a, b) => {
          if (preset.preferCode) {
            const aPref = a.code === preset.preferCode ? 1 : 0;
            const bPref = b.code === preset.preferCode ? 1 : 0;
            if (aPref !== bPref) return bPref - aPref;
          }
          return b.numericPoints.length - a.numericPoints.length;
        });
      if (candidates[0]) {
        usedKeys.add(candidates[0].rowKey);
        out.push({
          label: preset.label,
          rowKey: candidates[0].rowKey,
          count: candidates[0].numericPoints.length,
        });
      }
    }
    return out;
  }, [rowGroups]);


  if (result.loading) return <LabsTabSkeleton onRetry={result.retry} />;
  if (result.error) {
    return <ReadError label="ანალიზები" retry={result.retry} reason={result.error} status={result.errorStatus} />;
  }
  if (!result.data) return <LabsTabSkeleton onRetry={result.retry} />;

  const freshness = computePanelFreshness(result.data.fetchedAt, new Date(nowTick));
  const rows = model[filter].filter(({ group }) => group.parameterName.toLowerCase().includes(search.trim().toLowerCase()));
  const opened = rows.find(r => r.group.rowKey === selected);
  const selectedPoints = selectedCell && opened ? opened.group.byColumnKey.get(selectedCell) : null;
  function choose(key: string, column: string | null = null) {
    setSelected(key === selected && selectedCell === column ? null : key);
    setSelectedCell(column);
  }

  return (
    <div className="labs-container">
      <div className="labs-toolbar">
        <div className="clinical-actions" role="group" aria-label="მაჩვენებლების ფილტრი">
          <span className="lab-stamp">მაჩვენებლები</span>
          {(Object.keys(labels) as Filter[]).map(key => (
            <button type="button" key={key} aria-pressed={filter === key}
              className={`filter-pill ${filter === key ? "is-active" : ""}`}
              onClick={() => setFilter(key)}>{labels[key]} {model[key].length}</button>
          ))}
        </div>
        <input type="search" className="labs-search-input" aria-label="მაჩვენებლის ძებნა"
          placeholder="მაჩვენებლის ძებნა" value={search} onChange={e => setSearch(e.target.value)} />
        <div className="clinical-actions">
          {freshness.text && (
            <span className={`summary-freshness ${freshness.isStale ? "is-stale" : ""}`} title={freshness.title}>
              {freshness.text}
            </span>
          )}
          <button type="button" className="clinical-link" onClick={() => setMatrix(!matrix)}>
            {matrix ? "ბოლო / წინა" : "ყველა თარიღი"}
          </button>
          <button type="button" className="clinical-link" onClick={result.retry}>↻ განახლება</button>
        </div>
      </div>
      {all && <div className="scope-note">ყველა ისტორია · შედეგები შეიძლება სხვადასხვა ჰოსპიტალიზაციას ეკუთვნოდეს.</div>}
      {availablePresets.length > 0 && (
        <details className="lab-shortcuts">
          <summary>დინამიკის სწრაფი არჩევა</summary>
          <div className="clinical-actions">
            {availablePresets.map(p => (
              <button key={p.rowKey} className="filter-pill" type="button" onClick={() => {
                setFilter("rows"); setSearch(""); setSelected(p.rowKey); setSelectedCell(null);
              }}>{p.label} ({p.count})</button>
            ))}
          </div>
        </details>
      )}
      {!model.rows.length ? (
        <div className="empty-state-box">
          <p>ლაბორატორიული პასუხები არ მოიძებნა.</p>
          {onShowAllEpisodes && <button type="button" className="secondary-action-btn" onClick={onShowAllEpisodes}>ყველა ისტორიის ნახვა</button>}
        </div>
      ) : !rows.length ? <div className="empty-state-box">არჩეული ფილტრით პასუხი არ მოიძებნა.</div>
        : !matrix ? <LatestLabRows rows={rows} episodes={episodes} all={all} onSelect={choose} selected={selected} />
        : (
          <>
            {opened && <LabDetails row={opened} all={all} episodes={episodes} />}
            {selectedPoints && <div className="lab-source-line" role="status">{selectedPoints.map((p,i) =>
              <span key={i}>{p.dateFormatted} {p.timeFormatted} · {p.value} {p.unit} · {flagText[p.flag]} · {pointNorm(p)}
                {p.sourceLabel && ` · ${p.sourceLabel}`}{all && ` · ისტ. ${episodes.find(e=>e.id===p.episodeId)?.number ?? "უცნობია"}`}</span>)}</div>}
            <div className="labs-matrix-wrap">
              <table className="labs-matrix-table">
                <thead><tr>
                  <th className="sticky-param-col">მაჩვენებელი ({rows.length})</th>
                  <th className="norm-col">ერთეული</th>
                  {columns.map(c => <th key={c.colKey} className="date-col">{c.dateFormatted}<div className="date-col-time">{c.timeFormatted}</div></th>)}
                </tr></thead>
                <tbody>
                  {rows.map(({ group: g }) => (
                    <tr key={g.rowKey} className={`matrix-row ${g.pinnedRank !== null ? "is-pinned" : ""} ${g.rowKey === selected ? "is-charted" : ""}`}>
                      <th scope="row" className="sticky-param-col">
                        <button type="button" className="clinical-link" onClick={() => choose(g.rowKey)}>{g.parameterName}</button>
                      </th>
                      <td className="norm-col">{g.unit || "—"}</td>
                      {columns.map(c => {
                        const cell = g.byColumnKey.get(c.colKey);
                        if (!cell?.length) return <td className="val-cell is-empty" key={c.colKey}>·</td>;
                        const flag = resolveDominantCellFlag(cell);
                        return <td className={`val-cell is-${flag}`} key={c.colKey}>
                          <button className="matrix-reading" type="button" onClick={() => choose(g.rowKey, c.colKey)}
                            title={cell.map(p => [p.dateFormatted, p.timeFormatted, p.value, p.unit, flagText[p.flag], pointNorm(p), p.sourceLabel].filter(Boolean).join(" · ")).join("\n")}><LabValue points={cell} withUnit={false} />
                            {flag === "unknown" && <small>უცნობია</small>}</button>
                        </td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
    </div>
  );
}
