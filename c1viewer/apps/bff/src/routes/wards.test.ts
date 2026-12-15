import test from "node:test";
import assert from "node:assert/strict";
import {
  ANGIOLOGY_DEPARTMENT_ID,
  EMPTY_GUID,
  POSTOP_ICU_DEPARTMENT_ID,
} from "@1c-to-1r/shared";
import type {
  CachedCard,
  CachedPatient,
  CachedRoom,
} from "../cache/referenceCache.ts";
import { ReferenceCache } from "../cache/referenceCache.ts";
import { ODataClient } from "../odata/odataClient.ts";
import {
  buildWardPatientList,
  extractDiagnosisFromCdaXml,
  resolveScopedDepartment,
} from "./wards.ts";

test("ReferenceCache.getActiveDepartments and resolveScopedDepartment strictly limit scope to ანგიოლოგია and პოსტოპერაციული ინტენსიური", async () => {
  const CARDIO_ID = "926fab6c-a67e-11e5-917a-bcee7bdf6978";
  const ER_ID = "32941c22-175f-11eb-812f-000c297bcadb";

  const mockFixtures: Record<string, unknown[]> = {
    Catalog_ТипыМедицинскихКарт: [],
    Catalog_бит_СтатусыИсторииГоспитализации: [],
    Catalog_СтруктураПредприятия: [
      { Ref_Key: CARDIO_ID, Description: "კარდიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false },
      { Ref_Key: POSTOP_ICU_DEPARTMENT_ID, Description: "პოსტოპერაციული ინტენსიური", Parent_Key: EMPTY_GUID, DeletionMark: false },
      { Ref_Key: ANGIOLOGY_DEPARTMENT_ID, Description: "ანგიოლოგია", Parent_Key: EMPTY_GUID, DeletionMark: false },
      { Ref_Key: ER_ID, Description: "ER", Parent_Key: EMPTY_GUID, DeletionMark: false },
    ],
    Catalog_ШаблоныМедицинскихДокументов: [],
    Catalog_Пользователи: [],
    Catalog_Сотрудники: [],
    Catalog_Номенклатура: [],
    ChartOfCharacteristicTypes_ВидыПоказателейЗдоровья: [],
    Catalog_ЕдиницыИзмеренияПоказателей: [],
    Catalog_Палаты: [
      { Ref_Key: "r-16", Description: "პალატა 16", Палата: "12", Отделение_Key: ANGIOLOGY_DEPARTMENT_ID, DeletionMark: false },
    ],
    Catalog_МКБ10: [],
    Catalog_Картотека: [],
    Catalog_МедицинскиеКарты: [],
  };

  const client = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl: async input => {
      const ent = String(input).split("/odata/standard.odata/")[1]?.split("?")[0] ?? "";
      return new Response(JSON.stringify({ value: mockFixtures[ent] ?? [] }), { status: 200 });
    },
  });

  const cache = new ReferenceCache(client);
  await cache.refreshAll();

  const depts = cache.getActiveDepartments();
  assert.deepEqual(
    depts.map(d => d.name),
    ["ანგიოლოგია", "პოსტოპერაციული ინტენსიური"]
  );
  assert.ok(resolveScopedDepartment(ANGIOLOGY_DEPARTMENT_ID, cache));
  assert.ok(resolveScopedDepartment(POSTOP_ICU_DEPARTMENT_ID, cache));
  assert.equal(resolveScopedDepartment(CARDIO_ID, cache), null);
  assert.equal(resolveScopedDepartment(ER_ID, cache), null);

  // Also verify room 16 uses Description ("პალატა 16") rather than duplicated Палата ("12")
  assert.equal(cache.data.roomsById.get("r-16")?.name, "პალატა 16");
  assert.equal(cache.data.roomsById.get("r-16")?.shortCode, "12");
});

