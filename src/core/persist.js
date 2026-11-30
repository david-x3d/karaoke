// Persistence helpers. Every access is guarded: storage can be unavailable.
//
// `local` is a synchronous key/value API backed by localStorage AND mirrored to
// the local server (data/storage.json in the project folder), so tokens, the
// queue, preferences and lyric offsets survive browser data wipes, private
// windows and switching browsers. Call `hydrate()` once at startup (main.js)
// before reading anything.
const NS = 'karaoke:';
const SERVER = '/api/storage';
const mem = new Map();           // fallback when localStorage is unavailable
const dirty = new Map();         // key -> value|undefined (undefined = delete)
let flushTimer = null;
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

function queueSync(key, value) {
  if (!serverOk) return;
  dirty.set(key, value);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, 400);
}

async function flush() {
  if (!dirty.size) return;
  const patch = Object.fromEntries([...dirty].map(([k, v]) => [k, v === undefined ? null : v]));
  dirty.clear();
  try {
    const res = await fetch(SERVER, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Karaoke': '1' },
      body: JSON.stringify(patch),
      keepalive: JSON.stringify(patch).length < 60000,
    });
    if (res.status === 404) serverOk = false; // served by a plain static server
  } catch { /* offline: localStorage still has it */ }
}

/** Write pending changes to the server now (e.g. before reloading the page). */
export function flushStorage() {
  clearTimeout(flushTimer);
  return flush();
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
