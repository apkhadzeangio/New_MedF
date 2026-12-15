import type { WardPatientItem } from "@1c-to-1r/shared";
export {
  DISCHARGE_TODAY_KEY,
  MY_DOCTOR_KEY,
  PINNED_PATIENTS_KEY,
  getTbilisiDayKey,
  loadDischargeMarked,
  loadMyDoctor,
  loadPinnedPatients,
  saveMyDoctor,
  toggleDischargeMarked,
  togglePinnedPatient,
  type StorageLike,
} from "./wardStorage.ts";

export type WardClinicalFilter = "all" | "pre-op" | "post-op" | "discharge";

export interface WardFilterCounts {
  all: number;
  total: number;
  mine: number;
  preOp: number;
  postOp: number;
  discharge: number;
  unassignedDoctorCount: number;
  unknownSurgicalPhaseCount: number;
}

export interface WardSignalBadge {
  tone: "danger" | "attention" | "normal" | "info" | "neutral";
  label: string;
  title: string;
}

export function formatCompactRoom(roomName: string, bedDisplay?: string, isPreOpRoom?: boolean): string {
  if (isPreOpRoom) return "წ/ო";
  const raw = roomName.trim();
  const bed = (bedDisplay ?? "").trim();
  let base = raw || "—";
  const wardMatch = raw.match(/^პალატა\s*[№#]?\s*(.+)$/i);
  const blockMatch = raw.match(/^ბლოკი\s*[№#]?\s*(.+)$/i);
  if (wardMatch) base = `პ.${wardMatch[1].trim()}`;
  else if (blockMatch) base = `ბლ. ${blockMatch[1].trim()}`;
  return bed ? `${base}·${bed}` : base;
}

export function extractWardDoctors(patients: WardPatientItem[]): string[] {
  const set = new Set<string>();
  for (const p of patients) {
    const doc = p.attendingDoctorName?.trim();
    if (doc) set.add(doc);
  }
  return [...set].sort((a, b) => a.localeCompare(b, "ka"));
}

export function isPatientMine(p: WardPatientItem, pinnedIds: ReadonlySet<string>, selectedDoctor: string): boolean {
  if (pinnedIds.has(p.patientId)) return true;
  const doc = selectedDoctor.trim().toLowerCase();
  return Boolean(doc && (p.attendingDoctorName ?? "").trim().toLowerCase() === doc);
}

export function isPatientDischargeToday(p: WardPatientItem, dischargeIds: ReadonlySet<string>): boolean {
  return Boolean(p.hasDischargePrepDoc) || dischargeIds.has(p.patientId);
}

export function matchesClinicalFilter(
  p: WardPatientItem,
  filter: WardClinicalFilter,
  dischargeIds: ReadonlySet<string>
): boolean {
  if (filter === "all") return true;
  if (filter === "pre-op") return Boolean(p.hasPreOpSignal ?? p.isPreOpRoom);
  if (filter === "post-op") return p.postOpDays != null || p.surgicalPhase === "post-op";
  return isPatientDischargeToday(p, dischargeIds);
}

export function computeWardFilterCounts(
  patients: WardPatientItem[],
  opts: { pinnedIds: ReadonlySet<string>; selectedDoctor: string; dischargeIds: ReadonlySet<string>; onlyMine?: boolean }
): WardFilterCounts {
  const mineList = patients.filter(p => isPatientMine(p, opts.pinnedIds, opts.selectedDoctor));
  const base = opts.onlyMine ? mineList : patients;
  let preOp = 0;
  let postOp = 0;
  let discharge = 0;
  let unassignedDoctorCount = 0;
  let unknownSurgicalPhaseCount = 0;

  for (const p of patients) {
    if (!p.attendingDoctorName?.trim()) unassignedDoctorCount++;
  }
  for (const p of base) {
    if (matchesClinicalFilter(p, "pre-op", opts.dischargeIds)) preOp++;
    if (matchesClinicalFilter(p, "post-op", opts.dischargeIds)) postOp++;
    if (isPatientDischargeToday(p, opts.dischargeIds)) discharge++;
    if ((p.surgicalPhase ?? "unknown") === "unknown") unknownSurgicalPhaseCount++;
  }
  return { all: base.length, total: patients.length, mine: mineList.length, preOp, postOp, discharge, unassignedDoctorCount, unknownSurgicalPhaseCount };
}

function shortDayMonth(dateFormatted: string): string {
  const m = dateFormatted.match(/^(\d{2}\.\d{2})/);
  return m ? m[1] : dateFormatted;
}

export function formatLabSignal(p: WardPatientItem, snapshotLabel?: string): WardSignalBadge {
  const s = p.labSummary;
  if (!s) {
    return {
      tone: "neutral",
      label: snapshotLabel || "ანალიზები ›",
      title: snapshotLabel ? `ბოლო ნანახი: ${snapshotLabel}` : "ანალიზების ნახვა",
    };
  }
  const stamp = s.isToday ? s.latestTimeFormatted : shortDayMonth(s.latestDateFormatted);
  const fullStamp = [s.latestDateFormatted, s.latestTimeFormatted].filter(Boolean).join(" ");
  if (s.status === "abnormal") {
    const first = s.topDeviations[0];
    const arrow = first ? (first.flag === "high" ? " ↑" : first.flag === "low" ? " ↓" : " !") : "";
    const extraCount = Math.max(0, s.abnormalCount - 1);
    const hasAbl90Cue = Boolean(s.hasAbl90 || first?.sourceAnalyzer === "ABL90");
    const baseLabel = first
      ? `▲ ${first.code || first.parameterName} ${first.value}${arrow}${extraCount > 0 ? ` · +${extraCount}` : ""}`
      : `⚠ ${s.abnormalCount} გადახრა`;
    const label = hasAbl90Cue ? `◆ ${baseLabel}` : baseLabel;
    const devLines = s.topDeviations.map(d => [
      `${d.parameterName}: ${d.value}${d.unit ? ` ${d.unit}` : ""}${d.flag === "high" ? " ↑" : d.flag === "low" ? " ↓" : " !"}`,
      d.normText ? `ნორმა ${d.normText}` : "",
      `${d.dateFormatted} ${d.timeFormatted}`.trim(),
      d.sourceAnalyzer || "",
    ].filter(Boolean).join(" · "));
    const notes = [
      ...devLines,
      hasAbl90Cue && !devLines.some(line => line.includes("ABL90")) ? "◆ ABL90 (აირების ანალიზატორი)" : "",
      s.unknownCount > 0 ? `უცნობი შეფასებით: ${s.unknownCount}` : "",
      s.hasUnverifiedDocs ? "შეიცავს გადაუმოწმებელ/არასრულ პასუხს" : "",
    ].filter(Boolean);
    return {
      tone: "attention",
      label,
      title: notes.join("\n") || `გადახრა: ${s.abnormalCount}${fullStamp ? ` · ${fullStamp}` : ""}`,
    };
  }
  if (s.status === "unknown") {
    const baseTitle = s.hasUnverifiedDocs
      ? "ანალიზის სტატუსი გადაუმოწმებელია (არასრული ან ჩაუტვირთავი პასუხი)"
      : "შეფასება უცნობია (ნორმა არ არის მითითებული)";
    return {
      tone: "neutral",
      label: stamp ? `? უცნობი · ${stamp}` : "? უცნობი",
      title: `${baseTitle}${fullStamp ? ` · ${fullStamp}` : ""}`,
    };
  }
  if (s.status === "normal") {
    return {
      tone: "normal",
      label: stamp ? `✓ ნორმა · ${stamp}` : "✓ ნორმა",
      title: `ბოლო 24 სთ-ის ანალიზებში გადახრა არ ფიქსირდება${fullStamp ? ` · ${fullStamp}` : ""}${s.hasAbl90 ? " · ABL90" : ""}`,
    };
  }
  return { tone: "neutral", label: "—", title: "ანალიზები არ მოიძებნა" };
}

export function formatDocSignal(p: WardPatientItem, snapshotLabel?: string): WardSignalBadge {
  const d = p.docSummary;
  if (!d) {
    return {
      tone: "neutral",
      label: snapshotLabel || "ჩანაწერები ›",
      title: snapshotLabel ? `ბოლო ნანახი: ${snapshotLabel}` : "ჩანაწერების ნახვა",
    };
  }
  const isDraft = Boolean(d.latestDocId && !d.latestPosted);
  const fullMeta = [
    d.latestTemplateName, d.latestCategory, d.latestAuthorName,
    [d.latestDateFormatted, d.latestTimeFormatted].filter(Boolean).join(" "),
    isDraft ? "დრაფტი (გაუტარებელი)" : "",
  ].filter(Boolean).join(" · ");

  if (d.new24hCount > 0) {
    const base = d.new24hCount === 1 && d.todayCount >= 1 && d.latestTimeFormatted
      ? `● დღეს ${d.latestTimeFormatted}`
      : `● +${d.new24hCount} ახალი`;
    return { tone: isDraft ? "attention" : "info", label: isDraft ? `${base} · დრაფტი` : base, title: fullMeta || "ახალი ჩანაწერი ბოლო 24 საათში" };
  }
  if (d.latestDateFormatted) {
    const ddmm = shortDayMonth(d.latestDateFormatted);
    const shortTmpl = d.latestTemplateName ? d.latestTemplateName.slice(0, 16) : "";
    return { tone: isDraft ? "attention" : "neutral", label: shortTmpl ? `${ddmm} · ${shortTmpl}` : ddmm, title: fullMeta || d.latestDateFormatted };
  }
  return { tone: "neutral", label: snapshotLabel || "—", title: "ჩანაწერები არ მოიძებნა" };
}

export function moveWardSelection(keys: string[], currentKey: string | null, dir: 1 | -1): string | null {
  if (!keys.length) return null;
  if (!currentKey) return dir === 1 ? keys[0] : keys[keys.length - 1];
  const idx = keys.indexOf(currentKey);
  if (idx === -1) return dir === 1 ? keys[0] : keys[keys.length - 1];
  return keys[Math.max(0, Math.min(keys.length - 1, idx + dir))];
}
