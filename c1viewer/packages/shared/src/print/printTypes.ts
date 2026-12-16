/**
 * Shared TypeScript types for P1 — 1C Print Track:
 * - Form N 108/ნ (Title Sheet) structured response
 * - 1C MOXCEL spreadsheet layout AST
 * - Print template catalog & layout API payloads
 */

export interface TitleSheetOperationRow {
  name: string;
  dateRange: string;
  anesthesia: string;
  complications: string;
}

export type TitleSheetMaritalStatus = "single" | "married" | null;
export type TitleSheetOutcome = "recovered" | "improved" | "unchanged" | "worsened" | null;

export interface TitleSheetResponse {
  patientId: string;
  episodeId: string;
  cardNumber: string;
  fetchedAt: string;
  bloodGroupRh: string;
  allergies: string;
  dangerousInfections: string;
  fullName: string;
  sex: string;
  birthDateFormatted: string;
  ageYears: number | null;
  maritalStatus: TitleSheetMaritalStatus;
  personalId: string;
  address: string;
  phone: string;
  occupation: string;
  insuranceCompany: string;
  policyNumber: string;
  admissionDateTime: string;
  departmentName: string;
  roomName: string;
  transfersText: string;
  transportType: string;
  broughtBy: string;
  referredBy: string;
  urgentAdmission: boolean | null;
  hoursSinceOnset: string;
  hoursSinceTrauma: string;
  plannedAdmission: boolean | null;
  referralDiagnosis: string;
  admissionDiagnosis: string;
  clinicalDiagnosis: string;
  clinicalDiagnosisDate: string;
  finalPrimaryDiagnosis: string;
  finalComplications: string;
  finalConcomitant: string;
  hospitalizedThisYear: string;
  operations: TitleSheetOperationRow[];
  sickLeaveNumber: string;
  sickLeaveFrom: string;
  sickLeaveTo: string;
  outcome: TitleSheetOutcome;
  deathDate: string;
  transferredToFacility: string;
  otherNotes: string;
  dischargeDateTime: string;
  bedDays: number | null;
  attendingDoctor: string;
  departmentHead: string;
}

export type MxlBorderLine = "solid" | "dotted" | "dashed" | "double" | "thick";
export type MxlHAlign = "left" | "right" | "center" | "justify";
export type MxlVAlign = "top" | "middle" | "bottom";
export type MxlFillType = "text" | "parameter" | "template";

export interface MxlFont {
  name: string;
  sizePt: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export interface MxlStyle {
  fontIndex?: number;
  borderLeft?: MxlBorderLine;
  borderTop?: MxlBorderLine;
  borderRight?: MxlBorderLine;
  borderBottom?: MxlBorderLine;
  width?: number;
  height?: number;
  hAlign?: MxlHAlign;
  vAlign?: MxlVAlign;
  wrap?: boolean;
  fillType?: MxlFillType;
  /** Index into `MxlLayout.formats` (1C format string, e.g. `ДФ=dd.MM.yyyy`). */
  formatIndex?: number;
}

export interface MxlCell {
  col: number;
  styleIndex: number;
  text: string;
  paramName?: string;
}

export interface MxlMerge {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MxlArea {
  name: string;
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

export interface MxlRow {
  index: number;
  styleIndex: number;
  cells: MxlCell[];
  /** Fixed row height in 1C internal units (1/4 pt); absent = automatic height. */
  height?: number;
}

/** Embedded raster picture (logo, barcode) stored inside a MOXCEL document. */
export interface MxlPicture {
  mime: "image/png" | "image/jpeg" | "image/gif" | "image/bmp";
  base64: string;
  widthPx?: number;
  heightPx?: number;
}

/**
 * A picture drawing anchored to the cell grid. Coordinates are 0-based column/row
 * indices plus offsets inside that cell (x offsets in 1/2 column units, y offsets in 1/4 pt).
 */
export interface MxlDrawing {
  pictureIndex: number;
  left: number;
  top: number;
  leftOffset: number;
  topOffset: number;
  right: number;
  bottom: number;
  rightOffset: number;
  bottomOffset: number;
  /** 0 = stretch, other values keep the picture's proportions. */
  sizeMode?: number;
}

/** Page setup of the 1C spreadsheet (margins in mm). */
export interface MxlPageSetup {
  landscape: boolean;
  scalePercent: number;
  marginLeftMm: number;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
}

export interface MxlLayout {
  columnCount: number;
  columnWidths: number[];
  rows: MxlRow[];
  merges: MxlMerge[];
  areas: MxlArea[];
  styles: MxlStyle[];
  fonts: MxlFont[];
  parameters: string[];
  /** Format strings referenced by `MxlStyle.formatIndex`. */
  formats?: string[];
  pictures?: MxlPicture[];
  drawings?: MxlDrawing[];
  /** Named drawings (e.g. `КартинкаШтрихкода`) → index into `drawings`. */
  namedDrawings?: Record<string, number>;
  page?: MxlPageSetup;
  /** Total row count declared by the document (rows past the last stored row are empty). */
  declaredRowCount?: number;
}

export type MxlFieldValue = string | boolean | Record<string, string>[];
export type MxlFieldValues = Record<string, MxlFieldValue>;

export type PrintTemplateSlug =
  | "mkurnali"
  | "preop"
  | "catlab2"
  | "opnew"
  | "diary"
  | "f100a"
  | "echo";

export interface PrintTemplateSummary {
  slug: PrintTemplateSlug;
  templateId: string;
  title: string;
  paramCount: number;
  areaNames: string[];
}

export interface PrintTemplateLayoutResponse {
  slug: string;
  templateId: string;
  title: string;
  layout: MxlLayout;
  fetchedAt: string;
}
