import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import Fastify from "fastify";
import {
  ANGIOLOGY_DEPARTMENT_ID, POSTOP_ICU_DEPARTMENT_ID,
  type DocumentDetailResponse, type PrintTemplateLayoutResponse,
  type PrintTemplateSummary, type TitleSheetResponse,
} from "@1c-to-1r/shared";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";
import { ODataClient } from "../odata/odataClient.ts";
import { registerDocumentRoutes } from "./documents.ts";
import { registerPrintLayoutRoutes } from "./printLayouts.ts";
import { registerTitleSheetRoutes } from "./titleSheet.ts";
import { guid } from "./performanceHarness.ts";

const P1 = guid("10800000", 1), P2 = guid("10800000", 2);
const EP1 = guid("11800000", 1), EP1_B = guid("11800000", 3), EP2 = guid("11800000", 2);
const STAT_TYPE = guid("40800000", 1), STATUS_OPEN = guid("41800000", 1), ROOM_1 = guid("42800000", 1);
const EMP_DOC = guid("50800000", 1), EMP_HEAD = guid("50800000", 2), EMP_ICU_HEAD = guid("50800000", 3);
const ICD_MAIN = guid("15800000", 1), ICD_COMP = guid("15800000", 2), ICD_CONC = guid("15800000", 3);
const BLOOD_KEY = guid("60800000", 1), AGR_KEY = guid("61800000", 1), OP_CAT_KEY = guid("62800000", 1);
const ADM_DOC_KEY = guid("63800000", 1), ADM_DOC_OTHER = guid("63800000", 2), HOSP_DOC_KEY = guid("64800000", 1);
const TPL_MKURNALI = "7e669975-0000-4000-8000-000000000001", TPL_OPNEW = "1eb75733-0000-4000-8000-000000000002";
const MED_DOC_ID = guid("65800000", 1), CDA_DOC_ID = guid("66800000", 1);

function makeSyntheticEpfB64(): string {
  const mxl = Buffer.concat([
    Buffer.from("MOXCEL          ", "ascii"),
    Buffer.from(
      `{8,1,8,{"ru","ru",1,1,"ka","ქართული","ქართული"},{129,0,72},{0},0,{0,0},{0,0},{0,0},{0,0},{0,0},{0,0},1,2,2,` +
      `0,0,1,0,{16,1,{1,1,{"ka","მკურნალი ექიმის ჩანაწერი"}}},1,0,1,0,{16,2,{1,1,{"","ФИОПациента"}}},` +
      `{4,0,00000000-0000-0000-0000-000000000000,4,0,3,1,3,2,3,3,3},2,0,0,0,0,0,0,0,0,{1,{0,0,3,0,0}},{0},{0},` +
      `{1,"_",{1,{1,-1,0,-1,1,00000000-0000-0000-0000-000000000000},0}},` +
      `"",{{0}},{0,-1,-1,-1,-1,-1},0,0,0,0,0,0,0,1,0,1,3,{257,0,6},{32769,0,1},{128,14},1,{7,0,0,110,0,0,0,700,0,0,0,0,0,0,0,0,"Sylfaen",1,100},0}`,
      "utf8"
    ),
  ]);
  const uuid = "11111111-1111-1111-1111-111111111111";
  const files = [
    { name: uuid, data: Buffer.from(`{1,{2,0,{1,{0,0,${uuid}},"Макет",{1,"ru","Макет"}}}}`, "utf8") },
    { name: `${uuid}.0`, data: mxl },
  ];
  const hdr16 = Buffer.alloc(16);
  hdr16.writeUInt32LE(0x7fffffff, 0); hdr16.writeUInt32LE(0x200, 4);
  const mkBlk = (p: Buffer) => Buffer.concat([Buffer.from(`\r\n${p.length.toString(16).padStart(8, "0")} ${p.length.toString(16).padStart(8, "0")} 7fffffff \r\n`, "ascii"), p]);
  let cursor = 16 + 31 + files.length * 12;
  const toc = Buffer.alloc(files.length * 12);
  const blocks: Buffer[] = [];
  files.forEach((f, idx) => {
    const hb = mkBlk(Buffer.concat([Buffer.alloc(20), Buffer.from(f.name + "\0", "utf16le")]));
    const db = mkBlk(zlib.deflateRawSync(f.data));
    toc.writeUInt32LE(cursor, idx * 12); cursor += hb.length;
    toc.writeUInt32LE(cursor, idx * 12 + 4); cursor += db.length;
    toc.writeUInt32LE(0x7fffffff, idx * 12 + 8);
    blocks.push(hb, db);
  });
  return Buffer.from(`<ValueStorage>${Buffer.concat([hdr16, mkBlk(toc), ...blocks]).toString("base64")}</ValueStorage>`, "utf8").toString("base64");
}

