import test from "node:test";
import assert from "node:assert/strict";
import { msUntilNext3am, ReferenceCache } from "./referenceCache.ts";
import { ODataClient } from "../odata/odataClient.ts";

test("msUntilNext3am always targets 03:00 local time (never working hours)", () => {
  const daytime = new Date(2026, 11, 12, 14, 30, 0, 0); // 14:30 local
  const res1 = msUntilNext3am(daytime);
  assert.equal(res1.nextAt.getHours(), 3);
  assert.equal(res1.nextAt.getMinutes(), 0);
  assert.equal(res1.nextAt.getDate(), 13);

  const earlyMorning = new Date(2026, 11, 12, 1, 15, 0, 0); // 01:15 local
  const res2 = msUntilNext3am(earlyMorning);
  assert.equal(res2.nextAt.getHours(), 3);
  assert.equal(res2.nextAt.getDate(), 12);
});

test("ReferenceCache indexes patients and searches by Georgian name and card number formats", async () => {
  const mockFixtures: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [
      { Ref_Key: "type-amb", Description: "ამბულატორიული ბარათი" },
      { Ref_Key: "type-stat", Description: "სტაციონარული ბარათი" },
    ],
    Catalog_бит_СтатусыИсторииГоспитализации: [
      { Ref_Key: "st-open", Description: "ღია" },
      { Ref_Key: "st-closed", Description: "დახურული" },
    ],
    Catalog_СтруктураПредприятия: [
      { Ref_Key: "dept-1", Description: "ანგიოლოგია", Parent_Key: "00000000-0000-0000-0000-000000000000", DeletionMark: false },
    ],
    Catalog_ШаблоныМедицинскихДокументов: [],
    Catalog_Пользователи: [],
    ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [],
    Catalog_ЕдиницыИзмеренияПоказателей: [],
    Catalog_Палаты: [],
    Catalog_МКБ10: [],
    Catalog_Картотека: [
      {
        Ref_Key: "p-1",
        Description: "გელაშვილი გიორგი დავითის ძე",
        DeletionMark: false,
        ДатаВыбытия: "0001-01-01T00:00:00",
      },
      {
        Ref_Key: "p-2",
        Description: "მაისურაძე ნინო",
        DeletionMark: false,
        ДатаВыбытия: "0001-01-01T00:00:00",
      },
    ],
    Catalog_МедицинскиеКарты: [
      {
        Ref_Key: "c-1",
        Пациент_Key: "p-1",
        НомерКартыПредставление: "A 1234/26",
        Дата: "2026-12-01T10:00:00",
        ДатаЗакрытия: "0001-01-01T00:00:00",
        ТипМедицинскойКарты_Key: "type-stat",
        бит_СтатусИстории_Key: "st-open",
        DeletionMark: false,
      },
      {
        Ref_Key: "c-2",
        Пациент_Key: "p-2",
        НомерКартыПредставление: "1567/25",
        Дата: "2025-05-10T10:00:00",
        ДатаЗакрытия: "2025-05-15T14:00:00",
        ТипМедицинскойКарты_Key: "type-stat",
        бит_СтатусИстории_Key: "st-closed",
        DeletionMark: false,
      },
    ],
  };

  const client = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const url = String(input);
      const ent = url.split("/odata/standard.odata/")[1]?.split("?")[0] ?? "";
      return new Response(JSON.stringify({ value: mockFixtures[ent] ?? [] }), { status: 200 });
    },
  });

  const cache = new ReferenceCache(client);
  await cache.refreshAll();

  // Search by reversed Georgian name tokens
  const byName = cache.searchPatients("გიორგი გელაშ");
  assert.equal(byName.length, 1);
  assert.equal(byName[0]?.id, "p-1");
  assert.equal(byName[0]?.cards[0]?.isOpen, true);

  // Search by all 3 card number formats from §6.1: "A 1234/26", "1234/26", "1234"
  for (const q of ["A 1234/26", "1234/26", "1234"]) {
    const res = cache.searchPatients(q);
    assert.equal(res[0]?.id, "p-1", `Failed card query: ${q}`);
  }
});

