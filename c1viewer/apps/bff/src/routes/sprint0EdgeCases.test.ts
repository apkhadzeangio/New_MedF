import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import {
  ANGIOLOGY_DEPARTMENT_ID,
  EMPTY_GUID,
  LAB_SYSTEM_USER_ID,
  type MedicalDocumentItem,
  type PatientLabsResponse,
  type WardListResponse,
} from "@1c-to-1r/shared";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import { ODataClient } from "../odata/odataClient.ts";
import { registerDocumentRoutes, selectSummaryDocuments } from "./documents.ts";
import { registerLabRoutes } from "./labs.ts";
import { registerWardRoutes } from "./wards.ts";
import { createPerformanceHarness, guid, TEST_IDS } from "./performanceHarness.ts";

const MED_DOC_TYPE = "StandardODATA.Document_МедицинскийДокумент";
const P_CRP = guid("30100000", 1);
const P_TSH = guid("30100000", 2);
const P_GLUC = guid("30100000", 3);
const P_CREA = guid("30100000", 4);
const U_MGL = guid("31100000", 1);
const U_MIU = guid("31100000", 2);
const U_MMOL = guid("31100000", 3);
const U_UMOL = guid("31100000", 4);
const TPL_LAB = guid("20100000", 1);
const TPL_URINE = guid("20100000", 2);
const TPL_PREOP = guid("20100000", 3);
const TPL_ORDER = guid("20100000", 4);
const STAT_TYPE = guid("40100000", 1);
const STATUS_OPEN = guid("41100000", 1);
const DOC_USER = guid("50100000", 1);

