// Typed fetch wrapper for the NeuroRead API.
// - Session lives in an HttpOnly cookie (never readable here); we only read the non-secret CSRF cookie.
// - Unsafe methods send X-CSRF-Token (double-submit check on the server).
// - 401 (session ended / 2FA pending) and 428 (mandatory 2FA not set up) are broadcast as events so the
//   auth layer can route the user; every other error surfaces the backend's user-friendly `detail` verbatim.

export class ApiError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

export type AuthEventKind = 'expired' | 'mfa' | 'setup2fa';
export const AUTH_EVENT = 'nr:auth';

const SESSION_ENDED = 'Your session has ended';
const MFA_PENDING = 'Two-step verification required';

export function csrfToken(): string {
  const m = document.cookie.split(';').map((c) => c.trim()).find((c) => c.startsWith('nr_csrf='));
  return m ? decodeURIComponent(m.slice('nr_csrf='.length)) : '';
}

function emitAuth(kind: AuthEventKind) {
  window.dispatchEvent(new CustomEvent<AuthEventKind>(AUTH_EVENT, { detail: kind }));
}

const FALLBACK: Record<number, string> = {
  0: 'Cannot reach the NeuroRead server. Check your internet connection and try again.',
  403: 'You do not have permission to do this.',
  404: 'Not found.',
  413: 'The file is too large.',
  500: 'Something went wrong on the server. Please try again; if it keeps happening, contact your administrator.',
  502: 'The NeuroRead server is not responding. Please try again in a moment.',
  503: 'The NeuroRead server is temporarily unavailable. Please try again in a moment.',
};

export function fallbackMessage(status: number): string {
  return FALLBACK[status] ?? (status >= 500 ? FALLBACK[500] : `Request failed (${status}).`);
}

function parseDetail(body: unknown, status: number): string {
  if (body && typeof body === 'object' && 'detail' in body) {
    const d = (body as { detail: unknown }).detail;
    if (typeof d === 'string' && d.trim()) return d;
    if (Array.isArray(d)) return d.map((x) => (x && typeof x === 'object' && 'msg' in x ? String(x.msg) : String(x))).join('; ');
  }
  return fallbackMessage(status);
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Set for calls where a 401 means "wrong code/password", not "session ended" (login, sign...). */
  noAuthRedirect?: boolean;
  /** Automatic (interval) refresh: sends X-Background so it does not extend the server idle timer. */
  background?: boolean;
}

/** Handles 401/428 side effects. Returns true when the error was routed to the auth layer. */
export function handleAuthStatus(status: number, detail: string, noAuthRedirect?: boolean): boolean {
  if (status === 428) {
    emitAuth('setup2fa');
    return true;
  }
  if (status === 401 && !noAuthRedirect) {
    if (detail.startsWith(MFA_PENDING)) emitAuth('mfa');
    else emitAuth('expired');
    return true;
  }
  if (status === 401 && noAuthRedirect && detail.startsWith(SESSION_ENDED)) {
    emitAuth('expired');
    return true;
  }
  return false;
}

async function request(path: string, opts: RequestOptions = {}): Promise<Response> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (method !== 'GET') headers['X-CSRF-Token'] = csrfToken();
  if (opts.background) headers['X-Background'] = '1';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body, credentials: 'same-origin', signal: opts.signal, cache: 'no-store' });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, fallbackMessage(0));
  }
  if (!res.ok) {
    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      /* non-JSON error */
    }
    const detail = parseDetail(parsed, res.status);
    handleAuthStatus(res.status, detail, opts.noAuthRedirect);
    throw new ApiError(res.status, detail);
  }
  return res;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await request(path, opts);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const get = <T>(path: string, signal?: AbortSignal, background?: boolean) => api<T>(path, { signal, background });
export const post = <T>(path: string, body?: unknown, extra: Omit<RequestOptions, 'method' | 'body'> = {}) =>
  api<T>(path, { method: 'POST', body: body ?? {}, ...extra });
export const put = <T>(path: string, body?: unknown) => api<T>(path, { method: 'PUT', body: body ?? {} });
export const patch = <T>(path: string, body?: unknown) => api<T>(path, { method: 'PATCH', body: body ?? {} });
export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });

/** Download a file (e.g. signed PDF) through fetch so auth errors are handled and shown nicely. */
export async function download(path: string, fallbackName: string): Promise<void> {
  const res = await request(path, { method: 'GET' });
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const m = /filename="?([^";]+)"?/i.exec(cd);
  const name = m ? m[1] : fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Multipart upload via XHR so we can show real upload progress. */
export function uploadWithProgress<T>(
  path: string,
  form: FormData,
  onProgress: (fraction: number) => void,
): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<T>((resolve, reject) => {
    xhr.open('POST', path, true);
    xhr.withCredentials = false; // same-origin: cookies are sent automatically
    xhr.setRequestHeader('X-CSRF-Token', csrfToken());
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.responseType = 'text';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as T);
      } else {
        const detail = parseDetail(body, xhr.status);
        handleAuthStatus(xhr.status, detail);
        reject(new ApiError(xhr.status, detail));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, fallbackMessage(0)));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    xhr.send(form);
  });
  return { promise, abort: () => xhr.abort() };
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.detail;
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}

export function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError';
}
