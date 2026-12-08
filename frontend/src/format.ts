import type { Priority, QcGrade, Role, StudyStatus } from './types';

/** Backend timestamps are UTC; SQLite may return them without an offset. Treat offset-less values as UTC. */
export function parseDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const hasTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  const d = new Date(hasTz ? s : `${s}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function fmtDateTime(s: string | null | undefined): string {
  const d = parseDate(s);
  if (!d) return '—';
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(s: string | null | undefined): string {
  const d = parseDate(s);
  if (!d) return '—';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function timeAgo(s: string | null | undefined, now = Date.now()): string {
  const d = parseDate(s);
  if (!d) return '—';
  const sec = Math.max(0, Math.round((now - d.getTime()) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.floor(h / 24);
  if (days < 30) return `${days} d ago`;
  return fmtDate(s);
}

/** Seconds -> m:ss or h:mm:ss (EEG time axis). */
export function fmtClock(totalSeconds: number, forceHours = false): string {
  const t = Math.max(0, Math.floor(totalSeconds + 1e-6));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0 || forceHours) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${String(m).padStart(2, '0')}:${ss}`;
}

/** Parse "mm:ss", "h:mm:ss" or plain seconds. Returns null when invalid. */
export function parseClock(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const parts = t.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.map(Number).reduce((acc, v) => acc * 60 + v, 0);
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  if (seconds < 90) return `${Math.round(seconds)} s`;
  const min = seconds / 60;
  if (min < 90) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60);
  return `${h} h ${Math.round(min - h * 60)} min`;
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function fmtHours(h: number | null | undefined): string {
  if (h == null) return '—';
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${h.toFixed(1)} h`;
  return `${(h / 24).toFixed(1)} days`;
}

export const STATUS_LABEL: Record<StudyStatus, string> = {
  processing: 'Processing',
  qc_failed: 'Needs re-recording',
  awaiting_review: 'Awaiting neurologist',
  in_review: 'In review',
  signed: 'Report ready',
  failed: 'Failed',
};

export const STATUS_TONE: Record<StudyStatus, Tone> = {
  processing: 'info',
  qc_failed: 'danger',
  awaiting_review: 'neutral',
  in_review: 'teal',
  signed: 'success',
  failed: 'danger',
};

export const PRIORITY_LABEL: Record<Priority, string> = { urgent: 'Urgent', review: 'Review', routine: 'Routine' };
export const PRIORITY_TONE: Record<Priority, Tone> = { urgent: 'urgent', review: 'warning', routine: 'neutral' };

export const QC_LABEL: Record<QcGrade, string> = { good: 'QC good', acceptable: 'QC acceptable', poor: 'QC poor' };
export const QC_TONE: Record<QcGrade, Tone> = { good: 'success', acceptable: 'warning', poor: 'danger' };

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Administrator',
  clinic_admin: 'Clinic admin',
  technician: 'Technician',
  neurologist: 'Neurologist',
};

export type Tone = 'neutral' | 'info' | 'teal' | 'success' | 'warning' | 'urgent' | 'danger' | 'navy';

export function sexLabel(s: string | null | undefined): string {
  if (!s) return '';
  const u = s.toUpperCase();
  if (u === 'M') return 'Male';
  if (u === 'F') return 'Female';
  if (u === 'O') return 'Other';
  return s;
}

export function ageSex(age: number | null | undefined, sex: string | null | undefined): string {
  const a = age == null ? '' : age < 2 ? `${Math.round(age * 12)} mo` : `${Math.floor(age)} y`;
  const s = sex ? sex.toUpperCase().slice(0, 1) : '';
  return [a, s].filter(Boolean).join(' / ');
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function humanizeKey(k: string): string {
  const s = k.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
