import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_GUID, LAB_SYSTEM_USER_ID } from "@1c-to-1r/shared";
import { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import { ODataClient } from "../odata/odataClient.ts";
import { AttendingDoctorCache, LabDocSummaryCache } from "./wardEnrichment.ts";
import {
  buildWardCardSignals,
  buildWardLabSummary,
  emptyWardLabSummary,
  isWardLabDocRow,
  selectEpisodeRecentLabDocs,
  type RawWardEnrichedDocRow,
} from "./wardSignals.ts";
import { guid } from "./performanceHarness.ts";

const TPL_ABL90 = guid("22000000", 1);
const TPL_CBC = guid("22000000", 2);
const TPL_REFERRAL = guid("22000000", 3);
const TPL_NOTE = guid("22000000", 4);
const NURSE_ID = guid("52000000", 1);
const P_K = guid("34000000", 1);
const P_HGB = guid("34000000", 2);
const U_MMOL = guid("35000000", 1);
const U_GDL = guid("35000000", 2);

const templatesById = new Map<string, string>([
  [TPL_ABL90, "ელექტროლიტები - Electrolytes (ABL90 Flex)"],
  [TPL_CBC, "სისხლის საერთო ანალიზი ლეიკოციტების დიფერენცირების გარეშე (CBC)"],
  [TPL_REFERRAL, "ჰისტომორფოლოგიური მიმართვა"],
  [TPL_NOTE, "პაციენტი გასინჯვის ფურცელი (დღიური)"],
]);
const labParamsById = new Map<string, string>([
  [P_K, "კალიუმი (K+)"],
  [P_HGB, "ჰემოგლობინი (HGB)"],
]);
const unitsById = new Map<string, string>([
  [U_MMOL, "mmol/L"],
  [U_GDL, "g/dL"],
]);
const usersById = new Map<string, string>([[NURSE_ID, "ექთანი ტესტი"]]);
const templateCategories = new TemplateCategoryRegistry();

test("M4: non-LIS manual ABL90 lab doc is included in ward lab summary (preventing false normal) and excluded from docSummary; lab referral is not treated as lab result", () => {
  const now = new Date("2026-12-15T08:00:00Z"); // 12:00 Tbilisi
  const lisCbc: RawWardEnrichedDocRow = {
    Ref_Key: guid("67000000", 1),
    Date: "2026-12-15T09:00:00",
    Posted: true,
    МедицинскаяКарта_Key: guid("11300000", 1),
    ШаблонМедицинскогоДокумента_Key: TPL_CBC,
    CDAДокумент_Key: EMPTY_GUID,
    бит_Автор_Key: LAB_SYSTEM_USER_ID,
    Ответственный_Key: LAB_SYSTEM_USER_ID,
  };
  const manualAbl90: RawWardEnrichedDocRow = {
    Ref_Key: guid("67000000", 2),
    Date: "2026-12-15T09:30:00",
    Posted: true,
    МедицинскаяКарта_Key: guid("11300000", 1),
    ШаблонМедицинскогоДокумента_Key: TPL_ABL90,
    CDAДокумент_Key: EMPTY_GUID,
    бит_Автор_Key: NURSE_ID,
    Ответственный_Key: NURSE_ID,
  };
  const referral: RawWardEnrichedDocRow = {
    Ref_Key: guid("67000000", 3),
    Date: "2026-12-15T10:00:00",
    Posted: true,
    МедицинскаяКарта_Key: guid("11300000", 1),
    ШаблонМедицинскогоДокумента_Key: TPL_REFERRAL,
    CDAДокумент_Key: EMPTY_GUID,
    бит_Автор_Key: NURSE_ID,
    Ответственный_Key: NURSE_ID,
  };

  assert.equal(isWardLabDocRow(manualAbl90, templatesById, templateCategories), true);
  assert.equal(isWardLabDocRow(referral, templatesById, templateCategories), false);

  const picked = selectEpisodeRecentLabDocs([lisCbc, manualAbl90, referral], templatesById, templateCategories);
  assert.deepEqual(
    picked.recentDocs.map(d => d.Ref_Key),
    [manualAbl90.Ref_Key, lisCbc.Ref_Key],
    "Manual non-LIS ABL90 doc must be picked up alongside LIS CBC, excluding referral"
  );

  const labSummary = buildWardLabSummary({
    episodeId: "ep-1",
    truncated: false,
    hadFetchFailure: false,
    labParamsById,
    unitsById,
    templatesById,
    nomenclatureById: new Map(),
    now,
    labDocs: [
      {
        meta: lisCbc,
        doc: {
          Ref_Key: lisCbc.Ref_Key,
          ШаблонМедицинскогоДокумента_Key: TPL_CBC,
          ПоказателиЗдоровья: [
            { LineNumber: 1, Показатель_Key: P_HGB, ЕдиницаИзмерения_Key: U_GDL, Значение: "13.5", ЗначениеМинимум: "12.0", ЗначениеМаксимум: "16.0", бит_ЕстьОтклонениеОтНормы: false },
          ],
        },
      },
      {
        meta: manualAbl90,
        doc: {
          Ref_Key: manualAbl90.Ref_Key,
          ШаблонМедицинскогоДокумента_Key: TPL_ABL90,
          ПоказателиЗдоровья: [
            { LineNumber: 1, Показатель_Key: P_K, ЕдиницаИзмерения_Key: U_MMOL, Значение: "6.8", ЗначениеМинимум: "3.5", ЗначениеМаксимум: "5.1", бит_ЕстьОтклонениеОтНормы: true },
          ],
        },
      },
    ],
  });
  assert.equal(labSummary.status, "abnormal", "Manual ABL90 K+ 6.8 must prevent false normal");
  assert.equal(labSummary.hasAbl90, true);
  assert.equal(labSummary.topDeviations[0]?.code, "K+");

  const signals = buildWardCardSignals({
    episodeId: "ep-1",
    isPreOpRoom: false,
    docs: [lisCbc, manualAbl90],
    labSummary,
    templatesById,
    usersById,
    employeesById: new Map(),
    templateCategories,
    now,
  });
  assert.equal(signals.docSummary.new24hCount, 0, "Manual non-LIS ABL90 doc must be excluded from docSummary");
  assert.equal(signals.docSummary.latestDocId, null);
});

test("M4: untemplated non-CDA doc is excluded from ward docSummary", () => {
  const now = new Date("2026-12-15T08:00:00Z");
  const untemplated: RawWardEnrichedDocRow = {
    Ref_Key: guid("67100000", 1),
    Date: "2026-12-15T11:00:00",
    Posted: true,
    МедицинскаяКарта_Key: guid("11300000", 1),
    ШаблонМедицинскогоДокумента_Key: EMPTY_GUID,
    CDAДокумент_Key: EMPTY_GUID,
    бит_Автор_Key: NURSE_ID,
    Ответственный_Key: NURSE_ID,
  };
  const realNote: RawWardEnrichedDocRow = {
    Ref_Key: guid("67100000", 2),
    Date: "2026-12-15T10:00:00",
    Posted: true,
    МедицинскаяКарта_Key: guid("11300000", 1),
    ШаблонМедицинскогоДокумента_Key: TPL_NOTE,
    CDAДокумент_Key: guid("71100000", 1),
    бит_Автор_Key: NURSE_ID,
    Ответственный_Key: NURSE_ID,
  };

  const sig = buildWardCardSignals({
    episodeId: "ep-1",
    isPreOpRoom: false,
    docs: [untemplated, realNote],
    labSummary: emptyWardLabSummary(),
    templatesById,
    usersById,
    employeesById: new Map(),
    templateCategories,
    now,
  });
  assert.equal(sig.docSummary.new24hCount, 1);
  assert.equal(sig.docSummary.latestDocId, realNote.Ref_Key);
});

test("Minor #1: latest abnormal reading without normText/min/max does NOT borrow preceding group.normDisplay", () => {
  const now = new Date("2026-12-15T08:00:00Z");
  const earlierMeta: RawWardEnrichedDocRow = {
    Ref_Key: guid("67200000", 1),
    Date: "2026-12-15T08:00:00",
    МедицинскаяКарта_Key: guid("11300000", 1),
    ШаблонМедицинскогоДокумента_Key: TPL_CBC,
    CDAДокумент_Key: EMPTY_GUID,
    бит_Автор_Key: LAB_SYSTEM_USER_ID,
  };
  const latestMeta: RawWardEnrichedDocRow = {
    Ref_Key: guid("67200000", 2),
    Date: "2026-12-15T10:00:00",
    МедицинскаяКарта_Key: guid("11300000", 1),
    ШаблонМедицинскогоДокумента_Key: TPL_ABL90,
    CDAДокумент_Key: EMPTY_GUID,
    бит_Автор_Key: LAB_SYSTEM_USER_ID,
  };

  const summary = buildWardLabSummary({
    episodeId: "ep-1",
    truncated: false,
    hadFetchFailure: false,
    labParamsById,
    unitsById,
    templatesById,
    nomenclatureById: new Map(),
    now,
    labDocs: [
      {
        meta: earlierMeta,
        doc: {
          Ref_Key: earlierMeta.Ref_Key,
          ПоказателиЗдоровья: [
            { LineNumber: 1, Показатель_Key: P_K, ЕдиницаИзмерения_Key: U_MMOL, Значение: "4.2", ЗначениеМинимум: "3.5", ЗначениеМаксимум: "5.1", бит_Норма: "3.5 - 5.1", бит_ЕстьОтклонениеОтНормы: false },
          ],
        },
      },
      {
        meta: latestMeta,
        doc: {
          Ref_Key: latestMeta.Ref_Key,
          ПоказателиЗдоровья: [
            // Abnormal reading with NO normText/min/max -> must stay "", NOT borrow "3.5 - 5.1"!
            { LineNumber: 1, Показатель_Key: P_K, ЕдиницаИзмерения_Key: U_MMOL, Значение: "6.8", бит_ЕстьОтклонениеОтНормы: true },
          ],
        },
      },
    ],
  });

  assert.equal(summary.status, "abnormal");
  assert.equal(summary.topDeviations[0]?.value, "6.8");
  assert.equal(summary.topDeviations[0]?.normText, "", "Must never borrow preceding range from earlier draw");
});

test("Minor #4: LabDocSummaryCache does not stick empty DataVersion across refreshes while caching non-empty DataVersion", async () => {
  const DOC_EMPTY_VER = guid("67300000", 1);
  const DOC_VERSIONED = guid("67300000", 2);
  let emptyVerFetches = 0;
  let versionedFetches = 0;

  const odata = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const u = new URL(String(input));
      const filter = u.searchParams.get("$filter") ?? "";
      const rows: unknown[] = [];
      if (filter.includes(DOC_EMPTY_VER)) {
        emptyVerFetches++;
        rows.push({ Ref_Key: DOC_EMPTY_VER, DeletionMark: false, ПоказателиЗдоровья: [] });
      }
      if (filter.includes(DOC_VERSIONED)) {
        versionedFetches++;
        rows.push({ Ref_Key: DOC_VERSIONED, DeletionMark: false, ПоказателиЗдоровья: [] });
      }
      return new Response(JSON.stringify({ value: rows }), { status: 200 });
    },
  });

  const labCache = new LabDocSummaryCache();
  const docsNeeded: RawWardEnrichedDocRow[] = [
    { Ref_Key: DOC_EMPTY_VER, Date: "2026-12-15T09:00:00", DataVersion: "", МедицинскаяКарта_Key: guid("11300000", 1), ШаблонМедицинскогоДокумента_Key: TPL_CBC, CDAДокумент_Key: EMPTY_GUID },
    { Ref_Key: DOC_VERSIONED, Date: "2026-12-15T09:05:00", DataVersion: "AAAAAQ==", МедицинскаяКарта_Key: guid("11300000", 1), ШаблонМедицинскогоДокумента_Key: TPL_CBC, CDAДокумент_Key: EMPTY_GUID },
  ];

  await labCache.resolveLabDocs({ odata, docsNeeded });
  assert.equal(emptyVerFetches, 1);
  assert.equal(versionedFetches, 1);

  await labCache.resolveLabDocs({ odata, docsNeeded });
  assert.equal(emptyVerFetches, 2, "Doc with empty DataVersion must NOT be cached across refreshes");
  assert.equal(versionedFetches, 1, "Doc with non-empty DataVersion must hit cache");
});

