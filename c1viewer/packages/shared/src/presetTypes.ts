/* Stage 1: "ისტორია 1 კლიკით" — Presets & Read-Only Field Renderer (ThinAPI-ready) */

export interface PresetScenarioSummary {
  code: string;
  label: string;
  cases12m: number;
  note?: string;
}

export interface PresetDocumentMeta {
  key: string;
  template: string;
  templateId: string | null;
  templateName: string;
}

export interface PresetListItem {
  id: string;
  title: string;
  version: string;
  source: string;
  documents: PresetDocumentMeta[];
  scenarios: PresetScenarioSummary[];
}

export interface PresetVariableSchema {
  name: string;
  label: string;
  type: "select" | "date" | "text" | "derived-table" | "fixed" | "derived-map";
  required: boolean;
  noDefault?: boolean;
  editable?: boolean;
  options?: string[];
  fixedValue?: string;
  derivedFrom?: string | string[];
  map?: Record<string, string>;
  table?: Record<string, string>;
  evidence?: Record<string, number>;
  note?: string;
}

export interface PresetDetailResponse {
  id: string;
  title: string;
  version: string;
  source: string;
  rules: string[];
  documents: PresetDocumentMeta[];
  scenarios: PresetScenarioSummary[];
  variables: PresetVariableSchema[];
}

export interface CatalogRefBinding {
  catalog: "Catalog_МКБ10" | "Catalog_исNSCP";
  code: string;
  refKey: string | null;
  name: string;
}

export interface TextHighlightSegment {
  text: string;
  isVar: boolean;
  varName?: string;
}

export interface RenderedDiaryEntry {
  index: number;
  titleGe: string;
  dateTime: string;
  text: string;
  segments: TextHighlightSegment[];
}

export interface RenderedPresetField {
  name: string;
  label: string;
  value: unknown;
  type: string;
  displayText: string;
  copyText: string;
  editable: boolean;
  copyable: boolean;
  segments?: TextHighlightSegment[];
  refs?: CatalogRefBinding[];
  diaryEntries?: RenderedDiaryEntry[];
}

export interface RenderedPresetDocument {
  key: string;
  template: string;
  templateId: string | null;
  templateName: string;
  posted: false;
  fields: RenderedPresetField[];
  /** Direct field->value map ready for Stage 2 ThinAPI `CreateDocument(card, template, fields, draft=true)` */
  thinApiFields: Record<string, unknown>;
}

export interface PresetRenderRequest {
  cardId?: string;
  scenario: string;
  values: Record<string, string | undefined>;
}

export interface PresetRenderResponse {
  presetId: string;
  version: string;
  cardId: string | null;
  scenario: string;
  resolvedVariables: Record<string, string>;
  documents: RenderedPresetDocument[];
  warnings: string[];
}

export interface BffHealthResponse {
  status: "ready" | "warming" | "error";
  cacheLoadedAt: string | null;
  lastDeltaSyncAt?: string | null;
  nextRefreshAt: string;
  counts: {
    patients: number;
    cards: number;
    templates: number;
    users: number;
    employees: number;
    nomenclature: number;
    departments: number;
    icd10: number;
    labParameters: number;
    units: number;
    rooms: number;
  };
}
