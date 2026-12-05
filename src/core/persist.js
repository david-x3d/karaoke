// Persistence helpers. Every access is guarded: storage can be unavailable.
//
// `local` is a synchronous key/value API backed by localStorage AND mirrored to
// the local server (data/storage.json in the project folder), so tokens, the
// queue, preferences and lyric offsets survive browser data wipes, private
// windows and switching browsers. Call `hydrate()` once at startup (main.js)
// before reading anything.
const NS = 'karaoke:';
const SERVER = '/api/storage';
const EVENTS = '/api/events';
const QUEUE_KEY = 'queue.v1';
const CLIENT_ID = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const mem = new Map();           // fallback when localStorage is unavailable
const dirty = new Map();         // key -> value|undefined (undefined = delete)
const queueSyncListeners = new Set();
const seenGuestQids = new Set();
let flushTimer = null;
let flushInFlight = null;
let eventSource = null;
let queueRev = 0;
let serverOk = typeof location !== 'undefined' && /^https?:$/.test(location.protocol);

function lsGet(key) {
  try { return localStorage.getItem(NS + key); } catch { return mem.has(key) ? mem.get(key) : null; }
}
function lsSet(key, raw) {
  try { localStorage.setItem(NS + key, raw); } catch { mem.set(key, raw); }
}
function lsRemove(key) {
  try { localStorage.removeItem(NS + key); } catch { /* ignore */ }
  mem.delete(key);
}

function readRevHeader(res) {
  const raw = res?.headers?.get?.('X-Karaoke-Queue-Rev');
  const rev = Number(raw);
  return Number.isSafeInteger(rev) && rev > 0 ? rev : 0;
}

function notifyQueueSync(queue, meta) {
  for (const fn of [...queueSyncListeners]) {
    try { fn(queue, meta); } catch (e) { console.error('[persist] queue sync listener failed', e); }
  }
}

function takeGuestAdded(guestAdded) {
  if (!guestAdded?.qid) return null;
  if (seenGuestQids.has(guestAdded.qid)) return null;
  seenGuestQids.add(guestAdded.qid);
  if (seenGuestQids.size > 200) seenGuestQids.delete(seenGuestQids.values().next().value);
  return guestAdded;
}

function applyServerQueue(queue, { rev, guestAdded = null }) {
  if (Number.isSafeInteger(rev) && rev > queueRev) queueRev = rev;
  if (queue == null) lsRemove(QUEUE_KEY);
  else {
    try { lsSet(QUEUE_KEY, JSON.stringify(queue)); } catch { /* ignore */ }
  }
  notifyQueueSync(queue, { rev: queueRev, guestAdded: takeGuestAdded(guestAdded) });
}

function ensureEventStream() {
  if (!serverOk || eventSource || typeof EventSource === 'undefined' || !queueSyncListeners.size) return;
  try {
    const es = new EventSource(EVENTS);
    es.addEventListener('queue', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      const rev = Number(msg?.rev);
      if (!Number.isSafeInteger(rev)) return;
      if (rev < queueRev) return;
      if (rev === queueRev) {
        const freshGuest = takeGuestAdded(msg.guestAdded || null);
        if (freshGuest && !dirty.has(QUEUE_KEY)) {
          notifyQueueSync(msg.queue ?? local.get(QUEUE_KEY), { rev, guestAdded: freshGuest });
        }
        return;
      }
      queueRev = rev;
      if (msg.sourceClientId && msg.sourceClientId === CLIENT_ID) return;
      if (dirty.has(QUEUE_KEY)) return;
      applyServerQueue(msg.queue ?? null, { rev, guestAdded: msg.guestAdded || null });
    });
    eventSource = es;
  } catch { /* ignore */ }
}

function scheduleFlush(immediate = false) {
  if (!serverOk) return;
  clearTimeout(flushTimer);
  if (immediate) {
    flushTimer = null;
    void runFlush();
  } else {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void runFlush();
    }, 400);
  }
}

function queueSync(key, value) {
  if (!serverOk) return;
  dirty.set(key, value);
  scheduleFlush(key === QUEUE_KEY);
}

function runFlush() {
  if (flushInFlight) return flushInFlight;
  flushInFlight = (async () => {
    try {
      while (dirty.size > 0 && serverOk) {
        const patch = Object.fromEntries([...dirty].map(([k, v]) => [k, v === undefined ? null : v]));
        dirty.clear();
        const hasQueue = Object.prototype.hasOwnProperty.call(patch, QUEUE_KEY);
        const body = JSON.stringify(patch);
        const headers = {
          'Content-Type': 'application/json',
          'X-Karaoke': '1',
          'X-Karaoke-Client-Id': CLIENT_ID,
        };
        if (hasQueue) headers['X-Karaoke-Queue-Rev'] = String(queueRev);
        try {
          const res = await fetch(SERVER, {
            method: 'PATCH',
            headers,
            body,
            keepalive: body.length < 60000,
          });
          if (res.status === 404) {
            serverOk = false;
            return;
          }
          const rev = readRevHeader(res);
          if (rev > queueRev) queueRev = rev;
          if (res.status === 409 && hasQueue) {
            const payload = await res.json().catch(() => null);
            const serverRev = Number(payload?.rev);
            if (Number.isSafeInteger(serverRev) && serverRev > queueRev) queueRev = serverRev;
            if (payload && 'queue' in payload && !dirty.has(QUEUE_KEY)) {
              applyServerQueue(payload.queue ?? null, { rev: queueRev, guestAdded: null });
            }
          }
        } catch {
          /* offline: localStorage still has it */
          return;
        }
      }
    } finally {
      flushInFlight = null;
    }
  })();
  return flushInFlight;
}

