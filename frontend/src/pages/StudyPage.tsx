import { useCallback, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { errorMessage, post } from '../api';
import { isReader, useUser } from '../auth';
import { Icon } from '../components/Icon';
import { AiEventsList, AiSummaryChip, ClinicalInfo, QcIssues, QcPanel, aiAvailable } from '../components/study';
import { AiDisclaimer, Callout, ConfirmDialog, EmptyState, ErrorPanel, PriorityChip, QcChip, Skeleton, Spinner, StatusChip } from '../components/ui';
import { useToast } from '../components/Toast';
import { ageSex, fmtDuration, timeAgo } from '../format';
import { useApi, useDocumentTitle, useInterval } from '../hooks';
import type { AiEvent, StudyDetail, StudySummary, User } from '../types';
import { EegViewer, type SeekRequest } from '../viewer/EegViewer';
import { PdfButton } from './DashboardPage';
import { ClinicReport, ReportPanel } from './ReportPanel';

export function StudyPage() {
  const { code = '' } = useParams();
  const user = useUser();
  const { data: study, error, status, loading, reload, setData } = useApi<StudyDetail>(`/api/studies/${encodeURIComponent(code)}`);
  useDocumentTitle(study ? `${study.code}` : 'Study');
  useInterval(() => void reload({ silent: true, background: true }), study?.status === 'processing' ? 3000 : study && ['awaiting_review', 'in_review'].includes(study.status) && !isReader(user.role) ? 30_000 : null);

  if (loading && !study) {
    return (
      <div className="container">
        <div className="card"><Skeleton lines={3} height={20} /></div>
        <div className="card"><Skeleton lines={8} height={18} /></div>
      </div>
    );
  }
  if (error || !study) {
    return (
      <div className="container narrow">
        {status === 404 ? (
          <EmptyState icon="search" title="Study not found" action={<Link to="/" className="btn btn-primary">Back to studies</Link>}>
            The study code may be wrong, or the study belongs to a different clinic.
          </EmptyState>
        ) : (
          <ErrorPanel message={error ?? 'Could not load the study.'} onRetry={() => void reload()} />
        )}
      </div>
    );
  }

  const refresh = () => void reload({ silent: true });
  if (isReader(user.role)) return <ReadingView study={study} user={user} refresh={refresh} onSummary={(s) => setData((d) => (d ? { ...d, ...s } : d))} />;
  return <ClinicStudyView study={study} refresh={refresh} />;
}

// ====================================================================================== header
function StudyHeader({ study, user, refresh, onSummary }: { study: StudyDetail; user: User; refresh: () => void; onSummary?: (s: StudySummary) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmReprocess, setConfirmReprocess] = useState(false);
  const reader = isReader(user.role);
  const mine = study.assigned_to?.id === user.id;
  const other = study.status === 'in_review' && study.assigned_to && !mine ? study.assigned_to : null;
  const claimable = reader && (study.status === 'awaiting_review' || (study.status === 'in_review' && !study.assigned_to));

  const act = async (what: 'claim' | 'release' | 'reprocess') => {
    setBusy(what);
    try {
      const s = await post<StudySummary>(`/api/studies/${encodeURIComponent(study.code)}/${what}`);
      onSummary?.(s);
      toast.success(what === 'claim' ? 'Study claimed — it now shows as “In review” by you.' : what === 'release' ? 'Study released back to the queue.' : 'Reprocessing started.');
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
      refresh();
    } finally {
      setBusy(null);
      setConfirmReprocess(false);
    }
  };

  return (
    <div className="study-header card">
      <div className="sh-main">
        <Link to={user.role === 'neurologist' ? '/worklist' : '/'} className="back-link">
          <Icon name="chevronLeft" size={16} /> {user.role === 'neurologist' ? 'Worklist' : 'Studies'}
        </Link>
        <h1 className="sh-title">
          {study.patient.name || 'Unnamed patient'}
          <span className="sh-agesex">{ageSex(study.patient.age_years, study.patient.sex)}</span>
        </h1>
        <div className="sh-meta">
          <span className="mono">{study.code}</span>
          {study.patient.mrn && <span>MRN {study.patient.mrn}</span>}
          <span>{study.clinic.name}{study.clinic.city ? `, ${study.clinic.city}` : ''}</span>
          {study.duration_s ? <span>{fmtDuration(study.duration_s)}</span> : null}
          <span>Uploaded {timeAgo(study.created_at)}</span>
        </div>
        {study.indication && <div className="sh-indication"><b>Reason:</b> {study.indication}</div>}
      </div>
      <div className="sh-side">
        <div className="sh-chips">
          <StatusChip status={study.status} />
          {study.qc_grade && <QcChip grade={study.qc_grade} />}
          {reader && study.priority && <PriorityChip priority={study.priority} prefix="AI priority:" />}
          {reader && <AiSummaryChip ai={study.ai} />}
        </div>
        {reader && (
          <div className="sh-actions">
            {claimable && (
              <button type="button" className="btn btn-primary" onClick={() => void act('claim')} disabled={!!busy}>
                {busy === 'claim' ? <Spinner size="sm" label="Claiming" /> : <Icon name="pen" />} I'm reading this
              </button>
            )}
            {study.status === 'in_review' && mine && (
              <>
                <span className="claimed-by"><Icon name="user" size={16} /> You are reading this</span>
                <button type="button" className="btn btn-secondary" onClick={() => void act('release')} disabled={!!busy}>
                  {busy === 'release' ? <Spinner size="sm" label="Releasing" /> : null} Release
                </button>
              </>
            )}
            {other && (
              <>
                <span className="claimed-by other"><Icon name="lock" size={16} /> {other.name} is reading this</span>
                {user.role === 'admin' && (
                  <button type="button" className="btn btn-secondary" onClick={() => void act('release')} disabled={!!busy}>Release</button>
                )}
              </>
            )}
            {user.role === 'admin' && ['failed', 'qc_failed'].includes(study.status) && (
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmReprocess(true)} disabled={!!busy}>
                <Icon name="refresh" /> Reprocess
              </button>
            )}
          </div>
        )}
      </div>
      {confirmReprocess && (
        <ConfirmDialog
          title="Reprocess this study?"
          message="Quality check and AI first read run again on the stored recording. Existing QC and AI results are replaced."
          confirmLabel="Reprocess"
          busy={busy === 'reprocess'}
          onCancel={() => setConfirmReprocess(false)}
          onConfirm={() => void act('reprocess')}
        />
      )}
    </div>
  );
}

