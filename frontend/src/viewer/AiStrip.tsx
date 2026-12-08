import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { fmtClock } from '../format';
import type { AiAvailable, Overview } from '../types';
import { LABEL_W } from './EegCanvas';

const RIGHT_PAD = 10;
const AI_H = 58;
const OV_H = 30;
const AXIS_H = 18;
const GAP = 6;

export interface StripProps {
  duration: number;
  ai: AiAvailable | null;
  overview: Overview | null;
  pageStart: number;
  pageDur: number;
  /** Seek so that time t (seconds) is centred in the page. */
  onSeek: (t: number) => void;
}

export function stripLayout(hasAi: boolean) {
  const aiTop = 4;
  const ovTop = hasAi ? aiTop + AI_H + GAP : aiTop;
  const axisTop = ovTop + OV_H + 2;
  return { aiTop, ovTop, axisTop, height: axisTop + AXIS_H };
}

export function drawStrip(ctx: CanvasRenderingContext2D, w: number, p: StripProps, hover: number | null) {
  const hasAi = !!p.ai;
  const L = stripLayout(hasAi);
  const plotX = LABEL_W;
  const plotW = Math.max(10, w - LABEL_W - RIGHT_PAD);
  const dur = Math.max(1, p.duration);
  const tToX = (t: number) => plotX + (t / dur) * plotW;
  ctx.clearRect(0, 0, w, L.height);
  ctx.font = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';

  // --- AI probability lane
  if (p.ai) {
    const top = L.aiTop;
    ctx.fillStyle = '#f6f9fb';
    ctx.fillRect(plotX, top, plotW, AI_H);
    ctx.fillStyle = '#334155';
    ctx.fillText('AI seizure', LABEL_W - 12, top + AI_H / 2 - 7);
    ctx.fillText('probability', LABEL_W - 12, top + AI_H / 2 + 7);
    const yOf = (pr: number) => top + AI_H - pr * (AI_H - 4) - 2;
    // events
    for (const e of p.ai.events) {
      const x0 = tToX(e.start_s);
      const x1 = Math.max(x0 + 2, tToX(e.end_s));
      ctx.fillStyle = e.confidence === 'high' ? 'rgba(194,65,12,0.28)' : 'rgba(217,119,6,0.22)';
      ctx.fillRect(x0, top, x1 - x0, AI_H);
    }
    // probability curve
    const { starts_s, probs, win_s } = p.ai.timeline;
    if (probs.length) {
      ctx.beginPath();
      ctx.moveTo(tToX(starts_s[0] + win_s / 2), yOf(0));
      for (let i = 0; i < probs.length; i++) ctx.lineTo(tToX(starts_s[i] + win_s / 2), yOf(probs[i]));
      ctx.lineTo(tToX(starts_s[probs.length - 1] + win_s / 2), yOf(0));
      ctx.closePath();
      ctx.fillStyle = 'rgba(15,148,136,0.18)';
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < probs.length; i++) {
        const x = tToX(starts_s[i] + win_s / 2);
        const y = yOf(probs[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#0f766e';
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }
    // threshold
    const thr = p.ai.thresholds?.event;
    if (typeof thr === 'number') {
      const y = Math.round(yOf(thr)) + 0.5;
      ctx.strokeStyle = '#c2410c';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotX, y);
      ctx.lineTo(plotX + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#c2410c';
      ctx.textAlign = 'left';
      ctx.font = '10px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      ctx.fillText(`threshold ${thr.toFixed(2)}`, plotX + 4, y - 7);
      ctx.textAlign = 'right';
      ctx.font = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    }
  }

  // --- overview (RMS) lane
  {
    const top = L.ovTop;
    ctx.fillStyle = '#f6f9fb';
    ctx.fillRect(plotX, top, plotW, OV_H);
    ctx.fillStyle = '#334155';
    ctx.fillText('Overview', LABEL_W - 12, top + OV_H / 2);
    const rms = p.overview?.rms ?? [];
    if (rms.length) {
      const sorted = [...rms].sort((a, b) => a - b);
      const ref = sorted[Math.floor(sorted.length * 0.98)] || 1;
      const bw = plotW / rms.length;
      ctx.fillStyle = '#7d93ab';
      for (let i = 0; i < rms.length; i++) {
        const v = Math.min(1, rms[i] / ref);
        const hgt = Math.max(1, v * (OV_H - 4));
        ctx.fillRect(plotX + i * bw, top + OV_H - 2 - hgt, Math.max(1, bw - 0.3), hgt);
      }
      if (p.ai) {
        for (const e of p.ai.events) {
          ctx.fillStyle = 'rgba(194,65,12,0.85)';
          ctx.fillRect(tToX(e.start_s), top, Math.max(2, tToX(e.end_s) - tToX(e.start_s)), 3);
        }
      }
    }
  }

  // --- time axis
  {
    const top = L.axisTop;
    const steps = [10, 30, 60, 120, 300, 600, 900, 1800, 3600];
    const target = dur / Math.max(2, Math.floor(plotW / 90));
    const step = steps.find((s) => s >= target) ?? 3600;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '10px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    for (let t = 0; t <= dur; t += step) {
      const x = tToX(t);
      ctx.fillRect(Math.round(x), top, 1, 3);
      if (x > plotX + 12 && x < plotX + plotW - 12) ctx.fillText(fmtClock(t, dur >= 3600), x, top + 4);
    }
  }

  // --- current page cursor across lanes
  {
    const x0 = tToX(p.pageStart);
    const x1 = Math.max(x0 + 3, tToX(Math.min(dur, p.pageStart + p.pageDur)));
    const top = hasAi ? L.aiTop : L.ovTop;
    const bottom = L.ovTop + OV_H;
    ctx.fillStyle = 'rgba(15,42,67,0.16)';
    ctx.fillRect(x0, top, x1 - x0, bottom - top);
    ctx.strokeStyle = '#0f2a43';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.round(x0) + 0.5, top + 0.5, Math.round(x1 - x0), bottom - top - 1);
  }

  if (hover != null && hover >= plotX && hover <= plotX + plotW) {
    ctx.strokeStyle = 'rgba(15,42,67,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(hover) + 0.5, hasAi ? L.aiTop : L.ovTop);
    ctx.lineTo(Math.round(hover) + 0.5, L.ovTop + OV_H);
    ctx.stroke();
  }
}

