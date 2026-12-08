// Client-side EEG page loading: fixed-size chunks are fetched from
// GET /api/studies/{code}/signal?start=&dur=&montage= (base64 int16 little-endian per channel, value * scale = µV),
// cached (LRU) and assembled into arbitrary windows, so 1-second stepping and page changes rarely hit the network.
import { get } from '../api';
import type { SignalPage } from '../types';

export const CHUNK_S = 10;
const MAX_CHUNKS = 160; // ~23 MB worst case (18 ch x 2000 samples x 4 bytes x 160)

export interface Chunk {
  channels: string[];
  fs: number;
  /** µV per channel */
  data: Float32Array[];
}

export interface Window {
  start: number;
  dur: number;
  fs: number;
  channels: string[];
  /** µV per channel, baseline (mean) removed */
  data: Float32Array[];
  /** number of valid samples (may be shorter than dur*fs at the end of the recording) */
  n: number;
}

/** Decode one base64 int16-LE row into µV. Endianness-safe (DataView). */
export function decodeRow(b64: string, scale: number): Float32Array {
  const bin = atob(b64);
  const len = bin.length >> 1;
  const out = new Float32Array(len);
  for (let i = 0, j = 0; i < len; i++, j += 2) {
    // little-endian: low byte first
    let v = bin.charCodeAt(j) | (bin.charCodeAt(j + 1) << 8);
    if (v & 0x8000) v -= 0x10000;
    out[i] = v * scale;
  }
  return out;
}

export function decodePage(p: SignalPage): Chunk {
  return { channels: p.channels, fs: p.fs, data: p.data.map((row) => decodeRow(row, p.scale)) };
}

export class SignalCache {
  private chunks = new Map<string, Chunk>();
  private inflight = new Map<string, Promise<Chunk>>();
  private code: string;
  private duration: number;

  constructor(code: string, duration: number) {
    this.code = code;
    this.duration = duration;
  }

  private key(montage: string, idx: number) {
    return `${montage}|${idx}`;
  }

  private fetchChunk(montage: string, idx: number): Promise<Chunk> {
    const k = this.key(montage, idx);
    const hit = this.chunks.get(k);
    if (hit) {
      // LRU touch
      this.chunks.delete(k);
      this.chunks.set(k, hit);
      return Promise.resolve(hit);
    }
    const pending = this.inflight.get(k);
    if (pending) return pending;
    const url = `/api/studies/${encodeURIComponent(this.code)}/signal?start=${idx * CHUNK_S}&dur=${CHUNK_S}&montage=${encodeURIComponent(montage)}`;
    const p = get<SignalPage>(url)
      .then((page) => {
        const c = decodePage(page);
        this.chunks.set(k, c);
        while (this.chunks.size > MAX_CHUNKS) {
          const oldest = this.chunks.keys().next().value;
          if (oldest === undefined) break;
          this.chunks.delete(oldest);
        }
        return c;
      })
      .finally(() => this.inflight.delete(k));
    this.inflight.set(k, p);
    return p;
  }

  private chunkRange(start: number, dur: number): number[] {
    const end = Math.min(this.duration, start + dur);
    const a = Math.floor(Math.max(0, start) / CHUNK_S);
    const b = Math.max(a, Math.ceil(end / CHUNK_S) - 1);
    const out: number[] = [];
    for (let i = a; i <= b; i++) out.push(i);
    return out;
  }

  has(montage: string, start: number, dur: number): boolean {
    return this.chunkRange(start, dur).every((i) => this.chunks.has(this.key(montage, i)));
  }

  async window(montage: string, start: number, dur: number): Promise<Window> {
    const idxs = this.chunkRange(start, dur);
    const chunks = await Promise.all(idxs.map((i) => this.fetchChunk(montage, i)));
    return assemble(chunks, idxs[0] * CHUNK_S, start, dur);
  }

  prefetch(montage: string, start: number, dur: number): void {
    if (start < 0 || start >= this.duration) return;
    for (const i of this.chunkRange(start, dur)) {
      void this.fetchChunk(montage, i).catch(() => undefined);
    }
  }
}

/** Assemble consecutive chunks (first chunk starting at chunk0Start seconds) into [start, start+dur). */
export function assemble(chunks: Chunk[], chunk0Start: number, start: number, dur: number): Window {
  const first = chunks[0];
  const fs = first.fs;
  const nCh = first.channels.length;
  const want = Math.round(dur * fs);
  const offset = Math.round((start - chunk0Start) * fs);
  const data: Float32Array[] = [];
  let n = 0;
  for (let c = 0; c < nCh; c++) {
    const out = new Float32Array(want);
    let w = 0;
    let skip = offset;
    for (const ch of chunks) {
      const row = ch.data[c];
      if (!row) continue;
      if (skip >= row.length) {
        skip -= row.length;
        continue;
      }
      const take = Math.min(row.length - skip, want - w);
      out.set(row.subarray(skip, skip + take), w);
      w += take;
      skip = 0;
      if (w >= want) break;
    }
    // remove DC offset so traces sit on their baselines
    let sum = 0;
    for (let i = 0; i < w; i++) sum += out[i];
    const mean = w ? sum / w : 0;
    for (let i = 0; i < w; i++) out[i] -= mean;
    data.push(out);
    n = Math.max(n, w);
  }
  return { start, dur, fs, channels: first.channels, data, n };
}
