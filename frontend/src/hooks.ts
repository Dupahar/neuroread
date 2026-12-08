import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage, get, isAbort } from './api';

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  status: number | null;
  loading: boolean;
  /** `background` marks automatic polls (sent as X-Background so they don't keep the session alive). */
  reload: (opts?: { silent?: boolean; background?: boolean }) => Promise<void>;
  setData: (fn: T | null | ((prev: T | null) => T | null)) => void;
}

/** GET a resource; `path = null` skips. `reload({silent:true})` refreshes without showing a loading state. */
export function useApi<T>(path: string | null): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(!!path);
  const ctlRef = useRef<AbortController | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;

  const load = useCallback(async (opts?: { silent?: boolean; background?: boolean }) => {
    const p = pathRef.current;
    if (!p) return;
    ctlRef.current?.abort();
    const ctl = new AbortController();
    ctlRef.current = ctl;
    if (!opts?.silent) setLoading(true);
    try {
      const r = await get<T>(p, ctl.signal, opts?.background);
      if (ctl.signal.aborted) return;
      setData(r);
      setError(null);
      setStatus(200);
    } catch (e) {
      if (isAbort(e) || ctl.signal.aborted) return;
      // keep stale data on silent refresh failures
      if (!opts?.silent) setError(errorMessage(e));
      setStatus(e instanceof ApiError ? e.status : null);
    } finally {
      if (!ctl.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    setData(null);
    setError(null);
    void load();
    return () => ctlRef.current?.abort();
  }, [path, load]);

  return { data, error, status, loading, reload: load, setData };
}

/** setInterval that always calls the latest callback; `ms = null` pauses. Skips while the tab is hidden. */
export function useInterval(fn: () => void, ms: number | null) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (ms == null) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') ref.current();
    }, ms);
    return () => window.clearInterval(id);
  }, [ms]);
}

/** Re-render periodically so relative times ("5 min ago") stay fresh. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    const prev = document.title;
    document.title = title ? `${title} · NeuroRead` : 'NeuroRead';
    return () => {
      document.title = prev;
    };
  }, [title]);
}
