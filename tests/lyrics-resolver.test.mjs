// Resolver and providers against a stubbed network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveLyrics, probeLyrics, clearLyricsCache, getOffset, setOffset, saveUserLyrics, removeUserLyrics } from '../src/lyrics/resolver.js';
import unison from '../src/lyrics/providers/unison.js';
import { t, useLang } from '../src/core/i18n.js';

useLang('en');

const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const calls = [];
let routes = () => null;
globalThis.fetch = async (url, init = {}) => {
  calls.push(String(url));
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const r = routes(String(url));
  return r instanceof Response ? r : new Response(r ?? '', { status: r == null ? 404 : 200 });
};
const base = (id, extra) => ({ key: `spotify:${id}`, provider: 'spotify', id, title: 'APT.', artists: ['ROSÉ'], durationMs: 170000, ...extra });
const lrcRecord = (o) => JSON.stringify({ id: 1, trackName: 'APT.', artistName: 'ROSÉ', albumName: 'x', duration: 170, syncedLyrics: '[00:01.00]a\n[02:30.00]b', ...o });

test('syllable AMLL hit stops early, is cached, and carries offsets', async () => {
  const track = base('5vNRhkKd0yEAg8suGBpjeY');
  routes = (u) => (u.includes('spotify-lyrics') ? fixture('amll-apt.ttml') : null);
  calls.length = 0;
  setOffset(track.key, 250);
  const l = await resolveLyrics(track);
  assert.equal(l.sync, 'syllable');
  assert.equal(l.source.id, 'amll');
  assert.equal(l.source.license, 'CC0-1.0');
  assert.equal(l.offsetMs, 250);
  assert.equal(calls.length, 1);
  setOffset(track.key, 0);
  assert.equal(getOffset(track.key), 0);
  assert.equal((await resolveLyrics(track)).offsetMs, 0);
  assert.equal(calls.length, 1);
  assert.equal(await probeLyrics(track), 'syllable');
  clearLyricsCache();
  await resolveLyrics(track);
  assert.equal(calls.length, 2);
});

test('falls back to LRCLIB; rejects lyrics longer than the track', async () => {
  routes = (u) => (u.includes('lrclib.net/api/get?') ? lrcRecord() : u.includes('lrclib.net/api/v2') ? '[]' : u.includes('index.jsonl') ? fixture('amll-index.sample.jsonl') : null);
  const l = await resolveLyrics(base('aaaaaaaaaaaaaaaaaaaaaa', { title: 'APT.', artists: ['ROSÉ'] , durationMs: 171000, isrc: undefined }));
  assert.equal(l.source.id, 'lrclib');
  assert.equal(l.sync, 'line');
  routes = (u) => (u.includes('lrclib.net/api/get?') ? lrcRecord({ syncedLyrics: '[09:00.00]late' , plainLyrics: null }) : u.includes('lrclib.net/api/v2') ? '[]' : u.includes('index.jsonl') ? fixture('amll-index.sample.jsonl') : null);
  assert.equal(await resolveLyrics(base('bbbbbbbbbbbbbbbbbbbbbb', { title: 'Other', artists: ['ROSÉ'] })), null);
});

test('outages are not negative-cached; abort rejects', async () => {
  const track = base('cccccccccccccccccccccc', { title: 'Nothing', artists: ['Nobody'] });
  routes = () => new Response('', { status: 500 });
  assert.equal(await resolveLyrics(track), null);
  calls.length = 0;
  routes = () => null;
  assert.equal(await resolveLyrics(track), null);
  assert.ok(calls.length > 0);
  await assert.rejects(resolveLyrics(track, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('user lyrics win until removed', async () => {
  const track = base('dddddddddddddddddddddd');
  await saveUserLyrics(track.key, '[00:01.00]mine', 'mine.lrc');
  const l = await resolveLyrics(track);
  assert.equal(l.source.id, 'user');
  assert.equal(await probeLyrics(track), 'line');
  await assert.rejects(saveUserLyrics(track.key, '', 'empty.lrc'));
  await removeUserLyrics(track.key);
});

test('unison attribution, weak matches and wrong-song rejection', async () => {
  const data = { videoId: 'vid', song: 'APT.', artist: 'ROSÉ', format: 'lrc', lyrics: '[00:01.00]a', matchedBy: 'linked_video', submitter: { keyId: 'k', displayName: 'Ann' } };
  routes = () => JSON.stringify({ success: true, data });
  const l = await unison.fetch(base('eeeeeeeeeeeeeeeeeeeeee'));
  assert.equal(l.source.attribution, t('lyrics.unisonBy', { name: 'Ann' }));
  assert.equal(l.source.url, 'https://unison.betterlyrics.org/song/vid');
  assert.equal(l.source.authorUrl, 'https://unison.betterlyrics.org/curator/k');
  assert.equal(l.source.weakMatch, true);
  routes = () => JSON.stringify({ success: true, data: { ...data, matchedBy: 'song_artist', song: 'Different' } });
  assert.equal(await unison.fetch(base('eeeeeeeeeeeeeeeeeeeeee')), null);
});
