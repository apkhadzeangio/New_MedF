import type { FastifyInstance } from "fastify";
import {
  EMPTY_GUID,
  cdaXmlToHtml,
  cleanLabParameterDisplayName,
  decode1cCdaBody,
  extractFull1CData,
  formatDateGe,
  formatTimeGe,
  isEmpty1cDate,
  resolveLabFlag,
  type DocumentDetailResponse,
  type LabRowDetail,
  type MxlFieldValues,
} from "@1c-to-1r/shared";
import type { ReferenceCache } from "../cache/referenceCache.ts";
import type { ODataClient } from "../odata/odataClient.ts";
import {
  normalizeTemplateName,
  type TemplateCategoryRegistry,
} from "../config/templateCategoryRegistry.ts";
import {
  GUID_RE,
  escapeHtmlText,
  isLabDocumentRow,
  isServiceOrderTemplate,
  resolveAuthorDisplay,
  resolveOrderOrFallbackDetail,
  type RawAssignedServiceRow,
  type RawExecutedServiceRow,
  type RawPerformerRow,
  type RawServiceStatusRow,
} from "./documentServices.ts";

interface RawDocLabRow {
  LineNumber: string | number;
  Показатель_Key: string;
  ЕдиницаИзмерения_Key: string;
  Значение: string;
  ЗначениеМинимум: string;
  ЗначениеМаксимум: string;
  Флаг: string;
  бит_Норма?: string;
  бит_ЕстьОтклонениеОтНормы?: boolean;
}

interface RawPrescriptionRow {
  LineNumber: string | number;
  Номенклатура_Key?: string;
  ТорговоеНаименование_Key?: string;
  ТорговоеНаименование?: string;
  ДействующиеВеществаМНН_Key?: string;
  ДействующиеВеществаМНН?: string;
  РазоваяДозаНазначено?: string | number;
  СпособПрименения?: string;
  Инструкция?: string;
  ДатаНачалаНазначения?: string;
  ДатаОкончанияНазначения?: string;
}

interface RawMedicalDocDetail {
  Ref_Key: string;
  Date: string;
  Number: string;
  DeletionMark: boolean;
  Posted: boolean;
  Пациент_Key?: string;
  ШаблонМедицинскогоДокумента_Key: string;
  CDAДокумент_Key: string;
  бит_Автор_Key: string;
  Ответственный_Key: string;
  бит_Примечание?: string;
  ТелоМедицинскогоДокумента_удалить_Base64Data?: string;
  ПоказателиЗдоровья?: RawDocLabRow[];
  НазначенныеУслуги?: RawAssignedServiceRow[];
  ВыполненныеУслуги?: RawExecutedServiceRow[];
  Исполнители?: RawPerformerRow[];
  ЛекарственныеНазначения?: RawPrescriptionRow[];
}

interface RawCdaEntity {
  Ref_Key: string;
  DataVersion?: string;
  DeletionMark?: boolean;
  ТелоДокумента_Base64Data?: string;
}

interface RawRegisterLabRecordSet {
  RecordSet?: Array<{
    LineNumber: string | number;
    ВидРезультата_Key: string;
    ЕдиницаИзмерения_Key: string;
    ЗначениеПоказателяЗдоровья: string;
    ЗначениеПоказателяЗдоровьяМинимум: string;
    ЗначениеПоказателяЗдоровьяМаксимум: string;
    Флаг: string;
    Active?: boolean;
  }>;
}

/**
 * §5 GET /api/documents/:id
 * Single medical document viewer (order, CDA HTML, legacy CDA, lab results, prescriptions, services).
 */
