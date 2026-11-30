// LRCLIB (https://lrclib.net) — open lyrics database; word sync via "lyricsfile".

import { makeLyrics, SYNC_RANK } from '../model.js';
import { parseLRC, parsePlain } from '../parse-lrc.js';
import { parseLyricsfile } from '../parse-lyricsfile.js';
import { cleanTitle, scoreCandidate } from '../match.js';
import { request, HttpError } from './http.js';

const BASE = 'https://lrclib.net';
const HEADERS = { 'Lrclib-Client': 'Karaoke (personal) v1.0' };
const MIN_SCORE = 0.75;

async function api(path, params, { signal, maxWaitMs } = {}) {
  const url = `${BASE}${path}${params ? `?${new URLSearchParams(params)}` : ''}`;
  const res = await request(url, { signal, headers: HEADERS, maxWaitMs });
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError(`LRCLIB ${res.status}`, res.status);
  return JSON.parse(res.text);
}

const candidateOf = (r) => ({ title: r.trackName, artists: r.artistName, album: r.albumName, durationMs: r.duration * 1000 });

/** Matching records, best first. */
export function rank(track, records) {
  return (Array.isArray(records) ? records : [])
    .map((record) => ({ record, score: scoreCandidate(track, candidateOf(record)) }))
    .filter((c) => c.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score ||
      Math.abs(a.record.duration * 1000 - track.durationMs) - Math.abs(b.record.duration * 1000 - track.durationMs))
    .map((c) => c.record);
}

const searchParams = (track) => ({ track_name: cleanTitle(track.title), artist_name: track.artists?.[0] || '' });

async function search(track, opts) {
  try {
    const v2 = await api('/api/v2/search', searchParams(track), opts);
    if (Array.isArray(v2)) return v2;
  } catch (err) {
    if (err.name === 'AbortError' || err.status === 429) throw err;
  }
  return (await api('/api/search', searchParams(track), opts)) || []; // v2 is beta
}

/** Full API record → Lyrics (best representation it carries), or null. */
export function fromRecord(record) {
  if (!record) return null;
  const source = { id: 'lrclib', name: 'LRCLIB', url: `${BASE}/api/get/${record.id}` };
  if (record.instrumental) return makeLyrics([], { source, instrumental: true });
  const options = [];
  const attempt = (fn, text) => {
    if (!text) return;
    try {
      const l = fn(text, { source });
      if (l.lines.length) options.push(l);
    } catch { /* malformed upload: try the next representation */ }
  };
  if (record.hasWordSync) attempt(parseLyricsfile, record.lyricsfile);
  attempt(parseLRC, record.syncedLyrics);
  attempt(parsePlain, record.plainLyrics);
  // Stable: earlier representations win ties.
  return options.sort((a, b) => SYNC_RANK[b.sync] - SYNC_RANK[a.sync])[0] || null;
}

async function fetchLyrics(track, { signal } = {}) {
  if (!track.title || !track.artists?.[0]) return null;
  const opts = { signal };
  const params = { track_name: track.title, artist_name: track.artists[0] };
  if (track.album) params.album_name = track.album;
  if (track.durationMs > 0) params.duration = String(Math.round(track.durationMs / 1000));

  let exact = await api('/api/get', params, opts);
  if (exact && !rank(track, [exact]).length && !exact.instrumental) exact = null;
  const direct = fromRecord(exact);
  if (direct && SYNC_RANK[direct.sync] >= SYNC_RANK.word) return direct;

  let candidates;
  try {
    candidates = rank(track, await search(track, opts));
  } catch (err) {
    if (direct && err.name !== 'AbortError') return direct;
    throw err;
  }
  const byId = async (c) => (c ? fromRecord(await api(`/api/get/${encodeURIComponent(c.id)}`, null, opts)) : null);
  // Word sync must be within the strong duration tolerance to be worth preferring.
  const close = (c) => !track.durationMs || Math.abs(c.duration * 1000 - track.durationMs) <= 2000;
  const wordy = candidates.find((c) => c.hasWordSync && close(c));
  if (wordy && wordy.id !== exact?.id) {
    const l = await byId(wordy);
    if (l && SYNC_RANK[l.sync] >= SYNC_RANK.word) return l;
  }
  if (direct?.sync === 'line') return direct;
  const synced = candidates.find((c) => c.hasSyncedLyrics);
  if (synced) {
    const l = await byId(synced);
    if (l && l.sync !== 'none') return l;
  }
  if (direct) return direct;
  return byId(candidates.find((c) => c.hasPlainLyrics) || candidates.find((c) => c.instrumental));
}

/** Search-summary-only probe (one request). */
export async function probe(track, { signal } = {}) {
  if (!track.title || !track.artists?.[0]) return null;
  const found = rank(track, await search(track, { signal, maxWaitMs: 2000 }));
  if (found.some((r) => r.hasWordSync)) return 'word';
  if (found.some((r) => r.hasSyncedLyrics)) return 'line';
  return found.some((r) => r.hasPlainLyrics || r.instrumental) ? 'none' : null;
}

export default { id: 'lrclib', name: 'LRCLIB', fetch: fetchLyrics };