export function AiStrip(p: StripProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const dragging = useRef(false);
  const lastSeek = useRef(0);
  const L = stripLayout(!!p.ai);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((e) => setW(Math.floor(e[0].contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !w) return;
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(L.height * dpr);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStrip(ctx, w, p, hover);
  }, [w, p, hover, L.height]);

  const plotW = Math.max(10, w - LABEL_W - RIGHT_PAD);
  const xToT = (x: number) => Math.max(0, Math.min(p.duration, ((x - LABEL_W) / plotW) * p.duration));
  const localX = (e: PointerEvent) => e.clientX - e.currentTarget.getBoundingClientRect().left;

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    const x = localX(e);
    if (x < LABEL_W - 4) return;
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    p.onSeek(xToT(x));
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const x = localX(e);
    setHover(x);
    if (dragging.current) {
      const now = performance.now();
      if (now - lastSeek.current > 90) {
        lastSeek.current = now;
        p.onSeek(xToT(x));
      }
    }
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) p.onSeek(xToT(localX(e)));
    dragging.current = false;
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Home') {
      e.preventDefault();
      p.onSeek(p.pageDur / 2);
    } else if (e.key === 'End') {
      e.preventDefault();
      p.onSeek(p.duration);
    }
  };

  const hoverT = hover != null && hover >= LABEL_W && hover <= LABEL_W + plotW ? xToT(hover) : null;
  let hoverProb: number | null = null;
  if (hoverT != null && p.ai?.timeline.probs.length) {
    const { starts_s, probs, win_s } = p.ai.timeline;
    let best = 0;
    for (let i = 0; i < starts_s.length; i++) if (Math.abs(starts_s[i] + win_s / 2 - hoverT) < Math.abs(starts_s[best] + win_s / 2 - hoverT)) best = i;
    hoverProb = probs[best];
  }

  return (
    <div
      ref={wrapRef}
      className="ai-strip"
      style={{ height: L.height }}
      role="slider"
      tabIndex={0}
      aria-label="Recording position. Click or drag to jump; arrow keys move the page."
      aria-valuemin={0}
      aria-valuemax={Math.round(p.duration)}
      aria-valuenow={Math.round(p.pageStart)}
      aria-valuetext={`${fmtClock(p.pageStart)} of ${fmtClock(p.duration)}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => (dragging.current = false)}
      onPointerLeave={() => setHover(null)}
      onKeyDown={onKey}
    >
      <canvas ref={canvasRef} style={{ width: w, height: L.height }} aria-hidden="true" />
      {hoverT != null && (
        <div className="strip-tip" style={{ left: Math.min(w - 120, Math.max(LABEL_W, hover! + 10)) }}>
          {fmtClock(hoverT, p.duration >= 3600)}
          {hoverProb != null && <> · p={hoverProb.toFixed(2)}</>}
        </div>
      )}
    </div>
  );
}
