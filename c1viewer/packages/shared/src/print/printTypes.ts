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
}

export type MxlFieldValue = string | boolean | Record<string, string>[];
export type MxlFieldValues = Record<string, MxlFieldValue>;

export type PrintTemplateSlug =
  | "mkurnali"
  | "preop"
  | "catlab2"
  | "opnew"
  | "diary"
  | "f100a";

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
