// TTML (Apple Music style / AMLL TTML DB / Unison) → Lyrics.
//
// Malformed timing policy (we never invent times): a timed span whose times are
// unusable (unparsable, end < begin, the 00:00/00:00 placeholder inside a later
// line, or far before its line) loses its timing and its text is merged into the
// previous good unit (or the next one if it comes first). If most spans of a
// vocal are bad, that vocal falls back to line-level. A <p> without any timing in
// an otherwise timed file is merged into the neighbouring line the same way.

import { parseXML, attr, findAll, textContent } from './xml.js';
import { t } from '../core/i18n.js';
import { makeLyrics, wordsToText } from './model.js';

/** TTML time expression → ms, or null. */
export function parseTime(value) {
  if (value == null) return null;
  const v = String(value).trim();
  let ms = null;
  let m;
  if ((m = v.match(/^(\d+(?:\.\d+)?)(ms|h|m|s)$/))) {
    ms = Number(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]];
  } else if (/^(?:\d+:){0,2}\d+(?:\.\d+)?$/.test(v)) {
    ms = v.split(':').reduce((acc, p) => acc * 60 + Number(p), 0) * 1000;
  }
  return ms == null ? null : Math.round(ms * 1000) / 1000;
}

const collapse = (s) => s.replace(/\s+/g, ' ').trim();
const roleOf = (el) => attr(el, 'role');

/** Text of an element without translation / romanization / background children. */
function plainText(el, skip = ['x-bg', 'x-translation', 'x-roman']) {
  return el.children
    .map((c) => {
      if (typeof c === 'string') return c;
      if (c.local === 'br') return ' ';
      return skip.includes(roleOf(c)) ? '' : plainText(c, skip);
    })
    .join('');
}

const hasElementChild = (el) => el.children.some((c) => typeof c !== 'string' && c.local !== 'br');

/**
 * Flatten a <p> or x-bg span into tokens: timed units, loose text and gaps.
 * A literal space is a word boundary ("hard"); whitespace containing a newline is
 * indentation ("soft") and only counts if the file offers no other evidence.
 */
function tokenize(el, out, side) {
  for (const c of el.children) {
    if (typeof c === 'string') {
      if (!c.trim()) {
        if (c) out.push({ gap: /[\n\t]/.test(c) ? 'soft' : 'hard' });
      } else {
        out.push({ text: c, loose: true });
      }
      continue;
    }
    if (c.local === 'br') { out.push({ gap: 'hard' }); continue; }
    const role = roleOf(c);
    if (role === 'x-translation') { side?.translations.push({ lang: attr(c, 'lang'), text: collapse(plainText(c)) }); continue; }
    if (role === 'x-roman') { side?.romans.push({ lang: attr(c, 'lang'), text: collapse(plainText(c)) }); continue; }
    if (role === 'x-bg') { side?.backgrounds.push(c); continue; }
    const begin = attr(c, 'begin');
    const end = attr(c, 'end');
    if ((begin != null || end != null) && !hasElementChild(c)) {
      out.push({ text: textContent(c), start: parseTime(begin), end: parseTime(end) });
    } else {
      tokenize(c, out, side);
    }
  }
}

/** tokens → { units, invalid } where each unit remembers the whitespace after it. */
function buildUnits(tokens, anchor, stats) {
  const units = [];
  let pending = null; // text waiting for the next good unit
  let invalid = 0;
  let gap = null;
  const mark = (g) => { if (g === 'hard' || !gap) gap = g; };
  const flushGap = () => {
    if (!gap) return;
    if (pending) pending.space = pending.space === 'hard' ? 'hard' : gap;
    else if (units.length) {
      const u = units[units.length - 1];
      if (u.after !== 'hard') u.after = gap;
    }
    gap = null;
  };
  const merge = (text, trailing) => {
    flushGap();
    const prev = units[units.length - 1];
    if (prev && !pending) {
      prev.text += (prev.after ? ' ' : '') + text;
      prev.after = trailing;
    } else if (pending) {
      pending.text += (pending.space ? ' ' : '') + text;
      pending.space = trailing;
    } else pending = { text, space: trailing };
  };

  for (const t of tokens) {
    if (t.gap) { mark(t.gap); if (t.gap === 'hard') stats.hard++; continue; }
    const text = collapse(t.text);
    const lead = /^\s/.test(t.text) ? (/^\s*\n/.test(t.text) ? 'soft' : 'hard') : null;
    const trail = /\s$/.test(t.text) ? (/\n\s*$/.test(t.text) ? 'soft' : 'hard') : null;
    if (lead) { mark(lead); if (lead === 'hard') stats.hard++; }
    if (!text) continue;
    if (trail === 'hard') stats.hard++;
    const bad = !t.loose && (
      t.start == null || t.end == null || t.end < t.start ||
      (t.start === 0 && t.end === 0 && anchor > 0) ||
      (anchor != null && t.start < anchor - 10000)
    );
    if (t.loose || bad) {
      if (bad) invalid++;
      merge(text, trail);
      continue;
    }
    flushGap();
    const unit = { text, start: t.start, end: t.end, after: trail };
    if (pending) {
      unit.text = pending.text + (pending.space ? ' ' : '') + unit.text;
      pending = null;
    }
    units.push(unit);
  }
  flushGap();
  return { units, invalid };
}

