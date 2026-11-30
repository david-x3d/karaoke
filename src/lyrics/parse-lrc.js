// LRC (line + enhanced "A2" word tags) and plain text → Lyrics.
//
// A2 word end = next <tag>. A trailing tag closes the last word; without one the
// last word ends at the next LRC timestamp (authored data). On the very last line
// with no closing tag the word gets end === start (we do not invent a duration).

import { makeLyrics, wordsToText } from './model.js';
import { t } from '../core/i18n.js';

const LINE_TAG = /^\s*\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/;
const WORD_TAG = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/g;
const SPEAKER = /^\s*(v\d{1,4})\s*:\s*/i;

const toMs = (m, s) => Math.round((Number(m) * 60 + Number(s.replace(':', '.'))) * 1000);

export const hasWordTags = (s) => /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/.test(s || '');

/**
 * Parse the content of one lyric line (after the [timestamp]).
 * @param {string} content
 * @param {{start:number, nextStart?:number|null, offset?:number}} ctx  times already offset-adjusted;
 *        `offset` is subtracted from the inline word tags.
 */
export function parseLineContent(content, { start, nextStart = null, offset = 0 }) {
  let agent = null;
  const takeSpeaker = (s) => s.replace(SPEAKER, (_, v) => { agent = v.toLowerCase(); return ''; });
  let body = takeSpeaker(content);

  const parts = []; // { time, text }
  let last = 0;
  let time = null;
  for (const m of body.matchAll(WORD_TAG)) {
    parts.push({ time, text: body.slice(last, m.index) });
    time = Math.max(0, toMs(m[1], m[2]) - offset);
    last = m.index + m[0].length;
  }
  parts.push({ time, text: body.slice(last) });
  if (!agent && parts.length > 1 && !parts[0].text.trim()) parts[1].text = takeSpeaker(parts[1].text);

  const text = parts.map((p) => p.text).join('').replace(/\s+/g, ' ').trim();
  const line = { start, end: nextStart ?? 0, text, words: null, agent, alignEnd: agent === 'v2' };
  if (parts.length === 1) return line;

  // Text before the first tag starts with the line itself.
  parts[0].time = start;
  const times = parts.slice(parts[0].text.trim() ? 0 : 1).map((p) => p.time);
  const monotonic = times.every((t, i) => !i || t >= times[i - 1]);
  if (!monotonic || times[0] < start - 1000) return line; // broken tags: keep line timing only

  const words = [];
  let closing = null;
  for (let i = 0; i < parts.length; i++) {
    const { time: at, text: raw } = parts[i];
    const word = raw.replace(/\s+/g, ' ').trim();
    const prev = words[words.length - 1];
    if (prev && prev.end == null) prev.end = at;
    if (!word) {
      if (prev && raw) prev.joinNext = false;
      if (i === parts.length - 1 && prev) closing = at;
      continue;
    }
    if (prev && /^\s/.test(raw)) prev.joinNext = false;
    words.push({ text: word, start: at, end: null, joinNext: !/\s$/.test(raw) });
  }
  if (!words.length) return line;
  const tail = words[words.length - 1];
  if (tail.end == null) tail.end = Math.max(tail.start, nextStart ?? tail.start);
  tail.joinNext = false;
  line.words = words;
  line.text = wordsToText(words);
  line.end = closing ?? (nextStart != null ? Math.max(nextStart, tail.end) : tail.end > tail.start ? tail.end : 0);
  return line;
}

/** @returns {import('./model.js').Lyrics} */
export function parseLRC(text, { source = { id: 'lrc', name: 'LRC' } } = {}) {
  const src = String(text || '').replace(/^﻿/, '');
  const offsetTag = src.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im);
  // LRC convention: a positive offset makes lyrics appear earlier.
  const offset = offsetTag ? Number(offsetTag[1]) : 0;
  const shift = (t) => Math.max(0, t - offset);

  const entries = [];
  for (let row of src.split(/\r\n?|\n/)) {
    const stamps = [];
    let m;
    while ((m = row.match(LINE_TAG))) {
      stamps.push(toMs(m[1], m[2]));
      row = row.slice(m[0].length);
    }
    if (!stamps.length) continue;
    // With several timestamps, absolute word tags only describe the occurrence they sit in.
    let owner = 0;
    const firstTag = hasWordTags(row) && [...row.matchAll(WORD_TAG)][0];
    if (stamps.length > 1 && firstTag) {
      const t = toMs(firstTag[1], firstTag[2]);
      const before = stamps.map((s, i) => [t - s, i]).filter(([d]) => d >= -1000).sort((a, b) => a[0] - b[0]);
      owner = before.length ? before[0][1] : 0;
    }
    stamps.forEach((s, i) => {
      entries.push({ start: shift(s), content: i === owner ? row : row.replace(WORD_TAG, '') });
    });
  }
  if (!entries.length) return parsePlain(src, { source });
  entries.sort((a, b) => a.start - b.start);

  const lines = [];
  for (let i = 0; i < entries.length; i++) {
    const { start, content } = entries[i];
    // Empty timestamp lines count as "next start": they end the previous line (instrumental gap).
    let j = i + 1;
    while (j < entries.length && entries[j].start <= start) j++;
    const nextStart = entries[j]?.start ?? null;
    const line = parseLineContent(content, { start, nextStart, offset });
    if (line.text) lines.push(line);
  }
  return makeLyrics(lines, { source });
}

/** Unsynced lyrics: one line per non-empty row, all times 0. */
export function parsePlain(text, { source = { id: 'plain', name: t('lyrics.plainText') } } = {}) {
  const lines = String(text || '')
    .replace(/^﻿/, '')
    .split(/\r\n?|\n/)
    .map((r) => r.replace(/^\s*\[(?:ti|ar|al|au|by|offset|length|re|ve|la):[^\]]*\]\s*$/i, '').trim())
    .filter(Boolean)
    .map((row) => {
      const m = row.match(SPEAKER);
      const agent = m ? m[1].toLowerCase() : null;
      return { start: 0, end: 0, text: m ? row.slice(m[0].length) : row, agent, alignEnd: agent === 'v2' };
    });
  return makeLyrics(lines, { source });
}
