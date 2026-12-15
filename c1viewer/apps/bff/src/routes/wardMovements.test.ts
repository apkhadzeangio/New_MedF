import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import {
  ANGIOLOGY_DEPARTMENT_ID, EMPTY_GUID, POSTOP_ICU_DEPARTMENT_ID, type WardMovementsResponse,
} from "@1c-to-1r/shared";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { ODataClient } from "../odata/odataClient.ts";
import { guid } from "./performanceHarness.ts";
import { registerWardMovementRoutes } from "./wardMovements.ts";

const P1 = guid("70100000", 1), P2 = guid("70100000", 2), P3 = guid("70100000", 3), P_NEW = guid("70100000", 4);
const C1 = guid("70200000", 1), C2 = guid("70200000", 2), C3 = guid("70200000", 3), C_NEW = guid("70200000", 4);
const STAT_TYPE = guid("70300000", 1), STATUS_OPEN = guid("70300000", 2);
const CARDIO_DEPT_ID = guid("70400000", 9);

interface MovementHarnessOpts { status401?: boolean; status503?: boolean; delayMs?: number; }

async function createWardMovementsHarness(init: MovementHarnessOpts = {}) {
  const opts: MovementHarnessOpts = { ...init };
  let clockMs = Date.parse("2026-12-15T10:00:00Z");
  const now = () => clockMs;
  const calls: Array<{ entity: string; filter: string; rawUrl: string; method: string }> = [];

  const catalogs: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [{ Ref_Key: STAT_TYPE, Description: "სტაციონარი" }],
    Catalog_бит_СтатусыИсторииГоспитализации: [{ Ref_Key: STATUS_OPEN, Description: "ღია" }],
    Catalog_СтруктураПредприятия: [
      { Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false },
      { Ref_Key: POSTOP_ICU_DEPARTMENT_ID, Description: "პოსტოპერაციული ინტენსიური", Parent_Key: EMPTY_GUID, DeletionMark: false },
      { Ref_Key: CARDIO_DEPT_ID, Description: "კარდიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false },
    ],
    Catalog_ШаблоныМедицинскихДокументов: [], Catalog_Пользователи: [], Catalog_Сотрудники: [],
    Catalog_Номенклатура: [], ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [],
    Catalog_ЕдиницыИзмеренияПоказателей: [], Catalog_исNSCP: [], Catalog_Палаты: [], Catalog_МКБ10: [],
    Catalog_Картотека: [
      { Ref_Key: P1, Description: "სატესტო გაწერილი 1", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
      { Ref_Key: P2, Description: "სატესტო გადაყვანილი 2", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
      { Ref_Key: P3, Description: "სატესტო შიდა 3", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
    ],
    Catalog_МедицинскиеКарты: [
      { Ref_Key: C1, Пациент_Key: P1, НомерКартыПредставление: "801/26", Дата: "2026-12-05T09:00:00", ДатаЗакрытия: "2026-12-13T12:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: C2, Пациент_Key: P2, НомерКартыПредставление: "802/26", Дата: "2026-12-06T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: C3, Пациент_Key: P3, НомерКартыПредставление: "803/26", Дата: "2026-12-07T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
    ],
  };

  const fetchImpl = (async (input: string | URL | Request, initReq?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl);
    const entity = decodeURIComponent(url.pathname.replace(/^\/odata\//, "")).replace(/\([^)]*\)/g, "");
    const filter = url.searchParams.get("$filter") ?? "";
    calls.push({ entity, filter, rawUrl, method: initReq?.method ?? "GET" });

    const json = (value: unknown[]) => new Response(JSON.stringify({ value }), { status: 200, headers: { "Content-Type": "application/json" } });

    if (entity === "InformationRegister_ДвижениеПациентовВСтационаре_RecordType") {
      if (opts.delayMs) await new Promise(r => setTimeout(r, opts.delayMs));
      if (opts.status401) return new Response("Unauthorized", { status: 401 });
      if (opts.status503) return new Response("Service Unavailable", { status: 503 });
      return json([
        // Discharged: older + newer duplicate for (P1, C1) -> must deduplicate keeping newest Period!
        { Period: "2026-12-11T08:00:00", Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: C1, Подразделение_Key: EMPTY_GUID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "Выписка" },
        { Period: "2026-12-12T10:00:00", Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: C1, Подразделение_Key: EMPTY_GUID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "Выписка" },
        // Live uncached patient with EMPTY_GUID card -> episodeId must be "" (M6: never EMPTY_GUID!)
        { Period: "2026-12-14T16:45:00", Active: true, Пациент_Key: P_NEW, МедицинскаяКарта_Key: EMPTY_GUID, Подразделение_Key: EMPTY_GUID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "Выписка" },
        // M6: EMPTY_GUID patient must be skipped completely
        { Period: "2026-12-14T17:00:00", Active: true, Пациент_Key: EMPTY_GUID, МедицинскаяКарта_Key: C1, Подразделение_Key: EMPTY_GUID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "Выписка" },
        // C2: Real inter-department transfer (older + newer duplicate for (P2, C2) -> keep newest!)
        { Period: "2026-12-12T09:00:00", Active: true, Пациент_Key: P2, МедицинскаяКарта_Key: C2, Подразделение_Key: CARDIO_DEPT_ID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "ПереводВДругоеОтделение" },
        { Period: "2026-12-13T11:30:00", Active: true, Пациент_Key: P2, МедицинскаяКарта_Key: C2, Подразделение_Key: POSTOP_ICU_DEPARTMENT_ID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "ПереводВДругоеОтделение" },
        // C2: Must EXCLUDE ПереводВнутриОтделения, same-department transfer, and EMPTY_GUID destination!
        { Period: "2026-12-14T08:15:00", Active: true, Пациент_Key: P3, МедицинскаяКарта_Key: C3, Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "ПереводВнутриОтделения" },
        { Period: "2026-12-14T08:30:00", Active: true, Пациент_Key: P3, МедицинскаяКарта_Key: C3, Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "ПереводВДругоеОтделение" },
        { Period: "2026-12-14T08:45:00", Active: true, Пациент_Key: P3, МедицинскаяКарта_Key: C3, Подразделение_Key: EMPTY_GUID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "ПереводВДругоеОтделение" },
        { Period: "2026-12-14T07:00:00", Active: true, Пациент_Key: P2, МедицинскаяКарта_Key: C2, Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ПредыдущееПодразделение_Key: ANGIOLOGY_DEPARTMENT_ID, ТипДвижения: "Госпитализация" },
      ]);
    }

    if (entity === "Catalog_Картотека" && filter.includes(P_NEW)) {
      return json([{ Ref_Key: P_NEW, Description: "სატესტო ახალი პაციენტი", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false }]);
    }
    if (entity === "Catalog_МедицинскиеКарты" && filter.includes(C_NEW)) {
      return json([{ Ref_Key: C_NEW, Пациент_Key: P_NEW, НомерКартыПредставление: "804/26", Дата: "2026-12-13T10:00:00", ДатаЗакрытия: "2026-12-14T16:45:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false }]);
    }
    if (entity in catalogs) return json(catalogs[entity]!);
    return json([]);
  }) as typeof fetch;

  const odata = new ODataClient({ baseUrl: "http://mock-1c/odata", username: "u", password: "p", maxRetries: 0, fetchImpl, logger: { info() {}, warn() {}, error() {} } });
  const cache = new ReferenceCache(odata);
  await cache.refreshAll();
  calls.length = 0;

  const app = Fastify({ logger: false });
  registerWardMovementRoutes(app, { cache, odata, now });
  return { app, calls, opts, advanceMs: (ms: number) => { clockMs += ms; } };
}

test("C2 + M6 wardMovements: RecordType (no SliceLast), real inter-dept transfers only, dedup, EMPTY_GUID handling, shared 2m cache", async () => {
  const { app, calls, advanceMs } = await createWardMovementsHarness();

  const rDis = await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements` });
  assert.equal(rDis.statusCode, 200);
  const dis = rDis.json<WardMovementsResponse>();
  assert.equal(dis.kind, "discharged");
  assert.equal(dis.days, 14);
  assert.equal(dis.fromCache, false);
  assert.equal(dis.totalCount, 2);
  // M6: EMPTY_GUID patient skipped; P_NEW has episodeId === "" (never EMPTY_GUID!); P1 deduped keeping 12.12
  assert.deepEqual(dis.items.map(i => [i.fullName, i.episodeId, i.period, i.movementLabelGe]), [
    ["სატესტო ახალი პაციენტი", "", "2026-12-14T16:45:00", "გაწერა"],
    ["სატესტო გაწერილი 1", C1, "2026-12-12T10:00:00", "გაწერა"],
  ]);

  // C2: Verify RecordType entity (NO /SliceLast()!) + Active eq true in $filter
  const moveCalls = calls.filter(c => c.entity.includes("ДвижениеПациентовВСтационаре"));
  assert.equal(moveCalls.length, 1);
  assert.equal(moveCalls[0]!.entity, "InformationRegister_ДвижениеПациентовВСтационаре_RecordType");
  assert.ok(!moveCalls[0]!.rawUrl.includes("SliceLast"));
  assert.ok(moveCalls[0]!.filter.includes(`ПредыдущееПодразделение_Key eq guid'${ANGIOLOGY_DEPARTMENT_ID}'`));
  assert.ok(moveCalls[0]!.filter.includes("Period ge datetime'"));
  assert.ok(moveCalls[0]!.filter.includes("Active eq true"));
  assert.ok(!moveCalls[0]!.rawUrl.includes("$orderby"));

  // Second request for kind=transferred reuses shared cache -> 0 new OData calls!
  // C2: ONLY real inter-dept ПереводВДругоеОтделение to a different non-empty dept, deduped keeping newest (POSTOP_ICU)
  const callsBeforeTrans = calls.length;
  const rTrans = await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?kind=transferred&days=14` });
  assert.equal(rTrans.statusCode, 200);
  const trans = rTrans.json<WardMovementsResponse>();
  assert.equal(trans.fromCache, true);
  assert.equal(calls.length, callsBeforeTrans);
  assert.equal(trans.totalCount, 1);
  assert.deepEqual(trans.items.map(i => [i.fullName, i.destinationDepartmentName, i.period, i.movementLabelGe]), [
    ["სატესტო გადაყვანილი 2", "პოსტოპერაციული ინტენსიური", "2026-12-13T11:30:00", "გადაყვანა სხვა განყოფილებაში"],
  ]);

  // TTL expiry re-fetches cleanly
  advanceMs(125_000);
  const rExp = await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?kind=transferred&days=14` });
  assert.equal(rExp.statusCode, 200);
  assert.equal(rExp.json<WardMovementsResponse>().fromCache, false);
  assert.equal(calls.filter(c => c.entity.includes("ДвижениеПациентовВСтационаре")).length, 2);
});

test("wardMovements: in-flight dedupe, days clamping, validation, Minor #1 forceRefresh eviction, 401 & 502 never cached", async () => {
  const { app, calls, opts } = await createWardMovementsHarness({ delayMs: 25 });

  // Concurrent discharged + transferred share ONE RecordType query
  const [c1, c2] = await Promise.all([
    app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?kind=discharged&days=7` }),
    app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?kind=transferred&days=7` }),
  ]);
  assert.equal(c1.statusCode, 200);
  assert.equal(c2.statusCode, 200);
  assert.equal(calls.filter(c => c.entity.includes("ДвижениеПациентовВСтационаре")).length, 1);

  // Minor #1: forceRefresh evicts stale cache immediately (if refresh fails with 502, next non-refresh hits live!)
  opts.delayMs = 0;
  opts.status503 = true;
  assert.equal((await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?kind=discharged&days=7&refresh=1` })).statusCode, 502);
  opts.status503 = false;
  const rAfterEvict = await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?kind=discharged&days=7` });
  assert.equal(rAfterEvict.statusCode, 200);
  assert.equal(rAfterEvict.json<WardMovementsResponse>().fromCache, false);

  // Days clamping & validation
  assert.equal((await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?days=0` })).json<WardMovementsResponse>().days, 1);
  assert.equal((await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?days=90` })).json<WardMovementsResponse>().days, 30);
  assert.equal((await app.inject({ method: "GET", url: "/api/wards/bad-guid/movements" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: `/api/wards/${CARDIO_DEPT_ID}/movements` })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}/movements?kind=other` })).statusCode, 400);

  // 401 propagates cleanly & is never cached
  opts.status401 = true;
  assert.equal((await app.inject({ method: "GET", url: `/api/wards/${POSTOP_ICU_DEPARTMENT_ID}/movements` })).statusCode, 401);
  opts.status401 = false;
  assert.equal((await app.inject({ method: "GET", url: `/api/wards/${POSTOP_ICU_DEPARTMENT_ID}/movements` })).statusCode, 200);
});
