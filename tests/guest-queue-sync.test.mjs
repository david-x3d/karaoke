import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));

async function waitForServer(port) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server did not start in time');
}

async function openSse(port) {
  const ctrl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
    signal: ctrl.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const events = [];
  const waiters = [];

  (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!dataLine) continue;
          const parsed = JSON.parse(dataLine.slice(6));
          events.push(parsed);
          while (waiters.length) waiters.shift()();
        }
      }
    } catch { /* aborted */ }
  })();

  async function waitFor(predicate, timeoutMs = 4000) {
    const start = Date.now();
    while (true) {
      const found = events.find(predicate);
      if (found) return found;
      if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for SSE event');
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 100);
        waiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
  }

  return { events, waitFor, close: () => ctrl.abort() };
}

test('deleted songs stay deleted across QR add, multi-tab SSE sync, zombie tab, and reload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'karaoke-sync-test-'));
  const port = 18891;
  const guestPort = 18892;
  const guestOrigin = 'https://demo.trycloudflare.com';
  const pageOrigin = 'https://david-x3d.github.io';

  for (const file of ['server.mjs', 'guest-server.mjs', 'index.html', 'package.json']) {
    await cp(join(REPO, file), join(dir, file));
  }
  await cp(join(REPO, 'guest'), join(dir, 'guest'), { recursive: true });
  await cp(join(REPO, 'node_modules'), join(dir, 'node_modules'), { recursive: true });
  await mkdir(join(dir, 'data'), { recursive: true });

  const initialQueue = {
    current: { qid: 'q_cur', track: { key: 'spotify:cur', provider: 'spotify', title: 'Rise Slow', artists: ['Kimo'] }, singer: 'david', addedAt: 1 },
    upcoming: [
      { qid: 'q_old1', track: { key: 'spotify:1', provider: 'spotify', title: 'Carmen', artists: ['Stromae'] }, singer: 'David', addedAt: 2 },
      { qid: 'q_old2', track: { key: 'spotify:2', provider: 'spotify', title: 'Down Under', artists: ['Men At Work'] }, singer: 'd', addedAt: 3 },
    ],
    history: [],
  };
  await writeFile(join(dir, 'data/storage.json'), JSON.stringify({ 'queue.v1': initialQueue }, null, 2));

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), KARAOKE_GUEST_PORT: String(guestPort), KARAOKE_GUEST_URL: guestOrigin },
    stdio: 'pipe',
  });

  const sseTabB = [];
  try {
    await waitForServer(port);
    const localHeaders = { 'X-Karaoke': '1', 'Content-Type': 'application/json' };
    const { directUrl } = await fetch(`http://127.0.0.1:${port}/api/guest-host`, { headers: localHeaders }).then((r) => r.json());
    const guestPath = new URL(directUrl).pathname;

    // 1. Open SSE on Tab B (visible tab)
    const sse = await openSse(port);
    sseTabB.push(sse);
    const initialEvent = await sse.waitFor((e) => e.rev === 1);
    assert.equal(initialEvent.queue.upcoming.length, 2);

    // 2. Old zombie Tab A (protocol 1, hidden) polls first, then new Tab B (protocol 2, visible) polls
    await fetch(`http://127.0.0.1:${port}/api/guest-host`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({ owner: 'zombie-tab-a', ready: true, results: [], lineup: { current: null, upcoming: [], total: 0 } }),
    });
    await fetch(`http://127.0.0.1:${port}/api/guest-host`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({ owner: 'new-tab-b', ready: true, visible: true, protocol: 2, results: [], lineup: { current: null, upcoming: [], total: 0 } }),
    });

    // 3. Tab B hydrates and deletes both old songs (Carmen & Down Under) + clears current
    const hydrated = await fetch(`http://127.0.0.1:${port}/api/storage`, { headers: { 'X-Karaoke': '1' } });
    const rev1 = hydrated.headers.get('x-karaoke-queue-rev');
    assert.equal(rev1, '1');

    const deleteRes = await fetch(`http://127.0.0.1:${port}/api/storage`, {
      method: 'PATCH',
      headers: { ...localHeaders, 'X-Karaoke-Queue-Rev': rev1, 'X-Karaoke-Client-Id': 'tab-b' },
      body: JSON.stringify({ 'queue.v1': { current: null, upcoming: [], history: [] } }),
    });
    assert.equal(deleteRes.status, 204);
    assert.equal(deleteRes.headers.get('x-karaoke-queue-rev'), '2');

    // 4. Old zombie Tab A (without X-Karaoke-Queue-Rev) tries to overwrite queue.v1 with deleted songs -> MUST BE REJECTED (409)
    const zombiePatch = await fetch(`http://127.0.0.1:${port}/api/storage`, {
      method: 'PATCH',
      headers: localHeaders,
      body: JSON.stringify({ 'queue.v1': initialQueue }),
    });
    assert.equal(zombiePatch.status, 409);
    const conflictBody = await zombiePatch.json();
    assert.equal(conflictBody.rev, 2);
    assert.deepEqual(conflictBody.queue.upcoming, []);

    // 5. Guest searches via QR -> new visible Tab B MUST receive the search job (not zombie Tab A!)
    const searchPromise = fetch(`http://127.0.0.1:${guestPort}${guestPath}api`, {
      method: 'POST',
      headers: { Origin: pageOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'Biertornado' }),
    });
    await new Promise((r) => setTimeout(r, 50));

    const zombiePoll = await fetch(`http://127.0.0.1:${port}/api/guest-host`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({ owner: 'zombie-tab-a', ready: true, results: [] }),
    }).then((r) => r.json());
    assert.deepEqual(zombiePoll.jobs, []);

    const tabBPoll = await fetch(`http://127.0.0.1:${port}/api/guest-host`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({ owner: 'new-tab-b', ready: true, visible: true, protocol: 2, results: [] }),
    }).then((r) => r.json());
    assert.equal(tabBPoll.jobs.length, 1);
    assert.equal(tabBPoll.jobs[0].kind, 'search');

    await fetch(`http://127.0.0.1:${port}/api/guest-host`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({
        owner: 'new-tab-b',
        ready: true,
        visible: true,
        protocol: 2,
        results: [{
          id: tabBPoll.jobs[0].id,
          ok: true,
          tracks: [{
            key: 'spotify:bier',
            provider: 'spotify',
            title: 'Biertornado',
            artists: ['PA69'],
            artSmall: 'https://i.scdn.co/image/abc123',
            playable: true,
          }],
        }],
      }),
    });

    const searchRes = await searchPromise;
    assert.equal(searchRes.status, 200);
    const { tracks } = await searchRes.json();
    assert.equal(tracks.length, 1);

    // 6. Guest adds Biertornado via QR -> server adds directly without waiting for any tab!
    const addRes = await fetch(`http://127.0.0.1:${guestPort}${guestPath}api`, {
      method: 'POST',
      headers: { Origin: pageOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: tracks[0].ticket, singer: 'bier' }),
    });
    assert.equal(addRes.status, 200);
    const addBody = await addRes.json();
    assert.equal(addBody.ok, true);
    assert.deepEqual(addBody.queue.upcoming.map((t) => [t.title, t.singer]), [['Biertornado', 'bier']]);

    // 7. Tab B receives the added song IMMEDIATELY over SSE (no reload needed!)
    const pushed = await sse.waitFor((e) => e.rev === 3);
    assert.equal(pushed.guestAdded.title, 'Biertornado');
    assert.deepEqual(pushed.queue.upcoming.map((e) => [e.track.title, e.singer]), [['Biertornado', 'bier']]);

    // 8. Simulate Strg+F5 reload: GET /api/storage & storage.json MUST have ONLY Biertornado (zero resurrected deleted songs!)
    const reloaded = await fetch(`http://127.0.0.1:${port}/api/storage`, { headers: { 'X-Karaoke': '1' } }).then((r) => r.json());
    assert.equal(reloaded['queue.v1'].current, null);
    assert.deepEqual(reloaded['queue.v1'].upcoming.map((e) => [e.track.title, e.singer]), [['Biertornado', 'bier']]);

    const onDisk = JSON.parse(await readFile(join(dir, 'data/storage.json'), 'utf8'));
    assert.deepEqual(onDisk['queue.v1'].upcoming.map((e) => [e.track.title, e.singer]), [['Biertornado', 'bier']]);
  } finally {
    for (const s of sseTabB) s.close();
    proc.kill('SIGTERM');
    await new Promise((r) => proc.once('exit', r));
    await rm(dir, { recursive: true, force: true });
  }
});