async function createEdgeCaseApp(fixture: {
  medDocs: Array<Record<string, unknown>>;
  labRegs: Array<Record<string, unknown>>;
  movements?: Array<Record<string, unknown>>;
  cdaBodies?: Map<string, () => Response>;
}) {
  const PAT = guid("10100000", 1);
  const EP = guid("11100000", 1);
  const ROOM = guid("12100000", 1);
  const calls: Array<{ entity: string; filter: string }> = [];

  const catalogs: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [{ Ref_Key: STAT_TYPE, Description: "სტაციონარული", DeletionMark: false }],
    Catalog_бит_СтатусыИсторииГоспитализации: [{ Ref_Key: STATUS_OPEN, Description: "ღია", DeletionMark: false }],
    Catalog_СтруктураПредприятия: [
      { Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false },
    ],
    Catalog_ШаблоныМедицинскихДокументов: [
      { Ref_Key: TPL_LAB, Description: "C-რეაქტიული ცილა (CRP)", DeletionMark: false },
      { Ref_Key: TPL_URINE, Description: "შარდის საერთო ანალიზი (Urinalisys)", DeletionMark: false },
      { Ref_Key: TPL_PREOP, Description: "წინასაოპერაციო ეპიკრიზი (ანგიოლოგია)", DeletionMark: false },
      { Ref_Key: TPL_ORDER, Description: "მომსახურებების დანიშვნა", DeletionMark: false },
    ],
    Catalog_Пользователи: [
      { Ref_Key: DOC_USER, Description: "ექიმი ტესტი", DeletionMark: false },
      { Ref_Key: LAB_SYSTEM_USER_ID, Description: "<Не указан>", DeletionMark: false },
    ],
    Catalog_Сотрудники: [],
    Catalog_Номенклатура: [],
    ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [
      { Ref_Key: P_CRP, Description: "C-რეაქტიული ცილა (CRP)", DeletionMark: false },
      { Ref_Key: P_TSH, Description: "თირეოტროპული ჰორმონი (TSH)", DeletionMark: false },
      { Ref_Key: P_GLUC, Description: "გლუკოზა (GLUC)", DeletionMark: false },
      { Ref_Key: P_CREA, Description: "კრეატინინი სისხლში (CREA)", DeletionMark: false },
    ],
    Catalog_ЕдиницыИзмеренияПоказателей: [
      { Ref_Key: U_MGL, Description: "mg/L", DeletionMark: false },
      { Ref_Key: U_MIU, Description: "mIU/L", DeletionMark: false },
      { Ref_Key: U_MMOL, Description: "mmol/L", DeletionMark: false },
      { Ref_Key: U_UMOL, Description: "µmol/L", DeletionMark: false },
    ],
    Catalog_Палаты: [{ Ref_Key: ROOM, Description: "პალატა 01", Палата: "1", Отделение_Key: ANGIOLOGY_DEPARTMENT_ID, DeletionMark: false }],
    Catalog_МКБ10: [],
    Catalog_Картотека: [{ Ref_Key: PAT, Description: "პაციენტი ტესტი", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false }],
    Catalog_МедицинскиеКарты: [{
      Ref_Key: EP, Пациент_Key: PAT, НомерКартыПредставление: "5001/26",
      Дата: "2026-12-01T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00",
      ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false,
    }],
  };

  const extractGuids = (filter: string, field: string) =>
    [...filter.matchAll(new RegExp(`${field} eq guid'([^']+)'`, "gi"))].map(m => m[1]!.toLowerCase());

  const odata = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    maxRetries: 0,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const u = new URL(String(input));
      const rawEntity = decodeURIComponent(u.pathname.split("/odata/standard.odata/")[1] ?? "");
      const filter = u.searchParams.get("$filter") ?? "";
      calls.push({ entity: rawEntity, filter });

      if (rawEntity.startsWith("Catalog_CDAДокументы(")) {
        const m = rawEntity.match(/guid'([^']+)'/i);
        const handler = m?.[1] ? fixture.cdaBodies?.get(m[1].toLowerCase()) : undefined;
        if (handler) return handler();
        return new Response(JSON.stringify({ Ref_Key: m?.[1] ?? "", ТелоДокумента_Base64Data: "" }), { status: 200 });
      }
      if (rawEntity.includes("ДвижениеПациентовВСтационаре")) {
        return new Response(JSON.stringify({ value: fixture.movements ?? [] }), { status: 200 });
      }
      if (rawEntity === "InformationRegister_ПоказателиЗдоровья_RecordType") {
        return new Response(JSON.stringify({ value: fixture.labRegs }), { status: 200 });
      }
      if (rawEntity === "Document_МедицинскийДокумент") {
        const refIds = new Set(extractGuids(filter, "Ref_Key"));
        const onlyDel = filter.includes("DeletionMark eq true");
        const onlyAct = filter.includes("DeletionMark eq false");
        const value = fixture.medDocs.filter(d => {
          if (refIds.size && !refIds.has(String(d.Ref_Key))) return false;
          if (onlyDel && !d.DeletionMark) return false;
          if (onlyAct && d.DeletionMark) return false;
          return true;
        });
        return new Response(JSON.stringify({ value }), { status: 200 });
      }
      return new Response(JSON.stringify({ value: catalogs[rawEntity] ?? [] }), { status: 200 });
    },
  });

  const cache = new ReferenceCache(odata);
  await cache.refreshAll();
  const app = Fastify({ logger: false });
  registerLabRoutes(app, { cache, odata });
  registerDocumentRoutes(app, { cache, odata, templateCategories: new TemplateCategoryRegistry() });
  registerWardRoutes(app, { cache, odata, now: () => Date.parse("2026-12-15T08:00:00Z") });
  await app.ready();
  calls.length = 0;
  return { app, calls, PAT, EP, ROOM };
}

