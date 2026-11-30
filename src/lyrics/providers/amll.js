// AMLL TTML DB (CC0-1.0) — community word/syllable-synced TTML.
// Note: timings are often authored against other releases' audio, so a small
// offset versus Spotify is possible (the user offset covers it).

import { idb } from '../../core/persist.js';
import { parseTTML } from '../parse-ttml.js';
import { t } from '../../core/i18n.js';
import { scoreCandidate, normalizeTitle } from '../match.js';
import { request, spotifyId, normalizeIsrc, HttpError, abortError } from './http.js';

const REPO = 'amll-dev/amll-ttml-db';
const CDN = `https://cdn.jsdelivr.net/gh/${REPO}@main/`;
const RAW = `https://raw.githubusercontent.com/${REPO}/main/`;
const PAGE = `https://github.com/${REPO}/blob/main/`;
const INDEX_PATH = 'metadata/raw-lyrics-index.jsonl';
const INDEX_KEY = 'amll:index:v1';
const INDEX_TTL = 7 * 24 * 3600e3;

/** Fetch a repo file: CDN first, raw GitHub if the CDN fails. null when missing. */
async function repoFile(path, { signal, timeoutMs } = {}) {
  let failure;
  for (const base of [CDN, RAW]) {
    try {
      const res = await request(base + path, { signal, timeoutMs });
      if (res.ok) return res.text;
      if (res.status === 404) return null;
      failure = new HttpError(`AMLL ${res.status}`, res.status);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      failure = err;
    }
  }
  throw failure;
}

/** One JSONL row: {"metadata":[[key,[values]]...], "rawLyricFile":"…ttml"} */
export function parseIndex(jsonl) {
  const entries = [];
  for (const row of String(jsonl).split('\n')) {
    if (!row.trim()) continue;
    try {
      const { metadata, rawLyricFile } = JSON.parse(row);
      const m = new Map(metadata);
      if (!/^[\w.-]+\.ttml$/.test(rawLyricFile)) continue;
      entries.push({
        file: rawLyricFile,
        names: m.get('musicName') || [],
        artists: m.get('artists') || [],
        albums: m.get('album') || [],
        spotify: m.get('spotifyId') || [],
        isrc: (m.get('isrc') || []).map(normalizeIsrc),
      });
    } catch { /* skip malformed row */ }
  }
  return entries;
}

export function buildIndex(entries) {
  const index = { spotify: new Map(), isrc: new Map(), name: new Map() };
  const add = (map, key, e) => {
    if (!key) return;
    const list = map.get(key);
    if (!list) map.set(key, [e]);
    else if (!list.includes(e)) list.push(e);
  };
  for (const e of entries) {
    for (const id of e.spotify) add(index.spotify, id, e);
    for (const id of e.isrc) add(index.isrc, id, e);
    for (const n of e.names) add(index.name, normalizeTitle(n).replace(/ /g, ''), e);
  }
  return index;
}

/** Candidate entries for a track, best first (newest revision wins ties). */
export function matchIndex(index, track) {
  const newest = (list) => [...(list || [])].sort((a, b) => b.file.localeCompare(a.file));
  const out = [];
  const push = (list, matchedBy, score = 1) => {
    for (const entry of list) if (!out.some((o) => o.entry === entry)) out.push({ entry, matchedBy, score });
  };
  const sid = spotifyId(track);
  if (sid) push(newest(index.spotify.get(sid)), 'spotify');
  if (track.isrc) push(newest(index.isrc.get(normalizeIsrc(track.isrc))), 'isrc');

  const scored = newest(index.name.get(normalizeTitle(track.title).replace(/ /g, '')))
    .map((entry) => {
      let best = 0;
      for (const title of entry.names) {
        for (const album of entry.albums.length ? entry.albums : ['']) {
          best = Math.max(best, scoreCandidate(track, { title, artists: entry.artists, album }));
        }
      }
      return { entry, score: best };
    })
    .filter((c) => c.score >= 0.7)
    .sort((a, b) => b.score - a.score);
  for (const c of scored) push([c.entry], 'name', c.score);
  return out;
}

let index = null;
let loading = null;

function loadIndex() {
  loading ??= (async () => {
    let entries = await idb.get(INDEX_KEY);
    if (!entries?.length) {
      const text = await repoFile(INDEX_PATH, { timeoutMs: 30000 });
      entries = parseIndex(text || '');
      if (!entries.length) throw new HttpError('AMLL index unavailable');
      await idb.set(INDEX_KEY, entries, INDEX_TTL);
    }
    index = buildIndex(entries);
    setTimeout(() => { loading = null; index = null; }, INDEX_TTL).unref?.();
    return index;
  })().catch((err) => { loading = null; throw err; });
  return loading;
}

/** Share one index download; a caller's abort only abandons its own wait. */
function indexFor(signal) {
  if (!signal) return loadIndex();
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    loadIndex().then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function parse(ttml, path, matchedBy) {
  const author = ttml.match(/key="ttmlAuthorGithubLogin"\s+value="([^"<>&]+)"/)?.[1];
  const source = {
    id: 'amll',
    name: 'AMLL TTML DB',
    url: PAGE + path,
    license: 'CC0-1.0',
    matchedBy,
    ...(author ? { attribution: t('lyrics.ttmlBy', { name: author }), authorUrl: `https://github.com/${encodeURIComponent(author)}` } : {}),
  };
  return parseTTML(ttml, { source });
}

function plausible(lyrics, track) {
  if (!lyrics.lines.length) return false;
  if (!track.durationMs || lyrics.sync === 'none') return true;
  const end = Math.max(...lyrics.lines.map((l) => l.end));
  return end <= track.durationMs + 8000 && (track.durationMs < 60000 || end >= track.durationMs * 0.3);
}

async function fetchLyrics(track, { signal } = {}) {
  const sid = spotifyId(track);
  let directError = null;
  if (sid) {
    const path = `spotify-lyrics/${sid}.ttml`;
    try {
      const ttml = await repoFile(path, { signal });
      if (ttml) {
        const lyrics = parse(ttml, path, 'spotify');
        if (lyrics.lines.length) return lyrics;
      }
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      directError = err;
    }
  }
  const idx = await indexFor(signal);
  for (const { entry, matchedBy } of matchIndex(idx, track).slice(0, 3)) {
    const path = `raw-lyrics/${entry.file}`;
    const ttml = await repoFile(path, { signal });
    if (!ttml) continue;
    const lyrics = parse(ttml, path, matchedBy);
    if (matchedBy === 'spotify' || plausible(lyrics, track)) return lyrics;
  }
  if (directError) throw directError;
  return null;
}

/** Cheap existence probe: index if already loaded, else HEAD on the Spotify file. */
export async function hasEntry(track, { signal } = {}) {
  if (index && matchIndex(index, track).length) return true;
  const sid = spotifyId(track);
  if (!sid || index?.spotify.has(sid)) return false;
  const res = await request(`${CDN}spotify-lyrics/${sid}.ttml`, { method: 'HEAD', signal, timeoutMs: 8000 });
  if (res.ok) return true;
  if (res.status === 404) return false;
  throw new HttpError(`AMLL ${res.status}`, res.status);
}

export default { id: 'amll', name: 'AMLL TTML DB', fetch: fetchLyrics };
