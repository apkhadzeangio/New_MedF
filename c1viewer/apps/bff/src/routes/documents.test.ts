import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_GUID,
  LAB_SYSTEM_USER_ID,
  buildOrderSummaryText,
  cleanServiceNomenclatureName,
} from "@1c-to-1r/shared";
import {
  indexServiceStatusesByUid,
  isLabDocumentRow,
  isServiceOrderTemplate,
  resolveOrderOrFallbackDetail,
} from "./documents.ts";
import { TemplateCategoryRegistry } from "../config/templateCategoryRegistry.ts";

const TECH_NOM_ID = "4f796faf-a7e2-11e5-917a-bcee7bdf6978";

test("isLabDocumentRow follows §5 + Item 5 rule (LIS system user OR populated ПоказателиЗдоровья)", () => {
  assert.equal(
    isLabDocumentRow({
      CDAДокумент_Key: EMPTY_GUID,
      бит_Автор_Key: LAB_SYSTEM_USER_ID,
      Ответственный_Key: LAB_SYSTEM_USER_ID,
    }),
    true
  );

  assert.equal(
    isLabDocumentRow(
      {
        CDAДокумент_Key: EMPTY_GUID,
        бит_Автор_Key: "7340b2cd-ffbc-11e5-90b0-bcee7bdf6978",
        Ответственный_Key: "7340b2cd-ffbc-11e5-90b0-bcee7bdf6978",
      },
      true
    ),
    true
  );

  assert.equal(
    isLabDocumentRow({
      CDAДокумент_Key: EMPTY_GUID,
      бит_Автор_Key: "7340b2cd-ffbc-11e5-90b0-bcee7bdf6978",
      Ответственный_Key: "7340b2cd-ffbc-11e5-90b0-bcee7bdf6978",
    }),
    false
  );
});

test("Production template-categories.json maps all 6 newly added templates (none fall into სხვა) and hides სატესტოო", () => {
  const reg = new TemplateCategoryRegistry();
  assert.deepEqual(reg.classify("სატესტოო", false), { hidden: true });

  const sixRequired: Array<[string, string]> = [
    ["ჰისტომორფოლოგიური მიმართვა", "ლაბორატორია"],
    ["წინასაოპერაციო კვლევები", "ოპერაცია და ანესთეზია"],
    ["სისხლის გადასხმის მიმართვის ფურცელი", "პროცედურა"],
    ["ინტრაკავერნოზული ნემსი - ტესტი A", "პროცედურა"],
    ["კლინიკური დიაგნოზი", "ექიმის ჩანაწერი"],
    ["C ჰეპატიტის მიმართვა", "ლაბორატორია"],
  ];

  for (const [tmpl, expectedCategory] of sixRequired) {
    const res = reg.classify(tmpl, false);
    assert.equal(res.hidden, false, `${tmpl} should not be hidden`);
    if (!res.hidden) {
      assert.notEqual(res.category, "სხვა", `${tmpl} must NOT fall into სხვა`);
      assert.equal(res.category, expectedCategory);
    }
  }
});

