import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const TIMEOUT = 15_000;
const MAX_PENDING = 20;
const EMPTY_QUEUE = { current: null, upcoming: [], remaining: 0 };
const GUEST_PAGE = new URL('https://david-x3d.github.io/karaoke-join/');
const COVER_URL = /^https:\/\/i\.scdn\.co\/image\/[a-z0-9]+$/i;
const ASSETS = {
  '': ['request.html', 'text/html'],
  'request.js': ['request.js', 'text/javascript'],
  'request.css': ['request.css', 'text/css'],
};

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function publicQueueEntry(entry) {
  if (typeof entry?.title !== 'string') return null;
  return {
    title: entry.title.slice(0, 300),
    artists: Array.isArray(entry.artists)
      ? entry.artists.filter((name) => typeof name === 'string').slice(0, 10).map((name) => name.slice(0, 120))
      : [],
    cover: typeof entry.cover === 'string' && COVER_URL.test(entry.cover) ? entry.cover : null,
    singer: typeof entry.singer === 'string' ? entry.singer.slice(0, 60) : '',
  };
}

function publicQueueView(queue, mapEntry, total = queue.upcoming.length) {
  const count = Number.isSafeInteger(total) ? total : queue.upcoming.length;
  return {
    current: mapEntry(queue.current),
    upcoming: queue.upcoming.slice(0, 100).map(mapEntry).filter(Boolean),
    remaining: Math.max(0, count - 100),
  };
}

function storedQueueEntry(entry) {
  if (!entry?.track) return null;
  const { title, artists, artSmall, art } = entry.track;
  return publicQueueEntry({ title, artists, cover: artSmall || art, singer: entry.singer });
}

