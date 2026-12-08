import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError, AUTH_EVENT, get, post, type AuthEventKind } from './api';
import type { Role, User } from './types';

/**
 * Auth state:
 *  - loading: initial /api/auth/me in flight
 *  - anon: no session
 *  - mfa: password accepted, waiting for the 6-digit code
 *  - user: signed in (may still need mandatory 2FA set-up -> needs2fa)
 */
type Status = 'loading' | 'anon' | 'mfa' | 'user';

export type SignOutReason = 'idle' | 'expired' | 'manual';

interface AuthCtx {
  status: Status;
  user: User | null;
  needs2fa: boolean;
  setUser: (u: User | null) => void;
  setMfaPending: () => void;
  refresh: () => Promise<User | null>;
  logout: (reason?: SignOutReason) => Promise<void>;
  /** Message shown on the login page after a forced sign-out. */
  signOutReason: SignOutReason | null;
  clearSignOutReason: () => void;
}

const Ctx = createContext<AuthCtx | null>(null);

const NEXT_KEY = 'nr_next'; // sessionStorage: path to return to after re-login (not a secret)

export function rememberNext(path: string) {
  if (path && !path.startsWith('/login') && !path.startsWith('/setup')) {
    try {
      sessionStorage.setItem(NEXT_KEY, path);
    } catch {
      /* storage unavailable */
    }
  }
}

export function takeNext(): string | null {
  try {
    const v = sessionStorage.getItem(NEXT_KEY);
    sessionStorage.removeItem(NEXT_KEY);
    // only allow local paths
    return v && v.startsWith('/') && !v.startsWith('//') ? v : null;
  } catch {
    return null;
  }
}

export function homeFor(role: Role): string {
  return role === 'neurologist' ? '/worklist' : '/';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUserState] = useState<User | null>(null);
  const [signOutReason, setSignOutReason] = useState<SignOutReason | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const statusRef = useRef(status);
  statusRef.current = status;
  const locRef = useRef(location);
  locRef.current = location;

  const setUser = useCallback((u: User | null) => {
    setUserState(u);
    setStatus(u ? 'user' : 'anon');
  }, []);

  const setMfaPending = useCallback(() => {
    setUserState(null);
    setStatus('mfa');
  }, []);

  const refresh = useCallback(async () => {
    try {
      const r = await get<{ user: User }>('/api/auth/me');
      setUser(r.user);
      return r.user;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && e.detail.startsWith('Two-step verification required')) {
        setMfaPending();
      } else if (e instanceof ApiError && e.status === 0) {
        // server unreachable: stay "anon" so the login page can show the problem
        setUser(null);
      } else {
        setUser(null);
      }
      return null;
    }
  }, [setUser, setMfaPending]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const logout = useCallback(
    async (reason: SignOutReason = 'manual') => {
      if (reason !== 'manual') {
        const l = locRef.current;
        rememberNext(l.pathname + l.search);
      }
      try {
        await post('/api/auth/logout', {}, { noAuthRedirect: true });
      } catch {
        /* session may already be gone */
      }
      setUser(null);
      setSignOutReason(reason === 'manual' ? null : reason);
      navigate('/login', { replace: true });
    },
    [navigate, setUser],
  );

  // React to 401/428 broadcasts from the API layer.
  useEffect(() => {
    const onAuth = (e: Event) => {
      const kind = (e as CustomEvent<AuthEventKind>).detail;
      const l = locRef.current;
      if (kind === 'setup2fa') {
        if (l.pathname !== '/security/2fa') navigate('/security/2fa', { replace: true });
        return;
      }
      if (kind === 'mfa') {
        rememberNext(l.pathname + l.search);
        setMfaPending();
        navigate('/login', { replace: true });
        return;
      }
      // expired: only meaningful if we believed we were signed in
      if (statusRef.current === 'user' || statusRef.current === 'mfa') {
        rememberNext(l.pathname + l.search);
        setUserState(null);
        setStatus('anon');
        setSignOutReason('expired');
        navigate('/login', { replace: true });
      }
    };
    window.addEventListener(AUTH_EVENT, onAuth);
    return () => window.removeEventListener(AUTH_EVENT, onAuth);
  }, [navigate, setMfaPending]);

  const value = useMemo<AuthCtx>(
    () => ({
      status,
      user,
      needs2fa: !!user && user.mfa_required && !user.totp_enabled,
      setUser,
      setMfaPending,
      refresh,
      logout,
      signOutReason,
      clearSignOutReason: () => setSignOutReason(null),
    }),
    [status, user, setUser, setMfaPending, refresh, logout, signOutReason],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}

/** Convenience: the signed-in user (only use under <RequireAuth>). */
export function useUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('useUser without a signed-in user');
  return user;
}

export const isReader = (r: Role) => r === 'neurologist' || r === 'admin';
export const isClinicUser = (r: Role) => r === 'technician' || r === 'clinic_admin';
export const canUpload = (r: Role) => r === 'technician' || r === 'clinic_admin' || r === 'admin';
export const canManage = (r: Role) => r === 'admin' || r === 'clinic_admin';