test("C1: episode with 0 pinned biomarkers includes true previous (Day8=50) for CRP instead of skipping to Day2=100", async () => {
  const PAT = guid("10100000", 1);
  const EP = guid("11100000", 1);
  const d1 = guid("63000000", 1);
  const d2 = guid("63000000", 2);
  const d8 = guid("63000000", 8);
  const d10 = guid("63000000", 10);

  const mkDoc = (id: string, dt: string, crpVal: string, withTsh = false) => ({
    Ref_Key: id, Date: dt, DeletionMark: false, МедицинскаяКарта_Key: EP, Пациент_Key: PAT,
    ШаблонМедицинскогоДокумента_Key: TPL_LAB, CDAДокумент_Key: EMPTY_GUID,
    ПоказателиЗдоровья: [
      { LineNumber: 1, Показатель_Key: P_CRP, Значение: crpVal, ЗначениеМинимум: "0", ЗначениеМаксимум: "5", бит_ЕстьОтклонениеОтНормы: Number(crpVal) > 5 },
      ...(withTsh ? [{ LineNumber: 2, Показатель_Key: P_TSH, Значение: "9.5", ЗначениеМинимум: "0.4", ЗначениеМаксимум: "4.0", бит_ЕстьОтклонениеОтНормы: true }] : []),
    ],
  });
  const mkReg = (docId: string, dt: string, paramId: string, unitId: string, val: string, min: string, max: string) => ({
    Recorder: docId, Recorder_Type: MED_DOC_TYPE, Period: dt, LineNumber: 1, Active: true,
    МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ВидРезультата_Key: paramId, ЕдиницаИзмерения_Key: unitId,
    ЗначениеПоказателяЗдоровья: val, ЗначениеПоказателяЗдоровьяМинимум: min, ЗначениеПоказателяЗдоровьяМаксимум: max, Флаг: "",
  });

  const h = await createEdgeCaseApp({
    medDocs: [
      mkDoc(d1, "2026-12-01T08:00:00", "120"),
      mkDoc(d2, "2026-12-02T08:00:00", "100", true),
      mkDoc(d8, "2026-12-08T08:00:00", "50"),
      mkDoc(d10, "2026-12-10T08:00:00", "2"),
    ],
    labRegs: [
      mkReg(d1, "2026-12-01T08:00:00", P_CRP, U_MGL, "120", "0", "5"),
      mkReg(d2, "2026-12-02T08:00:00", P_CRP, U_MGL, "100", "0", "5"),
      mkReg(d2, "2026-12-02T08:00:00", P_TSH, U_MIU, "9.5", "0.4", "4.0"),
      mkReg(d8, "2026-12-08T08:00:00", P_CRP, U_MGL, "50", "0", "5"),
      mkReg(d10, "2026-12-10T08:00:00", P_CRP, U_MGL, "2", "0", "5"),
    ],
  });
  try {
    const res = await h.app.inject({ method: "GET", url: `/api/patients/${PAT}/labs?episode=${EP}&mode=summary` });
    const body = res.json() as PatientLabsResponse;
    const crpVals = body.points.filter(p => p.parameterId === P_CRP).map(p => p.value);
    assert.deepEqual(crpVals.slice(-2), ["50", "2"], "CRP previous must be Day8=50 (never skipped to Day2=100)");
    assert.equal(body.summaryOnly, true, "Day1 doc should still be skipped");
  } finally {
    await h.app.close();
  }
});

test("C2: mode=summary&refresh=1 invalidates cached mode=full on BOTH /labs and /documents", async () => {
  const h = await createPerformanceHarness();
  try {
    // 1. Warm full cache for both labs & documents
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}` });
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}` });
    h.calls.length = 0;

    // Confirm both full caches are warm (0 OData calls)
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}` });
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}` });
    assert.equal(h.calls.length, 0);

    // 2. Refresh summary on both -> MUST evict sibling full caches!
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}&mode=summary&refresh=1` });
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}&mode=summary&refresh=1` });
    assert.ok(h.calls.length > 0);

    // 3. Subsequent full calls MUST miss cache and hit 1C fresh (never serve stale 30s full cache!)
    h.calls.length = 0;
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}` });
    assert.ok(h.calls.length >= 3, "Labs full cache must have been evicted by summary&refresh=1");

    h.calls.length = 0;
    await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}` });
    assert.ok(h.calls.length >= 2, "Documents full cache must have been evicted by summary&refresh=1");
  } finally {
    await h.app.close();
  }
});