interface HarnessState {
  failOptionalRegisters?: boolean;
  delayMs?: number;
  outage503?: boolean;
  failCatalog503?: boolean;
  corruptTemplateEpf?: boolean;
  template503?: boolean;
  unlinkedEp1Mode?: boolean;
  unorderedMovements?: boolean;
}

async function createTestHarness(initState: HarnessState = {}) {
  const state: HarnessState = { ...initState };
  let clockMs = Date.parse("2026-12-15T10:00:00Z");
  const now = () => clockMs;
  const calls: Array<{ entity: string; select: string }> = [];
  const epfB64 = makeSyntheticEpfB64();
  const catalogs: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [{ Ref_Key: STAT_TYPE, Description: "სტაციონარი" }],
    Catalog_бит_СтатусыИсторииГоспитализации: [{ Ref_Key: STATUS_OPEN, Description: "ღია" }],
    Catalog_СтруктураПредприятия: [
      { Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", Parent_Key: "00000000-0000-0000-0000-000000000000", DeletionMark: false },
      { Ref_Key: POSTOP_ICU_DEPARTMENT_ID, Description: "პოსტოპერაციული ინტენსიური", Parent_Key: "00000000-0000-0000-0000-000000000000", DeletionMark: false },
    ],
    Catalog_ШаблоныМедицинскихДокументов: [
      { Ref_Key: TPL_MKURNALI, Description: "მკურნალი ექიმის ჩანაწერი", DeletionMark: false },
      { Ref_Key: TPL_OPNEW, Description: "ოპერაციის ოქმი", DeletionMark: false },
    ],
    Catalog_Пользователи: [{ Ref_Key: EMP_DOC, Description: "ექიმი ტესტი 1" }],
    Catalog_Сотрудники: [
      { Ref_Key: EMP_DOC, Description: "ექიმი ტესტი 1", DeletionMark: false },
      { Ref_Key: EMP_HEAD, Description: "განყოფილების ხელმძღვანელი ტესტი", DeletionMark: false },
      { Ref_Key: EMP_ICU_HEAD, Description: "ინტენსიურის ხელმძღვანელი ტესტი", DeletionMark: false },
    ],
    Catalog_Номенклатура: [], ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [],
    Catalog_ЕдиницыИзмеренияПоказателей: [], Catalog_исNSCP: [],
    Catalog_Палаты: [{ Ref_Key: ROOM_1, Description: "პალატა 10", Палата: "10", Отделение_Key: ANGIOLOGY_DEPARTMENT_ID, DeletionMark: false }],
    Catalog_МКБ10: [
      { Ref_Key: ICD_MAIN, Code: "I70.2", Description: "ქვემო კიდურების არტერიების ათეროსკლეროზი (I70.2)", DeletionMark: false },
      { Ref_Key: ICD_COMP, Code: "I74.3", Description: "არტერიის თრომბოზი (I74.3)", DeletionMark: false },
      { Ref_Key: ICD_CONC, Code: "I10", Description: "ესენციური ჰიპერტენზია (I10)", DeletionMark: false },
    ],
    Catalog_Картотека: [
      { Ref_Key: P1, Description: "სატესტო პაციენტი 1", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
      { Ref_Key: P2, Description: "სატესტო პაციენტი 2", ДатаВыбытия: "0001-01-01T00:00:00", DeletionMark: false },
    ],
    Catalog_МедицинскиеКарты: [
      { Ref_Key: EP1, Пациент_Key: P1, НомерКартыПредставление: "1001/26", Дата: "2026-12-10T09:15:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: EP1_B, Пациент_Key: P1, НомерКартыПредставление: "1003/26", Дата: "2026-11-01T09:00:00", ДатаЗакрытия: "2026-11-05T10:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
      { Ref_Key: EP2, Пациент_Key: P2, НомерКартыПредставление: "1002/26", Дата: "2026-12-11T10:00:00", ДатаЗакрытия: "0001-01-01T00:00:00", ТипМедицинскойКарты_Key: STAT_TYPE, бит_СтатусИстории_Key: STATUS_OPEN, DeletionMark: false },
    ],
  };

  const optionalFailing = new Set([
    "InformationRegister_ПаспортныеДанныеПациентов_RecordType", "InformationRegister_АдресПациента_RecordType",
    "InformationRegister_ИспользуемоеСоглашениеСтационар_RecordType", "Document_ЖурналОпераций",
    "Document_ПереводПациентаВДругоеОтделение",
  ]);
  const singleEntities: Record<string, unknown> = {
    [`Catalog_СтруктураПредприятия:${ANGIOLOGY_DEPARTMENT_ID}`]: { Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", ТекущийРуководитель_Key: EMP_HEAD },
    [`Catalog_СтруктураПредприятия:${POSTOP_ICU_DEPARTMENT_ID}`]: { Ref_Key: POSTOP_ICU_DEPARTMENT_ID, Description: "პოსტოპერაციული ინტენსიური", ТекущийРуководитель_Key: EMP_ICU_HEAD },
    [`Catalog_бит_ЗначенияКлассификаторовМинздрав:${BLOOD_KEY}`]: { Ref_Key: BLOOD_KEY, Description: "A(II) Rh+" },
    [`Catalog_СоглашенияСКлиентами:${AGR_KEY}`]: { Ref_Key: AGR_KEY, Description: "სატესტო დაზღვევა" },
    [`Catalog_ОперативныеВмешательства:${OP_CAT_KEY}`]: { Ref_Key: OP_CAT_KEY, Description: "ბარძაყის არტერიის შუნტირება" },
    [`Document_ПоступлениеПациентаВСтационар:${ADM_DOC_KEY}`]: { Ref_Key: ADM_DOC_KEY, Date: "2026-12-10T09:15:00", ДатаПоступления: "2026-12-10T09:15:00", ВидТранспортировки: "НаКаталке", КемДоставлен: "СкораяПомощь", КемНаправлен: "სატესტო კლინიკა", ВидГоспитализации: "Экстренная", ЧерезСколькоЧасовОтНачалаЗаболевания: "6", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM_1 },
    [`Document_МедицинскийДокумент:${MED_DOC_ID}`]: { Ref_Key: MED_DOC_ID, Date: "2026-12-12T11:00:00", Number: "1", DeletionMark: false, Posted: true, Пациент_Key: P1, ШаблонМедицинскогоДокумента_Key: TPL_MKURNALI, CDAДокумент_Key: CDA_DOC_ID, бит_Автор_Key: EMP_DOC, Ответственный_Key: EMP_DOC },
    [`Catalog_CDAДокументы:${CDA_DOC_ID}`]: { Ref_Key: CDA_DOC_ID, DataVersion: "1", DeletionMark: false, ТелоДокумента_Base64Data: Buffer.from(`<ClinicalDocument1C xmlns:d7p1="http://v8.1c.ru/8.1/data/core"><component><structuredBody><component><section><text><paragraph>ტექსტი</paragraph></text><entry1C><d7p1:Property name="ФИОПациента"><d7p1:Value>სატესტო პაციენტი 1</d7p1:Value></d7p1:Property></entry1C></section></component></structuredBody></component></ClinicalDocument1C>`, "utf8").toString("base64") },
  };
  const baseTables = (): Record<string, unknown[]> => ({
    InformationRegister_ДанныеПациентов_RecordType: [{ Period: "2026-01-01T00:00:00", Active: true, ДатаРождения: "1970-05-10T00:00:00", Пол: "Мужской", СемейноеПоложение: "Женат" }],
    InformationRegister_ПаспортныеДанныеПациентов_RecordType: [{ Period: "2026-01-01T00:00:00", Active: true, Номер: "01001000001" }],
    InformationRegister_КонтактнаяИнформацияПациента_RecordType: [{ Period: "2026-01-01T00:00:00", Active: true, Тип: "Телефон", Представление: "555-00-00-01" }],
    InformationRegister_АдресПациента_RecordType: [{ Period: "2026-01-01T00:00:00", Active: true, Представление: "თბილისი, სატესტო ქ. 1" }],
    Document_Форма066у: [{ Ref_Key: guid("70800000", 1), Date: "2026-12-14T12:00:00", DeletionMark: false, МедицинскаяКарта_Key: EP1, МестоРаботы: "სატესტო ორგანიზაცია", СерияНомерПолиса: "POL-100", бит_ГруппаКровиРезус_Key: BLOOD_KEY, Аллергия: "პენიცილინი", ОпасныеИнфекции: "უარყოფითი", ДатаПоступления: "2026-12-10T09:15:00", ДатаВыписки: "2026-12-14T12:00:00", РезультатГоспитализации: "Улучшение", ХирургическиеОперации: [{ ОперативноеВмешательство_Key: OP_CAT_KEY, ДатаНачала: "2026-12-11T10:00:00", ВидАнестезии: "ზოგადი" }] }],
    Document_Госпитализация: state.unlinkedEp1Mode
      ? [{ Ref_Key: HOSP_DOC_KEY, Date: "2026-12-10T09:20:00", DeletionMark: false, МедицинскаяКарта_Key: EP1, Основание_Key: "00000000-0000-0000-0000-000000000000", ДатаГоспитализации: "2026-12-10T09:15:00" }]
      : state.unorderedMovements
        ? []
        : [{ Ref_Key: HOSP_DOC_KEY, Date: "2026-12-10T09:20:00", DeletionMark: false, МедицинскаяКарта_Key: EP1, Основание_Key: ADM_DOC_KEY, ДатаГоспитализации: "2026-12-10T09:15:00", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM_1 }],
    Document_ПоступлениеПациентаВСтационар: state.unlinkedEp1Mode
      ? [{ Ref_Key: ADM_DOC_OTHER, Date: "2026-11-01T09:00:00", DeletionMark: false, МедицинскаяКарта_Key: EP1_B, ВидТранспортировки: "НаКаталке", КемДоставлен: "СкораяПомощь" }]
      : [],
    Document_ВыпискаИзСтационара: [{ Ref_Key: guid("71800000", 1), Date: "2026-12-14T12:00:00", DeletionMark: false, МедицинскаяКарта_Key: EP1, ДатаВыписки: "2026-12-14T12:00:00", РезультатГоспитализации: "Улучшение", ДанныеОпераций: [{ НаименованиеОперации: "თრომბექტომია", ДатаНачала: "2026-12-12T11:00:00", ВидАнестезии: "ადგილობრივი" }] }],
    Document_ПереводПациентаВДругоеОтделение: [{ Ref_Key: guid("72800000", 1), Date: "2026-12-11T14:00:00", DeletionMark: false, ОтделениеИз_Key: ANGIOLOGY_DEPARTMENT_ID, ОтделениеВ_Key: POSTOP_ICU_DEPARTMENT_ID }],
    InformationRegister_ДвижениеПациентовВСтационаре_RecordType: state.unorderedMovements
      ? [
          { Period: "2026-12-10T09:20:00", Active: true, МедицинскаяКарта_Key: EP1, Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM_1 },
          { Period: "2026-12-12T14:00:00", Active: true, МедицинскаяКарта_Key: EP1, Подразделение_Key: POSTOP_ICU_DEPARTMENT_ID, Палата_Key: ROOM_1 },
          { Period: "2026-12-13T18:00:00", Active: false, МедицинскаяКарта_Key: EP1, Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM_1 },
        ]
      : [{ Period: "2026-12-10T09:20:00", Active: true, МедицинскаяКарта_Key: EP1, Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: ROOM_1 }],
    InformationRegister_СведенияОДиагнозахПациентов_RecordType: [
      { Period: "2026-12-10T09:15:00", Recorder: ADM_DOC_KEY, Recorder_Type: "StandardODATA.Document_ПоступлениеПациентаВСтационар", LineNumber: 1, Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: "00000000-0000-0000-0000-000000000000", ТипДиагноза: "Направительный", Диагноз_Key: ICD_MAIN, ДиагнозПроизвольно: "" },
      { Period: "2026-12-14T12:00:00", Recorder: guid("71800000", 1), Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара", LineNumber: 1, Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: EP1, ТипДиагноза: "Основной", Диагноз_Key: ICD_MAIN, ДиагнозПроизвольно: "" },
      { Period: "2026-12-14T12:00:00", Recorder: guid("71800000", 1), Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара", LineNumber: 2, Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: EP1, ТипДиагноза: "Осложнение", Диагноз_Key: ICD_COMP, ДиагнозПроизвольно: "" },
      { Period: "2026-12-14T12:00:00", Recorder: guid("71800000", 1), Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара", LineNumber: 3, Active: true, Пациент_Key: P1, МедицинскаяКарта_Key: EP1, ТипДиагноза: "Сопутствующий", Диагноз_Key: ICD_CONC, ДиагнозПроизвольно: "" },
    ],
    InformationRegister_ИспользуемоеСоглашениеСтационар_RecordType: [{ Period: "2026-12-10T09:15:00", Active: true, Соглашение_Key: AGR_KEY }],
    Document_ЖурналОпераций: [{ Ref_Key: guid("73800000", 1), Date: "2026-12-11T10:00:00", DeletionMark: false, ОперативноеВмешательство_Key: OP_CAT_KEY, ДатаНачала: "2026-12-11T10:00:00", ВидАнестезии: "ზოგადი", Осложнения: "არა" }],
    InformationRegister_ЛечащиеВрачи_RecordType: [{ Period: "2026-12-10T10:00:00", МедицинскаяКарта_Key: EP1, ЛечащийВрач_Key: EMP_DOC }],
  });

  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const rawPath = decodeURIComponent(url.pathname.replace(/^\/odata\//, ""));
    const entity = rawPath.replace(/\([^)]*\)/g, "");
    calls.push({ entity, select: url.searchParams.get("$select") ?? "" });
    if (state.delayMs && entity === "Document_Форма066у") await new Promise(r => setTimeout(r, state.delayMs));
    if (state.outage503 && !(entity in catalogs)) return new Response("Service Unavailable", { status: 503 });
    if (state.failCatalog503 && (entity === "Catalog_бит_ЗначенияКлассификаторовМинздрав" || (entity === "Catalog_СтруктураПредприятия" && rawPath.includes("guid'")))) {
      return new Response("Service Unavailable", { status: 503 });
    }
    if (state.failOptionalRegisters && optionalFailing.has(entity)) return new Response("Not Found", { status: 404 });

    const guidMatch = rawPath.match(/guid'([0-9a-f-]+)'/i);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (entity === "Catalog_ШаблоныМедицинскихДокументов" && guidMatch?.[1]?.toLowerCase() === TPL_MKURNALI) {
      if (state.template503) return new Response("Bad Gateway", { status: 503 });
      return json({ Ref_Key: TPL_MKURNALI, Description: "მკურნალი ექიმის ჩანაწერი", DataVersion: "v1", DeletionMark: false, Шаблон_Base64Data: state.corruptTemplateEpf ? Buffer.from("not-valid-epf").toString("base64") : epfB64 });
    }
    if (guidMatch && `${entity}:${guidMatch[1]!.toLowerCase()}` in singleEntities) {
      return json(singleEntities[`${entity}:${guidMatch[1]!.toLowerCase()}`]);
    }
    if (entity in catalogs) return json({ value: catalogs[entity] });
    return json({ value: baseTables()[entity] ?? [] });
  }) as typeof fetch;

  const odata = new ODataClient({ baseUrl: "http://mock-1c/odata", username: "u", password: "p", maxRetries: 0, fetchImpl, logger: { info() {}, warn() {}, error() {} } });
  const cache = new ReferenceCache(odata);
  await cache.refreshAll();
  calls.length = 0;

  const app = Fastify({ logger: false });
  registerTitleSheetRoutes(app, { cache, odata, now });
  registerPrintLayoutRoutes(app, { cache, odata, now });
  registerDocumentRoutes(app, { cache, odata, templateCategories: new TemplateCategoryRegistry(), now });
  return { app, calls, state, advanceMs: (ms: number) => { clockMs += ms; } };
}

test("Title Sheet assembles Form N 108/ნ, dedupes ops, omits Active on ЛечащиеВрачи, caches & dedupes", async () => {
  const { app, calls, advanceMs } = await createTestHarness({ delayMs: 25 });
  const [r1, r2] = await Promise.all([
    app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` }),
    app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` }),
  ]);
  assert.equal(r1.statusCode, 200); assert.equal(r2.statusCode, 200);
  const body = r1.json<TitleSheetResponse>();

  assert.equal(body.cardNumber, "1001/26");
  assert.equal(body.fullName, "სატესტო პაციენტი 1");
  assert.equal(body.personalId, "01001000001");
  assert.equal(body.maritalStatus, "married");
  assert.equal(body.bloodGroupRh, "A(II) Rh+");
  assert.equal(body.insuranceCompany, "სატესტო დაზღვევა");
  assert.equal(body.departmentName, "ანგიოლოგია");
  assert.equal(body.transportType, "საკაცე");
  assert.equal(body.urgentAdmission, true); assert.equal(body.plannedAdmission, false);
  assert.ok(body.referralDiagnosis.includes("I70.2"));
  assert.ok(body.finalComplications.includes("I74.3"));
  assert.equal(body.outcome, "improved"); assert.equal(body.bedDays, 4);
  assert.equal(body.attendingDoctor, "ექიმი ტესტი 1");
  assert.equal(body.departmentHead, "განყოფილების ხელმძღვანელი ტესტი");
  assert.equal(body.operations.length, 2);

  const attCall = calls.find(c => c.entity === "InformationRegister_ЛечащиеВрачи_RecordType");
  assert.ok(attCall && !attCall.select.includes("Active"));
  const countAfterWave = calls.length;
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` })).statusCode, 200);
  assert.equal(calls.length, countAfterWave);
  advanceMs(1_000);
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet?refresh=1` })).statusCode, 200);
  assert.ok(calls.length > countAfterWave);
});

