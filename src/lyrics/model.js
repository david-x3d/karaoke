// Lyrics model helpers. Types are documented in docs/ARCHITECTURE.md.
import { t } from '../core/i18n.js';

export const SYNC_RANK = { none: 0, line: 1, word: 2, syllable: 3 };

/** Localized name of a sync level ('' for unknown levels). */
export const syncLabel = (level) => (Object.hasOwn(SYNC_RANK, level) ? t(`sync.${level}`) : '');

/** `SYNC_LABEL[level]` is syncLabel(level), resolved in the current language. */
export const SYNC_LABEL = Object.freeze(Object.defineProperties({}, Object.fromEntries(
  Object.keys(SYNC_RANK).map((level) => [level, { enumerable: true, get: () => syncLabel(level) }]),
)));

/** Re-translate generated attribution lines (cached results may be in another language). */
export function localizeSource(source) {
  if (source?.id === 'unison') {
    const attribution = source.author ? t('lyrics.unisonBy', { name: source.author }) : t('lyrics.unison');
    return { ...source, attribution };
  }
  if (source?.id === 'amll' && source.authorUrl) {
    const name = decodeURIComponent(source.authorUrl.split('/').pop());
    return { ...source, attribution: t('lyrics.ttmlBy', { name }) };
  }
  return source;
}

/** Derive the sync level from content (never trust a flag blindly). */
export function detectSync(lines) {
  if (!lines?.length) return 'none';
  let hasWords = false;
  let hasJoin = false;
  let hasTimes = false;
  for (const l of lines) {
    if (l.start > 0 || l.end > 0) hasTimes = true;
    for (const w of l.words || []) {
      hasWords = true;
      if (w.joinNext) hasJoin = true;
    }
  }
  if (hasJoin) return 'syllable';
  if (hasWords) return 'word';
  return hasTimes ? 'line' : 'none';
}

/**
 * Finalize parser output: sort, fill missing ends, compute sync, ids.
 * @param {Array} lines  partial LyricLine objects (start/text required)
 * @param {object} meta  { source, songwriters?, language? }
 */
export function makeLyrics(lines, meta) {
  const out = lines
    .filter((l) => l && (l.text?.trim() || l.words?.length || l.background))
    .map((l, i) => ({
      id: l.id || `l${i}`,
      start: l.start ?? 0,
      end: l.end ?? 0,
      text: l.text ?? (l.words ? wordsToText(l.words) : ''),
      words: l.words?.length ? l.words : null,
      background: l.background || null,
      agent: l.agent ?? null,
      alignEnd: !!l.alignEnd,
      translation: l.translation ?? null,
      romanization: l.romanization ?? null,
    }));
  const sync = detectSync(out);
  if (sync !== 'none') {
    out.sort((a, b) => a.start - b.start);
    for (let i = 0; i < out.length; i++) {
      const l = out[i];
      const lastWordEnd = l.words?.length ? l.words[l.words.length - 1].end : 0;
      if (!l.end || l.end <= l.start) {
        const next = out[i + 1];
        l.end = Math.max(lastWordEnd, next ? next.start : l.start + 5000);
      }
    }
  }
  return { sync, lines: out, offsetMs: 0, ...meta };
}

export function wordsToText(words) {
  let s = '';
  for (let i = 0; i < words.length; i++) {
    s += words[i].text;
    if (!words[i].joinNext && i < words.length - 1) s += ' ';
  }
  return s;
}

/** Binary search: index of the last line with start <= t, or -1. */
export function lineIndexAt(lyrics, t) {
  const lines = lyrics?.lines || [];
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** All line indices active at t (overlapping lines happen in duets / bg vocals). */
export function activeLineIndices(lyrics, t) {
  const lines = lyrics?.lines || [];
  const res = [];
  const last = lineIndexAt(lyrics, t);
  for (let i = last; i >= 0 && i >= last - 4; i--) {
    if (lines[i].start <= t && t < lines[i].end) res.unshift(i);
  }
  return res;
}

/** 0..1 progress of a timed unit at t. */
export const unitProgress = (u, t) =>
  t <= u.start ? 0 : t >= u.end ? 1 : (t - u.start) / Math.max(1, u.end - u.start);

/** Is `a` better quality than `b`? */
export const betterThan = (a, b) => !b || SYNC_RANK[a?.sync] > SYNC_RANK[b.sync];
