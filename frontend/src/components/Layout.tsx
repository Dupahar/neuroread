import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { canManage, canUpload, rememberNext, useAuth } from '../auth';
import { ROLE_LABEL } from '../format';
import { Icon } from './Icon';
import { Modal, PageLoader } from './ui';

// ------------------------------------------------------------------ brand
export function Logo({ light }: { light?: boolean }) {
  return (
    <span className={`logo${light ? ' logo-light' : ''}`}>
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="7" fill={light ? '#ffffff' : '#0f2a43'} />
        <path d="M4 17h5l2.5-6 4 12 3-9 2 3H28" fill="none" stroke={light ? '#0f9488' : '#2dd4bf'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="logo-text">
        Neuro<b>Read</b>
      </span>
    </span>
  );
}

// ------------------------------------------------------------------ route guards
export function RequireAuth({ allow2faPending = false }: { allow2faPending?: boolean }) {
  const { status, needs2fa } = useAuth();
  const loc = useLocation();
  if (status === 'loading') return <PageLoader label="Checking your session…" />;
  if (status !== 'user') {
    rememberNext(loc.pathname + loc.search);
    return <Navigate to="/login" replace />;
  }
  if (needs2fa && !allow2faPending) return <Navigate to="/security/2fa" replace />;
  return <Outlet />;
}

export function RequireRole({ roles, children }: { roles: string[]; children: ReactNode }) {
  const { user } = useAuth();
  if (!user || !roles.includes(user.role)) {
    return (
      <div className="container narrow">
        <div className="card">
          <h1>Not available for your account</h1>
          <p>This page is not part of your role ({user ? ROLE_LABEL[user.role] : 'unknown'}).</p>
          <Link to="/" className="btn btn-primary">Go to my home page</Link>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

// ------------------------------------------------------------------ idle watcher
const IDLE_MS = 30 * 60 * 1000; // backend idle timeout
const WARN_MS = 27 * 60 * 1000;

function IdleWatcher() {
  const { logout, refresh } = useAuth();
  const last = useRef(Date.now());
  const [warn, setWarn] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const bump = () => {
      last.current = Date.now();
    };
    const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'] as const;
    let lastMove = 0;
    const onMove = () => {
      const t = Date.now();
      if (t - lastMove > 5000) {
        lastMove = t;
        bump();
      }
    };
    evs.forEach((e) => window.addEventListener(e, e === 'mousemove' ? onMove : bump, { passive: true }));
    const iv = window.setInterval(() => {
      const idle = Date.now() - last.current;
      setNow(Date.now());
      if (idle >= IDLE_MS) {
        void logout('idle');
      } else if (idle >= WARN_MS) {
        setWarn(true);
      }
    }, 5000);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - last.current >= IDLE_MS) void logout('idle');
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      evs.forEach((e) => window.removeEventListener(e, e === 'mousemove' ? onMove : bump));
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [logout]);

  if (!warn) return null;
  const left = Math.max(0, Math.round((IDLE_MS - (now - last.current)) / 1000));
  const stay = () => {
    last.current = Date.now();
    setWarn(false);
    void refresh(); // touches the server session
  };
  return (
    <Modal
      title="Are you still there?"
      onClose={stay}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => void logout('manual')}>
            Sign out now
          </button>
          <button type="button" className="btn btn-primary" onClick={stay} data-autofocus>
            Stay signed in
          </button>
        </>
      }
    >
      <p>
        For patient privacy you will be signed out automatically in{' '}
        <b>{left > 60 ? `${Math.ceil(left / 60)} minutes` : `${left} seconds`}</b> because there has been no activity.
      </p>
    </Modal>
  );
}

