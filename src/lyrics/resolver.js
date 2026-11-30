// Provider chain, validation, caching, search-badge probing and user offsets.

import { idb, local } from '../core/persist.js';
import { SYNC_RANK, localizeSource } from './model.js';
import { t } from '../core/i18n.js';
import user, { saveUserLyrics, removeUserLyrics } from './providers/user.js';
import apple, { appleEnabled, appleCacheTag, probe as probeApple } from './providers/apple.js';
import amll, { hasEntry } from './providers/amll.js';
import unison from './providers/unison.js';
import lrclib, { probe as probeLrclib } from './providers/lrclib.js';
import { abortError, wait } from './providers/http.js';

export { saveUserLyrics, removeUserLyrics };

const DAY = 24 * 3600e3;
const TTL = { hit: 14 * DAY, miss: DAY, degraded: 10 * 60e3 };
const PRIORITY = { apple: 0, amll: 1, unison: 2, lrclib: 3 };
const PROVIDER_TIMEOUT = 45000;
const TIMEOUTS = { apple: 15000 }; // runs first: must not stall the others

// --- Apple token problems ------------------------------------------------------
/**
 * Last Apple Music failure, or null: {message, status, tokenRejected, at}.
 * Cleared by a later successful Apple request or a token change.
 */
export let lastAppleError = null;
let appleErrorTag = null;

function noteApple(error) {
  appleErrorTag = error ? appleCacheTag() : null;
  lastAppleError = error ? {
    message: error.message,
    status: error.status ?? 0,
    tokenRejected: !!error.tokenRejected,
    at: Date.now(),
  } : null;
}

/** `lastAppleError`, dropped first if the token has changed since. */
export function getLastAppleError() {
  if (lastAppleError && appleErrorTag !== appleCacheTag()) noteApple(null);
  return lastAppleError;
}

// --- cache (memory + IndexedDB) -------------------------------------------------
// Keys include a generation (bumped by clearLyricsCache) and the Apple token
// fingerprint, so enabling or changing the token takes effect immediately.
// Read lazily: persisted storage is hydrated after this module is imported.
const memory = new Map();
const generation = () => Number(local.get('lyricsCacheGen', 0)) || 0;
const cacheKey = (kind, key) => `lyrics:${kind}:v1.${generation()}.${appleCacheTag()}:${key}`;

async function cacheGet(k) {
  const hit = memory.get(k);
  if (hit) {
    if (hit.expires > Date.now()) return hit;
    memory.delete(k);
  }
  const stored = await idb.get(k);
  if (stored && stored.expires > Date.now()) { memory.set(k, stored); return stored; }
  return null;
}

async function cacheSet(k, value, ttl) {
  const entry = { value, expires: Date.now() + ttl };
  memory.set(k, entry);
  if (memory.size > 600) memory.delete(memory.keys().next().value);
  await idb.set(k, entry, ttl);
}

export function clearLyricsCache() {
  memory.clear();
  local.set('lyricsCacheGen', Math.max(Date.now(), generation() + 1));
}

// --- per-track user offset ----------------------------------------------------
const offsets = new Map();
const offsetKey = (key) => `lyricsOffset:${key}`;

export function getOffset(trackKey) {
  return offsets.get(trackKey) ?? (Number(local.get(offsetKey(trackKey), 0)) || 0);
}

export function setOffset(trackKey, ms) {
  const v = Number.isFinite(ms) ? Math.round(ms) : 0;
  offsets.set(trackKey, v);
  if (v) local.set(offsetKey(trackKey), v);
  else local.remove(offsetKey(trackKey));
}

/** What callers get: the user's offset and attribution in the current language. */
const withOffset = (lyrics, key) =>
  (lyrics ? { ...lyrics, source: localizeSource(lyrics.source), offsetMs: getOffset(key) } : null);

// --- selection ----------------------------------------------------------------
/** Reject results that cannot belong to this recording. */
export function isPlausible(lyrics, track) {
  if (!lyrics) return false;
  if (!lyrics.lines.length) return !!lyrics.instrumental;
  const duration = track.durationMs;
  if (!duration || lyrics.sync === 'none') return true;
  const last = Math.max(...lyrics.lines.map((l) => l.end));
  if (last > duration + 8000) return false;
  return !(duration > 60000 && last < duration * 0.2);
}

// A weak match ranks below a confident result one level down.
const quality = (l) => SYNC_RANK[l.sync] - (l.source.weakMatch ? 1.5 : 0) +
  // Real (even unsynced) words beat an "instrumental" marker.
  (l.instrumental ? -0.1 : 0);

export function pickBest(results) {
  return results
    .filter(Boolean)
    .sort((a, b) => quality(b) - quality(a) || (PRIORITY[a.source.id] ?? 9) - (PRIORITY[b.source.id] ?? 9))[0] || null;
}

const isFinal = (l) => l?.sync === 'syllable' && !l.source.weakMatch;

