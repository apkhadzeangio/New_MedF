import type { DocumentCategoryGe, LabFlagCode, PatientSexGe } from "./types.ts";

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

export type WardLabStatus = "abnormal" | "unknown" | "normal" | "none";
export type WardSurgicalPhase = "pre-op" | "post-op" | "unknown";

export interface WardLabDeviationItem {
  parameterName: string;
  code: string | null;
  value: string;
  unit: string;
  flag: LabFlagCode;
  normText: string;
  date: string;
  dateFormatted: string;
  timeFormatted: string;
  sourceAnalyzer?: "ABL90" | string;
}

export interface WardLabBadgeSummary {
  status: WardLabStatus;
  latestDate: string | null;
  latestDateFormatted: string;
  latestTimeFormatted: string;
  isToday: boolean;
  abnormalCount: number;
  unknownCount: number;
  totalCount: number;
  hasUnverifiedDocs: boolean;
  hasAbl90: boolean;
  topDeviations: WardLabDeviationItem[];
}

export interface WardNewDocsSummary {
  new24hCount: number;
  todayCount: number;
  latestDocId: string | null;
  latestTemplateName: string;
  latestCategory: DocumentCategoryGe | "";
  latestDate: string | null;
  latestDateFormatted: string;
  latestTimeFormatted: string;
  latestAuthorName: string;
  latestPosted: boolean;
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
  bedName?: string;
  bedDisplay?: string;
  admissionDate: string;
  admissionDateFormatted: string;
  bedDays: number;
  primaryDiagnosis: string;
  movementDate: string;
  movementType: string;
  movementTypeGe: string;
  attendingDoctorName?: string;
  attendingDoctorSource?: "register" | "document" | "none";
  surgicalPhase?: WardSurgicalPhase;
  hasPreOpSignal?: boolean;
  lastOperationDate?: string | null;
  lastOperationDateFormatted?: string;
  lastOperationTemplate?: string;
  lastOperationPosted?: boolean;
  postOpDays?: number | null;
  operationCount?: number;
  hasDischargePrepDoc?: boolean;
  dischargePrepDocName?: string;
  dischargePrepDocDateFormatted?: string;
  dischargePrepDocTimeFormatted?: string;
  labSummary?: WardLabBadgeSummary;
  docSummary?: WardNewDocsSummary;
}

export interface WardListResponse {
  departmentId: string;
  departmentName: string;
  physicalBeds: number | null;
  inRoomCount: number;
  preOpCount: number;
  totalCount: number;
  fetchedAt: string;
  fromCache?: boolean;
  patients: WardPatientItem[];
}
