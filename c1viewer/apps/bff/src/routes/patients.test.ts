import test from "node:test";
import assert from "node:assert/strict";
import { selectDefaultEpisodeId, selectPrimaryCardBadge } from "./patients.ts";
import type { EpisodeSummary, PatientCardBadge } from "@1c-to-1r/shared";

function makeEpisode(overrides: Partial<EpisodeSummary>): EpisodeSummary {
  return {
    id: "ep-1",
    number: "100/26",
    type: "სტაციონარი",
    isStationary: true,
    isOpen: false,
    status: "დახურული",
    openedDate: "2026-01-01T10:00:00",
    openedDateFormatted: "01.01.2026",
    closedDate: "2026-01-05T12:00:00",
    closedDateFormatted: "05.01.2026",
    admissionDate: "2026-01-01T10:00:00",
    admissionDateFormatted: "01.01.2026",
    dischargeDate: "2026-01-05T12:00:00",
    dischargeDateFormatted: "05.01.2026",
    bedDays: 4,
    outcome: "",
    clinicalDiagnosis: "",
    latestDocumentDate: null,
    ...overrides,
  };
}

test("selectDefaultEpisodeId picks episode with latest document (e.g. 1382/26 over unclosed ambulatory A 9710/25)", () => {
  const episodes: EpisodeSummary[] = [
    makeEpisode({
      id: "amb-9710",
      number: "A 9710/25",
      type: "ამბულატორია",
      isStationary: false,
      isOpen: true,
      status: "ღია",
      openedDate: "2025-11-11T12:29:27",
      closedDate: null,
      admissionDate: null,
      dischargeDate: null,
      latestDocumentDate: "2026-05-04T12:37:16",
    }),
    makeEpisode({
      id: "stat-1382",
      number: "1382/26",
      type: "სტაციონარი",
      isStationary: true,
      isOpen: false,
      status: "დახურული",
      openedDate: "2026-04-20T14:36:27",
      admissionDate: "2026-04-20T14:35:00",
      dischargeDate: "2026-05-21T13:00:40",
      latestDocumentDate: "2026-06-04T16:28:06",
    }),
  ];

  assert.equal(selectDefaultEpisodeId(episodes), "stat-1382");
});

test("selectDefaultEpisodeId falls back to latest stationary episode when no documents exist, and selectPrimaryCardBadge ignores old unclosed ambulatory cards", () => {
  const episodesNoDocs: EpisodeSummary[] = [
    makeEpisode({
      id: "amb-old",
      number: "A 9710/25",
      type: "ამბულატორია",
      isStationary: false,
      isOpen: true,
      openedDate: "2025-11-11T12:29:27",
      admissionDate: null,
      dischargeDate: null,
      closedDate: null,
    }),
    makeEpisode({
      id: "stat-new",
      number: "1382/26",
      type: "სტაციონარი",
      isStationary: true,
      isOpen: false,
      openedDate: "2026-04-20T14:36:27",
      admissionDate: "2026-04-20T14:35:00",
      dischargeDate: "2026-05-21T13:00:40",
    }),
  ];

  assert.equal(selectDefaultEpisodeId(episodesNoDocs), "stat-new");

  // Cached cards arrive sorted newest openedDate first
  const cards: PatientCardBadge[] = [
    {
      id: "stat-new",
      number: "1382/26",
      type: "სტაციონარი",
      isStationary: true,
      isOpen: false,
      openedDate: "2026-04-20T14:36:27",
    },
    {
      id: "amb-old",
      number: "A 9710/25",
      type: "ამბულატორია",
      isStationary: false,
      isOpen: true,
      openedDate: "2025-11-11T12:29:27",
    },
  ];
  assert.equal(selectPrimaryCardBadge(cards)?.id, "stat-new");
});
