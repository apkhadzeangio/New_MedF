import assert from "node:assert/strict";
import test from "node:test";
import type { WardPatientItem } from "@1c-to-1r/shared";
import { clearLocalPatientData } from "../src/api/client.ts";
import {
  DISCHARGE_TODAY_KEY,
  MY_DOCTOR_KEY,
  PINNED_PATIENTS_KEY,
  computeWardFilterCounts,
  extractWardDoctors,
  formatCompactRoom,
  formatDocSignal,
  formatLabSignal,
  getTbilisiDayKey,
  isPatientDischargeToday,
  isPatientMine,
  loadDischargeMarked,
  loadMyDoctor,
  loadPinnedPatients,
  matchesClinicalFilter,
  moveWardSelection,
  saveMyDoctor,
  toggleDischargeMarked,
  togglePinnedPatient,
} from "../src/components/wardFilters.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    data,
  };
}

function makePatient(overrides: Partial<WardPatientItem> = {}): WardPatientItem {
  return {
    patientId: "11111111-2222-3333-4444-555555555555",
    fullName: "პაციენტი სატესტო ერთი",
    ageYears: 62,
    sex: "მ",
    episodeId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    episodeNumber: "1001",
    roomName: "პალატა 02",
    roomSortOrder: 2,
    isPreOpRoom: false,
    admissionDate: "2026-12-10T09:00:00",
    admissionDateFormatted: "10.12.2026",
    bedDays: 5,
    primaryDiagnosis: "სატესტო დიაგნოზი",
    movementDate: "2026-12-10T09:00:00",
    movementType: "Поступление",
    movementTypeGe: "შემოსვლა",
    ...overrides,
  };
}

test("formatCompactRoom abbreviates rooms, beds, blocks, and pre-op cleanly", () => {
  assert.equal(formatCompactRoom("პალატა 02", "3", false), "პ.02·3");
  assert.equal(formatCompactRoom("პალატა 12", undefined, false), "პ.12");
  assert.equal(formatCompactRoom("ბლოკი 1", undefined, false), "ბლ. 1");
  assert.equal(formatCompactRoom("ბლოკი 2", "1", false), "ბლ. 2·1");
  assert.equal(formatCompactRoom("წინასაოპერაციო კვლევები", undefined, true), "წ/ო");
});

test("formatLabSignal formats abnormal, unknown (never green normal!), normal, none, and legacy fallback", () => {
  const abnormal = makePatient({
    labSummary: {
      status: "abnormal", latestDate: "2026-12-15T08:10:00", latestDateFormatted: "15.12.2026",
      latestTimeFormatted: "08:10", isToday: true, abnormalCount: 3, unknownCount: 1, totalCount: 12,
      hasUnverifiedDocs: true, hasAbl90: true,
      topDeviations: [{
        parameterName: "Creatinine", code: "CREA", value: "184", unit: "µmol/L", flag: "high",
        normText: "62-106", date: "2026-12-15T08:10:00", dateFormatted: "15.12.2026", timeFormatted: "08:10",
        sourceAnalyzer: "ABL90",
      }],
    },
  });
  const abSig = formatLabSignal(abnormal);
  assert.equal(abSig.tone, "attention");
  assert.equal(abSig.label, "◆ ▲ CREA 184 ↑ · +2");
  assert.match(abSig.title, /Creatinine: 184 µmol\/L ↑/);
  assert.match(abSig.title, /ABL90/);
  assert.match(abSig.title, /შეიცავს გადაუმოწმებელ\/არასრულ პასუხს/);

  const unknown = makePatient({
    labSummary: {
      status: "unknown", latestDate: "2026-12-15T09:05:00", latestDateFormatted: "15.12.2026",
      latestTimeFormatted: "09:05", isToday: true, abnormalCount: 0, unknownCount: 4, totalCount: 4,
      hasUnverifiedDocs: false, hasAbl90: false, topDeviations: [],
    },
  });
  const unkSig = formatLabSignal(unknown);
  assert.equal(unkSig.tone, "neutral");
  assert.equal(unkSig.label, "? უცნობი · 09:05");
  assert.ok(!unkSig.label.includes("ნორმა"), "unknown labs must NEVER be labeled normal");
  assert.match(unkSig.title, /შეფასება უცნობია \(ნორმა არ არის მითითებული\)/);

  const unknownUnverified = makePatient({
    labSummary: {
      status: "unknown", latestDate: "2026-12-15T09:05:00", latestDateFormatted: "15.12.2026",
      latestTimeFormatted: "09:05", isToday: true, abnormalCount: 0, unknownCount: 0, totalCount: 0,
      hasUnverifiedDocs: true, hasAbl90: false, topDeviations: [],
    },
  });
  assert.match(
    formatLabSignal(unknownUnverified).title,
    /ანალიზის სტატუსი გადაუმოწმებელია \(არასრული ან ჩაუტვირთავი პასუხი\)/
  );

  const normal = makePatient({
    labSummary: {
      status: "normal", latestDate: "2026-12-14T11:20:00", latestDateFormatted: "14.12.2026",
      latestTimeFormatted: "11:20", isToday: false, abnormalCount: 0, unknownCount: 0, totalCount: 10,
      hasUnverifiedDocs: false, hasAbl90: false, topDeviations: [],
    },
  });
  const normSig = formatLabSignal(normal);
  assert.equal(normSig.tone, "normal");
  assert.equal(normSig.label, "✓ ნორმა · 14.12");
  assert.match(normSig.title, /ბოლო 24 სთ-ის ანალიზებში გადახრა არ ფიქსირდება/);

  const none = makePatient({
    labSummary: {
      status: "none", latestDate: null, latestDateFormatted: "", latestTimeFormatted: "",
      isToday: false, abnormalCount: 0, unknownCount: 0, totalCount: 0,
      hasUnverifiedDocs: false, hasAbl90: false, topDeviations: [],
    },
  });
  assert.equal(formatLabSignal(none).label, "—");
  assert.equal(formatLabSignal(makePatient()).label, "ანალიზები ›");
});

