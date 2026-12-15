import { flagText, pointNorm } from "./labPresentation.ts";
import React, { useEffect, useMemo, useState } from "react";
import {
  computeLabChartLayout,
  type LabFlagCode, type EpisodeSummary,
  type NumericLabPoint,
} from "@1c-to-1r/shared";

export type { NumericLabPoint };

interface LabDynamicsChartProps {
  parameterName: string;
  unit: string;
  episodes?: EpisodeSummary[];
  points: NumericLabPoint[];
}

function pointColor(flag: LabFlagCode): string {
  if (flag === "unknown") return "#4a6173";
  if (flag === "normal") return "#14634b";
  return "#854500";
}

export function LabDynamicsChart({
  parameterName,
  unit,
  episodes,
  points,
}: LabDynamicsChartProps) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  useEffect(() => {
    setActiveIdx(null);
  }, [parameterName, unit, points.length]);

  const chartModel = useMemo(() => computeLabChartLayout(points), [points]);

  if (!chartModel || points.length === 0) {
    return null;
  }

  const inspected =
    (activeIdx !== null ? chartModel.coords[activeIdx] : undefined) ??
    chartModel.coords[chartModel.coords.length - 1]!;

  const inspectedNorm = pointNorm(inspected.point);
  const axisY = chartModel.padTop + chartModel.plotH;
  const plotRight = chartModel.width - chartModel.padRight;

  return (
    <div className="lab-chart-card">
      <div className="lab-chart-header">
        <div>
          <h3 className="lab-chart-title">
            {parameterName}
            {unit ? <span className="lab-chart-unit"> ({unit})</span> : null}
          </h3>
          <div className="lab-chart-subtitle">
            გაზომვების რაოდენობა: <b>{points.length}</b>
            {inspectedNorm ? (
              <>
                {" · "}ნორმა:{" "}
                <b>
                  {inspectedNorm}
                  {chartModel.normalBand.mode === "stepped" ? " (საფეხურებრივი)" : ""}
                </b>
              </>
            ) : null}
          </div>
        </div>

        {inspected && (
          <div className={`lab-chart-inspect is-${inspected.point.flag}`}>
            <span className="inspect-date">
              {inspected.point.dateFormatted} {inspected.point.timeFormatted}
            </span>
            <strong className="inspect-val">
              {inspected.point.value} {unit}
            </strong>
            {episodes && <span>ისტ. {episodes.find(e => e.id === inspected.point.episodeId)?.number ?? "უცნობია"}</span>}
            {(
              <span className={`lab-flag-badge is-${inspected.point.flag}`}>
                {flagText[inspected.point.flag]}
              </span>
            )}
            <span
              className={`inspect-source-chip ${
                inspected.point.sourceAnalyzer === "ABL90" ? "is-abl90" : ""
              }`}
            >
              {inspected.point.sourceAnalyzer === "ABL90"
                ? "◆ ABL90"
                : inspected.point.sourceLabel || "ლაბორატორია"}
            </span>
          </div>
        )}
      </div>

      <div className="lab-svg-wrap">
        <svg
          viewBox={`0 0 ${chartModel.width} ${chartModel.height}`}
          className="lab-dynamics-svg"
          role="group"
          aria-label={`${parameterName} დინამიკის გრაფიკი`}
        >
          {/* Horizontal gridlines + Y-axis labels */}
          {chartModel.yTicks.map((t, i) => (
            <g key={i}>
              <line
                x1={chartModel.padLeft}
                y1={t.y}
                x2={plotRight}
                y2={t.y}
                stroke="#e2e8f0"
                strokeWidth="1"
              />
              <text
                x={chartModel.padLeft - 8}
                y={t.y + 4}
                textAnchor="end"
                fontSize="11"
                fill="#64748b"
              >
                {t.label}
              </text>
            </g>
          ))}

          {/* Shaded Normal Reference Band (`ნორმის ზოლი`: flat or stepped) */}
          {chartModel.normalBand.mode !== "none" && (
            <g className="lab-normal-band">
              {chartModel.normalBand.rects.map((r, i) => (
                <rect
                  key={i}
                  x={r.x}
                  y={r.yTop}
                  width={r.width}
                  height={Math.max(2, r.yBottom - r.yTop)}
                  fill="#10b981"
                  fillOpacity="0.13"
                />
              ))}
              {chartModel.normalBand.upperPaths.map((d, i) => (
                <path
                  key={`up-${i}`}
                  d={d}
                  fill="none"
                  stroke="#059669"
                  strokeWidth="1.25"
                  strokeDasharray="4 4"
                />
              ))}
              {chartModel.normalBand.lowerPaths.map((d, i) => (
                <path
                  key={`lo-${i}`}
                  d={d}
                  fill="none"
                  stroke="#059669"
                  strokeWidth="1.25"
                  strokeDasharray="4 4"
                />
              ))}
            </g>
          )}

          {/* `> 14 days` Axis Break (`//`) indicators */}
          {chartModel.breaks.map((br, idx) => (
            <g key={`brk-${idx}`} className="lab-axis-break">
              <title>{`დროის წყვეტა: ${br.gapDays} დღე`}</title>
              <line
                x1={br.x - 4}
                y1={chartModel.padTop}
                x2={br.x - 4}
                y2={axisY}
                stroke="#cbd5e1"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <line
                x1={br.x + 4}
                y1={chartModel.padTop}
                x2={br.x + 4}
                y2={axisY}
                stroke="#cbd5e1"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {/* Mask baseline under // */}
              <rect
                x={br.x - 9}
                y={axisY - 5}
                width="18"
                height="10"
                fill="#ffffff"
              />
              <line
                x1={br.x - 6}
                y1={axisY + 5}
                x2={br.x - 1}
                y2={axisY - 5}
                stroke="#475569"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <line
                x1={br.x + 1}
                y1={axisY + 5}
                x2={br.x + 6}
                y2={axisY - 5}
                stroke="#475569"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <text
                x={br.x}
                y={chartModel.height - 14}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill="#64748b"
              >
                //
              </text>
            </g>
          ))}

          {/* Trend lines per continuous time cluster (never crossing `> 14 days` breaks) */}
          {chartModel.clusters.map((cluster, cIdx) => {
            if (cluster.length < 2) return null;
            const ptsAttr = cluster
              .map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
              .join(" ");
            return (
              <polyline
                key={`seg-${cIdx}`}
                fill="none"
                stroke="#0f4c81"
                strokeWidth="2.4"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={ptsAttr}
              />
            );
          })}

          {/* Data points (ABL90 = diamond რომბი, central lab = circle) & X-axis date labels */}
          {chartModel.coords.map((c, i) => {
            const isSelected = inspected?.idx === c.idx;
            const color = pointColor(c.point.flag);
            const isAbl90 = c.point.sourceAnalyzer === "ABL90";
            const sourceText =
              c.point.sourceLabel ||
              (isAbl90 ? "ABL90 (სისხლის გაზები)" : "ლაბორატორია");
            const reference = pointNorm(c.point);
            const tooltipLines = [
              `${c.point.dateFormatted} ${c.point.timeFormatted}`,
              `${parameterName}: ${c.point.value}${unit ? ` ${unit}` : ""}${
                c.point.flagLabelGe ? ` (${c.point.flagLabelGe})` : ""
              }`,
              reference ? `ნორმა: ${reference}` : "",
              `წყარო: ${sourceText}`,
            ]
              .filter(Boolean)
              .join("\n");

            const rDiamond = isSelected ? 7.6 : 6;
            const diamondPoints = `${c.x.toFixed(1)},${(c.y - rDiamond).toFixed(
              1
            )} ${(c.x + rDiamond).toFixed(1)},${c.y.toFixed(1)} ${c.x.toFixed(
              1
            )},${(c.y + rDiamond).toFixed(1)} ${(c.x - rDiamond).toFixed(
              1
            )},${c.y.toFixed(1)}`;

            return (
              <g
                key={`${c.point.documentId}-${i}`}
                className="lab-svg-point-group"
                role="button" tabIndex={0} aria-label={tooltipLines}
                onFocus={() => setActiveIdx(c.idx)}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setActiveIdx(c.idx); }
                }}
                onMouseEnter={() => setActiveIdx(c.idx)}
                onClick={() => setActiveIdx(c.idx)}
              >
                <title>{tooltipLines}</title>
                {/* Larger invisible touch target for tablet rounds */}
                <circle cx={c.x} cy={c.y} r="13" fill="transparent" />
                {isAbl90 ? (
                  <polygon
                    points={diamondPoints}
                    fill={color}
                    stroke="#ffffff"
                    strokeWidth="2"
                  />
                ) : (
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={isSelected ? "6.5" : "5"}
                    fill={color}
                    stroke="#ffffff"
                    strokeWidth="2"
                  />
                )}
                {c.showValueLabel && (
                  <text
                    x={c.x}
                    y={Math.max(13, c.y - 10)}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="700"
                    fill={color}
                  >
                    {c.point.value}
                  </text>
                )}
                {c.showDateLabel && (
                  <text
                    x={c.x}
                    y={chartModel.height - 14}
                    textAnchor="middle"
                    fontSize="10.5"
                    fill="#475569"
                  >
                    {c.point.dateFormatted}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="lab-chart-legend">
        <span className="legend-item">
          <span className="legend-band-swatch" /> ნორმის ზოლი
        </span>
        <span className="legend-item">
          <span className="legend-dot is-normal" /> ნორმა
        </span>
        <span className="legend-item">
          <span className="legend-dot is-high" /> მომატებული ↑
        </span>
        <span className="legend-item">
          <span className="legend-dot is-low" /> დაქვეითებული ↓
        </span>
        <span className="legend-item"><span className="legend-dot is-unknown" /> შეფასება უცნობია</span>
        {chartModel.hasAbl90 && (
          <span className="legend-item">
            <span className="legend-diamond" /> ABL90 (სისხლის გაზები)
          </span>
        )}
        {chartModel.breaks.length > 0 && (
          <span className="legend-item">
            <b>//</b> {">"}14 დღის წყვეტა
          </span>
        )}
      </div>
    </div>
  );
}
