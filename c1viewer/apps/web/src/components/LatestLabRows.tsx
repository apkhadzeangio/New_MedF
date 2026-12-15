import { Fragment, useEffect, useRef } from "react";
import { formatMatrixCellText, type EpisodeSummary, type PatientLabPoint } from "@1c-to-1r/shared";
import { LabDynamicsChart } from "./LabDynamicsChart.tsx";
import { flagText, pointNorm, type LabRow } from "./labPresentation.ts";

export function LabValue({ points, withUnit = true }: { points: PatientLabPoint[]; withUnit?: boolean }) {
  return (
    <span className="lab-values">
      {points.map((p, i) => (
        <span key={i} className={`reading is-${p.flag}`}>
          {p.sourceAnalyzer === "ABL90" && <small>◆ ABL90 </small>}
          {formatMatrixCellText([p]) || "—"}{withUnit && p.unit && <small> {p.unit}</small>}
        </span>
      ))}
    </span>
  );
}

function Stamp({ cell }: { cell: PatientLabPoint[] }) {
  return <span className="lab-stamp">{cell[0].dateFormatted} {cell[0].timeFormatted}</span>;
}

export function LabDetails({ row, episodes, all }: { row: LabRow; episodes: EpisodeSummary[]; all: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Wait for tab navigation to finish before revealing a row opened from the overview.
    const frame = requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [row.group.rowKey]);
  const [first, second] = [row.latest, row.previous];
  const history = (id: string | null) => episodes.find(e => e.id === id)?.number || "უცნობია";
  return (
    <div className="lab-details" ref={ref}>
      {[first, second].map((cell, i) => cell?.map((p, j) => (
        <div key={`${i}-${j}`} className="lab-source-line">
          <strong>{i ? "წინა" : "ბოლო"}</strong>
          <Stamp cell={[p]} />
          <span>{p.value} {p.unit}</span>
          <span className={`result-flag is-${p.flag}`}>{flagText[p.flag]}</span>
          <span>რეფერენსი · {pointNorm(p)}</span>
          <span>{p.sourceLabel || p.sourceAnalyzer || "წყარო უცნობია"}</span>
          {all && <span>ისტ. {history(p.episodeId)}</span>}
        </div>
      )))}
      {row.group.numericPoints.length > 0 && (
        <LabDynamicsChart parameterName={row.group.parameterName} unit={row.group.unit}
          points={row.group.numericPoints} episodes={all ? episodes : undefined} />
      )}
    </div>
  );
}

interface LatestProps {
  rows: LabRow[];
  episodes: EpisodeSummary[];
  all: boolean;
  selected?: string | null;
  onSelect: (key: string) => void;
  compact?: boolean;
}

export function LatestLabRows({ rows, episodes, all, selected, onSelect, compact }: LatestProps) {
  const number = (p: PatientLabPoint) => episodes.find(e => e.id === p.episodeId)?.number ?? "უცნობია";
  return (
    <table className={`recent-labs ${compact ? "compact" : ""}`}>
      <thead><tr>
        <th>მაჩვენებელი</th><th>ბოლო</th><th>შეფასება</th><th>თარიღი და დრო</th>
        <th>წინა</th>{!compact && <><th>წინა ჩანაწერი</th><th>რეფერენსი</th></>}
      </tr></thead>
      <tbody>
        {rows.map(row => {
          const { group, latest, previous, flag } = row;
          const expanded = selected === group.rowKey;
          return (
            <Fragment key={group.rowKey}>
              <tr className={`latest-row ${expanded ? "active" : ""}`}>
                <th scope="row">
                  <button className="clinical-link" type="button" aria-expanded={compact ? undefined : expanded}
                    onClick={() => onSelect(group.rowKey)}>
                    {group.parameterName} {expanded ? "▴" : "›"}
                  </button>
                </th>
                <td className="latest-value"><LabValue points={latest} />
                  {all && <small>ისტ. {[...new Set(latest.map(number))].join(", ")}</small>}
                </td>
                <td className="latest-status"><span className={`result-flag is-${flag}`}>{flagText[flag]}</span></td>
                <td className="latest-time"><Stamp cell={latest} /></td>
                <td className="previous-value">
                  <span className="mobile-label">წინა </span>
                  {previous ? <><LabValue points={previous} withUnit={false} />
                    {all && <small>ისტ. {[...new Set(previous.map(number))].join(", ")}</small>}
                    {compact && <Stamp cell={previous} />}</> : "—"}
                </td>
                {!compact && <>
                  <td className="previous-time">{previous ? <Stamp cell={previous} /> : "—"}</td>
                  <td className="latest-norm"><span className="mobile-label">რეფერენსი · </span>
                    {[...new Set(latest.map(pointNorm))].join(" / ")}
                  </td>
                </>}
              </tr>
              {expanded && <tr><td colSpan={compact ? 5 : 7}><LabDetails row={row} episodes={episodes} all={all} /></td></tr>}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
