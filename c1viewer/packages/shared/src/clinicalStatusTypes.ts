export interface MedicationOrderItem {
  id: string;
  documentId: string;
  drugName: string;
  activeSubstance: string;
  schedule: string;
  route: string;
  dose: string;
  totalCourse: string;
  unit: string;
  startDate: string | null;
  startDateFormatted: string;
  endDate: string | null;
  endDateFormatted: string;
  comment: string;
  recipeNumber: string;
  unid: string;
  isActive: boolean;
}

export type ClinicalOrderStatusCode =
  | "done"
  | "in_progress"
  | "pending"
  | "cancelled"
  | "unknown";

export interface ClinicalServiceOrderItem {
  uid: string;
  serviceId: string;
  serviceName: string;
  statusRaw: string;
  statusCode: ClinicalOrderStatusCode;
  statusLabelGe: string;
  cito: boolean;
  plannedAt: string | null;
  plannedAtFormatted: string;
  executedAt: string | null;
  executedAtFormatted: string;
  documentId: string | null;
  terralabStatus?: string;
  terralabBarcode?: string;
}

export interface ClinicalOrderSummary {
  total: number;
  pending: number;
  inProgress: number;
  done: number;
  cancelled: number;
  citoPending: number;
}

export type EhrSubmissionState = "sent" | "error" | "not_sent" | "no_form066";

export interface DischargeEhrStatus {
  form100Number: string | null;
  form100DateFormatted: string;
  form100DocumentId: string | null;
  form066Exists: boolean;
  form066Posted: boolean;
  form066DateFormatted: string;
  form066StatusName: string;
  ehrId: string | null;
  ehrSentAtFormatted: string;
  ehrState: EhrSubmissionState;
  ehrErrorText: string | null;
  dischargeExists: boolean;
  dischargePosted: boolean;
  dischargeLocked: boolean;
  dischargeDateFormatted: string;
  dischargeComment: string;
}

export interface RadiationRecordItem {
  documentId: string;
  templateName: string;
  dateFormatted: string;
  rawValue: string;
  numericMicroSv: number | null;
  thirdDoctorName: string;
}

export interface PatientConditionInfo {
  conditionRaw: string;
  conditionGe: string;
  severityTone: "normal" | "warn" | "danger" | "neutral";
  transportabilityRaw: string;
  transportabilityGe: string;
  needsSickLeave: boolean;
  recordedAtFormatted: string;
}

export interface EpisodeTransferItem {
  id: string;
  date: string;
  dateFormatted: string;
  timeFormatted: string;
  posted: boolean;
  destinationDepartmentName: string;
  status: string;
  comment: string;
}

export interface PatientClinicalStatusResponse {
  patientId: string;
  episodeId: string;
  fetchedAt: string;
  fromCache: boolean;
  condition: PatientConditionInfo | null;
  medications: MedicationOrderItem[];
  orders: ClinicalServiceOrderItem[];
  orderSummary: ClinicalOrderSummary;
  dischargeEhr: DischargeEhrStatus;
  radiation: {
    records: RadiationRecordItem[];
    totalMicroSv: number | null;
  };
  transfers: EpisodeTransferItem[];
  warnings: string[];
}

export type WardMovementTabKind = "discharged" | "transferred";

export interface WardMovementListItem {
  patientId: string;
  fullName: string;
  episodeId: string;
  episodeNumber: string;
  period: string;
  dateFormatted: string;
  timeFormatted: string;
  movementTypeRaw: string;
  movementLabelGe: string;
  destinationDepartmentName: string;
}

export interface WardMovementsResponse {
  departmentId: string;
  kind: WardMovementTabKind;
  days: number;
  fetchedAt: string;
  fromCache: boolean;
  totalCount: number;
  items: WardMovementListItem[];
}
