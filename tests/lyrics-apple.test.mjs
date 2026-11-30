import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTTML } from '../src/lyrics/parse-ttml.js';
import apple, { findSong, setAppleToken, getAppleToken, appleEnabled, probe, testToken, ttmlDocuments } from '../src/lyrics/providers/apple.js';
import { resolveLyrics, probeLyrics, getLastAppleError, clearLyricsCache } from '../src/lyrics/resolver.js';

const ttml = readFileSync(new URL('./fixtures/apple-style-formatted.ttml', import.meta.url), 'utf8');
const ymca = readFileSync(new URL('./fixtures/amll-ymca.ttml', import.meta.url), 'utf8');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const song = (id, o = {}) => ({
  id,
  attributes: { name: 'Y.M.C.A.', artistName: 'Village People', albumName: "Cruisin'", durationInMillis: 287000, isrc: 'USPR37800001', hasTimeSyncedLyrics: true, ...o },
});

let calls = [];
let api = {};
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push(u);
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (u.startsWith('/api/apple/v1')) {
    assert.equal(init.headers['x-apple-music-user-token'], getAppleToken());
    if (api.status) return json({}, api.status);
    if (u.includes('/me/storefront')) return api.badToken ? json({}, 403) : json({ data: [{ id: 'gb' }] });
    if (u.includes('filter[isrc]')) return json({ data: api.isrc || [] });
    if (u.includes('/search?')) return json({ results: { songs: { data: api.search || [] } } });
    const body = api.lyrics?.(u);
    return body ? json({ data: [{ attributes: body }] }) : json({}, 404);
  }
  if (u.includes('spotify-lyrics')) return new Response(ymca);
  return new Response('', { status: 404 });
};

const track = (n, o = {}) => ({ key: `spotify:${String(n).repeat(22)}`, provider: 'spotify', id: String(n).repeat(22), title: 'Y.M.C.A. - Original Version 1978', artists: ['Village People'], durationMs: 287000, isrc: 'FR6V80878846', ...o });
const reset = (next = {}, token = 'token-1') => { api = next; calls = []; setAppleToken(token); clearLyricsCache(); };

test('formatted Apple TTML: words, syllables, bg, agents, translation, songwriters', () => {
  const l = parseTTML(ttml);
  assert.equal(l.sync, 'syllable');
  const [a, b, c] = l.lines;
  assert.equal(a.text, 'Made up example line');
  assert.deepEqual(a.words.map((w) => w.joinNext), [false, false, true, false, false]);
  assert.equal(a.background.text, '(echo here)');
  assert.deepEqual([a.background.start, a.background.end, a.end], [3500, 4600, 4600]);
  assert.equal(a.translation, 'Línea inventada');
  assert.equal(l.translationLang, 'es');
  assert.deepEqual([a.alignEnd, b.alignEnd, c.alignEnd], [false, true, false]);
  assert.deepEqual(l.songwriters, ['Test Writer', 'Second & Writer']);
});

test('Apple line and unsynced TTML', () => {
  const wrap = (mode, p) => `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="${mode}"><body><div>${p}</div></body></tt>`;
  const line = parseTTML(wrap('Line', '<p begin="1.5" end="3">Hello there</p>'));
  assert.equal(line.sync, 'line');
  assert.equal(line.lines[0].words, null);
  assert.equal(parseTTML(wrap('None', '<p>Hello</p>')).sync, 'none');
});

test('token cleanup and ttml attribute shapes', () => {
  setAppleToken(' media-user-token="abc==";\n');
  assert.equal(getAppleToken(), 'abc==');
  setAppleToken('');
  assert.equal(appleEnabled(), false);
  assert.deepEqual(ttmlDocuments({ ttmlLocalizations: '<tt/>', ttml: '<a/>' }), ['<tt/>', '<a/>']);
  assert.deepEqual(ttmlDocuments({ ttmlLocalizations: { en: '<tt/>' } }), ['<tt/>']);
  assert.deepEqual(ttmlDocuments(null), []);
});