function finishWords(units, softIsSpace) {
  return units.map((u, i) => ({
    text: u.text,
    start: u.start,
    end: u.end,
    joinNext: i < units.length - 1 && !(u.after === 'hard' || (softIsSpace && u.after === 'soft')),
  }));
}

function pickByLang(list, preferred) {
  const items = list.filter((x) => x.text);
  for (const p of preferred) {
    const hit = items.find((x) => x.lang?.toLowerCase().startsWith(p.toLowerCase()));
    if (hit) return hit;
  }
  return items[0] || null;
}

/** iTunesMetadata translations / transliterations keyed by itunes:key. */
function headerTexts(root, container, item) {
  const map = new Map();
  for (const group of findAll(root, container)) {
    for (const t of findAll(group, item)) {
      // "replacement" translations restate the lyrics (e.g. another script).
      if (attr(t, 'type') === 'replacement') continue;
      const lang = attr(t, 'lang');
      for (const text of findAll(t, 'text')) {
        const key = attr(text, 'for');
        if (!key) continue;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push({ lang, text: collapse(plainText(text)) });
      }
    }
  }
  return map;
}

/**
 * @param {string} text TTML document
 * @param {{source?: object, preferredLangs?: string[]}} [opts]
 * @returns {import('./model.js').Lyrics}
 */