// ------------------------------------------------------------------ top navigation
function UserMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  if (!user) return null;
  const initials = user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');
  return (
    <div className="user-menu" ref={ref}>
      <button type="button" className="user-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">{initials || '?'}</span>
        <span className="user-btn-text">
          <span className="user-name">{user.name}</span>
          <span className="user-role">{ROLE_LABEL[user.role]}{user.clinic_name ? ` · ${user.clinic_name}` : ''}</span>
        </span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-head">
            <div className="menu-name">{user.name}</div>
            <div className="menu-email">{user.email}</div>
          </div>
          <Link to="/account" role="menuitem" className="menu-item">
            <Icon name="user" /> My account
          </Link>
          <Link to="/security/2fa" role="menuitem" className="menu-item">
            <Icon name="shieldCheck" /> Two-step verification
            <span className={`menu-tag ${user.totp_enabled ? 'on' : 'off'}`}>{user.totp_enabled ? 'On' : 'Off'}</span>
          </Link>
          <button type="button" role="menuitem" className="menu-item" onClick={() => void logout('manual')}>
            <Icon name="logout" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function TopNav() {
  const { user, needs2fa } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setMobileOpen(false), [loc.pathname]);
  if (!user) return null;
  const links: { to: string; label: string; icon: Parameters<typeof Icon>[0]['name']; end?: boolean }[] = [];
  if (!needs2fa) {
    if (user.role === 'neurologist') {
      links.push({ to: '/worklist', label: 'Worklist', icon: 'list' });
    } else {
      links.push({ to: '/', label: user.role === 'admin' ? 'All studies' : 'Studies', icon: 'home', end: true });
      if (user.role === 'admin') links.push({ to: '/worklist', label: 'Worklist', icon: 'list' });
    }
    if (canUpload(user.role)) links.push({ to: '/studies/new', label: 'New study', icon: 'upload' });
    if (canManage(user.role)) links.push({ to: '/admin', label: user.role === 'admin' ? 'Admin' : 'Team', icon: 'users' });
  }
  return (
    <header className="topnav">
      <div className="topnav-inner">
        <Link to="/" className="brand-link" aria-label="NeuroRead home">
          <Logo light />
        </Link>
        {links.length > 0 && (
          <button
            type="button"
            className="icon-btn nav-toggle"
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((o) => !o)}
          >
            <Icon name="menu" />
          </button>
        )}
        <nav className={`nav-links${mobileOpen ? ' open' : ''}`} aria-label="Main">
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
              <Icon name={l.icon} size={17} />
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="topnav-right">
          <UserMenu />
        </div>
      </div>
    </header>
  );
}

export function AppShell() {
  const loc = useLocation();
  const wide = /^\/studies\/(?!new)[^/]+/.test(loc.pathname);
  return (
    <div className="app">
      <a href="#main" className="skip-link">Skip to content</a>
      <TopNav />
      <IdleWatcher />
      <main id="main" className={wide ? 'main main-wide' : 'main'} tabIndex={-1}>
        <ErrorBoundary key={loc.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}

/** Minimal shell for public / pre-auth pages. */
export function PublicShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="public">
      <div className={`public-inner${wide ? ' wide' : ''}`}>
        <div className="public-brand">
          <Logo />
        </div>
        {children}
        <p className="public-foot">
          NeuroRead · Secure tele-EEG reporting. AI output is decision support; a neurologist reviews every study.
        </p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ error boundary
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI error', error, info.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="container narrow">
          <div className="card error-card" role="alert">
            <h1>Something went wrong on this page</h1>
            <p>
              Your work that was already saved is safe. Reload the page to continue. If this keeps happening, tell your administrator
              what you were doing.
            </p>
            <div className="row gap">
              <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                <Icon name="refresh" /> Reload page
              </button>
              <a href="/" className="btn btn-secondary">Go to home</a>
            </div>
            <details className="error-details">
              <summary>Technical details</summary>
              <pre>{this.state.error.message}</pre>
            </details>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function NotFound() {
  return (
    <div className="container narrow">
      <div className="card center">
        <div className="big-404" aria-hidden="true">404</div>
        <h1>We couldn't find that page</h1>
        <p>The link may be old or mistyped.</p>
        <Link to="/" className="btn btn-primary">Go to my home page</Link>
      </div>
    </div>
  );
}
