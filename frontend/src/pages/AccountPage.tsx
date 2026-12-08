import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { errorMessage, patch, post } from '../api';
import { useAuth, useUser } from '../auth';
import { Icon } from '../components/Icon';
import { PasswordInput, PasswordStrength, usePasswordCheck } from '../components/forms';
import { Callout, Chip, Field, PageHeader, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { ROLE_LABEL } from '../format';
import type { User } from '../types';

export function AccountPage() {
  const user = useUser();
  const { logout } = useAuth();
  const toast = useToast();
  const [params] = useSearchParams();
  const [editing, setEditing] = useState(() => params.get('edit') === 'profile');
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const { problems, checking } = usePasswordCheck(pw, user.email);
  const mismatch = pw2.length > 0 && pw !== pw2;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (pw !== pw2) return setErr('The two new passwords do not match.');
    setBusy(true);
    try {
      await post('/api/auth/password', { current_password: cur, new_password: pw });
      setCur('');
      setPw('');
      setPw2('');
      toast.success('Password changed. You have been signed out on your other devices.');
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="container narrow">
      <PageHeader title="My account" />
      <section className="card" id="profile">
        <div className="row between wrap gap">
          <h2>Profile</h2>
          {!editing && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>
              <Icon name="pen" size={16} /> Edit
            </button>
          )}
        </div>
        {user.role === 'neurologist' && !user.registration_no && !editing && (
          <Callout tone="warning" icon="alert" title="Registration number missing">
            You need a medical council registration number on your profile before you can sign reports.{' '}
            <button type="button" className="btn btn-link btn-inline" onClick={() => setEditing(true)}>Add it now</button>
          </Callout>
        )}
        {editing ? (
          <ProfileForm user={user} onDone={(saved) => {
            setEditing(false);
            if (saved) toast.success('Profile updated.');
          }} />
        ) : (
          <>
            <dl className="kv kv-wide">
              <dt>Name</dt><dd>{user.name}</dd>
              <dt>Email</dt><dd>{user.email}</dd>
              <dt>Role</dt><dd>{ROLE_LABEL[user.role]}</dd>
              {user.clinic_name && (<><dt>Clinic</dt><dd>{user.clinic_name}</dd></>)}
              {user.role === 'neurologist' && (
                <>
                  <dt>Registration no.</dt><dd>{user.registration_no || <span className="text-danger">Missing — needed to sign reports</span>}</dd>
                  <dt>Qualification</dt><dd>{user.qualification || '—'}</dd>
                </>
              )}
              {user.role !== 'neurologist' && user.qualification && (<><dt>{user.role === 'admin' ? 'Organisation' : 'Qualification'}</dt><dd>{user.qualification}</dd></>)}
            </dl>
            <p className="fine">Your email and role can only be changed by your NeuroRead administrator.</p>
          </>
        )}
      </section>

      <section className="card">
        <div className="row between wrap gap">
          <div>
            <h2>Two-step verification</h2>
            <p className="muted">
              {user.totp_enabled
                ? 'On. You enter a code from your authenticator app when signing in.'
                : user.mfa_required
                  ? 'Required for your role but not yet set up.'
                  : 'Off. Turn it on to protect patient data even if your password is stolen.'}
            </p>
          </div>
          {user.totp_enabled ? (
            <Chip tone="success" icon="shieldCheck">On</Chip>
          ) : (
            <Link to="/security/2fa" className="btn btn-primary">
              <Icon name="shieldCheck" /> Set up now
            </Link>
          )}
        </div>
      </section>

      <section className="card">
        <h2>Change password</h2>
        {err && <Callout tone="danger">{err}</Callout>}
        <form onSubmit={submit} className="stack narrow-form" noValidate>
          <input type="email" value={user.email} autoComplete="username" readOnly hidden />
          <Field label="Current password" htmlFor="a-cur" required>
            <PasswordInput id="a-cur" value={cur} onChange={setCur} autoComplete="current-password" required />
          </Field>
          <Field label="New password" htmlFor="a-new" required>
            <PasswordInput id="a-new" value={pw} onChange={setPw} autoComplete="new-password" required describedBy="a-new-strength" />
            <PasswordStrength id="a-new-strength" password={pw} problems={problems} checking={checking} />
          </Field>
          <Field label="Confirm new password" htmlFor="a-new2" required error={mismatch ? 'Passwords do not match.' : null}>
            <PasswordInput id="a-new2" value={pw2} onChange={setPw2} autoComplete="new-password" required invalid={mismatch} />
          </Field>
          <div>
            <button type="submit" className="btn btn-primary" disabled={busy || !cur || !pw || mismatch || (problems !== null && problems.length > 0)}>
              {busy ? <Spinner size="sm" label="Saving" /> : null}
              Change password
            </button>
          </div>
        </form>
      </section>

      <section className="card">
        <div className="row between wrap gap">
          <div>
            <h2>Sign out</h2>
            <p className="muted">Always sign out on shared clinic computers.</p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => void logout('manual')}>
            <Icon name="logout" /> Sign out
          </button>
        </div>
      </section>
    </div>
  );
}

function ProfileForm({ user, onDone }: { user: User; onDone: (saved: boolean) => void }) {
  const { setUser } = useAuth();
  const isNeuro = user.role === 'neurologist';
  const [name, setName] = useState(user.name ?? '');
  const [qual, setQual] = useState(user.qualification ?? '');
  const [reg, setReg] = useState(user.registration_no ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const nameBad = name.trim().length < 2;
  const regBad = isNeuro && !reg.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (nameBad) return setErr('Please enter your full name.');
    if (regBad) return setErr('Neurologists must have a medical council registration number.');
    setBusy(true);
    try {
      const body: Record<string, string> = { name: name.trim(), qualification: qual.trim() };
      if (isNeuro || user.registration_no) body.registration_no = reg.trim();
      const r = await patch<{ user: User }>('/api/auth/me', body);
      setUser(r.user);
      onDone(true);
    } catch (e2) {
      setErr(errorMessage(e2));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="stack narrow-form" noValidate>
      {err && <Callout tone="danger">{err}</Callout>}
      <Field label="Full name" htmlFor="p-name" required hint={isNeuro ? 'As it should appear on signed reports, e.g. Dr. Priya Sharma' : undefined} error={nameBad && name.length > 0 ? 'At least 2 characters.' : null}>
        <input id="p-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={200} autoFocus />
      </Field>
      {isNeuro && (
        <Field label="Medical council registration no." htmlFor="p-reg" required hint="Printed on every report you sign, e.g. MMC-2011/04/1234">
          <input id="p-reg" className="input" value={reg} onChange={(e) => setReg(e.target.value)} required maxLength={80} />
        </Field>
      )}
      <Field label={user.role === 'admin' ? 'Organisation' : 'Qualification'} htmlFor="p-qual" optional hint={isNeuro ? 'e.g. MD, DM (Neurology)' : undefined}>
        <input id="p-qual" className="input" value={qual} onChange={(e) => setQual(e.target.value)} maxLength={120} />
      </Field>
      <div className="row gap">
        <button type="submit" className="btn btn-primary" disabled={busy || nameBad || regBad}>
          {busy ? <Spinner size="sm" label="Saving" /> : null}
          Save profile
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => onDone(false)} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}