export function parseTTML(text, { source = { id: 'ttml', name: 'TTML' }, preferredLangs = ['en'] } = {}) {
  const root = parseXML(text);
  if (root.local !== 'tt') throw new Error(t('lyrics.notTtml'));
  const head = findAll(root, 'head')[0];
  const body = findAll(root, 'body')[0];
  if (!body) throw new Error(t('lyrics.ttmlNoBody'));

  const agents = new Map();
  let translations = new Map();
  let romans = new Map();
  const songwriters = [];
  if (head) {
    for (const a of findAll(head, 'agent')) {
      const id = attr(a, 'id');
      if (id) agents.set(id, attr(a, 'type'));
    }
    translations = headerTexts(head, 'translations', 'translation');
    romans = headerTexts(head, 'transliterations', 'transliteration');
    for (const s of findAll(head, 'songwriter')) songwriters.push(collapse(textContent(s)));
    for (const m of findAll(head, 'meta')) {
      if (attr(m, 'key') === 'songwriter') songwriters.push(collapse(attr(m, 'value') || ''));
    }
  }

  const paragraphs = [];
  (function walk(el, agent) {
    for (const c of el.children) {
      if (typeof c === 'string') continue;
      const own = attr(c, 'agent') || agent;
      if (c.local === 'p') paragraphs.push({ p: c, agent: own });
      else walk(c, own);
    }
  })(body, attr(body, 'agent'));

  const isGroup = (id) => agents.get(id) === 'group' || id === 'v1000';
  const primary = agents.has('v1') ? 'v1' : paragraphs.map((x) => x.agent).find((a) => a && !isGroup(a));
  const forceLine = /^line$/i.test(attr(root, 'timing') || '');
  const stats = { hard: 0 };
  let translationLang = null;

  const raw = paragraphs.map(({ p, agent }) => {
    const side = { translations: [], romans: [], backgrounds: [] };
    const tokens = [];
    tokenize(p, tokens, side);
    const pStart = parseTime(attr(p, 'begin'));
    let pEnd = parseTime(attr(p, 'end'));
    const pDur = parseTime(attr(p, 'dur'));
    if (pEnd == null && pStart != null && pDur != null) pEnd = pStart + pDur;
    const main = buildUnits(tokens, pStart, stats);

    const bgs = side.backgrounds.map((el) => {
      const bgTokens = [];
      const nested = { translations: [], romans: [], backgrounds: [] };
      tokenize(el, bgTokens, nested);
      const start = parseTime(attr(el, 'begin'));
      const end = parseTime(attr(el, 'end'));
      return { el, start, end, ...buildUnits(bgTokens, start ?? pStart, stats) };
    });

    const key = attr(p, 'key');
    const tr = pickByLang([...side.translations, ...(translations.get(key) || [])], preferredLangs);
    const ro = pickByLang([...side.romans, ...(romans.get(key) || [])], ['ja-Latn', 'ko-Latn', 'zh-Latn']);
    const translation = tr && tr.text !== collapse(plainText(p)) ? tr.text : null;
    if (translation) translationLang ||= tr.lang || null;
    return { p, agent, pStart, pEnd, main, bgs, translation, romanization: ro?.text || null };
  });

  // Pretty-printed file with no spacing evidence at all: newlines must separate words.
  const softIsSpace = stats.hard === 0 &&
    /\p{Script=Latin}/u.test(raw.map((r) => r.main.units.map((u) => u.text).join('')).join(''));

  const lines = [];
  for (const r of raw) {
    const usable = !forceLine && r.main.units.length && r.main.invalid <= r.main.units.length &&
      !(r.main.units.length === 1 && /\s/.test(r.main.units[0].text) && !r.main.invalid);
    const words = usable ? finishWords(r.main.units, softIsSpace) : null;
    const lineText = words ? wordsToText(words) : collapse(plainText(r.p));

    let background = null;
    if (r.bgs.length) {
      const units = r.bgs.flatMap((b) => b.units.map((u, i) =>
        (i === b.units.length - 1 ? { ...u, after: 'hard' } : u)));
      const invalid = r.bgs.reduce((n, b) => n + b.invalid, 0);
      const bgWords = !forceLine && units.length && invalid <= units.length &&
        !(units.length === 1 && /\s/.test(units[0].text))
        ? finishWords(units, softIsSpace) : null;
      const bgText = bgWords ? wordsToText(bgWords) : collapse(r.bgs.map((b) => plainText(b.el)).join(' '));
      const starts = [...r.bgs.map((b) => b.start), ...units.map((u) => u.start)].filter((t) => t != null && t > 0);
      const ends = [...r.bgs.map((b) => b.end), ...units.map((u) => u.end)].filter((t) => t != null && t > 0);
      if (bgText) {
        background = {
          text: bgText,
          start: starts.length ? Math.min(...starts) : r.pStart ?? 0,
          end: ends.length ? Math.max(...ends) : r.pEnd ?? 0,
          words: bgWords,
        };
      }
    }

    const starts = [r.pStart, words?.[0].start, background?.start || null].filter((t) => t != null);
    const ends = [r.pEnd, ...(words || []).map((w) => w.end), background?.end || null].filter((t) => t != null);
    if (!lineText && !background) continue;
    lines.push({
      id: attr(r.p, 'key') || undefined,
      timed: starts.length > 0,
      start: starts.length ? Math.min(...starts) : 0,
      end: ends.length ? Math.max(...ends) : 0,
      text: lineText,
      words,
      background,
      agent: r.agent || null,
      alignEnd: !!r.agent && !isGroup(r.agent) && r.agent !== primary,
      translation: r.translation,
      romanization: r.romanization,
    });
  }

  return makeLyrics(mergeUntimed(lines), {
    source,
    ...(songwriters.length ? { songwriters: [...new Set(songwriters.filter(Boolean))] } : {}),
    ...(attr(root, 'lang') ? { language: attr(root, 'lang') } : {}),
    ...(translationLang ? { translationLang } : {}),
  });
}

function mergeUntimed(lines) {
  const timed = lines.filter((l) => l.timed);
  if (timed.length === lines.length) return lines;
  // Mostly untimed: present the whole thing as unsynced rather than mixing.
  if (timed.length < lines.length * 0.8) {
    return lines.map((l) => ({ ...l, start: 0, end: 0, words: null, background: l.background && { ...l.background, start: 0, end: 0, words: null } }));
  }
  const append = (line, extra, before) => {
    const join = (a, b) => (before ? `${b} ${a}` : `${a} ${b}`);
    line.text = join(line.text, extra);
    if (line.words) {
      const i = before ? 0 : line.words.length - 1;
      const w = { ...line.words[i] };
      w.text = join(w.text, extra);
      line.words = line.words.with(i, w);
    }
  };
  const out = [];
  let lead = '';
  for (const l of lines) {
    if (l.timed) {
      if (lead) { append(l, lead, true); lead = ''; }
      out.push(l);
    } else if (out.length) append(out[out.length - 1], l.text, false);
    else lead = lead ? `${lead} ${l.text}` : l.text;
  }
  return out;
}
