// LRCLIB "lyricsfile" (YAML v1.0) → Lyrics, using a small YAML-subset reader:
// block maps/sequences, plain / quoted / block scalars, and empty [] {}.
//
// Words only carry start_ms: a word ends where the next one starts, the last one
// at the line's end_ms (else next line start, else end === start).

import { makeLyrics, wordsToText } from './model.js';
import { parseLineContent, parsePlain, hasWordTags } from './parse-lrc.js';

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s'"\-#[{|>][^:]*?|-[^\s:][^:]*?):(?:[ \t]+|$)/;
const ESC = { n: '\n', t: '\t', r: '\r', 0: '\0', '"': '"', '\\': '\\', '/': '/', ' ': ' ', N: '\u0085', _: ' ', L: ' ', P: ' ', b: '\b', f: '\f', e: '\x1b' };

export function parseYAML(source) {
  const rows = String(source).replace(/^﻿/, '').split(/\r\n?|\n/);
  let i = 0;
  const indentOf = (r) => r.length - r.trimStart().length;
  const skippable = (r) => !r.trim() || /^\s*#/.test(r) || /^(---|\.\.\.)\s*$/.test(r);
  const peek = () => { while (i < rows.length && skippable(rows[i])) i++; return i < rows.length ? rows[i] : null; };

  function node(minIndent) {
    const row = peek();
    if (row == null) return null;
    const ind = indentOf(row);
    if (ind < minIndent) return null;
    const t = row.slice(ind);
    if (t === '-' || t.startsWith('- ')) return seq(ind);
    if (KEY.test(t)) return map(ind);
    i++;
    return scalar(t, ind - 1);
  }

  function seq(ind) {
    const out = [];
    for (let row; (row = peek()) != null && indentOf(row) === ind;) {
      const t = row.slice(ind);
      if (t !== '-' && !t.startsWith('- ')) break;
      const rest = t.slice(1).trimStart();
      if (!rest) { i++; out.push(node(ind + 1)); continue; }
      const col = ind + (t.length - rest.length);
      if (KEY.test(rest) || rest === '-' || rest.startsWith('- ')) {
        rows[i] = ' '.repeat(col) + rest; // re-read the item as a nested node
        out.push(node(col));
      } else { i++; out.push(scalar(rest, ind)); }
    }
    return out;
  }

  function map(ind) {
    const out = {};
    for (let row; (row = peek()) != null && indentOf(row) === ind;) {
      const t = row.slice(ind);
      const m = t.match(KEY);
      if (!m) break;
      i++;
      const key = /^["']/.test(m[1]) ? unquote(m[1]) : m[1];
      const rest = t.slice(m[0].length).trim();
      let value;
      if (rest && !rest.startsWith('#')) value = scalar(rest, ind);
      else {
        const next = peek();
        const ni = next == null ? -1 : indentOf(next);
        // Sequences may sit at the same indentation as their key.
        value = ni > ind || (ni === ind && /^-(\s|$)/.test(next.slice(ni))) ? node(ni) : null;
      }
      if (key !== '__proto__') out[key] = value;
    }
    return out;
  }

  function unquote(q) {
    const body = q.slice(1, -1);
    if (q[0] === "'") return body.replace(/''/g, "'");
    return body.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|\n[ \t]*|.)/g, (_, e) => {
      if (e.length > 1 && 'xuU'.includes(e[0])) return String.fromCodePoint(parseInt(e.slice(1), 16));
      return e[0] === '\n' ? '' : ESC[e] ?? e;
    });
  }

  // `first` is the text after "key: "; `parent` the indentation of the owning key/dash.
  function scalar(first, parent) {
    const q = first[0];
    if (q === '"' || q === "'") {
      const re = q === '"' ? /^"(?:[^"\\]|\\[\s\S])*"/ : /^'(?:[^']|'')*'/;
      let buf = first;
      let m;
      while (!(m = buf.match(re)) && i < rows.length) {
        // multi-line quoted scalar: line folding
        const next = rows[i++].trim();
        buf = !next ? `${buf}\n` : buf.endsWith('\n') ? buf + next : `${buf} ${next}`;
      }
      if (!m) throw new Error('lyricsfile: unterminated string');
      return unquote(m[0]);
    }
    const block = first.match(/^([|>])([+-]?)\d*[+-]?\s*$/);
    if (block) {
      const body = [];
      let base = null;
      while (i < rows.length && (!rows[i].trim() || indentOf(rows[i]) > parent)) {
        if (rows[i].trim()) base ??= indentOf(rows[i]);
        body.push(rows[i].slice(base ?? rows[i].length));
        i++;
      }
      let out = block[1] === '|' ? body.join('\n') : body.join('\n').replace(/([^\n])\n(?=[^\n])/g, '$1 ');
      out = out.replace(/\n+$/, '');
      return block[2] === '-' ? out : `${out}\n`;
    }
    let v = first.replace(/\s+#.*$/, '').trim();
    while (i < rows.length && rows[i].trim() && indentOf(rows[i]) > parent && !/^\s*(#|- )/.test(rows[i]) && !KEY.test(rows[i].trim())) {
      v += ` ${rows[i++].trim()}`;
    }
    if (v === '[]') return [];
    if (v === '{}') return {};
    if (/^(null|Null|NULL|~)$/.test(v)) return null;
    if (/^(true|True|TRUE)$/.test(v)) return true;
    if (/^(false|False|FALSE)$/.test(v)) return false;
    if (/^[+-]?\d+(\.\d+)?$/.test(v)) return Number(v);
    return v;
  }

  return node(0);
}

