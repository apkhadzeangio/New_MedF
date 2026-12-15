import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import {
  ANGIOLOGY_DEPARTMENT_ID,
  EMPTY_GUID,
  LAB_SYSTEM_USER_ID,
  type WardListResponse,
} from "@1c-to-1r/shared";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import { ODataClient } from "../odata/odataClient.ts";
import {
  buildWardCardSignals,
  buildWardLabSummary,
  diffTbilisiCalendarDays,
  emptyWardLabSummary,
  formatBedDisplay,
  selectEpisodeRecentLabDocs,
  tbilisiDayKey,
  type RawWardEnrichedDocRow,
} from "./wardSignals.ts";
import { registerWardRoutes } from "./wards.ts";
import { guid } from "./performanceHarness.ts";

const TPL_OP = guid("21000000", 1);
const TPL_ANES_PREOP = guid("21000000", 2);
const TPL_BRIGADE = guid("21000000", 3);
const TPL_PREOP_EPIC = guid("21000000", 4);
const TPL_F100 = guid("21000000", 5);
const TPL_F100_ER = guid("21000000", 6);
const TPL_ATTENDING = guid("21000000", 7);
const TPL_HIDDEN = guid("21000000", 8);
const TPL_LAB = guid("21000000", 9);

const DOC_AUTHOR = guid("51000000", 1);
const P_CREA = guid("32000000", 1);
const P_HGB = guid("32000000", 2);
const P_INR = guid("32000000", 3);
const P_CRP = guid("32000000", 4);
const P_K = guid("32000000", 5);
const P_QUAL = guid("32000000", 6);
const U_UMOL = guid("33000000", 1);
const U_GDL = guid("33000000", 2);
const U_MGL = guid("33000000", 3);
const U_MMOL = guid("33000000", 4);

const templatesById = new Map<string, string>([
  [TPL_OP, "ოპერაციის ოქმი (ახალი)"],
  [TPL_ANES_PREOP, "ანესთეზიოლოგის წინასაოპერაციო ჩანაწერი"],
  [TPL_BRIGADE, "საოპერაციო ბრიგადა"],
  [TPL_PREOP_EPIC, "წინასაოპერაციო ეპიკრიზი (ანგიოლოგია)"],
  [TPL_F100, "ფორმა N IV–100/ა"],
  [TPL_F100_ER, "ფორმა 100 ER"],
  [TPL_ATTENDING, "მკურნალი ექიმის ჩანაწერი (ანგიოლოგია)"],
  [TPL_HIDDEN, "სატესტოო"],
  [TPL_LAB, "კრეატინინი (CREA)"],
]);

const labParamsById = new Map<string, string>([
  [P_CREA, "კრეატინინი სისხლში (CREA)"],
  [P_HGB, "ჰემოგლობინი (HGB)"],
  [P_INR, "საერთაშორისო ნორმალიზებული ფარდობა (INR)"],
  [P_CRP, "C-რეაქტიული ცილა (CRP)"],
  [P_K, "კალიუმი სისხლში (K+)"],
  [P_QUAL, "კულტურა"],
]);

const unitsById = new Map<string, string>([
  [U_UMOL, "µmol/L"],
  [U_GDL, "g/dL"],
  [U_MGL, "mg/L"],
  [U_MMOL, "mmol/L"],
]);

const usersById = new Map<string, string>([[DOC_AUTHOR, "ექიმი ავტორი"]]);
const employeesById = new Map<string, string>();
const templateCategories = new TemplateCategoryRegistry();

const mkDoc = (overrides: Partial<RawWardEnrichedDocRow>): RawWardEnrichedDocRow => ({
  Ref_Key: guid("60100000", 1),
  Date: "2026-12-15T00:10:00",
  Posted: true,
  МедицинскаяКарта_Key: guid("11100000", 1),
  ШаблонМедицинскогоДокумента_Key: TPL_OP,
  CDAДокумент_Key: guid("70100000", 1),
  бит_Автор_Key: DOC_AUTHOR,
  Ответственный_Key: DOC_AUTHOR,
  DeletionMark: false,
  ...overrides,
});

