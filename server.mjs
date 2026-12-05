#!/usr/bin/env node
// Host server for the karaoke app. Phone requests use a separate listener.
// Spotify only accepts loopback *IP* redirect URIs, so we bind to 127.0.0.1.
//   node server.mjs            -> http://127.0.0.1:8888
//   PORT=9000 node server.mjs
import { createServer } from 'node:http';
import { readFile, stat, writeFile, mkdir, rename } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.env.PORT || 8888);
const HOST = process.env.HOST || '127.0.0.1';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttml': 'application/ttml+xml; charset=utf-8',
  '.lrc': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json',
};

// Never serve these, even though they live in the project folder.
const BLOCKED = [/^\/\.git(\/|$)/, /^\/node_modules(\/|$)/, /^\/\.env/, /^\/data(\/|$)/];

// ---------------------------------------------------------------------------
// Apple Music lyrics proxy (opt-in). Apple has no public lyrics API; this
// forwards read-only catalog/lyrics GETs to Apple's web-player API using the
// public web-player developer token plus the user's OWN media-user-token
// (sent by the browser in `x-apple-music-user-token`, never stored here).
const AM_API = 'https://amp-api.music.apple.com';
const AM_ALLOWED = /^\/v1\/(me\/storefront|catalog\/[a-z]{2}\/(songs|search)(\/[A-Za-z0-9.]+(\/(syllable-lyrics|lyrics))?)?)$/;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
let amToken = null; // { token, fetchedAt }

async function appleDevToken(force = false) {
  if (!force && amToken && Date.now() - amToken.fetchedAt < 12 * 3600e3) return amToken.token;
  const html = await (await fetch('https://music.apple.com/us/browse', { headers: { 'User-Agent': UA } })).text();
  const scripts = [...new Set(html.match(/\/assets\/index[~-][\w.-]+\.js/g) || [])];
  for (const s of scripts) {
    const js = await (await fetch(`https://music.apple.com${s}`, { headers: { 'User-Agent': UA } })).text();
    const jwts = js.match(/eyJ[\w-]{20,}\.[\w-]{20,}\.[\w-]{20,}/g) || [];
    // Prefer the web player's own key ("WebPlayKid"); otherwise any working one.
    const ranked = jwts.sort((a, b) => Number(kid(b) === 'WebPlayKid') - Number(kid(a) === 'WebPlayKid'));
    if (ranked.length) {
      amToken = { token: ranked[0], fetchedAt: Date.now() };
      return amToken.token;
    }
  }
  throw new Error('Could not obtain an Apple Music web token');
}
function kid(jwt) {
  try { return JSON.parse(Buffer.from(jwt.split('.')[0], 'base64url').toString()).kid; } catch { return null; }
}

async function appleProxy(req, res, url) {
  const path = url.pathname.slice('/api/apple'.length);
  if (req.method !== 'GET' || !AM_ALLOWED.test(path)) return send(res, 403, 'Not allowed');
  const userToken = req.headers['x-apple-music-user-token'];
  const doFetch = async (force) => fetch(`${AM_API}${path}${url.search}`, {
    headers: {
      Authorization: `Bearer ${await appleDevToken(force)}`,
      Origin: 'https://music.apple.com',
      Referer: 'https://music.apple.com/',
      'User-Agent': UA,
      ...(userToken ? { 'media-user-token': String(userToken) } : {}),
    },
  });
  try {
    let r = await doFetch(false);
    if (r.status === 401 && !userToken) r = await doFetch(true);
    else if (r.status === 401) {
      // Could be an expired dev token or a bad user token: retry once with a fresh dev token.
      const r2 = await doFetch(true);
      if (r2.status !== 401) r = r2;
    }
    const body = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch (err) {
    send(res, 502, `Apple Music proxy error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Durable app storage: data/storage.json (tokens, queue, prefs, offsets).
// Only same-origin requests from this app are accepted: the custom header
// forces a CORS preflight that we never approve, and Host/Origin are checked
// (protects against other websites and DNS rebinding).
const DATA_DIR = join(ROOT, 'data');
const STORE_FILE = join(DATA_DIR, 'storage.json');
const QUEUE_KEY = 'queue.v1';
let storeCache = null;
let writeChain = Promise.resolve();
let queueRev = 1;
let lastGuestAdded = null;
const sseClients = new Set();

function broadcastQueue({ rev, queue, sourceClientId = null, guestAdded = null }) {
  const payload = `event: queue\ndata: ${JSON.stringify({ rev, queue: queue ?? null, sourceClientId, guestAdded })}\n\n`;
  for (const res of [...sseClients]) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

setInterval(() => {
  for (const res of [...sseClients]) {
    try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
  }
}, 20_000).unref();

async function loadStore() {
  if (storeCache) return storeCache;
  try { storeCache = JSON.parse(await readFile(STORE_FILE, 'utf8')); }
  catch { storeCache = {}; }
  return storeCache;
}

function saveStore() {
  writeChain = writeChain.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = `${STORE_FILE}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(storeCache, null, 2), { mode: 0o600 });
    await rename(tmp, STORE_FILE);
  }).catch((err) => console.error('[storage] write failed:', err.message));
  return writeChain;
}

