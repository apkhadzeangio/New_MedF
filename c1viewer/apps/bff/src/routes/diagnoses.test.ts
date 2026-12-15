import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_GUID } from "@1c-to-1r/shared";
import type { CachedCard, CachedIcd10 } from "../cache/referenceCache.ts";
import {
  buildPatientDiagnoses,
  stripTrailingIcdCode,
  type RawDiagnosisRegisterRow,
  type RawHospitalizationLinkRow,
} from "./diagnoses.ts";

const PAT_ID = "085fcd9a-b32b-11f0-8269-000c297bcadb";
const CARD_1382 = "c695418b-3ca4-11f1-8273-000c297bcadb";
const CARD_OLD = "246477fa-b32b-11f0-8269-000c297bcadb";

const ICD_I50_1 = "8e6688f9-ae37-11e5-8fd1-bcee7bdf6978";
const ICD_I35_1 = "6fc7f596-ae37-11e5-8fd1-bcee7bdf6978";
const ICD_I50_0 = "8e6688f8-ae37-11e5-8fd1-bcee7bdf6978";
const ICD_I10 = "50e6bba9-ae37-11e5-8fd1-bcee7bdf6978";

function makeFixtures() {
  const icd10ById = new Map<string, CachedIcd10>([
    [
      ICD_I50_1,
      {
        id: ICD_I50_1,
        code: "I50.1",
        description: "მარცხენაპარკუჭოვანი უკმარისობა (I50.1)",
      },
    ],
    [
      ICD_I35_1,
      {
        id: ICD_I35_1,
        code: "I35.1",
        description: "აორტის (სარქვლის) ნაკლოვანება (I35.1)",
      },
    ],
    [
      ICD_I50_0,
      {
        id: ICD_I50_0,
        code: "I50.0",
        description: "გულის შეგუბებითი უკმარისობა (I50.0)",
      },
    ],
    [
      ICD_I10,
      {
        id: ICD_I10,
        code: "I10",
        description: "ესენციური (პირველადი) ჰიპერტენზია (I10)",
      },
    ],
  ]);

  const cardsById = new Map<string, CachedCard>([
    [
      CARD_1382,
      {
        id: CARD_1382,
        patientId: PAT_ID,
        number: "1382/26",
        normNumber: "1382/26",
        shortDigits: "1382",
        openedDate: "2026-04-20T14:35:00",
        closedDate: "2026-05-21T13:00:00",
        typeId: "stat",
        statusId: "closed",
      },
    ],
    [
      CARD_OLD,
      {
        id: CARD_OLD,
        patientId: PAT_ID,
        number: "7700/25",
        normNumber: "7700/25",
        shortDigits: "7700",
        openedDate: "2025-10-27T15:45:00",
        closedDate: "2025-10-31T14:00:00",
        typeId: "stat",
        statusId: "closed",
      },
    ],
  ]);

  return { icd10ById, cardsById };
}

test("stripTrailingIcdCode removes duplicate trailing (CODE) while keeping free-text extensions", () => {
  assert.equal(
    stripTrailingIcdCode("აორტის (სარქვლის) სტენოზი (I35.0)", "I35.0"),
    "აორტის (სარქვლის) სტენოზი"
  );
  assert.equal(
    stripTrailingIcdCode(
      "აორტის (სარქვლის) სტენოზი (I35.0) — მძიმე ხარისხის",
      "I35.0"
    ),
    "აორტის (სარქვლის) სტენოზი (I35.0) — მძიმე ხარისხის"
  );
});