test("Tbilisi midnight boundary: 00:30 Tbilisi (20:30 UTC prior day) computes POD 0 vs POD 2 accurately", () => {
  const nowUtc = new Date("2026-12-14T20:30:00Z"); // 2026-12-15 00:30 Asia/Tbilisi!
  assert.equal(tbilisiDayKey(nowUtc), "2026-12-15");
  assert.equal(diffTbilisiCalendarDays("2026-12-15T00:10:00", nowUtc), 0);
  assert.equal(diffTbilisiCalendarDays("2026-12-13T14:00:00", nowUtc), 2);

  const pod0 = buildWardCardSignals({
    episodeId: "ep-1", isPreOpRoom: false,
    docs: [mkDoc({ Date: "2026-12-15T00:10:00", Posted: false })],
    labSummary: emptyWardLabSummary(), templatesById, usersById, employeesById, templateCategories, now: nowUtc,
  });
  assert.equal(pod0.surgicalPhase, "post-op");
  assert.equal(pod0.postOpDays, 0);
  assert.equal(pod0.docSummary.todayCount, 1);

  const pod2 = buildWardCardSignals({
    episodeId: "ep-1", isPreOpRoom: false,
    docs: [mkDoc({ Date: "2026-12-13T14:00:00" })],
    labSummary: emptyWardLabSummary(), templatesById, usersById, employeesById, templateCategories, now: nowUtc,
  });
  assert.equal(pod2.postOpDays, 2);
});

test("Surgical guards: pre-op anesthesia, საოპერაციო ბრიგადა, and future unposted op draft never trigger post-op; staged 2nd op keeps BOTH postOpDays & hasPreOpSignal", () => {
  const now = new Date("2026-12-15T08:00:00Z"); // 12:00 Tbilisi
  const preOpOnly = buildWardCardSignals({
    episodeId: "ep-1", isPreOpRoom: false,
    docs: [
      mkDoc({ Ref_Key: "d1", Date: "2026-12-15T09:00:00", ШаблонМедицинскогоДокумента_Key: TPL_ANES_PREOP }),
      mkDoc({ Ref_Key: "d2", Date: "2026-12-15T10:00:00", ШаблонМедицинскогоДокумента_Key: TPL_BRIGADE }),
      mkDoc({ Ref_Key: "d3", Date: "2026-12-16T09:00:00", Posted: false, ШаблонМедицинскогоДокумента_Key: TPL_OP }),
    ],
    labSummary: emptyWardLabSummary(), templatesById, usersById, employeesById, templateCategories, now,
  });
  assert.equal(preOpOnly.surgicalPhase, "pre-op");
  assert.equal(preOpOnly.hasPreOpSignal, true);
  assert.equal(preOpOnly.postOpDays, null);
  assert.equal(preOpOnly.operationCount, 0);

  const staged = buildWardCardSignals({
    episodeId: "ep-1", isPreOpRoom: false,
    docs: [
      mkDoc({ Ref_Key: "op1", Date: "2026-12-10T11:00:00", ШаблонМедицинскогоДокумента_Key: TPL_OP }),
      mkDoc({ Ref_Key: "pre2", Date: "2026-12-14T15:00:00", ШаблонМедицинскогоДокумента_Key: TPL_PREOP_EPIC }),
    ],
    labSummary: emptyWardLabSummary(), templatesById, usersById, employeesById, templateCategories, now,
  });
  assert.equal(staged.surgicalPhase, "post-op");
  assert.equal(staged.postOpDays, 5);
  assert.equal(staged.hasPreOpSignal, true);
});

