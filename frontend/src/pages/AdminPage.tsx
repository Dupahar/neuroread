import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { del, errorMessage, get, patch, post, put } from '../api';
import { useUser } from '../auth';
import { Icon } from '../components/Icon';
import {
  Callout, Chip, ConfirmDialog, CopyButton, EmptyState, ErrorPanel, Field, Modal, PageHeader, SkeletonRows, Spinner, Tabs,
} from '../components/ui';
import { useToast } from '../components/Toast';
import { fmtDateTime, humanizeKey, ROLE_LABEL, timeAgo } from '../format';
import { useApi, useDocumentTitle } from '../hooks';
import type { AdminUser, AuditEvent, Clinic, Invite, InviteCreated, ModelInfo, Role } from '../types';

export function AdminPage() {
  const user = useUser();
  const loc = useLocation();
  const isAdmin = user.role === 'admin';
  useDocumentTitle(isAdmin ? 'Admin' : 'Team');
  const tabs = isAdmin
    ? [
        { id: 'clinics', label: 'Clinics', to: '/admin/clinics' },
        { id: 'users', label: 'Users', to: '/admin/users' },
        { id: 'invites', label: 'Invites', to: '/admin/invites' },
        { id: 'audit', label: 'Audit log', to: '/admin/audit' },
        { id: 'model', label: 'AI model', to: '/admin/model' },
      ]
    : [
        { id: 'users', label: 'Team members', to: '/admin/users' },
        { id: 'invites', label: 'Invites', to: '/admin/invites' },
        { id: 'clinics', label: 'Clinic', to: '/admin/clinics' },
      ];
  const active = loc.pathname.split('/')[2] || (isAdmin ? 'clinics' : 'users');
  return (
    <div className="container">
      <PageHeader
        title={isAdmin ? 'Administration' : 'Team'}
        subtitle={isAdmin ? 'Clinics, people, security and the AI model' : `People at ${user.clinic_name ?? 'your clinic'}`}
      />
      <Tabs label="Administration sections" tabs={tabs} active={active} />
      <div className="tab-panel">
        <Routes>
          <Route index element={<Navigate to={isAdmin ? '/admin/clinics' : '/admin/users'} replace />} />
          <Route path="clinics" element={<ClinicsTab />} />
          <Route path="users" element={<UsersTab />} />
          <Route path="invites" element={<InvitesTab />} />
          {isAdmin && <Route path="audit" element={<AuditTab />} />}
          {isAdmin && <Route path="model" element={<ModelTab />} />}
          <Route path="*" element={<Navigate to={isAdmin ? '/admin/clinics' : '/admin/users'} replace />} />
        </Routes>
      </div>
    </div>
  );
}

// ====================================================================================== clinics
function ClinicsTab() {
  const user = useUser();
  const isAdmin = user.role === 'admin';
  const { data, error, loading, reload } = useApi<Clinic[]>('/api/admin/clinics');
  const [editing, setEditing] = useState<Clinic | 'new' | null>(null);

  return (
    <div className="card card-flush">
      <div className="list-toolbar">
        <h2 className="m0">{isAdmin ? 'Clinics' : 'Your clinic'}</h2>
        {isAdmin && (
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            <Icon name="plus" /> Add clinic
          </button>
        )}
      </div>
      {loading && !data ? (
        <SkeletonRows rows={4} />
      ) : error ? (
        <div className="pad"><ErrorPanel message={error} onRetry={() => void reload()} /></div>
      ) : !data?.length ? (
        <EmptyState
          icon="building"
          title="No clinics yet"
          action={isAdmin && <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}><Icon name="plus" /> Add the first clinic</button>}
        >
          Add each clinic or hospital that records EEGs. Then invite its technicians from the Invites tab.
        </EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Location</th>
              <th scope="col">Phone</th>
              <th scope="col" className="num">Users</th>
              <th scope="col">Status</th>
              {isAdmin && <th scope="col"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id}>
                <td data-label="Name"><b>{c.name}</b></td>
                <td data-label="Location">{[c.city, c.state].filter(Boolean).join(', ') || '—'}</td>
                <td data-label="Phone">{c.phone || '—'}</td>
                <td data-label="Users" className="num">{c.users}</td>
                <td data-label="Status">{c.active ? <Chip tone="success">Active</Chip> : <Chip tone="neutral">Inactive</Chip>}</td>
                {isAdmin && (
                  <td className="cell-actions">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}>
                      <Icon name="pen" size={16} /> Edit
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <ClinicModal
          clinic={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload({ silent: true });
          }}
        />
      )}
    </div>
  );
}

