import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatDateGe,
  type CatalogRefBinding,
  type PresetDetailResponse,
  type PresetDocumentMeta,
  type PresetListItem,
  type PresetRenderRequest,
  type PresetRenderResponse,
  type PresetScenarioSummary,
  type PresetVariableSchema,
  type RenderedDiaryEntry,
  type RenderedPresetDocument,
  type RenderedPresetField,
  type TextHighlightSegment,
} from "@1c-to-1r/shared";

export class PresetValidationError extends Error {
  readonly statusCode: number;
  readonly missingFields?: string[];

  constructor(statusCode: number, message: string, missingFields?: string[]) {
    super(message);
    this.name = "PresetValidationError";
    this.statusCode = statusCode;
    this.missingFields = missingFields;
  }
}

export interface PresetLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

const defaultLogger: PresetLogger = {
  info: msg => console.info(msg),
  warn: msg => console.warn(msg),
  error: msg => console.error(msg),
};

interface RawFieldDictItem {
  field: string;
  type: string;
  label?: string;
  source?: string;
}

interface RawFieldDictDoc {
  template: string;
  templateKeyPrefix: string;
  fields: RawFieldDictItem[];
}

type RawFieldsDictionary = Record<string, RawFieldDictDoc>;

interface RawPresetVariableDef {
  label?: string;
  type?: string;
  options?: string[];
  required?: boolean;
  noDefault?: boolean;
  editable?: boolean;
  fixed?: string;
  derived?: string | string[];
  map?: Record<string, string>;
  table?: Record<string, string>;
  evidence?: Record<string, number>;
  note?: string;
}

interface RawPresetScenarioDef {
  label: string;
  cases12m: number;
  dx: string;
  icdMain: string;
  icdSecondary: string[];
  anamnesis: string;
  indication: string;
  tech: string;
  complaints: string;
  note?: string;
}

interface RawPresetJson {
  id: string;
  version: string;
  title: string;
  source?: string;
  documents: Array<{ key: string; template: string }>;
  excluded?: string[];
  variables: Record<string, RawPresetVariableDef>;
  scenarios: Record<string, RawPresetScenarioDef>;
  derivedText: Record<string, string>;
  fields: Record<string, Record<string, unknown>>;
  rules?: string[];
}

export interface CatalogCodeLookup {
  findIcd10ByCode(code: string): { refKey: string; code: string; name: string } | null;
  findNcspByCode(code: string): { refKey: string; code: string; name: string } | null;
  findTemplateIdByPrefix(prefix: string): string | null;
}

const TOKEN_RE = /\{\{([^}]+)\}\}/g;
const ESRD_N18_5_TEXT =
  "თირკმლის ქრონიკული დაავადება, ტერმინალური სტადია, პროგრამული დიალიზი (N18.5)";

const CATLAB2_SPECIAL_KEYS = new Set<string>([
  "{{წვდომის_ჩეკბოქსი}}",
  "Реквизит1|Реквизит2|XrayTime|Contrast",
]);

const CLEAN_LABEL_OVERRIDES: Record<string, string> = {
  LymphGlands: "ლიმფური ჯირკვლები",
  Respiratory: "სასუნთქი სისტემა (R)",
  P: "პულსი (P)",
  TA: "არტერიული წნევა (T/A)",
  Temperature: "სხეულის ტემპერატურა (t°)",
  DS: "წინასწარი დიაგნოზი (DS)",
  ВероятностьПослеоперационныхОсложнений:
    "მოსალოდნელი პოსტოპერაციული გართულებები",
  A11: "სისხლძარღვოვანი წვდომა (A11)",
  ТаблицаЗаписей_ТЧ: "დღიურის ჩანაწერები",
  ЛекарственныеНазначения: "მედიკამენტების ცხრილი (1C)",
  ICD10Осн_Таблица: "ძირითადი დიაგნოზი (ICD-10)",
  ICD10Сопут_Таблица: "თანმხლები დიაგნოზი (ICD-10)",
  NCSP_Таблица: "ოპერაციის კოდი (NCSP ცხრილი)",
};