test("Real-time intraday sync: syncRecentDelta, searchPatientsWithLiveFallback, ensurePatientById, and ensureEntitiesById surface newly admitted patients immediately (GET-only)", async () => {
  const dbPatients = new Map<string, Record<string, unknown>>([
    [
      "p-1",
      {
        Ref_Key: "p-1",
        Description: "გელაშვილი გიორგი დავითის ძე",
        DeletionMark: false,
        ДатаВыбытия: "0001-01-01T00:00:00",
      },
    ],
    [
      "p-2",
      {
        Ref_Key: "p-2",
        Description: "მაისურაძე ნინო",
        DeletionMark: false,
        ДатаВыбытия: "0001-01-01T00:00:00",
      },
    ],
  ]);

  const dbCards = new Map<string, Record<string, unknown>>([
    [
      "c-1",
      {
        Ref_Key: "c-1",
        Пациент_Key: "p-1",
        НомерКартыПредставление: "A 1234/26",
        Дата: "2026-12-01T10:00:00",
        ДатаЗакрытия: "0001-01-01T00:00:00",
        ТипМедицинскойКарты_Key: "type-stat",
        бит_СтатусИстории_Key: "st-open",
        DeletionMark: false,
      },
    ],
    [
      "c-2",
      {
        Ref_Key: "c-2",
        Пациент_Key: "p-2",
        НомерКартыПредставление: "1567/25",
        Дата: "2025-05-10T10:00:00",
        ДатаЗакрытия: "2025-05-15T14:00:00",
        ТипМедицинскойКарты_Key: "type-stat",
        бит_СтатусИстории_Key: "st-closed",
        DeletionMark: false,
      },
    ],
  ]);

  let odataCallCount = 0;

  const client = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async (input, init) => {
      assert.equal((init?.method ?? "GET").toUpperCase(), "GET");
      odataCallCount++;
      const rawUrl = String(input);
      const urlObj = new URL(rawUrl);
      const ent =
        decodeURIComponent(urlObj.pathname).split("/odata/standard.odata/")[1] ??
        "";
      const filter = urlObj.searchParams.get("$filter") ?? "";

      if (ent === "Catalog_ТипыМедицинскихКарт") {
        return new Response(
          JSON.stringify({
            value: [
              { Ref_Key: "type-amb", Description: "ამბულატორიული ბარათი" },
              { Ref_Key: "type-stat", Description: "სტაციონარული ბარათი" },
            ],
          }),
          { status: 200 }
        );
      }
      if (ent === "Catalog_бит_СтатусыИсторииГоспитализации") {
        return new Response(
          JSON.stringify({
            value: [
              { Ref_Key: "st-open", Description: "ღია" },
              { Ref_Key: "st-closed", Description: "დახურული" },
            ],
          }),
          { status: 200 }
        );
      }

      if (ent === "Catalog_Картотека") {
        let rows = [...dbPatients.values()];
        if (filter.includes("DeletionMark eq false")) {
          rows = rows.filter(r => !r.DeletionMark);
        }
        const guidMatches = [...filter.matchAll(/Ref_Key eq guid'([^']+)'/g)].map(m => m[1]);
        if (guidMatches.length > 0) {
          rows = rows.filter(r => guidMatches.includes(String(r.Ref_Key)));
        }
        const subMatches = [...filter.matchAll(/substringof\('([^']+)',\s*Description\)\s*eq\s*true/g)].map(
          m => m[1]!
        );
        if (subMatches.length > 0) {
          rows = rows.filter(r =>
            subMatches.every(tok => String(r.Description ?? "").includes(tok))
          );
        }
        return new Response(JSON.stringify({ value: rows }), { status: 200 });
      }

      if (ent === "Catalog_МедицинскиеКарты") {
        let rows = [...dbCards.values()];
        if (filter.includes("DeletionMark eq false")) {
          rows = rows.filter(r => !r.DeletionMark);
        }
        const refMatches = [...filter.matchAll(/Ref_Key eq guid'([^']+)'/g)].map(m => m[1]);
        if (refMatches.length > 0) {
          rows = rows.filter(r => refMatches.includes(String(r.Ref_Key)));
        }
        const patMatches = [...filter.matchAll(/Пациент_Key eq guid'([^']+)'/g)].map(m => m[1]);
        if (patMatches.length > 0) {
          rows = rows.filter(r => patMatches.includes(String(r.Пациент_Key)));
        }
        const openedSince = filter.match(/Дата ge datetime'([^']+)'/)?.[1];
        if (openedSince) {
          rows = rows.filter(r => String(r.Дата ?? "") >= openedSince);
        }
        const closedSince = filter.match(/ДатаЗакрытия ge datetime'([^']+)'/)?.[1];
        if (closedSince) {
          rows = rows.filter(
            r =>
              !String(r.ДатаЗакрытия ?? "").startsWith("0001-01-01") &&
              String(r.ДатаЗакрытия ?? "") >= closedSince
          );
        }
        const cardSub = filter.match(
          /substringof\('([^']+)',\s*НомерКартыПредставление\)\s*eq\s*true/
        )?.[1];
        if (cardSub) {
          rows = rows.filter(r =>
            String(r.НомерКартыПредставление ?? "").includes(cardSub)
          );
        }
        return new Response(JSON.stringify({ value: rows }), { status: 200 });
      }

      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    },
  });

  const cache = new ReferenceCache(client);
  await cache.refreshAll();

  // 1) Intraday delta sync: new patient + new card opened today, and c-1 discharged today
  dbPatients.set("p-delta", {
    Ref_Key: "p-delta",
    Description: "ახალაძე ლევან",
    DeletionMark: false,
    ДатаВыбытия: "0001-01-01T00:00:00",
  });
  dbCards.set("c-delta", {
    Ref_Key: "c-delta",
    Пациент_Key: "p-delta",
    НомерКартыПредставление: "4999/26",
    Дата: "2026-12-12T11:30:00",
    ДатаЗакрытия: "0001-01-01T00:00:00",
    ТипМедицинскойКарты_Key: "type-stat",
    бит_СтатусИстории_Key: "st-open",
    DeletionMark: false,
  });
  dbCards.set("c-1", {
    ...dbCards.get("c-1")!,
    ДатаЗакрытия: "2026-12-12T11:45:00",
    бит_СтатусИстории_Key: "st-closed",
  });

  const deltaStats = await cache.syncRecentDelta(new Date("2026-12-12T12:00:00"));
  assert.equal(deltaStats.newPatients, 1);
  assert.ok(deltaStats.upsertedCards >= 2);
  assert.equal(cache.searchPatients("ახალაძე")[0]?.id, "p-delta");
  assert.equal(cache.searchPatients("4999/26")[0]?.id, "p-delta");
  assert.equal(cache.getPatientCardBadges("p-1")[0]?.isOpen, false);

  // 2) Instant search live fallback: patient registered 1 second ago (even while lastDeltaSyncMs is fresh!)
  dbPatients.set("p-instant", {
    Ref_Key: "p-instant",
    Description: "კაპანაძე თორნიკე",
    DeletionMark: false,
    ДатаВыбытия: "0001-01-01T00:00:00",
  });
  dbCards.set("c-instant", {
    Ref_Key: "c-instant",
    Пациент_Key: "p-instant",
    НомерКартыПредставление: "5001/26",
    Дата: "2026-12-12T12:01:00",
    ДатаЗакрытия: "0001-01-01T00:00:00",
    ТипМедицинскойКарты_Key: "type-stat",
    бит_СтатусИстории_Key: "st-open",
    DeletionMark: false,
  });

  // Not in memory yet before search:
  assert.equal(cache.searchPatients("კაპანაძე თორნიკე").length, 0);
  const liveByName = await cache.searchPatientsWithLiveFallback("კაპანაძე თორნიკე");
  assert.equal(liveByName.length, 1);
  assert.equal(liveByName[0]?.id, "p-instant");
  assert.equal(liveByName[0]?.cards[0]?.number, "5001/26");

  // Second search hits memory immediately with ZERO extra OData calls!
  const callsBeforeRepeat = odataCallCount;
  const cachedRepeat = await cache.searchPatientsWithLiveFallback("5001/26");
  assert.equal(cachedRepeat[0]?.id, "p-instant");
  assert.equal(odataCallCount, callsBeforeRepeat);

  // 3) Returning patient opens a brand-new stationary card seconds ago -> ensurePatientById(refreshCards: true)
  dbCards.set("c-2-new", {
    Ref_Key: "c-2-new",
    Пациент_Key: "p-2",
    НомерКартыПредставление: "5002/26",
    Дата: "2026-12-12T12:03:00",
    ДатаЗакрытия: "0001-01-01T00:00:00",
    ТипМедицинскойКарты_Key: "type-stat",
    бит_СтатусИстории_Key: "st-open",
    DeletionMark: false,
  });
  const ensuredReturning = await cache.ensurePatientById("p-2", { refreshCards: true });
  assert.equal(ensuredReturning?.id, "p-2");
  const p2Cards = cache.getPatientCardBadges("p-2");
  assert.equal(p2Cards.length, 2);
  assert.equal(p2Cards[0]?.number, "5002/26");
  assert.equal(p2Cards[0]?.isOpen, true);

  // Concurrent/back-to-back call within 3s cooldown uses cached result (0 extra OData calls)
  const callsAfterP2 = odataCallCount;
  await cache.ensurePatientById("p-2", { refreshCards: true });
  assert.equal(odataCallCount, callsAfterP2);

  // 4) Ward movement references a brand-new card & patient admitted seconds ago -> ensureEntitiesById
  dbPatients.set("p-ward-new", {
    Ref_Key: "p-ward-new",
    Description: "წერეთელი დავით",
    DeletionMark: false,
    ДатаВыбытия: "0001-01-01T00:00:00",
  });
  dbCards.set("c-ward-new", {
    Ref_Key: "c-ward-new",
    Пациент_Key: "p-ward-new",
    НомерКартыПредставление: "5003/26",
    Дата: "2026-12-12T12:04:00",
    ДатаЗакрытия: "0001-01-01T00:00:00",
    ТипМедицинскойКарты_Key: "type-stat",
    бит_СтатусИстории_Key: "st-open",
    DeletionMark: false,
  });
  await cache.ensureEntitiesById({ cardIds: ["c-ward-new"] });
  assert.equal(cache.data.patientsById.get("p-ward-new")?.fullName, "წერეთელი დავით");
  assert.equal(cache.data.cardsById.get("c-ward-new")?.number, "5003/26");

  // 5) DeletionMark=true cleanly removes cancelled card/patient without duplicates
  cache.upsertCardRow({ Ref_Key: "c-ward-new", Пациент_Key: "p-ward-new", DeletionMark: true });
  assert.equal(cache.data.cardsById.has("c-ward-new"), false);
  cache.upsertPatientRow({ Ref_Key: "p-ward-new", Description: "წერეთელი დავით", DeletionMark: true });
  assert.equal(cache.data.patientsById.has("p-ward-new"), false);
  assert.equal(cache.searchPatients("წერეთელი").length, 0);
});