function ClinicModal({ clinic, onClose, onSaved }: { clinic: Clinic | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: clinic?.name ?? '', city: clinic?.city ?? '', state: clinic?.state ?? '', phone: clinic?.phone ?? '', active: clinic?.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const body = { name: f.name.trim(), city: f.city.trim() || null, state: f.state.trim() || null, phone: f.phone.trim() || null, active: f.active };
    try {
      if (clinic) await put(`/api/admin/clinics/${clinic.id}`, body);
      else await post('/api/admin/clinics', body);
      toast.success(clinic ? 'Clinic updated.' : `Clinic “${body.name}” added. Next: invite its technicians.`);
      onSaved();
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={clinic ? `Edit ${clinic.name}` : 'Add a clinic'}
      onClose={onClose}
      dismissable={!busy}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="clinic-form" className="btn btn-primary" disabled={busy || f.name.trim().length < 2}>
            {busy ? <Spinner size="sm" label="Saving" /> : null} {clinic ? 'Save changes' : 'Add clinic'}
          </button>
        </>
      }
    >
      <form id="clinic-form" onSubmit={submit} className="stack">
        {err && <Callout tone="danger">{err}</Callout>}
        <Field label="Clinic name" htmlFor="c-name" required>
          <input id="c-name" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={200} data-autofocus />
        </Field>
        <div className="form-grid">
          <Field label="City" htmlFor="c-city" optional>
            <input id="c-city" className="input" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} maxLength={100} />
          </Field>
          <Field label="State" htmlFor="c-state" optional>
            <input id="c-state" className="input" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} maxLength={100} />
          </Field>
        </div>
        <Field label="Phone" htmlFor="c-phone" optional>
          <input id="c-phone" className="input" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={40} />
        </Field>
        {clinic && (
          <label className="check">
            <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
            <span>Active (inactive clinics are hidden from upload choices)</span>
          </label>
        )}
      </form>
    </Modal>
  );
}