export function defaultPresetsDirPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../../../docs/templates/angio/presets");
}

export function defaultFieldsDictPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../../../docs/templates/angio/fields.json");
}

function collectTemplateTokens(node: unknown, out: Set<string>): void {
  if (typeof node === "string") {
    for (const m of node.matchAll(TOKEN_RE)) {
      if (m[1]) out.add(m[1].trim());
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectTemplateTokens(item, out);
    return;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      collectTemplateTokens(k, out);
      collectTemplateTokens(v, out);
    }
  }
}

function normalizeInputDateToGe(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return formatDateGe(trimmed) || trimmed;
  }
  return trimmed;
}

/**
 * Replaces `{{var}}` tokens in `template` using `varMap` while recording exact segments
 * (`isVar: true`) so Screen 2 can subtly highlight every variable-inserted fragment.
 */
export function substituteWithSegments(
  template: string,
  varMap: Record<string, string>
): { text: string; segments: TextHighlightSegment[] } {
  const segments: TextHighlightSegment[] = [];
  let lastIndex = 0;
  let fullText = "";

  const re = new RegExp(TOKEN_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    const start = match.index;
    const rawToken = match[0];
    const key = (match[1] ?? "").trim();

    if (start > lastIndex) {
      const plain = template.slice(lastIndex, start);
      segments.push({ text: plain, isVar: false });
      fullText += plain;
    }

    if (Object.prototype.hasOwnProperty.call(varMap, key)) {
      const val = varMap[key] ?? "";
      if (val.length > 0) {
        segments.push({ text: val, isVar: true, varName: key });
        fullText += val;
      }
    } else {
      // Unresolved token remains intact so post-render {{...}} scanner flags it in warnings!
      segments.push({ text: rawToken, isVar: false });
      fullText += rawToken;
    }

    lastIndex = start + rawToken.length;
  }

  if (lastIndex < template.length) {
    const tail = template.slice(lastIndex);
    segments.push({ text: tail, isVar: false });
    fullText += tail;
  }

  if (segments.length === 0) {
    segments.push({ text: "", isVar: false });
  }

  return { text: fullText, segments };
}

export class PresetRegistry {
  private readonly presetsDir: string;
  private readonly fieldsDictPath: string;
  private readonly logger: PresetLogger;
  private fieldsDict: RawFieldsDictionary = {};
  private presetsById = new Map<string, RawPresetJson>();
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;

  constructor(
    opts?: {
      presetsDir?: string;
      fieldsDictPath?: string;
      logger?: PresetLogger;
    }
  ) {
    this.presetsDir = path.resolve(opts?.presetsDir ?? defaultPresetsDirPath());
    this.fieldsDictPath = path.resolve(
      opts?.fieldsDictPath ?? defaultFieldsDictPath()
    );
    this.logger = opts?.logger ?? defaultLogger;
    this.reload();
  }

  get size(): number {
    return this.presetsById.size;
  }

