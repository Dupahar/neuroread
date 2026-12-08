import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  PRIORITY_LABEL, PRIORITY_TONE, QC_LABEL, QC_TONE, STATUS_LABEL, STATUS_TONE, type Tone,
} from '../format';
import type { Priority, QcGrade, StudyStatus } from '../types';
import { Icon, type IconName } from './Icon';
import { useToast } from './Toast';

// ------------------------------------------------------------------ chips
export function Chip({ tone = 'neutral', children, icon, title }: { tone?: Tone; children: ReactNode; icon?: IconName; title?: string }) {
  return (
    <span className={`chip chip-${tone}`} title={title}>
      {icon ? <Icon name={icon} size={14} /> : <span className="chip-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export function StatusChip({ status }: { status: StudyStatus }) {
  const icon: IconName | undefined = status === 'signed' ? 'check' : status === 'qc_failed' || status === 'failed' ? 'alert' : undefined;
  return (
    <Chip tone={STATUS_TONE[status] ?? 'neutral'} icon={icon}>
      {status === 'processing' && <span className="chip-spinner" aria-hidden="true" />}
      {STATUS_LABEL[status] ?? status}
    </Chip>
  );
}

export function PriorityChip({ priority, prefix }: { priority: Priority | null | undefined; prefix?: string }) {
  if (!priority) return <span className="muted">—</span>;
  return (
    <Chip tone={PRIORITY_TONE[priority]} icon={priority === 'urgent' ? 'alert' : undefined} title={`Priority: ${PRIORITY_LABEL[priority]}`}>
      {prefix ? `${prefix} ${PRIORITY_LABEL[priority].toLowerCase()}` : PRIORITY_LABEL[priority]}
    </Chip>
  );
}

export function QcChip({ grade }: { grade: QcGrade | null | undefined }) {
  if (!grade) return <span className="muted">—</span>;
  return <Chip tone={QC_TONE[grade]}>{QC_LABEL[grade]}</Chip>;
}

// ------------------------------------------------------------------ feedback
export function Spinner({ label = 'Loading…', size = 'md' }: { label?: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`spinner-wrap spinner-${size}`} role="status">
      <span className="spinner" aria-hidden="true" />
      <span className={size === 'sm' ? 'sr-only' : 'spinner-label'}>{label}</span>
    </span>
  );
}

export function PageLoader({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="page-loader">
      <Spinner label={label} size="lg" />
    </div>
  );
}

export function Skeleton({ lines = 3, height = 16 }: { lines?: number; height?: number }) {
  return (
    <div className="skeleton-group" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton" style={{ height, width: `${90 - ((i * 17) % 35)}%` }} />
      ))}
    </div>
  );
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="skeleton-rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton skeleton-row" />
      ))}
    </div>
  );
}