test("M2a: 2 consecutive DeletionMark=true docs (Day10 + Day8) recover Day7 abnormal TSH via multi-round fallback", async () => {
  const PAT = guid("10100000", 1);
  const EP = guid("11100000", 1);
  const d1 = guid("64000000", 1);
  const d7 = guid("64000000", 7);
  const d8 = guid("64000000", 8);
  const d10 = guid("64000000", 10);

  const mkTshDoc = (id: string, dt: string, val: string, deleted: boolean) => ({
    Ref_Key: id, Date: dt, DeletionMark: deleted, МедицинскаяКарта_Key: EP, Пациент_Key: PAT,
    ШаблонМедицинскогоДокумента_Key: TPL_LAB, CDAДокумент_Key: EMPTY_GUID,
    ПоказателиЗдоровья: [
      { LineNumber: 1, Показатель_Key: P_TSH, Значение: val, ЗначениеМинимум: "0.4", ЗначениеМаксимум: "4.0", бит_ЕстьОтклонениеОтНормы: Number(val) > 4 },
    ],
  });
  const mkTshReg = (id: string, dt: string, val: string) => ({
    Recorder: id, Recorder_Type: MED_DOC_TYPE, Period: dt, LineNumber: 1, Active: true,
    МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ВидРезультата_Key: P_TSH, ЕдиницаИзмерения_Key: U_MIU,
    ЗначениеПоказателяЗдоровья: val, ЗначениеПоказателяЗдоровьяМинимум: "0.4", ЗначениеПоказателяЗдоровьяМаксимум: "4.0", Флаг: "",
  });

  const h = await createEdgeCaseApp({
    medDocs: [
      mkTshDoc(d1, "2026-12-01T08:00:00", "2.1", false),
      mkTshDoc(d7, "2026-12-07T08:00:00", "14.2", false),
      mkTshDoc(d8, "2026-12-08T08:00:00", "99.0", true),
      mkTshDoc(d10, "2026-12-10T08:00:00", "88.0", true),
    ],
    labRegs: [
      mkTshReg(d1, "2026-12-01T08:00:00", "2.1"),
      mkTshReg(d7, "2026-12-07T08:00:00", "14.2"),
      mkTshReg(d8, "2026-12-08T08:00:00", "99.0"),
      mkTshReg(d10, "2026-12-10T08:00:00", "88.0"),
    ],
  });
  try {
    const res = await h.app.inject({ method: "GET", url: `/api/patients/${PAT}/labs?episode=${EP}&mode=summary` });
    const body = res.json() as PatientLabsResponse;
    const latestTsh = body.points.filter(p => p.parameterId === P_TSH).at(-1);
    assert.equal(latestTsh?.value, "14.2");
    assert.equal(latestTsh?.flag, "high", "Day7 abnormal TSH must be recovered across 2 consecutive deleted docs");
  } finally {
    await h.app.close();
  }
});

