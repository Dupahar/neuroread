import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { errorMessage, get } from '../api';
import { Icon } from '../components/Icon';
import { Modal, Spinner } from '../components/ui';
import { fmtClock, parseClock } from '../format';
import type { AiAvailable, AiEvent, Montage, Overview } from '../types';
import { AiStrip } from './AiStrip';
import { EegCanvas } from './EegCanvas';
import { SignalCache, type Window } from './signal';

export const SENSITIVITIES = [3, 5, 7, 10, 15, 20, 30, 50, 70, 100];
export const PAGE_LENGTHS = [5, 10, 15, 20, 30];
const PREFS_KEY = 'nr_viewer_prefs'; // display preferences only (no patient data, no secrets)

/** Pick a starting sensitivity so typical background activity spans ~6 mm per channel, as clinical viewers' auto-gain does.
 * Robust to artefact: per-channel MAD-based SD, median over non-flat channels. */
export function autoSensitivity(w: Window): number {
  const sds: number[] = [];
  for (const row of w.data) {
    const n = Math.min(w.n, row.length);
    if (n < 10) continue;
    const v = Array.from(row.subarray(0, n)).sort((a, b) => a - b);
    const med = v[n >> 1];
    const dev = v.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
    const sd = 1.4826 * dev[n >> 1];
    if (sd > 0.5) sds.push(sd);
  }
  if (!sds.length) return 10;
  sds.sort((a, b) => a - b);
  const typicalPeakToPeak = 4 * sds[sds.length >> 1];
  return SENSITIVITIES.find((x) => typicalPeakToPeak / x <= 6) ?? SENSITIVITIES[SENSITIVITIES.length - 1];
}

interface Prefs {
  montage: string;
  sensitivity: number;
  pageDur: number;
}

function loadPrefs(): Partial<Prefs> {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as Partial<Prefs>;
    return {
      montage: typeof p.montage === 'string' ? p.montage : undefined,
      sensitivity: SENSITIVITIES.includes(Number(p.sensitivity)) ? Number(p.sensitivity) : undefined,
      pageDur: PAGE_LENGTHS.includes(Number(p.pageDur)) ? Number(p.pageDur) : undefined,
    };
  } catch {
    return {};
  }
}

export interface SeekRequest {
  t: number;
  id: number;
  /** align: 'start' puts t at the left edge (minus 1 s), 'center' centres it */
  align?: 'start' | 'center';
}