/** Write pending changes to the server now (e.g. before reloading the page). */
export async function flushStorage() {
  clearTimeout(flushTimer);
  flushTimer = null;
  while (flushInFlight || (dirty.size > 0 && serverOk)) {
    const prev = flushInFlight;
    if (prev) await prev;
    if (dirty.size > 0 && serverOk) await runFlush();
    else break;
  }
}

export function getQueueRev() {
  return queueRev;
}

export function subscribeQueueSync(fn) {
  queueSyncListeners.add(fn);
  ensureEventStream();
  return () => {
    queueSyncListeners.delete(fn);
    if (!queueSyncListeners.size && eventSource) {
      eventSource.close();
      eventSource = null;
    }
  };
}

export async function syncQueueFromServer({ guestAdded = null } = {}) {
  if (!serverOk || dirty.has(QUEUE_KEY) || flushInFlight) return false;
  try {
    const res = await fetch(SERVER, { headers: { 'X-Karaoke': '1' } });
    if (!res.ok) return false;
    const rev = readRevHeader(res);
    if (!rev || dirty.has(QUEUE_KEY)) return false;
    let resolvedGuest = guestAdded?.rev === rev ? guestAdded : null;
    if (!resolvedGuest) {
      const rawGuest = res.headers.get('X-Karaoke-Last-Guest');
      if (rawGuest) {
        try { resolvedGuest = JSON.parse(decodeURIComponent(rawGuest)); } catch { /* ignore */ }
      }
    }
    if (rev < queueRev) return false;
    if (rev === queueRev) {
      const freshGuest = resolvedGuest?.rev === rev ? takeGuestAdded(resolvedGuest) : null;
      if (freshGuest) {
        notifyQueueSync(local.get(QUEUE_KEY), { rev, guestAdded: freshGuest });
        return true;
      }
      return false;
    }
    const all = await res.json();
    if (dirty.has(QUEUE_KEY)) return false;
    applyServerQueue(all?.[QUEUE_KEY] ?? null, {
      rev,
      guestAdded: resolvedGuest?.rev === rev ? resolvedGuest : null,
    });
    return true;
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { flushStorage(); });
}

/** Pull server-side storage into localStorage (server wins). */
export async function hydrate({ timeoutMs = 1500 } = {}) {
  if (!serverOk) return false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(SERVER, { headers: { 'X-Karaoke': '1' }, signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) { serverOk = res.status !== 404; return false; }
    const rev = readRevHeader(res);
    if (rev > queueRev) queueRev = rev;
    const all = await res.json();
    const serverKeys = new Set(Object.keys(all));
    for (const [k, v] of Object.entries(all)) lsSet(k, JSON.stringify(v));
    // Push anything only this browser knows about (first run with server storage).
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const full = localStorage.key(i);
        if (!full?.startsWith(NS)) continue;
        const k = full.slice(NS.length);
        if (!serverKeys.has(k)) queueSync(k, JSON.parse(localStorage.getItem(full)));
      }
    } catch { /* ignore */ }
    ensureEventStream();
    return true;
  } catch {
    return false;
  }
}

export const local = {
  get(key, fallback = null) {
    try {
      const raw = lsGet(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { lsSet(key, JSON.stringify(value)); } catch { /* unserializable */ }
    queueSync(key, value);
  },
  remove(key) {
    lsRemove(key);
    queueSync(key, undefined);
  },
};

// --- IndexedDB key/value with TTL (used for lyrics cache) -------------------
let dbPromise = null;
function db() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open('karaoke', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbPromise;
}

export const idb = {
  async get(key) {
    const d = await db();
    if (!d) return null;
    return new Promise((resolve) => {
      try {
        const r = d.transaction('kv').objectStore('kv').get(key);
        r.onsuccess = () => {
          const v = r.result;
          if (!v) return resolve(null);
          if (v.expires && v.expires < Date.now()) return resolve(null);
          resolve(v.value);
        };
        r.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  },
  async set(key, value, ttlMs = 0) {
    const d = await db();
    if (!d) return;
    try {
      d.transaction('kv', 'readwrite').objectStore('kv')
        .put({ value, expires: ttlMs ? Date.now() + ttlMs : 0 }, key);
    } catch { /* ignore */ }
  },
  async del(key) {
    const d = await db();
    if (!d) return;
    try { d.transaction('kv', 'readwrite').objectStore('kv').delete(key); } catch { /* ignore */ }
  },
};
