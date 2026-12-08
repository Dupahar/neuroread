import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useUser } from '../auth';
import { Icon } from '../components/Icon';
import { Chip, EmptyState, ErrorPanel, PageHeader, PriorityChip, QcChip, SkeletonRows, StatusChip, Tabs } from '../components/ui';
import { ageSex, fmtDuration, fmtHours, timeAgo } from '../format';
import { useApi, useDebounced, useDocumentTitle, useInterval, useNow } from '../hooks';
import type { Stats, StudySummary } from '../types';
import { StatCard } from './DashboardPage';
import { RegistrationMissing } from '../components/study';

type Tab = 'queue' | 'mine' | 'signed';
const QUERY: Record<Tab, string> = {
  queue: 'status=awaiting_review,in_review',
  mine: 'status=in_review&mine=true',
  signed: 'status=signed&mine=true',
};

export function WorklistPage() {
  useDocumentTitle('Worklist');
  const user = useUser();
  const navigate = useNavigate();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const tab = (['queue', 'mine', 'signed'].includes(params.get('tab') ?? '') ? params.get('tab') : 'queue') as Tab;
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  // Admins don't sign, so "signed by me" makes no sense for them: show all recent signed reports.
  const query = user.role === 'admin' && tab === 'signed' ? 'status=signed' : user.role === 'admin' && tab === 'mine' ? 'status=in_review' : QUERY[tab];
  const list = useApi<StudySummary[]>(`/api/studies?${query}&limit=300${dq ? `&q=${encodeURIComponent(dq)}` : ''}`);
  const stats = useApi<Stats>('/api/stats');
  useInterval(() => {
    void list.reload({ silent: true, background: true });
    void stats.reload({ silent: true, background: true });
  }, 30_000);

  const qp = stats.data?.queue_by_priority ?? {};
  const rows = useMemo(() => list.data ?? [], [list.data]);

  return (
    <div className="container">
      <PageHeader title="Worklist" subtitle="Urgent studies first, then the longest waiting." />
      <RegistrationMissing />

      <div className="stats-strip" aria-label="Queue summary">
        <StatCard label="Urgent" value={qp.urgent ?? 0} icon="alert" tone={(qp.urgent ?? 0) > 0 ? 'urgent' : undefined} loading={stats.loading} />
        <StatCard label="Review" value={qp.review ?? 0} icon="flag" tone={(qp.review ?? 0) > 0 ? 'warning' : undefined} loading={stats.loading} />
        <StatCard label="Routine" value={(qp.routine ?? 0) + (qp.none ?? 0)} icon="list" loading={stats.loading} />
        <StatCard label="Signed (30 days)" value={stats.data?.signed_30d ?? 0} icon="check" tone="success" loading={stats.loading} />
        <StatCard label="Median turnaround" value={fmtHours(stats.data?.median_turnaround_h)} icon="clock" loading={stats.loading} />
      </div>

      <div className="card card-flush">
        <div className="list-toolbar">
          <Tabs
            label="Worklist views"
            active={tab}
            onChange={(id) => setParams(id === 'queue' ? {} : { tab: id }, { replace: true })}
            tabs={[
              { id: 'queue', label: 'To review' },
              { id: 'mine', label: user.role === 'admin' ? 'In review' : 'My in-progress' },
              { id: 'signed', label: user.role === 'admin' ? 'Recently signed' : 'Signed by me' },
            ]}
          />
          <div className="search">
            <Icon name="search" size={18} />
            <label htmlFor="wl-search" className="sr-only">Search worklist</label>
            <input id="wl-search" className="input" type="search" placeholder="Search patient, code or clinic" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>

        {list.loading && !list.data ? (
          <SkeletonRows rows={6} />
        ) : list.error ? (
          <div className="pad"><ErrorPanel message={list.error} onRetry={() => void list.reload()} /></div>
        ) : rows.length === 0 ? (
          dq ? (
            <EmptyState icon="search" title="Nothing matches">No studies match “{dq}”.</EmptyState>
          ) : tab === 'queue' ? (
            <EmptyState icon="check" title="All caught up">No studies are waiting for review. New uploads appear here automatically, urgent ones at the top.</EmptyState>
          ) : tab === 'mine' ? (
            <EmptyState icon="pen" title="Nothing in progress">
              Studies you claim or start reporting appear here. <Link to="/worklist">Go to the queue</Link> to pick one.
            </EmptyState>
          ) : (
            <EmptyState icon="file" title="No signed reports yet">Reports you sign will be listed here.</EmptyState>
          )
        ) : (
          <table className="table table-worklist">
            <thead>
              <tr>
                <th scope="col">Priority</th>
                <th scope="col">Patient</th>
                <th scope="col">Clinic</th>
                <th scope="col">{tab === 'signed' ? 'Signed' : 'Waiting'}</th>
                <th scope="col">QC</th>
                <th scope="col">AI flags</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const lockedByOther = s.status === 'in_review' && s.assigned_to && s.assigned_to.id !== user.id;
                return (
                  <tr key={s.code} className={`row-link${s.priority === 'urgent' && tab !== 'signed' ? ' row-urgent' : ''}`} onClick={() => navigate(`/studies/${s.code}`)}>
                    <td data-label="Priority"><PriorityChip priority={s.priority} /></td>
                    <td data-label="Patient">
                      <Link to={`/studies/${s.code}`} className="row-main-link" onClick={(e) => e.stopPropagation()}>
                        {s.patient.name || 'Unnamed patient'}
                      </Link>
                      <div className="muted small">
                        {ageSex(s.patient.age_years, s.patient.sex) && `${ageSex(s.patient.age_years, s.patient.sex)} · `}<span className="mono">{s.code}</span>
                        {s.duration_s ? ` · ${fmtDuration(s.duration_s)}` : ''}
                      </div>
                      {s.indication && <div className="muted small clamp-1">{s.indication}</div>}
                    </td>
                    <td data-label="Clinic">
                      {s.clinic.name}
                      {s.clinic.city && <div className="muted small">{s.clinic.city}</div>}
                    </td>
                    <td data-label={tab === 'signed' ? 'Signed' : 'Waiting'}>
                      {tab === 'signed' ? timeAgo(s.signed_at, now) : timeAgo(s.created_at, now)}
                      {tab === 'signed' && s.turnaround_h != null && <div className="muted small">TAT {fmtHours(s.turnaround_h)}</div>}
                    </td>
                    <td data-label="QC"><QcChip grade={s.qc_grade} /></td>
                    <td data-label="AI flags">
                      {s.ai_events == null ? (
                        <span className="muted small">No AI read</span>
                      ) : s.ai_events > 0 ? (
                        <Chip tone="urgent" icon="flag">{s.ai_events} flagged</Chip>
                      ) : (
                        <span className="muted small">None</span>
                      )}
                    </td>
                    <td data-label="Status">
                      <StatusChip status={s.status} />
                      {s.assigned_to && s.status === 'in_review' && (
                        <div className={`small ${lockedByOther ? 'text-warning' : 'muted'}`}>
                          {s.assigned_to.id === user.id ? 'You' : s.assigned_to.name}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
