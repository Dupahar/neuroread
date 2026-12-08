import { useEffect, useRef, useState } from 'react';
import { post } from '../api';
import { Icon } from './Icon';

// ------------------------------------------------------------------ password with live strength feedback
function localScore(pw: string): number {
  let s = 0;
  if (pw.length >= 10) s++;
  if (pw.length >= 14) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  return Math.min(4, s);
}

export function PasswordInput({
  id, value, onChange, autoComplete = 'current-password', placeholder, required, invalid, describedBy, autoFocus,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  placeholder?: string;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-group">
      <input
        id={id}
        type={show ? 'text' : 'password'}
        className="input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        placeholder={placeholder}
        required={required}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoFocus={autoFocus}
        spellCheck={false}
        autoCapitalize="off"
      />
      <button
        type="button"
        className="input-addon"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? 'Hide password' : 'Show password'}
        aria-pressed={show}
      >
        <Icon name="eye" size={18} />
        <span className="addon-text">{show ? 'Hide' : 'Show'}</span>
      </button>
    </div>
  );
}

/** Checks the password with the server's policy (debounced) and shows a strength meter + problems. */
export function usePasswordCheck(password: string, email = ''): { problems: string[] | null; checking: boolean } {
  const [problems, setProblems] = useState<string[] | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!password) {
      setProblems(null);
      return;
    }
    setChecking(true);
    const ctl = new AbortController();
    const t = window.setTimeout(async () => {
      try {
        const r = await post<{ problems: string[] }>('/api/auth/password/check', { password, email }, { signal: ctl.signal, noAuthRedirect: true });
        setProblems(r.problems);
      } catch {
        /* offline: rely on local meter; server validates on submit */
      } finally {
        setChecking(false);
      }
    }, 350);
    return () => {
      ctl.abort();
      window.clearTimeout(t);
    };
  }, [password, email]);
  return { problems, checking };
}

export function PasswordStrength({ password, problems, checking, id }: { password: string; problems: string[] | null; checking: boolean; id: string }) {
  if (!password) {
    return (
      <div className="field-hint" id={id}>
        At least 10 characters. A short sentence you can remember works well, e.g. “Monsoon rains in Pune 2026”.
      </div>
    );
  }
  const ok = problems !== null && problems.length === 0;
  let score = localScore(password);
  if (problems && problems.length) score = Math.min(score, 1);
  if (ok) score = Math.max(score, 2);
  const labels = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'];
  return (
    <div className="pw-strength" id={id} aria-live="polite">
      <div className={`pw-bar pw-${score}`} aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={i < Math.max(1, score) ? 'on' : ''} />
        ))}
      </div>
      <div className="pw-text">
        <b>{labels[score]}</b>
        {checking && <span className="muted"> · checking…</span>}
        {ok && !checking && (
          <span className="pw-ok">
            <Icon name="check" size={14} /> Meets the password policy
          </span>
        )}
      </div>
      {problems && problems.length > 0 && (
        <ul className="pw-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 6-digit code input
export function CodeInput({
  id, value, onChange, onComplete, disabled, autoFocus = true, invalid, describedBy,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  onComplete?: (code: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const fired = useRef('');
  useEffect(() => {
    if (value.length === 6 && fired.current !== value && onComplete) {
      fired.current = value;
      onComplete(value);
    }
    if (value.length < 6) fired.current = '';
  }, [value, onComplete]);
  useEffect(() => {
    if (!disabled && autoFocus) ref.current?.focus();
  }, [disabled, autoFocus]);
  return (
    <div className="code-wrap" onClick={() => ref.current?.focus()}>
      <input
        ref={ref}
        id={id}
        className={`code-input${invalid ? ' invalid' : ''}`}
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        maxLength={6}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        onPaste={(e) => {
          const t = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
          if (t) {
            e.preventDefault();
            onChange(t);
          }
        }}
      />
      <div className="code-boxes" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={`code-box${i === value.length && !disabled ? ' current' : ''}${value[i] ? ' filled' : ''}`}>
            {value[i] ?? ''}
          </span>
        ))}
      </div>
    </div>
  );
}