export function registerDocumentDetailRoute(
  app: FastifyInstance,
  deps: {
    cache: ReferenceCache;
    odata: ODataClient;
    templateCategories: TemplateCategoryRegistry;
    getPatientServiceStatuses: (
      patientId: string,
      forceRefresh?: boolean
    ) => Promise<Map<string, RawServiceStatusRow>>;
  }
): void {
  const { cache, odata, templateCategories, getPatientServiceStatuses } = deps;
  const cdaHtmlCache = new Map<string, { html: string; full1cFields?: MxlFieldValues }>();
  const MAX_CDA_CACHE = 150;

  function putCdaCache(key: string, entry: { html: string; full1cFields?: MxlFieldValues }): void {
    if (cdaHtmlCache.size >= MAX_CDA_CACHE) {
      const oldest = cdaHtmlCache.keys().next().value;
      if (oldest) cdaHtmlCache.delete(oldest);
    }
    cdaHtmlCache.set(key, entry);
  }

  app.get<{ Params: { id: string } }>("/api/documents/:id", async (req, reply) => {
    if (cache.status !== "ready") {
      return reply.status(503).send({ error: "ცნობარების ქეში იტვირთება..." });
    }
    const docId = req.params.id.trim().toLowerCase();
    if (!GUID_RE.test(docId)) {
      return reply.status(400).send({ error: "არასწორი დოკუმენტის იდენტიფიკატორი" });
    }

    const snap = cache.data;
    let doc: RawMedicalDocDetail;
    try {
      doc = await odata.getEntityByGuid<RawMedicalDocDetail>(
        "Document_МедицинскийДокумент",
        docId
      );
    } catch {
      return reply.status(404).send({ error: "დოკუმენტი ვერ მოიძებნა" });
    }

    if (!doc || doc.DeletionMark) {
      return reply.status(404).send({ error: "დოკუმენტი წაშლილია ან ვერ მოიძებნა" });
    }

    const docLabRows = doc.ПоказателиЗдоровья ?? [];
    const isLab = isLabDocumentRow(doc, docLabRows.length > 0);
    const rawTemplate = normalizeTemplateName(
      snap.templatesById.get(doc.ШаблонМедицинскогоДокумента_Key)
    );
    if (templateCategories.isHidden(rawTemplate)) {
      return reply.status(404).send({ error: "დოკუმენტი დამალულია" });
    }
    const templateName =
      rawTemplate || (isLab ? "ლაბორატორიული კვლევა" : "უსათაურო დოკუმენტი");
    const posted = Boolean(doc.Posted);
    const { authorName } = resolveAuthorDisplay(
      cache,
      doc.бит_Автор_Key,
      doc.Ответственный_Key,
      isLab
    );
    const note = (doc.бит_Примечание ?? "").trim();
    const dateFormatted = `${formatDateGe(doc.Date)} ${formatTimeGe(doc.Date)}`.trim();

    // 0. Service Orders always render live status + result links (`kind: "order"`)
    if (
      !isLab &&
      isServiceOrderTemplate(rawTemplate) &&
      (doc.ЛекарственныеНазначения?.length ?? 0) === 0
    ) {
      const assigned = doc.НазначенныеУслуги ?? [];
      const statusByUid =
        assigned.length > 0 && doc.Пациент_Key && doc.Пациент_Key !== EMPTY_GUID
          ? await getPatientServiceStatuses(doc.Пациент_Key)
          : new Map<string, RawServiceStatusRow>();
      return resolveOrderOrFallbackDetail({
        docId, date: doc.Date, dateFormatted,
        rawTemplateName: rawTemplate, displayTemplateName: templateName,
        authorName, posted, note, assigned,
        executed: doc.ВыполненныеУслуги ?? [],
        performers: doc.Исполнители ?? [],
        statusByUid,
        nomenclatureById: snap.nomenclatureById,
        employeesById: snap.employeesById,
        usersById: snap.usersById,
      });
    }

    const safeExtractFull1CFields = (xml: string): MxlFieldValues | undefined => {
      try {
        const extracted = extractFull1CData(xml);
        return Object.keys(extracted).length > 0 ? extracted : undefined;
      } catch {
        console.warn("[DocDetail] Optional Full1CData extraction skipped");
        return undefined;
      }
    };

    // 1. Primary CDA protocol (`Catalog_CDAДокументы`)
    if (doc.CDAДокумент_Key && doc.CDAДокумент_Key !== EMPTY_GUID) {
      const cdaEntity = await odata.getEntityByGuid<RawCdaEntity>(
        "Catalog_CDAДокументы",
        doc.CDAДокумент_Key,
        ["Ref_Key", "DataVersion", "DeletionMark", "ТелоДокумента_Base64Data"]
      );

      if (cdaEntity && !cdaEntity.DeletionMark && cdaEntity.ТелоДокумента_Base64Data) {
        const cacheKey = `${cdaEntity.Ref_Key}:${cdaEntity.DataVersion ?? ""}`;
        let cached = cdaHtmlCache.get(cacheKey);
        if (!cached) {
          const decoded = decode1cCdaBody(cdaEntity.ТелоДокумента_Base64Data);
          cached = {
            html: cdaXmlToHtml(decoded.xml).html,
            full1cFields: safeExtractFull1CFields(decoded.xml),
          };
          putCdaCache(cacheKey, cached);
        }
        const resp: DocumentDetailResponse = {
          id: docId, kind: "cda", date: doc.Date, dateFormatted,
          templateName, authorName, posted, note, html: cached.html,
          ...(cached.full1cFields ? { full1cFields: cached.full1cFields } : {}),
        };
        return resp;
      }
    }

    // 2. Legacy inline CDA body (`ТелоМедицинскогоДокумента_удалить_Base64Data`)
    if (doc.ТелоМедицинскогоДокумента_удалить_Base64Data) {
      const decoded = decode1cCdaBody(doc.ТелоМедицинскогоДокумента_удалить_Base64Data);
      if (decoded.xml) {
        const full1cFields = safeExtractFull1CFields(decoded.xml);
        const resp: DocumentDetailResponse = {
          id: docId, kind: "cda", date: doc.Date, dateFormatted,
          templateName, authorName, posted, note,
          html: cdaXmlToHtml(decoded.xml).html,
          ...(full1cFields ? { full1cFields } : {}),
        };
        return resp;
      }
    }

    // 3. Laboratory results table
    if (docLabRows.length > 0 || isLab) {
      let labRows: LabRowDetail[] = [];

      if (docLabRows.length > 0) {
        labRows = docLabRows.map(lr => {
          const resolved = resolveLabFlag({
            value: lr.Значение,
            min: lr.ЗначениеМинимум,
            max: lr.ЗначениеМаксимум,
            registerFlag: lr.Флаг,
            docHasDeviation: lr.бит_ЕстьОтклонениеОтНормы,
            docNormText: lr.бит_Норма,
          });
          return {
            lineNumber: Number(lr.LineNumber) || 0,
            parameterId: lr.Показатель_Key,
            parameterName:
              cleanLabParameterDisplayName(snap.labParamsById.get(lr.Показатель_Key) || "") ||
              "მაჩვენებელი",
            value: (lr.Значение ?? "").trim(),
            numericValue: resolved.numericValue,
            unit: snap.unitsById.get(lr.ЕдиницаИзмерения_Key) || "",
            min: (lr.ЗначениеМинимум ?? "").trim(),
            max: (lr.ЗначениеМаксимум ?? "").trim(),
            normText: resolved.cleanNormText,
            flag: resolved.flag,
            flagLabelGe: resolved.labelGe,
            flagSource: resolved.source,
          };
        });
      } else {
        try {
          const regRes = await odata.executeRaw<RawRegisterLabRecordSet>(
            "GET",
            `InformationRegister_ПоказателиЗдоровья(Recorder='${docId}',Recorder_Type='StandardODATA.Document_МедицинскийДокумент')?$format=${encodeURIComponent("application/json;odata=nometadata")}`
          );
          const recSet = (regRes.data?.RecordSet ?? []).filter(r => r.Active !== false);
          labRows = recSet.map(lr => {
            const resolved = resolveLabFlag({
              value: lr.ЗначениеПоказателяЗдоровья,
              min: lr.ЗначениеПоказателяЗдоровьяМинимум,
              max: lr.ЗначениеПоказателяЗдоровьяМаксимум,
              registerFlag: lr.Флаг,
            });
            return {
              lineNumber: Number(lr.LineNumber) || 0,
              parameterId: lr.ВидРезультата_Key,
              parameterName:
                cleanLabParameterDisplayName(
                  snap.labParamsById.get(lr.ВидРезультата_Key) || ""
                ) || "მაჩვენებელი",
              value: (lr.ЗначениеПоказателяЗдоровья ?? "").trim(),
              numericValue: resolved.numericValue,
              unit: snap.unitsById.get(lr.ЕдиницаИзмерения_Key) || "",
              min: (lr.ЗначениеПоказателяЗдоровьяМинимум ?? "").trim(),
              max: (lr.ЗначениеПоказателяЗдоровьяМаксимум ?? "").trim(),
              normText: resolved.cleanNormText,
              flag: resolved.flag,
              flagLabelGe: resolved.labelGe,
              flagSource: resolved.source,
            };
          });
        } catch {
          // ignore if absent
        }
      }

      labRows.sort((a, b) => a.lineNumber - b.lineNumber);
      if (labRows.length > 0) {
        // "კვლევა ჩაატარა" on the 1C lab sheet: the document's performer, else its author.
        const performerKey = (doc.Исполнители ?? []).map(p => p.Исполнитель_Key).find(k => k && k !== EMPTY_GUID);
        const performerRaw = (performerKey ? snap.employeesById.get(performerKey) ?? snap.usersById.get(performerKey) ?? "" : "").trim();
        const performerName = performerRaw && !/^<.*>$/.test(performerRaw) ? performerRaw : (/ავტო/.test(authorName) ? "" : authorName);
        const resp: DocumentDetailResponse = {
          id: docId, kind: "lab", date: doc.Date, dateFormatted,
          templateName, authorName, posted, note, labRows,
          ...(performerName ? { performerName } : {}),
        };
        return resp;
      }
    }

    // 4. Medication prescriptions (`ЛекарственныеНазначения`)
    const prescriptions = doc.ЛекарственныеНазначения ?? [];
    if (prescriptions.length > 0) {
      const rowsHtml = prescriptions
        .map(p => {
          const resolvedMedName =
            (p.Номенклатура_Key ? snap.nomenclatureById.get(p.Номенклатура_Key) : "") ||
            (p.ТорговоеНаименование_Key
              ? snap.nomenclatureById.get(p.ТорговоеНаименование_Key)
              : "") ||
            p.ТорговоеНаименование ||
            p.ДействующиеВеществаМНН ||
            "მედიკამენტი";
          const med = escapeHtmlText(resolvedMedName.trim());
          const dose = escapeHtmlText(String(p.РазоваяДозаНазначено ?? "").trim());
          const route = escapeHtmlText((p.СпособПрименения || p.Инструкция || "").trim());
          const dates = [
            !isEmpty1cDate(p.ДатаНачалаНазначения) ? formatDateGe(p.ДатаНачалаНазначения) : "",
            !isEmpty1cDate(p.ДатаОкончанияНазначения)
              ? formatDateGe(p.ДатаОкончанияНазначения)
              : "",
          ]
            .filter(Boolean)
            .join(" → ");
          return `<tr><td><b>${med}</b></td><td>${dose || "—"}</td><td>${route || "—"}</td><td>${escapeHtmlText(dates) || "—"}</td></tr>`;
        })
        .join("");
      const html = `<article class="cda-document"><div class="cda-table-wrap"><table class="cda-table"><thead><tr><th align="left">მედიკამენტი</th><th align="left">დოზა</th><th align="left">მიღების წესი</th><th align="left">პერიოდი</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></article>`;
      const resp: DocumentDetailResponse = {
        id: docId, kind: "cda", date: doc.Date, dateFormatted,
        templateName, authorName, posted, note, html,
      };
      return resp;
    }

    // 5. Service Order / Real Executed Services / Textless Protocol
    const assigned = doc.НазначенныеУслуги ?? [];
    const needsStatuses =
      (isServiceOrderTemplate(rawTemplate) || assigned.length > 0) &&
      Boolean(doc.Пациент_Key && doc.Пациент_Key !== EMPTY_GUID);
    const statusByUid = needsStatuses
      ? await getPatientServiceStatuses(doc.Пациент_Key!)
      : new Map<string, RawServiceStatusRow>();

    return resolveOrderOrFallbackDetail({
      docId, date: doc.Date, dateFormatted,
      rawTemplateName: rawTemplate, displayTemplateName: templateName,
      authorName, posted, note, assigned,
      executed: doc.ВыполненныеУслуги ?? [],
      performers: doc.Исполнители ?? [],
      statusByUid,
      nomenclatureById: snap.nomenclatureById,
      employeesById: snap.employeesById,
      usersById: snap.usersById,
    });
  });
}