function sameHost(req) {
  const host = req.headers.host || '';
  if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) return false;
  return true;
}

function sameOrigin(req) {
  return sameHost(req) && req.headers['x-karaoke'] === '1';
}

function sameOriginEventSource(req) {
  if (!sameHost(req)) return false;
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin') return false;
  return true;
}

async function addGuestSong(track, singer) {
  const data = await loadStore();
  const prev = data[QUEUE_KEY] && Array.isArray(data[QUEUE_KEY].upcoming)
    ? data[QUEUE_KEY]
    : { current: null, upcoming: [], history: [] };
  const cleanTrack = { ...track, file: undefined };
  const entry = {
    qid: 'q_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    track: cleanTrack,
    singer: typeof singer === 'string' ? singer.trim().slice(0, 60) : '',
    addedAt: Date.now(),
  };
  const next = {
    current: prev.current || null,
    upcoming: [...prev.upcoming, entry],
    history: Array.isArray(prev.history) ? prev.history : [],
  };
  data[QUEUE_KEY] = next;
  queueRev++;
  const rev = queueRev;
  const guestAdded = {
    rev,
    qid: entry.qid,
    title: cleanTrack.title || '',
    singer: entry.singer,
    pos: next.upcoming.length,
  };
  lastGuestAdded = guestAdded;
  broadcastQueue({
    rev,
    queue: next,
    guestAdded,
  });
  await saveStore();
  return { queue: next, entry, rev };
}

async function readBody(req, limit = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('Payload too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function storageApi(req, res) {
  if (!sameOrigin(req)) return send(res, 403, 'Forbidden');
  const data = await loadStore();
  if (req.method === 'GET') {
    const resHeaders = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Karaoke-Queue-Rev': String(queueRev),
    };
    if (lastGuestAdded && lastGuestAdded.rev === queueRev) {
      resHeaders['X-Karaoke-Last-Guest'] = encodeURIComponent(JSON.stringify(lastGuestAdded));
    }
    res.writeHead(200, resHeaders);
    return res.end(JSON.stringify(data));
  }
  if (req.method === 'PATCH') {
    let patch;
    try { patch = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, e.message); }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return send(res, 400, 'Expected an object');
    const hasQueue = Object.prototype.hasOwnProperty.call(patch, QUEUE_KEY);
    let queueConflict = false;
    let queueUpdated = false;
    let changed = false;
    if (hasQueue) {
      const rawRev = req.headers['x-karaoke-queue-rev'];
      const expectedRev = typeof rawRev === 'string' && /^\d+$/.test(rawRev) ? Number(rawRev) : NaN;
      if (expectedRev !== queueRev) {
        queueConflict = true;
      } else {
        const v = patch[QUEUE_KEY];
        if (v === null) delete data[QUEUE_KEY];
        else data[QUEUE_KEY] = v;
        queueRev++;
        queueUpdated = true;
        changed = true;
      }
    }
    for (const [k, v] of Object.entries(patch)) {
      if (k === QUEUE_KEY) continue;
      if (v === null) delete data[k];
      else data[k] = v;
      changed = true;
    }
    const rev = queueRev;
    if (queueUpdated) {
      const sourceClientId = typeof req.headers['x-karaoke-client-id'] === 'string'
        ? req.headers['x-karaoke-client-id'].slice(0, 128)
        : null;
      broadcastQueue({ rev, queue: data[QUEUE_KEY] || null, sourceClientId });
    }
    if (changed) await saveStore();
    if (queueConflict) {
      res.writeHead(409, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Karaoke-Queue-Rev': String(rev),
      });
      return res.end(JSON.stringify({ error: 'queueConflict', rev, queue: data[QUEUE_KEY] || null }));
    }
    res.writeHead(204, { 'X-Karaoke-Queue-Rev': String(rev) });
    return res.end();
  }
  send(res, 405, 'Method not allowed');
}