export function EmptyState({ icon = 'info', title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden="true">
        <Icon name={icon} size={28} />
      </div>
      <h3>{title}</h3>
      {children && <div className="empty-body">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Callout({ tone = 'info', title, children, icon }: { tone?: 'info' | 'warning' | 'danger' | 'success' | 'neutral'; title?: ReactNode; children?: ReactNode; icon?: IconName }) {
  const ic: IconName = icon ?? (tone === 'success' ? 'check' : tone === 'info' || tone === 'neutral' ? 'info' : 'alert');
  return (
    <div className={`callout callout-${tone}`} role={tone === 'danger' ? 'alert' : undefined}>
      <Icon name={ic} size={20} className="callout-icon" />
      <div className="callout-body">
        {title && <div className="callout-title">{title}</div>}
        {children}
      </div>
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Callout tone="danger" title="Could not load this">
      <p>{message}</p>
      {onRetry && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          <Icon name="refresh" size={16} /> Try again
        </button>
      )}
    </Callout>
  );
}

export function AiDisclaimer({ text }: { text?: string }) {
  return (
    <p className="ai-disclaimer">
      <Icon name="shield" size={14} />
      {text || 'AI output is decision support; a neurologist reviews every study.'}
    </p>
  );
}

// ------------------------------------------------------------------ forms
export function Field({
  label, hint, error, required, optional, children, htmlFor,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  optional?: boolean;
  children: ReactNode;
  htmlFor: string;
}) {
  return (
    <div className={`field${error ? ' field-error' : ''}`}>
      <label htmlFor={htmlFor} className="field-label">
        {label}
        {required && <span className="req" aria-hidden="true"> *</span>}
        {required && <span className="sr-only"> (required)</span>}
        {optional && <span className="opt"> (optional)</span>}
      </label>
      {children}
      {hint && !error && <div className="field-hint" id={`${htmlFor}-hint`}>{hint}</div>}
      {error && (
        <div className="field-err" id={`${htmlFor}-err`} role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy', className = 'btn btn-secondary btn-sm' }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for non-secure contexts
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
      if (!ok) {
        toast.error('Could not copy automatically. Select the text and copy it manually.');
        return;
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button type="button" className={className} onClick={copy} aria-live="polite">
      <Icon name={copied ? 'check' : 'copy'} size={16} />
      {copied ? 'Copied' : label}
    </button>
  );
}

// ------------------------------------------------------------------ modal
export function Modal({
  title, onClose, children, footer, size = 'md', dismissable = true, describedBy,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  dismissable?: boolean;
  describedBy?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // remember what had focus when the dialog opened (captured during first render, before children autofocus)
  const openerRef = useRef<HTMLElement | null>(typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);

  useEffect(() => {
    const prev = openerRef.current;
    const el = ref.current;
    const focusables = () =>
      Array.from(el?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? []).filter(
        (x) => !x.hasAttribute('disabled') && x.offsetParent !== null,
      );
    // respect a child that already focused itself (e.g. a code input with autoFocus)
    if (!el?.contains(document.activeElement)) {
      const first = el?.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0];
      first?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable) {
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === 'Tab') {
        const f = focusables();
        if (!f.length) return;
        const a = f[0];
        const b = f[f.length - 1];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          b.focus();
        } else if (!e.shiftKey && document.activeElement === b) {
          e.preventDefault();
          a.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.body.classList.add('modal-open');
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.classList.remove('modal-open');
      prev?.focus?.();
    };
  }, [dismissable]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && dismissable) onClose();
      }}
    >
      <div ref={ref} className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={describedBy}>
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          {dismissable && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog">
              <Icon name="x" />
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title, message, confirmLabel = 'Confirm', danger, onConfirm, onCancel, busy,
}: {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}) {
  return (
    <Modal
      title={title}
      onClose={onCancel}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy} data-autofocus>
            {busy ? <Spinner size="sm" label="Working" /> : null}
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-msg">{message}</div>
    </Modal>
  );
}

// ------------------------------------------------------------------ tabs (link-style or button-style)
export interface TabDef {
  id: string;
  label: ReactNode;
  count?: number | null;
  to?: string;
}

export function Tabs({ tabs, active, onChange, label }: { tabs: TabDef[]; active: string; onChange?: (id: string) => void; label: string }) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const j = (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    refs.current[j]?.focus();
    if (!tabs[j].to) onChange?.(tabs[j].id);
  };
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => {
        const content = (
          <>
            {t.label}
            {t.count != null && <span className="tab-count">{t.count}</span>}
          </>
        );
        const common = {
          role: 'tab',
          'aria-selected': active === t.id,
          className: `tab${active === t.id ? ' tab-active' : ''}`,
          tabIndex: active === t.id ? 0 : -1,
          onKeyDown: (e: React.KeyboardEvent) => onKey(e, i),
        } as const;
        return t.to ? (
          <Link key={t.id} to={t.to} {...common} ref={(el) => { refs.current[i] = el; }}>
            {content}
          </Link>
        ) : (
          <button key={t.id} type="button" {...common} onClick={() => onChange?.(t.id)} ref={(el) => { refs.current[i] = el; }}>
            {content}
          </button>
        );
      })}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, back }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string } }) {
  return (
    <div className="page-header">
      <div>
        {back && (
          <Link to={back.to} className="back-link">
            <Icon name="chevronLeft" size={16} /> {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