// ====================================================================================== reading view (neurologist/admin)
function ReadingView({ study, user, refresh, onSummary }: { study: StudyDetail; user: User; refresh: () => void; onSummary: (s: StudySummary) => void }) {
  const ai = aiAvailable(study.ai);
  const [seek, setSeek] = useState<SeekRequest | null>(null);
  const [range, setRange] = useState<[number, number]>([0, 10]);
  const onPosition = useCallback((s: number, d: number) => setRange([s, s + d]), []);
  // Long merged events: centre the page on the most confident moment rather than the event start.
  const goEvent = (e: AiEvent) =>
    setSeek(e.peak_s != null ? { t: e.peak_s, id: Date.now(), align: 'center' } : { t: e.start_s, id: Date.now(), align: 'start' });

  return (
    <div className="reading">
      <StudyHeader study={study} user={user} refresh={refresh} onSummary={onSummary} />
      <div className="reading-grid">
        <div className="reading-main">
          <section className="card card-viewer" aria-label="EEG viewer">
            {study.viewer ? (
              <EegViewer code={study.code} duration={study.viewer.duration_s} montages={study.viewer.montages} ai={ai} seek={seek} onPosition={onPosition} />
            ) : study.status === 'processing' ? (
              <div className="processing-inline"><Spinner label="Processing the recording — the viewer opens automatically when ready." /></div>
            ) : (
              <EmptyState icon="wave" title="No viewable signal">
                {study.error || 'The recording could not be read, so there is nothing to display.'}
              </EmptyState>
            )}
            {study.viewer && <AiDisclaimer text={ai?.disclaimer} />}
          </section>

          <div className="reading-sub">
            <section className="card" aria-labelledby="ai-h">
              <h2 id="ai-h"><Icon name="cpu" /> AI first read</h2>
              {study.status === 'processing' ? (
                <p className="muted">Running…</p>
              ) : (
                <AiEventsList
                  ai={ai}
                  unavailableReason={study.ai && study.ai.unavailable ? study.ai.reason : undefined}
                  onGo={goEvent}
                  activeRange={range}
                />
              )}
            </section>
            <section className="card" aria-labelledby="qc-h">
              <h2 id="qc-h"><Icon name="activity" /> Recording quality</h2>
              <QcPanel qc={study.qc} />
            </section>
            <section className="card" aria-labelledby="ci-h">
              <h2 id="ci-h"><Icon name="file" /> Request details</h2>
              <ClinicalInfo s={study} />
            </section>
          </div>
        </div>
        <aside className="reading-side card" aria-label="Report">
          <ReportPanel study={study} user={user} onStudyChange={refresh} />
        </aside>
      </div>
    </div>
  );
}

// ====================================================================================== clinic view (technician / clinic admin)
const PIPELINE = ['Uploaded securely', 'Checking recording quality', 'AI first read', 'Sent to neurologist'];