test("Discharge prep: Form IV-100/a within 36h triggers hasDischargePrepDoc; ER Form 100/a or >36h does not", () => {
  const now = new Date("2026-12-15T08:00:00Z"); // 12:00 Tbilisi
  const recent = buildWardCardSignals({
    episodeId: "ep-1", isPreOpRoom: false,
    docs: [mkDoc({ Date: "2026-12-14T10:00:00", ШаблонМедицинскогоДокумента_Key: TPL_F100 })], // 26h ago
    labSummary: emptyWardLabSummary(), templatesById, usersById, employeesById, templateCategories, now,
  });
  assert.equal(recent.hasDischargePrepDoc, true);
  assert.equal(recent.dischargePrepDocName, "ფორმა N IV–100/ა");

  const excluded = buildWardCardSignals({
    episodeId: "ep-1", isPreOpRoom: false,
    docs: [
      mkDoc({ Ref_Key: "er1", Date: "2026-12-15T10:00:00", ШаблонМедицинскогоДокумента_Key: TPL_F100_ER }),
      mkDoc({ Ref_Key: "old1", Date: "2026-12-13T18:00:00", ШаблонМедицинскогоДокумента_Key: TPL_F100 }), // 42h ago
    ],
    labSummary: emptyWardLabSummary(), templatesById, usersById, employeesById, templateCategories, now,
  });
  assert.equal(excluded.hasDischargePrepDoc, false);
});

test("Labs: 24h multi-panel window preserves abnormal HGB/CREA/INR behind newer normal K+, prioritizes vascular codes before CRP, and enforces zero false normal", () => {
  const now = new Date("2026-12-15T08:00:00Z"); // 12:00 Tbilisi
  const meta1 = mkDoc({ Ref_Key: "lab-1", Date: "2026-12-15T09:00:00", CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: LAB_SYSTEM_USER_ID, ШаблонМедицинскогоДокумента_Key: TPL_LAB });
  const meta2 = mkDoc({ Ref_Key: "lab-2", Date: "2026-12-15T09:05:00", CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: LAB_SYSTEM_USER_ID, ШаблонМедицинскогоДокумента_Key: TPL_LAB });

  const sel = selectEpisodeRecentLabDocs([meta1, meta2]);
  assert.equal(sel.recentDocs.length, 2);

  const summary = buildWardLabSummary({
    episodeId: "ep-1",
    truncated: false,
    hadFetchFailure: false,
    labParamsById, unitsById, templatesById, nomenclatureById: new Map(), now,
    labDocs: [
      {
        meta: meta2,
        doc: {
          Ref_Key: "lab-2",
          ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_K, ЕдиницаИзмерения_Key: U_MMOL, Значение: "4.2", ЗначениеМинимум: "3.5", ЗначениеМаксимум: "5.1", бит_ЕстьОтклонениеОтНормы: false }],
        },
      },
      {
        meta: meta1,
        doc: {
          Ref_Key: "lab-1",
          ПоказателиЗдоровья: [
            { LineNumber: 1, Показатель_Key: P_CRP, ЕдиницаИзмерения_Key: U_MGL, Значение: "85", ЗначениеМинимум: "0", ЗначениеМаксимум: "5", бит_ЕстьОтклонениеОтНормы: true },
            { LineNumber: 2, Показатель_Key: P_INR, Значение: "3.4", ЗначениеМинимум: "0.8", ЗначениеМаксимум: "1.2", бит_ЕстьОтклонениеОтНормы: true },
            { LineNumber: 3, Показатель_Key: P_HGB, ЕдиницаИзмерения_Key: U_GDL, Значение: "8.2", ЗначениеМинимум: "12.0", ЗначениеМаксимум: "16.0", бит_ЕстьОтклонениеОтНормы: true },
            { LineNumber: 4, Показатель_Key: P_CREA, ЕдиницаИзмерения_Key: U_UMOL, Значение: "210", ЗначениеМинимум: "58", ЗначениеМаксимум: "110", бит_ЕстьОтклонениеОтНормы: true },
          ],
        },
      },
    ],
  });
  assert.equal(summary.status, "abnormal");
  assert.equal(summary.abnormalCount, 4);
  assert.equal(summary.isToday, true);
  assert.deepEqual(summary.topDeviations.map(d => d.code), ["CREA", "HGB", "INR"], "Pinned vascular biomarkers must outrank CRP in top 3");

  // Zero false normal: unknown qualitative row OR empty tabular doc OR fetch failure -> "unknown", NEVER "normal"
  const unknownRow = buildWardLabSummary({
    episodeId: "ep-1", truncated: false, hadFetchFailure: false,
    labParamsById, unitsById, templatesById, nomenclatureById: new Map(), now,
    labDocs: [{ meta: meta1, doc: { Ref_Key: "lab-1", ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_QUAL, Значение: "დადებითი" }] } }],
  });
  assert.equal(unknownRow.status, "unknown");

  const emptyDoc = buildWardLabSummary({
    episodeId: "ep-1", truncated: false, hadFetchFailure: false,
    labParamsById, unitsById, templatesById, nomenclatureById: new Map(), now,
    labDocs: [
      { meta: meta2, doc: { Ref_Key: "lab-2", ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_K, ЕдиницаИзмерения_Key: U_MMOL, Значение: "4.2", ЗначениеМинимум: "3.5", ЗначениеМаксимум: "5.1", бит_ЕстьОтклонениеОтНормы: false }] } },
      { meta: meta1, doc: { Ref_Key: "lab-1", ПоказателиЗдоровья: [] } },
    ],
  });
  assert.equal(emptyDoc.status, "unknown");
  assert.equal(emptyDoc.hasUnverifiedDocs, true);

  const failedDoc = buildWardLabSummary({
    episodeId: "ep-1", truncated: false, hadFetchFailure: true,
    labParamsById, unitsById, templatesById, nomenclatureById: new Map(), now,
    labDocs: [{ meta: meta2, doc: null }],
  });
  assert.equal(failedDoc.status, "unknown");
});

