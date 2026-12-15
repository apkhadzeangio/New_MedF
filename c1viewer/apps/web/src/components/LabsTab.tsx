import { useEffect, useMemo, useState } from "react";
import {
  encodeCode128B, KEY_BIOMARKERS, resolveDominantCellFlag,
  type EpisodeSummary, type PatientLabsResponse,
} from "@1c-to-1r/shared";
import type { ReadResult } from "../hooks/useRead.ts";
import { LabValue, LabDetails, LatestLabRows } from "./LatestLabRows.tsx";
import { ReadError } from "./ReadError.tsx";
import { LabsTabSkeleton } from "./LoadingStates.tsx";
import { computePanelFreshness } from "./freshness.ts";
import { labView, flagText, pointNorm } from "./labPresentation.ts";
import { pickDefaultLabRowKey } from "./patientSummary.ts";
import { BokhuaPrintHeader } from "./print/BokhuaLetterhead.tsx";
import { formatSpacedCardNumber } from "./print/printMappers.ts";

export interface LabsPatientPrintInfo {
  fullName: string;
  cardNumber: string;
  ageSex?: string;
  department?: string;
}

interface LabsTabProps {
  result: ReadResult<PatientLabsResponse>;
  episodes: EpisodeSummary[];
  all: boolean;
  patientPrintInfo?: LabsPatientPrintInfo;
  onShowAllEpisodes?: () => void;
  initialFilter?: Filter;
  initialRow?: string;
}
type Filter = "rows" | "recent" | "ever";
const labels = { rows: "ყველა", recent: "ბოლო გადახრები", ever: "გადახრა ერთხელ მაინც" };

function useIsDesktopSplit(): boolean {
  const [desktop, setDesktop] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1101px)").matches : true
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1101px)");
    const onChange = () => setDesktop(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return desktop;
}