function ClinicStudyView({ study, refresh }: { study: StudyDetail; refresh: () => void }) {
  const user = useUser();
  const loc = useLocation();
  const justUploaded = (loc.state as { justUploaded?: boolean } | null)?.justUploaded;
  const [showViewer, setShowViewer] = useState(false);

  return (
    <div className="container">
      <StudyHeader study={study} user={user} refresh={refresh} />

      {study.status === 'processing' && (
        <div className="card status-card status-processing" aria-live="polite">
          <h2>{justUploaded ? 'Upload complete — now checking the recording' : 'Processing the recording'}</h2>
          <p className="muted">This usually takes under a minute. You can stay on this page — it updates by itself — or upload another study.</p>
          <ol className="pipeline">
            {PIPELINE.map((p, i) => (
              <li key={p} className={i === 0 ? 'done' : i === 1 ? 'current' : ''}>
                <span className="pl-dot" aria-hidden="true">{i === 0 ? <Icon name="check" size={14} /> : i === 1 ? <span className="spinner spinner-xs" /> : i + 1}</span>
                {p}
              </li>
            ))}
          </ol>
          <Link to="/studies/new" className="btn btn-secondary"><Icon name="plus" /> Upload another study</Link>
        </div>
      )}

      {study.status === 'qc_failed' && study.qc && (
        <div className="card status-card status-danger" role="alert">
          <div className="status-head">
            <div className="status-icon"><Icon name="alert" size={28} /></div>
            <div>
              <h2>Please repeat this recording</h2>
              <p>
                The recording quality is too poor for a reliable report. <b>If the patient is still at the clinic, re-record now</b> using the steps below,
                then upload the new file.
              </p>
            </div>
          </div>
          <QcIssues qc={study.qc} forTechnician />
          <div className="row gap wrap">
            <Link to="/studies/new" className="btn btn-primary btn-lg"><Icon name="upload" /> Upload the new recording</Link>
          </div>
        </div>
      )}

      {study.status === 'failed' && (
        <div className="card status-card status-danger" role="alert">
          <h2>Processing failed</h2>
          <p>{study.error || 'Something went wrong while processing this recording.'}</p>
          <p className="muted">Try exporting the recording again as EDF and uploading it. If the problem continues, contact your NeuroRead administrator with the study code <span className="mono">{study.code}</span>.</p>
          <Link to="/studies/new" className="btn btn-primary"><Icon name="upload" /> Upload again</Link>
        </div>
      )}

      {(study.status === 'awaiting_review' || study.status === 'in_review') && (
        <div className="card status-card status-ok" aria-live="polite">
          <div className="status-head">
            <div className="status-icon"><Icon name="check" size={28} /></div>
            <div>
              <h2>{study.status === 'in_review' ? 'A neurologist is reviewing this study' : 'Quality check passed — waiting for a neurologist'}</h2>
              <p className="muted">
                You'll see “Report ready” on your studies list when the report is signed. Nothing more to do now; the patient can go home.
              </p>
            </div>
          </div>
          {study.qc && study.qc.issues.length > 0 && (
            <Callout tone="warning" title="Minor quality notes (no need to re-record)">
              <QcIssues qc={study.qc} forTechnician />
            </Callout>
          )}
        </div>
      )}

      {study.status === 'signed' && (
        <div className="card status-card status-ready">
          <div className="status-head">
            <div className="status-icon"><Icon name="file" size={28} /></div>
            <div className="grow">
              <h2>Report ready</h2>
              <p className="muted">Signed by the neurologist. Download the PDF to print or share with the patient's doctor.</p>
            </div>
            <PdfButton code={study.code} />
          </div>
          <ClinicReport study={study} />
        </div>
      )}

      <div className="two-col">
        <section className="card" aria-labelledby="ci-h">
          <h2 id="ci-h">Request details</h2>
          <ClinicalInfo s={study} />
        </section>
        <section className="card" aria-labelledby="qc-h">
          <h2 id="qc-h">Recording quality</h2>
          <QcPanel qc={study.qc} />
        </section>
      </div>

      {study.viewer && (
        <section className="card card-viewer">
          <div className="row between wrap gap">
            <div>
              <h2>Recording preview</h2>
              <p className="muted small">Have a look at the traces, e.g. to spot loose electrodes.</p>
            </div>
            <button type="button" className="btn btn-secondary" aria-expanded={showViewer} onClick={() => setShowViewer((v) => !v)}>
              <Icon name={showViewer ? 'chevronUp' : 'eye'} /> {showViewer ? 'Hide recording' : 'Show recording'}
            </button>
          </div>
          {showViewer && <EegViewer code={study.code} duration={study.viewer.duration_s} montages={study.viewer.montages} ai={null} />}
        </section>
      )}
    </div>
  );
}
