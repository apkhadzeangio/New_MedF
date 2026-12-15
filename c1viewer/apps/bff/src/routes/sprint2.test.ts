import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import {
  EMPTY_GUID,
  type PatientDiagnosesResponse,
  type PatientDocumentsResponse,
} from "@1c-to-1r/shared";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import { ODataClient } from "../odata/odataClient.ts";
import { registerDiagnosisRoutes } from "./diagnoses.ts";
import { registerDocumentRoutes } from "./documents.ts";
import { guid } from "./performanceHarness.ts";

const P1 = guid("10400000", 1);
const P2 = guid("10400000", 2);
const E1_A = guid("11400000", 1);
const E1_B = guid("11400000", 2);
const E2_A = guid("11400000", 3);
const ICD_1 = guid("15400000", 1);
const ICD_2 = guid("15400000", 2);
const ICD_3 = guid("15400000", 3);
const STAT_TYPE = guid("40400000", 1);
const STATUS_OPEN = guid("41400000", 1);
const DOC_USER = guid("50400000", 1);

const TPL_CATHLAB = guid("24000000", 1);
const TPL_PREOP_ANES = guid("24000000", 2);
const TPL_PROC = guid("24000000", 3);
const TPL_NOTE = guid("24000000", 4);
const TPL_ORDER = guid("24000000", 5);

