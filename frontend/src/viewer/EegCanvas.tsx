import { useEffect, useRef, useState } from 'react';
import { fmtClock } from '../format';
import type { AiEvent } from '../types';
import type { Window } from './signal';

export const LABEL_W = 96;
const RIGHT_PAD = 10;
const AXIS_H = 26;
const TOP_PAD = 6;
const PX_PER_MM = 96 / 25.4; // CSS pixels are defined as 1/96 inch

export interface DrawOptions {
  sensitivity: number; // µV per mm
  pageStart: number;
  pageDur: number;
  totalDuration: number;
  events: AiEvent[];
  montage: string;
  hoverX: number | null;
}

const COLORS = {
  bg: '#ffffff',
  grid: '#e7edf3',
  gridStrong: '#c3cfdb',
  trace: '#1b2a3a',
  traceHi: '#b4410f',
  label: '#334155',
  labelHiBg: '#fde4d3',
  labelHi: '#9a3412',
  axis: '#475569',
  eventFill: 'rgba(194, 65, 12, 0.09)',
  eventEdge: 'rgba(194, 65, 12, 0.55)',
  separator: '#d5dee8',
  hover: 'rgba(15, 42, 67, 0.55)',
};

/** Groups for visual separation in the longitudinal (double banana) montage. */
function groupBreaks(channels: string[], montage: string): Set<number> {
  const s = new Set<number>();
  if (montage === 'longitudinal' && channels.length >= 16) {
    [4, 8, 12, 16].forEach((i) => i < channels.length && s.add(i));
  }
  return s;
}

