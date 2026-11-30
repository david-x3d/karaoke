// Shared fetch helper for lyric providers: timeout, abort chaining, 429 back-off.

export class HttpError extends Error {
  constructor(message, status = 0, retryAfterMs = 0) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const cooldown = new Map(); // origin → timestamp until which we must not call

export function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

export function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => { clearTimeout(t); reject(abortError()); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryAfter(res) {
  const raw = res.headers.get('retry-after');
  if (!raw) return 10000;
  const s = Number(raw);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) ? Math.max(1000, ms) : 10000;
}

/**
 * fetch + read body. Resolves for any status except 429; the body is read inside
 * the timeout. Waits out short rate limits (≤ maxWaitMs) once.
 * @returns {Promise<{status:number, ok:boolean, text:string, headers:Headers}>}
 */
export async function request(url, { signal, headers, method = 'GET', timeoutMs = 12000, maxWaitMs = 5000 } = {}) {
  const origin = new URL(url).origin;
  for (let attempt = 0; ; attempt++) {
    const left = (cooldown.get(origin) || 0) - Date.now();
    if (left > maxWaitMs) throw new HttpError(`Rate limited by ${origin}`, 429, left);
    if (left > 0) await wait(left, signal);
    if (signal?.aborted) throw abortError();

    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method, headers, signal: ctl.signal });
      if (res.status === 429) {
        const ms = retryAfter(res);
        cooldown.set(origin, Date.now() + ms);
        if (attempt === 0 && ms <= maxWaitMs) continue;
        throw new HttpError(`Rate limited by ${origin}`, 429, ms);
      }
      const text = method === 'HEAD' ? '' : await res.text();
      return { status: res.status, ok: res.ok, text, headers: res.headers };
    } catch (err) {
      if (signal?.aborted) throw abortError();
      if (err instanceof HttpError) throw err;
      throw new HttpError(`Request failed: ${url} (${err?.message || err})`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** Spotify track id for a Track, or null. */
export function spotifyId(track) {
  const id = track?.provider === 'spotify' ? track.id : track?.key?.match(/^spotify:(.+)$/)?.[1];
  return /^[A-Za-z0-9]{22}$/.test(id || '') ? id : null;
}

export const normalizeIsrc = (s) => String(s || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
