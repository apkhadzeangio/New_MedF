import test from "node:test";
import assert from "node:assert/strict";
import { buildPatientLabPoints, cleanLabParameterDisplayName } from "./labs.ts";

test("cleanLabParameterDisplayName strips trailing MoH tariff code while keeping clinical biomarker code", () => {
  assert.equal(
    cleanLabParameterDisplayName("კრეატინინი სისხლში (CREA) 'BL.9.3"),
    "კრეატინინი სისხლში (CREA)"
  );
  assert.equal(
    cleanLabParameterDisplayName("C-რეაქტიული ცილა სისხლში (CRP) 'BL.7.9.1"),
    "C-რეაქტიული ცილა სისხლში (CRP)"
  );
  assert.equal(
    cleanLabParameterDisplayName("ჰემოგლობნი (HGB)"),
    "ჰემოგლობნი (HGB)"
  );
  assert.equal(
    cleanLabParameterDisplayName("საერთაშორისო ნორმალიზებული შეფარდება ( INR)"),
    "საერთაშორისო ნორმალიზებული ფარდობა (INR)"
  );
  assert.equal(
    cleanLabParameterDisplayName("აქტივირებული პარციალური თრომბოპლასტინის დრო (APTT )"),
    "აქტივირებული პარციალური თრომბოპლასტინის დრო (APTT)"
  );
  assert.equal(
    cleanLabParameterDisplayName("პროთრომბინის დრო ( PT)"),
    "პროთრომბინის დრო (PT)"
  );
});

test("buildPatientLabPoints prioritizes document бит_ЕстьОтклонениеОтНормы, falls back to min/max, and filters deleted recorders", () => {
  const labParamsById = new Map([
    ["p-crea", "კრეატინინი სისხლში (CREA) 'BL.9.3"],
    ["p-crp", "C-რეაქტიული ცილა სისხლში (CRP) 'BL.7.9.1"],
  ]);
  const unitsById = new Map([
    ["u-umol", "µmol/L"],
    ["u-mgl", "mg/L"],
  ]);

  const points = buildPatientLabPoints({
    deletedDocIds: new Set(["doc-deleted"]),
    labParamsById,
    unitsById,
    docRows: [
      {
        Ref_Key: "doc-1",
        ПоказателиЗдоровья: [
          {
            LineNumber: "1",
            Показатель_Key: "p-crea",
            Значение: "121.9",
            ЗначениеМинимум: "58.00",
            ЗначениеМаксимум: "110.00",
            бит_Норма: "58 - 110 \\.br\\acc. Ortho VITROS",
            бит_ЕстьОтклонениеОтНормы: true,
          },
        ],
      },
      {
        Ref_Key: "doc-2",
        // Legacy doc without tabular ПоказателиЗдоровья -> should fallback to register min/max
        ПоказателиЗдоровья: [],
      },
    ],
    registerRows: [
      {
        Recorder: "doc-2",
        Recorder_Type: "StandardODATA.Document_МедицинскийДокумент",
        Period: "2026-12-10T09:00:00",
        LineNumber: 1,
        Active: true,
        МедицинскаяКарта_Key: "card-1",
        Пациент_Key: "pat-1",
        ВидРезультата_Key: "p-crp",
        ЕдиницаИзмерения_Key: "u-mgl",
        ЗначениеПоказателяЗдоровья: "5.2",
        ЗначениеПоказателяЗдоровьяМинимум: "0",
        ЗначениеПоказателяЗдоровьяМаксимум: "10.0",
        Флаг: "",
      },
      {
        Recorder: "doc-1",
        Recorder_Type: "StandardODATA.Document_МедицинскийДокумент",
        Period: "2026-12-11T09:00:00",
        LineNumber: 1,
        Active: true,
        МедицинскаяКарта_Key: "card-1",
        Пациент_Key: "pat-1",
        ВидРезультата_Key: "p-crea",
        ЕдиницаИзмерения_Key: "u-umol",
        ЗначениеПоказателяЗдоровья: "121.9",
        ЗначениеПоказателяЗдоровьяМинимум: "58.00",
        ЗначениеПоказателяЗдоровьяМаксимум: "110.00",
        Флаг: "",
      },
      {
        // Deleted recorder doc-deleted (not in docRows) -> must be excluded!
        Recorder: "doc-deleted",
        Recorder_Type: "StandardODATA.Document_МедицинскийДокумент",
        Period: "2026-12-11T12:00:00",
        LineNumber: 1,
        Active: true,
        МедицинскаяКарта_Key: "card-1",
        Пациент_Key: "pat-1",
        ВидРезультата_Key: "p-crea",
        ЕдиницаИзмерения_Key: "u-umol",
        ЗначениеПоказателяЗдоровья: "999",
        ЗначениеПоказателяЗдоровьяМинимум: "58",
        ЗначениеПоказателяЗдоровьяМаксимум: "110",
        Флаг: "",
      },
    ],
  });

  assert.equal(points.length, 2);
  assert.equal(points[0]?.parameterName, "C-რეაქტიული ცილა სისხლში (CRP)");
  assert.equal(points[0]?.flagSource, "range");
  assert.equal(points[0]?.flag, "normal");

  assert.equal(points[1]?.parameterName, "კრეატინინი სისხლში (CREA)");
  assert.equal(points[1]?.flagSource, "document");
  assert.equal(points[1]?.flag, "high");
  assert.equal(points[1]?.normText, "58 - 110");
});
