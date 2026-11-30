// Finds an instrumental / karaoke version of a Spotify track on Spotify.
// Spotify audio is DRM-protected, so vocals can't be removed from it; the
// closest real thing is switching to another recording without vocals.
//
// Preference: the original artist's official "Instrumental" of the same
// recording (duration within 2 s → identical timing, lyrics stay in sync),
// then karaoke productions ("Karaoke Version", "Originally Performed by …",
// "in the Style of …") within 3 s (re-recordings: timing mapped proportionally).
import { idb } from '../core/persist.js';
import { normalizeText } from '../core/util.js';
import { cleanTitle, versionTags, normalizeArtist } from '../lyrics/match.js';

const HIT_TTL = 30 * 24 * 3600e3;
const MISS_TTL = 5 * 24 * 3600e3;
const cacheKey = (trackKey) => `instr:v1:${trackKey}`;

// Version tags that must agree between original and alternative.
const STRICT_TAGS = ['live', 'acoustic', 'remix', 'edit', 'extended', 'spedup', 'slowed', 'demo', 'acappella', 'orchestral', 'reprise', 'rerecorded'];
const KARAOKE_RE = /\b(karaoke|backing track|originally performed|in the style of|made famous|as made famous|playback version|sing ?along)\b/i;
const INSTR_RE = /\binstrumental\b/i;
// Productions that still carry a lead vocal.
const HAS_VOCALS_RE = /\b(with lead vocals?|lead vocal|guide vocals?|vocal version|demonstration|demo version|a ?cappella|acapella|vocals only|vocal mix)\b/i;
const REPUTABLE = ['karaoke version', 'sing king', 'stingray karaoke', 'zoom karaoke', 'ameritz', 'party tyme', 'the karaoke channel', 'musiq karaoke', 'sing2piano', 'karaoke hits', 'singsong karaoke'];

/** Main title without any (…)/[…] qualifier or " - …" suffix, normalized. */
export function headTitle(title) {
  const s = String(title || '')
    .replace(/[（［]/g, '(').replace(/[）］]/g, ')')
    .replace(/\s*[([][^()[\]]*[)\]]/g, ' ')
    .split(/\s+[-–—]\s+/)[0];
  return normalizeText(s).replace(/ /g, '');
}

const artistKey = (a) => normalizeArtist(a).replace(/ /g, '');

/**
 * Classify a candidate as an instrumental of `track`.
 * @param {{title:string, artists:string[], durationMs:number}} track
 * @param {{title:string, artists:string[], album?:string, durationMs:number, uri?:string}} c
 * @returns {null|{kind:'official'|'karaoke', exactTiming:boolean, score:number, label:string}}
 */
export function scoreInstrumental(track, c) {
  if (!c || !track || c.uri && c.uri === track.uri) return null;
  const head = headTitle(track.title);
  if (!head || headTitle(c.title) !== head) return null;
  const otags = versionTags(track.title);
  const ctags = versionTags(c.title);
  if (otags.has('instrumental') || otags.has('karaoke')) return null; // already one
  if (STRICT_TAGS.some((t) => otags.has(t) !== ctags.has(t))) return null;
  if (HAS_VOCALS_RE.test(c.title)) return null;

  const meta = `${c.title} ${c.album || ''} ${(c.artists || []).join(' ')}`;
  const isInstr = ctags.has('instrumental') || INSTR_RE.test(c.title);
  const isKaraoke = ctags.has('karaoke') || KARAOKE_RE.test(meta);
  if (!isInstr && !isKaraoke) return null;

  const want = new Set((track.artists || []).map(artistKey).filter(Boolean));
  const candArtists = (c.artists || []).map(artistKey);
  const sameArtist = candArtists.some((a) => want.has(a));
  const diff = track.durationMs > 0 && c.durationMs > 0 ? Math.abs(track.durationMs - c.durationMs) : Infinity;
  const label = c.artists?.[0] || '';

  if (sameArtist && isInstr && !KARAOKE_RE.test(meta)) {
    if (diff <= 2000) return { kind: 'official', exactTiming: true, score: 1 - diff / 20000, label };
    if (diff <= 5000) return { kind: 'official', exactTiming: false, score: 0.8 - diff / 50000, label };
    return null;
  }
  if (diff > 3000) return null;
  // Karaoke production: must reference the original artist, unless the
  // duration is a near-perfect match.
  const mainArtist = normalizeText(normalizeArtist(track.artists?.[0] || ''));
  const mentions = sameArtist || (mainArtist && normalizeText(meta).includes(mainArtist));
  if (!mentions && diff > 1000) return null;
  const reputable = REPUTABLE.some((r) => normalizeText(label).includes(r));
  const score = 0.45 + (mentions ? 0.15 : 0) + (reputable ? 0.1 : 0) + 0.15 * (1 - diff / 3000);
  return { kind: 'karaoke', exactTiming: false, score: Math.round(score * 1000) / 1000, label };
}

/** Best candidate from a list. */
export function pickInstrumental(track, candidates) {
  let best = null;
  for (const c of candidates || []) {
    const s = scoreInstrumental(track, c);
    if (s && (!best || s.score > best.score)) best = { ...s, uri: c.uri, id: c.id, title: c.title, artists: c.artists, durationMs: c.durationMs };
  }
  return best;
}

const inflight = new Map();

/**
 * Find (and cache) the best instrumental for a Spotify track.
 * @param {import('./spotify-api.js').api} api
 * @returns {Promise<null|{kind, exactTiming, score, label, uri, id, title, artists, durationMs}>}
 */
export function findInstrumental(api, track, { signal } = {}) {
  if (!track || track.provider !== 'spotify') return Promise.resolve(null);
  if (inflight.has(track.key)) return inflight.get(track.key);
  const p = (async () => {
    const cached = await idb.get(cacheKey(track.key));
    if (cached) return cached.alt || null;
    const title = cleanTitle(track.title).replace(/\s*[([].*?[)\]]/g, '').trim() || track.title;
    const artist = track.artists?.[0] || '';
    let best = pickInstrumental(track, await api.search(`${title} ${artist} instrumental`, { limit: 10, signal }));
    if (!best?.exactTiming) {
      const more = pickInstrumental(track, await api.search(`${title} ${artist} karaoke`, { limit: 10, signal }));
      if (more && (!best || more.score > best.score)) best = more;
    }
    await idb.set(cacheKey(track.key), { alt: best }, best ? HIT_TTL : MISS_TTL);
    return best;
  })();
  inflight.set(track.key, p);
  p.finally(() => inflight.delete(track.key)).catch(() => {});
  return p;
}