export function EegViewer({
  code, duration, montages, ai, seek, onPosition,
}: {
  code: string;
  duration: number;
  montages: Montage[];
  ai: AiAvailable | null;
  seek?: SeekRequest | null;
  onPosition?: (start: number, dur: number) => void;
}) {
  const prefs = useMemo(loadPrefs, []);
  const [montage, setMontage] = useState(() => (prefs.montage && montages.some((m) => m.id === prefs.montage) ? prefs.montage : montages[0]?.id ?? 'longitudinal'));
  const [sensitivity, setSensitivityRaw] = useState(10);
  // sensitivity starts on "auto" for every study (amplitudes vary a lot between patients and machines);
  // any manual change switches auto off for this study
  const [sensAuto, setSensAuto] = useState(true);
  const autoFor = useRef<string | null>(null);
  const setSensitivity = useCallback((v: number | ((p: number) => number)) => {
    setSensAuto(false);
    setSensitivityRaw(v);
  }, []);
  const [pageDur, setPageDur] = useState(prefs.pageDur ?? 10);
  const [start, setStart] = useState(0);
  const [win, setWin] = useState<Window | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [retry, setRetry] = useState(0);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [jump, setJump] = useState('');
  const [jumpErr, setJumpErr] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const cache = useMemo(() => new SignalCache(code, duration), [code, duration]);
  const reqId = useRef(0);
  const sensAutoRef = useRef(true);
  useEffect(() => {
    sensAutoRef.current = sensAuto;
  }, [sensAuto]);

  const maxStart = Math.max(0, Math.ceil(duration - pageDur));
  const clampStart = useCallback((s: number) => Math.max(0, Math.min(maxStart, Math.round(s))), [maxStart]);
  const events: AiEvent[] = useMemo(() => ai?.events ?? [], [ai]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ montage, pageDur }));
    } catch {
      /* ignore */
    }
  }, [montage, pageDur]);

  // overview for the minimap
  useEffect(() => {
    const ctl = new AbortController();
    get<Overview>(`/api/studies/${encodeURIComponent(code)}/overview`, ctl.signal)
      .then(setOverview)
      .catch(() => undefined);
    return () => ctl.abort();
  }, [code]);

  // load current page (+ prefetch neighbours)
  useEffect(() => {
    const id = ++reqId.current;
    const s = clampStart(start);
    const instant = cache.has(montage, s, pageDur);
    if (!instant) setLoading(true);
    setErr('');
    cache
      .window(montage, s, pageDur)
      .then((w) => {
        if (id !== reqId.current) return;
        setWin(w);
        setLoading(false);
        if (sensAutoRef.current && autoFor.current !== montage) {
          autoFor.current = montage;
          setSensitivityRaw(autoSensitivity(w));
        }
        cache.prefetch(montage, s + pageDur, pageDur);
        cache.prefetch(montage, s - pageDur, pageDur);
      })
      .catch((e) => {
        if (id !== reqId.current) return;
        setErr(errorMessage(e));
        setLoading(false);
      });
  }, [cache, montage, start, pageDur, clampStart, retry]);

  useEffect(() => {
    onPosition?.(clampStart(start), pageDur);
  }, [start, pageDur, clampStart, onPosition]);

  // external seek requests (events list, "go to")
  useEffect(() => {
    if (!seek) return;
    setStart(clampStart(seek.align === 'center' ? seek.t - pageDur / 2 : Math.floor(seek.t) - 1));
  }, [seek?.id]);

  const s0 = clampStart(start);
  const page = useCallback((dir: number) => setStart((s) => clampStart(clampStart(s) + dir * pageDur)), [clampStart, pageDur]);
  const step = useCallback((dir: number) => setStart((s) => clampStart(clampStart(s) + dir)), [clampStart]);
  const gain = useCallback(
    (dir: number) =>
      setSensitivity((v) => {
        const i = SENSITIVITIES.indexOf(v);
        // "gain up" = fewer µV per mm (bigger traces)
        const j = Math.max(0, Math.min(SENSITIVITIES.length - 1, (i < 0 ? 3 : i) - dir));
        return SENSITIVITIES[j];
      }),
    [],
  );
  const gotoEvent = useCallback(
    (dir: 1 | -1) => {
      if (!events.length) return;
      const cur = clampStart(start);
      const sorted = [...events].sort((a, b) => a.start_s - b.start_s);
      const target =
        dir > 0
          ? sorted.find((e) => Math.floor(e.start_s) - 1 > cur + 0.5)
          : [...sorted].reverse().find((e) => Math.floor(e.start_s) - 1 < cur - 0.5);
      if (target) setStart(clampStart(Math.floor(target.start_s) - 1));
    },
    [events, start, clampStart],
  );

  // keyboard shortcuts (ignored while typing in a form field or when a dialog is open)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"], [role="tab"], [role="menu"]') || document.body.classList.contains('modal-open'))) return;
      switch (e.key) {
        case 'ArrowRight':
          e.preventDefault();
          if (e.shiftKey) step(1);
          else page(1);
          break;
        case 'ArrowLeft':
          e.preventDefault();
          if (e.shiftKey) step(-1);
          else page(-1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          gain(1);
          break;
        case 'ArrowDown':
          e.preventDefault();
          gain(-1);
          break;
        case 'n':
        case 'N':
          gotoEvent(1);
          break;
        case 'p':
        case 'P':
          gotoEvent(-1);
          break;
        case '?':
          setShowKeys(true);
          break;
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page, step, gain, gotoEvent]);

  const submitJump = (e: FormEvent) => {
    e.preventDefault();
    const t = parseClock(jump);
    if (t == null || t > duration) {
      setJumpErr(true);
      return;
    }
    setJumpErr(false);
    setStart(clampStart(t));
    setJump('');
  };

  const useHours = duration >= 3600;
  const currentEvents = events.filter((ev) => ev.end_s > s0 && ev.start_s < s0 + pageDur);
  const hasNext = events.some((ev) => Math.floor(ev.start_s) - 1 > s0 + 0.5);
  const hasPrev = events.some((ev) => Math.floor(ev.start_s) - 1 < s0 - 0.5);

  return (
    <div className="viewer">
      <div className="viewer-toolbar" role="toolbar" aria-label="EEG viewer controls">
        <div className="tb-group">
          <label className="tb-field">
            <span>Montage</span>
            <select className="input input-sm" value={montage} onChange={(e) => setMontage(e.target.value)}>
              {montages.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
          <label className="tb-field">
            <span>Sensitivity</span>
            <select className="input input-sm" value={sensitivity} onChange={(e) => setSensitivity(Number(e.target.value))}>
              {SENSITIVITIES.map((v) => (
                <option key={v} value={v}>{v} µV/mm{sensAuto && v === sensitivity ? " (auto)" : ""}</option>
              ))}
            </select>
          </label>
          <label className="tb-field">
            <span>Page</span>
            <select className="input input-sm" value={pageDur} onChange={(e) => setPageDur(Number(e.target.value))}>
              {PAGE_LENGTHS.map((v) => (
                <option key={v} value={v}>{v} s</option>
              ))}
            </select>
          </label>
        </div>

        <div className="tb-group tb-nav">
          <button type="button" className="btn btn-secondary btn-sm btn-icon" onClick={() => page(-1)} disabled={s0 <= 0} aria-label="Previous page (Left arrow)" title="Previous page (←)">
            <Icon name="chevronsLeft" />
          </button>
          <button type="button" className="btn btn-secondary btn-sm btn-icon" onClick={() => step(-1)} disabled={s0 <= 0} aria-label="Back 1 second (Shift+Left)" title="Back 1 s (Shift+←)">
            <Icon name="chevronLeft" />
          </button>
          <div className="tb-time" aria-live="polite">
            <b>{fmtClock(s0, useHours)}–{fmtClock(Math.min(duration, s0 + pageDur), useHours)}</b>
            <span className="muted"> / {fmtClock(duration, useHours)}</span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm btn-icon" onClick={() => step(1)} disabled={s0 >= maxStart} aria-label="Forward 1 second (Shift+Right)" title="Forward 1 s (Shift+→)">
            <Icon name="chevronRight" />
          </button>
          <button type="button" className="btn btn-secondary btn-sm btn-icon" onClick={() => page(1)} disabled={s0 >= maxStart} aria-label="Next page (Right arrow)" title="Next page (→)">
            <Icon name="chevronsRight" />
          </button>
          <form onSubmit={submitJump} className="tb-jump">
            <label htmlFor="eeg-jump" className="sr-only">Jump to time (mm:ss)</label>
            <input
              id="eeg-jump"
              className={`input input-sm${jumpErr ? ' invalid' : ''}`}
              placeholder="Go to mm:ss"
              value={jump}
              onChange={(e) => {
                setJump(e.target.value);
                setJumpErr(false);
              }}
              aria-invalid={jumpErr || undefined}
            />
            <button type="submit" className="btn btn-secondary btn-sm">Go</button>
          </form>
        </div>

        <div className="tb-group">
          {ai && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => gotoEvent(-1)} disabled={!hasPrev} title="Previous AI event (P)">
                <Icon name="chevronLeft" size={16} /> AI event
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => gotoEvent(1)} disabled={!hasNext} title="Next AI event (N)">
                AI event <Icon name="chevronRight" size={16} />
              </button>
            </>
          )}
          <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => setShowKeys(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
            <Icon name="keyboard" />
          </button>
        </div>
      </div>

      <div className="viewer-stage">
        <EegCanvas
          win={win}
          sensitivity={sensitivity}
          pageStart={win ? win.start : s0}
          pageDur={pageDur}
          totalDuration={duration}
          events={events}
          montage={montage}
          loading={loading}
        />
        {loading && (
          <div className="viewer-overlay">
            <Spinner label="Loading EEG…" />
          </div>
        )}
        {err && !loading && (
          <div className="viewer-overlay viewer-error" role="alert">
            <p>{err}</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRetry((r) => r + 1)}>
              <Icon name="refresh" size={16} /> Try again
            </button>
          </div>
        )}
        {currentEvents.length > 0 && (
          <div className="viewer-flag" role="status">
            <Icon name="flag" size={14} /> AI-flagged segment on this page
            {currentEvents[0].channels?.length ? ` · ${currentEvents[0].channels.slice(0, 3).join(', ')}` : ''}
          </div>
        )}
      </div>
      <div className="viewer-legend muted small">
        Negative up · {sensitivity} µV/mm{sensAuto ? ' (auto)' : ''} · {pageDur} s page · filtered, 200 Hz · use ← → to page, ↑ ↓ for gain
      </div>

      <AiStrip duration={duration} ai={ai} overview={overview} pageStart={s0} pageDur={pageDur} onSeek={(t) => setStart(clampStart(t - pageDur / 2))} />

      {showKeys && (
        <Modal title="Keyboard shortcuts" onClose={() => setShowKeys(false)} size="sm">
          <table className="table keys-table">
            <tbody>
              <tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>Previous / next page</td></tr>
              <tr><td><kbd>Shift</kbd> + <kbd>←</kbd> <kbd>→</kbd></td><td>Move 1 second</td></tr>
              <tr><td><kbd>↑</kbd> <kbd>↓</kbd></td><td>Increase / decrease gain (sensitivity)</td></tr>
              <tr><td><kbd>N</kbd> / <kbd>P</kbd></td><td>Next / previous AI-flagged event</td></tr>
              <tr><td><kbd>?</kbd></td><td>Show this help</td></tr>
            </tbody>
          </table>
          <p className="muted small">Shortcuts pause while you are typing in the report.</p>
        </Modal>
      )}
    </div>
  );
}
