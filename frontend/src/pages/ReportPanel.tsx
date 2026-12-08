import { useCallback, useEffect, useRef, useState, type ChangeEvent, type TextareaHTMLAttributes } from 'react';
import { ApiError, errorMessage, get, post, put } from '../api';
import { Icon } from '../components/Icon';
import { CodeInput, PasswordInput } from '../components/forms';
import { AI_AGREEMENT_LABEL, FIELD_LABELS, RegistrationMissing, ReportReadOnly, SignatureBlock, aiAvailable } from '../components/study';
import { useUser } from '../auth';
import { Callout, Chip, ConfirmDialog, EmptyState, ErrorPanel, Field, Modal, Skeleton, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { fmtDateTime, parseDate } from '../format';
import { useApi } from '../hooks';
import { REPORT_FIELDS, type ReportContent, type ReportField, type ReportResponse, type ReportTemplate, type StudyDetail, type User } from '../types';
import { PdfButton } from './DashboardPage';

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

const EMPTY_CONTENT: ReportContent = Object.fromEntries(REPORT_FIELDS.map((k) => [k, ''])) as ReportContent;

function normalise(c: Partial<ReportContent> | undefined | null): ReportContent {
  const out = { ...EMPTY_CONTENT };
  for (const k of REPORT_FIELDS) out[k] = String(c?.[k] ?? '');
  return out;
}

export function missingForSign(c: ReportContent, aiRan: boolean): { field: ReportField; label: string }[] {
  const m: { field: ReportField; label: string }[] = [];
  if (!c.background.trim()) m.push({ field: 'background', label: 'Background activity' });
  if (!c.classification) m.push({ field: 'classification', label: 'Normal / abnormal classification' });
  if (!c.impression.trim()) m.push({ field: 'impression', label: 'Impression' });
  if (aiRan && !c.ai_agreement) m.push({ field: 'ai_agreement', label: 'Your assessment of the AI first read' });
  return m;
}

function AutoTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { minRows?: number }) {
  const { minRows = 2, ...rest } = props;
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(520, el.scrollHeight + 2)}px`;
  };
  useEffect(fit, [props.value]);
  return <textarea ref={ref} rows={minRows} {...rest} />;
}

// ====================================================================================== panel
export function ReportPanel({ study, user, onStudyChange }: { study: StudyDetail; user: User; onStudyChange: () => void }) {
  const code = study.code;
  const { data, error, loading, reload } = useApi<ReportResponse>(`/api/studies/${encodeURIComponent(code)}/report`);
  const isNeuro = user.role === 'neurologist';
  const reportable = ['awaiting_review', 'in_review', 'signed'].includes(study.status);

  if (!reportable) {
    return (
      <EmptyState icon="file" title="Reporting not available yet">
        {study.status === 'processing'
          ? 'The recording is still being processed. The report form opens when it is ready.'
          : study.status === 'qc_failed'
            ? 'This recording failed the quality check. The clinic has been shown what to fix and can upload a new recording.'
            : 'Processing failed for this study. An administrator can reprocess it.'}
      </EmptyState>
    );
  }
  if (loading && !data) return <Skeleton lines={8} height={22} />;
  if (error || !data) return <ErrorPanel message={error ?? 'Could not load the report.'} onRetry={() => void reload()} />;

  const current = data.report;
  if (current && current.status === 'signed') {
    return <SignedView study={study} data={data} canAmend={isNeuro} onChanged={() => { void reload(); onStudyChange(); }} />;
  }

  const lockedBy = study.status === 'in_review' && study.assigned_to && study.assigned_to.id !== user.id ? study.assigned_to.name : null;
  return (
    <ReportEditor
      key={`${current?.id ?? 'new'}-${current?.version ?? 0}`}
      study={study}
      data={data}
      readOnlyReason={
        !isNeuro
          ? user.role === 'admin'
            ? 'Only neurologists can write and sign reports. You are viewing the current draft.'
            : 'You cannot edit this report.'
          : lockedBy
            ? `${lockedBy} is reviewing this study. You can read the draft, but only they can edit it until they release it.`
            : null
      }
      onSaved={(first) => {
        if (first) onStudyChange();
      }}
      onSigned={() => {
        void reload();
        onStudyChange();
      }}
      onConflict={() => onStudyChange()}
    />
  );
}

// ====================================================================================== editor
function ReportEditor({
  study, data, readOnlyReason, onSaved, onSigned, onConflict,
}: {
  study: StudyDetail;
  data: ReportResponse;
  readOnlyReason: string | null;
  onSaved: (first: boolean) => void;
  onSigned: () => void;
  onConflict: () => void;
}) {
  const toast = useToast();
  const me = useUser();
  const noRegNo = me.role === 'neurologist' && !me.registration_no;
  const code = study.code;
  const draft = data.report && data.report.status === 'draft' ? data.report : null;
  const ai = aiAvailable(study.ai);
  const [content, setContent] = useState<ReportContent>(() => (draft ? normalise({ ...data.prefill, ...draft.content }) : normalise(data.prefill)));
  const [saveState, setSaveState] = useState<SaveState>(draft ? 'saved' : 'idle');
  const [savedAt, setSavedAt] = useState<string | null>(draft?.updated_at ?? null);
  const [saveErr, setSaveErr] = useState('');
  const [readOnly, setReadOnly] = useState<string | null>(readOnlyReason);
  const [tplPending, setTplPending] = useState<ReportTemplate | null>(null);
  const [showSign, setShowSign] = useState(false);
  const [missing, setMissing] = useState<{ field: ReportField; label: string }[]>([]);
  const templates = useApi<ReportTemplate[]>(readOnly ? null : '/api/report-templates');

  const contentRef = useRef(content);
  contentRef.current = content;
  const savedOnce = useRef(!!draft);
  const timer = useRef<number | null>(null);
  const inflight = useRef<Promise<boolean> | null>(null);
  const dirtyRef = useRef(false);

  useEffect(() => setReadOnly(readOnlyReason), [readOnlyReason]);

  const doSave = useCallback(async (): Promise<boolean> => {
    if (inflight.current) {
      await inflight.current;
    }
    if (!dirtyRef.current) return true;
    dirtyRef.current = false;
    setSaveState('saving');
    const snapshot = contentRef.current;
    const p = (async () => {
      try {
        const r = await put<{ report: { updated_at: string } }>(`/api/studies/${encodeURIComponent(code)}/report`, { content: snapshot });
        setSavedAt(r.report.updated_at);
        setSaveErr('');
        const first = !savedOnce.current;
        savedOnce.current = true;
        setSaveState(dirtyRef.current ? 'dirty' : 'saved');
        onSaved(first);
        return true;
      } catch (e) {
        dirtyRef.current = true;
        setSaveState('error');
        setSaveErr(errorMessage(e));
        if (e instanceof ApiError && e.status === 409) {
          setReadOnly(e.detail);
          onConflict();
        }
        return false;
      }
    })();
    inflight.current = p;
    const ok = await p;
    inflight.current = null;
    if (ok && dirtyRef.current) return doSave();
    return ok;
  }, [code, onSaved, onConflict]);

  const schedule = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void doSave();
    }, 1200);
  }, [doSave]);

  const update = (k: ReportField, v: string) => {
    if (readOnly) return;
    setContent((c) => ({ ...c, [k]: v }));
    dirtyRef.current = true;
    setSaveState('dirty');
    schedule();
  };

  // flush on unmount / warn on tab close
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current || inflight.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (timer.current) window.clearTimeout(timer.current);
      if (dirtyRef.current) {
        void put(`/api/studies/${encodeURIComponent(code)}/report`, { content: contentRef.current }).catch(() => undefined);
      }
    };
  }, [code]);

  const applyTemplate = (t: ReportTemplate) => {
    setContent((c) => {
      const n = { ...c };
      for (const [k, v] of Object.entries(t.content)) if (v) n[k as ReportField] = v;
      return n;
    });
    dirtyRef.current = true;
    setSaveState('dirty');
    schedule();
    toast.success(`Template “${t.label}” applied. Edit the [bracketed] parts.`);
  };

  const pickTemplate = (id: string) => {
    const t = templates.data?.find((x) => x.id === id);
    if (!t) return;
    const conflicts = Object.entries(t.content).filter(([k, v]) => v && contentRef.current[k as ReportField]?.trim() && contentRef.current[k as ReportField].trim() !== v);
    if (conflicts.length) setTplPending(t);
    else applyTemplate(t);
  };

  const startSign = async () => {
    const m = missingForSign(contentRef.current, !!ai);
    setMissing(m);
    if (m.length) {
      document.getElementById(`rf-${m[0].field}`)?.focus();
      return;
    }
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const ok = await doSave();
    if (!ok) {
      toast.error('Could not save the latest changes. Fix the problem shown and try again.');
      return;
    }
    setShowSign(true);
  };

  const ro = !!readOnly;
  const field = (k: ReportField, opts: { required?: boolean; rows?: number; hint?: string; placeholder?: string } = {}) => (
    <Field label={FIELD_LABELS[k]} htmlFor={`rf-${k}`} required={opts.required} hint={opts.hint} error={missing.some((m) => m.field === k) ? 'Required before signing.' : null}>
      <AutoTextarea
        id={`rf-${k}`}
        className="input"
        minRows={opts.rows ?? 2}
        value={content[k]}
        readOnly={ro}
        placeholder={ro ? '' : opts.placeholder}
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) => {
          update(k, e.target.value);
          if (missing.length) setMissing((ms) => ms.filter((m) => m.field !== k));
        }}
        maxLength={8000}
      />
    </Field>
  );

  return (
    <div className="report-editor">
      <div className="report-head">
        <div>
          <h2>Report{draft && draft.version > 1 ? ` · amendment v${draft.version}` : ''}</h2>
          {!ro && <SaveIndicator state={saveState} savedAt={savedAt} error={saveErr} onRetry={() => void doSave()} />}
        </div>
        {!ro && (
          <div className="tpl-pick">
            <label htmlFor="tpl" className="sr-only">Insert template</label>
            <select id="tpl" className="input input-sm" value="" onChange={(e) => pickTemplate(e.target.value)} disabled={!templates.data}>
              <option value="">Insert template…</option>
              {(templates.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {readOnly && <Callout tone="neutral" icon="lock">{readOnly}</Callout>}
      {draft?.amend_reason && (
        <Callout tone="info" title={`Amending version ${draft.version - 1}`}>
          Reason: {draft.amend_reason}. The previously signed report stays valid until you sign this amendment.
        </Callout>
      )}
      {!draft && !ro && study.status === 'awaiting_review' && (
        <p className="muted small">Start typing to begin — the study is claimed for you automatically so no one else reports it at the same time.</p>
      )}

      <div className="report-form">
        <section className="rf-section">
          <h3>Classification <span className="req" aria-hidden="true">*</span></h3>
          <div className={`class-toggle${missing.some((m) => m.field === 'classification') ? ' invalid' : ''}`} role="radiogroup" aria-label="Classification" id="rf-classification" tabIndex={-1}>
            {(['normal', 'abnormal'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={content.classification === v}
                className={`class-opt class-${v}${content.classification === v ? ' on' : ''}`}
                onClick={() => {
                  update('classification', content.classification === v ? '' : v);
                  setMissing((ms) => ms.filter((m) => m.field !== 'classification'));
                }}
                disabled={ro}
              >
                {content.classification === v && <Icon name="check" size={18} />}
                {v === 'normal' ? 'Normal EEG' : 'Abnormal EEG'}
              </button>
            ))}
          </div>
          {missing.some((m) => m.field === 'classification') && <div className="field-err">Choose normal or abnormal before signing.</div>}
          {field('impression', { required: true, rows: 2, placeholder: 'One or two sentences summarising the EEG' })}
        </section>

        <section className="rf-section">
          <h3>Findings</h3>
          {field('background', { required: true, rows: 2, placeholder: 'Posterior dominant rhythm, symmetry, reactivity, slowing…' })}
          {field('epileptiform', { placeholder: 'Spikes, sharp waves, spike-and-wave; location and frequency' })}
          {field('seizures', { placeholder: 'Electrographic or clinical events captured' })}
          {field('other')}
        </section>

        <section className="rf-section rf-ai">
          <h3>AI first read {ai && <span className="req" aria-hidden="true">*</span>}</h3>
          {ai ? (
            <fieldset className={`field${missing.some((m) => m.field === 'ai_agreement') ? ' field-error' : ''}`}>
              <legend className="field-label">Your assessment of the AI first read <span className="sr-only">(required)</span></legend>
              <div className="seg seg-wrap" role="radiogroup" id="rf-ai_agreement" tabIndex={-1}>
                {(['agree', 'partial', 'disagree', 'not_used'] as const).map((v) => (
                  <label key={v} className={`seg-opt${content.ai_agreement === v ? ' on' : ''}`}>
                    <input
                      type="radio"
                      name="ai_agreement"
                      value={v}
                      checked={content.ai_agreement === v}
                      disabled={ro}
                      onChange={() => {
                        update('ai_agreement', v);
                        setMissing((ms) => ms.filter((m) => m.field !== 'ai_agreement'));
                      }}
                    />
                    {AI_AGREEMENT_LABEL[v]}
                  </label>
                ))}
              </div>
              {missing.some((m) => m.field === 'ai_agreement') && <div className="field-err">Required before signing.</div>}
            </fieldset>
          ) : (
            <p className="muted small">The AI first read was not available for this study, so no assessment is needed.</p>
          )}
          {field('ai_note', { rows: 2, hint: 'Pre-filled from the AI output. Edit or clear as you see fit.' })}
        </section>

        <section className="rf-section">
          <h3>Conclusion</h3>
          {field('correlation', { placeholder: 'What the findings mean clinically' })}
          {field('recommendations', { placeholder: 'e.g. sleep-deprived EEG, MRI brain, treatment review' })}
        </section>

        <details className="rf-section rf-collapsible">
          <summary>
            <h3>History and technical details</h3>
            <span className="muted small">Pre-filled from the request and quality check</span>
          </summary>
          {field('history', { rows: 2 })}
          {field('technical', { rows: 2 })}
        </details>
      </div>

      {missing.length > 0 && (
        <Callout tone="warning" title="Almost there — please complete:">
          <ul className="tight">
            {missing.map((m) => (
              <li key={m.field}>
                <button type="button" className="btn btn-link btn-inline" onClick={() => document.getElementById(`rf-${m.field}`)?.focus()}>
                  {m.label}
                </button>
              </li>
            ))}
          </ul>
        </Callout>
      )}

      {!ro && (
        <div className="report-actions">
          {noRegNo && <RegistrationMissing compact />}
          <button type="button" className="btn btn-primary btn-lg btn-block" onClick={() => void startSign()} disabled={saveState === 'saving' || noRegNo}>
            <Icon name="pen" /> Review and sign report
          </button>
          <p className="muted small center">Signing requires your authenticator code. The clinic receives the PDF immediately.</p>
        </div>
      )}

      {tplPending && (
        <ConfirmDialog
          title="Replace existing text?"
          message={
            <>
              <p>The template “{tplPending.label}” will replace text you have already written in:</p>
              <ul className="tight">
                {Object.entries(tplPending.content)
                  .filter(([k, v]) => v && contentRef.current[k as ReportField]?.trim() && contentRef.current[k as ReportField].trim() !== v)
                  .map(([k]) => (
                    <li key={k}>{FIELD_LABELS[k as ReportField]}</li>
                  ))}
              </ul>
            </>
          }
          confirmLabel="Replace text"
          onCancel={() => setTplPending(null)}
          onConfirm={() => {
            applyTemplate(tplPending);
            setTplPending(null);
          }}
        />
      )}

      {showSign && (
        <SignModal
          study={study}
          content={contentRef.current}
          onClose={() => setShowSign(false)}
          onSigned={(vc) => {
            setShowSign(false);
            dirtyRef.current = false;
            toast.success(`Report signed (${vc}). The clinic can download the PDF now.`);
            onSigned();
          }}
        />
      )}
    </div>
  );
}

function SaveIndicator({ state, savedAt, error, onRetry }: { state: SaveState; savedAt: string | null; error: string; onRetry: () => void }) {
  const d = parseDate(savedAt);
  return (
    <div className={`save-ind save-${state}`} aria-live="polite">
      {state === 'saving' && <><Spinner size="sm" label="Saving" /> Saving…</>}
      {state === 'saved' && <><Icon name="check" size={14} /> Saved{d ? ` at ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : ''}</>}
      {state === 'dirty' && <>Unsaved changes…</>}
      {state === 'idle' && <>Draft not started</>}
      {state === 'error' && (
        <>
          <Icon name="alert" size={14} /> Not saved{error ? `: ${error}` : ''}{' '}
          <button type="button" className="btn btn-link btn-inline" onClick={onRetry}>Retry</button>
        </>
      )}
    </div>
  );
}