test("extractDiagnosisFromCdaXml extracts primary diagnosis from Angiology entry1C XML properties in priority order", () => {
  const preOpXml = `
    <ClinicalDocument1C>
      <entry1C>
        <d7p1:Structure>
          <d7p1:Property name="Жалобы">
            <d7p1:Value xsi:type="xs:string">ტკივილი სიარულისას</d7p1:Value>
          </d7p1:Property>
          <d7p1:Property name="КлиническийДиагноз">
            <d7p1:Value xsi:type="xs:string">კიდურების არტერიების ათეროსკლეროზი (I70.2)</d7p1:Value>
          </d7p1:Property>
        </d7p1:Structure>
      </entry1C>
    </ClinicalDocument1C>
  `;
  assert.equal(
    extractDiagnosisFromCdaXml(preOpXml),
    "კიდურების არტერიების ათეროსკლეროზი (I70.2)"
  );

  const attendingXml = `
    <ClinicalDocument1C>
      <entry1C>
        <d7p1:Property name="DS">
          <d7p1:Value xsi:type="xs:string">ქვემო კიდურის ვენების ვარიკოზული დაავადება I83.9</d7p1:Value>
        </d7p1:Property>
      </entry1C>
    </ClinicalDocument1C>
  `;
  assert.equal(
    extractDiagnosisFromCdaXml(attendingXml),
    "ქვემო კიდურის ვენების ვარიკოზული დაავადება I83.9"
  );
});