test("formatBedDisplay compacts distinct bed suffixes and suppresses redundant room names", () => {
  assert.equal(formatBedDisplay("პალატა 12", "საწოლი 2"), "2");
  assert.equal(formatBedDisplay("პალატა 12", "12/2"), "2");
  assert.equal(formatBedDisplay("პალატა 05", "პალატა 5"), "");
  assert.equal(formatBedDisplay("პალატა 12", "პალატა 12"), "");
  assert.equal(formatBedDisplay("პალატა 12", ""), "");
});

test("Ward integration: DataVersion lab cache, ЛечащиеВрачи 404 circuit breaker -> doc author fallback, beds, hidden templates, and zero cross-episode leakage", async () => {
  const P1 = guid("10200000", 1);
  const P_CARDLESS = guid("10200000", 2);
  const EP_OPEN = guid("11200000", 1);
  const EP_CLOSED = guid("11200000", 2);
  const ROOM1 = guid("12200000", 1);
  const BED2 = guid("12300000", 2);
  const LAB_DOC_ID = guid("62200000", 1);
  const CLOSED_OP_ID = guid("62200000", 2);
  const STAT_TYPE = guid("40200000", 1);
  const STATUS_OPEN = guid("41200000", 1);
  const STATUS_CLOSED = guid("41200000", 2);

  let labDataVersion = "AAAAAQ==";
  let labCreaVal = "95";
  let labCreaDev = false;
  let attendingCalls = 0;
  let labDocFetchCalls = 0;
  let bedCalls = 0;

  const odata = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u", password: "p", maxRetries: 0,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const u = new URL(String(input));
      const entity = decodeURIComponent(u.pathname.split("/odata/standard.odata/")[1] ?? "");
      const filter = u.searchParams.get("$filter") ?? "";

      if (entity === "Catalog_ПаспортКоечногоФонда") {
        bedCalls++;
        return new Response(JSON.stringify({ value: [{ Ref_Key: BED2, Description: "საწოლი 2", DeletionMark: false }] }), { status: 200 });
      }
      if (entity === "InformationRegister_ЛечащиеВрачи_RecordType") {
        attendingCalls++;
        return new Response("Not Found", { status: 404 });
      }
      if (entity.includes("ДвижениеПациентовВСтационаре")) {
        return new Response(JSON.stringify({
          value: [
            { Period: "2026-12-14T10:00:00", Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: EP_OPEN, ТипДвижения: "ПереводВнутриОтделения", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM1, Койка_Key: BED2 },
            { Period: "2026-12-14T11:00:00", Active: true, Пациент_Key: P_CARDLESS, МедицинскаяКарта_Key: EMPTY_GUID, ТипДвижения: "ПоступлениеВСтационар", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM1 },
          ],
        }), { status: 200 });
      }
      if (entity === "Document_МедицинскийДокумент") {
        if (filter.includes(`Ref_Key eq guid'${LAB_DOC_ID}'`)) {
          labDocFetchCalls++;
          return new Response(JSON.stringify({
            value: [{
              Ref_Key: LAB_DOC_ID, DeletionMark: false, ШаблонМедицинскогоДокумента_Key: TPL_LAB,
              ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_CREA, ЕдиницаИзмерения_Key: U_UMOL, Значение: labCreaVal, ЗначениеМинимум: "58", ЗначениеМаксимум: "110", бит_ЕстьОтклонениеОтНормы: labCreaDev }],
            }],
          }), { status: 200 });
        }
        const docs = [
          { Ref_Key: guid("62200000", 10), Date: "2026-12-15T09:00:00", DataVersion: "v1", Posted: true, МедицинскаяКарта_Key: EP_OPEN, ШаблонМедицинскогоДокумента_Key: TPL_ATTENDING, CDAДокумент_Key: guid("70200000", 1), бит_Автор_Key: DOC_AUTHOR, Ответственный_Key: DOC_AUTHOR, DeletionMark: false },
          { Ref_Key: guid("62200000", 11), Date: "2026-12-15T10:00:00", DataVersion: "v1", Posted: true, МедицинскаяКарта_Key: EP_OPEN, ШаблонМедицинскогоДокумента_Key: TPL_HIDDEN, CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: DOC_AUTHOR, Ответственный_Key: DOC_AUTHOR, DeletionMark: false },
          { Ref_Key: LAB_DOC_ID, Date: "2026-12-15T08:30:00", DataVersion: labDataVersion, Posted: true, МедицинскаяКарта_Key: EP_OPEN, ШаблонМедицинскогоДокумента_Key: TPL_LAB, CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: LAB_SYSTEM_USER_ID, Ответственный_Key: LAB_SYSTEM_USER_ID, DeletionMark: false },
          // Older closed episode's op protocol must NEVER match open episode filter!
          { Ref_Key: CLOSED_OP_ID, Date: "2026-10-01T10:00:00", DataVersion: "v1", Posted: true, МедицинскаяКарта_Key: EP_CLOSED, ШаблонМедицинскогоДокумента_Key: TPL_OP, CDAДокумент_Key: guid("70200000", 2), бит_Автор_Key: DOC_AUTHOR, Ответственный_Key: DOC_AUTHOR, DeletionMark: false },
        ];
        const value = docs.filter(d => filter.includes(`МедицинскаяКарта_Key eq guid'${d.МедицинскаяКарта_Key}'`));
        return new Response(JSON.stringify({ value }), { status: 200 });
      }
      const catalogs: Record<string, unknown[]> = {
        Catalog_ТипыМедицинскихКарт: [{ Ref_Key: STAT_TYPE, Description: "სტაციონარული", DeletionMark: false }],
        Catalog_бит_СтатусыИсторииГоспитализации: [
          { Ref_Key: STATUS_OPEN, Description: "ღია", DeletionMark: false },
          { Ref_Key: STATUS_CLOSED, Description: "დახურული", DeletionMark: false },
        ],
        Catalog_СтруктураПредприятия: [{ Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false }],
        Catalog_ШаблоныМедицинскихДокументов: [...templatesById.entries()].map(([k, v]) => ({ Ref_Key: k, Description: v, DeletionMark: false })),
        Catalog_Пользователи: [
          { Ref_Key: DOC_AUTHOR, Description: "ექიმი ავტორი", DeletionMark: false },
          { Ref_Key: LAB_SYSTEM_USER_ID, Description: "<Не указан>", DeletionMark: false },
        ],
        Catalog_Сотрудники: [],
        Catalog_Номенклатура: [],
        ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [...labParamsById.entries()].map(([k, v]) => ({ Ref_Key: k, Description: v, DeletionMark: false })),
        Catalog_ЕдиницыИзмеренияПоказателей: [...unitsById.entries()].map(([k, v]) => ({ Ref_Key: k, Description: v, DeletionMark: false })),
        Catalog_Палаты: [{ Ref_Key: ROOM1, Description: "პალატა 12", Палата: "12", Отделение_Key: ANGIOLOGY_DEPARTMENT_ID, DeletionMark: false }],
        Catalog_МКБ10: [],
        Catalog_Картотека: [
          { Ref_Key: P1, Description: "პაციენტი ა", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
          { Ref_Key: P_CARDLESS, Description: "პაციენტი ბ", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
        ],
        Catalog_МедицинскиеКарты: [
          { Ref_Key: EP_OPEN, Пациент_Key: P1, НомерКартыПредставление: "5100/26", Дата: "2026-12-14T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
          { Ref_Key: EP_CLOSED, Пациент_Key: P1, НомерКартыПредставление: "3100/26", Дата: "2026-10-01T09:00:00", ДатаЗакрытия: "2026-10-05T12:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_CLOSED, DeletionMark: false },
        ],
      };
      return new Response(JSON.stringify({ value: catalogs[entity] ?? [] }), { status: 200 });
    },
  });

  const cache = new ReferenceCache(odata);
  await cache.refreshAll();
  const app = Fastify({ logger: false });
  registerWardRoutes(app, { cache, odata, templateCategories, now: () => Date.parse("2026-12-15T08:00:00Z") });
  await app.ready();

  try {
    // Load #1: populates beds, trips 404 circuit breaker -> doc author fallback, fetches lab doc once
    const w1 = (await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` })).json() as WardListResponse;
    const pat1 = w1.patients.find(p => p.patientId === P1)!;
    const patCardless = w1.patients.find(p => p.patientId === P_CARDLESS)!;
    assert.equal(pat1.bedName, "საწოლი 2");
    assert.equal(pat1.bedDisplay, "2");
    assert.equal(pat1.attendingDoctorName, "ექიმი ავტორი");
    assert.equal(pat1.attendingDoctorSource, "document");
    assert.equal(pat1.surgicalPhase, "unknown", "Closed episode op protocol must NOT leak into open episode");
    assert.equal(pat1.docSummary?.new24hCount, 1, "Hidden სატესტოო template must be excluded from docSummary");
    assert.equal(pat1.labSummary?.status, "normal");
    assert.equal(patCardless.labSummary?.status, "none");
    assert.equal(patCardless.docSummary?.new24hCount, 0);
    assert.equal(attendingCalls, 1);
    assert.equal(labDocFetchCalls, 1);
    assert.equal(bedCalls, 1);

    // Load #2 (unchanged DataVersion): 0 extra attending calls (circuit breaker!), 0 extra bed calls, 0 extra lab doc GETs!
    await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` });
    assert.equal(attendingCalls, 1, "404 circuit breaker must prevent retrying ЛечащиеВрачи");
    assert.equal(bedCalls, 1, "6h bed catalog cache must avoid refetching");
    assert.equal(labDocFetchCalls, 1, "Unchanged DataVersion must hit LabDocSummaryCache");

    // Load #3 (DataVersion bumped + abnormal CREA): refetches lab doc and flips status to abnormal!
    labDataVersion = "AAAAAg==";
    labCreaVal = "240";
    labCreaDev = true;
    const w3 = (await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` })).json() as WardListResponse;
    assert.equal(labDocFetchCalls, 2, "Changed DataVersion must refetch lab doc");
    assert.equal(w3.patients.find(p => p.patientId === P1)?.labSummary?.status, "abnormal");
  } finally {
    await app.close();
  }
});