const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v) => (v == null ? '' : String(v));

function wordList(raw, lineEnd) {
  const words = [];
  let lastStart = -Infinity;
  for (const w of raw) {
    const full = str(w?.text);
    const start = num(w?.start_ms);
    const text = full.replace(/\s+/g, ' ').trim();
    const prev = words[words.length - 1];
    if (prev && /^\s/.test(full)) prev.joinNext = false;
    if (!text) continue;
    if (start == null || start < lastStart) return null; // unusable word timing → line level
    lastStart = start;
    words.push({ text, start, end: num(w.end_ms), joinNext: !/\s$/.test(full) });
  }
  if (!words.length) return null;
  words.forEach((w, i) => {
    const bound = words[i + 1]?.start ?? lineEnd ?? w.start;
    w.end = Math.max(w.start, w.end ?? bound);
  });
  words[words.length - 1].joinNext = false;
  return words;
}

/** @returns {import('./model.js').Lyrics} */
export function parseLyricsfile(text, { source = { id: 'lyricsfile', name: 'Lyricsfile' } } = {}) {
  const doc = parseYAML(text);
  if (!doc || typeof doc !== 'object' || !('lines' in doc || 'plain' in doc || 'metadata' in doc)) {
    throw new Error('Not a lyricsfile document');
  }
  const meta = doc.metadata || {};
  const extra = { source, ...(meta.language ? { language: str(meta.language) } : {}) };
  if (meta.instrumental === true) return makeLyrics([], { ...extra, instrumental: true });

  const offset = num(meta.offset_ms) || 0; // same sign convention as LRC [offset:]
  const shift = (t) => (t == null ? null : Math.max(0, t - offset));
  const all = Array.isArray(doc.lines) ? doc.lines : [];
  const timed = all.filter((l) => num(l?.start_ms) != null).sort((a, b) => num(a.start_ms) - num(b.start_ms));
  if (!timed.length) {
    const plain = str(doc.plain) || all.map((l) => str(l?.text)).join('\n');
    return { ...parsePlain(plain, { source }), ...extra };
  }

  const lines = timed.map((l, i) => {
    const start = shift(num(l.start_ms));
    const end = shift(num(l.end_ms));
    const nextStart = shift(num(timed[i + 1]?.start_ms));
    const raw = Array.isArray(l.words) ? l.words.map((w) => ({
      text: w?.text, start_ms: shift(num(w?.start_ms)), end_ms: shift(num(w?.end_ms)),
    })) : [];
    const content = str(l.text);
    // Some uploads carry raw LRC speaker prefixes / A2 tags inside `text`.
    const fromText = parseLineContent(content, { start, nextStart: end ?? nextStart, offset });
    const stripped = raw.map((w, j) => (j ? w : { ...w, text: str(w.text).replace(/^\s*v\d{1,4}\s*:\s*/i, '') }));
    const words = wordList(stripped, end ?? nextStart) || (hasWordTags(content) ? fromText.words : null);
    return {
      start,
      end: end ?? nextStart ?? 0,
      text: words ? wordsToText(words) : fromText.text,
      words,
      agent: fromText.agent,
      alignEnd: fromText.alignEnd,
    };
  });
  return makeLyrics(lines.filter((l) => l.text), extra);
}
