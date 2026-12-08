import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { download, errorMessage } from '../api';
import { canUpload, useUser } from '../auth';
import { Icon } from '../components/Icon';
import { EmptyState, ErrorPanel, PageHeader, PriorityChip, QcChip, SkeletonRows, StatusChip, Tabs, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { ageSex, fmtHours, timeAgo } from '../format';
import { useApi, useDebounced, useDocumentTitle, useInterval, useNow } from '../hooks';
import type { Stats, StudyStatus, StudySummary } from '../types';

type Filter = 'all' | 'action' | 'waiting' | 'ready';
const FILTERS: Record<Filter, StudyStatus[] | null> = {
  all: null,
  action: ['qc_failed', 'failed'],
  waiting: ['processing', 'awaiting_review', 'in_review'],
  ready: ['signed'],
};

export function PdfButton({ code, compact }: { code: string; compact?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={compact ? 'btn btn-success btn-sm' : 'btn btn-success'}
      onClick={async (e) => {
        e.stopPropagation();
        setBusy(true);
        try {
          await download(`/api/studies/${encodeURIComponent(code)}/report.pdf`, `NeuroRead_${code}.pdf`);
        } catch (err) {
          toast.error(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
      disabled={busy}
      aria-label={`Download report PDF for ${code}`}
    >
      {busy ? <Spinner size="sm" label="Downloading" /> : <Icon name="download" size={16} />}
      {compact ? 'PDF' : 'Download report (PDF)'}
    </button>
  );
}

export function DashboardPage() {
  const user = useUser();
  const navigate = useNavigate();
  useDocumentTitle(user.role === 'admin' ? 'All studies' : 'Studies');
  const now = useNow();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const studies = useApi<StudySummary[]>(`/api/studies?limit=300${dq ? `&q=${encodeURIComponent(dq)}` : ''}`);
  const stats = useApi<Stats>('/api/stats');

  const anyProcessing = (studies.data ?? []).some((s) => s.status === 'processing');
  useInterval(
    () => {
      void studies.reload({ silent: true, background: true });
      void stats.reload({ silent: true, background: true });
    },
    anyProcessing ? 10_000 : 60_000,
  );

  const list = useMemo(() => {
    const all = studies.data ?? [];
    const f = FILTERS[filter];
    return f ? all.filter((s) => f.includes(s.status)) : all;
  }, [studies.data, filter]);

  const counts = useMemo(() => {
    const all = studies.data ?? [];
    const c = (f: StudyStatus[] | null) => (f ? all.filter((s) => f.includes(s.status)).length : all.length);
    return { all: c(null), action: c(FILTERS.action), waiting: c(FILTERS.waiting), ready: c(FILTERS.ready) };
  }, [studies.data]);

  const bs = stats.data?.by_status ?? {};
  const isClinic = user.role !== 'admin';

  return (
    <div className="container">
      <PageHeader
        title={isClinic ? (user.clinic_name ?? 'Studies') : 'All studies'}
        subtitle={isClinic ? 'EEG studies from your clinic' : 'Every study across all clinics'}
        actions={
          canUpload(user.role) && (
            <Link to="/studies/new" className="btn btn-primary btn-lg">
              <Icon name="plus" size={20} /> New EEG study
            </Link>
          )
        }
      />

      <div className="stats-strip" aria-label="Summary">
        <StatCard label="Processing" value={bs.processing ?? 0} icon="activity" loading={stats.loading} />
        <StatCard label="Needs re-recording" value={(bs.qc_failed ?? 0) + (bs.failed ?? 0)} icon="alert" tone={(bs.qc_failed ?? 0) + (bs.failed ?? 0) > 0 ? 'danger' : undefined} loading={stats.loading} />
        <StatCard label="With neurologist" value={(bs.awaiting_review ?? 0) + (bs.in_review ?? 0)} icon="clock" loading={stats.loading} />
        <StatCard label="Reports (30 days)" value={stats.data?.signed_30d ?? 0} icon="check" tone="success" loading={stats.loading} />
        <StatCard label="Median turnaround" value={fmtHours(stats.data?.median_turnaround_h)} icon="clock" loading={stats.loading} />
      </div>

      <div className="card card-flush">
        <div className="list-toolbar">
          <Tabs
            label="Filter studies"
            active={filter}
            onChange={(id) => setFilter(id as Filter)}
            tabs={[
              { id: 'all', label: 'All', count: counts.all },
              { id: 'action', label: 'Needs action', count: counts.action },
              { id: 'waiting', label: 'In progress', count: counts.waiting },
              { id: 'ready', label: 'Report ready', count: counts.ready },
            ]}
          />
          <div className="search">
            <Icon name="search" size={18} />
            <label htmlFor="dash-search" className="sr-only">Search studies</label>
            <input
              id="dash-search"
              className="input"
              type="search"
              placeholder="Search patient, MRN or study code"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        </div>

        {studies.loading && !studies.data ? (
          <SkeletonRows rows={6} />
        ) : studies.error ? (
          <div className="pad"><ErrorPanel message={studies.error} onRetry={() => void studies.reload()} /></div>
        ) : list.length === 0 ? (
          (studies.data ?? []).length === 0 && !dq ? (
            <EmptyState
              icon="wave"
              title="No EEG studies yet"
              action={
                canUpload(user.role) && (
                  <Link to="/studies/new" className="btn btn-primary btn-lg">
                    <Icon name="plus" /> Upload your first EEG
                  </Link>
                )
              }
            >
              Upload an EDF/BDF recording from your EEG machine. NeuroRead checks recording quality within a minute — so you can re-record
              while the patient is still here — then sends it to a neurologist.
            </EmptyState>
          ) : (
            <EmptyState icon="search" title="Nothing matches">
              {dq ? <>No studies match “{dq}”. Try a different name, MRN or code.</> : 'No studies in this group right now.'}
            </EmptyState>
          )
        ) : (
          <>
            <table className="table table-studies">
              <thead>
                <tr>
                  <th scope="col">Patient</th>
                  <th scope="col">Study</th>
                  {!isClinic && <th scope="col">Clinic</th>}
                  <th scope="col">Uploaded</th>
                  <th scope="col">Status</th>
                  <th scope="col">QC</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.code} className="row-link" onClick={() => navigate(`/studies/${s.code}`)}>
                    <td data-label="Patient">
                      <Link to={`/studies/${s.code}`} className="row-main-link" onClick={(e) => e.stopPropagation()}>
                        {s.patient.name || 'Unnamed patient'}
                      </Link>
                      <div className="muted small">
                        {[ageSex(s.patient.age_years, s.patient.sex), s.patient.mrn ? `MRN ${s.patient.mrn}` : ''].filter(Boolean).join(' · ')}
                      </div>
                    </td>
                    <td data-label="Study">
                      <span className="mono">{s.code}</span>
                      {s.indication && <div className="muted small clamp-1">{s.indication}</div>}
                    </td>
                    {!isClinic && (
                      <td data-label="Clinic">
                        {s.clinic.name}
                        {s.clinic.city && <div className="muted small">{s.clinic.city}</div>}
                      </td>
                    )}
                    <td data-label="Uploaded">
                      <span title={s.created_at}>{timeAgo(s.created_at, now)}</span>
                      <div className="muted small">by {s.uploaded_by}</div>
                    </td>
                    <td data-label="Status">
                      <StatusChip status={s.status} />
                      {(s.status === 'awaiting_review' || s.status === 'in_review') && s.priority === 'urgent' && (
                        <div className="mt-xs"><PriorityChip priority={s.priority} /></div>
                      )}
                    </td>
                    <td data-label="QC"><QcChip grade={s.qc_grade} /></td>
                    <td className="cell-actions">
                      {s.status === 'signed' ? (
                        <PdfButton code={s.code} compact />
                      ) : s.status === 'qc_failed' ? (
                        <Link to={`/studies/${s.code}`} className="btn btn-secondary btn-sm" onClick={(e) => e.stopPropagation()}>
                          See what to fix
                        </Link>
                      ) : (
                        <Icon name="chevronRight" className="muted" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {anyProcessing && (
              <p className="list-foot muted small">
                <Spinner size="sm" label="Refreshing" /> Updating automatically while studies are processing.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function StatCard({
  label, value, icon, tone, loading,
}: {
  label: string;
  value: number | string;
  icon: Parameters<typeof Icon>[0]['name'];
  tone?: 'danger' | 'success' | 'urgent' | 'warning';
  loading?: boolean;
}) {
  return (
    <div className={`stat${tone ? ` stat-${tone}` : ''}`}>
      <div className="stat-icon" aria-hidden="true"><Icon name={icon} size={20} /></div>
      <div>
        <div className="stat-value">{loading ? <span className="skeleton skeleton-inline" /> : value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
}
