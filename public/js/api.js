// Fetch wrapper for the CronDNS REST API (see docs/API.md).
// - same-origin credentials (session cookie)
// - fetches + caches the CSRF token, sends it as x-csrf-token on mutations
// - retries once on a 403 CSRF failure after refetching the token
// - redirects to /login on 401 {code:"AUTH"} and /setup on 409 {code:"SETUP_REQUIRED"}
//   (pass { noRedirect: true } on the login/setup screens)

let csrfToken = null;
let csrfPromise = null;

export class ApiError extends Error {
  constructor(status, body) {
    super((body && body.error) || `Request failed (HTTP ${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.code = body && body.code;
    this.body = body;
  }
}

export async function getCsrfToken(force = false) {
  if (csrfToken && !force) return csrfToken;
  if (!csrfPromise || force) {
    csrfPromise = fetch('/api/csrf', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok) throw new ApiError(res.status, await safeJson(res));
        const data = await res.json();
        csrfToken = data.token;
        return csrfToken;
      })
      .finally(() => { csrfPromise = null; });
  }
  return csrfPromise;
}

async function safeJson(res) {
  const text = await res.text().catch(() => '');
  if (!text) return null;
  try { return JSON.parse(text); } catch { return { error: text.slice(0, 300) }; }
}

function isCsrfFailure(status, body) {
  if (status !== 403 || !body) return false;
  return body.code === 'CSRF' || body.code === 'EBADCSRFTOKEN' || /csrf/i.test(body.error || '');
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * api('/api/jobs')                                  GET
 * api('/api/jobs', { method: 'POST', body: {...} })  JSON body
 * api('/api/events', { query: { page: 2 } })
 */
export async function api(path, opts = {}, retried = false) {
  const method = (opts.method || 'GET').toUpperCase();
  let url = path;
  if (opts.query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, v);
    }
    const s = qs.toString();
    if (s) url += (url.includes('?') ? '&' : '?') + s;
  }

  const headers = { accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (MUTATING.has(method)) headers['x-csrf-token'] = await getCsrfToken();

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, { error: 'Network error — is the server reachable?', code: 'NETWORK' });
  }

  if (res.ok) {
    if (res.status === 204) return null;
    const ct = res.headers.get('content-type') || '';
    return ct.includes('application/json') ? res.json() : res.text();
  }

  const body = await safeJson(res);

  if (!retried && MUTATING.has(method) && isCsrfFailure(res.status, body)) {
    await getCsrfToken(true);
    return api(path, opts, true);
  }

  if (!opts.noRedirect) {
    if (res.status === 401 && body && body.code === 'AUTH') {
      location.assign('/login');
      return new Promise(() => {}); // never resolves; page is navigating away
    }
    if (res.status === 409 && body && body.code === 'SETUP_REQUIRED') {
      location.assign('/setup');
      return new Promise(() => {});
    }
  }

  throw new ApiError(res.status, body);
}

export const get = (path, query, extra) => api(path, { ...extra, query });
export const post = (path, body, extra) => api(path, { ...extra, method: 'POST', body: body ?? {} });
export const put = (path, body, extra) => api(path, { ...extra, method: 'PUT', body: body ?? {} });
export const patch = (path, body, extra) => api(path, { ...extra, method: 'PATCH', body: body ?? {} });
export const del = (path, body, extra) => api(path, { ...extra, method: 'DELETE', body });

/** Human-readable error text for toasts. */
export function errorMessage(err) {
  if (!err) return 'Unknown error';
  if (err instanceof ApiError) return err.message;
  return err.message || String(err);
}