test("buildPatientDiagnoses filters empty/inactive rows, links ER Поступление via Основание_Key, fixes post-discharge Госпитализация date, and builds summary", () => {
  const { icd10ById, cardsById } = makeFixtures();

  const ER_ADM_DOC = "bdb51fe5-3ca4-11f1-8273-000c297bcadb";
  const HOSP_DOC = "c695418d-3ca4-11f1-8273-000c297bcadb";
  const DISCH_DOC = "56cc0254-57ba-11f1-8273-000c297bcadb";

  const hospitalizations: RawHospitalizationLinkRow[] = [
    {
      Ref_Key: HOSP_DOC,
      Date: "2026-05-25T01:44:06", // Post-discharge statistical edit date
      ДатаГоспитализации: "2026-04-20T14:35:01", // Actual admission timestamp!
      МедицинскаяКарта_Key: CARD_1382,
      Основание_Key: ER_ADM_DOC,
      DeletionMark: false,
    },
  ];

  const registerRows: RawDiagnosisRegisterRow[] = [
    // 1. Empty placeholder referral row from ER admission -> must be filtered out
    {
      Period: "2026-04-20T14:35:00",
      Recorder: ER_ADM_DOC,
      Recorder_Type: "StandardODATA.Document_ПоступлениеПациентаВСтационар",
      LineNumber: 1,
      Active: true,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: EMPTY_GUID,
      ТипДиагноза: "Направительный",
      Диагноз_Key: EMPTY_GUID,
      ДиагнозПроизвольно: "",
      бит_Болезнь_Key: EMPTY_GUID,
    },
    // 2. Filled ER admission diagnosis with empty МедицинскаяКарта_Key -> must link to CARD_1382 via Основание_Key!
    {
      Period: "2026-04-20T14:35:00",
      Recorder: ER_ADM_DOC,
      Recorder_Type: "StandardODATA.Document_ПоступлениеПациентаВСтационар",
      LineNumber: 2,
      Active: true,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: EMPTY_GUID,
      ТипДиагноза: "Первичный",
      Диагноз_Key: ICD_I50_1,
      ДиагнозПроизвольно: "მარცხენაპარკუჭოვანი უკმარისობა (I50.1)",
    },
    // 3. Inactive row -> must be filtered out
    {
      Period: "2026-05-20T10:00:00",
      Recorder: "deadbeef-0000-0000-0000-000000000000",
      Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара",
      LineNumber: 1,
      Active: false,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: CARD_1382,
      ТипДиагноза: "Основной",
      Диагноз_Key: ICD_I10,
      ДиагнозПроизвольно: "ესენციური (პირველადი) ჰიპერტენზია (I10)",
    },
    // 4. Госпитализация re-saved 4 days after discharge -> effective date must be 20.04.2026, not 25.05.2026!
    {
      Period: "2026-05-25T01:44:06",
      Recorder: HOSP_DOC,
      Recorder_Type: "StandardODATA.Document_Госпитализация",
      LineNumber: 2,
      Active: true,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: CARD_1382,
      ТипДиагноза: "Первичный",
      Диагноз_Key: ICD_I50_1,
      ДиагнозПроизвольно: "მარცხენაპარკუჭოვანი უკმარისობა (I50.1)",
    },
    // 5. Discharge diagnoses (2 primary, 1 complication, 1 comorbidity)
    {
      Period: "2026-05-21T13:00:40",
      Recorder: DISCH_DOC,
      Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара",
      LineNumber: 2,
      Active: true,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: CARD_1382,
      ТипДиагноза: "Основной",
      Диагноз_Key: ICD_I35_1,
      ДиагнозПроизвольно: "აორტის (სარქვლის) ნაკლოვანება (I35.1)",
    },
    {
      Period: "2026-05-21T13:00:40",
      Recorder: DISCH_DOC,
      Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара",
      LineNumber: 1,
      Active: true,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: CARD_1382,
      ТипДиагноза: "Основной",
      Диагноз_Key: ICD_I50_1,
      ДиагнозПроизвольно: "მარცხენაპარკუჭოვანი უკმარისობა (I50.1)",
    },
    {
      Period: "2026-05-21T13:00:40",
      Recorder: DISCH_DOC,
      Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара",
      LineNumber: 3,
      Active: true,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: CARD_1382,
      ТипДиагноза: "Осложнение",
      Диагноз_Key: ICD_I50_0,
      ДиагнозПроизвольно: "გულის შეგუბებითი უკმარისობა (I50.0)",
    },
    {
      Period: "2026-05-21T13:00:40",
      Recorder: DISCH_DOC,
      Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара",
      LineNumber: 9,
      Active: true,
      Пациент_Key: PAT_ID,
      МедицинскаяКарта_Key: CARD_1382,
      ТипДиагноза: "Сопутствующий",
      Диагноз_Key: ICD_I10,
      ДиагнозПроизвольно: "ესენციური (პირველადი) ჰიპერტენზია (I10)",
    },
  ];

  const { summary, items } = buildPatientDiagnoses({
    registerRows,
    hospitalizations,
    icd10ById,
    cardsById,
    episodeFilterId: CARD_1382,
  });

  // 6 valid rows (4 discharge + 1 Госпитализация + 1 ER Поступление linked via Основание_Key)
  assert.equal(items.length, 6);
  // Newest rows must be the 21.05.2026 discharge rows (ordered: primary line 1, primary line 2, complication, comorbidity)
  assert.equal(items[0]!.dateFormatted, "21.05.2026");
  assert.equal(items[0]!.icd10Code, "I50.1");
  assert.equal(items[0]!.description, "მარცხენაპარკუჭოვანი უკმარისობა");
  assert.equal(items[1]!.icd10Code, "I35.1");
  assert.equal(items[2]!.kindGe, "გართულება");
  assert.equal(items[3]!.kindGe, "თანმხლები");
  // Госпитализация and ER Поступление appear at 20.04.2026 (NOT 25.05.2026!)
  assert.equal(items[4]!.dateFormatted, "20.04.2026");
  assert.equal(items[5]!.dateFormatted, "20.04.2026");
  assert.equal(items[5]!.episodeNumber, "1382/26");

  // Summary check (§6.2: ბოლო ძირითადი + თანმხლები + გართულებები, ICD-10 კოდით)
  assert.ok(summary);
  assert.equal(summary.primaryIsInitialFallback, false);
  assert.equal(summary.snapshotDateFormatted, "21.05.2026");
  assert.deepEqual(
    summary.primary.map(x => x.icd10Code),
    ["I50.1", "I35.1"]
  );
  assert.deepEqual(
    summary.complications.map(x => x.icd10Code),
    ["I50.0"]
  );
  assert.deepEqual(
    summary.comorbidities.map(x => x.icd10Code),
    ["I10"]
  );
});