async function runProvider(provider, track, signal, onProgress) {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(onAbort, TIMEOUTS[provider.id] ?? PROVIDER_TIMEOUT);
  const report = (status, extra) => {
    try { onProgress?.({ provider: provider.id, status, ...extra }); } catch (e) { console.error(e); }
  };
  report('start');
  try {
    if (signal.aborted) throw abortError();
    let lyrics = await provider.fetch(track, { signal: ctl.signal });
    if (provider === apple) noteApple(null);
    if (lyrics && !isPlausible(lyrics, track)) lyrics = null;
    report('done', { sync: lyrics?.sync ?? null, lyrics: withOffset(lyrics, track.key) });
    return { lyrics, failed: false };
  } catch (error) {
    if (!signal.aborted) {
      if (provider === apple) {
        const timedOut = ctl.signal.aborted;
        noteApple(timedOut ? new Error(t('apple.timeout')) : error);
      }
      report('error', { error, ...(error.tokenRejected ? { tokenRejected: true } : {}) });
    }
    return { lyrics: null, failed: true };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

async function search(track, signal, onProgress) {
  const inner = new AbortController();
  const onAbort = () => inner.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const found = [];
    // Highest priority first, one at a time; a confident syllable result ends it.
    for (const provider of appleEnabled() ? [apple, amll] : [amll]) {
      const r = await runProvider(provider, track, inner.signal, onProgress);
      if (signal?.aborted) throw abortError();
      found.push(r);
      if (isFinal(r.lyrics)) {
        return { best: r.lyrics, failed: found.some((x) => x.failed) };
      }
    }

    await new Promise((resolve) => {
      const others = [unison, lrclib];
      let open = others.length;
      for (const p of others) {
        runProvider(p, track, inner.signal, onProgress).then((r) => {
          if (inner.signal.aborted) return;
          found.push(r);
          if (isFinal(r.lyrics) || --open === 0) resolve();
        });
      }
      inner.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    if (signal?.aborted) throw abortError();
    return { best: pickBest(found.map((r) => r.lyrics)), failed: found.some((r) => r.failed) };
  } finally {
    inner.abort(); // cancel stragglers after an early stop
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Best available lyrics for a track, or null. Rejects with AbortError if aborted.
 * `force` skips the cached result. onProgress receives
 * {provider, status:'start'|'done'|'error', sync?, lyrics?, error?, tokenRejected?}.
 * @returns {Promise<import('./model.js').Lyrics|null>}
 */
export async function resolveLyrics(track, { signal, onProgress, force = false } = {}) {
  if (signal?.aborted) throw abortError();
  const own = await user.fetch(track);
  if (own) return withOffset(own, track.key);

  getLastAppleError();
  const key = cacheKey('result', track.key); // fixed now, even if the token changes meanwhile
  const cached = force ? null : await cacheGet(key);
  if (signal?.aborted) throw abortError();
  if (cached) return withOffset(cached.value, track.key);

  const { best, failed } = await search(track, signal, onProgress);
  // When a source failed, retry soon; never negative-cache an outage.
  const complete = !failed || isFinal(best);
  if (best) await cacheSet(key, best, complete ? TTL.hit : TTL.degraded);
  else if (!failed) await cacheSet(key, null, TTL.miss);
  return withOffset(best, track.key);
}

// --- search-result badges -------------------------------------------------------
const MAX_PARALLEL = 3;
const GAP_MS = 200;
const pending = new Map();
const queue = [];
let active = 0;
let nextStart = 0;

function pump() {
  while (active < MAX_PARALLEL && queue.length) {
    const job = queue.shift();
    active++;
    const delay = Math.max(0, nextStart - Date.now());
    nextStart = Date.now() + delay + GAP_MS;
    wait(delay).then(job).finally(() => { active--; pump(); });
  }
}

const schedule = (fn) => new Promise((resolve) => {
  queue.push(() => fn().then(resolve, () => resolve(null)));
  pump();
});

async function probeAppleLevel(track) {
  if (!appleEnabled()) return { level: null, failed: false };
  // Don't repeat a request we know will be rejected.
  const known = getLastAppleError();
  if (known?.tokenRejected && Date.now() - known.at < 60e3) return { level: null, failed: true };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUTS.apple);
  try {
    const level = await probeApple(track, { signal: ctl.signal });
    return { level, failed: false };
  } catch (error) {
    noteApple(error);
    return { level: null, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

async function runProbe(track, key) {
  const am = await probeAppleLevel(track);
  let failed = am.failed;
  const done = async (level) => {
    if (level) await cacheSet(key, level, failed ? TTL.degraded : TTL.hit);
    else if (!failed) await cacheSet(key, null, TTL.miss);
    return level;
  };
  try {
    if (await hasEntry(track)) return done('word'); // AMLL is word-timed or better
  } catch { failed = true; }
  if (am.level) return done(am.level);
  return done(await probeLrclib(track)); // throws on outage → not cached
}

/**
 * Cheap estimate of the available sync level for a search result.
 * @returns {Promise<import('./model.js').SyncLevel|null>}
 */
export async function probeLyrics(track) {
  const own = await user.fetch(track);
  if (own) return own.sync;
  const result = await cacheGet(cacheKey('result', track.key));
  if (result) return result.value?.sync ?? null;
  const key = cacheKey('probe', track.key);
  const probed = await cacheGet(key);
  if (probed) return probed.value;
  if (!pending.has(key)) {
    pending.set(key, schedule(() => runProbe(track, key)).finally(() => pending.delete(key)));
  }
  return pending.get(key);
}
