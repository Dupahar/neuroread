import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, errorMessage, get, post } from '../api';
import { homeFor, takeNext, useAuth } from '../auth';
import { Icon } from '../components/Icon';
import { PublicShell } from '../components/Layout';
import { CodeInput, PasswordInput, PasswordStrength, usePasswordCheck } from '../components/forms';
import { Callout, CopyButton, Field, PageLoader, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { ROLE_LABEL } from '../format';
import type { InviteInfo, LoginResponse, User } from '../types';

function useAfterSignIn() {
  const navigate = useNavigate();
  return useCallback(
    (u: User, setupMfa: boolean) => {
      if (setupMfa || (u.mfa_required && !u.totp_enabled)) {
        navigate('/security/2fa', { replace: true, state: { onboarding: true } });
        return;
      }
      navigate(takeNext() || homeFor(u.role), { replace: true });
    },
    [navigate],
  );
}

// ================================================================== first-run setup
export function SetupPage() {
  const { setUser, status } = useAuth();
  const after = useAfterSignIn();
  const [needs, setNeeds] = useState<boolean | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [name, setName] = useState('');
  const [org, setOrg] = useState('');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const { problems, checking } = usePasswordCheck(pw, email);

  useEffect(() => {
    get<{ needs_setup: boolean }>('/api/auth/setup')
      .then((r) => setNeeds(r.needs_setup))
      .catch((e) => setLoadErr(errorMessage(e)));
  }, []);

  if (loadErr) {
    return (
      <PublicShell>
        <div className="card auth-card">
          <Callout tone="danger" title="Cannot reach NeuroRead">{loadErr}</Callout>
        </div>
      </PublicShell>
    );
  }
  if (needs === null || status === 'loading') return <PageLoader />;
  if (!needs) return <Navigate to="/login" replace />;

  const mismatch = pw2.length > 0 && pw !== pw2;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (pw !== pw2) {
      setErr('The two passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const r = await post<{ user: User; setup_mfa: boolean }>('/api/auth/setup', { name, organisation: org, email, password: pw }, { noAuthRedirect: true });
      setUser(r.user);
      after(r.user, true);
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PublicShell wide>
      <div className="card auth-card auth-card-wide">
        <div className="setup-grid">
          <div className="setup-intro">
            <h1>Welcome to NeuroRead</h1>
            <p>Let's set up your secure tele-EEG service. This takes about two minutes.</p>
            <ol className="steps-list">
              <li><b>Create the administrator account</b> — you, right now.</li>
              <li><b>Turn on two-step verification</b> with an authenticator app on your phone.</li>
              <li><b>Add clinics and invite people</b> — technicians, clinic admins and neurologists.</li>
            </ol>
            <Callout tone="info">
              This page only works on the server computer itself, and only once. After this, everyone else joins by invitation.
            </Callout>
          </div>
          <form onSubmit={submit} noValidate className="stack">
            <h2>Administrator account</h2>
            {err && <Callout tone="danger">{err}</Callout>}
            <Field label="Your full name" htmlFor="s-name" required>
              <input id="s-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required minLength={2} />
            </Field>
            <Field label="Organisation" htmlFor="s-org" required hint="e.g. the hospital or tele-EEG service running NeuroRead">
              <input id="s-org" className="input" value={org} onChange={(e) => setOrg(e.target.value)} autoComplete="organization" required minLength={2} />
            </Field>
            <Field label="Email" htmlFor="s-email" required>
              <input id="s-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </Field>
            <Field label="Password" htmlFor="s-pw" required>
              <PasswordInput id="s-pw" value={pw} onChange={setPw} autoComplete="new-password" required describedBy="s-pw-strength" />
              <PasswordStrength id="s-pw-strength" password={pw} problems={problems} checking={checking} />
            </Field>
            <Field label="Confirm password" htmlFor="s-pw2" required error={mismatch ? 'Passwords do not match.' : null}>
              <PasswordInput id="s-pw2" value={pw2} onChange={setPw2} autoComplete="new-password" required invalid={mismatch} />
            </Field>
            <button
              type="submit"
              className="btn btn-primary btn-lg btn-block"
              disabled={busy || !name.trim() || !org.trim() || !email.trim() || !pw || mismatch || (problems !== null && problems.length > 0)}
            >
              {busy ? <Spinner size="sm" label="Creating" /> : null}
              Create administrator account
            </button>
          </form>
        </div>
      </div>
    </PublicShell>
  );
}

// ================================================================== login (+ code step)
export function LoginPage() {
  const { status, user, needs2fa, setUser, setMfaPending, signOutReason, clearSignOutReason, logout } = useAuth();
  // Read the "return to" path once; redirect happens declaratively when status becomes 'user'.
  const nextRef = useRef<string | null | undefined>(undefined);
  const getNext = () => {
    if (nextRef.current === undefined) nextRef.current = takeNext();
    return nextRef.current;
  };
  const navigate = useNavigate();
  const location = useLocation();
  // One-off notice passed by another page (e.g. after a password reset).
  const notice = (location.state as { notice?: string } | null)?.notice ?? '';
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [errKind, setErrKind] = useState<'danger' | 'warning'>('danger');
  const [checkedSetup, setCheckedSetup] = useState(false);

  useEffect(() => {
    get<{ needs_setup: boolean }>('/api/auth/setup')
      .then((r) => {
        if (r.needs_setup) navigate('/setup', { replace: true });
        else setCheckedSetup(true);
      })
      .catch((e) => {
        setCheckedSetup(true);
        setErr(errorMessage(e));
      });
  }, [navigate]);

  const verify = useCallback(
    async (c: string) => {
      setBusy(true);
      setErr('');
      try {
        const r = await post<{ user: User }>('/api/auth/mfa', { code: c }, { noAuthRedirect: true });
        clearSignOutReason();
        setUser(r.user);
      } catch (e) {
        setCode('');
        setErrKind(e instanceof ApiError && e.status === 429 ? 'warning' : 'danger');
        setErr(errorMessage(e));
        if (e instanceof ApiError && e.status === 401 && e.detail.startsWith('Your session has ended')) {
          setUser(null);
        }
      } finally {
        setBusy(false);
      }
    },
    [clearSignOutReason, setUser],
  );

  if (status === 'loading' || !checkedSetup) return <PageLoader />;
  if (status === 'user' && user) {
    if (needs2fa) return <Navigate to="/security/2fa" replace />;
    return <Navigate to={getNext() || homeFor(user.role)} replace />;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await post<LoginResponse>('/api/auth/login', { email, password: pw }, { noAuthRedirect: true });
      setPw('');
      if (r.mfa_required) {
        setMfaPending();
      } else if (r.user) {
        clearSignOutReason();
        setUser(r.user);
      }
    } catch (e2) {
      setErrKind(e2 instanceof ApiError && (e2.status === 423 || e2.status === 429) ? 'warning' : 'danger');
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  const reasonBanner =
    signOutReason === 'idle' ? (
      <Callout tone="info" icon="lock" title="You were signed out for security">
        There was no activity for 30 minutes. Sign in again to continue where you left off.
      </Callout>
    ) : signOutReason === 'expired' ? (
      <Callout tone="info" icon="lock" title="You were signed out for security">
        Your session ended. Sign in again to continue where you left off.
      </Callout>
    ) : null;

  if (status === 'mfa') {
    return (
      <PublicShell>
        <div className="card auth-card">
          <div className="auth-icon"><Icon name="shieldCheck" size={30} /></div>
          <h1>Enter your 6-digit code</h1>
          <p className="muted">Open your authenticator app (Google Authenticator, Microsoft Authenticator…) and enter the code shown for NeuroRead.</p>
          {err && <Callout tone={errKind}>{err}</Callout>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (code.length === 6) void verify(code);
            }}
            className="stack"
          >
            <label htmlFor="mfa-code" className="sr-only">Authentication code</label>
            <CodeInput id="mfa-code" value={code} onChange={setCode} onComplete={verify} disabled={busy} invalid={!!err} />
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || code.length !== 6}>
              {busy ? <Spinner size="sm" label="Checking" /> : null}
              Verify and sign in
            </button>
          </form>
          <button type="button" className="btn btn-link" onClick={() => void logout('manual')}>
            Use a different account
          </button>
          <p className="fine">Lost your phone? Ask your NeuroRead administrator to reset two-step verification for your account.</p>
        </div>
      </PublicShell>
    );
  }

  return (
    <PublicShell>
      <div className="card auth-card">
        <h1>Sign in</h1>
        <p className="muted">Secure tele-EEG reporting</p>
        {reasonBanner}
        {notice && !err && <Callout tone="success" icon="check">{notice}</Callout>}
        {err && <Callout tone={errKind}>{err}</Callout>}
        <form onSubmit={submit} className="stack">
          <Field label="Email" htmlFor="l-email">
            <input
              id="l-email"
              type="email"
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              required
              autoFocus
            />
          </Field>
          <Field label="Password" htmlFor="l-pw">
            <PasswordInput id="l-pw" value={pw} onChange={setPw} required />
          </Field>
          <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || !email || !pw}>
            {busy ? <Spinner size="sm" label="Signing in" /> : null}
            Sign in
          </button>
        </form>
        <p className="fine">
          Forgot your password? Ask your NeuroRead administrator for a reset link.
        </p>
        <p className="fine">New to NeuroRead? You need an invitation link from your administrator.</p>
      </div>
    </PublicShell>
  );
}

