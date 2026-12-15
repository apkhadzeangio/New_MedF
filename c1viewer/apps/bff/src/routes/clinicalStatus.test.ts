import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import {
  ANGIOLOGY_DEPARTMENT_ID, EMPTY_GUID, LAB_SYSTEM_USER_ID, POSTOP_ICU_DEPARTMENT_ID,
  type PatientClinicalStatusResponse,
} from "@1c-to-1r/shared";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { ODataClient } from "../odata/odataClient.ts";
import { guid } from "./performanceHarness.ts";
import { registerClinicalStatusRoutes } from "./clinicalStatus.ts";

const P1 = guid("60100000", 1), P2 = guid("60100000", 2), P_DEL = guid("60100000", 9);
const EP1 = guid("60200000", 1), EP2 = guid("60200000", 2), EP_SENT = guid("60200000", 3), EP_DEL = guid("60200000", 9);
const STAT_TYPE = guid("60300000", 1), STATUS_OPEN = guid("60300000", 2);
const TPL_NOTE = guid("60400000", 1), TPL_F100 = guid("60400000", 2), TPL_CATH = guid("60400000", 3);
const EMP_DOC3 = guid("60500000", 1), CDA_VALID = guid("60550000", 1);
const NOM_CBC = guid("60600000", 1), NOM_ECG = guid("60600000", 2);
const DRUG_IDS = [1, 2, 3, 4, 5].map(i => guid("60700000", i));
const MNN_1 = guid("60710000", 1), SCHED_1 = guid("60720000", 1), ROUTE_1 = guid("60730000", 1), UNIT_1 = guid("60740000", 1);
const DOC_IDS = Array.from({ length: 10 }, (_, i) => guid("60800000", i + 1));
const LAB_DOC_IDS = Array.from({ length: 6 }, (_, i) => guid("60880000", i + 1));
const FORM066_ID = guid("60900000", 1), FORM066_SENT_ID = guid("60900000", 2), FORM066_DISCARDED_ID = guid("60900000", 3);
const ORD_UID_1 = guid("60a00000", 1), ORD_UID_2 = guid("60a00000", 2), ORD_UID_3 = guid("60a00000", 3);

interface HarnessOpts {
  status401Entity?: string;
  fail503Entities?: Set<string>;
  timeoutAllCore?: boolean;
  delayEntity?: string;
  delayMs?: number;
  terralabBarcode?: string;
  onTerraLabRequest?: () => Promise<string | undefined>;
}

