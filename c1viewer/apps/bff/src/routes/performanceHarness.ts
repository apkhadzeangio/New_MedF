import assert from "node:assert/strict";
import Fastify from "fastify";
import { ANGIOLOGY_DEPARTMENT_ID, EMPTY_GUID, LAB_SYSTEM_USER_ID } from "@1c-to-1r/shared";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import { ODataClient } from "../odata/odataClient.ts";
import { registerWardRoutes } from "./wards.ts";
import { registerDocumentRoutes } from "./documents.ts";
import { registerLabRoutes } from "./labs.ts";
import { registerPatientRoutes } from "./patients.ts";

export const guid = (grp: string, n: number) =>
  `${grp}-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const TEST_IDS = {
  P1: guid("10000000", 1),
  E1: guid("11000000", 1),
  P2: guid("10000000", 2),
  E2: guid("11000000", 2),
  POD10_OP: guid("60000000", 1),
  P_CREA: guid("30000000", 1),
  P_HGB: guid("30000000", 2),
  P_CRP: guid("30000000", 3),
  P_TSH: guid("30000000", 4),
} as const;

const TPL_NOTE = guid("20000000", 1);
const TPL_OP = guid("20000000", 2);
const TPL_CONS = guid("20000000", 3);
const TPL_STUDY = guid("20000000", 4);
const TPL_EPIC = guid("20000000", 5);
const TPL_ORDER = guid("20000000", 6);
const TPL_HIDE = guid("20000000", 7);
const TPL_LAB = guid("20000000", 8);
const U_UMOL = guid("31000000", 1);
const U_GDL = guid("31000000", 2);
const U_MGL = guid("31000000", 3);
const U_MIU = guid("31000000", 4);
const STAT_TYPE = guid("40000000", 1);
const AMB_TYPE = guid("40000000", 2);
const STATUS_OPEN = guid("41000000", 1);
const STATUS_CLOSED = guid("41000000", 2);
const DOC_USER = guid("50000000", 1);
const MED_DOC_TYPE = "StandardODATA.Document_МедицинскийДокумент";

export interface ODataCall {
  entity: string;
  select: string;
  filter: string;
  url: string;
}

export async function createPerformanceHarness(opts?: {
  wardTtlMs?: number;
  docsCacheTtlMs?: number;
  labsCacheTtlMs?: number;
  episodesCacheTtlMs?: number;
  shareDemographics?: boolean;
  sliceLastDelayMs?: number;
}) {
  let clockMs = Date.parse("2026-12-15T08:00:00Z");
  const now = () => clockMs;
  const advanceMs = (ms: number) => {
    clockMs += ms;
  };
  const calls: ODataCall[] = [];
  const { P1, E1, P2, E2, POD10_OP, P_CREA, P_HGB, P_CRP, P_TSH } = TEST_IDS;

  const patients = Array.from({ length: 12 }, (_, i) => ({
    Ref_Key: guid("10000000", i + 1),
    Description: `პაციენტი ${String(i + 1).padStart(2, "0")}`,
    ДатаВыбытия: "0001-01-01T00:00:00",
    DeletionMark: false,
  }));
  const rooms = Array.from({ length: 12 }, (_, i) => ({
    Ref_Key: guid("12000000", i + 1),
    Description: `პალატა ${String(i + 1).padStart(2, "0")}`,
    Палата: String(i + 1),
    Отделение_Key: ANGIOLOGY_DEPARTMENT_ID,
    DeletionMark: false,
  }));
  const cards = [
    ...Array.from({ length: 12 }, (_, i) => ({
      Ref_Key: guid("11000000", i + 1),
      Пациент_Key: guid("10000000", i + 1),
      НомерКартыПредставление: `${4200 + i + 1}/26`,
      Дата: "2026-12-05T09:00:00",
      ДатаЗакрытия: "0001-01-01T00:00:00",
      ТипМедицинскойКарты_Key: STAT_TYPE,
      бит_СтатусИстории_Key: STATUS_OPEN,
      DeletionMark: false,
    })),
    { Ref_Key: guid("11000000", 91), Пациент_Key: P1, НомерКартыПредставление: "3100/26", Дата: "2026-08-01T09:00:00", ДатаЗакрытия: "2026-08-10T12:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_CLOSED, DeletionMark: false },
    { Ref_Key: guid("11000000", 92), Пациент_Key: P1, НомерКартыПредставление: "2100/26", Дата: "2026-04-01T09:00:00", ДатаЗакрытия: "2026-04-06T12:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_CLOSED, DeletionMark: false },
    { Ref_Key: guid("11000000", 93), Пациент_Key: P1, НомерКартыПредставление: "A 100/25", Дата: "2025-11-01T09:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: AMB_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
  ];

  const movements = Array.from({ length: 12 }, (_, i) => ({
    Period: "2026-12-10T10:00:00",
    Active: true,
    Пациент_Key: guid("10000000", i + 1),
    МедицинскаяКарта_Key: guid("11000000", i + 1),
    ТипДвижения: "ПереводВнутриОтделения",
    Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID,
    Палата_Key: guid("12000000", i + 1),
  }));
  const demographics = Array.from({ length: 12 }, (_, i) => ({
    Period: "2020-01-01T00:00:00",
    Active: true,
    Пациент_Key: guid("10000000", i + 1),
    ДатаРождения: "1960-05-15T00:00:00",
    Пол: i % 2 === 0 ? "Мужской" : "Женский",
  }));
  const form066Rows = Array.from({ length: 12 }, (_, i) => ({
    Ref_Key: guid("13000000", i + 1),
    Date: "2026-12-05T09:10:00",
    DeletionMark: false,
    Posted: true,
    МедицинскаяКарта_Key: guid("11000000", i + 1),
    ДатаПоступления: "2026-12-05T09:00:00",
    ДатаВыписки: "0001-01-01T00:00:00",
    бит_КлиническийДиагноз: "I70.2 — სინთეზური დიაგნოზი",
    бит_ОтброшеннаяИстория: false,
  }));

  const e1Docs: Array<Record<string, unknown>> = [
    { Ref_Key: POD10_OP, Date: "2026-12-05T11:00:00", Number: "1", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: TPL_OP, CDAДокумент_Key: guid("70000000", 1), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
    { Ref_Key: guid("60000000", 2), Date: "2026-12-06T12:00:00", Number: "2", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: TPL_CONS, CDAДокумент_Key: guid("70000000", 2), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
    { Ref_Key: guid("60000000", 3), Date: "2026-12-07T14:00:00", Number: "3", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: TPL_STUDY, CDAДокумент_Key: guid("70000000", 3), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
    { Ref_Key: guid("60000000", 4), Date: "2026-12-08T15:00:00", Number: "4", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: TPL_EPIC, CDAДокумент_Key: guid("70000000", 4), бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
    ...Array.from({ length: 8 }, (_, d) => ({
      Ref_Key: guid("60000000", 10 + d),
      Date: `2026-12-${String(7 + d).padStart(2, "0")}T09:00:00`,
      Number: String(10 + d),
      DeletionMark: false,
      Posted: true,
      Пациент_Key: P1,
      МедицинскаяКарта_Key: E1,
      ШаблонМедицинскогоДокумента_Key: TPL_NOTE,
      CDAДокумент_Key: guid("70000000", 10 + d),
      бит_Автор_Key: DOC_USER,
      Ответственный_Key: DOC_USER,
    })),
    { Ref_Key: guid("60000000", 30), Date: "2026-12-14T10:00:00", Number: "30", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: TPL_ORDER, CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER, НазначенныеУслуги: [{ LineNumber: 1, Номенклатура_Key: guid("80000000", 1), УникальныйИдентификаторУслуги: guid("81000000", 1) }] },
    { Ref_Key: guid("60000000", 31), Date: "2026-12-14T11:00:00", Number: "31", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: EMPTY_GUID, CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER, ПоказателиЗдоровья: [] },
    { Ref_Key: guid("60000000", 32), Date: "2026-12-14T12:00:00", Number: "32", DeletionMark: false, Posted: true, Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: TPL_HIDE, CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: DOC_USER, Ответственный_Key: DOC_USER },
  ];

  // P1/E1: 10 lab docs across days 1..10; Day 2 has isolated abnormal TSH; Day 10 has DeletionMark:true
  const labDocsE1: Array<Record<string, unknown>> = [];
  const labRegsE1: Array<Record<string, unknown>> = [];
  for (let day = 1; day <= 10; day++) {
    const docId = guid("61000000", day);
    const dt = `2026-12-${String(day + 4).padStart(2, "0")}T08:00:00`;
    const isDeleted = day === 10;
    const creaVal = isDeleted ? "999" : String(90 + day);
    const tabRows: Array<Record<string, unknown>> = [
      { LineNumber: 1, Показатель_Key: P_CREA, Значение: creaVal, ЗначениеМинимум: "58", ЗначениеМаксимум: "110", бит_ЕстьОтклонениеОтНормы: isDeleted },
      { LineNumber: 2, Показатель_Key: P_HGB, Значение: String(11.0 + day * 0.1), ЗначениеМинимум: "12.0", ЗначениеМаксимум: "16.0", бит_ЕстьОтклонениеОтНормы: day < 10 },
      { LineNumber: 3, Показатель_Key: P_CRP, Значение: String(day * 2), ЗначениеМинимум: "0", ЗначениеМаксимум: "5", бит_ЕстьОтклонениеОтНормы: day >= 3 },
    ];
    labRegsE1.push(
      { Recorder: docId, Recorder_Type: MED_DOC_TYPE, Period: dt, LineNumber: 1, Active: true, МедицинскаяКарта_Key: E1, Пациент_Key: P1, ВидРезультата_Key: P_CREA, ЕдиницаИзмерения_Key: U_UMOL, ЗначениеПоказателяЗдоровья: creaVal, ЗначениеПоказателяЗдоровьяМинимум: "58", ЗначениеПоказателяЗдоровьяМаксимум: "110", Флаг: "" },
      { Recorder: docId, Recorder_Type: MED_DOC_TYPE, Period: dt, LineNumber: 2, Active: true, МедицинскаяКарта_Key: E1, Пациент_Key: P1, ВидРезультата_Key: P_HGB, ЕдиницаИзмерения_Key: U_GDL, ЗначениеПоказателяЗдоровья: String(11.0 + day * 0.1), ЗначениеПоказателяЗдоровьяМинимум: "12.0", ЗначениеПоказателяЗдоровьяМаксимум: "16.0", Флаг: "" },
      { Recorder: docId, Recorder_Type: MED_DOC_TYPE, Period: dt, LineNumber: 3, Active: true, МедицинскаяКарта_Key: E1, Пациент_Key: P1, ВидРезультата_Key: P_CRP, ЕдиницаИзмерения_Key: U_MGL, ЗначениеПоказателяЗдоровья: String(day * 2), ЗначениеПоказателяЗдоровьяМинимум: "0", ЗначениеПоказателяЗдоровьяМаксимум: "5", Флаг: "" }
    );
    if (day === 2) {
      tabRows.push({ LineNumber: 4, Показатель_Key: P_TSH, Значение: "12.5", ЗначениеМинимум: "0.4", ЗначениеМаксимум: "4.0", бит_ЕстьОтклонениеОтНормы: true });
      labRegsE1.push({ Recorder: docId, Recorder_Type: MED_DOC_TYPE, Period: dt, LineNumber: 4, Active: true, МедицинскаяКарта_Key: E1, Пациент_Key: P1, ВидРезультата_Key: P_TSH, ЕдиницаИзмерения_Key: U_MIU, ЗначениеПоказателяЗдоровья: "12.5", ЗначениеПоказателяЗдоровьяМинимум: "0.4", ЗначениеПоказателяЗдоровьяМаксимум: "4.0", Флаг: "" });
    }
    labDocsE1.push({
      Ref_Key: docId, Date: dt, Number: `L${day}`, DeletionMark: isDeleted, Posted: !isDeleted,
      Пациент_Key: P1, МедицинскаяКарта_Key: E1, ШаблонМедицинскогоДокумента_Key: TPL_LAB,
      CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: LAB_SYSTEM_USER_ID, Ответственный_Key: LAB_SYSTEM_USER_ID,
      ПоказателиЗдоровья: tabRows, ВыполненныеУслуги: [],
    });
  }

  // P2/E2: compact 2-doc episode -> all Recorders fetched -> isComplete: true
  const labDocsE2 = [1, 2].map(d => ({
    Ref_Key: guid("62000000", d), Date: `2026-12-1${d}T08:00:00`, Number: `S${d}`, DeletionMark: false, Posted: true,
    Пациент_Key: P2, МедицинскаяКарта_Key: E2, ШаблонМедицинскогоДокумента_Key: TPL_LAB,
    CDAДокумент_Key: EMPTY_GUID, бит_Автор_Key: LAB_SYSTEM_USER_ID, Ответственный_Key: LAB_SYSTEM_USER_ID,
    ПоказателиЗдоровья: [{ LineNumber: 1, Показатель_Key: P_CREA, Значение: String(80 + d * 5), ЗначениеМинимум: "58", ЗначениеМаксимум: "110", бит_ЕстьОтклонениеОтНормы: false }],
    ВыполненныеУслуги: [],
  }));
  const labRegsE2 = [1, 2].map(d => ({
    Recorder: guid("62000000", d), Recorder_Type: MED_DOC_TYPE, Period: `2026-12-1${d}T08:00:00`, LineNumber: 1, Active: true,
    МедицинскаяКарта_Key: E2, Пациент_Key: P2, ВидРезультата_Key: P_CREA, ЕдиницаИзмерения_Key: U_UMOL,
    ЗначениеПоказателяЗдоровья: String(80 + d * 5), ЗначениеПоказателяЗдоровьяМинимум: "58", ЗначениеПоказателяЗдоровьяМаксимум: "110", Флаг: "",
  }));

  const allMedDocs = [...e1Docs, ...labDocsE1, ...labDocsE2];
  const allLabRegs = [...labRegsE1, ...labRegsE2];

  const catalogs: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [
      { Ref_Key: STAT_TYPE, Description: "სტაციონარული", DeletionMark: false },
      { Ref_Key: AMB_TYPE, Description: "ამბულატორიული", DeletionMark: false },
    ],
    Catalog_бит_СтатусыИсторииГоспитализации: [
      { Ref_Key: STATUS_OPEN, Description: "ღია", DeletionMark: false },
      { Ref_Key: STATUS_CLOSED, Description: "დახურული", DeletionMark: false },
    ],
    Catalog_СтруктураПредприятия: [
      { Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false },
    ],
    Catalog_ШаблоныМедицинскихДокументов: [
      { Ref_Key: TPL_NOTE, Description: "პაციენტი გასინჯვის ფურცელი (დღიური)", DeletionMark: false },
      { Ref_Key: TPL_OP, Description: "ოპერაციის ოქმი (ახალი)", DeletionMark: false },
      { Ref_Key: TPL_CONS, Description: "ანგიოლოგის კონსულტაცია", DeletionMark: false },
      { Ref_Key: TPL_STUDY, Description: "დუპლექსსკანირება", DeletionMark: false },
      { Ref_Key: TPL_EPIC, Description: "ფორმა N IV–100/ა", DeletionMark: false },
      { Ref_Key: TPL_ORDER, Description: "მომსახურებების დანიშვნა", DeletionMark: false },
      { Ref_Key: TPL_HIDE, Description: "სატესტოო", DeletionMark: false },
      { Ref_Key: TPL_LAB, Description: "კრეატინინი (CREA)", DeletionMark: false },
    ],
    Catalog_Пользователи: [
      { Ref_Key: DOC_USER, Description: "ექიმი ტესტი", DeletionMark: false },
      { Ref_Key: LAB_SYSTEM_USER_ID, Description: "<Не указан>", DeletionMark: false },
    ],
    Catalog_Сотрудники: [],
    Catalog_Номенклатура: [{ Ref_Key: guid("80000000", 1), Description: "კრეატინინი (CREA)", DeletionMark: false }],
    ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [
      { Ref_Key: P_CREA, Description: "კრეატინინი სისხლში (CREA) 'BL.9.3", DeletionMark: false },
      { Ref_Key: P_HGB, Description: "ჰემოგლობინი (HGB)", DeletionMark: false },
      { Ref_Key: P_CRP, Description: "C-რეაქტიული ცილა (CRP)", DeletionMark: false },
      { Ref_Key: P_TSH, Description: "თირეოტროპული ჰორმონი (TSH)", DeletionMark: false },
    ],
    Catalog_ЕдиницыИзмеренияПоказателей: [
      { Ref_Key: U_UMOL, Description: "µmol/L", DeletionMark: false },
      { Ref_Key: U_GDL, Description: "g/dL", DeletionMark: false },
      { Ref_Key: U_MGL, Description: "mg/L", DeletionMark: false },
      { Ref_Key: U_MIU, Description: "mIU/L", DeletionMark: false },
    ],
    Catalog_Палаты: rooms,
    Catalog_МКБ10: [],
    Catalog_Картотека: patients,
    Catalog_МедицинскиеКарты: cards,
  };

  const extractGuids = (filter: string, field: string) =>
    [...filter.matchAll(new RegExp(`${field} eq guid'([^']+)'`, "gi"))].map(m => m[1]!.toLowerCase());

  const odata = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const url = String(input);
      assert.ok(url.length <= 2040, `OData URL must stay <= 2040 chars (got ${url.length})`);
      const u = new URL(url);
      const entity = decodeURIComponent(u.pathname.split("/odata/standard.odata/")[1] ?? "");
      const select = u.searchParams.get("$select") ?? "";
      const filter = u.searchParams.get("$filter") ?? "";
      calls.push({ entity, select, filter, url });

      if (entity.includes("ДвижениеПациентовВСтационаре")) {
        if (opts?.sliceLastDelayMs) await new Promise(r => setTimeout(r, opts.sliceLastDelayMs));
        return new Response(JSON.stringify({ value: movements }), { status: 200 });
      }
      if (entity === "InformationRegister_ДанныеПациентов_RecordType") {
        const pids = new Set(extractGuids(filter, "Пациент_Key"));
        const value = pids.size ? demographics.filter(d => pids.has(d.Пациент_Key)) : demographics;
        return new Response(JSON.stringify({ value }), { status: 200 });
      }
      if (entity === "Document_Форма066у") {
        const cids = new Set(extractGuids(filter, "МедицинскаяКарта_Key"));
        return new Response(JSON.stringify({ value: form066Rows.filter(r => cids.has(r.МедицинскаяКарта_Key)) }), { status: 200 });
      }
      if (
        entity === "Document_ВыпискаИзСтационара" ||
        entity === "Document_Госпитализация" ||
        entity === "InformationRegister_СведенияОДиагнозахПациентов_RecordType" ||
        entity === "InformationRegister_СтатусыУслуг"
      ) {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      if (entity === "InformationRegister_ПоказателиЗдоровья_RecordType") {
        const pids = new Set(extractGuids(filter, "Пациент_Key"));
        const cids = new Set(extractGuids(filter, "МедицинскаяКарта_Key"));
        const value = allLabRegs.filter(
          r => (!pids.size || pids.has(String(r.Пациент_Key))) && (!cids.size || cids.has(String(r.МедицинскаяКарта_Key)))
        );
        return new Response(JSON.stringify({ value }), { status: 200 });
      }
      if (entity === "Document_МедицинскийДокумент") {
        const refIds = new Set(extractGuids(filter, "Ref_Key"));
        const cids = new Set(extractGuids(filter, "МедицинскаяКарта_Key"));
        const pids = new Set(extractGuids(filter, "Пациент_Key"));
        const onlyDeleted = filter.includes("DeletionMark eq true");
        const onlyActive = filter.includes("DeletionMark eq false");
        const value = allMedDocs.filter(d => {
          if (refIds.size && !refIds.has(String(d.Ref_Key))) return false;
          if (cids.size && !cids.has(String(d.МедицинскаяКарта_Key))) return false;
          if (pids.size && !pids.has(String(d.Пациент_Key))) return false;
          if (onlyDeleted && !d.DeletionMark) return false;
          if (onlyActive && d.DeletionMark) return false;
          return true;
        });
        return new Response(JSON.stringify({ value }), { status: 200 });
      }
      return new Response(JSON.stringify({ value: catalogs[entity] ?? [] }), { status: 200 });
    },
  });

  const cache = new ReferenceCache(odata);
  await cache.refreshAll();
  const templateCategories = new TemplateCategoryRegistry();
  const app = Fastify({ logger: false });
  const wardTools = registerWardRoutes(app, { cache, odata, wardTtlMs: opts?.wardTtlMs, now });
  registerPatientRoutes(app, {
    cache,
    odata,
    demographicsCache: opts?.shareDemographics === false ? undefined : wardTools.demographicsCache,
    episodesCacheTtlMs: opts?.episodesCacheTtlMs,
    now,
  });
  registerDocumentRoutes(app, {
    cache,
    odata,
    templateCategories,
    docsCacheTtlMs: opts?.docsCacheTtlMs,
    now,
  });
  registerLabRoutes(app, { cache, odata, labsCacheTtlMs: opts?.labsCacheTtlMs, now });
  await app.ready();
  calls.length = 0;

  return { app, calls, advanceMs };
}