test("formatDocSignal shows new 24h docs, draft indicators, older docs, and fallback", () => {
  const newOneToday = makePatient({
    docSummary: {
      new24hCount: 1, todayCount: 1, latestDocId: "doc-1", latestTemplateName: "დღიური ჩანაწერი",
      latestCategory: "ექიმის ჩანაწერი", latestDate: "2026-12-15T09:30:00", latestDateFormatted: "15.12.2026",
      latestTimeFormatted: "09:30", latestAuthorName: "ექიმი ა.", latestPosted: true,
    },
  });
  const s1 = formatDocSignal(newOneToday);
  assert.equal(s1.tone, "info");
  assert.equal(s1.label, "● დღეს 09:30");

  const draftNew = makePatient({
    docSummary: {
      new24hCount: 3, todayCount: 2, latestDocId: "doc-2", latestTemplateName: "კონსულტაცია",
      latestCategory: "კონსულტაცია", latestDate: "2026-12-15T10:15:00", latestDateFormatted: "15.12.2026",
      latestTimeFormatted: "10:15", latestAuthorName: "ექიმი ბ.", latestPosted: false,
    },
  });
  const s2 = formatDocSignal(draftNew);
  assert.equal(s2.tone, "attention");
  assert.equal(s2.label, "● +3 ახალი · დრაფტი");
  assert.match(s2.title, /დრაფტი/);

  const older = makePatient({
    docSummary: {
      new24hCount: 0, todayCount: 0, latestDocId: "doc-3", latestTemplateName: "შემოსვლის ჩანაწერი",
      latestCategory: "ექიმის ჩანაწერი", latestDate: "2026-12-12T14:00:00", latestDateFormatted: "12.12.2026",
      latestTimeFormatted: "14:00", latestAuthorName: "ექიმი გ.", latestPosted: true,
    },
  });
  assert.equal(formatDocSignal(older).tone, "neutral");
  assert.match(formatDocSignal(older).label, /^12\.12 · /);
});