async function createSprint2Harness(opts?: { diagDelayMs?: number }) {
  let clockMs = Date.parse("2026-12-15T08:00:00Z");
  const now = () => clockMs;
  const advanceMs = (ms: number) => {
    clockMs += ms;
  };
  let diagTextP1 = "მთავარი დიაგნოზი V1";
  const calls: Array<{ entity: string; filter: string }> = [];

  const CATHLAB_DOC_ID = guid("68000000", 1);
  const PREOP_ANES_ID = guid("68000000", 2);
  const PROC_IDS = [guid("68000000", 10), guid("68000000", 11), guid("68000000", 12)];
  const NOTE_IDS = Array.from({ length: 6 }, (_, i) => guid("68000000", 20 + i));

  const medDocs = [
    { Ref_Key: CATHLAB_DOC_ID, Date: "2026-12-10T11:00:00", Number: "1", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1_A, ШаблонМедицинскогоДокумента_Key: TPL_CATHLAB, CDAДокумент_Key: guid("78000000", 1), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
    { Ref_Key: PREOP_ANES_ID, Date: "2026-12-12T15:00:00", Number: "2", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1_A, ШаблонМедицинскогоДокумента_Key: TPL_PREOP_ANES, CDAДокумент_Key: guid("78000000", 2), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
    ...PROC_IDS.map((id, i) => ({
      Ref_Key: id, Date: `2026-12-1${i + 1}T12:00:00`, Number: String(10 + i), DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1_A, ШаблонМедицинскогоДокумента_Key: TPL_PROC, CDAДокумент_Key: guid("78000000", 10 + i), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER,
    })),
    ...NOTE_IDS.map((id, i) => ({
      Ref_Key: id, Date: `2026-12-14T0${i}:00:00`, Number: String(20 + i), DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1_A, ШаблонМедицинскогоДокумента_Key: TPL_NOTE, CDAДокумент_Key: guid("78000000", 20 + i), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER,
    })),
    { Ref_Key: guid("68000000", 40), Date: "2026-12-14T18:00:00", Number: "40", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1_A, ШаблонМедицинскогоДокумента_Key: TPL_ORDER, CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
  ];

  const catalogs: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [{ Ref_Key: STAT_TYPE, Description: "სტაციონარული", DeletionMark: false }],
    Catalog_бит_СтатусыИсторииГоспитализации: [{ Ref_Key: STATUS_OPEN, Description: "ღია", DeletionMark: false }],
    Catalog_СтруктураПредприятия: [],
    Catalog_ШаблоныМедицинскихДокументов: [
      { Ref_Key: TPL_CATHLAB, Description: "ოპერაციის ოქმი კატლაბი 2", DeletionMark: false },
      { Ref_Key: TPL_PREOP_ANES, Description: "ანესთეზიოლოგის წინასაოპერაციო ჩანაწერი", DeletionMark: false },
      { Ref_Key: TPL_PROC, Description: "ჰემოდიალიზი", DeletionMark: false },
      { Ref_Key: TPL_NOTE, Description: "პაციენტი გასინჯვის ფურცელი (დღიური)", DeletionMark: false },
      { Ref_Key: TPL_ORDER, Description: "მომსახურებების დანიშვნა", DeletionMark: false },
    ],
    Catalog_Пользователи: [{ Ref_Key: DOC_USER, Description: "ექიმი ტესტი", DeletionMark: false }],
    Catalog_Сотрудники: [],
    Catalog_Номенклатура: [],
    ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [],
    Catalog_ЕдиницыИзмеренияПоказателей: [],
    Catalog_Палаты: [],
    Catalog_МКБ10: [
      { Ref_Key: ICD_1, Code: "I70.2", Description: "ათეროსკლეროზი (I70.2)", DeletionMark: false },
      { Ref_Key: ICD_2, Code: "I10", Description: "ჰიპერტენზია (I10)", DeletionMark: false },
      { Ref_Key: ICD_3, Code: "I83.9", Description: "ვარიკოზი (I83.9)", DeletionMark: false },
    ],
    Catalog_Картотека: [
      { Ref_Key: P1, Description: "პაციენტი ა", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
      { Ref_Key: P2, Description: "პაციენტი ბ", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
    ],
    Catalog_МедицинскиеКарты: [
      { Ref_Key: E1_A, Пациент_Key: P1, НомерКартыПредставление: "6001/26", Дата: "2026-12-10T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: E1_B, Пациент_Key: P1, НомерКартыПредставление: "5001/26", Дата: "2026-09-01T09:00:00", ДатаЗакрытия: "2026-09-05T12:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: E2_A, Пациент_Key: P2, НомерКартыПредставление: "6002/26", Дата: "2026-12-12T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
    ],
  };

  const odata = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const u = new URL(String(input));
      const entity = decodeURIComponent(u.pathname.split("/odata/standard.odata/")[1] ?? "");
      const filter = u.searchParams.get("$filter") ?? "";
      calls.push({ entity, filter });

      if (entity === "InformationRegister_СведенияОДиагнозахПациентов_RecordType") {
        if (opts?.diagDelayMs) await new Promise(r => setTimeout(r, opts.diagDelayMs));
        if (filter.includes(P1)) {
          return new Response(
            JSON.stringify({
              value: [
                { Period: "2026-12-12T10:00:00", Recorder: guid("90000000", 1), Recorder_Type: "StandardODATA.Document_Форма066у", LineNumber: 1, Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1_A, ТипДиагноза: "Основной", Диагноз_Key: ICD_1, ДиагнозПроизвольно: diagTextP1 },
                { Period: "2026-09-03T10:00:00", Recorder: guid("90000000", 2), Recorder_Type: "StandardODATA.Document_Форма066у", LineNumber: 1, Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1_B, ТипДиагноза: "Основной", Диагноз_Key: ICD_2, ДиагнозПроизвольно: "წინა ისტორიის დიაგნოზი" },
              ],
            }),
            { status: 200 }
          );
        }
        if (filter.includes(P2)) {
          return new Response(
            JSON.stringify({
              value: [
                { Period: "2026-12-13T10:00:00", Recorder: guid("90000000", 3), Recorder_Type: "StandardODATA.Document_Форма066у", LineNumber: 1, Active: true, Пациент_Key: P2, МедицинскаяКарта_Key: E2_A, ТипДиагноза: "Основной", Диагноз_Key: ICD_3, ДиагнозПроизвольно: "მეორე პაციენტის დიაგნოზი" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      if (entity === "Document_Госпитализация") {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      if (entity === "Document_МедицинскийДокумент") {
        return new Response(JSON.stringify({ value: medDocs }), { status: 200 });
      }
      return new Response(JSON.stringify({ value: catalogs[entity] ?? [] }), { status: 200 });
    },
  });

  const cache = new ReferenceCache(odata);
  await cache.refreshAll();
  const app = Fastify({ logger: false });
  registerDiagnosisRoutes(app, { cache, odata, now });
  registerDocumentRoutes(app, { cache, odata, templateCategories: new TemplateCategoryRegistry(), now });
  await app.ready();
  calls.length = 0;

  return {
    app, calls, advanceMs,
    setDiagTextP1: (s: string) => { diagTextP1 = s; },
    CATHLAB_DOC_ID, PREOP_ANES_ID, PROC_IDS, NOTE_IDS,
  };
}

test("Diagnoses: 30s per-patient cache serves episode=<id> & episode=all with 0 extra OData calls, dedupes in-flight, bypasses on refresh=1, and isolates patients", async () => {
  const h = await createSprint2Harness({ diagDelayMs: 20 });
  try {
    // 3 parallel requests for same patient share ONE OData round (2 GETs: register + hospitalizations)
    const [r1, r2, r3] = await Promise.all([
      h.app.inject({ method: "GET", url: `/api/patients/${P1}/diagnoses?episode=${E1_A}` }),
      h.app.inject({ method: "GET", url: `/api/patients/${P1}/diagnoses?episode=${E1_B}` }),
      h.app.inject({ method: "GET", url: `/api/patients/${P1}/diagnoses?episode=all` }),
    ]);
    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    assert.equal(r3.statusCode, 200);
    assert.equal(h.calls.length, 2, "3 concurrent diagnosis requests for same patient must share 1 OData round (2 GETs)");

    const b1 = r1.json() as PatientDiagnosesResponse;
    const b2 = r2.json() as PatientDiagnosesResponse;
    const bAll = r3.json() as PatientDiagnosesResponse;
    assert.ok(b1.fetchedAt);
    assert.deepEqual(b1.items.map(i => i.icd10Code), ["I70.2"]);
    assert.deepEqual(b2.items.map(i => i.icd10Code), ["I10"]);
    assert.equal(bAll.items.length, 2);

    // Switching episode / tabs within 30s -> 0 extra OData calls!
    h.calls.length = 0;
    h.advanceMs(15_000);
    const hit = (await h.app.inject({ method: "GET", url: `/api/patients/${P1}/diagnoses` })).json() as PatientDiagnosesResponse;
    assert.equal(hit.items.length, 2);
    assert.equal(h.calls.length, 0);

    // Zero cross-patient leakage: Patient 2 returns only Patient 2's diagnoses
    const p2Res = (await h.app.inject({ method: "GET", url: `/api/patients/${P2}/diagnoses?episode=${E2_A}` })).json() as PatientDiagnosesResponse;
    assert.deepEqual(p2Res.items.map(i => i.icd10Code), ["I83.9"]);
    assert.equal(p2Res.patientId, P2);

    // ?refresh=1 bypasses 30s cache and picks up fresh text + new fetchedAt
    h.calls.length = 0;
    h.setDiagTextP1("განახლებული დიაგნოზი V2");
    h.advanceMs(2_000);
    const refreshed = (await h.app.inject({ method: "GET", url: `/api/patients/${P1}/diagnoses?episode=${E1_A}&refresh=1` })).json() as PatientDiagnosesResponse;
    assert.equal(h.calls.length, 2);
    assert.equal(refreshed.items[0]?.description, "განახლებული დიაგნოზი V2");
    assert.notEqual(refreshed.fetchedAt, b1.fetchedAt);
  } finally {
    await h.app.close();
  }
});

test("Documents mode=summary: Day 3 pre-op anesthesia sheet does NOT evict Day 1 Cathlab op protocol, preserves პროცედურა & newest 5 notes, with 0 СтатусыУслуг calls", async () => {
  const h = await createSprint2Harness();
  try {
    const res = await h.app.inject({
      method: "GET",
      url: `/api/patients/${P1}/documents?episode=${E1_A}&mode=summary`,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as PatientDocumentsResponse;
    const ids = new Set(body.documents.map(d => d.id));

    assert.equal(h.calls.filter(c => c.entity === "InformationRegister_СтатусыУслуг").length, 0);
    assert.equal(body.summaryOnly, true);
    assert.ok(ids.has(h.CATHLAB_DOC_ID), "Day 1 ოპერაციის ოქმი კატლაბი 2 must NOT be evicted by Day 3 pre-op anesthesia sheet");
    assert.ok(ids.has(h.PREOP_ANES_ID), "Newest pre-op sheet must also remain linked");
    for (const pid of h.PROC_IDS) {
      assert.ok(ids.has(pid), `Procedure doc ${pid} (პროცედურა) must be preserved`);
    }
    // Newest 5 of the 6 daily notes preserved (NOTE_IDS[1..5])
    for (const nid of h.NOTE_IDS.slice(1)) {
      assert.ok(ids.has(nid), `Newest 5 clinical notes must be preserved (${nid})`);
    }
  } finally {
    await h.app.close();
  }
});