test("M2b: newer urinalysis glucose (10:00 normal) never overwrites older blood glucose (08:00 18.5 HIGH) sharing ВидРезультата_Key", async () => {
  const PAT = guid("10100000", 1);
  const EP = guid("11100000", 1);
  const dOldBlood = guid("65000000", 1);
  const dBlood = guid("65000000", 2);
  const dUrine1 = guid("65000000", 3);
  const dUrine2 = guid("65000000", 4);
  const dCrea = guid("65000000", 5);

  const h = await createEdgeCaseApp({
    medDocs: [
      { Ref_Key: dOldBlood, Date: "2026-12-01T08:00:00", DeletionMark: false, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ШаблонМедицинскогоДокумента_Key: TPL_LAB, CDAДокумент_Key: EMPTY_GUID, ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_GLUC, Значение: "5.2", ЗначениеМинимум: "3.9", ЗначениеМаксимум: "6.1", бит_ЕстьОтклонениеОтНормы: false }] },
      { Ref_Key: dBlood, Date: "2026-12-10T08:00:00", DeletionMark: false, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ШаблонМедицинскогоДокумента_Key: TPL_LAB, CDAДокумент_Key: EMPTY_GUID, ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_GLUC, Значение: "18.5", ЗначениеМинимум: "3.9", ЗначениеМаксимум: "6.1", бит_ЕстьОтклонениеОтНормы: true }] },
      { Ref_Key: dUrine1, Date: "2026-12-10T09:00:00", DeletionMark: false, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ШаблонМедицинскогоДокумента_Key: TPL_URINE, CDAДокумент_Key: EMPTY_GUID, ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_GLUC, Значение: "0", ЗначениеМинимум: "0", ЗначениеМаксимум: "0.8", бит_ЕстьОтклонениеОтНормы: false }] },
      { Ref_Key: dUrine2, Date: "2026-12-10T10:00:00", DeletionMark: false, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ШаблонМедицинскогоДокумента_Key: TPL_URINE, CDAДокумент_Key: EMPTY_GUID, ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_GLUC, Значение: "0", ЗначениеМинимум: "0", ЗначениеМаксимум: "0.8", бит_ЕстьОтклонениеОтНормы: false }] },
      { Ref_Key: dCrea, Date: "2026-12-10T10:05:00", DeletionMark: false, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ШаблонМедицинскогоДокумента_Key: TPL_LAB, CDAДокумент_Key: EMPTY_GUID, ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_CREA, Значение: "90", ЗначениеМинимум: "58", ЗначениеМаксимум: "110", бит_ЕстьОтклонениеОтНормы: false }] },
    ],
    labRegs: [
      { Recorder: dOldBlood, Recorder_Type: MED_DOC_TYPE, Period: "2026-12-01T08:00:00", LineNumber: 1, Active: true, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ВидРезультата_Key: P_GLUC, ЕдиницаИзмерения_Key: U_MMOL, ЗначениеПоказателяЗдоровья: "5.2", ЗначениеПоказателяЗдоровьяМинимум: "3.9", ЗначениеПоказателяЗдоровьяМаксимум: "6.1", Флаг: "" },
      { Recorder: dBlood, Recorder_Type: MED_DOC_TYPE, Period: "2026-12-10T08:00:00", LineNumber: 1, Active: true, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ВидРезультата_Key: P_GLUC, ЕдиницаИзмерения_Key: U_MMOL, ЗначениеПоказателяЗдоровья: "18.5", ЗначениеПоказателяЗдоровьяМинимум: "3.9", ЗначениеПоказателяЗдоровьяМаксимум: "6.1", Флаг: "" },
      { Recorder: dUrine1, Recorder_Type: MED_DOC_TYPE, Period: "2026-12-10T09:00:00", LineNumber: 1, Active: true, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ВидРезультата_Key: P_GLUC, ЕдиницаИзмерения_Key: U_MMOL, ЗначениеПоказателяЗдоровья: "0", ЗначениеПоказателяЗдоровьяМинимум: "0", ЗначениеПоказателяЗдоровьяМаксимум: "0.8", Флаг: "" },
      { Recorder: dUrine2, Recorder_Type: MED_DOC_TYPE, Period: "2026-12-10T10:00:00", LineNumber: 1, Active: true, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ВидРезультата_Key: P_GLUC, ЕдиницаИзмерения_Key: U_MMOL, ЗначениеПоказателяЗдоровья: "0", ЗначениеПоказателяЗдоровьяМинимум: "0", ЗначениеПоказателяЗдоровьяМаксимум: "0.8", Флаг: "" },
      { Recorder: dCrea, Recorder_Type: MED_DOC_TYPE, Period: "2026-12-10T10:05:00", LineNumber: 1, Active: true, МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ВидРезультата_Key: P_CREA, ЕдиницаИзмерения_Key: U_UMOL, ЗначениеПоказателяЗдоровья: "90", ЗначениеПоказателяЗдоровьяМинимум: "58", ЗначениеПоказателяЗдоровьяМаксимум: "110", Флаг: "" },
    ],
  });
  try {
    const res = await h.app.inject({ method: "GET", url: `/api/patients/${PAT}/labs?episode=${EP}&mode=summary` });
    const body = res.json() as PatientLabsResponse;
    assert.equal(body.summaryOnly, true, "Older dOldBlood doc should still be skipped");
    const bloodGluc = body.points.find(p => p.specimen === "blood" && p.value === "18.5");
    const urineGluc = body.points.find(p => p.specimen === "urine" && p.value === "0");
    assert.ok(bloodGluc && bloodGluc.flag === "high", "Older blood glucose 18.5 HIGH must be preserved despite 2 newer urinalyses");
    assert.ok(urineGluc && urineGluc.flag === "normal", "Newer urine glucose normal must also be preserved");
  } finally {
    await h.app.close();
  }
});