test('client persist + queue serializes rapid deletes and applies SSE guest adds without echo PATCH', async () => {
  const storageMap = new Map();
  const prevGlobals = {
    location: globalThis.location,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
    EventSource: globalThis.EventSource,
  };

  let serverRev = 1;
  let serverQueue = {
    current: null,
    upcoming: [
      { qid: 'q1', track: { key: 'spotify:1', provider: 'spotify', title: 'Song 1', artists: ['A'] }, singer: 'a', addedAt: 1 },
      { qid: 'q2', track: { key: 'spotify:2', provider: 'spotify', title: 'Song 2', artists: ['B'] }, singer: 'b', addedAt: 2 },
      { qid: 'q3', track: { key: 'spotify:3', provider: 'spotify', title: 'Song 3', artists: ['C'] }, singer: 'c', addedAt: 3 },
    ],
    history: [],
  };
  let patchCount = 0;
  let sseListener = null;

  class FakeEventSource {
    constructor() { this.closed = false; }
    addEventListener(type, fn) { if (type === 'queue') sseListener = fn; }
    close() { this.closed = true; }
  }

  globalThis.location = { protocol: 'http:' };
  globalThis.localStorage = {
    get length() { return storageMap.size; },
    key: (i) => [...storageMap.keys()][i] ?? null,
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = async (url, opts = {}) => {
    if (url === '/api/storage' && (!opts.method || opts.method === 'GET')) {
      return new Response(JSON.stringify({ 'queue.v1': serverQueue }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Karaoke-Queue-Rev': String(serverRev) },
      });
    }
    if (url === '/api/storage' && opts.method === 'PATCH') {
      patchCount++;
      const reqRev = Number(opts.headers['X-Karaoke-Queue-Rev']);
      if (reqRev !== serverRev) {
        return new Response(JSON.stringify({ error: 'queueConflict', rev: serverRev, queue: serverQueue }), {
          status: 409,
          headers: { 'Content-Type': 'application/json', 'X-Karaoke-Queue-Rev': String(serverRev) },
        });
      }
      const body = JSON.parse(opts.body);
      if ('queue.v1' in body) {
        serverQueue = body['queue.v1'];
        serverRev++;
      }
      return new Response(null, { status: 204, headers: { 'X-Karaoke-Queue-Rev': String(serverRev) } });
    }
    throw new Error('Unexpected fetch ' + url);
  };

  try {
    const persist = await import('../src/core/persist.js');
    const { store } = await import('../src/core/store.js');
    const { queue, initQueuePersistence } = await import('../src/queue/queue.js');

    assert.equal(await persist.hydrate(), true);
    const guestToasts = [];
    initQueuePersistence({ onGuestAdded: (info) => guestToasts.push(info) });

    assert.deepEqual(store.get().queue.upcoming.map((e) => e.qid), ['q1', 'q2', 'q3']);

    // Rapid sequential deletes must serialize cleanly without 409 conflict
    queue.remove('q1');
    queue.remove('q2');
    await persist.flushStorage();

    assert.deepEqual(serverQueue.upcoming.map((e) => e.qid), ['q3']);
    assert.equal(persist.getQueueRev(), serverRev);

    // Server pushes a QR-added song over SSE -> client updates immediately with ZERO echo PATCH
    const patchesBeforeSse = patchCount;
    const addedEntry = { qid: 'q4', track: { key: 'spotify:4', provider: 'spotify', title: 'QR Song', artists: ['Guest'] }, singer: 'Max', addedAt: 4 };
    serverQueue = { ...serverQueue, upcoming: [...serverQueue.upcoming, addedEntry] };
    serverRev++;
    assert.ok(sseListener, 'SSE listener should be attached');
    sseListener({
      data: JSON.stringify({
        rev: serverRev,
        queue: serverQueue,
        sourceClientId: null,
        guestAdded: { qid: 'q4', title: 'QR Song', singer: 'Max', pos: 2 },
      }),
    });

    await persist.flushStorage();
    assert.equal(patchCount, patchesBeforeSse, 'SSE remote update must not trigger echo PATCH');
    assert.deepEqual(store.get().queue.upcoming.map((e) => e.qid), ['q3', 'q4']);
    assert.deepEqual(guestToasts, [{ qid: 'q4', title: 'QR Song', singer: 'Max', pos: 2 }]);

    // Verify syncQueueFromServer preserves guestAdded (e.g. if polling beats SSE) and deduplicates SSE
    const addedEntry2 = { qid: 'q5', track: { key: 'spotify:5', provider: 'spotify', title: 'Poll First Song', artists: ['Guest2'] }, singer: 'Lea', addedAt: 5 };
    serverQueue = { ...serverQueue, upcoming: [...serverQueue.upcoming, addedEntry2] };
    serverRev++;
    const guestMeta2 = { rev: serverRev, qid: 'q5', title: 'Poll First Song', singer: 'Lea', pos: 3 };
    const synced = await persist.syncQueueFromServer({ guestAdded: guestMeta2 });
    assert.equal(synced, true);
    // Duplicate SSE for same qid must NOT fire onGuestAdded a second time
    sseListener({ data: JSON.stringify({ rev: serverRev, queue: serverQueue, sourceClientId: null, guestAdded: guestMeta2 }) });
    assert.equal(guestToasts.filter((g) => g.qid === 'q5').length, 1);

    // Starting interstitial from idle shows countdown and auto-plays after countdown expires
    const { engine } = await import('../src/playback/engine.js');
    const played = [];
    const origPlayEntry = engine.playEntry.bind(engine);
    engine.playEntry = async (entry) => { played.push(entry); };
    try {
      const started = engine.startWithInterstitial(store.get().queue.upcoming[0], 0.05);
      assert.equal(started, true);
      assert.equal(store.get().ui.interstitial?.entry?.qid, 'q3');
      assert.equal(patchCount, patchesBeforeSse, 'Showing countdown from idle must not trigger redundant queue PATCH');
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(store.get().ui.interstitial, null);
      assert.equal(played.length, 1);
      assert.equal(played[0].qid, 'q3');
    } finally {
      engine.cancelInterstitial();
      engine.playEntry = origPlayEntry;
    }
  } finally {
    globalThis.location = prevGlobals.location;
    globalThis.localStorage = prevGlobals.localStorage;
    globalThis.fetch = prevGlobals.fetch;
    globalThis.EventSource = prevGlobals.EventSource;
  }
});
