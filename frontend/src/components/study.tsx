import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { ageSex, fmtBytes, fmtClock, fmtDateTime, fmtDuration, humanizeKey, sexLabel } from '../format';
import type { Ai, AiAvailable, AiEvent, Qc, Report, ReportField, StudyDetail } from '../types';
import { Icon } from './Icon';
import { AiDisclaimer, Callout, Chip, QcChip } from './ui';

export function aiAvailable(ai: Ai | null | undefined): AiAvailable | null {
  return ai && !ai.unavailable && 'events' in ai ? (ai as AiAvailable) : null;
}

// ------------------------------------------------------------------ QC
export function QcIssues({ qc, forTechnician }: { qc: Qc; forTechnician?: boolean }) {
  if (!qc.issues?.length) {
    return <p className="qc-ok"><Icon name="check" size={16} /> No recording problems found.</p>;
  }
  return (
    <ul className="qc-issues">
      {qc.issues.map((i, k) => (
        <li key={`${i.code}-${k}`} className={`qc-issue qc-${i.level}`}>
          <div className="qc-issue-head">
            <Chip tone={i.level === 'fail' ? 'danger' : 'warning'} icon="alert">{i.level === 'fail' ? 'Problem' : 'Warning'}</Chip>
            <span className="qc-msg">{i.message}</span>
          </div>
          {i.fix && (
            <div className="qc-fix">
              <b>{forTechnician ? 'What to do: ' : 'Suggested fix: '}</b>
              {i.fix}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function QcPanel({ qc, defaultOpen = false }: { qc: Qc | null; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  if (!qc) return <p className="muted">Quality check not available yet.</p>;
  const per = qc.per_channel ?? [];
  return (
    <div className="qc-panel">
      <div className="qc-summary">
        <QcChip grade={qc.grade} />
        {qc.duration_s != null && <span className="muted small">Duration {fmtDuration(qc.duration_s)}</span>}
        {qc.artefact_pct != null && <span className="muted small">Artefact {qc.artefact_pct}%</span>}
        {qc.fs_original != null && <span className="muted small">Sampled at {qc.fs_original} Hz</span>}
        {qc.channels_missing && qc.channels_missing.length > 0 && <span className="muted small">Missing: {qc.channels_missing.join(', ')}</span>}
      </div>
      <QcIssues qc={qc} />
      {per.length > 0 && (
        <div className="collapsible">
          <button type="button" className="btn btn-link btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <Icon name={open ? 'chevronUp' : 'chevronDown'} size={16} /> {open ? 'Hide' : 'Show'} per-channel quality ({per.length} channels
            {per.some((c) => c.status !== 'good') ? `, ${per.filter((c) => c.status !== 'good').length} need attention` : ''})
          </button>
          {open && (
            <div className="table-scroll">
              <table className="table table-compact">
                <thead>
                  <tr>
                    <th scope="col">Channel</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="num">Flat %</th>
                    <th scope="col" className="num">Artefact %</th>
                    <th scope="col" className="num">RMS µV</th>
                  </tr>
                </thead>
                <tbody>
                  {per.map((c) => (
                    <tr key={c.name}>
                      <td className="mono">{c.name}</td>
                      <td>
                        <Chip tone={c.status === 'good' ? 'success' : c.status === 'noisy' ? 'warning' : 'danger'}>{humanizeKey(c.status)}</Chip>
                      </td>
                      <td className="num">{c.flat_pct}</td>
                      <td className="num">{c.artefact_pct}</td>
                      <td className="num">{c.rms_uv}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ AI events
export function AiEventsList({
  ai, unavailableReason, onGo, activeRange,
}: {
  ai: AiAvailable | null;
  unavailableReason?: string;
  onGo: (e: AiEvent) => void;
  activeRange?: [number, number];
}) {
  if (!ai) {
    return (
      <div className="ai-unavailable">
        <Callout tone="neutral" icon="cpu" title="AI first read unavailable">
          {unavailableReason ? `${unavailableReason} ` : ''}This study is queued for full manual review — please read the whole recording.
        </Callout>
      </div>
    );
  }
  return (
    <div className="ai-events">
      <div className="ai-events-summary">
        <span>
          <b>{ai.n_events}</b> {ai.n_events === 1 ? 'segment' : 'segments'} flagged
        </span>
        <span className="muted">Max probability {ai.max_probability.toFixed(2)}</span>
        {ai.event_burden_s > 0 && <span className="muted">Flagged time {fmtDuration(ai.event_burden_s)}</span>}
        {ai.model?.name && <span className="muted small">Model {ai.model.name}{ai.model.version ? ` v${ai.model.version}` : ''}</span>}
      </div>
      {ai.events.length === 0 ? (
        ai.priority === 'review' && ai.max_probability_s != null ? (
          <div className="ai-blip">
            <p className="muted">
              No segment was flagged, but one brief window at <span className="mono">{fmtClock(ai.max_probability_s)}</span> crossed
              the threshold (probability {ai.max_probability.toFixed(2)}). It was too short to count as a segment. Check that part of the recording.
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                const t = ai.max_probability_s as number;
                onGo({ start_s: Math.max(0, t - 5), end_s: t + 5, peak_s: t, peak: ai.max_probability, channels: [], channel_weights: [], confidence: 'moderate' });
              }}
            >
              Go to {fmtClock(ai.max_probability_s)}
            </button>
          </div>
        ) : (
          <p className="muted">The AI did not flag any seizure-like segments. Routine does not mean normal: read the full recording as usual.</p>
        )
      ) : (
        <ol className="event-list">
          {ai.events.map((e, i) => {
            const active = activeRange && e.end_s > activeRange[0] && e.start_s < activeRange[1];
            return (
              <li key={`${e.start_s}-${i}`} className={`event-item${active ? ' active' : ''}`}>
                <div className="event-main">
                  <div className="event-time">
                    <span className="mono">{fmtClock(e.start_s)}–{fmtClock(e.end_s)}</span>
                    <span className="muted small"> ({fmtDuration(e.end_s - e.start_s)})</span>
                    {e.peak_s != null && <span className="muted small"> · peak {fmtClock(e.peak_s)}</span>}
                  </div>
                  <div className="event-meta">
                    <Chip tone={e.confidence === 'high' ? 'urgent' : 'warning'}>{e.confidence === 'high' ? 'High' : 'Moderate'} · {e.peak.toFixed(2)}</Chip>
                    {e.channels?.length > 0 && <span className="small">Top: {e.channels.slice(0, 4).join(', ')}</span>}
                  </div>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onGo(e)} aria-label={`Go to AI event at ${fmtClock(e.peak_s ?? e.start_s)}`}>
                  Go to
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <AiDisclaimer text={ai.disclaimer} />
    </div>
  );
}

// ------------------------------------------------------------------ clinical info
export function ClinicalInfo({ s }: { s: StudyDetail }) {
  const cond = Object.entries(s.recording_conditions ?? {}).filter(([, v]) => v === true).map(([k]) => humanizeKey(k));
  return (
    <dl className="kv">
      <dt>Patient</dt>
      <dd>
        {[s.patient.name || '—', ageSex(s.patient.age_years, s.patient.sex)].filter(Boolean).join(' · ')}
        {s.patient.sex && <span className="sr-only"> ({sexLabel(s.patient.sex)})</span>}
      </dd>
      {s.patient.mrn && (<><dt>MRN</dt><dd>{s.patient.mrn}</dd></>)}
      {s.patient.phone && (<><dt>Phone</dt><dd>{s.patient.phone}</dd></>)}
      <dt>Reason</dt><dd>{s.indication || '—'}</dd>
      {s.clinical_notes && (<><dt>Notes</dt><dd className="prewrap">{s.clinical_notes}</dd></>)}
      {s.medications && (<><dt>Medications</dt><dd>{s.medications}</dd></>)}
      <dt>Conditions</dt><dd>{cond.length ? cond.join(', ') : '—'}</dd>
      <dt>Clinic</dt><dd>{s.clinic.name}{s.clinic.city ? `, ${s.clinic.city}` : ''}</dd>
      <dt>Uploaded</dt><dd>{fmtDateTime(s.created_at)} by {s.uploaded_by}</dd>
      <dt>File</dt><dd className="break">{s.file_name} · {fmtBytes(s.file_size)}{s.duration_s ? ` · ${fmtDuration(s.duration_s)}` : ''}</dd>
      <dt>Research use</dt><dd>{s.consent_research ? 'Consented' : 'Not consented'}</dd>
    </dl>
  );
}

// ------------------------------------------------------------------ signed report (read-only)
export const FIELD_LABELS: Record<ReportField, string> = {
  history: 'Clinical history',
  technical: 'Technical description',
  background: 'Background activity',
  epileptiform: 'Epileptiform abnormalities',
  seizures: 'Seizures / events',
  other: 'Other findings',
  ai_agreement: 'Agreement with AI first read',
  ai_note: 'AI first read',
  classification: 'Classification',
  impression: 'Impression',
  correlation: 'Clinical correlation',
  recommendations: 'Recommendations',
};

export const AI_AGREEMENT_LABEL: Record<string, string> = {
  agree: 'Agree with AI',
  partial: 'Partially agree',
  disagree: 'Disagree with AI',
  not_used: 'AI not used',
};

export function ReportReadOnly({ report }: { report: Report }) {
  const c = report.content ?? {};
  const order: ReportField[] = ['classification', 'impression', 'history', 'technical', 'background', 'epileptiform', 'seizures', 'other', 'correlation', 'recommendations', 'ai_agreement', 'ai_note'];
  return (
    <div className="report-ro">
      {order.map((k) => {
        const v = (c[k] ?? '').trim();
        if (!v) return null;
        let shown: string = v;
        if (k === 'classification') shown = v === 'abnormal' ? 'Abnormal EEG' : v === 'normal' ? 'Normal EEG' : v;
        if (k === 'ai_agreement') shown = AI_AGREEMENT_LABEL[v] ?? v;
        return (
          <div key={k} className={`ro-field ro-${k}`}>
            <div className="ro-label">{FIELD_LABELS[k]}</div>
            <div className="ro-value prewrap">
              {k === 'classification' ? <Chip tone={v === 'abnormal' ? 'urgent' : 'success'}>{shown}</Chip> : shown}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function SignatureBlock({ report }: { report: Report }) {
  return (
    <div className="sig-block">
      <div className="sig-row">
        <Icon name="shieldCheck" size={20} />
        <div>
          <div>
            Signed by <b>{report.signer?.name ?? '—'}</b>
            {report.signer?.qualification ? `, ${report.signer.qualification}` : ''}
          </div>
          <div className="muted small">
            {report.signer?.registration_no ? `Reg. ${report.signer.registration_no} · ` : ''}
            {fmtDateTime(report.signed_at)} · version {report.version}
          </div>
        </div>
      </div>
      {report.verify_code && (
        <div className="sig-row">
          <span className="muted small">Verification code</span>
          <a className="mono verify-code" href={`/verify/${report.verify_code}`} target="_blank" rel="noopener noreferrer">
            {report.verify_code} <Icon name="external" size={14} />
          </a>
        </div>
      )}
      {report.amend_reason && <div className="muted small">Amendment reason: {report.amend_reason}</div>}
    </div>
  );
}

export function AiSummaryChip({ ai }: { ai: Ai | null }) {
  const a = aiAvailable(ai);
  if (!ai) return null;
  if (!a) return <Chip tone="neutral" icon="cpu">AI read unavailable</Chip>;
  return (
    <Chip tone={a.n_events > 0 ? 'urgent' : 'neutral'} icon="cpu">
      AI: {a.n_events > 0 ? `${a.n_events} flagged` : 'nothing flagged'}
    </Chip>
  );
}

/** Neurologists cannot sign without a registration number; prompt them to add it on the Account page. */
export function RegistrationMissing({ compact }: { compact?: boolean }) {
  const { user } = useAuth();
  if (!user || user.role !== 'neurologist' || user.registration_no) return null;
  return (
    <Callout tone="warning" icon="alert" title="Add your registration number to sign reports">
      {compact ? '' : 'Every signed report shows your medical council registration number. '}
      <Link to="/account?edit=profile">Add it on your account page</Link> — it takes a few seconds.
    </Callout>
  );
}
