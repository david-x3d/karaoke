// Title/artist normalization and candidate scoring across lyric sources.

import { normalizeText } from '../core/util.js';

// Qualifiers that do not change the recording's timing.
const NOISE = [
  /^(feat|ft|featuring)\b\.?/i,
  /^with\s+\S/i,
  /\bre-?master(ed)?\b(?!.*\b(live|remix|acoustic|edit)\b)/i,
  /^(the\s+)?original(\s+(album|single))?(\s+(version|mix|recording))?(\s+\d{4})?$/i,
  /^(\d{4}\s+)?(mono|stereo)(\s+(version|mix))?(\s+\d{4})?$/i,
  /^(album|single|explicit|clean|main)(\s+version)?$/i,
  /^from\s+(the\s+)?["“'‘]|^from\s+.*\b(soundtrack|motion picture|film|movie|series)\b|\bsoundtrack\s+version$/i,
  /^(bonus track|deluxe( edition| version)?|official( (music )?(video|audio))?|lyrics?( video)?)$/i,
];

// Qualifiers that mean "a different recording"; a mismatch disqualifies.
const VERSIONS = {
  live: /\b(live|unplugged)\b/i,
  acoustic: /\b(acoustic|stripped|unplugged)\b/i,
  remix: /\b(remix(ed)?|rework|vip|(club|dance|dub|house) mix|mashup)\b/i,
  edit: /\b(radio|single|short) (edit|mix)\b|\bedit\b/i,
  extended: /\bextended\b/i,
  instrumental: /\binstrumental\b/i,
  karaoke: /\b(karaoke|backing track)\b/i,
  spedup: /\b(sped[ -]?up|nightcore)\b/i,
  slowed: /\bslowed\b/i,
  demo: /\bdemo\b/i,
  acappella: /\ba[ ]?cappella\b/i,
  rerecorded: /\b(taylor'?s?.? version|re-?record(ed|ing))/i,
  orchestral: /\b(orchestral|symphonic|piano version)\b/i,
  reprise: /\breprise\b/i,
};

function splitTitle(title) {
  const qualifiers = [];
  let base = String(title || '').replace(/[（［]/g, '(').replace(/[）］]/g, ')');
  base = base.replace(/\s*[([]([^()[\]]*)[)\]]/g, (m, q) => { qualifiers.push({ q: q.trim(), raw: m }); return '\u0000' + (qualifiers.length - 1) + '\u0000'; });
  const [head, ...tails] = base.split(/\s+[-–—]\s+/);
  const feat = /\s+(feat\.|ft\.|featuring\s)\s*.*$/i;
  return { head: head.replace(feat, ''), tails: tails.map((t) => t.replace(feat, '')).filter(Boolean), qualifiers };
}

const isNoise = (q) => {
  const s = q.trim();
  if (/^(feat|ft|featuring|with)\b/i.test(s)) return NOISE.some((re) => re.test(s));
  // "Live / 2011 Remaster" still names a different recording.
  return NOISE.some((re) => re.test(s)) && !Object.values(VERSIONS).some((re) => re.test(s));
};
const restore = (s, qualifiers) =>
  s.replace(/\u0000(\d+)\u0000/g, (_, i) => (isNoise(qualifiers[i].q) ? '' : qualifiers[i].raw));

/** Title with timing-neutral qualifiers removed, original casing kept (for API queries). */
export function cleanTitle(title) {
  const { head, tails, qualifiers } = splitTitle(title);
  const parts = [head, ...tails.filter((t) => !isNoise(t.replace(/\u0000\d+\u0000/g, '')))]
    .map((p) => restore(p, qualifiers).trim())
    .filter(Boolean);
  return parts.join(' - ').replace(/\s+/g, ' ').trim() || String(title || '').trim();
}

export const normalizeTitle = (title) => normalizeText(cleanTitle(title));

/** Title without any qualifier at all. */
const baseTitle = (title) => normalizeText(splitTitle(title).head.replace(/\u0000\d+\u0000/g, ' '));

/** Set of version-changing qualifiers found in parentheses / dash suffixes. */
export function versionTags(title) {
  const { tails, qualifiers } = splitTitle(title);
  const found = new Set();
  for (const q of [...tails, ...qualifiers.map((x) => x.q)]) {
    if (isNoise(q)) continue;
    for (const [tag, re] of Object.entries(VERSIONS)) if (re.test(q)) found.add(tag);
  }
  return found;
}

export function normalizeArtist(artist) {
  return normalizeText(String(artist || '').replace(/\s+-\s+topic$/i, '').replace(/\s*[([]?\b(feat\.|ft\.|featuring)\s.*$/i, ''))
    .replace(/^the /, '');
}

function artistKeys(artists) {
  const keys = new Set();
  for (const a of [artists].flat()) {
    if (!a) continue;
    for (const part of [a, ...String(a).split(/\s*(?:,|;|\/|&|、|\bfeat\.?|\bft\.|\bfeaturing\b|\band\b|\bwith\b|\s[x×]\s)\s*/i)]) {
      const k = normalizeArtist(part).replace(/ /g, '');
      if (k) keys.add(k);
    }
  }
  return keys;
}

const squash = (s) => s.replace(/ /g, '');

function titleScore(a, b) {
  const x = squash(normalizeTitle(a));
  const y = squash(normalizeTitle(b));
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bx = squash(baseTitle(a));
  const by = squash(baseTitle(b));
  // Only forgive an extra qualifier when one side has none ("Song (Interlude)" vs "Song").
  return bx && bx === by && (x === bx || y === by) ? 0.8 : 0;
}

/**
 * 0..1 confidence that `candidate` is the same recording as `track`.
 * Duration: ≤2s strong, 2–5s weak, >5s reject (unknown is neutral).
 * @param {{title:string, artists:string[], album?:string, durationMs?:number}} track
 * @param {{title:string, artists:string[]|string, album?:string, durationMs?:number}} candidate
 */
export function scoreCandidate(track, candidate) {
  const title = titleScore(track.title, candidate.title);
  if (!title) return 0;
  const va = versionTags(track.title);
  const vb = versionTags(candidate.title);
  if (va.size !== vb.size || [...va].some((t) => !vb.has(t))) return 0;

  const wanted = [track.artists].flat().filter(Boolean);
  const have = artistKeys(candidate.artists);
  const matches = (a) => [...artistKeys(a)].some((k) => have.has(k));
  const artist = !wanted.length ? 0 : matches(wanted[0]) ? 1 : wanted.some(matches) ? 0.7 : 0;
  if (!artist) return 0;

  let duration = 0.7;
  if (track.durationMs > 0 && candidate.durationMs > 0) {
    const diff = Math.abs(track.durationMs - candidate.durationMs);
    if (diff > 5000) return 0;
    duration = diff <= 2000 ? 1 : 0.4;
  }
  const al = normalizeTitle(track.album || '');
  const bl = normalizeTitle(candidate.album || '');
  const album = al && al === bl ? 1 : 0;
  let score = 0.45 * title + 0.3 * artist + 0.2 * duration + 0.05 * album;
  const live = /\blive\b/;
  if (live.test(bl) && !live.test(al) && !va.has('live')) score -= 0.1;
  return Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000;
}