// ================================================================== 2FA setup
export function TwoFactorPage() {
  const { user, setUser, needs2fa } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [setup, setSetup] = useState<{ secret: string; qr_svg: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [starting, setStarting] = useState(false);

  const start = useCallback(async () => {
    setStarting(true);
    setErr('');
    try {
      const r = await post<{ secret: string; otpauth_uri: string; qr_svg: string }>('/api/auth/mfa/setup');
      setSetup({ secret: r.secret, qr_svg: r.qr_svg });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }, []);

  // Auto-start once per visit (the server reuses the pending secret, so a reload shows the same key).
  const autoStarted = useRef(false);
  useEffect(() => {
    if (user && !user.totp_enabled && user.mfa_required && !autoStarted.current) {
      autoStarted.current = true;
      void start();
    }
  }, [user, start]);

  const enable = useCallback(
    async (c: string) => {
      setBusy(true);
      setErr('');
      try {
        const r = await post<{ user: User }>('/api/auth/mfa/enable', { code: c }, { noAuthRedirect: true });
        setUser(r.user);
        toast.success('Two-step verification is on. Your account is now better protected.');
        navigate(takeNext() || homeFor(r.user.role), { replace: true });
      } catch (e) {
        setCode('');
        setErr(errorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [navigate, setUser, toast],
  );

  if (!user) return <PageLoader />;

  if (user.totp_enabled) {
    return (
      <div className="container narrow">
        <div className="card">
          <div className="auth-icon ok"><Icon name="shieldCheck" size={30} /></div>
          <h1>Two-step verification is on</h1>
          <p>Each time you sign in, NeuroRead asks for the 6-digit code from your authenticator app. Neurologists also use it to sign reports.</p>
          <p className="muted">Changed phones? Ask an administrator to reset two-step verification, then set it up again on the new phone.</p>
          <Link to={homeFor(user.role)} className="btn btn-primary">Continue</Link>
        </div>
      </div>
    );
  }

  const qrSrc = setup ? svgDataUrl(setup.qr_svg) : '';
  const grouped = setup ? setup.secret.replace(/(.{4})/g, '$1 ').trim() : '';

  return (
    <div className="container narrow">
      <div className="card">
        <h1>Set up two-step verification</h1>
        {needs2fa ? (
          <Callout tone="info" icon="shield" title="Required for your role">
            Because you can see patient recordings{user.role === 'neurologist' ? ' and sign reports' : ' and manage accounts'}, NeuroRead
            needs a second check besides your password. You only do this once.
          </Callout>
        ) : (
          <Callout tone="neutral" icon="shield" title="Recommended">
            Two-step verification protects patient data even if someone learns your password. It takes about a minute.
          </Callout>
        )}

        {!setup && !needs2fa && !err && (
          <button type="button" className="btn btn-primary btn-lg" onClick={() => void start()} disabled={starting}>
            {starting ? <Spinner size="sm" label="Preparing" /> : <Icon name="shieldCheck" />}
            Start set-up
          </button>
        )}
        {starting && <Spinner label="Preparing your secure code…" />}
        {err && !setup && (
          <Callout tone="danger">
            {err}{' '}
            <button type="button" className="btn btn-link" onClick={() => void start()}>Try again</button>
          </Callout>
        )}

        {setup && (
          <ol className="mfa-steps">
            <li>
              <h3>Install an authenticator app on your phone</h3>
              <p className="muted">Google Authenticator, Microsoft Authenticator or any app that supports “TOTP” codes. They are free.</p>
            </li>
            <li>
              <h3>Scan this QR code with the app</h3>
              <div className="qr-row">
                <img src={qrSrc} alt="QR code for adding NeuroRead to your authenticator app" className="qr" width={200} height={200} />
                <div className="qr-manual">
                  <p className="muted">Can't scan? Choose “Enter a setup key” in the app and type:</p>
                  <code className="secret" aria-label="Setup key">{grouped}</code>
                  <div className="row gap-sm">
                    <span className="muted small">Account: {user.email} · Type: time-based</span>
                  </div>
                  <CopyButton text={setup.secret} label="Copy key" />
                </div>
              </div>
            </li>
            <li>
              <h3>Enter the 6-digit code the app shows</h3>
              {err && <Callout tone="danger">{err}</Callout>}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.length === 6) void enable(code);
                }}
                className="stack narrow-form"
              >
                <label htmlFor="enable-code" className="sr-only">6-digit code</label>
                <CodeInput id="enable-code" value={code} onChange={setCode} onComplete={enable} disabled={busy} autoFocus={false} invalid={!!err} />
                <button type="submit" className="btn btn-primary btn-lg" disabled={busy || code.length !== 6}>
                  {busy ? <Spinner size="sm" label="Checking" /> : null}
                  Turn on two-step verification
                </button>
              </form>
            </li>
          </ol>
        )}
        {!needs2fa && (
          <p>
            <Link to={homeFor(user.role)} className="btn btn-link">Not now</Link>
          </p>
        )}
      </div>
    </div>
  );
}

/** Render server-generated SVG via <img> (no markup injection into the DOM). */
function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

// ================================================================== accept invite
export function InvitePage() {
  const { token = '' } = useParams();
  const { setUser, status, user } = useAuth();
  const after = useAfterSignIn();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [reg, setReg] = useState('');
  const [qual, setQual] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const { problems, checking } = usePasswordCheck(pw, info?.email ?? '');

  useEffect(() => {
    get<InviteInfo>(`/api/auth/invite/${encodeURIComponent(token)}`)
      .then((r) => {
        setInfo(r);
        setName(r.name ?? '');
      })
      .catch((e) => setLoadErr(errorMessage(e)));
  }, [token]);

  if (loadErr) {
    return (
      <PublicShell>
        <div className="card auth-card">
          <div className="auth-icon bad"><Icon name="mail" size={30} /></div>
          <h1>Invitation not valid</h1>
          <p>{loadErr}</p>
          <Link to="/login" className="btn btn-secondary">Go to sign in</Link>
        </div>
      </PublicShell>
    );
  }
  if (!info) return <PageLoader label="Opening your invitation…" />;

  const isNeuro = info.role === 'neurologist';
  const mismatch = pw2.length > 0 && pw !== pw2;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (pw !== pw2) return setErr('The two passwords do not match.');
    if (isNeuro && !reg.trim()) return setErr('Medical council registration number is required for neurologists.');
    setBusy(true);
    try {
      const r = await post<{ user: User; setup_mfa: boolean }>(
        '/api/auth/accept-invite',
        { token, name: name.trim(), password: pw, registration_no: reg.trim() || null, qualification: qual.trim() || null },
        { noAuthRedirect: true },
      );
      setUser(r.user);
      after(r.user, r.setup_mfa);
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PublicShell>
      <div className="card auth-card">
        <h1>You're invited to NeuroRead</h1>
        <div className="invite-who">
          <div><span className="muted">Email</span><b>{info.email}</b></div>
          <div><span className="muted">Role</span><b>{ROLE_LABEL[info.role]}</b></div>
          {info.clinic_name && <div><span className="muted">Clinic</span><b>{info.clinic_name}</b></div>}
        </div>
        {status === 'user' && user && (
          <Callout tone="warning">
            You are currently signed in as {user.email}. Creating this account will switch you to the new account.
          </Callout>
        )}
        {err && <Callout tone="danger">{err}</Callout>}
        <form onSubmit={submit} className="stack" noValidate>
          <Field label="Your full name" htmlFor="i-name" required hint={isNeuro ? 'As it should appear on signed reports, e.g. Dr. Priya Sharma' : undefined}>
            <input id="i-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required minLength={2} />
          </Field>
          {isNeuro && (
            <>
              <Field label="Medical council registration no." htmlFor="i-reg" required hint="Printed on every report you sign, e.g. MMC-2011/04/1234">
                <input id="i-reg" className="input" value={reg} onChange={(e) => setReg(e.target.value)} required maxLength={80} />
              </Field>
              <Field label="Qualification" htmlFor="i-qual" optional hint="e.g. MD, DM (Neurology)">
                <input id="i-qual" className="input" value={qual} onChange={(e) => setQual(e.target.value)} maxLength={120} />
              </Field>
            </>
          )}
          <input type="email" value={info.email} autoComplete="username" readOnly hidden />
          <Field label="Create a password" htmlFor="i-pw" required>
            <PasswordInput id="i-pw" value={pw} onChange={setPw} autoComplete="new-password" required describedBy="i-pw-strength" />
            <PasswordStrength id="i-pw-strength" password={pw} problems={problems} checking={checking} />
          </Field>
          <Field label="Confirm password" htmlFor="i-pw2" required error={mismatch ? 'Passwords do not match.' : null}>
            <PasswordInput id="i-pw2" value={pw2} onChange={setPw2} autoComplete="new-password" required invalid={mismatch} />
          </Field>
          <button
            type="submit"
            className="btn btn-primary btn-lg btn-block"
            disabled={busy || name.trim().length < 2 || !pw || mismatch || (isNeuro && !reg.trim()) || (problems !== null && problems.length > 0)}
          >
            {busy ? <Spinner size="sm" label="Creating account" /> : null}
            Create my account
          </button>
          {(info.role === 'neurologist' || info.role === 'admin') && (
            <p className="fine">Next, you'll set up two-step verification with an authenticator app (required for your role).</p>
          )}
        </form>
      </div>
    </PublicShell>
  );
}

// ================================================================== password reset (admin-issued one-time link)
export function ResetPasswordPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [email, setEmail] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const { problems, checking } = usePasswordCheck(pw, email ?? '');

  useEffect(() => {
    get<{ email: string }>(`/api/auth/reset/${encodeURIComponent(token)}`)
      .then((r) => setEmail(r.email))
      .catch((e) => setLoadErr(errorMessage(e)));
  }, [token]);

  if (loadErr) {
    return (
      <PublicShell>
        <div className="card auth-card">
          <div className="auth-icon bad"><Icon name="lock" size={30} /></div>
          <h1>Reset link not valid</h1>
          <p>{loadErr}</p>
          <Link to="/login" className="btn btn-secondary">Go to sign in</Link>
        </div>
      </PublicShell>
    );
  }
  if (email === null) return <PageLoader label="Opening your reset link…" />;

  const mismatch = pw2.length > 0 && pw !== pw2;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (pw !== pw2) return setErr('The two passwords do not match.');
    setBusy(true);
    try {
      const r = await post<{ ok: boolean; message: string }>('/api/auth/reset', { token, password: pw }, { noAuthRedirect: true });
      navigate('/login', { replace: true, state: { notice: r.message || 'Password updated. Please sign in.' } });
    } catch (e2) {
      setErr(errorMessage(e2));
      setBusy(false);
    }
  };

  return (
    <PublicShell>
      <div className="card auth-card">
        <div className="auth-icon"><Icon name="lock" size={30} /></div>
        <h1>Choose a new password</h1>
        <p className="muted">
          For <b>{email}</b>. This link works once. You will be signed out on all devices.
        </p>
        {err && <Callout tone="danger">{err}</Callout>}
        <form onSubmit={submit} className="stack" noValidate>
          <input type="email" value={email} autoComplete="username" readOnly hidden />
          <Field label="New password" htmlFor="r-pw" required>
            <PasswordInput id="r-pw" value={pw} onChange={setPw} autoComplete="new-password" required describedBy="r-pw-strength" autoFocus />
            <PasswordStrength id="r-pw-strength" password={pw} problems={problems} checking={checking} />
          </Field>
          <Field label="Confirm new password" htmlFor="r-pw2" required error={mismatch ? 'Passwords do not match.' : null}>
            <PasswordInput id="r-pw2" value={pw2} onChange={setPw2} autoComplete="new-password" required invalid={mismatch} />
          </Field>
          <button
            type="submit"
            className="btn btn-primary btn-lg btn-block"
            disabled={busy || !pw || mismatch || (problems !== null && problems.length > 0)}
          >
            {busy ? <Spinner size="sm" label="Saving" /> : null}
            Set new password
          </button>
        </form>
      </div>
    </PublicShell>
  );
}