export async function startGuestServer({ publicOrigin, port, readBody, language, readQueue, addQueueEntry }) {
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') {
    throw new Error('KARAOKE_GUEST_URL must be an HTTPS origin');
  }

  const prefix = '/join/' + randomBytes(12).toString('base64url') + '/';
  const directUrl = new URL(prefix, origin).href;
  const page = new URL(GUEST_PAGE);
  page.hash = origin.host + prefix;
  if (language === 'de') page.hash += '?lang=de';
  const url = page.href;
  const { default: qr } = await import('qrcode');
  const image = await qr.toDataURL(url, { errorCorrectionLevel: 'M', width: 360 });
  const assets = new Map(await Promise.all(Object.entries(ASSETS).map(async ([route, [file, type]]) => [
    route, [await readFile(new URL('./guest/' + file, import.meta.url)), type],
  ])));
  const pending = new Map();
  const selections = new Map();
  const hosts = new Map(); // owner -> { ready, visible, protocol, seenAt }
  let hostReadyUntil = 0;
  let queueView = null;
  let exchangeOwner = null;
  let ownerUntil = 0;
  let searchBudget = 24;
  let lastRefill = Date.now();

  function pickOwner(now) {
    let bestId = null;
    let best = null;
    for (const [id, info] of hosts) {
      if (now - info.seenAt >= TIMEOUT) {
        hosts.delete(id);
        continue;
      }
      if (!best) {
        bestId = id;
        best = info;
        continue;
      }
      const rank = (entry, entryId) => [
        entry.ready ? 1 : 0,
        entry.protocol >= 2 ? 1 : 0,
        entry.visible ? 1 : 0,
        entryId === exchangeOwner ? 1 : 0,
        entry.seenAt,
      ];
      const a = rank(info, id);
      const b = rank(best, bestId);
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
          if (a[i] > b[i]) {
            bestId = id;
            best = info;
          }
          break;
        }
      }
    }
    return bestId;
  }

  function exchange({ owner, ready, visible = false, protocol = 1, results, lineup }) {
    const now = Date.now();
    if (typeof owner !== 'string' || !owner) return [];
    hosts.set(owner, {
      ready: Boolean(ready),
      visible: Boolean(visible),
      protocol: Number.isFinite(Number(protocol)) ? Number(protocol) : 1,
      seenAt: now,
    });
    const nextOwner = pickOwner(now);
    if (nextOwner !== exchangeOwner) {
      queueView = null;
      exchangeOwner = nextOwner;
    }
    let latestSeen = 0;
    let latestReady = 0;
    for (const info of hosts.values()) {
      if (info.seenAt > latestSeen) latestSeen = info.seenAt;
      if (info.ready && now - info.seenAt < 5_000 && info.seenAt > latestReady) latestReady = info.seenAt;
    }
    ownerUntil = latestSeen ? latestSeen + TIMEOUT : 0;
    hostReadyUntil = latestReady ? latestReady + 5_000 : 0;

    if (owner === exchangeOwner && Array.isArray(lineup?.upcoming)) {
      queueView = publicQueueView(lineup, publicQueueEntry, lineup.total);
    }
    for (const result of results || []) {
      const job = pending.get(result.id);
      if (!job) continue;
      if (result.ok && job.kind === 'search') {
        const tracks = result.tracks.filter((track) => track?.provider === 'spotify' && track.playable !== false).map((track) => {
          const ticket = randomUUID();
          selections.set(ticket, { track, expires: now + 10 * 60_000 });
          if (selections.size > 2000) selections.delete(selections.keys().next().value);
          const art = track.artSmall || track.art;
          return { ticket, title: track.title, artists: track.artists, cover: COVER_URL.test(art) ? art : null };
        });
        job.finish(200, { tracks });
      } else if (result.ok) {
        job.finish(200, { ok: true });
      } else {
        job.finish(503, { error: 'hostFailed' });
      }
    }
    if (owner !== exchangeOwner) return [];
    return [...pending.values()].map(({ finish, ...job }) => job);
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src https://i.scdn.co; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    const pathname = req.url.split('?')[0];
    const route = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : null;
    if (assets.has(route) && (req.method === 'GET' || req.method === 'HEAD')) {
      const [body, type] = assets.get(route);
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    if (route !== 'api' && route !== 'queue') return json(res, 404, { error: 'notFound' });
    const requester = req.headers.origin;
    if (requester === GUEST_PAGE.origin) {
      res.setHeader('Access-Control-Allow-Origin', GUEST_PAGE.origin);
      res.setHeader('Vary', 'Origin');
      if (route === 'api' && req.method === 'OPTIONS' && req.headers['access-control-request-method'] === 'POST') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' });
        return res.end();
      }
    }
    if (route === 'queue') {
      if (req.method !== 'GET') return json(res, 405, { error: 'invalidRequest' });
      if (requester && requester !== origin.origin && requester !== GUEST_PAGE.origin) {
        return json(res, 403, { error: 'openFromQr' });
      }
      const saved = await readQueue?.();
      const view = Array.isArray(saved?.upcoming)
        ? publicQueueView(saved, storedQueueEntry)
        : queueView || EMPTY_QUEUE;
      const stale = Boolean(view.current || view.upcoming.length) && Date.now() >= ownerUntil;
      return json(res, 200, { ...view, stale, acceptingRequests: Date.now() < hostReadyUntil });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'invalidRequest' });
    if ((requester !== origin.origin && requester !== GUEST_PAGE.origin) || req.headers['content-type'] !== 'application/json') {
      return json(res, 403, { error: 'openFromQr' });
    }

    let data;
    try { data = JSON.parse(await readBody(req, 2048)); } catch {
      return json(res, 400, { error: 'invalidRequest' });
    }

    const now = Date.now();
    if (now >= hostReadyUntil) return json(res, 503, { error: 'hostOffline' });
    if (pending.size >= MAX_PENDING) return json(res, 429, { error: 'busy' });

    let job;
    let selection;
    if (typeof data?.query === 'string') {
      const query = data.query.trim();
      if (query.length < 2 || query.length > 100) return json(res, 400, { error: 'queryLength' });
      searchBudget = Math.min(24, searchBudget + (now - lastRefill) / 1000);
      lastRefill = now;
      if (searchBudget < 1) return json(res, 429, { error: 'searchBusy' });
      searchBudget--;
      job = { kind: 'search', query };
    } else {
      const singer = typeof data?.singer === 'string' ? data.singer.trim() : '';
      selection = selections.get(data?.ticket);
      if (!singer || singer.length > 60 || !selection || now >= selection.expires) {
        return json(res, 400, { error: 'invalidSelection' });
      }
      if (selection.queued) {
        return singer === selection.queued
          ? json(res, 200, { ok: true })
          : json(res, 409, { error: 'otherSinger' });
      }
      if (selection.pending) return json(res, 409, { error: 'addingAlready' });
      selection.pending = true;
      if (addQueueEntry) {
        try {
          const added = await addQueueEntry(selection.track, singer);
          selection.pending = false;
          selection.queued = singer;
          const view = Array.isArray(added?.queue?.upcoming)
            ? publicQueueView(added.queue, storedQueueEntry)
            : null;
          return json(res, 200, view ? { ok: true, queue: view } : { ok: true });
        } catch {
          selection.pending = false;
          return json(res, 503, { error: 'hostFailed' });
        }
      }
      job = { kind: 'add', singer, track: selection.track };
    }

    const id = randomUUID();
    const finish = (status, result) => {
      clearTimeout(timer);
      pending.delete(id);
      if (selection) {
        selection.pending = false;
        if (status === 200) selection.queued = job.singer;
      }
      json(res, status, result);
    };
    const timer = setTimeout(() => finish(504, { error: 'timeout' }), TIMEOUT);
    pending.set(id, { ...job, id, deadline: now + TIMEOUT, finish });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return { url, directUrl, image, exchange, isOwner: (owner) => typeof owner === 'string' && owner === exchangeOwner };
}