  reload(): void {
    const rawDict = fs.readFileSync(this.fieldsDictPath, "utf8");
    const parsedDict = JSON.parse(rawDict) as RawFieldsDictionary;
    if (!parsedDict || typeof parsedDict !== "object") {
      throw new Error("fields.json must be a valid JSON object");
    }
    this.fieldsDict = parsedDict;

    const files = fs.existsSync(this.presetsDir)
      ? fs
          .readdirSync(this.presetsDir)
          .filter(f => f.endsWith(".json"))
          .sort()
      : [];

    const nextPresets = new Map<string, RawPresetJson>();

    for (const file of files) {
      const fullPath = path.join(this.presetsDir, file);
      try {
        const raw = fs.readFileSync(fullPath, "utf8");
        const parsed = JSON.parse(raw) as RawPresetJson;
        this.validatePreset(parsed, file);
        nextPresets.set(parsed.id, parsed);
      } catch (err) {
        this.logger.error(
          `[Presets] Failed to load preset "${file}": ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    this.presetsById = nextPresets;
  }

  private validatePreset(preset: RawPresetJson, fileName: string): void {
    if (!preset || typeof preset !== "object" || !preset.id || !preset.title) {
      throw new Error("Preset must contain id and title");
    }
    if (!Array.isArray(preset.documents) || preset.documents.length === 0) {
      throw new Error("Preset must declare documents[]");
    }
    if (!preset.variables || typeof preset.variables !== "object") {
      throw new Error("Preset must declare variables{}");
    }
    if (!preset.scenarios || typeof preset.scenarios !== "object") {
      throw new Error("Preset must declare scenarios{}");
    }
    if (!preset.fields || typeof preset.fields !== "object") {
      throw new Error("Preset must declare fields{}");
    }

    // 1. Validate every {{ცვლადი}} token is defined in variables, derivedText, or scenarios.*
    const definedVars = new Set<string>([
      ...Object.keys(preset.variables),
      ...Object.keys(preset.derivedText ?? {}),
    ]);
    for (const scen of Object.values(preset.scenarios)) {
      if (scen && typeof scen === "object") {
        for (const k of Object.keys(scen)) definedVars.add(k);
      }
    }

    const usedTokens = new Set<string>();
    collectTemplateTokens(preset.fields, usedTokens);
    collectTemplateTokens(preset.derivedText, usedTokens);
    collectTemplateTokens(preset.scenarios, usedTokens);

    const unknownTokens: string[] = [];
    for (const tok of usedTokens) {
      if (definedVars.has(tok)) continue;
      unknownTokens.push(tok);
    }

    if (unknownTokens.length > 0) {
      throw new Error(
        `Undefined template variable(s) in "${fileName}": ${unknownTokens
          .map(t => `{{${t}}}`)
          .join(", ")}`
      );
    }

    // 2. Validate every field name exists in fields.json for its document template
    // (with explicit exceptions on catlab2: `{{წვდომის_ჩეკბოქსი}}` and `Реквизит1|Реквизит2|XrayTime|Contrast`)
    for (const docRef of preset.documents) {
      if (!this.fieldsDict[docRef.key]) {
        throw new Error(
          `Document key "${docRef.key}" in "${fileName}" does not exist in fields.json`
        );
      }
    }

    for (const [docKey, docFields] of Object.entries(preset.fields)) {
      const dictDoc = this.fieldsDict[docKey];
      if (!dictDoc) {
        throw new Error(
          `fields.${docKey} in "${fileName}" does not exist in fields.json`
        );
      }
      const allowedFields = new Set<string>(dictDoc.fields.map(f => f.field));

      for (const [fieldName, fieldVal] of Object.entries(docFields)) {
        // Safety invariant: ЛекарственныеНазначения must NEVER be pre-populated
        if (fieldName === "ЛекарственныеНазначения") {
          if (!Array.isArray(fieldVal) || fieldVal.length > 0) {
            throw new Error(
              `Safety violation in "${fileName}" (${docKey}.ЛекарственныеНазначения): medication table must be empty []`
            );
          }
        }

        if (docKey === "catlab2" && CATLAB2_SPECIAL_KEYS.has(fieldName)) {
          if (fieldName === "{{წვდომის_ჩეკბოქსი}}") {
            const cbMap = preset.variables["წვდომის_ჩეკბოქსი"]?.map ?? {};
            for (const targetCbField of Object.values(cbMap)) {
              if (!allowedFields.has(targetCbField)) {
                throw new Error(
                  `Mapped access checkbox "${targetCbField}" in "${fileName}" does not exist in fields.json (catlab2)`
                );
              }
            }
          } else if (fieldName === "Реквизит1|Реквизит2|XrayTime|Contrast") {
            for (const subField of fieldName.split("|")) {
              if (!allowedFields.has(subField)) {
                throw new Error(
                  `Composite subfield "${subField}" in "${fileName}" does not exist in fields.json (catlab2)`
                );
              }
            }
          }
          continue;
        }

        if (!allowedFields.has(fieldName)) {
          throw new Error(
            `Unknown field "${docKey}.${fieldName}" in "${fileName}" (not present in fields.json)`
          );
        }
      }
    }
  }

  startWatching(): void {
    if (this.watcher || !fs.existsSync(this.presetsDir)) return;

    this.watcher = fs.watch(this.presetsDir, (_eventType, filename) => {
      if (filename && !filename.endsWith(".json")) return;
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        try {
          this.reload();
          this.logger.info(
            `[Presets] Hot-reloaded ${this.presetsById.size} preset(s) from ${this.presetsDir}`
          );
        } catch (err) {
          this.logger.error(
            `[Presets] Hot-reload failed (keeping previous valid presets): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }, 80);
      this.debounceTimer.unref?.();
    });
    this.watcher.unref?.();
  }

  stopWatching(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  private buildDocMeta(
    preset: RawPresetJson,
    lookup?: CatalogCodeLookup
  ): PresetDocumentMeta[] {
    return preset.documents.map(d => {
      const dictDoc = this.fieldsDict[d.key];
      return {
        key: d.key,
        template: d.template,
        templateId: lookup?.findTemplateIdByPrefix(d.template) ?? null,
        templateName: dictDoc?.template ?? d.key,
      };
    });
  }

  private buildScenarioSummaries(preset: RawPresetJson): PresetScenarioSummary[] {
    return Object.entries(preset.scenarios).map(([code, s]) => ({
      code,
      label: s.label,
      cases12m: s.cases12m,
      note: s.note,
    }));
  }

  listPresets(
    templateFilter?: string | null,
    lookup?: CatalogCodeLookup
  ): PresetListItem[] {
    const q = (templateFilter ?? "").trim().toLowerCase();
    const out: PresetListItem[] = [];

    for (const preset of this.presetsById.values()) {
      const docs = this.buildDocMeta(preset, lookup);
      if (q) {
        const matches = docs.some(
          d =>
            d.key.toLowerCase() === q ||
            d.template.toLowerCase().startsWith(q) ||
            q.startsWith(d.template.toLowerCase()) ||
            (d.templateId && d.templateId.toLowerCase() === q) ||
            d.templateName.toLowerCase().includes(q)
        );
        if (!matches) continue;
      }

      out.push({
        id: preset.id,
        title: preset.title,
        version: preset.version,
        source: preset.source ?? "",
        documents: docs,
        scenarios: this.buildScenarioSummaries(preset),
      });
    }

    return out;
  }

  getPresetDetail(
    presetId: string,
    lookup?: CatalogCodeLookup
  ): PresetDetailResponse | null {
    const preset = this.presetsById.get(presetId);
    if (!preset) return null;

    const variables: PresetVariableSchema[] = [];

    for (const [name, def] of Object.entries(preset.variables)) {
      let type: PresetVariableSchema["type"] = "text";
      if (def.fixed !== undefined) {
        type = "fixed";
      } else if (def.table) {
        type = "derived-table";
      } else if (def.derived && def.map) {
        type = "derived-map";
      } else if (Array.isArray(def.options) && def.options.length > 0) {
        type = "select";
      } else if (def.type === "date") {
        type = "date";
      }

      variables.push({
        name,
        label: def.label ?? name,
        type,
        required: Boolean(def.required),
        noDefault: Boolean(def.noDefault),
        editable: def.editable,
        options: def.options,
        fixedValue: def.fixed,
        derivedFrom: def.derived,
        map: def.map,
        table: def.table,
        evidence: def.evidence,
        note: def.note,
      });
    }

    return {
      id: preset.id,
      title: preset.title,
      version: preset.version,
      source: preset.source ?? "",
      rules: preset.rules ?? [],
      documents: this.buildDocMeta(preset, lookup),
      scenarios: this.buildScenarioSummaries(preset),
      variables,
    };
  }

  private getFieldMeta(
    docKey: string,
    fieldName: string
  ): { label: string; type: string } {
    const dictDoc = this.fieldsDict[docKey];
    const entry = dictDoc?.fields.find(f => f.field === fieldName);
    const rawLabel = (entry?.label ?? "").replace(/\s+/g, " ").trim();
    const label =
      CLEAN_LABEL_OVERRIDES[fieldName] || rawLabel || fieldName;
    return {
      label,
      type: entry?.type ?? "xs:string",
    };
  }

  /**
   * Pure local preset renderer (0 writes to 1C).
   * Substitution order:
   *   1) `derivedText` (`{{ანამნეზი}}`, `{{დიაგნოზი}}`, `{{დიაგნოზი_ერთხაზიანი}}`, `{{ჩვენება}}`, `{{ტექნიკური_სირთულეები}}`, `{{ჩივილები}}`, `{{თანმხლები}}`, `{{რეკომენდაციები}}`),
   *   2) `variables` (including derived `მხარე_ლათ`, `წვდომის_ჩეკბოქსი`, `საცობი`, `ბოლოს_პოზიცია`, dates, vitals, doses, discharge instructions).
   */
  renderPreset(
    presetId: string,
    req: PresetRenderRequest,
    lookup?: CatalogCodeLookup
  ): PresetRenderResponse {
    const preset = this.presetsById.get(presetId);
    if (!preset) {
      throw new PresetValidationError(404, `პრესეტი ვერ მოიძებნა: ${presetId}`);
    }

    const scenarioCode = (req.scenario ?? "").trim();
    const scenarioObj = preset.scenarios[scenarioCode];
    if (!scenarioObj) {
      throw new PresetValidationError(
        400,
        `არასწორი სცენარის კოდი: "${scenarioCode}". დასაშვებია: ${Object.keys(
          preset.scenarios
        ).join(", ")}`
      );
    }

    const inputValues = req.values ?? {};

    // Check mandatory fields (especially AD, P, t, R with noDefault: true!)
    const missingFields: string[] = [];
    const detail = this.getPresetDetail(presetId, lookup)!;
    for (const v of detail.variables) {
      if (
        v.type === "derived-map" ||
        v.type === "derived-table" ||
        v.type === "fixed"
      ) {
        continue;
      }
      if (v.required || v.noDefault) {
        const val = (inputValues[v.name] ?? "").trim();
        if (!val) {
          missingFields.push(v.name);
        }
      }
      if (v.options && v.options.length > 0) {
        const val = (inputValues[v.name] ?? "").trim();
        if (val && !v.options.includes(val)) {
          throw new PresetValidationError(
            400,
            `ველის "${v.label}" (${v.name}) მნიშვნელობა "${val}" არასწორია. დასაშვებია: ${v.options.join(", ")}`
          );
        }
      }
    }

    if (missingFields.length > 0) {
      throw new PresetValidationError(
        400,
        `სავალდებულო ველები შესავსებია: ${missingFields.join(", ")}`,
        missingFields
      );
    }

    // Build resolved variables map
    const varMap: Record<string, string> = {};

    for (const [name, def] of Object.entries(preset.variables)) {
      if (def.fixed !== undefined) {
        varMap[name] = def.fixed;
      } else if (!def.derived) {
        const rawVal = (inputValues[name] ?? "").trim();
        varMap[name] =
          def.type === "date" ? normalizeInputDateToGe(rawVal) : rawVal;
      }
    }

    // Compute derived variables (`მხარე_ლათ`, `წვდომის_ჩეკბოქსი`, `საცობი`)
    for (const [name, def] of Object.entries(preset.variables)) {
      if (typeof def.derived === "string" && def.map) {
        const srcVal = varMap[def.derived] ?? "";
        varMap[name] = def.map[srcVal] ?? "";
      } else if (Array.isArray(def.derived) && def.table) {
        const tableKey = def.derived.map(k => varMap[k] ?? "").join("|");
        const autoVal = def.table[tableKey] ?? "";
        const doctorOverride = def.editable
          ? (inputValues[name] ?? "").trim()
          : "";
        varMap[name] = doctorOverride || autoVal;
      }
    }

    // Step 1: Build `derivedText` map from scenario & preset
    const dxFirstLine = (scenarioObj.dx ?? "").split(/\r?\n/)[0]?.trim() ?? "";
    const hasEsrdSecondary = (scenarioObj.icdSecondary ?? []).some(
      c => c.trim().toUpperCase() === "N18.5"
    );

    const derivedTextMap: Record<string, string> = {
      ანამნეზი: scenarioObj.anamnesis ?? "",
      დიაგნოზი: scenarioObj.dx ?? "",
      დიაგნოზი_ერთხაზიანი: dxFirstLine,
      ჩვენება: scenarioObj.indication ?? "",
      ტექნიკური_სირთულეები: scenarioObj.tech ?? "",
      ჩივილები: scenarioObj.complaints ?? "",
      თანმხლები: hasEsrdSecondary ? ESRD_N18_5_TEXT : "",
      რეკომენდაციები: preset.derivedText?.["რეკომენდაციები"] ?? "",
    };

    const renderString = (
      rawTemplate: string
    ): { text: string; segments: TextHighlightSegment[] } => {
      // First pass: expand derivedText tokens (`{{ანამნეზი}}`, `{{დიაგნოზი}}`, `{{რეკომენდაციები}}`, etc.)
      const afterDerived = rawTemplate.replace(TOKEN_RE, (full, rawKey) => {
        const key = String(rawKey).trim();
        if (Object.prototype.hasOwnProperty.call(derivedTextMap, key)) {
          return derivedTextMap[key] ?? "";
        }
        return full;
      });
      // Second pass: expand variables with highlight segment tracking
      return substituteWithSegments(afterDerived, varMap);
    };

    const resolveIcdBinding = (codeRaw: string): CatalogRefBinding => {
      const code = codeRaw.trim().toUpperCase();
      const found = lookup?.findIcd10ByCode(code) ?? null;
      return {
        catalog: "Catalog_МКБ10",
        code,
        refKey: found?.refKey ?? null,
        name: found?.name ?? code,
      };
    };

    const resolveNcspBinding = (codeRaw: string): CatalogRefBinding => {
      const code = codeRaw.trim().toUpperCase();
      const found = lookup?.findNcspByCode(code) ?? null;
      return {
        catalog: "Catalog_исNSCP",
        code,
        refKey: found?.refKey ?? null,
        name: found?.name ?? code,
      };
    };

    const warnings: string[] = [];
    const renderedDocs: RenderedPresetDocument[] = [];

    for (const docDef of preset.documents) {
      const docKey = docDef.key;
      const dictDoc = this.fieldsDict[docKey];
      const templateName = dictDoc?.template ?? docKey;
      const templateId = lookup?.findTemplateIdByPrefix(docDef.template) ?? null;
      const rawDocFields = preset.fields[docKey] ?? {};

      const fields: RenderedPresetField[] = [];
      const thinApiFields: Record<string, unknown> = {};

      for (const [rawFieldName, rawFieldVal] of Object.entries(rawDocFields)) {
        // Special handling 1: catlab2 `{{წვდომის_ჩეკბოქსი}}` -> boolean field `O1` or `P1` = true
        if (docKey === "catlab2" && rawFieldName === "{{წვდომის_ჩეკბოქსი}}") {
          const cbFieldName = varMap["წვდომის_ჩეკბოქსი"] ?? "";
          if (!cbFieldName) {
            warnings.push(
              `დოკუმენტი ${docKey}: ვერ განისაზღვრა {{წვდომის_ჩეკბოქსი}}`
            );
            continue;
          }
          const meta = this.getFieldMeta(docKey, cbFieldName);
          const boolVal = Boolean(rawFieldVal);
          thinApiFields[cbFieldName] = boolVal;
          fields.push({
            name: cbFieldName,
            label: `${meta.label} (${cbFieldName})`,
            value: boolVal,
            type: meta.type,
            displayText: boolVal ? `✓ ჩართულია (${meta.label})` : "გამორთულია",
            copyText: meta.label,
            editable: false,
            copyable: false,
          });
          continue;
        }

        // Special handling 2: catlab2 `Реквизит1|Реквизит2|XrayTime|Contrast` -> 4 real 1C EPF fields
        if (
          docKey === "catlab2" &&
          rawFieldName === "Реквизит1|Реквизит2|XrayTime|Contrast"
        ) {
          const subNames = rawFieldName.split("|");
          const combinedRaw = (varMap["დოზები"] ?? "").trim();
          const splitParts = combinedRaw
            ? combinedRaw.split(/\s*[|/;,]\s*/)
            : [];

          subNames.forEach((subName, idx) => {
            const directVal = (inputValues[subName] ?? "").trim();
            const val = directVal || (splitParts[idx] ?? "").trim();
            const meta = this.getFieldMeta(docKey, subName);
            thinApiFields[subName] = val;
            fields.push({
              name: subName,
              label: meta.label,
              value: val,
              type: meta.type,
              displayText: val,
              copyText: val,
              editable: true,
              copyable: true,
              segments: val
                ? [{ text: val, isVar: true, varName: subName }]
                : [{ text: "", isVar: false }],
            });
          });
          continue;
        }

        // Special handling 3: Hard safety constraint — `ЛекарственныеНазначения` ALWAYS empty `[]`!
        if (rawFieldName === "ЛекарственныеНазначения") {
          const meta = this.getFieldMeta(docKey, rawFieldName);
          thinApiFields[rawFieldName] = [];
          fields.push({
            name: rawFieldName,
            label: meta.label,
            value: [],
            type: "Array",
            displayText: "ცარიელია [] (ელ. რეცეპტი სამინისტროში არ იგზავნება)",
            copyText: "",
            editable: false,
            copyable: false,
          });
          continue;
        }

        // Special handling 4: `diary.ТаблицаЗаписей_ТЧ` (array of 2 dated progress entries)
        if (
          docKey === "diary" &&
          rawFieldName === "ТаблицаЗаписей_ТЧ" &&
          Array.isArray(rawFieldVal)
        ) {
          const meta = this.getFieldMeta(docKey, rawFieldName);
          const renderedRows: Array<{ ДатаВремя: string; Запись: string }> = [];
          const diaryEntries: RenderedDiaryEntry[] = [];

          rawFieldVal.forEach((entryObj, idx) => {
            const rawDt = String(
              (entryObj as Record<string, unknown>)?.["ДатаВремя"] ?? ""
            );
            const rawRec = String(
              (entryObj as Record<string, unknown>)?.["Запись"] ?? ""
            );
            const dtRendered = renderString(rawDt);
            const recRendered = renderString(rawRec);

            renderedRows.push({
              ДатаВремя: dtRendered.text,
              Запись: recRendered.text,
            });
            diaryEntries.push({
              index: idx + 1,
              titleGe:
                idx === 0
                  ? "ჩანაწერი 1 (ოპერაციის დღე)"
                  : idx === 1
                    ? "ჩანაწერი 2 (გაწერის დღე)"
                    : `ჩანაწერი ${idx + 1}`,
              dateTime: dtRendered.text,
              text: recRendered.text,
              segments: recRendered.segments,
            });
          });

          const combinedCopy = diaryEntries
            .map(e => `[${e.dateTime}] ${e.titleGe}\n${e.text}`)
            .join("\n\n");

          thinApiFields[rawFieldName] = renderedRows;
          fields.push({
            name: rawFieldName,
            label: meta.label,
            value: renderedRows,
            type: "Array",
            displayText: combinedCopy,
            copyText: combinedCopy,
            editable: true,
            copyable: true,
            diaryEntries,
          });
          continue;
        }

        // Special handling 5: `f100a.ICD10Осн_Таблица` & `f100a.ICD10Сопут_Таблица`
        if (
          (rawFieldName === "ICD10Осн_Таблица" ||
            rawFieldName === "ICD10Сопут_Таблица") &&
          Array.isArray(rawFieldVal)
        ) {
          const meta = this.getFieldMeta(docKey, rawFieldName);
          const codes: string[] = [];
          for (const elem of rawFieldVal) {
            if (elem === "{{icdMain}}") {
              if (scenarioObj.icdMain) codes.push(scenarioObj.icdMain);
            } else if (elem === "{{icdSecondary}}") {
              for (const sec of scenarioObj.icdSecondary ?? []) {
                if (sec) codes.push(sec);
              }
            } else if (typeof elem === "string") {
              const r = renderString(elem).text.trim();
              if (r) codes.push(r);
            }
          }

          const bindings = codes.map(resolveIcdBinding);
          const tableRows = bindings.map(b => ({
            ICD10: b.refKey,
            code: b.code,
            name: b.name,
          }));
          const display =
            bindings.length > 0
              ? bindings.map(b => `${b.code} — ${b.name}`).join("\n")
              : "— (თანმხლები ICD-10 არ არის)";
          const copyText = bindings.map(b => b.code).join(", ");

          thinApiFields[rawFieldName] = tableRows;
          fields.push({
            name: rawFieldName,
            label: meta.label,
            value: tableRows,
            type: "Array",
            displayText: display,
            copyText,
            editable: false,
            copyable: bindings.length > 0,
            refs: bindings,
          });
          continue;
        }

        // Standard string / scalar fields
        const meta = this.getFieldMeta(docKey, rawFieldName);
        if (typeof rawFieldVal === "string") {
          const rendered = renderString(rawFieldVal);
          let refs: CatalogRefBinding[] | undefined;

          // Attach NCSP PHXA50 Ref_Key binding on catlab2.NCSP (and populate thinApiFields.NCSP_Таблица)
          if (docKey === "catlab2" && rawFieldName === "NCSP") {
            const ncspMatch = rendered.text.match(/\b([A-Z]{4}[0-9A-Z]{2})\b/);
            if (ncspMatch?.[1]) {
              const ncspBinding = resolveNcspBinding(ncspMatch[1]);
              refs = [ncspBinding];
              thinApiFields["NCSP_Таблица"] = [
                {
                  NCSP: ncspBinding.refKey,
                  code: ncspBinding.code,
                  name: ncspBinding.name,
                },
              ];
            }
          }

          thinApiFields[rawFieldName] = rendered.text;
          fields.push({
            name: rawFieldName,
            label: meta.label,
            value: rendered.text,
            type: meta.type,
            displayText: rendered.text,
            copyText: rendered.text,
            editable: true,
            copyable: true,
            segments: rendered.segments,
            refs,
          });
        } else {
          const strVal = JSON.stringify(rawFieldVal);
          thinApiFields[rawFieldName] = rawFieldVal;
          fields.push({
            name: rawFieldName,
            label: meta.label,
            value: rawFieldVal,
            type: meta.type,
            displayText: strVal,
            copyText: strVal,
            editable: false,
            copyable: true,
          });
        }
      }

      // Scan rendered document fields for any leftover unreplaced `{{...}}` placeholders
      for (const f of fields) {
        for (const m of f.name.matchAll(TOKEN_RE)) {
          warnings.push(
            `დოკუმენტი ${docKey}: ველის სახელში დარჩენილია ჩაუნაცვლებელი ცვლადი ${m[0]}`
          );
        }
        const serialized =
          typeof f.value === "string" ? f.value : JSON.stringify(f.value);
        for (const m of serialized.matchAll(TOKEN_RE)) {
          warnings.push(
            `დოკუმენტი ${docKey}, ველი ${f.name}: დარჩენილია ჩაუნაცვლებელი ცვლადი ${m[0]}`
          );
        }
      }

      renderedDocs.push({
        key: docKey,
        template: docDef.template,
        templateId,
        templateName,
        posted: false,
        fields,
        thinApiFields,
      });
    }

    return {
      presetId: preset.id,
      version: preset.version,
      cardId: req.cardId?.trim() || null,
      scenario: scenarioCode,
      resolvedVariables: varMap,
      documents: renderedDocs,
      warnings,
    };
  }
}
