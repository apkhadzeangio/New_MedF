export const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";
export const EMPTY_DATE_PREFIX = "0001-01-01";

/**
 * 1C:Медицина LIS integration service user (`Catalog_Пользователи`, `Служебный = true`, `<Не указан>`).
 */
export const LAB_SYSTEM_USER_ID = "aa00559e-ad84-4494-88fd-f0826edc46f0";

export type PatientSexGe = "მ" | "ჟ" | "";

export type EpisodeKindGe = "სტაციონარი" | "დღის სტაციონარი" | "ამბულატორია";

export type LabFlagCode = "normal" | "high" | "low" | "abnormal" | "unknown";

export interface PatientCardBadge {
  id: string;
  number: string;
  type: EpisodeKindGe;
  isStationary: boolean;
  isOpen: boolean;
  openedDate: string | null;
}

export interface PatientSearchItem {
  id: string;
  fullName: string;
  cards: PatientCardBadge[];
}

export interface PatientSearchResponse {
  query: string;
  tookMs: number;
  items: PatientSearchItem[];
}

export interface EpisodeSummary {
  id: string;
  number: string;
  type: EpisodeKindGe;
  isStationary: boolean;
  isOpen: boolean;
  status: string;
  openedDate: string | null;
  openedDateFormatted: string;
  closedDate: string | null;
  closedDateFormatted: string;
  admissionDate: string | null;
  admissionDateFormatted: string;
  dischargeDate: string | null;
  dischargeDateFormatted: string;
  bedDays: number | null;
  outcome: string;
  clinicalDiagnosis: string;
  latestDocumentDate?: string | null;
}

export interface PatientHeaderResponse {
  id: string;
  fullName: string;
  birthDate: string | null;
  birthDateFormatted: string;
  ageYears: number | null;
  sex: PatientSexGe;
  cards: PatientCardBadge[];
  primaryEpisode: PatientCardBadge | null;
}

export interface PatientEpisodesResponse {
  patientId: string;
  defaultEpisodeId?: string | null;
  episodes: EpisodeSummary[];
}

export const DOCUMENT_CATEGORIES_GE = [
  "ექიმის ჩანაწერი",
  "დანიშნულება",
  "კონსულტაცია",
  "ოპერაცია და ანესთეზია",
  "ეპიკრიზი და გაწერა",
  "კვლევა",
  "ლაბორატორია",
  "პროცედურა",
  "სხვა",
] as const;

export type DocumentCategoryGe = (typeof DOCUMENT_CATEGORIES_GE)[number];

export interface MedicalDocumentItem {
  id: string;
  date: string;
  dateFormatted: string;
  timeFormatted: string;
  dayKey: string;
  number: string;
  episodeId: string | null;
  episodeNumber: string;
  templateId: string;
  templateName: string;
  authorId: string;
  authorName: string;
  isLab: boolean;
  hasCda: boolean;
  hasText: boolean;
  posted: boolean;
  category: DocumentCategoryGe;
  note: string;
  isOrder?: boolean;
  isEmptyOrder?: boolean;
  orderSummary?: string;
}

export interface PatientDocumentsResponse {
  patientId: string;
  episodeId: string | null;
  documents: MedicalDocumentItem[];
}

export interface LabRowDetail {
  lineNumber: number;
  parameterId: string;
  parameterName: string;
  value: string;
  numericValue: number | null;
  unit: string;
  min: string;
  max: string;
  normText: string;
  flag: LabFlagCode;
  flagLabelGe: string;
  flagSource: "document" | "register" | "range" | "none";
}

export interface ServiceRowDetail {
  lineNumber: number;
  serviceId: string;
  serviceName: string;
  cito: boolean;
  plannedAtFormatted: string;
  executedAtFormatted: string;
  performerName: string;
}

export type ServiceOrderStatusCode = "done" | "pending" | "cancelled" | "unknown";

export type ServiceOrderStatusLabelGe =
  | "შესრულდა"
  | "ელოდება"
  | "გაუქმდა"
  | "უცნობია";

export interface ServiceOrderRowDetail {
  lineNumber: number;
  uid: string;
  serviceId: string;
  serviceName: string;
  cito: boolean;
  statusCode: ServiceOrderStatusCode;
  statusLabelGe: ServiceOrderStatusLabelGe;
  executedAtFormatted: string;
  resultDocumentId: string | null;
  resultNoteGe: string;
}