export function LabsTab({ result, episodes, all, patientPrintInfo, onShowAllEpisodes, initialFilter, initialRow }: LabsTabProps) {
  const [filter, setFilter] = useState<Filter>(initialFilter ?? "rows");
  const [matrix, setMatrix] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(initialRow ?? null);
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const isDesktopSplit = useIsDesktopSplit();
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
        .filter(g => g.numericPoints.length > 0 && !usedKeys.has(g.rowKey) &&
          (!preset.bloodOnly || g.specimen === "blood") &&
          (!preset.excludeUnit || g.unit !== preset.excludeUnit) && preset.matcher.test(g.parameterName))
        .sort((a, b) => {
          if (preset.preferCode) {
            const diff = (b.code === preset.preferCode ? 1 : 0) - (a.code === preset.preferCode ? 1 : 0);
            if (diff !== 0) return diff;
          }
          return b.numericPoints.length - a.numericPoints.length;
        });
      if (candidates[0]) {
        usedKeys.add(candidates[0].rowKey);
        out.push({ label: preset.label, rowKey: candidates[0].rowKey, count: candidates[0].numericPoints.length });
      }
    }
    return out;
  }, [rowGroups]);

  if (result.loading) return <LabsTabSkeleton onRetry={result.retry} />;
  if (result.error) return <ReadError label="ანალიზები" retry={result.retry} reason={result.error} status={result.errorStatus} />;
  if (!result.data) return <LabsTabSkeleton onRetry={result.retry} />;

  const freshness = computePanelFreshness(result.data.fetchedAt, new Date(nowTick));
  const rows = model[filter].filter(({ group }) => group.parameterName.toLowerCase().includes(search.trim().toLowerCase()));
  const effectiveSelected =
    selected && rows.some(r => r.group.rowKey === selected)
      ? selected
      : isDesktopSplit && !matrix ? pickDefaultLabRowKey(rows) : null;
  const opened = rows.find(r => r.group.rowKey === effectiveSelected);
  const selectedPoints = selectedCell && opened ? opened.group.byColumnKey.get(selectedCell) : null;

  function choose(key: string, column: string | null = null) {
    if (isDesktopSplit && !matrix && column === null) {
      setSelected(key);
      setSelectedCell(null);
      return;
    }
    setSelected(key === selected && selectedCell === column ? null : key);
    setSelectedCell(column);
  }

  const cardBarcode = patientPrintInfo?.cardNumber ? encodeCode128B(patientPrintInfo.cardNumber) : null;
  const spacedCard = formatSpacedCardNumber(patientPrintInfo?.cardNumber);

  return (
    <div className="labs-container">
      <div className="doc-print-letterhead">
        <BokhuaPrintHeader barcode={cardBarcode} barcodeLabel={spacedCard || undefined} />
        {patientPrintInfo && (
          <div className="doc-print-patient-meta">
            <strong>{patientPrintInfo.fullName}</strong>
            {patientPrintInfo.ageSex ? ` · ${patientPrintInfo.ageSex}` : ""}
            {patientPrintInfo.cardNumber ? ` · ისტ. № ${patientPrintInfo.cardNumber}` : ""}
            {patientPrintInfo.department ? ` · ${patientPrintInfo.department}` : ""}
          </div>
        )}
      </div>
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
            {matrix ? "ბოლო / დინამიკა" : "ყველა თარიღი"}
          </button>
          <button type="button" className="clinical-link print-action-btn" onClick={() => window.print()} title="ლაბორატორიული ანალიზების ბეჭდვა">
            🖨 ბეჭდვა
          </button>
          <button type="button" className="clinical-link" onClick={result.retry}>↻ განახლება</button>
        </div>
      </div>

      {all && <div className="scope-note">ყველა ისტორია · შედეგები შეიძლება სხვადასხვა ჰოსპიტალიზაციას ეკუთვნოდეს.</div>}

      {availablePresets.length > 0 && (
        <div className="lab-shortcuts-bar" role="group" aria-label="დინამიკის სწრაფი არჩევა">
          {availablePresets.map(p => (
            <button key={p.rowKey} className={`filter-pill ${effectiveSelected === p.rowKey ? "is-active" : ""}`}
              type="button" onClick={() => { setFilter("rows"); setSearch(""); setSelected(p.rowKey); setSelectedCell(null); }}>
              {p.label} ({p.count})
            </button>
          ))}
        </div>
      )}

      {!model.rows.length ? (
        <div className="empty-state-box">
          <p>ლაბორატორიული პასუხები არ მოიძებნა.</p>
          {onShowAllEpisodes && <button type="button" className="secondary-action-btn" onClick={onShowAllEpisodes}>ყველა ისტორიის ნახვა</button>}
        </div>
      ) : !rows.length ? (
        <div className="empty-state-box">არჩეული ფილტრით პასუხი არ მოიძებნა.</div>
      ) : !matrix ? (
        isDesktopSplit ? (
          <div className="labs-split">
            <div className="labs-list-pane">
              <LatestLabRows rows={rows} episodes={episodes} all={all} onSelect={choose} selected={effectiveSelected} splitInspector />
            </div>
            <aside className="labs-inspector-pane" aria-label="მაჩვენებლის დინამიკა">
              {opened ? (
                <>
                  <div className="labs-inspector-header">
                    <h3>{opened.group.parameterName}</h3>
                    <button type="button" className="summary-jump-btn" onClick={() => { setSelected(opened.group.rowKey); setMatrix(true); }}>
                      ყველა თარიღში ნახვა →
                    </button>
                  </div>
                  <LabDetails row={opened} episodes={episodes} all={all} scrollIntoView={false} />
                </>
              ) : (
                <p className="overview-muted">აირჩიეთ მაჩვენებელი დინამიკის სანახავად.</p>
              )}
            </aside>
          </div>
        ) : (
          <LatestLabRows rows={rows} episodes={episodes} all={all} onSelect={choose} selected={effectiveSelected} />
        )
      ) : (
        <>
          {opened && <LabDetails row={opened} all={all} episodes={episodes} />}
          {selectedPoints && (
            <div className="lab-source-line" role="status">
              {selectedPoints.map((p, i) => (
                <span key={i}>{p.dateFormatted} {p.timeFormatted} · {p.value} {p.unit} · {flagText[p.flag]} · {pointNorm(p)}
                  {p.sourceLabel && ` · ${p.sourceLabel}`}{all && ` · ისტ. ${episodes.find(e => e.id === p.episodeId)?.number ?? "უცნობია"}`}</span>
              ))}
            </div>
          )}
          <div className="labs-matrix-wrap">
            <table className="labs-matrix-table">
              <thead><tr>
                <th className="sticky-param-col">მაჩვენებელი ({rows.length})</th>
                <th className="norm-col">ერთეული</th>
                {columns.map(c => <th key={c.colKey} className="date-col">{c.dateFormatted}<div className="date-col-time">{c.timeFormatted}</div></th>)}
              </tr></thead>
              <tbody>
                {rows.map(({ group: g }) => (
                  <tr key={g.rowKey} className={`matrix-row ${g.pinnedRank !== null ? "is-pinned" : ""} ${g.rowKey === effectiveSelected ? "is-charted" : ""}`}>
                    <th scope="row" className="sticky-param-col">
                      <button type="button" className="clinical-link" onClick={() => choose(g.rowKey)}>{g.parameterName}</button>
                    </th>
                    <td className="norm-col">{g.unit || "—"}</td>
                    {columns.map(c => {
                      const cell = g.byColumnKey.get(c.colKey);
                      if (!cell?.length) return <td className="val-cell is-empty" key={c.colKey}>·</td>;
                      const flag = resolveDominantCellFlag(cell);
                      return (
                        <td className={`val-cell is-${flag}`} key={c.colKey}>
                          <button className="matrix-reading" type="button" onClick={() => choose(g.rowKey, c.colKey)}
                            title={cell.map(p => [p.dateFormatted, p.timeFormatted, p.value, p.unit, flagText[p.flag], pointNorm(p), p.sourceLabel].filter(Boolean).join(" · ")).join("\n")}>
                            <LabValue points={cell} withUnit={false} />
                            {flag === "unknown" && <small>უცნობია</small>}
                          </button>
                        </td>
                      );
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
