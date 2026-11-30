// Unison (https://unison.betterlyrics.org) — community lyrics database.
// Data license: Unison Community License (people, non-profits and open-source
// projects only). Attribution is MANDATORY wherever the lyrics are shown: the UI
// must display lyrics.source.attribution, linking the "Lyrics from Unison" text to
// source.url and the submitter name to source.authorUrl.

import { parseTTML } from '../parse-ttml.js';
import { t } from '../../core/i18n.js';
import { parseLRC, parsePlain } from '../parse-lrc.js';
import { cleanTitle, scoreCandidate } from '../match.js';
import { request, wait, spotifyId, normalizeIsrc, HttpError } from './http.js';

const BASE = 'https://unison.betterlyrics.org';

export function lookupUrl(track, { withSpotify = true } = {}) {
  const q = new URLSearchParams();
  if (track.isrc) q.set('isrc', normalizeIsrc(track.isrc));
  const sid = spotifyId(track);
  if (sid && withSpotify) q.set('spotify', sid);
  if (track.title && track.artists?.[0]) {
    q.set('song', cleanTitle(track.title));
    q.set('artist', track.artists[0]);
    if (track.durationMs > 0) q.set('duration', String(Math.round(track.durationMs / 1000)));
  }
  return q.size ? `${BASE}/lyrics?${q}` : null;
}

/** Convert an API `data` object into Lyrics, or null if it is not a trustworthy match. */
export function fromRecord(data, track) {
  if (!data?.lyrics) return null;
  const matchedBy = data.matchedBy || null;
  if (matchedBy !== 'isrc' && !scoreCandidate(track, { title: data.song, artists: data.artist })) return null;
  const who = data.submitter?.displayName;
  const source = {
    id: 'unison',
    name: 'Unison',
    url: data.videoId ? `${BASE}/song/${encodeURIComponent(data.videoId)}` : BASE,
    license: 'Unison Community License 1.0',
    attribution: who ? t('lyrics.unisonBy', { name: who }) : t('lyrics.unison'),
    ...(data.submitter?.keyId ? { authorUrl: `${BASE}/curator/${encodeURIComponent(data.submitter.keyId)}` } : {}),
    ...(who ? { author: who } : {}),
    matchedBy,
    // A linked video may be a different release: timing can drift.
    ...(matchedBy === 'linked_video' ? { weakMatch: true } : {}),
  };
  const parser = data.format === 'ttml' ? parseTTML : data.format === 'lrc' ? parseLRC : parsePlain;
  const lyrics = parser(data.lyrics, { source });
  if (!lyrics.lines.length) return null;
  if (data.language && !lyrics.language) lyrics.language = data.language;
  return lyrics;
}

async function fetchLyrics(track, { signal } = {}) {
  let url = lookupUrl(track);
  if (!url) return null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await request(url, { signal });
    if (res.status === 404 || res.status === 400) return null;
    if (res.status === 503) {
      // LOOKUP_PENDING: the Spotify id is still being resolved. Retry once, then drop it.
      const secs = Number(res.headers.get('retry-after')) || 2;
      if (attempt === 0 && secs <= 3) { await wait(secs * 1000, signal); continue; }
      const without = lookupUrl(track, { withSpotify: false });
      if (without && without !== url) { url = without; continue; }
    }
    if (!res.ok) throw new HttpError(`Unison ${res.status}`, res.status);
    return fromRecord(JSON.parse(res.text)?.data, track);
  }
  throw new HttpError('Unison lookup pending', 503);
}

export default { id: 'unison', name: 'Unison', fetch: fetchLyrics };