test('matching: different ISRC falls back to scored search', async () => {
  reset({
    search: [
      song('1', { name: 'Y.M.C.A. (Live)' }),
      song('2', { durationInMillis: 228000 }),
      song('3', { artistName: 'Cover Band' }),
      song('4', { hasTimeSyncedLyrics: false }),
      song('5', { name: 'Y.M.C.A. (Original Version 1978)' }),
    ],
  });
  const found = await findSong(track(1));
  assert.equal(found.id, '5');
  assert.equal(found.matchedBy, 'search');
  assert.equal(found.storefront, 'gb');
  assert.ok(calls.some((u) => u.includes('filter[isrc]=FR6V80878846')));
});

test('matching: ISRC hit wins; unsynced ISRC hit yields to a synced release', async () => {
  reset({ isrc: [song('9', { isrc: 'FR6V80878846' })] });
  assert.equal((await findSong(track(1))).id, '9');
  assert.ok(!calls.some((u) => u.includes('/search?')));
  reset({ isrc: [song('9', { isrc: 'FR6V80878846', hasTimeSyncedLyrics: false })], search: [song('5')] });
  assert.equal((await findSong(track(1))).id, '5');
  reset({ isrc: [song('9', { isrc: 'FR6V80878846', hasTimeSyncedLyrics: false })] });
  assert.equal((await findSong(track(1))).id, '9');
});

test('fetch: falls back from syllable-lyrics to lyrics', async () => {
  reset({ search: [song('5')], lyrics: (u) => (u.includes('/songs/5/lyrics') ? { ttml } : null) });
  const l = await apple.fetch(track(1));
  assert.equal(l.source.id, 'apple');
  assert.equal(l.source.url, 'https://music.apple.com/gb/song/5');
  assert.ok(calls.some((u) => u.includes('/syllable-lyrics')));
  assert.equal(await probe(track(1)), 'line');
});

test('resolver: Apple wins ties and ends the search', async () => {
  reset({ search: [song('5', { durationInMillis: 287000 })], lyrics: () => ({ ttmlLocalizations: ymca }) });
  const l = await resolveLyrics(track(2));
  assert.equal(l.source.id, 'apple');
  assert.ok(calls.every((u) => u.startsWith('/api/apple')));
  assert.equal(getLastAppleError(), null);
});

test('resolver: enabling the token bypasses the cached non-Apple result', async () => {
  reset({ search: [song('5')], lyrics: () => ({ ttml: ymca }) }, '');
  assert.equal((await resolveLyrics(track(3))).source.id, 'amll');
  setAppleToken('fresh');
  assert.equal((await resolveLyrics(track(3))).source.id, 'apple');
  calls = [];
  await resolveLyrics(track(3));
  assert.equal(calls.length, 0);
  await resolveLyrics(track(3), { force: true });
  assert.ok(calls.length > 0);
});

test('resolver: rejected token falls through and is reported', async () => {
  reset({ badToken: true, search: [song('5')] }, 'expired');
  const events = [];
  // Lyrics endpoints answer 404 for a bad token; the storefront check exposes it.
  const l = await resolveLyrics(track(4), { onProgress: (e) => events.push(e) });
  assert.equal(l.source.id, 'amll');
  assert.equal(getLastAppleError().tokenRejected, true);
  assert.ok(events.some((e) => e.provider === 'apple' && e.status === 'error' && e.tokenRejected));
  calls = [];
  assert.equal(await probeLyrics(track(6)), 'word');
  assert.ok(!calls.some((u) => u.startsWith('/api/apple')));
  setAppleToken('another');
  assert.equal(getLastAppleError(), null);
});

test('resolver: missing proxy falls through silently', async () => {
  reset({ status: 404 }, 'static-server');
  await assert.rejects(testToken(), { status: 404 });
  const l = await resolveLyrics(track(7));
  assert.equal(l.source.id, 'amll');
  assert.equal(getLastAppleError().status, 404);
  assert.equal(getLastAppleError().tokenRejected, false);
  setAppleToken('');
});