// ====================================================================================== sign
function SignModal({ study, content, onClose, onSigned }: { study: StudyDetail; content: ReportContent; onClose: () => void; onSigned: (verifyCode: string) => void }) {
  const [me, setMe] = useState<User | null>(null);
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    get<{ user: User }>('/api/auth/me').then((r) => setMe(r.user)).catch(() => undefined);
  }, []);

  const usesTotp = me ? me.totp_enabled : true;
  const sign = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await post<{ report: { verify_code: string } }>(
        `/api/studies/${encodeURIComponent(study.code)}/report/sign`,
        usesTotp ? { code } : { password: pw },
        { noAuthRedirect: true },
      );
      onSigned(r.report.verify_code);
    } catch (e) {
      setErr(errorMessage(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  const ready = usesTotp ? code.length === 6 : pw.length > 0;

  return (
    <Modal
      title="Sign report"
      onClose={onClose}
      dismissable={!busy}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Back to editing</button>
          <button type="submit" form="sign-form" className="btn btn-primary" disabled={busy || !ready}>
            {busy ? <Spinner size="sm" label="Signing" /> : <Icon name="pen" />}
            Sign and send to clinic
          </button>
        </>
      }
    >
      <div className="sign-summary">
        <div className="row gap-sm wrap">
          <Chip tone={content.classification === 'abnormal' ? 'urgent' : 'success'}>
            {content.classification === 'abnormal' ? 'Abnormal EEG' : 'Normal EEG'}
          </Chip>
          <span className="muted small">{study.patient.name} · {study.code}</span>
        </div>
        <p className="sign-impression">{content.impression}</p>
        {content.ai_agreement && <p className="muted small">AI assessment: {AI_AGREEMENT_LABEL[content.ai_agreement] ?? content.ai_agreement}</p>}
      </div>
      <p className="attest">
        <Icon name="shieldCheck" size={18} /> I have personally reviewed this EEG recording and confirm that this report reflects my professional
        interpretation. AI output was used only as decision support.
      </p>
      {err && <Callout tone="danger">{err}</Callout>}
      <form
        id="sign-form"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void sign();
        }}
      >
        {usesTotp ? (
          <Field label="6-digit code from your authenticator app" htmlFor="sign-code">
            <CodeInput id="sign-code" value={code} onChange={setCode} disabled={busy} invalid={!!err} />
          </Field>
        ) : (
          <Field label="Your password" htmlFor="sign-pw">
            <PasswordInput id="sign-pw" value={pw} onChange={setPw} autoFocus />
          </Field>
        )}
      </form>
      <p className="fine">Signed reports cannot be edited. Changes later are made as a dated amendment with a reason.</p>
    </Modal>
  );
}

