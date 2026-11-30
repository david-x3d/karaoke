// Apple Music lyrics (opt-in, top priority when enabled).
//
// Apple has no public lyrics API. This provider uses Apple's web-player API
// through the local server proxy (server.mjs /api/apple/*), authenticated with
// the user's OWN Apple Music subscription token (`media-user-token` cookie from
// music.apple.com). Using it may violate Apple's terms; it's off until the user
// pastes a token in Settings.
//
// Flow: storefront → find the Apple song (ISRC filter, then catalog search scored
// by title/artist/duration; Apple's ISRC often differs from Spotify's) →
// /syllable-lyrics (fallback /lyrics) → TTML.
import { parseTTML } from '../parse-ttml.js';
import { scoreCandidate, cleanTitle } from '../match.js';
import { normalizeIsrc } from './http.js';
import { local } from '../../core/persist.js';
import { t } from '../../core/i18n.js';

const K_TOKEN = 'apple.userToken';
const K_SF = 'apple.storefront';
const BASE = '/api/apple/v1';

export const getAppleToken = () => local.get(K_TOKEN) || '';
export function setAppleToken(token) {
  // Tolerate pasted cookie syntax; the token itself has no whitespace, quotes or ';'.
  const t = String(token || '').trim().replace(/^media-user-token\s*[=:]\s*/i, '').replace(/[\s"';]|[^\x21-\x7e]/g, '');
  if (t) local.set(K_TOKEN, t); else local.remove(K_TOKEN);
  local.remove(K_SF);
  verifiedAt = 0;
}
export const appleEnabled = () => !!getAppleToken();

/** Short fingerprint of the token ('off' when disabled), for cache keys. */
export function appleCacheTag() {
  const token = getAppleToken();
  if (!token) return 'off';
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) h = Math.imul(h ^ token.charCodeAt(i), 0x01000193);
  return `am${(h >>> 0).toString(36)}`;
}

export class AppleError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'AppleError';
    this.status = status;
    this.tokenRejected = status === 401 || status === 403;
  }
}

/** GET through the proxy. 404 → null only where "not found" is a normal answer. */
async function am(path, { signal, allow404 = false } = {}) {
  const res = await fetch(`${BASE}${path}`, { signal, headers: { 'x-apple-music-user-token': getAppleToken() } });
  if (res.status === 404 && allow404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new AppleError(t('apple.rejected'), res.status);
  }
  if (!res.ok) throw new AppleError(t('apple.requestFailed', { status: res.status }), res.status);
  return res.json();
}

async function storefront(signal) {
  const cached = local.get(K_SF);
  if (cached) return cached;
  let json = null;
  try {
    json = await am('/me/storefront', { signal });
  } catch (e) {
    // 404 means there is no proxy (plain static server); don't carry on.
    if (e.name === 'AbortError' || e.tokenRejected || e.status === 404) throw e;
  }
  const sf = json?.data?.[0]?.id;
  if (sf) local.set(K_SF, sf);
  return sf || 'us';
}

const toCandidate = (s) => ({
  id: s.id,
  title: s.attributes?.name || '',
  artists: [s.attributes?.artistName || ''],
  album: s.attributes?.albumName || '',
  durationMs: s.attributes?.durationInMillis || 0,
  isrc: s.attributes?.isrc,
  hasTimeSyncedLyrics: s.attributes?.hasTimeSyncedLyrics,
});

