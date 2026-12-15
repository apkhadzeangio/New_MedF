import { useEffect, useState } from "react";
import type { DocumentCategoryGe } from "@1c-to-1r/shared";

const DOC_CATEGORIES: DocumentCategoryGe[] = [
  "ექიმის ჩანაწერი", "კვლევა", "ოპერაცია და ანესთეზია", "კონსულტაცია", "ეპიკრიზი და გაწერა",
];

const WARD_SKELETON_WIDTHS = [
  { name: "74%", diag: "88%" }, { name: "62%", diag: "76%" }, { name: "82%", diag: "64%" },
  { name: "68%", diag: "92%" }, { name: "78%", diag: "70%" }, { name: "58%", diag: "84%" },
  { name: "72%", diag: "68%" },
];

interface SlowLoadingHintProps {
  label?: string;
  onRetry?: () => void;
  slowMs?: number;
  retryMs?: number;
}

export function SlowLoadingHint({ label, onRetry, slowMs = 3500, retryMs = 10000 }: SlowLoadingHintProps) {
  const [stage, setStage] = useState<0 | 1 | 2>(0);
  useEffect(() => {
    const t1 = window.setTimeout(() => setStage(1), slowMs);
    const t2 = window.setTimeout(() => setStage(2), retryMs);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [slowMs, retryMs]);

  if (stage === 0) return null;
  const text = label
    ? `${label} — 1C-დან პასუხს ჩვეულებრივზე მეტი დრო სჭირდება…`
    : "1C-დან პასუხს ჩვეულებრივზე მეტი დრო სჭირდება…";
  return (
    <div className="slow-loading-hint" role="status" aria-live="polite">
      <span>{text}</span>
      {stage === 2 && onRetry && (
        <button type="button" className="secondary-action-btn" onClick={onRetry}>↻ ხელახლა ცდა</button>
      )}
    </div>
  );
}

export function WardTableSkeleton({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="ward-skeleton-table" aria-busy="true">
      <span className="sr-only-status" role="status">განყოფილების სია იტვირთება…</span>
      <table className="ward-table" aria-hidden="true">
        <thead>
          <tr>
            <th className="ward-col-room">პალატა</th>
            <th className="ward-col-name">პაციენტი</th>
            <th className="ward-col-adm">შემოსვლა</th>
            <th className="ward-col-diag">ძირითადი დიაგნოზი</th>
            <th className="ward-col-lab">ანალიზები</th>
            <th className="ward-col-doc">დოკუმენტები</th>
          </tr>
        </thead>
        <tbody>
          {WARD_SKELETON_WIDTHS.map((w, i) => (
            <tr key={i}>
              <td><span className="sk-bar" style={{ width: "44px", height: "22px" }} /></td>
              <td><span className="sk-bar" style={{ width: w.name }} /><span className="sk-bar sk-bar-sm" style={{ width: "48%" }} /></td>
              <td><span className="sk-bar" style={{ width: "78%" }} /><span className="sk-bar sk-bar-sm" style={{ width: "54%" }} /></td>
              <td><span className="sk-bar" style={{ width: w.diag }} /></td>
              <td><span className="sk-bar" style={{ width: "70%" }} /></td>
              <td><span className="sk-bar" style={{ width: "70%" }} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <SlowLoadingHint label="განყოფილების სია" onRetry={onRetry} />
    </div>
  );
}

export function OverviewLabsSkeleton({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="panel-table-skeleton" aria-busy="true">
      <span className="sr-only-status" role="status">ანალიზები იტვირთება…</span>
      {["68%", "54%", "76%", "60%", "70%"].map((w, i) => (
        <div className="panel-skeleton-row" key={i} aria-hidden="true">
          <span className="sk-bar" style={{ width: w }} />
          <span className="sk-bar" style={{ width: "60%" }} />
          <span className="sk-bar" style={{ width: "72%" }} />
        </div>
      ))}
      <SlowLoadingHint label="ანალიზები" onRetry={onRetry} />
    </div>
  );
}

export function OverviewDocsSkeleton({ dischargeOnly, onRetry }: { dischargeOnly?: boolean; onRetry?: () => void }) {
  const list = dischargeOnly ? DOC_CATEGORIES.filter(c => c === "ეპიკრიზი და გაწერა") : DOC_CATEGORIES;
  return (
    <div className="recent-docs" aria-busy="true">
      <span className="sr-only-status" role="status">დოკუმენტები იტვირთება…</span>
      {list.map((category, i) => (
        <div className="recent-doc" key={category}>
          <div className="recent-meta">
            <strong>{category}</strong>
            <span className="sk-bar" style={{ width: "92px", height: "11px" }} aria-hidden="true" />
          </div>
          <span className="sk-bar" style={{ width: `${66 + (i % 3) * 10}%`, marginTop: "8px" }} aria-hidden="true" />
        </div>
      ))}
      <SlowLoadingHint label="დოკუმენტები" onRetry={onRetry} />
    </div>
  );
}

export function LabsTabSkeleton({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="panel-table-skeleton" aria-busy="true">
      <div className="lab-stamp" role="status">სრული ლაბორატორიული ისტორია იტვირთება…</div>
      {["72%", "58%", "80%", "64%", "74%", "52%", "68%", "62%"].map((w, i) => (
        <div className="panel-skeleton-row" key={i} aria-hidden="true">
          <span className="sk-bar" style={{ width: w }} />
          <span className="sk-bar" style={{ width: "55%" }} />
          <span className="sk-bar" style={{ width: "75%" }} />
        </div>
      ))}
      <SlowLoadingHint label="ანალიზები" onRetry={onRetry} />
    </div>
  );
}

export function DocumentsTabSkeleton({ compact, onRetry }: { compact?: boolean; onRetry?: () => void }) {
  const widths = compact ? ["86%", "74%", "90%", "68%", "80%"] : ["52%", "64%", "48%", "58%", "70%", "44%", "60%"];
  return (
    <div className="panel-table-skeleton" aria-busy="true">
      <div className="lab-stamp" role="status">დოკუმენტების სია იტვირთება…</div>
      {widths.map((w, i) => (
        <div className="recent-doc" key={i} aria-hidden="true" style={{ margin: 0 }}>
          <span className="sk-bar" style={{ width: w }} />
          <span className="sk-bar sk-bar-sm" style={{ width: "38%" }} />
        </div>
      ))}
      <SlowLoadingHint label="დოკუმენტები" onRetry={onRetry} />
    </div>
  );
}