async function createClinicalHarness(init: HarnessOpts = {}) {
  const opts: HarnessOpts = { terralabBarcode: "TL-261215-01", ...init, fail503Entities: new Set(init.fail503Entities ?? []) };
  let clockMs = Date.parse("2026-12-15T10:00:00Z");
  const now = () => clockMs;
  const calls: Array<{ entity: string; filter: string; select: string; urlLen: number; rawUrl: string; method: string }> = [];

  const catalogs: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [{ Ref_Key: STAT_TYPE, Description: "სტაციონარი" }],
    Catalog_бит_СтатусыИсторииГоспитализации: [{ Ref_Key: STATUS_OPEN, Description: "ღია" }],
    Catalog_СтруктураПредприятия: [
      { Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false },
      { Ref_Key: POSTOP_ICU_DEPARTMENT_ID, Description: "პოსტოპერაციული ინტენსიური", Parent_Key: EMPTY_GUID, DeletionMark: false },
    ],
    Catalog_ШаблоныМедицинскихДокументов: [
      { Ref_Key: TPL_NOTE, Description: "დღიური", DeletionMark: false },
      { Ref_Key: TPL_F100, Description: "ფორმა IV-100/ა", DeletionMark: false },
      { Ref_Key: TPL_CATH, Description: "კატლაბი ანგიოგრაფია", DeletionMark: false },
    ],
    Catalog_Пользователи: [],
    Catalog_Сотрудники: [{ Ref_Key: EMP_DOC3, Description: "ექიმი ტესტი 3", DeletionMark: false }],
    Catalog_Номенклатура: [
      { Ref_Key: NOM_CBC, Description: "სისხლის საერთო ანალიზი (CBC) 'BL.9.3", DeletionMark: false },
      { Ref_Key: NOM_ECG, Description: "ელექტროკარდიოგრაფია", DeletionMark: false },
    ],
    ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [],
    Catalog_ЕдиницыИзмеренияПоказателей: [], Catalog_исNSCP: [], Catalog_Палаты: [], Catalog_МКБ10: [],
    Catalog_Картотека: [
      { Ref_Key: P1, Description: "სატესტო პაციენტი 1", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
      { Ref_Key: P2, Description: "სატესტო პაციენტი 2", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
    ],
    Catalog_МедицинскиеКарты: [
      { Ref_Key: EP1, Пациент_Key: P1, НомерКартыПредставление: "501/26", Дата: "2026-12-10T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: EP_SENT, Пациент_Key: P1, НомерКартыПредставление: "503/26", Дата: "2026-12-01T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: EP2, Пациент_Key: P2, НомерКартыПредставление: "502/26", Дата: "2026-12-11T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: EP_DEL, Пациент_Key: P_DEL, НомерКартыПредставление: "509/26", Дата: "2026-12-01T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
    ],
  };

  const lazyCatalogRows: Record<string, Array<{ Ref_Key: string; Description: string }>> = {
    Catalog_бит_ЛекарстваМинздрав: DRUG_IDS.map((id, i) => ({ Ref_Key: id, Description: `მედიკამენტი ${i + 1}` })),
    Catalog_ДействующиеВеществаМНН: [{ Ref_Key: MNN_1, Description: "Clopidogrel" }],
    Catalog_ГрафикиНазначений: [{ Ref_Key: SCHED_1, Description: "1x დღეში" }],
    Catalog_СпособыПрименения: [{ Ref_Key: ROUTE_1, Description: "პერორალურად" }],
    Catalog_ЕдиницыИзмерения: [{ Ref_Key: UNIT_1, Description: "მგ" }],
  };

  const fetchImpl = (async (input: string | URL | Request, initReq?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl);
    const entity = decodeURIComponent(url.pathname.replace(/^\/odata\//, "")).replace(/\([^)]*\)/g, "");
    const filter = url.searchParams.get("$filter") ?? "";
    const select = url.searchParams.get("$select") ?? "";
    calls.push({ entity, filter, select, urlLen: rawUrl.length, rawUrl, method: initReq?.method ?? "GET" });

    if (opts.delayEntity === entity && opts.delayMs) await new Promise(r => setTimeout(r, opts.delayMs));
    if (opts.status401Entity === entity) return new Response("Unauthorized", { status: 401 });
    if (opts.timeoutAllCore && !(entity in catalogs)) throw new Error("1C OData timeout after 120000ms");
    if (opts.fail503Entities?.has(entity)) return new Response("Service Unavailable", { status: 503 });

    const json = (value: unknown[]) => new Response(JSON.stringify({ value }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (entity in catalogs) {
      if (entity === "Catalog_Картотека" && filter.includes(P_DEL)) return json([]);
      return json(catalogs[entity]!);
    }
    if (entity in lazyCatalogRows) {
      const guids = new Set([...filter.matchAll(/guid'([^']+)'/gi)].map(m => m[1]!.toLowerCase()));
      return json(lazyCatalogRows[entity]!.filter(r => guids.has(r.Ref_Key.toLowerCase())));
    }
    if (entity === "Document_МедицинскийДокумент") {
      if (filter.includes(EP_SENT)) return json([]);
      return json([
        // Automated lab imports (empty CDA + LAB_SYSTEM_USER_ID) must be filtered out BEFORE slicing!
        ...LAB_DOC_IDS.map((id, i) => ({
          Ref_Key: id, Date: `2026-12-15T0${i}:00:00`, Posted: true,
          ШаблонМедицинскогоДокумента_Key: EMPTY_GUID, CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: LAB_SYSTEM_USER_ID,
        })),
        ...DOC_IDS.map((id, i) => ({
          Ref_Key: id, Date: `2026-12-${String(14 - i).padStart(2, "0")}T12:00:00`, Posted: true,
          ШаблонМедицинскогоДокумента_Key: i === 0 ? TPL_CATH : i === 8 ? TPL_F100 : TPL_NOTE,
          CDAДокумент_Key: CDA_VALID, бит_Автор_Key: EMP_DOC3,
        })),
      ]);
    }
    if (entity === "InformationRegister_СтатусыУслуг") {
      if (filter.includes(EP_SENT)) return json([{ УникальныйИдентификаторУслуги: ORD_UID_3, СтатусУслуги: "Отменена", Номенклатура_Key: NOM_ECG }]);
      return json([
        { УникальныйИдентификаторУслуги: ORD_UID_1, СтатусУслуги: "Назначена", Номенклатура_Key: NOM_CBC, ЦИТО: true, ЗапланированноеВремя: "2026-12-15T08:00:00", Документ: DOC_IDS[0], Документ_Type: "StandardODATA.Document_МедицинскийДокумент" },
        { УникальныйИдентификаторУслуги: ORD_UID_2, СтатусУслуги: "Выполнена", Номенклатура_Key: NOM_ECG, ДатаВыполнения: "2026-12-14T15:00:00", Документ: DOC_IDS[1], Документ_Type: "StandardODATA.Document_МедицинскийДокумент" },
      ]);
    }
    if (entity === "Document_Форма066у") {
      if (filter.includes(EP_SENT)) {
        return json([
          { Ref_Key: FORM066_DISCARDED_ID, Date: "2026-12-06T12:00:00", Posted: false, бит_ОтброшеннаяИстория: true },
          { Ref_Key: FORM066_SENT_ID, Date: "2026-12-05T10:00:00", Posted: true, бит_EHRID: "EHR-OK-1", бит_ДатаУспешнойОтправки: "2026-12-05T11:00:00", бит_СтатусИстории_Key: STATUS_OPEN, бит_ОтброшеннаяИстория: false },
        ]);
      }
      return json([
        { Ref_Key: FORM066_DISCARDED_ID, Date: "2026-12-15T09:00:00", Posted: true, бит_EHRID: "DISCARDED-EHR", бит_ОтброшеннаяИстория: true },
        { Ref_Key: FORM066_ID, Date: "2026-12-14T12:00:00", Posted: false, бит_EHRID: "", бит_ДатаУспешнойОтправки: "0001-01-01T00:00:00", бит_СтатусИстории_Key: STATUS_OPEN, бит_ОтброшеннаяИстория: false },
      ]);
    }
    if (entity === "Document_ВыпискаИзСтационара") {
      return json([
        { Ref_Key: guid("60d00000", 2), Date: "2026-12-15T08:00:00", Posted: false, Комментарий: "draft" },
        { Ref_Key: guid("60d00000", 1), Date: "2026-12-14T16:00:00", Posted: true, ДатаВыписки: "2026-12-14T16:00:00", бит_Заблокировано: false, Комментарий: "გაწერის მზადება" },
      ]);
    }
    if (entity === "Document_ПереводПациентаВДругоеОтделение") {
      return json([{ Ref_Key: guid("60e00000", 1), Date: "2026-12-12T18:00:00", Posted: true, ПодразделениеПриемник_Key: POSTOP_ICU_DEPARTMENT_ID, Статус: "Выполнен", Комментарий: "ოპერაციის შემდეგ" }]);
    }
    if (entity === "InformationRegister_ДанныеПациентовСтационар_RecordType/SliceLast") {
      return json([{ Period: "2026-12-14T09:00:00", Состояние: "СреднейТяжести", Транспортабельность: "НаКаталке", ТребуетсяЛН: true }]);
    }
    if (entity === "InformationRegister_бит_ЛекарственныеНазначения") {
      const guids = new Set([...filter.matchAll(/guid'([^']+)'/gi)].map(m => m[1]!.toLowerCase()));
      if (!guids.has(DOC_IDS[0]!)) return json([]);
      return json(DRUG_IDS.map((drugId, i) => ({
        МедицинскийДокумент_Key: DOC_IDS[0], Назначение: drugId, Назначение_Type: "StandardODATA.Catalog_бит_ЛекарстваМинздрав",
        Идентификатор: `med-${i + 1}`, ДействующееВещество_Key: MNN_1, ГрафикНазначения_Key: SCHED_1,
        СпособПрименения_Key: ROUTE_1, ЕдиницаИзмерения_Key: UNIT_1, РазоваяДозаНазначено: 75, ЛекарствЗаКурсЛечения: 750,
        ДатаНачалаНазначения: "2026-12-13T00:00:00", ДатаОкончанияНазначения: "2026-12-20T00:00:00", НомерРецепта: `RX-${i + 1}`, UNID: `U-${i + 1}`,
      })));
    }
    if (entity === "InformationRegister_бит_ДополнительныеДанныеМедДокумента") {
      const guids = new Set([...filter.matchAll(/guid'([^']+)'/gi)].map(m => m[1]!.toLowerCase()));
      const out = [];
      if (guids.has(DOC_IDS[0]!)) out.push({ МедицинскийДокумент_Key: DOC_IDS[0], Радиация: "     109,89     მკზვ", ФИОВрача3_Key: EMP_DOC3 });
      if (guids.has(DOC_IDS[1]!)) out.push({ МедицинскийДокумент_Key: DOC_IDS[1], Радиация: "  40,11  მკზვ" });
      return json(out);
    }
    if (entity === "InformationRegister_бит_НумерацияМД") {
      const guids = new Set([...filter.matchAll(/guid'([^']+)'/gi)].map(m => m[1]!.toLowerCase()));
      return json(guids.has(DOC_IDS[8]!) ? [{ Документ_Key: DOC_IDS[8], Номер: "IV-100/88", ДатаСоздания: "2026-12-14T11:00:00" }] : []);
    }
    if (entity === "InformationRegister_бит_РеестрЗаказов") {
      const barcode = (await opts.onTerraLabRequest?.()) ?? opts.terralabBarcode;
      return json([{ Period: "2026-12-15T08:15:00", УникальныйИдентификаторУслуги: ORD_UID_1, ШтрихКодБиоматериала: barcode, Статус: "Зарегистрирован" }]);
    }
    if (entity === "InformationRegister_бит_ИсторияОбменаМинздрав") {
      return json([{ Period: "2026-12-14T13:00:00", Документ: FORM066_ID, УспешнаяОтправка: false, ОтветСодержитОшибки: true, ТекстОшибки: "ვალიდაციის შეცდომა" }]);
    }
    return json([]);
  }) as typeof fetch;

  const odata = new ODataClient({ baseUrl: "http://mock-1c/odata", username: "u", password: "p", maxRetries: 0, fetchImpl, logger: { info() {}, warn() {}, error() {} } });
  const cache = new ReferenceCache(odata);
  await cache.refreshAll();
  calls.length = 0;

  const app = Fastify({ logger: false });
  registerClinicalStatusRoutes(app, { cache, odata, now });
  return { app, calls, opts, advanceMs: (ms: number) => { clockMs += ms; } };
}

test("clinical-status happy path: C1 Документ link, M1 lab filter, M2 discarded 066 + Posted discharge, IIS chunk<=4, 60s cache, dedupe", async () => {
  const { app, calls, opts, advanceMs } = await createClinicalHarness({ delayEntity: "Document_Форма066у", delayMs: 25 });

  const [r1, r2] = await Promise.all([
    app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` }),
    app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` }),
  ]);
  assert.equal(r1.statusCode, 200);
  assert.equal(r2.statusCode, 200);
  const body = r1.json<PatientClinicalStatusResponse>();
  assert.equal(body.fromCache, false);
  assert.deepEqual(body.warnings, []);
  assert.equal(body.orders[0]!.documentId, DOC_IDS[0]); // C1: prefers Документ over МедицинскийДокумент_Key
  assert.equal(body.orders[0]!.terralabBarcode, "TL-261215-01");
  assert.equal(body.dischargeEhr.ehrState, "error"); // M2: discarded Form 066 ignored!
  assert.equal(body.dischargeEhr.dischargeComment, "გაწერის მზადება"); // M2: Posted discharge beats newer unposted draft
  assert.equal(body.dischargeEhr.form100Number, "IV-100/88");
  assert.equal(body.radiation.totalMicroSv, 150);
  assert.equal(body.radiation.records[0]!.thirdDoctorName, "ექიმი ტესტი 3");
  assert.equal(body.transfers[0]!.destinationDepartmentName, "პოსტოპერაციული ინტენსიური");

  // Verify C1/M1/M2 $select fields & strict 1C/IIS invariants
  const orderCall = calls.find(c => c.entity === "InformationRegister_СтатусыУслуг")!;
  assert.ok(
    orderCall.select.includes("Документ")
    && orderCall.select.includes("Документ_Type")
    && !orderCall.select.includes("Заказ")
    && !orderCall.select.includes("МедицинскийДокумент_Key")
  );
  const f066Call = calls.find(c => c.entity === "Document_Форма066у")!;
  assert.ok(f066Call.select.includes("бит_ОтброшеннаяИстория"));

  for (const c of calls) {
    assert.equal(c.method, "GET");
    assert.ok(c.urlLen <= 2040, `URL exceeded 2040 chars on ${c.entity}: ${c.urlLen}`);
    assert.ok(!c.rawUrl.includes("$orderby"), `Forbidden $orderby on ${c.entity}`);
    assert.ok(!c.filter.toLowerCase().includes("cast("), `Forbidden cast() on ${c.entity}`);
    const guidMatches = c.filter.match(/guid'[0-9a-f-]+'/gi) ?? [];
    assert.ok(guidMatches.length <= 4, `Chunk > 4 GUIDs (${guidMatches.length}) on ${c.entity}`);
  }
  // M1: 6 automated lab docs excluded -> 10 clinical docs = 3 chunks (4+4+2), zero lab GUIDs in med queries!
  const medCalls = calls.filter(c => c.entity === "InformationRegister_бит_ЛекарственныеНазначения");
  assert.equal(medCalls.length, 3);
  assert.ok(medCalls.every(c => !c.filter.includes("60880000")));
  assert.equal(calls.filter(c => c.entity === "Catalog_бит_ЛекарстваМинздрав").length, 2);
  assert.equal(calls.filter(c => c.entity === "Document_Форма066у").length, 1);

  // 60s cache hit + refresh=1 reuses 6h lazy catalog cache
  const countAfterFirst = calls.length;
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` })).json<PatientClinicalStatusResponse>().fromCache, true);
  assert.equal(calls.length, countAfterFirst);

  opts.delayMs = 0;
  const drugCallsBefore = calls.filter(c => c.entity === "Catalog_бит_ЛекарстваМинздрав").length;
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status?refresh=1` })).json<PatientClinicalStatusResponse>().fromCache, false);
  assert.equal(calls.filter(c => c.entity === "Catalog_бит_ЛекарстваМинздрав").length, drugCallsBefore);

  // Conditional skipping when Form 066 is EHR-sent (even with newer discarded draft) & only cancelled orders
  calls.length = 0;
  advanceMs(130_000);
  const rSent = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP_SENT}/clinical-status` });
  assert.equal(rSent.statusCode, 200);
  assert.equal(rSent.json<PatientClinicalStatusResponse>().dischargeEhr.ehrState, "sent");
  assert.equal(calls.filter(c => c.entity === "InformationRegister_бит_РеестрЗаказов").length, 0);
  assert.equal(calls.filter(c => c.entity === "InformationRegister_бит_ИсторияОбменаМинздрав").length, 0);
});

test("clinical-status guards & Minors #1/#4: deleted patient 404, cross-patient 404, 401, refresh cache eviction, RecentGlobalCache gen guard", async () => {
  const { app, calls, opts } = await createClinicalHarness();

  // Bad GUIDs -> 400; deleted/missing patient (even when card exists) -> 404 "პაციენტი ვერ მოიძებნა"
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/bad/episodes/${EP1}/clinical-status` })).statusCode, 400);
  const delPat = await app.inject({ method: "GET", url: `/api/patients/${P_DEL}/episodes/${EP_DEL}/clinical-status` });
  assert.equal(delPat.statusCode, 404);
  assert.equal(delPat.json<{ error: string }>().error, "პაციენტი ვერ მოიძებნა");

  // Cross-patient isolation -> 404
  calls.length = 0;
  const cross = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP2}/clinical-status` });
  assert.equal(cross.statusCode, 404);
  assert.equal(cross.json<{ error: string }>().error, "ისტორია ამ პაციენტს არ ეკუთვნის");
  assert.equal(calls.length, 0);

  // 401 on optional register propagates HTTP 401
  opts.status401Entity = "InformationRegister_бит_РеестрЗаказов";
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` })).statusCode, 401);
  opts.status401Entity = undefined;

  // Partial failure -> 200 with warning & NOT cached; recovery succeeds with 0 warnings
  opts.fail503Entities!.add("InformationRegister_бит_ДополнительныеДанныеМедДокумента");
  const rPartial = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` });
  assert.equal(rPartial.statusCode, 200);
  assert.ok(rPartial.json<PatientClinicalStatusResponse>().warnings.some(w => w.includes("რადიაციის")));
  opts.fail503Entities!.clear();
  const rClean = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` });
  assert.equal(rClean.statusCode, 200);
  assert.deepEqual(rClean.json<PatientClinicalStatusResponse>().warnings, []);

  // Minor #1: forceRefresh evicts stale cache immediately (if refresh fails with 504, next non-refresh hits live instead of serving stale cache)
  opts.timeoutAllCore = true;
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status?refresh=1` })).statusCode, 504);
  opts.timeoutAllCore = false;
  const rPostFail = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` });
  assert.equal(rPostFail.statusCode, 200);
  assert.equal(rPostFail.json<PatientClinicalStatusResponse>().fromCache, false);
});