test("C1 + M2 + Minor #4: strict episode isolation, 503 outage protection without cache poisoning, and sorted movement head", async () => {
  // C1: Episode 1 must NEVER inherit Episode 1B's admission document
  const c1 = await createTestHarness({ unlinkedEp1Mode: true });
  const ep1Res = await c1.app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` });
  assert.equal(ep1Res.statusCode, 200);
  assert.equal(ep1Res.json<TitleSheetResponse>().transportType, "");
  assert.equal(ep1Res.json<TitleSheetResponse>().broughtBy, "");

  // M2: Full 1C outage returns 503 (never cached blank 200) and recovers cleanly; transient catalog 503 never poisons 6h lookup
  const m2 = await createTestHarness({ outage503: true });
  const failRes = await m2.app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` });
  assert.equal(failRes.statusCode, 503);
  m2.state.outage503 = false;
  m2.state.failCatalog503 = true;
  const partialRes = await m2.app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` });
  assert.equal(partialRes.statusCode, 200);
  assert.equal(partialRes.json<TitleSheetResponse>().bloodGroupRh, "");
  m2.state.failCatalog503 = false;
  const recoveredRes = await m2.app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet?refresh=1` });
  assert.equal(recoveredRes.statusCode, 200);
  assert.equal(recoveredRes.json<TitleSheetResponse>().bloodGroupRh, "A(II) Rh+");
  assert.equal(recoveredRes.json<TitleSheetResponse>().departmentHead, "განყოფილების ხელმძღვანელი ტესტი");

  // Minor #4: Latest active movement by Period drives both departmentName and departmentHead
  const m4 = await createTestHarness({ unorderedMovements: true });
  const m4Body = (await m4.app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` })).json<TitleSheetResponse>();
  assert.equal(m4Body.departmentName, "პოსტოპერაციული ინტენსიური");
  assert.equal(m4Body.departmentHead, "ინტენსიურის ხელმძღვანელი ტესტი");
});

test("Missing optional registers degrade cleanly; bad GUIDs (400), cross-patient (404), printLayouts 422/502 & full1cFields", async () => {
  const { app, calls, state } = await createTestHarness({ failOptionalRegisters: true });
  const okRes = await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP1}/title-sheet` });
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.json<TitleSheetResponse>().personalId, "");
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/bad/episodes/${EP1}/title-sheet` })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: `/api/patients/${P1}/episodes/${EP2}/title-sheet` })).statusCode, 404);

  const list = (await app.inject({ method: "GET", url: "/api/print/templates" })).json<{ items: PrintTemplateSummary[] }>();
  assert.equal(list.items.length, 6);
  assert.equal(list.items[0]!.templateId, TPL_MKURNALI);

  // Minor #2: 502 on upstream 503 and 422 on corrupt EPF without poisoning cache
  state.template503 = true;
  assert.equal((await app.inject({ method: "GET", url: "/api/print/templates/mkurnali" })).statusCode, 502);
  state.template503 = false;
  state.corruptTemplateEpf = true;
  assert.equal((await app.inject({ method: "GET", url: "/api/print/templates/mkurnali" })).statusCode, 422);
  state.corruptTemplateEpf = false;

  const layoutBody = (await app.inject({ method: "GET", url: "/api/print/templates/mkurnali" })).json<PrintTemplateLayoutResponse>();
  assert.deepEqual(layoutBody.layout.parameters, ["ФИОПациента"]);
  const cBefore = calls.length;
  assert.equal((await app.inject({ method: "GET", url: "/api/print/templates/mkurnali" })).statusCode, 200);
  assert.equal(calls.length, cBefore);
  assert.equal((await app.inject({ method: "GET", url: "/api/print/templates/unknown-slug" })).statusCode, 400);

  const docBody = (await app.inject({ method: "GET", url: `/api/documents/${MED_DOC_ID}` })).json<DocumentDetailResponse>();
  assert.equal(docBody.full1cFields?.["ФИОПациента"], "სატესტო პაციენტი 1");
});