test("buildPatientDiagnoses falls back to deduplicated Первичный diagnosis on newly admitted open episodes without Выписка", () => {
  const { icd10ById, cardsById } = makeFixtures();
  const ER_DOC = "11111111-1111-1111-1111-111111111111";
  const HOSP_DOC = "22222222-2222-2222-2222-222222222222";

  const { summary, items } = buildPatientDiagnoses({
    registerRows: [
      {
        Period: "2026-12-12T06:10:00",
        Recorder: ER_DOC,
        Recorder_Type: "StandardODATA.Document_ПоступлениеПациентаВСтационар",
        LineNumber: 2,
        Active: true,
        Пациент_Key: PAT_ID,
        МедицинскаяКарта_Key: EMPTY_GUID,
        ТипДиагноза: "Первичный",
        Диагноз_Key: ICD_I50_1,
        ДиагнозПроизвольно: "მარცხენაპარკუჭოვანი უკმარისობა (I50.1)",
      },
      {
        Period: "2026-12-12T06:15:00",
        Recorder: HOSP_DOC,
        Recorder_Type: "StandardODATA.Document_Госпитализация",
        LineNumber: 2,
        Active: true,
        Пациент_Key: PAT_ID,
        МедицинскаяКарта_Key: CARD_1382,
        ТипДиагноза: "Первичный",
        Диагноз_Key: ICD_I50_1,
        ДиагнозПроизвольно: "მარცხენაპარკუჭოვანი უკმარისობა (I50.1)",
      },
    ],
    hospitalizations: [
      {
        Ref_Key: HOSP_DOC,
        ДатаГоспитализации: "2026-12-12T06:10:05",
        МедицинскаяКарта_Key: CARD_1382,
        Основание_Key: ER_DOC,
      },
    ],
    icd10ById,
    cardsById,
    episodeFilterId: CARD_1382,
  });

  assert.equal(items.length, 2);
  assert.ok(summary);
  assert.equal(summary.primaryIsInitialFallback, true);
  // Deduplicated in summary card so I50.1 is shown once, not twice
  assert.equal(summary.primary.length, 1);
  assert.equal(summary.primary[0]!.icd10Code, "I50.1");
});

test("buildPatientDiagnoses preserves both ICD-10 catalog name and free text when 1C Диагноз_Key and ДиагнозПроизвольно carry different ICD codes", () => {
  const { icd10ById, cardsById } = makeFixtures();
  const ICD_I33_9 = "6fc7f58f-ae37-11e5-8fd1-bcee7bdf6978";
  icd10ById.set(ICD_I33_9, {
    id: ICD_I33_9,
    code: "I33.9",
    description: "მწვავე ენდოკარდიტი, დაუზუსტებელი (I33.9)",
  });

  const { items } = buildPatientDiagnoses({
    registerRows: [
      {
        Period: "2026-05-21T13:00:40",
        Recorder: "56cc0254-57ba-11f1-8273-000c297bcadb",
        Recorder_Type: "StandardODATA.Document_ВыпискаИзСтационара",
        LineNumber: 1,
        Active: true,
        Пациент_Key: PAT_ID,
        МедицинскаяКарта_Key: CARD_1382,
        ТипДиагноза: "Основной",
        Диагноз_Key: ICD_I33_9,
        ДиагнозПроизвольно: "მარცხენაპარკუჭოვანი უკმარისობა (I50.1)",
      },
    ],
    icd10ById,
    cardsById,
  });

  assert.equal(items.length, 1);
  assert.equal(items[0]!.icd10Code, "I33.9");
  assert.equal(
    items[0]!.description,
    "მწვავე ენდოკარდიტი, დაუზუსტებელი — მარცხენაპარკუჭოვანი უკმარისობა (I50.1)"
  );
});
