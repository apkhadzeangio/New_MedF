import React, { useEffect, useMemo, useState } from "react";
import {
  KEY_BIOMARKERS,
  formatMatrixCellText,
  formatMatrixCellTooltip,
  groupLabPointsIntoRows,
  resolveDominantCellFlag,
  type PatientLabPoint,
} from "@1c-to-1r/shared";
import { fetchPatientLabs } from "../api/client.ts";
import { LabDynamicsChart } from "./LabDynamicsChart.tsx";

interface LabsTabProps {
  patientId: string;
  episodeId: string | null; // null means "all episodes"
  hasMultipleEpisodes: boolean;
}

export function LabsTab({
  patientId,
  episodeId,
  hasMultipleEpisodes,
}: LabsTabProps) {
  const [crossEpisodeDynamics, setCrossEpisodeDynamics] = useState(false);
  const effectiveEpisode = crossEpisodeDynamics ? null : episodeId;

  const [points, setPoints] = useState<PatientLabPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");

  useEffect(() => {
    setCrossEpisodeDynamics(false);
  }, [patientId]);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);

    fetchPatientLabs(patientId, effectiveEpisode, ctrl.signal)
      .then(res => {
        setPoints(res.points);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(
          err instanceof Error ? err.message : "ანალიზების ჩატვირთვა ვერ მოხერხდა"
        );
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => ctrl.abort();
  }, [patientId, effectiveEpisode]);

  // Build "ანალიზი × თარიღი" matrix (merging synonyms by code+unit, preserving same-minute cells, pinning top 6 rows)
  const { columns, rowGroups } = useMemo(
    () => groupLabPointsIntoRows(points),
    [points]
  );

  // Match available quick-select key clinical biomarkers in exact priority order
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

  // Auto-select top clinical biomarker (კრეატინინი / Hb / PLT / INR / APTT / K+ ...) or parameter with most numeric points
  useEffect(() => {
    if (rowGroups.length === 0) {
      setSelectedRowKey(null);
      return;
    }
    if (
      selectedRowKey &&
      rowGroups.some(
        g => g.rowKey === selectedRowKey && g.numericPoints.length > 0
      )
    ) {
      return;
    }
    if (availablePresets[0]) {
      setSelectedRowKey(availablePresets[0].rowKey);
      return;
    }
    const mostPoints = [...rowGroups]
      .filter(g => g.numericPoints.length > 0)
      .sort((a, b) => b.numericPoints.length - a.numericPoints.length)[0];
    setSelectedRowKey(mostPoints?.rowKey ?? null);
  }, [rowGroups, availablePresets, selectedRowKey]);

  const selectedGroup = useMemo(
    () => rowGroups.find(g => g.rowKey === selectedRowKey) ?? null,
    [rowGroups, selectedRowKey]
  );

  const abnormalCount = useMemo(
    () => rowGroups.filter(g => g.hasPathology).length,
    [rowGroups]
  );

  const filteredRows = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return rowGroups.filter(g => {
      if (onlyAbnormal && !g.hasPathology) return false;
      if (q && !g.parameterName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rowGroups, onlyAbnormal, searchFilter]);

  // Find index of the last pinned row among currently visible rows for the section divider border
  const lastVisiblePinnedIdx = useMemo(() => {
    let last = -1;
    for (let i = 0; i < filteredRows.length; i++) {
      if (filteredRows[i]!.pinnedRank !== null) last = i;
    }
    return last;
  }, [filteredRows]);

  if (loading) {
    return (
      <div className="panel-skeleton">
        <div className="skeleton skeleton-block" />
        <div className="skeleton skeleton-block" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="alert-error" role="alert">
        {error}
      </div>
    );
  }

  if (points.length === 0) {
    return (
      <div className="empty-state-box">
        <p>არჩეულ ისტორიაში ლაბორატორიული ანალიზები არ მოიძებნა.</p>
        {episodeId !== null && hasMultipleEpisodes && !crossEpisodeDynamics && (
          <button
            type="button"
            className="secondary-action-btn"
            onClick={() => setCrossEpisodeDynamics(true)}
          >
            ყველა ისტორიის ანალიზების ჩვენება
          </button>
        )}
      </div>
    );
  }

  // Check if multiple columns share the same calendar date (so we show time sub-label)
  const dayCounts = new Map<string, number>();
  for (const c of columns) {
    dayCounts.set(c.dateFormatted, (dayCounts.get(c.dateFormatted) ?? 0) + 1);
  }

  return (
    <div className="labs-container">
      {/* სწრაფი ბიომარკერების ღილაკები + ფილტრები */}
      <div className="labs-toolbar">
        {availablePresets.length > 0 && (
          <div
            className="biomarker-pills"
            role="toolbar"
            aria-label="ძირითადი მაჩვენებლები"
          >
            <span className="biomarker-label">დინამიკა:</span>
            {availablePresets.map(p => (
              <button
                key={p.rowKey}
                type="button"
                className={`filter-pill ${
                  selectedRowKey === p.rowKey ? "is-active" : ""
                }`}
                onClick={() => setSelectedRowKey(p.rowKey)}
              >
                <span>{p.label}</span>
                <span className="filter-pill-count">{p.count}</span>
              </button>
            ))}
          </div>
        )}

        <div className="labs-filters-right">
          <input
            type="search"
            className="labs-search-input"
            value={searchFilter}
            onChange={e => setSearchFilter(e.target.value)}
            placeholder="მაჩვენებლის გაფილტვრა…"
            aria-label="მაჩვენებლის გაფილტვრა"
          />

          <button
            type="button"
            className={`filter-pill ${onlyAbnormal ? "is-active" : ""}`}
            onClick={() => setOnlyAbnormal(v => !v)}
          >
            <span>მხოლოდ პათოლოგიური</span>
            <span className="filter-pill-count">{abnormalCount}</span>
          </button>

          {episodeId !== null && hasMultipleEpisodes && (
            <label className="labs-scope-toggle">
              <input
                type="checkbox"
                checked={crossEpisodeDynamics}
                onChange={e => setCrossEpisodeDynamics(e.target.checked)}
              />
              <span>ყველა ისტორიიდან</span>
            </label>
          )}
        </div>
      </div>

      {/* §6.2 დინამიკის გრაფიკი ნორმის ზოლით */}
      {selectedGroup && selectedGroup.numericPoints.length > 0 && (
        <LabDynamicsChart
          parameterName={selectedGroup.parameterName}
          unit={selectedGroup.unit}
          normDisplay={selectedGroup.normDisplay}
          points={selectedGroup.numericPoints}
        />
      )}

      {/* §6.2 ცხრილი „ანალიზი × თარიღი“ */}
      <div className="labs-matrix-wrap">
        <table className="labs-matrix-table">
          <thead>
            <tr>
              <th className="sticky-param-col">
                მაჩვენებელი ({filteredRows.length})
              </th>
              <th className="norm-col">ნორმა / ერთ.</th>
              {columns.map(col => (
                <th key={col.colKey} className="date-col">
                  <div>{col.dateFormatted}</div>
                  {(dayCounts.get(col.dateFormatted) ?? 0) > 1 && (
                    <div className="date-col-time">{col.timeFormatted}</div>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((grp, rowIdx) => {
              const isCharted = grp.rowKey === selectedRowKey;
              const canChart = grp.numericPoints.length > 0;
              const isPinned = grp.pinnedRank !== null;
              const isLastPinned =
                isPinned &&
                rowIdx === lastVisiblePinnedIdx &&
                rowIdx < filteredRows.length - 1;

              return (
                <tr
                  key={grp.rowKey}
                  className={[
                    "matrix-row",
                    isPinned ? "is-pinned" : "",
                    isLastPinned ? "is-last-pinned" : "",
                    isCharted ? "is-charted" : "",
                    canChart ? "is-clickable" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => {
                    if (canChart) setSelectedRowKey(grp.rowKey);
                  }}
                  title={
                    canChart
                      ? "დააწკაპეთ დინამიკის გრაფიკზე გამოსატანად"
                      : undefined
                  }
                >
                  <td className="sticky-param-col">
                    <div className="param-name-wrap">
                      {canChart && (
                        <span
                          className={`chart-pin ${isCharted ? "is-on" : ""}`}
                          aria-hidden="true"
                        >
                          📈
                        </span>
                      )}
                      <span className="param-name-text">
                        {grp.parameterName}
                      </span>
                    </div>
                  </td>
                  <td className="norm-col" title={grp.normDisplay || undefined}>
                    <div className="norm-primary">{grp.normDisplay || "—"}</div>
                    {grp.unit && <div className="norm-unit">{grp.unit}</div>}
                  </td>
                  {columns.map(col => {
                    const cells = grp.byColumnKey.get(col.colKey);
                    if (!cells || cells.length === 0) {
                      return (
                        <td key={col.colKey} className="val-cell is-empty">
                          ·
                        </td>
                      );
                    }
                    const dominantFlag = resolveDominantCellFlag(cells);
                    const hasAbl90InCell = cells.some(
                      c => c.sourceAnalyzer === "ABL90"
                    );
                    return (
                      <td
                        key={col.colKey}
                        className={`val-cell is-${dominantFlag}${
                          cells.length > 1 ? " is-multi" : ""
                        }`}
                        title={formatMatrixCellTooltip(cells)}
                      >
                        <span className="val-text">
                          {hasAbl90InCell && (
                            <span
                              className="cell-abl-diamond"
                              aria-hidden="true"
                            >
                              ◆
                            </span>
                          )}
                          {formatMatrixCellText(cells)}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