// ====================================================================================== signed
function SignedView({ study, data, canAmend, onChanged }: { study: StudyDetail; data: ReportResponse; canAmend: boolean; onChanged: () => void }) {
  const toast = useToast();
  const report = data.report!;
  const [amendOpen, setAmendOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const older = study.reports.filter((r) => r.status === 'superseded');

  const amend = async () => {
    setBusy(true);
    setErr('');
    try {
      await post(`/api/studies/${encodeURIComponent(study.code)}/report/amend`, { reason: reason.trim() });
      toast.success('Amendment started. Edit the report and sign again when ready.');
      setAmendOpen(false);
      onChanged();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="report-signed">
      <div className="signed-banner">
        <Icon name="check" size={22} />
        <div>
          <b>Report signed</b>
          <div className="small">Sent to {study.clinic.name}</div>
        </div>
      </div>
      <SignatureBlock report={report} />
      <div className="row gap wrap">
        <PdfButton code={study.code} />
        {canAmend && (
          <button type="button" className="btn btn-secondary" onClick={() => setAmendOpen(true)}>
            <Icon name="pen" /> Amend
          </button>
        )}
      </div>
      <ReportReadOnly report={report} />
      {older.length > 0 && (
        <div className="versions">
          <h3>Earlier versions</h3>
          <ul className="tight">
            {older.map((v) => (
              <li key={v.version}>
                Version {v.version} · signed {fmtDateTime(v.signed_at)} by {v.signer ?? '—'} · <span className="muted">superseded</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {amendOpen && (
        <Modal
          title="Amend signed report"
          onClose={() => setAmendOpen(false)}
          dismissable={!busy}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setAmendOpen(false)} disabled={busy}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={() => void amend()} disabled={busy || reason.trim().length < 5}>
                {busy ? <Spinner size="sm" label="Starting" /> : null}
                Start amendment
              </button>
            </>
          }
        >
          <p>
            A new version (v{report.version + 1}) is created from the current report for you to edit and sign. The current signed version stays valid
            until then, and both versions are kept in the record.
          </p>
          {err && <Callout tone="danger">{err}</Callout>}
          <Field label="Reason for amendment" htmlFor="amend-reason" required hint="At least 5 characters. Shown on the amended report and in the audit log.">
            <textarea id="amend-reason" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} data-autofocus />
          </Field>
        </Modal>
      )}
    </div>
  );
}

// ====================================================================================== clinic view of the report
export function ClinicReport({ study }: { study: StudyDetail }) {
  const { data, error, loading, reload } = useApi<ReportResponse>(study.status === 'signed' || study.reports.some((r) => r.status === 'signed') ? `/api/studies/${encodeURIComponent(study.code)}/report` : null);
  if (loading) return <Skeleton lines={5} />;
  if (error) return <ErrorPanel message={error} onRetry={() => void reload()} />;
  const signed = data?.signed;
  if (!signed) return null;
  return (
    <div className="report-signed">
      <SignatureBlock report={signed} />
      <ReportReadOnly report={signed} />
    </div>
  );
}
