import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, errorMessage, isAbort, uploadWithProgress } from '../api';
import { useUser } from '../auth';
import { Icon } from '../components/Icon';
import { Callout, Field, PageHeader, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { fmtBytes } from '../format';
import { useApi, useDocumentTitle } from '../hooks';
import type { Clinic, StudySummary } from '../types';

const MAX_MB = 600; // matches backend default max_upload_mb
const REASONS = [
  'First seizure',
  'Known epilepsy – follow-up',
  'Unresponsive episodes',
  'Febrile seizure',
  'Staring spells',
  'Syncope vs seizure',
  'Developmental delay',
  'Medication review',
];
const CONDITIONS: { key: string; label: string }[] = [
  { key: 'awake', label: 'Awake' },
  { key: 'drowsy', label: 'Drowsy' },
  { key: 'asleep', label: 'Asleep' },
  { key: 'hyperventilation', label: 'Hyperventilation done' },
  { key: 'photic_stimulation', label: 'Photic stimulation done' },
  { key: 'sleep_deprived', label: 'Sleep-deprived' },
];

const STEPS = ['EEG file', 'Patient', 'Clinical details', 'Consent & submit'] as const;

interface FormState {
  patient_name: string;
  patient_mrn: string;
  patient_age: string;
  age_unit: 'years' | 'months';
  patient_sex: string;
  patient_phone: string;
  reasons: string[];
  indication_text: string;
  clinical_notes: string;
  medications: string;
  conditions: Record<string, boolean>;
  consent: boolean;
  consent_research: boolean;
  clinic_id: string;
}

const EMPTY: FormState = {
  patient_name: '', patient_mrn: '', patient_age: '', age_unit: 'years', patient_sex: '', patient_phone: '',
  reasons: [], indication_text: '', clinical_notes: '', medications: '', conditions: { awake: true },
  consent: false, consent_research: false, clinic_id: '',
};

function fileProblem(f: File): string | null {
  const n = f.name.toLowerCase();
  if (!n.endsWith('.edf') && !n.endsWith('.bdf')) {
    return 'This is not an EDF or BDF file. On your EEG machine, choose “Export” → EDF or EDF+ and select that file.';
  }
  if (f.size < 256) return 'This file is empty or incomplete. Export the recording again.';
  if (f.size > MAX_MB * 1024 * 1024) return `This file is larger than ${MAX_MB} MB. Export only the EEG channels, or split very long recordings.`;
  return null;
}

export function UploadPage() {
  useDocumentTitle('New EEG study');
  const user = useUser();
  const navigate = useNavigate();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [fileErr, setFileErr] = useState('');
  const [f, setF] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [progress, setProgress] = useState<number | null>(null);
  const [submitErr, setSubmitErr] = useState<{ msg: string; dupCode?: string } | null>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const isAdmin = user.role === 'admin';
  const clinics = useApi<Clinic[]>(isAdmin ? '/api/admin/clinics' : null);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    setF((s) => ({ ...s, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined }));
  };

  // warn before leaving with unsaved input
  const dirty = !!file || !!f.patient_name;
  useEffect(() => {
    if (!dirty || progress === 1) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty, progress]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const pickFile = (fl: File | null | undefined) => {
    if (!fl) return;
    const p = fileProblem(fl);
    setFileErr(p ?? '');
    setFile(p ? null : fl);
    setSubmitErr(null);
  };

  const validate = (s: number): boolean => {
    const e: Partial<Record<keyof FormState, string>> = {};
    if (s === 0 && !file) {
      setFileErr(fileErr || 'Choose the EEG file to upload.');
      return false;
    }
    if (s === 1) {
      if (!f.patient_name.trim()) e.patient_name = 'Enter the patient’s name.';
      if (f.patient_age) {
        const a = Number(f.patient_age);
        const years = f.age_unit === 'months' ? a / 12 : a;
        if (!Number.isFinite(a) || a < 0 || years > 120) e.patient_age = 'Enter a valid age.';
      }
      if (f.patient_phone && !/^[+\d][\d\s-]{6,}$/.test(f.patient_phone.trim())) e.patient_phone = 'Enter a valid phone number (digits, spaces, + or -).';
      if (isAdmin && !f.clinic_id) e.clinic_id = 'Choose the clinic this study belongs to.';
    }
    if (s === 2) {
      if (!f.reasons.length && !f.indication_text.trim()) e.indication_text = 'Choose or type the reason for referral.';
    }
    if (s === 3 && !f.consent) e.consent = 'Consent must be recorded before uploading.';
    setErrors(e);
    if (Object.keys(e).length) {
      const first = Object.keys(e)[0];
      window.setTimeout(() => document.getElementById(`u-${first}`)?.focus(), 0);
      return false;
    }
    return true;
  };

  const next = () => {
    if (validate(step)) setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };
  const back = () => setStep((s) => Math.max(0, s - 1));
  const goto = (s: number) => {
    // allow jumping back freely; forward only through validation
    if (s <= step) setStep(s);
    else {
      for (let i = step; i < s; i++) if (!validate(i)) return setStep(i);
      setStep(s);
    }
  };

  const indication = [...f.reasons, f.indication_text.trim()].filter(Boolean).join('; ');
  const ageYears = f.patient_age ? (f.age_unit === 'months' ? Number(f.patient_age) / 12 : Number(f.patient_age)) : null;

  const submit = async () => {
    for (let i = 0; i < STEPS.length; i++) {
      if (!validate(i)) {
        setStep(i);
        return;
      }
    }
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('patient_name', f.patient_name.trim());
    fd.append('patient_mrn', f.patient_mrn.trim());
    if (ageYears != null) fd.append('patient_age', String(Math.round(ageYears * 100) / 100));
    fd.append('patient_sex', f.patient_sex);
    fd.append('patient_phone', f.patient_phone.trim());
    fd.append('indication', indication);
    fd.append('clinical_notes', f.clinical_notes.trim());
    fd.append('medications', f.medications.trim());
    fd.append('recording_conditions', JSON.stringify(Object.fromEntries(CONDITIONS.map((c) => [c.key, !!f.conditions[c.key]]))));
    fd.append('consent_recorded', f.consent ? 'true' : 'false');
    fd.append('consent_research', f.consent_research ? 'true' : 'false');
    if (isAdmin && f.clinic_id) fd.append('clinic_id', f.clinic_id);
    setSubmitErr(null);
    setProgress(0);
    const { promise, abort } = uploadWithProgress<StudySummary>('/api/studies', fd, setProgress);
    abortRef.current = abort;
    try {
      const r = await promise;
      setProgress(1);
      toast.success(`Uploaded as study ${r.code}. Checking recording quality now…`);
      navigate(`/studies/${r.code}`, { replace: true, state: { justUploaded: true } });
    } catch (e) {
      setProgress(null);
      if (isAbort(e)) {
        toast.info('Upload cancelled.');
        return;
      }
      const msg = errorMessage(e);
      const dup = e instanceof ApiError && e.status === 409 ? /\b(NR-[A-Z0-9]{4,8})\b/.exec(msg)?.[1] : undefined;
      setSubmitErr({ msg, dupCode: dup });
    } finally {
      abortRef.current = null;
    }
  };

  const uploading = progress !== null;

  return (
    <div className="container narrow-lg">
      <PageHeader title="New EEG study" back={{ to: '/', label: 'Studies' }} />

      <ol className="wizard-steps" aria-label="Steps">
        {STEPS.map((label, i) => (
          <li key={label} className={i === step ? 'current' : i < step ? 'done' : ''}>
            <button type="button" onClick={() => goto(i)} disabled={uploading} aria-current={i === step ? 'step' : undefined}>
              <span className="ws-num" aria-hidden="true">{i < step ? <Icon name="check" size={14} /> : i + 1}</span>
              <span className="ws-label">{label}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="card wizard-card">
        {step === 0 && (
          <section aria-labelledby="ws-h">
            <h2 id="ws-h" tabIndex={-1} ref={headingRef}>Choose the EEG recording</h2>
            <p className="muted">Export the recording from your EEG machine as <b>EDF</b>, <b>EDF+</b> or <b>BDF</b>. Up to {MAX_MB} MB.</p>
            <DropZone onFile={pickFile} file={file} />
            {fileErr && <Callout tone="danger">{fileErr}</Callout>}
            {file && (
              <div className="file-chosen">
                <Icon name="file" size={28} />
                <div className="grow">
                  <div className="file-name">{file.name}</div>
                  <div className="muted small">{fmtBytes(file.size)}</div>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFile(null)}>
                  <Icon name="x" size={16} /> Remove
                </button>
              </div>
            )}
          </section>
        )}

        {step === 1 && (
          <section aria-labelledby="ws-h">
            <h2 id="ws-h" tabIndex={-1} ref={headingRef}>Patient details</h2>
            <p className="muted">Fields marked * are required. Patient details are encrypted and only visible to your clinic and the reporting neurologist.</p>
            <div className="form-grid">
              {isAdmin && (
                <Field label="Clinic" htmlFor="u-clinic_id" required error={errors.clinic_id}>
                  <select id="u-clinic_id" className="input" value={f.clinic_id} onChange={(e) => set('clinic_id', e.target.value)}>
                    <option value="">Choose a clinic…</option>
                    {(clinics.data ?? []).filter((c) => c.active).map((c) => (
                      <option key={c.id} value={c.id}>{c.name}{c.city ? ` — ${c.city}` : ''}</option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="Patient name" htmlFor="u-patient_name" required error={errors.patient_name}>
                <input id="u-patient_name" className="input" value={f.patient_name} onChange={(e) => set('patient_name', e.target.value)} maxLength={200} autoComplete="off" />
              </Field>
              <Field label="Patient ID / MRN" htmlFor="u-patient_mrn" optional hint="Recommended — links repeat EEGs of the same patient.">
                <input id="u-patient_mrn" className="input" value={f.patient_mrn} onChange={(e) => set('patient_mrn', e.target.value)} maxLength={80} autoComplete="off" />
              </Field>
              <Field label="Age" htmlFor="u-patient_age" optional error={errors.patient_age}>
                <div className="input-row">
                  <input id="u-patient_age" className="input" inputMode="decimal" value={f.patient_age} onChange={(e) => set('patient_age', e.target.value.replace(/[^\d.]/g, ''))} maxLength={5} />
                  <select className="input input-unit" aria-label="Age unit" value={f.age_unit} onChange={(e) => set('age_unit', e.target.value as FormState['age_unit'])}>
                    <option value="years">years</option>
                    <option value="months">months</option>
                  </select>
                </div>
              </Field>
              <fieldset className="field">
                <legend className="field-label">Sex <span className="opt">(optional)</span></legend>
                <div className="seg" role="radiogroup">
                  {[['F', 'Female'], ['M', 'Male'], ['O', 'Other']].map(([v, l]) => (
                    <label key={v} className={`seg-opt${f.patient_sex === v ? ' on' : ''}`}>
                      <input type="radio" name="sex" value={v} checked={f.patient_sex === v} onChange={() => set('patient_sex', v)} />
                      {l}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field label="Phone" htmlFor="u-patient_phone" optional error={errors.patient_phone} hint="For the clinic to share results.">
                <input id="u-patient_phone" className="input" type="tel" inputMode="tel" value={f.patient_phone} onChange={(e) => set('patient_phone', e.target.value)} maxLength={30} autoComplete="off" />
              </Field>
            </div>
          </section>
        )}

        {step === 2 && (
          <section aria-labelledby="ws-h">
            <h2 id="ws-h" tabIndex={-1} ref={headingRef}>Clinical details</h2>
            <fieldset className="field">
              <legend className="field-label">Reason for referral <span className="req" aria-hidden="true">*</span><span className="sr-only">(required)</span></legend>
              <div className="chip-picks">
                {REASONS.map((r) => {
                  const on = f.reasons.includes(r);
                  return (
                    <button
                      key={r}
                      type="button"
                      className={`pick${on ? ' on' : ''}`}
                      aria-pressed={on}
                      onClick={() => set('reasons', on ? f.reasons.filter((x) => x !== r) : [...f.reasons, r])}
                    >
                      {on && <Icon name="check" size={14} />} {r}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <Field label="Reason in your own words" htmlFor="u-indication_text" optional={f.reasons.length > 0} error={errors.indication_text} hint="e.g. two episodes of jerking of the right arm last week">
              <textarea id="u-indication_text" className="input" rows={2} value={f.indication_text} onChange={(e) => set('indication_text', e.target.value)} maxLength={1500} />
            </Field>
            <Field label="Clinical notes" htmlFor="u-clinical_notes" optional hint="Event description, duration, frequency, relevant history">
              <textarea id="u-clinical_notes" className="input" rows={3} value={f.clinical_notes} onChange={(e) => set('clinical_notes', e.target.value)} maxLength={4000} />
            </Field>
            <Field label="Current medications" htmlFor="u-medications" optional hint="e.g. Levetiracetam 500 mg twice daily">
              <input id="u-medications" className="input" value={f.medications} onChange={(e) => set('medications', e.target.value)} maxLength={1000} />
            </Field>
            <fieldset className="field">
              <legend className="field-label">Recording conditions</legend>
              <div className="check-grid">
                {CONDITIONS.map((c) => (
                  <label key={c.key} className="check">
                    <input
                      type="checkbox"
                      checked={!!f.conditions[c.key]}
                      onChange={(e) => set('conditions', { ...f.conditions, [c.key]: e.target.checked })}
                    />
                    <span>{c.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </section>
        )}

        {step === 3 && (
          <section aria-labelledby="ws-h">
            <h2 id="ws-h" tabIndex={-1} ref={headingRef}>Consent and review</h2>
            <div className={`consent-box${errors.consent ? ' invalid' : ''}`}>
              <label className="check check-lg">
                <input id="u-consent" type="checkbox" checked={f.consent} onChange={(e) => set('consent', e.target.checked)} aria-describedby={errors.consent ? 'u-consent-err' : undefined} />
                <span>
                  <b>The patient (or guardian) has consented</b> to this EEG being sent to a remote neurologist for reporting. <span className="req">*</span>
                </span>
              </label>
              {errors.consent && <div className="field-err" id="u-consent-err" role="alert">{errors.consent}</div>}
              <label className="check">
                <input type="checkbox" checked={f.consent_research} onChange={(e) => set('consent_research', e.target.checked)} />
                <span>Optional: the patient also agrees to the de-identified recording being used to improve the AI.</span>
              </label>
            </div>

            <h3 className="mt">Review</h3>
            <dl className="review">
              <ReviewRow label="EEG file" onEdit={() => setStep(0)} disabled={uploading}>{file ? `${file.name} (${fmtBytes(file.size)})` : '—'}</ReviewRow>
              {isAdmin && <ReviewRow label="Clinic" onEdit={() => setStep(1)} disabled={uploading}>{clinics.data?.find((c) => String(c.id) === f.clinic_id)?.name ?? '—'}</ReviewRow>}
              <ReviewRow label="Patient" onEdit={() => setStep(1)} disabled={uploading}>
                {f.patient_name || '—'}
                {f.patient_mrn && <> · MRN {f.patient_mrn}</>}
                {f.patient_age && <> · {f.patient_age} {f.age_unit}</>}
                {f.patient_sex && <> · {f.patient_sex === 'F' ? 'Female' : f.patient_sex === 'M' ? 'Male' : 'Other'}</>}
                {f.patient_phone && <> · {f.patient_phone}</>}
              </ReviewRow>
              <ReviewRow label="Reason" onEdit={() => setStep(2)} disabled={uploading}>{indication || '—'}</ReviewRow>
              {f.medications && <ReviewRow label="Medications" onEdit={() => setStep(2)} disabled={uploading}>{f.medications}</ReviewRow>}
              <ReviewRow label="Conditions" onEdit={() => setStep(2)} disabled={uploading}>
                {CONDITIONS.filter((c) => f.conditions[c.key]).map((c) => c.label).join(', ') || 'None recorded'}
              </ReviewRow>
            </dl>

            {submitErr && (
              <Callout tone={submitErr.dupCode ? 'warning' : 'danger'} title={submitErr.dupCode ? 'Already uploaded' : 'Upload failed'}>
                <p>{submitErr.msg}</p>
                {submitErr.dupCode && (
                  <Link to={`/studies/${submitErr.dupCode}`} className="btn btn-secondary btn-sm">
                    Open study {submitErr.dupCode}
                  </Link>
                )}
              </Callout>
            )}

            {uploading && (
              <div className="upload-progress" aria-live="polite">
                <div className="row between">
                  <b>{progress! < 1 ? `Uploading… ${Math.round(progress! * 100)}%` : 'Upload complete — securing the file…'}</b>
                  {progress! < 1 && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => abortRef.current?.()}>
                      Cancel
                    </button>
                  )}
                </div>
                <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress! * 100)} aria-label="Upload progress">
                  <div className="progress-bar" style={{ width: `${Math.max(2, progress! * 100)}%` }} />
                </div>
                <p className="muted small">Keep this page open until the upload finishes.</p>
              </div>
            )}
          </section>
        )}

        <div className="wizard-nav">
          {step > 0 ? (
            <button type="button" className="btn btn-ghost btn-lg" onClick={back} disabled={uploading}>
              <Icon name="chevronLeft" /> Back
            </button>
          ) : (
            <span />
          )}
          {step < STEPS.length - 1 ? (
            <button type="button" className="btn btn-primary btn-lg" onClick={next}>
              Next: {STEPS[step + 1]} <Icon name="chevronRight" />
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-lg" onClick={() => void submit()} disabled={uploading || !f.consent}>
              {uploading ? <Spinner size="sm" label="Uploading" /> : <Icon name="upload" />}
              Upload study
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ReviewRow({ label, children, onEdit, disabled }: { label: string; children: ReactNode; onEdit: () => void; disabled?: boolean }) {
  return (
    <div className="review-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
      <button type="button" className="btn btn-link btn-sm" onClick={onEdit} disabled={disabled} aria-label={`Edit ${label}`}>
        Edit
      </button>
    </div>
  );
}

function DropZone({ onFile, file }: { onFile: (f: File | null | undefined) => void; file: File | null }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    onFile(e.dataTransfer.files?.[0]);
  };
  return (
    <div
      className={`dropzone${over ? ' over' : ''}${file ? ' has-file' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <Icon name="upload" size={36} />
      <p className="dz-title">{file ? 'Choose a different file' : 'Drag and drop the EDF file here'}</p>
      <p className="muted">or</p>
      <button type="button" className="btn btn-primary btn-lg" onClick={() => input.current?.click()}>
        <Icon name="file" /> Browse files
      </button>
      <input
        ref={input}
        type="file"
        accept=".edf,.bdf,.EDF,.BDF"
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose EEG file"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