test("M3: selectSummaryDocuments excludes untemplated non-CDA docs from clinical list and falls back on order-only episodes", () => {
  const mkItem = (overrides: Partial<MedicalDocumentItem>): MedicalDocumentItem => ({
    id: "d-1", date: "2026-12-10T10:00:00", dateFormatted: "10.12.2026", timeFormatted: "10:00", dayKey: "2026-12-10",
    number: "1", episodeId: "ep-1", episodeNumber: "1/26", templateId: TPL_PREOP, templateName: "შაბლონი",
    authorId: DOC_USER, authorName: "ექიმი", isLab: false, hasCda: true, hasText: true, posted: true,
    category: "ექიმის ჩანაწერი", note: "", ...overrides,
  });

  const mixed = selectSummaryDocuments([
    mkItem({ id: "untemplated-empty", templateId: EMPTY_GUID, hasCda: false, hasText: false, category: "სხვა" }),
    mkItem({ id: "real-note", date: "2026-12-10T09:00:00" }),
  ]);
  assert.deepEqual(mixed.map(d => d.id), ["real-note"], "Untemplated non-CDA doc must be excluded from clinical list");

  const orderOnly = selectSummaryDocuments([
    mkItem({ id: "lab-1", isLab: true, hasCda: false, category: "ლაბორატორია" }),
    mkItem({ id: "ord-1", isOrder: true, hasCda: false, templateId: TPL_ORDER, category: "დანიშნულება" }),
    mkItem({ id: "ord-2", isOrder: true, hasCda: false, templateId: TPL_ORDER, category: "დანიშნულება", date: "2026-12-09T09:00:00" }),
  ]);
  assert.deepEqual(orderOnly.map(d => d.id), ["ord-1", "ord-2"], "Order-only episode must surface non-lab orders");
});

test("Minor #4: transient Catalog_CDAДокументы error is not permanently cached as empty diagnosis", async () => {
  const PAT = guid("10100000", 1);
  const EP = guid("11100000", 1);
  const ROOM = guid("12100000", 1);
  const CDA_ID = guid("77100000", 1);
  let attempt = 0;
  const xml = `<ClinicalDocument1C><entry1C><Property name="КлиническийДиагноз"><Value>I70.2 — აღდგენილი დიაგნოზი</Value></Property></entry1C></ClinicalDocument1C>`;

  const h = await createEdgeCaseApp({
    movements: [{
      Period: "2026-12-14T10:00:00", Active: true, Пациент_Key: PAT, МедицинскаяКарта_Key: EP,
      ТипДвижения: "ПереводВнутриОтделения", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM,
    }],
    medDocs: [{
      Ref_Key: guid("66100000", 1), Date: "2026-12-14T11:00:00", DeletionMark: false,
      МедицинскаяКарта_Key: EP, Пациент_Key: PAT, ШаблонМедицинскогоДокумента_Key: TPL_PREOP, CDAДокумент_Key: CDA_ID,
    }],
    labRegs: [],
    cdaBodies: new Map([[CDA_ID, () => {
      attempt++;
      if (attempt === 1) return new Response("Transient 503", { status: 503 });
      return new Response(JSON.stringify({ Ref_Key: CDA_ID, ТелоДокумента_Base64Data: Buffer.from(xml, "utf8").toString("base64") }), { status: 200 });
    }]]),
  });
  try {
    const first = (await h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` })).json() as WardListResponse;
    assert.equal(first.patients[0]?.primaryDiagnosis, "");

    const second = (await h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` })).json() as WardListResponse;
    assert.equal(second.patients[0]?.primaryDiagnosis, "I70.2 — აღდგენილი დიაგნოზი");
  } finally {
    await h.app.close();
  }
});