test("buildWardPatientList filters out discharged/stale/virtual-x rows, separates physical rooms vs pre-op room p, and sorts by room number", () => {
  const now = new Date("2026-12-12T08:00:00Z");

  const patientsById = new Map<string, CachedPatient>([
    ["p-r10", { id: "p-r10", fullName: "ბერიძე ზურაბ", normName: "ბერიძე ზურაბ", nameTokens: ["ბერიძე", "ზურაბ"], departed: false }],
    ["p-r2", { id: "p-r2", fullName: "აბაშიძე ნინო", normName: "აბაშიძე ნინო", nameTokens: ["აბაშიძე", "ნინო"], departed: false }],
    ["p-pre", { id: "p-pre", fullName: "კაპანაძე დავით", normName: "კაპანაძე დავით", nameTokens: ["კაპანაძე", "დავით"], departed: false }],
    ["p-dis-x", { id: "p-dis-x", fullName: "გაწერილი პალატიდან", normName: "გაწერილი", nameTokens: ["გაწერილი"], departed: false }],
    ["p-dis-066", { id: "p-dis-066", fullName: "გაწერილი ფორმით", normName: "გაწერილი", nameTokens: ["გაწერილი"], departed: false }],
    ["p-stale", { id: "p-stale", fullName: "ძველი ჩარჩენილი", normName: "ძველი", nameTokens: ["ძველი"], departed: false }],
  ]);

  const makeCard = (id: string, patientId: string, num: string, opened: string): CachedCard => ({
    id,
    patientId,
    number: num,
    normNumber: num,
    shortDigits: num,
    openedDate: opened,
    closedDate: null,
    typeId: "stat",
    statusId: "open",
  });

  const cardsById = new Map<string, CachedCard>([
    ["c-r10", makeCard("c-r10", "p-r10", "4210/26", "2026-12-08T10:00:00")],
    ["c-r2", makeCard("c-r2", "p-r2", "4220/26", "2026-12-10T10:00:00")],
    ["c-pre", makeCard("c-pre", "p-pre", "4234/26", "2026-12-09T09:00:00")],
    ["c-dis-x", makeCard("c-dis-x", "p-dis-x", "4200/26", "2026-12-05T10:00:00")],
    ["c-dis-066", makeCard("c-dis-066", "p-dis-066", "4190/26", "2026-12-01T10:00:00")],
    ["c-stale", makeCard("c-stale", "p-stale", "1100/25", "2025-05-01T10:00:00")],
  ]);

  const roomsById = new Map<string, CachedRoom>([
    ["room-2", { id: "room-2", name: "პალატა 02", shortCode: "2", departmentId: ANGIOLOGY_DEPARTMENT_ID }],
    ["room-10", { id: "room-10", name: "პალატა 10", shortCode: "10", departmentId: ANGIOLOGY_DEPARTMENT_ID }],
    ["room-p", { id: "room-p", name: "წინასაოპერაციო კვლევები", shortCode: "p", departmentId: ANGIOLOGY_DEPARTMENT_ID }],
    ["room-x", { id: "room-x", name: "გაწერილი პაციენტი", shortCode: "x", departmentId: ANGIOLOGY_DEPARTMENT_ID }],
  ]);

  const res = buildWardPatientList({
    departmentId: ANGIOLOGY_DEPARTMENT_ID,
    departmentName: "ანგიოლოგია",
    physicalBeds: 33,
    movements: [
      { Period: "2026-12-09T12:00:00", Пациент_Key: "p-r10", МедицинскаяКарта_Key: "c-r10", ТипДвижения: "ПереводВнутриОтделения", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: "room-10" },
      { Period: "2026-12-10T11:00:00", Пациент_Key: "p-r2", МедицинскаяКарта_Key: "c-r2", ТипДвижения: "ПереводВнутриОтделения", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: "room-2" },
      { Period: "2026-12-09T09:15:00", Пациент_Key: "p-pre", МедицинскаяКарта_Key: "c-pre", ТипДвижения: "Госпитализация", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: "room-p" },
      { Period: "2026-12-11T15:00:00", Пациент_Key: "p-dis-x", МедицинскаяКарта_Key: "c-dis-x", ТипДвижения: "ПереводВнутриОтделения", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: "room-x" },
      { Period: "2026-12-02T10:00:00", Пациент_Key: "p-dis-066", МедицинскаяКарта_Key: "c-dis-066", ТипДвижения: "ПереводВнутриОтделения", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: "room-2" },
      { Period: "2025-05-02T10:00:00", Пациент_Key: "p-stale", МедицинскаяКарта_Key: "c-stale", ТипДвижения: "ПереводВнутриОтделения", Подразделение_Key: ANGIOLOGY_DEPARTMENT_ID, Палата_Key: "room-2" },
    ],
    patientsById,
    cardsById,
    isCardOpen: () => true,
    roomsById,
    demographicsByPatientId: new Map([
      ["p-r2", { birthDate: "1958-04-10T00:00:00", sex: "ჟ" }],
      ["p-r10", { birthDate: "1964-01-20T00:00:00", sex: "მ" }],
    ]),
    form066ByCardId: new Map([
      ["c-dis-066", { Ref_Key: "f-1", МедицинскаяКарта_Key: "c-dis-066", ДатаВыписки: "2026-12-11T13:00:00" }],
    ]),
    dischargeByCardId: new Map(),
    hospDateByCardId: new Map([["c-r10", "2026-12-07T09:30:00"]]),
    diagnosisByCardId: new Map([
      ["c-r2", "კიდურების არტერიების ათეროსკლეროზი (I70.2)"],
      ["c-r10", "მუცლის აორტის ანევრიზმა (I71.4)"],
    ]),
    now,
  });

  assert.equal(res.inRoomCount, 2);
  assert.equal(res.preOpCount, 1);
  assert.equal(res.totalCount, 3);
  // Natural numeric room sorting: პალატა 02 before პალატა 10, then წინასაოპერაციო კვლევები last
  assert.deepEqual(
    res.patients.map(p => p.roomName),
    ["პალატა 02", "პალატა 10", "წინასაოპერაციო კვლევები"]
  );
  // True admission date from Госпитализация (07.12.2026 -> 5 bed-days on 12.12.2026)
  assert.equal(res.patients[1]!.admissionDateFormatted, "07.12.2026");
  assert.equal(res.patients[1]!.bedDays, 5);
  assert.equal(res.patients[0]!.ageYears, 68);
});