async function eventsApi(req, res) {
  if (req.method !== 'GET') return send(res, 405, 'Method not allowed');
  if (!sameOriginEventSource(req)) return send(res, 403, 'Forbidden');
  const data = await loadStore();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  sseClients.add(res);
  const cleanup = () => sseClients.delete(res);
  res.on('close', cleanup);
  res.write(`event: queue\ndata: ${JSON.stringify({ rev: queueRev, queue: data[QUEUE_KEY] || null, sourceClientId: null, guestAdded: null })}\n\n`);
}

let guests;
if (process.env.KARAOKE_GUEST_URL) {
  const { startGuestServer } = await import('./guest-server.mjs');
  const port = Number(process.env.KARAOKE_GUEST_PORT || 8889);
  const index = await readFile(join(ROOT, 'index.html'), 'utf8');
  const language = process.env.KARAOKE_GUEST_LANG || index.match(/data-default-language="([a-z]+)"/)?.[1];
  guests = await startGuestServer({
    publicOrigin: process.env.KARAOKE_GUEST_URL,
    port,
    readBody,
    language,
    readQueue: async () => (await loadStore())[QUEUE_KEY],
    addQueueEntry: addGuestSong,
  });
  console.log(`  Karaoke guest requests: ${guests.url} (listener on 127.0.0.1:${port})`);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || HOST}`);
    if (url.pathname === '/api/guest-host') {
      if (!sameOrigin(req)) return send(res, 403, 'Forbidden');
      if (!guests) return send(res, 404, 'Guest requests are disabled');
      let body;
      if (req.method === 'POST') body = JSON.parse(await readBody(req, 512 * 1024));
      else if (req.method !== 'GET') return send(res, 405, 'Method not allowed');
      const data = body
        ? { jobs: guests.exchange(body), queueRev, isOwner: guests.isOwner(body.owner), lastGuestAdded }
        : { url: guests.url, directUrl: guests.directUrl, image: guests.image, queueRev, lastGuestAdded };
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(data));
    }
    if (url.pathname === '/api/events') return eventsApi(req, res);
    if (url.pathname === '/api/storage') return storageApi(req, res);
    if (url.pathname.startsWith('/api/apple/')) return appleProxy(req, res, url);
    if (url.pathname === '/api/health') {
      const index = await stat(join(ROOT, 'index.html')).catch(() => null);
      return index?.isFile() ? send(res, 200, 'ok') : send(res, 503, 'Karaoke files unavailable');
    }
    let path = decodeURIComponent(url.pathname);
    if (BLOCKED.some((re) => re.test(path))) return send(res, 404, 'Not found');

    let file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT)) return send(res, 403, 'Forbidden');

    let info = await stat(file).catch(() => null);
    if (info?.isDirectory()) {
      file = join(file, 'index.html');
      info = await stat(file).catch(() => null);
    }
    // SPA fallback (e.g. /callback for the Spotify OAuth redirect).
    if (!info && !extname(path)) {
      file = join(ROOT, 'index.html');
      info = await stat(file).catch(() => null);
    }
    if (!info) return send(res, 404, 'Not found');

    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    send(res, 500, String(err?.message || err));
  }
});

function send(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`\n  🎤  Karaoke is running at  ${url}\n`);
  console.log(`  Spotify redirect URI:      ${url}/callback\n`);
});