test("Minor #4 RecentGlobalCache generation counter: slow stale TerraLab fetch cannot overwrite fresher forceRefresh result", async () => {
  let reqCount = 0;
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>(r => { releaseSlow = r; });
  const { app, advanceMs } = await createClinicalHarness({
    onTerraLabRequest: async () => {
      reqCount++;
      if (reqCount === 1) { await slowGate; return "TL-STALE"; }
      return "TL-FRESH";
    },
  });

  // Start slow non-refresh request (gen=0)
  const slowReq = app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` });
  await new Promise(r => setTimeout(r, 15));
  // Concurrent forceRefresh bumps RecentGlobalCache gen=1 and finishes immediately with TL-FRESH
  const freshRes = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status?refresh=1` });
  assert.equal(freshRes.json<PatientClinicalStatusResponse>().orders[0]!.terralabBarcode, "TL-FRESH");
  // Release slow request -> must NOT overwrite TL-FRESH in RecentGlobalCache!
  releaseSlow();
  await slowReq;
  // Expire 60s episode cache (but NOT 2m TerraLab cache!) -> next episode fetch must still read TL-FRESH
  advanceMs(65_000);
  const afterRes = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/clinical-status` });
  assert.equal(afterRes.json<PatientClinicalStatusResponse>().orders[0]!.terralabBarcode, "TL-FRESH");
});