/** Find the Apple Music catalog song for a track. */
export async function findSong(track, { signal } = {}) {
  const sf = await storefront(signal);
  const pick = (cands) => {
    let best = null;
    for (const c of cands) {
      const score = scoreCandidate(track, c) + (c.hasTimeSyncedLyrics ? 0.05 : 0);
      if (score > 0.55 && (!best || score > best.score)) best = { ...c, score };
    }
    return best;
  };
  let byIsrc = null;
  if (track.isrc) {
    const json = await am(`/catalog/${sf}/songs?filter[isrc]=${encodeURIComponent(normalizeIsrc(track.isrc))}`, { signal });
    const cands = (json?.data || []).map(toCandidate).filter((c) => normalizeIsrc(c.isrc) === normalizeIsrc(track.isrc));
    // Same ISRC = same recording; still prefer the one whose metadata fits best.
    const best = pick(cands) || (cands[0] && { ...cands[0], score: 0.9 });
    if (best) byIsrc = { ...best, storefront: sf, matchedBy: 'isrc' };
    // Another release (other ISRC) may be the one carrying synced lyrics.
    if (byIsrc && byIsrc.hasTimeSyncedLyrics !== false) return byIsrc;
  }
  const term = `${cleanTitle(track.title)} ${track.artists?.[0] || ''}`.trim();
  const json = await am(`/catalog/${sf}/search?types=songs&limit=15&term=${encodeURIComponent(term)}`, { signal });
  const best = pick((json?.results?.songs?.data || []).map(toCandidate));
  if (best && (!byIsrc || best.hasTimeSyncedLyrics)) return { ...best, storefront: sf, matchedBy: 'search' };
  return byIsrc;
}

// An expired token can answer 404 on the lyrics endpoints (like a missing token),
// so confirm it now and then via /me/storefront, which rejects it with 401/403.
let verifiedAt = 0;
async function verifyToken(signal) {
  if (Date.now() - verifiedAt < 5 * 60e3) return;
  await am('/me/storefront', { signal });
  verifiedAt = Date.now();
}

async function lyricsAttributes(song, kind, signal) {
  const path = `/catalog/${song.storefront}/songs/${song.id}/${kind}`;
  let json;
  try {
    // `ttmlLocalizations` is the TTML including translations / transliterations.
    json = await am(`${path}?extend=ttmlLocalizations`, { signal, allow404: true });
  } catch (e) {
    if (e.status !== 400) throw e;
    json = await am(path, { signal, allow404: true });
  }
  return json?.data?.[0]?.attributes || null;
}

/** Candidate TTML documents in an attributes object, richest first. */
export function ttmlDocuments(attrs) {
  const loc = attrs?.ttmlLocalizations;
  const all = [...(typeof loc === 'object' && loc ? Object.values(loc) : [loc]), attrs?.ttml];
  return all.filter((t) => typeof t === 'string' && t.trimStart().startsWith('<'));
}

async function fetchLyrics(track, { signal } = {}) {
  if (!appleEnabled() || !track.title) return null;
  const song = await findSong(track, { signal });
  if (!song) return null;
  if (song.hasTimeSyncedLyrics === false) return null;
  const source = {
    id: 'apple',
    name: 'Apple Music',
    url: `https://music.apple.com/${song.storefront}/song/${song.id}`,
    appleId: song.id,
    matchedBy: song.matchedBy,
  };
  const preferredLangs = [globalThis.navigator?.language?.split('-')[0], 'en'].filter(Boolean);
  let received = false;
  let parseError = null;
  for (const kind of ['syllable-lyrics', 'lyrics']) {
    for (const ttml of ttmlDocuments(await lyricsAttributes(song, kind, signal))) {
      received = true;
      try {
        const lyrics = parseTTML(ttml, { source, preferredLangs });
        if (lyrics.lines.length) return lyrics;
      } catch (e) {
        parseError = e;
      }
    }
  }
  if (!received) await verifyToken(signal);
  if (parseError) throw parseError;
  return null;
}

/** Cheap check for search badges: does Apple have time-synced lyrics? */
export async function probe(track, { signal } = {}) {
  if (!appleEnabled() || !track.title) return null;
  const song = await findSong(track, { signal });
  // Apple's time-synced lyrics are at least line-timed (often syllable-timed);
  // report the guaranteed level only.
  return song?.hasTimeSyncedLyrics ? 'line' : null;
}

/** Verify the token works (used by Settings). */
export async function testToken(signal) {
  local.remove(K_SF);
  const json = await am('/me/storefront', { signal });
  const sf = json?.data?.[0]?.id || null;
  if (sf) local.set(K_SF, sf);
  return sf;
}

export default { id: 'apple', name: 'Apple Music', fetch: fetchLyrics };