test("P0-2: AttendingDoctorCache $select requests Period,МедицинскаяКарта_Key,ЛечащийВрач_Key and NEVER requests Active", async () => {
  const CARD_1 = guid("11500000", 1);
  const DOC_EMP = guid("53000000", 1);
  const DOC_INACTIVE = guid("53000000", 2);
  let capturedSelect = "";
  let capturedFilter = "";

  const odata = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    maxRetries: 0,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const u = new URL(String(input));
      const entity = decodeURIComponent(u.pathname.split("/odata/standard.odata/")[1] ?? "");
      if (entity === "InformationRegister_ЛечащиеВрачи_RecordType") {
        capturedSelect = u.searchParams.get("$select") ?? "";
        capturedFilter = u.searchParams.get("$filter") ?? "";
        // Independent 1C InformationRegister returns rows without Active; also test defensive Active:false skip
        return new Response(
          JSON.stringify({
            value: [
              { Period: "2026-12-10T09:00:00", МедицинскаяКарта_Key: CARD_1, ЛечащийВрач_Key: DOC_EMP },
              { Period: "2026-12-14T09:00:00", Active: false, МедицинскаяКарта_Key: CARD_1, ЛечащийВрач_Key: DOC_INACTIVE },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    },
  });

  const cache = new AttendingDoctorCache();
  const result = await cache.resolveForCards({
    odata,
    cardIds: [CARD_1],
    employeesById: new Map([
      [DOC_EMP, "ექიმი მკურნალი"],
      [DOC_INACTIVE, "გაუქმებული ექიმი"],
    ]),
    usersById: new Map(),
    forceRefresh: false,
    nowMs: Date.parse("2026-12-15T08:00:00Z"),
  });

  const selectFields = capturedSelect.split(",").map(s => s.trim()).filter(Boolean);
  assert.deepEqual(
    selectFields,
    ["Period", "МедицинскаяКарта_Key", "ЛечащийВрач_Key"],
    "Independent InformationRegister_ЛечащиеВрачи_RecordType must NOT request Active in $select"
  );
  assert.ok(!selectFields.includes("Active"), "$select must NOT contain Active");
  assert.ok(!capturedFilter.includes("Active"), "$filter must NOT contain Active");
  assert.equal(cache.isSupported, true);
  assert.equal(result.get(CARD_1), "ექიმი მკურნალი");
});