test("Fixture 1: Service order with 3 services (done+result, pending, cancelled) + technical row -> 3 rows, 1 link, no შაბლონების ნომენკლატურა", () => {
  const orderId = "80b38487-4730-11f1-8273-000c297bcadb";
  const labResultId = "23144d1b-4769-11f1-8273-000c297bcadb";

  const nomenclatureById = new Map<string, string>([
    [TECH_NOM_ID, "შაბლონების ნომენკლატურა"],
    ["nom-crea", "კრეატინინი სისხლში (CREA) 'BL.9.3"],
    ["nom-bronch", "ბრონქოსკოპია - GCE012"],
    ["nom-consult", "ანგიოლოგის კონსულტაცია - ZYZX90"],
  ]);

  const statusByUid = indexServiceStatusesByUid([
    {
      УникальныйИдентификаторУслуги: "uid-done",
      СтатусУслуги: "Выполнена",
      ДатаВыполнения: "2026-05-04T07:27:14",
      Документ: labResultId,
      Документ_Type: "StandardODATA.Document_МедицинскийДокумент",
    },
    {
      УникальныйИдентификаторУслуги: "uid-pending",
      СтатусУслуги: "НаВыполнение",
      ДатаВыполнения: "0001-01-01T00:00:00",
      Документ: orderId, // Initial pending entry points to the order itself -> must NOT show link or self-completed text!
      Документ_Type: "StandardODATA.Document_МедицинскийДокумент",
    },
    {
      УникальныйИдентификаторУслуги: "uid-cancelled",
      СтатусУслуги: "Отменена",
      ДатаВыполнения: "0001-01-01T00:00:00",
      Документ: "cancel-doc-001",
      Документ_Type: "StandardODATA.Document_ОтменаНазначенныхУслуг",
    },
  ]);

  const detail = resolveOrderOrFallbackDetail({
    docId: orderId,
    date: "2026-05-04T00:42:38",
    dateFormatted: "04.05.2026 00:42",
    rawTemplateName: "მომსახურებების დანიშვნა",
    displayTemplateName: "მომსახურებების დანიშვნა",
    authorName: "ექიმი",
    posted: true,
    note: "",
    assigned: [
      {
        LineNumber: 1,
        Номенклатура_Key: "nom-crea",
        УникальныйИдентификаторУслуги: "uid-done",
        ЦИТО: true,
      },
      {
        LineNumber: 2,
        Номенклатура_Key: "nom-bronch",
        УникальныйИдентификаторУслуги: "uid-pending",
        ЦИТО: false,
      },
      {
        LineNumber: 3,
        Номенклатура_Key: "nom-consult",
        УникальныйИдентификаторУслуги: "uid-cancelled",
        ЦИТО: false,
      },
    ],
    // Technical creation row in ВыполненныеУслуги must be completely ignored!
    executed: [
      {
        LineNumber: 1,
        Номенклатура_Key: TECH_NOM_ID,
        УникальныйИдентификаторУслуги: "uid-tech-creation",
        ДатаВыполнения: "2026-05-04T00:42:38",
      },
    ],
    performers: [],
    statusByUid,
    nomenclatureById,
    employeesById: new Map(),
    usersById: new Map(),
  });

  assert.equal(detail.kind, "order");
  assert.equal(detail.templateName, "დანიშნული მომსახურებები");
  assert.deepEqual(detail.orderCounts, {
    total: 3,
    done: 1,
    pending: 1,
    cancelled: 1,
    unknown: 0,
  });

  const rows = detail.orderRows ?? [];
  assert.equal(rows.length, 3);
  assert.ok(
    !rows.some(r => r.serviceName.includes("შაბლონების ნომენკლატურა")),
    "Technical nomenclature row must never appear"
  );

  // MoH / NCSP codes stripped cleanly
  assert.equal(rows[0]?.serviceName, "კრეატინინი სისხლში (CREA)");
  assert.equal(rows[0]?.cito, true);
  assert.equal(rows[0]?.statusCode, "done");
  assert.equal(rows[0]?.statusLabelGe, "შესრულდა");
  assert.equal(rows[0]?.executedAtFormatted, "04.05.2026 07:27");
  assert.equal(rows[0]?.resultDocumentId, labResultId);

  assert.equal(rows[1]?.serviceName, "ბრონქოსკოპია");
  assert.equal(rows[1]?.statusCode, "pending");
  assert.equal(rows[1]?.statusLabelGe, "ელოდება");
  assert.equal(rows[1]?.resultDocumentId, null);
  assert.equal(rows[1]?.resultNoteGe, "");

  assert.equal(rows[2]?.serviceName, "ანგიოლოგის კონსულტაცია");
  assert.equal(rows[2]?.statusCode, "cancelled");
  assert.equal(rows[2]?.statusLabelGe, "გაუქმდა");
  assert.equal(rows[2]?.resultDocumentId, null);

  const links = rows.filter(r => r.resultDocumentId !== null);
  assert.equal(links.length, 1);
  assert.equal(isServiceOrderTemplate("დანიშნულების ფურცელი"), true);
});

test("Fixture 2: ECG order where Документ equals the order itself -> „შესრულდა, ოქმი 1C-ში არ ინახება“", () => {
  const ecgOrderId = "077d59ef-3cae-11f1-8273-000c297bcadb";
  const nomenclatureById = new Map<string, string>([
    ["nom-ecg", "ელექტროკარდიოგრაფია - FXF000"],
  ]);
  const statusByUid = indexServiceStatusesByUid([
    {
      УникальныйИдентификаторУслуги: "uid-ecg",
      СтатусУслуги: "Выполнена",
      ДатаВыполнения: "2026-05-04T12:10:00",
      Документ: ecgOrderId,
      Документ_Type: "StandardODATA.Document_МедицинскийДокумент",
    },
  ]);

  const detail = resolveOrderOrFallbackDetail({
    docId: ecgOrderId,
    date: "2026-05-04T11:54:19",
    dateFormatted: "04.05.2026 11:54",
    rawTemplateName: "მომსახურებების დანიშვნა",
    displayTemplateName: "მომსახურებების დანიშვნა",
    authorName: "ექიმი",
    posted: true,
    note: "",
    assigned: [
      {
        LineNumber: 1,
        Номенклатура_Key: "nom-ecg",
        УникальныйИдентификаторУслуги: "uid-ecg",
      },
    ],
    executed: [],
    performers: [],
    statusByUid,
    nomenclatureById,
    employeesById: new Map(),
    usersById: new Map(),
  });

  assert.equal(detail.kind, "order");
  assert.equal(detail.orderRows?.length, 1);
  assert.equal(detail.orderRows?.[0]?.serviceName, "ელექტროკარდიოგრაფია");
  assert.equal(detail.orderRows?.[0]?.statusLabelGe, "შესრულდა");
  assert.equal(detail.orderRows?.[0]?.resultDocumentId, null);
  assert.equal(
    detail.orderRows?.[0]?.resultNoteGe,
    "შესრულდა, ოქმი 1C-ში არ ინახება"
  );
});

