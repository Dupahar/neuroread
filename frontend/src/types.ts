// Types mirror the FastAPI backend responses (backend/neuroread/app/routers/*.py).

export type Role = 'admin' | 'clinic_admin' | 'technician' | 'neurologist';
export type StudyStatus = 'processing' | 'qc_failed' | 'awaiting_review' | 'in_review' | 'signed' | 'failed';
export type Priority = 'urgent' | 'review' | 'routine';
export type QcGrade = 'good' | 'acceptable' | 'poor';

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  clinic_id: number | null;
  clinic_name: string | null;
  totp_enabled: boolean;
  mfa_required: boolean;
  registration_no: string | null;
  qualification: string | null;
}

export interface AdminUser extends User {
  is_active: boolean;
  last_login_at: string | null;
  locked: boolean;
}

export interface LoginResponse {
  mfa_required: boolean;
  user: User | null;
  setup_mfa: boolean;
}

export interface Clinic {
  id: number;
  name: string;
  city: string | null;
  state: string | null;
  phone: string | null;
  active: boolean;
  users: number;
  created_at: string;
}

export interface Invite {
  id: number;
  email: string;
  role: Role;
  clinic_id: number | null;
  expires_at: string;
  expired: boolean;
}

export interface InviteCreated {
  id: number;
  link: string;
  expires_at: string;
  note: string;
}

export interface InviteInfo {
  email: string;
  name: string | null;
  role: Role;
  clinic_name: string | null;
}

export interface Patient {
  id: number;
  name: string | null;
  mrn: string | null;
  phone: string | null;
  sex: string | null;
  age_years: number | null;
}

export interface StudySummary {
  code: string;
  status: StudyStatus;
  priority: Priority | null;
  created_at: string;
  clinic: { id: number; name: string; city: string | null };
  patient: Patient;
  indication: string | null;
  duration_s: number | null;
  qc_grade: QcGrade | null;
  ai_events: number | null;
  ai_max_probability: number | null;
  assigned_to: { id: number; name: string } | null;
  uploaded_by: string;
  signed_at: string | null;
  turnaround_h: number | null;
  error: string | null;
}

export interface QcIssue {
  level: 'fail' | 'warn' | string;
  code: string;
  message: string;
  fix: string;
}

export interface QcChannel {
  name: string;
  flat_pct: number;
  artefact_pct: number;
  rms_uv: number;
  status: 'good' | 'noisy' | 'bad' | string;
}

export interface Qc {
  grade: QcGrade;
  readable: boolean;
  duration_s?: number;
  fs_original?: number;
  channels_present?: string[];
  channels_missing?: string[];
  artefact_pct?: number;
  line_noise_ratio?: number;
  per_channel?: QcChannel[];
  issues: QcIssue[];
}

export interface AiEvent {
  start_s: number;
  end_s: number;
  peak: number;
  /** centre of the most confident window (newer models) */
  peak_s?: number;
  channels: string[];
  channel_weights: number[];
  confidence: 'high' | 'moderate' | string;
}

export interface AiAvailable {
  unavailable?: false;
  task?: string;
  model?: { name?: string | null; version?: string | null; backbone?: string | null; weights_sha256?: string | null };
  priority: Priority;
  priority_reason?: string;
  max_probability: number;
  max_probability_s?: number | null;
  n_events: number;
  event_burden_s: number;
  events: AiEvent[];
  timeline: { starts_s: number[]; probs: number[]; win_s: number };
  thresholds: { event: number; high?: number; review?: number; [k: string]: number | undefined };
  disclaimer?: string;
}

export interface AiUnavailable {
  unavailable: true;
  reason?: string;
  disclaimer?: string;
}

export type Ai = AiAvailable | AiUnavailable;

export interface Montage {
  id: string;
  label: string;
}

export interface ReportVersionInfo {
  version: number;
  status: 'draft' | 'signed' | 'superseded';
  signed_at: string | null;
  signer: string | null;
  verify_code: string | null;
}

export interface StudyDetail extends StudySummary {
  clinical_notes: string | null;
  medications: string | null;
  recording_conditions: Record<string, boolean> | null;
  consent_research: boolean;
  file_name: string;
  file_size: number;
  file_sha256: string;
  channels: string[] | null;
  qc: Qc | null;
  ai: Ai | null;
  processed_at: string | null;
  viewer?: { montages: Montage[]; duration_s: number; fs: number };
  reports: ReportVersionInfo[];
}

export interface SignalPage {
  start_s: number;
  fs: number;
  n: number;
  channels: string[];
  scale: number;
  data: string[];
}

export interface Overview {
  bins: number;
  duration_s: number;
  rms: number[];
}

export const REPORT_FIELDS = [
  'history', 'technical', 'background', 'epileptiform', 'seizures', 'other', 'ai_agreement', 'ai_note',
  'classification', 'impression', 'correlation', 'recommendations',
] as const;
export type ReportField = (typeof REPORT_FIELDS)[number];
export type ReportContent = Record<ReportField, string>;

export interface Report {
  id: number;
  version: number;
  status: 'draft' | 'signed' | 'superseded';
  content: Partial<ReportContent>;
  author: string;
  updated_at: string;
  signed_at: string | null;
  signer: { name: string; registration_no: string | null; qualification: string | null } | null;
  verify_code: string | null;
  signature_hash: string | null;
  amend_reason: string | null;
}

export interface ReportResponse {
  report: Report | null;
  signed: Report | null;
  prefill?: ReportContent;
}

export interface ReportTemplate {
  id: string;
  label: string;
  content: Partial<ReportContent>;
}

export interface Stats {
  by_status: Partial<Record<StudyStatus, number>>;
  queue_by_priority: Record<string, number>;
  signed_30d: number;
  median_turnaround_h: number | null;
  processing_queue: number;
}

export interface AuditEvent {
  id: number;
  ts: string;
  user: string;
  user_email: string | null;
  action: string;
  object_type: string | null;
  object_id: string | null;
  ip: string | null;
  details: Record<string, unknown> | null;
}

export interface VerifyResult {
  valid: boolean;
  current?: boolean;
  study_code?: string;
  version?: number;
  clinic?: string;
  signed_by?: string | null;
  registration_no?: string | null;
  signed_at?: string | null;
  classification?: string | null;
  signature_hash?: string | null;
}

export type ModelInfo = { available: boolean; reason?: string } & Record<string, unknown>;