test("clinical filters compose onlyMine + staged pre-op/post-op + discharge and track unknown/unassigned counts", () => {
  const pStaged = makePatient({
    patientId: "p-1", attendingDoctorName: "ექიმი ალფა", surgicalPhase: "post-op",
    postOpDays: 2, hasPreOpSignal: true, hasDischargePrepDoc: false,
  });
  const pDischarge1c = makePatient({
    patientId: "p-2", attendingDoctorName: "ექიმი ბეტა", surgicalPhase: "post-op",
    postOpDays: 5, hasDischargePrepDoc: true,
  });
  const pUnknownUnassigned = makePatient({
    patientId: "p-3", attendingDoctorName: "", surgicalPhase: "unknown",
  });
  const patients = [pStaged, pDischarge1c, pUnknownUnassigned];
  assert.deepEqual(extractWardDoctors(patients), ["ექიმი ალფა", "ექიმი ბეტა"]);

  const pinned = new Set(["p-3"]);
  const dischargeMarked = new Set(["p-3"]);
  assert.equal(isPatientMine(pStaged, pinned, "ექიმი ალფა"), true);
  assert.equal(isPatientMine(pUnknownUnassigned, pinned, "ექიმი ალფა"), true);
  assert.equal(isPatientMine(pDischarge1c, pinned, "ექიმი ალფა"), false);

  // Staged 2nd-op patient matches BOTH pre-op and post-op
  assert.equal(matchesClinicalFilter(pStaged, "pre-op", dischargeMarked), true);
  assert.equal(matchesClinicalFilter(pStaged, "post-op", dischargeMarked), true);
  assert.equal(isPatientDischargeToday(pDischarge1c, dischargeMarked), true);
  assert.equal(isPatientDischargeToday(pUnknownUnassigned, dischargeMarked), true);

  const counts = computeWardFilterCounts(patients, {
    pinnedIds: pinned, selectedDoctor: "ექიმი ალფა", dischargeIds: dischargeMarked, onlyMine: true,
  });
  assert.equal(counts.mine, 2);
  assert.equal(counts.all, 2);
  assert.equal(counts.preOp, 1);
  assert.equal(counts.postOp, 1);
  assert.equal(counts.discharge, 1);
  assert.equal(counts.unassignedDoctorCount, 1);
  assert.equal(counts.unknownSurgicalPhaseCount, 1);
});

test("1c-1r: persistence prunes >90d pins, resets discharge on Tbilisi midnight, stores zero PII, and clears on sign-out", () => {
  const s = memoryStorage();
  const day1 = new Date("2026-12-15T19:30:00Z"); // 23:30 Tbilisi (2026-12-15)
  const day2 = new Date("2026-12-15T20:30:00Z"); // 00:30 Tbilisi (2026-12-16!)
  assert.equal(getTbilisiDayKey(day1), "2026-12-15");
  assert.equal(getTbilisiDayKey(day2), "2026-12-16");

  saveMyDoctor("ექიმი ალფა", s);
  assert.equal(loadMyDoctor(s), "ექიმი ალფა");

  // Seed 95-day-old pin + fresh pin
  const oldTs = day1.getTime() - 95 * 86_400_000;
  s.setItem(PINNED_PATIENTS_KEY, JSON.stringify([{ patientId: "old-guid", pinnedAt: oldTs }]));
  const afterToggle = togglePinnedPatient("fresh-guid", s, day1);
  assert.deepEqual([...afterToggle], ["fresh-guid"]);
  assert.deepEqual([...loadPinnedPatients(s, day1)], ["fresh-guid"]);

  // Discharge today auto-resets on Tbilisi day boundary
  const marked = toggleDischargeMarked("fresh-guid", s, day1);
  assert.deepEqual([...marked], ["fresh-guid"]);
  assert.deepEqual([...loadDischargeMarked(s, day1)], ["fresh-guid"]);
  assert.deepEqual([...loadDischargeMarked(s, day2)], []);
  assert.equal(s.getItem(DISCHARGE_TODAY_KEY), null);

  // Re-add discharge so all 3 keys exist, verify 1c-1r: prefix & zero patient names
  toggleDischargeMarked("fresh-guid", s, day2);
  for (const key of [MY_DOCTOR_KEY, PINNED_PATIENTS_KEY, DISCHARGE_TODAY_KEY]) {
    assert.ok(key.startsWith("1c-1r:"), `Key must start with 1c-1r: (${key})`);
    assert.ok(s.data.has(key));
  }
  assert.ok(!JSON.stringify([...s.data.entries()]).includes("პაციენტი სატესტო"));

  // Sign-out clears all 3 keys cleanly
  s.setItem("unrelated-site-pref", "keep");
  clearLocalPatientData(s);
  assert.deepEqual([...s.data.keys()], ["unrelated-site-pref"]);
});

test("moveWardSelection clamps at top/bottom and tracks wardKey across list refreshes", () => {
  const keys = ["p1:e1", "p2:e2", "p3:e3"];
  assert.equal(moveWardSelection(keys, null, 1), "p1:e1");
  assert.equal(moveWardSelection(keys, null, -1), "p3:e3");
  assert.equal(moveWardSelection(keys, "p1:e1", -1), "p1:e1");
  assert.equal(moveWardSelection(keys, "p1:e1", 1), "p2:e2");
  assert.equal(moveWardSelection(keys, "p3:e3", 1), "p3:e3");
  // List updates removing p2 -> selection recovers cleanly without crashing
  assert.equal(moveWardSelection(["p1:e1", "p3:e3"], "p2:e2", 1), "p1:e1");
  assert.equal(moveWardSelection([], "p1:e1", 1), null);
});