export interface ServiceOrderCounts {
  total: number;
  done: number;
  pending: number;
  cancelled: number;
  unknown: number;
}

export interface DocumentDetailResponse {
  id: string;
  kind: "cda" | "lab" | "order" | "services" | "empty";
  date: string;
  dateFormatted: string;
  templateName: string;
  authorName: string;
  posted: boolean;
  note: string;
  missingProtocolText?: boolean;
  html?: string;
  labRows?: LabRowDetail[];
  serviceRows?: ServiceRowDetail[];
  orderCounts?: ServiceOrderCounts;
  orderRows?: ServiceOrderRowDetail[];
}

export interface PatientLabPoint {
  date: string;
  dateFormatted: string;
  timeFormatted: string;
  documentId: string;
  episodeId: string | null;
  parameterId: string;
  parameterName: string;
  value: string;
  numericValue: number | null;
  unit: string;
  min: string;
  max: string;
  normText: string;
  flag: LabFlagCode;
  flagLabelGe: string;
  flagSource: "document" | "register" | "range" | "none";
  sourceAnalyzer?: "ABL90" | string;
  sourceLabel?: string;
  specimen?: "blood" | "urine" | "effusion" | "csf" | "other";
}

export interface PatientLabsResponse {
  patientId: string;
  episodeId: string | null;
  points: PatientLabPoint[];
}

export type DiagnosisKindCode =
  | "primary"
  | "complication"
  | "comorbidity"
  | "initial"
  | "referral"
  | "pathological"
  | "other";

export interface DiagnosisItem {
  id: string;
  period: string;
  rawPeriod: string;
  dateFormatted: string;
  timeFormatted: string;
  lineNumber: number;
  episodeId: string | null;
  episodeNumber: string;
  recorderId: string;
  recorderTypeRaw: string;
  sourceLabelGe: string;
  kindCode: DiagnosisKindCode;
  kindRaw: string;
  kindGe: string;
  icd10Code: string;
  icd10Name: string;
  description: string;
}

export interface DiagnosisSummarySnapshot {
  snapshotDateFormatted: string;
  snapshotEpisodeNumber: string;
  snapshotSourceGe: string;
  primaryIsInitialFallback: boolean;
  primary: DiagnosisItem[];
  complications: DiagnosisItem[];
  comorbidities: DiagnosisItem[];
}

export interface PatientDiagnosesResponse {
  patientId: string;
  episodeId: string | null;
  summary: DiagnosisSummarySnapshot | null;
  items: DiagnosisItem[];
}

export const ANGIOLOGY_DEPARTMENT_ID = "842e8de8-a67e-11e5-917a-bcee7bdf6978";
export const POSTOP_ICU_DEPARTMENT_ID = "9c200549-a67e-11e5-917a-bcee7bdf6978";

/**
 * Explicit product scope: this application serves ONLY Angiology and Post-Operative ICU.
 */
export const TARGET_WARD_DEPARTMENTS = [
  {
    id: ANGIOLOGY_DEPARTMENT_ID,
    name: "ანგიოლოგია",
    shortName: "ანგიოლოგია",
    physicalBeds: 33,
  },
  {
    id: POSTOP_ICU_DEPARTMENT_ID,
    name: "პოსტოპერაციული ინტენსიური",
    shortName: "პოსტოპერაციული",
    physicalBeds: 7,
  },
] as const;

export interface DepartmentItem {
  id: string;
  name: string;
  shortName?: string;
  physicalBeds?: number;
  activeCount?: number;
}

export interface WardPatientItem {
  patientId: string;
  fullName: string;
  ageYears: number | null;
  sex: PatientSexGe;
  episodeId: string | null;
  episodeNumber: string;
  roomName: string;
  roomSortOrder: number;
  isPreOpRoom: boolean;
  admissionDate: string;
  admissionDateFormatted: string;
  bedDays: number;
  primaryDiagnosis: string;
  movementDate: string;
  movementType: string;
  movementTypeGe: string;
}

export interface WardListResponse {
  departmentId: string;
  departmentName: string;
  physicalBeds: number | null;
  inRoomCount: number;
  preOpCount: number;
  totalCount: number;
  fetchedAt: string;
  patients: WardPatientItem[];
}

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