/** Pure draw function (also exercised by the self-check in dev). */
export function drawEeg(ctx: CanvasRenderingContext2D, w: number, h: number, win: Window | null, o: DrawOptions) {
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, w, h);
  const plotX = LABEL_W;
  const plotW = Math.max(10, w - LABEL_W - RIGHT_PAD);
  const plotH = Math.max(10, h - AXIS_H - TOP_PAD);
  const pxPerSec = plotW / o.pageDur;
  const tToX = (t: number) => plotX + (t - o.pageStart) * pxPerSec;
  const pageEnd = o.pageStart + o.pageDur;

  // --- AI event overlays (behind traces)
  const visibleEvents = o.events.filter((e) => e.end_s > o.pageStart && e.start_s < pageEnd);
  for (const e of visibleEvents) {
    const x0 = Math.max(plotX, tToX(e.start_s));
    const x1 = Math.min(plotX + plotW, tToX(e.end_s));
    ctx.fillStyle = COLORS.eventFill;
    ctx.fillRect(x0, TOP_PAD, x1 - x0, plotH);
    ctx.strokeStyle = COLORS.eventEdge;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    if (e.start_s >= o.pageStart) {
      ctx.moveTo(Math.round(x0) + 0.5, TOP_PAD);
      ctx.lineTo(Math.round(x0) + 0.5, TOP_PAD + plotH);
    }
    if (e.end_s <= pageEnd) {
      ctx.moveTo(Math.round(x1) - 0.5, TOP_PAD);
      ctx.lineTo(Math.round(x1) - 0.5, TOP_PAD + plotH);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // --- time grid: 1 s light, 5 s strong
  const first = Math.ceil(o.pageStart - 1e-6);
  ctx.lineWidth = 1;
  for (let t = first; t <= pageEnd + 1e-6; t++) {
    const x = Math.round(tToX(t)) + 0.5;
    ctx.strokeStyle = t % 5 === 0 ? COLORS.gridStrong : COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(x, TOP_PAD);
    ctx.lineTo(x, TOP_PAD + plotH);
    ctx.stroke();
  }

  // --- time axis labels
  const useHours = o.totalDuration >= 3600;
  const labelEvery = pxPerSec >= 48 ? 1 : pxPerSec >= 22 ? 2 : 5;
  ctx.fillStyle = COLORS.axis;
  ctx.font = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  for (let t = first; t <= pageEnd + 1e-6; t++) {
    if (t % labelEvery !== 0) continue;
    const x = tToX(t);
    if (x < plotX + 14 || x > plotX + plotW - 14) continue;
    ctx.fillStyle = t % 5 === 0 ? COLORS.axis : '#7b8a9b';
    ctx.fillText(fmtClock(t, useHours), x, TOP_PAD + plotH + 7);
  }
  ctx.strokeStyle = COLORS.gridStrong;
  ctx.beginPath();
  ctx.moveTo(plotX, TOP_PAD + plotH + 0.5);
  ctx.lineTo(plotX + plotW, TOP_PAD + plotH + 0.5);
  ctx.stroke();

  if (!win || !win.channels.length) return;

  const nCh = win.channels.length;
  const rowH = plotH / nCh;
  const pxPerUv = PX_PER_MM / o.sensitivity;
  const breaks = groupBreaks(win.channels, o.montage);
  const hiChannels = new Map<string, AiEvent[]>();
  for (const e of visibleEvents) for (const c of e.channels ?? []) hiChannels.set(c.toUpperCase(), [...(hiChannels.get(c.toUpperCase()) ?? []), e]);

  // group separators
  ctx.strokeStyle = COLORS.separator;
  for (const b of breaks) {
    const y = Math.round(TOP_PAD + b * rowH) + 0.5;
    ctx.beginPath();
    ctx.moveTo(plotX, y);
    ctx.lineTo(plotX + plotW, y);
    ctx.stroke();
  }

  // labels
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const labelFont = rowH < 16 ? 9.5 : 11;
  for (let c = 0; c < nCh; c++) {
    const y = TOP_PAD + rowH * (c + 0.5);
    const name = win.channels[c];
    const hi = hiChannels.has(name.toUpperCase());
    if (hi) {
      ctx.fillStyle = COLORS.labelHiBg;
      const bh = Math.min(rowH - 2, 18);
      ctx.beginPath();
      ctx.roundRect?.(4, y - bh / 2, LABEL_W - 10, bh, 4);
      if (!ctx.roundRect) ctx.rect(4, y - bh / 2, LABEL_W - 10, bh);
      ctx.fill();
      ctx.fillStyle = COLORS.labelHi;
      ctx.font = `600 ${labelFont}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    } else {
      ctx.fillStyle = COLORS.label;
      ctx.font = `${labelFont}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    }
    ctx.fillText(name, LABEL_W - 12, y);
  }

  // traces (clipped to the plot area); EEG convention: negative up
  ctx.save();
  ctx.beginPath();
  ctx.rect(plotX, TOP_PAD, plotW, plotH);
  ctx.clip();
  const n = win.n;
  const samplesPerPx = n / plotW;
  const xOf = (i: number) => plotX + (i / win.fs) * pxPerSec;
  const drawTrace = (row: Float32Array, base: number, i0: number, i1: number) => {
    ctx.beginPath();
    if (samplesPerPx > 2) {
      // min/max decimation per pixel column
      const px0 = Math.floor(xOf(i0));
      const px1 = Math.ceil(xOf(i1));
      let started = false;
      for (let px = px0; px < px1; px++) {
        const a = Math.max(i0, Math.floor(((px - plotX) / pxPerSec) * win.fs));
        const b = Math.min(i1, Math.floor(((px + 1 - plotX) / pxPerSec) * win.fs));
        if (b <= a) continue;
        let mn = Infinity;
        let mx = -Infinity;
        for (let i = a; i < b; i++) {
          const v = row[i];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        const y0 = base + mn * pxPerUv;
        const y1 = base + mx * pxPerUv;
        if (!started) {
          ctx.moveTo(px + 0.5, y0);
          started = true;
        } else ctx.lineTo(px + 0.5, y0);
        ctx.lineTo(px + 0.5, y1);
      }
    } else {
      for (let i = i0; i < i1; i++) {
        const x = xOf(i);
        const y = base + row[i] * pxPerUv;
        if (i === i0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  };
  ctx.lineJoin = 'round';
  for (let c = 0; c < nCh; c++) {
    const base = TOP_PAD + rowH * (c + 0.5);
    ctx.strokeStyle = COLORS.trace;
    ctx.lineWidth = 1;
    drawTrace(win.data[c], base, 0, n);
    const evs = hiChannels.get(win.channels[c].toUpperCase());
    if (evs) {
      ctx.strokeStyle = COLORS.traceHi;
      ctx.lineWidth = 1.25;
      for (const e of evs) {
        const i0 = Math.max(0, Math.floor((e.start_s - o.pageStart) * win.fs));
        const i1 = Math.min(n, Math.ceil((e.end_s - o.pageStart) * win.fs));
        if (i1 > i0) drawTrace(win.data[c], base, i0, i1);
      }
    }
  }
  ctx.restore();

  // calibration bar (bottom-right): 1 s horizontal (0.5 s on very wide pages) x a "nice" µV value vertical
  const calUv = niceCal(rowH / pxPerUv);
  const calPx = calUv * pxPerUv;
  const calSec = pxPerSec > 220 ? 0.5 : 1;
  const calW = calSec * pxPerSec;
  const cx = plotX + plotW - calW - 14;
  const cy = TOP_PAD + plotH - 12;
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillRect(cx - 50, cy - calPx - 8, calW + 60, calPx + 16);
  ctx.strokeStyle = COLORS.axis;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy - calPx);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx + calW, cy);
  ctx.stroke();
  ctx.fillStyle = COLORS.axis;
  ctx.font = '10px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${calUv} µV`, cx - 5, cy - calPx / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${calSec} s`, cx + calW / 2, cy - 2);

  // hover cursor
  if (o.hoverX != null && o.hoverX >= plotX && o.hoverX <= plotX + plotW) {
    ctx.strokeStyle = COLORS.hover;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(o.hoverX) + 0.5, TOP_PAD);
    ctx.lineTo(Math.round(o.hoverX) + 0.5, TOP_PAD + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function niceCal(uv: number): number {
  const opts = [10, 20, 25, 50, 75, 100, 150, 200, 250, 500, 1000];
  let best = opts[0];
  for (const v of opts) if (v <= uv * 1.05) best = v;
  return best;
}

export function EegCanvas({
  win, sensitivity, pageStart, pageDur, totalDuration, events, montage, loading,
}: {
  win: Window | null;
  sensitivity: number;
  pageStart: number;
  pageDur: number;
  totalDuration: number;
  events: AiEvent[];
  montage: string;
  loading: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hoverX, setHoverX] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !size.w || !size.h) return;
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const W = Math.round(size.w * dpr);
    const H = Math.round(size.h * dpr);
    if (cv.width !== W) cv.width = W;
    if (cv.height !== H) cv.height = H;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const id = requestAnimationFrame(() => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawEeg(ctx, size.w, size.h, win, { sensitivity, pageStart, pageDur, totalDuration, events, montage, hoverX });
    });
    return () => cancelAnimationFrame(id);
  }, [size, win, sensitivity, pageStart, pageDur, totalDuration, events, montage, hoverX]);

  // re-render when DPR changes (moving between monitors / zoom)
  useEffect(() => {
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const on = () => setSize((s) => ({ ...s }));
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, [size.w]);

  const plotW = Math.max(10, size.w - LABEL_W - RIGHT_PAD);
  const hoverT = hoverX != null && hoverX >= LABEL_W && hoverX <= LABEL_W + plotW ? pageStart + ((hoverX - LABEL_W) / plotW) * pageDur : null;

  return (
    <div
      ref={wrapRef}
      className={`eeg-canvas-wrap${loading ? ' is-loading' : ''}`}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setHoverX(e.clientX - r.left);
      }}
      onMouseLeave={() => setHoverX(null)}
    >
      <canvas
        ref={canvasRef}
        className="eeg-canvas"
        style={{ width: size.w, height: size.h }}
        role="img"
        aria-label={`EEG traces from ${fmtClock(pageStart)} to ${fmtClock(pageStart + pageDur)}, ${win?.channels.length ?? 0} channels, ${montage} montage, ${sensitivity} microvolts per millimetre`}
      />
      {hoverT != null && (
        <div className="eeg-hover-time" style={{ left: Math.min(size.w - 70, Math.max(LABEL_W, hoverX! + 8)) }}>
          {fmtClock(hoverT, totalDuration >= 3600)}.{String(Math.floor((hoverT % 1) * 10))}
        </div>
      )}
    </div>
  );
}