test("Fixture 3: Textless surgery protocol with ONLY technical row in ВыполненныеУслуги -> empty kind + missingProtocolText banner without table", () => {
  const nomenclatureById = new Map<string, string>([
    [TECH_NOM_ID, "შაბლონების ნომენკლატურა"],
    ["nom-real-consult", "კარდიოლოგის კონსულტაცია - ZYZX90"],
  ]);

  const textlessSurgery = resolveOrderOrFallbackDetail({
    docId: "surg-empty-1",
    date: "2026-05-10T14:00:00",
    dateFormatted: "10.05.2026 14:00",
    rawTemplateName: "ოპერაციის ოქმი კატლაბი 2",
    displayTemplateName: "ოპერაციის ოქმი კატლაბი 2",
    authorName: "ქირურგი",
    posted: true,
    note: "",
    assigned: [],
    executed: [
      {
        LineNumber: 1,
        Номенклатура_Key: TECH_NOM_ID,
        ДатаВыполнения: "2026-05-10T14:00:00",
      },
    ],
    performers: [],
    statusByUid: new Map(),
    nomenclatureById,
    employeesById: new Map(),
    usersById: new Map(),
  });

  assert.equal(textlessSurgery.kind, "empty");
  assert.equal(textlessSurgery.missingProtocolText, true);
  assert.equal(textlessSurgery.serviceRows, undefined);

  // Contrast: untemplated consultation with a REAL service in ВыполненныеУслуги still renders kind: "services"
  const untemplatedConsult = resolveOrderOrFallbackDetail({
    docId: "consult-untemplated-1",
    date: "2026-05-10T15:00:00",
    dateFormatted: "10.05.2026 15:00",
    rawTemplateName: "",
    displayTemplateName: "უსათაურო დოკუმენტი",
    authorName: "კონსულტანტი",
    posted: true,
    note: "",
    assigned: [],
    executed: [
      {
        LineNumber: 1,
        Номенклатура_Key: "nom-real-consult",
        ДатаВыполнения: "2026-05-10T15:05:00",
      },
    ],
    performers: [],
    statusByUid: new Map(),
    nomenclatureById,
    employeesById: new Map(),
    usersById: new Map(),
  });

  assert.equal(untemplatedConsult.kind, "services");
  assert.equal(untemplatedConsult.serviceRows?.length, 1);
  assert.equal(
    untemplatedConsult.serviceRows?.[0]?.serviceName,
    "კარდიოლოგის კონსულტაცია"
  );
});

test("buildOrderSummaryText & cleanServiceNomenclatureName format concise timeline summary", () => {
  assert.equal(
    cleanServiceNomenclatureName("კრეატინინი სისხლში (CREA) 'BL.9.3"),
    "კრეატინინი სისხლში (CREA)"
  );
  assert.equal(
    cleanServiceNomenclatureName("ელექტროკარდიოგრაფია - FXF000"),
    "ელექტროკარდიოგრაფია"
  );

  const summary = buildOrderSummaryText({
    serviceNames: [
      "სისხლის საერთო ანალიზი (CBC+6diff) 'BL.6",
      "კრეატინინი სისხლში (CREA) 'BL.9.3",
      "კალიუმი სისხლში/პლაზმაში (K+) 'BL.14.2",
      "C-რეაქტიული ცილა სისხლში (CRP) 'BL.7.9.1",
      "ალბუმინი (ALB) 'BL.7.4",
      "AST (AST) 'BL.11.2.1",
      "ALT (ALT) 'BL.11.2.2",
      "კოაგულოგრამა 'CG.2.1",
      "შარდის საერთო ანალიზი (Urinalisys) 'UR.7",
    ],
    doneCount: 9,
  });
  assert.equal(summary, "დანიშნა: CBC, CREA, K+, CRP +5 · 9/9 შესრულდა");
});