// ====================================================================================== users
function UsersTab() {
  const me = useUser();
  const toast = useToast();
  const { data, error, loading, reload } = useApi<AdminUser[]>('/api/admin/users');
  const [q, setQ] = useState('');
  const [confirm, setConfirm] = useState<{ u: AdminUser; action: 'deactivate' | 'reactivate' | 'unlock' | 'reset_mfa' | 'reset_link' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetLink, setResetLink] = useState<{ u: AdminUser; link: string; expires_at: string; note: string } | null>(null);

  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return (data ?? []).filter((u) => !ql || u.name.toLowerCase().includes(ql) || u.email.toLowerCase().includes(ql) || (u.clinic_name ?? '').toLowerCase().includes(ql));
  }, [data, q]);

  const run = async () => {
    if (!confirm) return;
    const { u, action } = confirm;
    if (action === 'reset_link') {
      setBusy(true);
      try {
        const r = await post<{ link: string; expires_at: string; note: string }>(`/api/admin/users/${u.id}/reset-link`, {});
        setConfirm(null);
        setResetLink({ u, ...r });
      } catch (e) {
        toast.error(errorMessage(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    const body = action === 'deactivate' ? { is_active: false } : action === 'reactivate' ? { is_active: true } : action === 'unlock' ? { unlock: true } : { reset_mfa: true };
    setBusy(true);
    try {
      await patch(`/api/admin/users/${u.id}`, body);
      toast.success(
        action === 'deactivate' ? `${u.name} can no longer sign in.` : action === 'reactivate' ? `${u.name} can sign in again.` : action === 'unlock' ? `${u.name}'s account is unlocked.` : `Two-step verification reset for ${u.name}. They will set it up again at next sign-in.`,
      );
      setConfirm(null);
      void reload({ silent: true });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const texts: Record<string, { title: string; msg: string; label: string; danger?: boolean }> = {
    deactivate: { title: 'Deactivate account?', msg: 'They are signed out everywhere and cannot sign in until reactivated. Their past work stays in the record.', label: 'Deactivate', danger: true },
    reactivate: { title: 'Reactivate account?', msg: 'They will be able to sign in again with their existing password.', label: 'Reactivate' },
    unlock: { title: 'Unlock account?', msg: 'The account was locked after repeated wrong passwords. Unlock only if you are sure it was them.', label: 'Unlock' },
    reset_link: { title: 'Create a password reset link?', msg: 'Use this when someone forgot their password. Confirm their identity first (e.g. by phone call). Any earlier reset link for them stops working; their current password keeps working until they use the new link.', label: 'Create link' },
    reset_mfa: { title: 'Reset two-step verification?', msg: 'Use this when someone lost or changed their phone. Confirm their identity first (e.g. by phone call). They will have to set up two-step verification again.', label: 'Reset', danger: true },
  };

  return (
    <div className="card card-flush">
      <div className="list-toolbar">
        <h2 className="m0">{me.role === 'admin' ? 'All users' : 'Team members'}</h2>
        <div className="search">
          <Icon name="search" size={18} />
          <label htmlFor="u-search" className="sr-only">Search users</label>
          <input id="u-search" className="input" type="search" placeholder="Search name, email or clinic" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {loading && !data ? (
        <SkeletonRows rows={5} />
      ) : error ? (
        <div className="pad"><ErrorPanel message={error} onRetry={() => void reload()} /></div>
      ) : !rows.length ? (
        <EmptyState icon="users" title={q ? 'No matching users' : 'No users yet'}>
          {q ? 'Try a different search.' : 'Invite people from the Invites tab.'}
        </EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Role</th>
              <th scope="col">Clinic</th>
              <th scope="col">2FA</th>
              <th scope="col">Last sign-in</th>
              <th scope="col">Status</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id} className={u.is_active ? '' : 'row-muted'}>
                <td data-label="Name">
                  <b>{u.name}</b>{u.id === me.id && <span className="muted small"> (you)</span>}
                  <div className="muted small">{u.email}</div>
                  {u.registration_no && <div className="muted small">Reg. {u.registration_no}</div>}
                </td>
                <td data-label="Role">{ROLE_LABEL[u.role]}</td>
                <td data-label="Clinic">{u.clinic_name || '—'}</td>
                <td data-label="2FA">
                  {u.totp_enabled ? <Chip tone="success" icon="shieldCheck">On</Chip> : u.mfa_required ? <Chip tone="warning">Pending</Chip> : <Chip tone="neutral">Off</Chip>}
                </td>
                <td data-label="Last sign-in"><span title={fmtDateTime(u.last_login_at)}>{u.last_login_at ? timeAgo(u.last_login_at) : 'Never'}</span></td>
                <td data-label="Status">
                  {!u.is_active ? <Chip tone="neutral">Deactivated</Chip> : u.locked ? <Chip tone="danger" icon="lock">Locked</Chip> : <Chip tone="success">Active</Chip>}
                </td>
                <td className="cell-actions">
                  <div className="row gap-sm wrap end">
                    {u.locked && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm({ u, action: 'unlock' })}>
                        <Icon name="unlock" size={16} /> Unlock
                      </button>
                    )}
                    {u.is_active && u.id !== me.id && (me.role === 'admin' || u.role !== 'admin') && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm({ u, action: 'reset_link' })}>
                        <Icon name="lock" size={16} /> Reset password link
                      </button>
                    )}
                    {me.role === 'admin' && u.totp_enabled && u.id !== me.id && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm({ u, action: 'reset_mfa' })}>
                        Reset 2FA
                      </button>
                    )}
                    {u.id !== me.id &&
                      (u.is_active ? (
                        <button type="button" className="btn btn-ghost btn-sm text-danger" onClick={() => setConfirm({ u, action: 'deactivate' })}>
                          Deactivate
                        </button>
                      ) : (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm({ u, action: 'reactivate' })}>
                          Reactivate
                        </button>
                      ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {confirm && (
        <ConfirmDialog
          title={texts[confirm.action].title}
          message={<><p><b>{confirm.u.name}</b> ({confirm.u.email})</p><p>{texts[confirm.action].msg}</p></>}
          confirmLabel={texts[confirm.action].label}
          danger={texts[confirm.action].danger}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void run()}
        />
      )}
      {resetLink && (
        <Modal
          title="Password reset link"
          onClose={() => setResetLink(null)}
          footer={<button type="button" className="btn btn-primary" onClick={() => setResetLink(null)} data-autofocus>Done</button>}
        >
          <p>Send this link to <b>{resetLink.u.name}</b> ({resetLink.u.email}):</p>
          <div className="link-box">
            <code className="break">{resetLink.link}</code>
            <CopyButton text={resetLink.link} label="Copy link" className="btn btn-primary btn-sm" />
          </div>
          <Callout tone="warning" icon="lock" title="Share it privately">
            <ul className="tight">
              {resetLink.note && <li>{resetLink.note}</li>}
              <li>Expires on <b>{fmtDateTime(resetLink.expires_at)}</b>.</li>
              <li>Send it directly to the person — not in a group. This link is shown only now; if it is lost, create a new one.</li>
            </ul>
          </Callout>
        </Modal>
      )}
    </div>
  );
}

// ====================================================================================== invites
function InvitesTab() {
  const me = useUser();
  const isAdmin = me.role === 'admin';
  const toast = useToast();
  const { data, error, loading, reload } = useApi<Invite[]>('/api/admin/invites');
  const clinics = useApi<Clinic[]>('/api/admin/clinics');
  const [open, setOpen] = useState(false);
  const [revoke, setRevoke] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const clinicName = (id: number | null) => (id ? clinics.data?.find((c) => c.id === id)?.name ?? `Clinic #${id}` : '—');

  const doRevoke = async () => {
    if (!revoke) return;
    setBusy(true);
    try {
      await del(`/api/admin/invites/${revoke.id}`);
      toast.success(`Invitation for ${revoke.email} revoked. The link no longer works.`);
      setRevoke(null);
      void reload({ silent: true });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const pending = (data ?? []).filter((i) => !i.expired);
  const expired = (data ?? []).filter((i) => i.expired);

  return (
    <div className="card card-flush">
      <div className="list-toolbar">
        <h2 className="m0">Invitations</h2>
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
          <Icon name="mail" /> Invite someone
        </button>
      </div>
      {loading && !data ? (
        <SkeletonRows rows={3} />
      ) : error ? (
        <div className="pad"><ErrorPanel message={error} onRetry={() => void reload()} /></div>
      ) : !pending.length && !expired.length ? (
        <EmptyState icon="mail" title="No pending invitations" action={<button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="mail" /> Invite someone</button>}>
          {isAdmin
            ? 'Invite neurologists to report, and technicians or clinic admins for each clinic. Each person gets a private one-time link.'
            : 'Invite technicians and clinic admins for your clinic. Each person gets a private one-time link.'}
        </EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Role</th>
              <th scope="col">Clinic</th>
              <th scope="col">Expires</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {[...pending, ...expired].map((i) => (
              <tr key={i.id} className={i.expired ? 'row-muted' : ''}>
                <td data-label="Email">{i.email}</td>
                <td data-label="Role">{ROLE_LABEL[i.role]}</td>
                <td data-label="Clinic">{clinicName(i.clinic_id)}</td>
                <td data-label="Expires">{i.expired ? <Chip tone="neutral">Expired / revoked</Chip> : fmtDateTime(i.expires_at)}</td>
                <td className="cell-actions">
                  {!i.expired && (
                    <button type="button" className="btn btn-ghost btn-sm text-danger" onClick={() => setRevoke(i)}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="list-foot muted small">For security, invitation links are shown only once, right after you create them. Lost a link? Revoke it and send a new invite.</p>
      {open && <InviteModal clinics={clinics.data ?? []} onClose={() => setOpen(false)} onCreated={() => void reload({ silent: true })} />}
      {revoke && (
        <ConfirmDialog
          title="Revoke invitation?"
          message={<p>The link sent to <b>{revoke.email}</b> will stop working immediately.</p>}
          confirmLabel="Revoke"
          danger
          busy={busy}
          onCancel={() => setRevoke(null)}
          onConfirm={() => void doRevoke()}
        />
      )}
    </div>
  );
}

function InviteModal({ clinics, onClose, onCreated }: { clinics: Clinic[]; onClose: () => void; onCreated: () => void }) {
  const me = useUser();
  const isAdmin = me.role === 'admin';
  const roles: Role[] = isAdmin ? ['technician', 'clinic_admin', 'neurologist', 'admin'] : ['technician', 'clinic_admin'];
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('technician');
  const [clinicId, setClinicId] = useState<string>(isAdmin ? '' : String(me.clinic_id ?? ''));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [created, setCreated] = useState<InviteCreated | null>(null);
  const needsClinic = role === 'technician' || role === 'clinic_admin';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (needsClinic && isAdmin && !clinicId) return setErr('Choose the clinic this person belongs to.');
    setBusy(true);
    try {
      const r = await post<InviteCreated>('/api/admin/invites', {
        email: email.trim(), name: name.trim() || null, role, clinic_id: needsClinic && clinicId ? Number(clinicId) : null,
      });
      setCreated(r);
      onCreated();
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <Modal title="Invitation created" onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>Done</button>}>
        <p>Send this link to <b>{email}</b>:</p>
        <div className="link-box">
          <code className="break">{created.link}</code>
          <CopyButton text={created.link} label="Copy link" className="btn btn-primary btn-sm" />
        </div>
        <Callout tone="warning" icon="lock" title="Share it privately">
          <ul className="tight">
            <li>Works <b>once</b> and expires on <b>{fmtDateTime(created.expires_at)}</b> (7 days).</li>
            <li>Send it directly to the person (e.g. personal WhatsApp or email) — not in a group.</li>
            <li>This link is shown only now. If it is lost, revoke the invite and create a new one.</li>
          </ul>
        </Callout>
      </Modal>
    );
  }

  return (
    <Modal
      title="Invite someone"
      onClose={onClose}
      dismissable={!busy}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="invite-form" className="btn btn-primary" disabled={busy || !email.trim()}>
            {busy ? <Spinner size="sm" label="Creating" /> : null} Create invitation link
          </button>
        </>
      }
    >
      <form id="invite-form" onSubmit={submit} className="stack">
        {err && <Callout tone="danger">{err}</Callout>}
        <Field label="Email" htmlFor="inv-email" required>
          <input id="inv-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} data-autofocus autoComplete="off" />
        </Field>
        <Field label="Name" htmlFor="inv-name" optional hint="Pre-fills their sign-up form">
          <input id="inv-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="off" />
        </Field>
        <fieldset className="field">
          <legend className="field-label">Role</legend>
          <div className="role-picks">
            {roles.map((r) => (
              <label key={r} className={`role-pick${role === r ? ' on' : ''}`}>
                <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} />
                <span className="rp-title">{ROLE_LABEL[r]}</span>
                <span className="rp-desc muted small">
                  {r === 'technician' && 'Uploads EEGs and downloads reports for one clinic'}
                  {r === 'clinic_admin' && 'Like a technician, and manages the clinic team'}
                  {r === 'neurologist' && 'Reads EEGs and signs reports for all clinics'}
                  {r === 'admin' && 'Full access: clinics, users, audit log'}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {needsClinic && isAdmin && (
          <Field label="Clinic" htmlFor="inv-clinic" required>
            <select id="inv-clinic" className="input" value={clinicId} onChange={(e) => setClinicId(e.target.value)}>
              <option value="">Choose a clinic…</option>
              {clinics.filter((c) => c.active).map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.city ? ` — ${c.city}` : ''}</option>
              ))}
            </select>
            {!clinics.length && <div className="field-hint">No clinics yet — add one in the Clinics tab first.</div>}
          </Field>
        )}
        {(role === 'neurologist' || role === 'admin') && (
          <p className="muted small">They will be asked to set up two-step verification on first sign-in{role === 'neurologist' ? ', and to enter their medical council registration number' : ''}.</p>
        )}
      </form>
    </Modal>
  );
}

// ====================================================================================== audit
function AuditTab() {
  const toast = useToast();
  const [action, setAction] = useState('');
  const [rows, setRows] = useState<AuditEvent[] | null>(null);
  const [more, setMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [verify, setVerify] = useState<{ ok: boolean; checked: number; broken_at?: number } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const path = `/api/admin/audit?limit=100${action ? `&action=${encodeURIComponent(action)}` : ''}`;
  const first = useApi<AuditEvent[]>(path);
  const shown = rows ?? first.data ?? [];

  const loadMore = async () => {
    const last = shown[shown.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const next = await get<AuditEvent[]>(`${path}&before_id=${last.id}`);
      setRows([...shown, ...next]);
      if (next.length < 100) setMore(false);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const runVerify = async () => {
    setVerifying(true);
    setVerify(null);
    try {
      setVerify(await get('/api/admin/audit/verify'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setVerifying(false);
    }
  };

  const FILTERS = [
    ['', 'All events'], ['auth.', 'Sign-ins & security'], ['study.', 'Studies'], ['report.', 'Reports'], ['user.', 'Users'], ['invite.', 'Invites'], ['clinic.', 'Clinics'],
  ];

  return (
    <>
      <div className="card">
        <div className="row between wrap gap">
          <div>
            <h2>Integrity check</h2>
            <p className="muted">Each audit entry is chained to the previous one with a cryptographic hash, so any edit or deletion is detectable.</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void runVerify()} disabled={verifying}>
            {verifying ? <Spinner size="sm" label="Verifying" /> : <Icon name="shieldCheck" />} Verify integrity
          </button>
        </div>
        {verify && (
          verify.ok ? (
            <Callout tone="success" title="Audit log intact">All {verify.checked.toLocaleString()} entries verified. No tampering detected.</Callout>
          ) : (
            <Callout tone="danger" title="Audit log integrity problem">
              The chain is broken at entry #{verify.broken_at} (after {verify.checked} valid entries). Someone may have modified the database directly.
              Preserve the server and contact your security officer.
            </Callout>
          )
        )}
      </div>
      <div className="card card-flush">
        <div className="list-toolbar">
          <h2 className="m0">Audit log</h2>
          <label className="tb-field">
            <span>Show</span>
            <select
              className="input input-sm"
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setRows(null);
                setMore(true);
              }}
            >
              {FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
        </div>
        {first.loading && !first.data ? (
          <SkeletonRows rows={8} />
        ) : first.error ? (
          <div className="pad"><ErrorPanel message={first.error} onRetry={() => void first.reload()} /></div>
        ) : !shown.length ? (
          <EmptyState icon="list" title="No events">Nothing recorded for this filter yet.</EmptyState>
        ) : (
          <>
            <div className="table-scroll">
              <table className="table table-compact">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">Action</th>
                    <th scope="col">Object</th>
                    <th scope="col">Details</th>
                    <th scope="col">IP</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => (
                    <tr key={e.id}>
                      <td data-label="When" className="nowrap">{fmtDateTime(e.ts)}</td>
                      <td data-label="Who">{e.user}{e.user_email && <div className="muted small">{e.user_email}</div>}</td>
                      <td data-label="Action"><span className={`audit-action audit-${e.action.split('.')[0]}`}>{e.action}</span></td>
                      <td data-label="Object" className="mono small">{e.object_type ? `${e.object_type} ${e.object_id ?? ''}` : '—'}</td>
                      <td data-label="Details" className="small">{e.details ? <AuditDetails d={e.details} /> : '—'}</td>
                      <td data-label="IP" className="mono small">{e.ip || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {more && shown.length >= 100 && (
              <div className="pad center">
                <button type="button" className="btn btn-secondary" onClick={() => void loadMore()} disabled={loadingMore}>
                  {loadingMore ? <Spinner size="sm" label="Loading" /> : null} Load older events
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

function AuditDetails({ d }: { d: Record<string, unknown> }) {
  return (
    <span className="audit-details">
      {Object.entries(d).map(([k, v]) => (
        <span key={k}>
          <span className="muted">{humanizeKey(k)}:</span> {typeof v === 'object' ? JSON.stringify(v) : String(v)}
        </span>
      ))}
    </span>
  );
}

// ====================================================================================== model card
function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function pick(o: unknown, path: string[]): unknown {
  let cur: unknown = o;
  for (const k of path) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

function ModelTab() {
  const { data, error, loading, reload } = useApi<ModelInfo>('/api/model');
  if (loading && !data) return <div className="card"><SkeletonRows rows={4} /></div>;
  if (error || !data) return <ErrorPanel message={error ?? 'Could not load model information.'} onRetry={() => void reload()} />;
  if (!data.available) {
    return (
      <div className="card">
        <EmptyState icon="cpu" title="AI first read is not active">
          <p>{data.reason || 'No trained model is installed.'}</p>
          <p>NeuroRead works normally without it: every study goes to the neurologist queue with priority “Review” for a full manual read.</p>
        </EmptyState>
      </div>
    );
  }
  const auroc = num(pick(data, ['metrics', 'test', 'auroc']));
  const sens = num(pick(data, ['metrics', 'test', 'operating_point', 'event_sensitivity']));
  const fa = num(pick(data, ['metrics', 'test', 'operating_point', 'fa_per_hour']));
  const thresholds = (data.thresholds ?? null) as Record<string, unknown> | null;
  const intended = data.intended_use;
  return (
    <div className="stack-lg">
      <div className="card">
        <div className="row between wrap gap">
          <div>
            <h2>{String(data.name ?? 'Seizure detection model')}{data.version ? <span className="muted"> v{String(data.version)}</span> : null}</h2>
            <p className="muted">{data.backbone ? `Backbone: ${String(data.backbone)}` : ''}{data.device ? ` · Running on ${String(data.device)}` : ''}{data.created ? ` · Built ${fmtDateTime(String(data.created))}` : ''}</p>
          </div>
          <Chip tone="success" icon="check">Active</Chip>
        </div>
        <div className="metric-grid">
          <Metric label="Test AUROC" value={auroc != null ? auroc.toFixed(3) : '—'} hint="Discrimination on held-out patients (1.0 = perfect)" />
          <Metric label="Event sensitivity" value={sens != null ? `${(sens * 100).toFixed(1)}%` : '—'} hint="Share of seizures flagged at the operating threshold" />
          <Metric label="False alarms / hour" value={fa != null ? fa.toFixed(2) : '—'} hint="Flags without a seizure, per hour of EEG" />
        </div>
      </div>
      {intended != null && (
        <div className="card">
          <h2>Intended use</h2>
          <div className="prewrap">{typeof intended === 'string' ? intended : <KeyValues obj={intended} />}</div>
        </div>
      )}
      <div className="two-col">
        {thresholds && (
          <div className="card">
            <h2>Decision thresholds</h2>
            <KeyValues obj={thresholds} />
          </div>
        )}
        {data.metrics != null && (
          <div className="card">
            <h2>All reported metrics</h2>
            <KeyValues obj={data.metrics} />
          </div>
        )}
      </div>
      {data.training != null && (
        <div className="card">
          <h2>Training</h2>
          <KeyValues obj={data.training} />
        </div>
      )}
      {data.weights_sha256 != null && <p className="muted small">Weights SHA-256: <span className="mono break">{String(data.weights_sha256)}</span> (verified at load)</p>}
      <Callout tone="info" icon="shield">AI output is decision support only. A neurologist reviews and signs every study.</Callout>
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="metric">
      <div className="metric-value">{value}</div>
      <div className="metric-label">{label}</div>
      <div className="muted small">{hint}</div>
    </div>
  );
}

function KeyValues({ obj, depth = 0 }: { obj: unknown; depth?: number }): ReactNode {
  if (obj == null) return <span className="muted">—</span>;
  if (typeof obj !== 'object') return <span>{typeof obj === 'number' ? (Number.isInteger(obj) ? obj : obj.toFixed(4)) : String(obj)}</span>;
  if (Array.isArray(obj)) {
    if (obj.every((x) => typeof x !== 'object')) return <span>{obj.join(', ')}</span>;
    return <ul className="tight">{obj.map((x, i) => <li key={i}><KeyValues obj={x} depth={depth + 1} /></li>)}</ul>;
  }
  if (depth > 3) return <span className="mono small">{JSON.stringify(obj)}</span>;
  return (
    <dl className="kv kv-nested">
      {Object.entries(obj as Record<string, unknown>).map(([k, v]) => (
        <div key={k} className="kv-pair">
          <dt>{humanizeKey(k)}</dt>
          <dd><KeyValues obj={v} depth={depth + 1} /></dd>
        </div>
      ))}
    </dl>
  );
}
