import { Fragment, useEffect, useRef } from "react";
import {
  computeLabRowTrend, formatMatrixCellText,
  type EpisodeSummary, type LabFlagCode, type PatientLabPoint,
} from "@1c-to-1r/shared";
import { LabDynamicsChart } from "./LabDynamicsChart.tsx";
import { LabSparkline } from "./LabSparkline.tsx";
import { flagText, pointNorm, type LabRow } from "./labPresentation.ts";
import { formatTrendSummary } from "./patientSummary.ts";

const FLAG_ICON_TEXT: Record<LabFlagCode, string> = {
  normal: "✓ ნორმა",
  high: "↑ მაღალი",
  low: "↓ დაბალი",
  abnormal: "! გადახრა",
  unknown: "? უცნობია",
};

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

export function LabDetails({
  row, episodes, all, scrollIntoView = true,
}: {
  row: LabRow; episodes: EpisodeSummary[]; all: boolean; scrollIntoView?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scrollIntoView) return;
    const frame = requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [row.group.rowKey, scrollIntoView]);
  const [first, second] = [row.latest, row.previous];
  const history = (id: string | null) => episodes.find(e => e.id === id)?.number || "უცნობია";
  return (
    <div className="lab-details" ref={ref}>
      {row.group.numericPoints.length > 0 && (
        <LabDynamicsChart parameterName={row.group.parameterName} unit={row.group.unit}
          points={row.group.numericPoints} episodes={all ? episodes : undefined} />
      )}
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
  splitInspector?: boolean;
  completeTrendRowKeys?: ReadonlySet<string>;
}

export function LatestLabRows({
  rows, episodes, all, selected, onSelect, compact, splitInspector, completeTrendRowKeys,
}: LatestProps) {
  const number = (p: PatientLabPoint) => episodes.find(e => e.id === p.episodeId)?.number ?? "უცნობია";
  const lastPinnedIdx = rows.reduce((last, r, i) => (r.group.pinnedRank !== null ? i : last), -1);
  const hasUnpinnedAfter = lastPinnedIdx >= 0 && lastPinnedIdx < rows.length - 1;

  return (
    <table className={`recent-labs ${compact ? "compact" : ""}`}>
      <thead>
        <tr>
          <th>მაჩვენებელი</th>
          <th>ბოლო</th>
          <th>შეფასება</th>
          <th>დინამიკა</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, idx) => {
          const { group, latest, previous, flag } = row;
          const isSelected = selected === group.rowKey;
          const isPinned = group.pinnedRank !== null;
          const isDivider = hasUnpinnedAfter && idx === lastPinnedIdx;
          const trendComplete = !completeTrendRowKeys || completeTrendRowKeys.has(group.rowKey);
          const trend = trendComplete ? computeLabRowTrend({ latest, previous, numericPoints: group.numericPoints }) : null;
          const trendText = trend ? formatTrendSummary(trend) : null;
          const normSummary = [...new Set(latest.map(pointNorm))].join(" / ");
          const concreteNorm = [
            ...new Set(
              latest
                .map(pointNorm)
                .filter(n => Boolean(n) && n !== "არ არის მითითებული" && n !== "რეფერენსი არ არის მითითებული")
            ),
          ].join(" / ");
          const prevText = trendComplete && previous ? formatMatrixCellText(previous) : "";
          const rowClass = [
            "latest-row",
            isSelected ? "active" : "",
            isPinned ? "is-pinned" : "",
            isDivider ? "is-pinned-divider" : "",
          ].filter(Boolean).join(" ");

          return (
            <Fragment key={group.rowKey}>
              <tr className={rowClass} aria-current={splitInspector && isSelected ? "true" : undefined}>
                <th scope="row">
                  <button
                    className="clinical-link"
                    type="button"
                    aria-expanded={compact || splitInspector ? undefined : isSelected}
                    title={`ნორმა: ${normSummary}`}
                    onClick={() => onSelect(group.rowKey)}
                  >
                    {group.parameterName} {!compact && !splitInspector ? (isSelected ? "▴" : "›") : "›"}
                  </button>
                </th>
                <td className="latest-value">
                  <LabValue points={latest} />
                  <Stamp cell={latest} />
                  {all && <small>ისტ. {[...new Set(latest.map(number))].join(", ")}</small>}
                </td>
                <td className="latest-status">
                  <span className={`result-flag is-${flag}`} title={`რეფერენსი: ${normSummary}`}>
                    {FLAG_ICON_TEXT[flag]}
                  </span>
                  {concreteNorm && <small className="lab-norm-inline">{concreteNorm}</small>}
                </td>
                <td className="latest-trend">
                  <div className="lab-trend-cell">
                    {!trendComplete ? (
                      <span className="lab-prev-inline lab-prev-text" title="სრული დინამიკა იხილეთ «ანალიზები» ჩანართში">
                        დინამიკა ›
                      </span>
                    ) : (
                      <>
                        {!compact && trend && (
                          <LabSparkline points={trend.sparklinePoints} norm={trend.sparklineNorm} latestFlag={flag} />
                        )}
                        {trendText?.deltaText && (
                          <span className="lab-delta-chip" title={trendText.title}>{trendText.deltaText}</span>
                        )}
                        {trendText?.tagText && (
                          <span className="lab-delta-chip" title={trendText.title}>{trendText.tagText}</span>
                        )}
                        {prevText ? (
                          <span className="lab-prev-inline" title={previous ? `${previous[0].dateFormatted} ${previous[0].timeFormatted}` : undefined}>
                            წინა {prevText}
                          </span>
                        ) : !trendText?.deltaText && !trendText?.tagText ? (
                          <span className="lab-prev-inline">—</span>
                        ) : null}
                      </>
                    )}
                  </div>
                </td>
              </tr>
              {isSelected && !compact && !splitInspector && (
                <tr className="lab-inline-detail-row">
                  <td colSpan={4}><LabDetails row={row} episodes={episodes} all={all} /></td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
