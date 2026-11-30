// Dev fixture: an ORIGINAL song ("Paper Lanterns") with hand-written timing,
// exposed at every sync level so the renderer can be checked side by side.
//
// Tiny score DSL per line:  'text:ms'  a timed unit (whole word)
//                           'syl-:ms'  a syllable joined to the next unit (joinNext)
//                           '~:ms'     a rest (time passes, no unit)
// Units without ':ms' last 300ms.

import { makeLyrics } from '../../src/lyrics/model.js';

function units(start, spec) {
  let t = start;
  const out = [];
  for (const tok of spec.trim().split(/\s+/)) {
    const m = tok.match(/^(.*?)(?::(\d+))?$/);
    let text = m[1];
    const dur = Number(m[2] || 300);
    if (text === '~') { t += dur; continue; }
    const joinNext = text.endsWith('-') && text.length > 1;
    if (joinNext) text = text.slice(0, -1);
    text = text.replace(/_/g, ' ');
    out.push({ text, start: t, end: t + dur, joinNext });
    t += dur;
  }
  return out;
}

const text = (ws) => ws.reduce((s, w, i) => s + w.text + (!w.joinNext && i < ws.length - 1 ? ' ' : ''), '');

/** line(startMs, spec, { bg: [startMs, spec], agent, alignEnd, translation, romanization }) */
function line(start, spec, o = {}) {
  const words = units(start, spec);
  const l = {
    start,
    end: words[words.length - 1].end,
    text: text(words),
    words,
    agent: o.agent || 'v1',
    alignEnd: !!o.alignEnd,
    translation: o.translation || null,
    romanization: o.romanization || null,
    background: null,
  };
  if (o.bg) {
    const bw = units(o.bg[0], o.bg[1]);
    l.background = { text: text(bw), start: bw[0].start, end: bw[bw.length - 1].end, words: bw };
  }
  return l;
}

// ---------------------------------------------------------------------------
// The score (≈ 2:20). Intro 9.2s, an instrumental break at ~1:12.
// ---------------------------------------------------------------------------
const SCORE = [
  // Verse 1
  line(9200, 'We:240 fold-:200 ed:220 pa-:260 per:240 lan-:300 terns:620'),
  line(12400, 'out:260 of:180 ev-:240 ery:240 note:360 you:260 wrote:820'),
  line(15600, 'and:200 let:220 them:220 drift:420 a-:200 bove:300 the:180 har-:320 bor:600'),
  line(19200, 'like:240 a:160 prom-:300 ise:260 left:300 a-:260 float:1900'),

  // Pre-chorus (background echo)
  line(23400, 'Hold:420 on,:460 ~:220 hold:420 on:900', { bg: [25600, '(hold:380 on):900'] }),
  line(27300, 'the:220 tide:480 is:240 turn-:320 ing:300 slow:1700'),

  // Chorus (long sustained notes)
  line(31600, 'So:240 light:380 it:200 up,:520 light:380 it:200 up:780'),
  line(34600, 'To-:420 night:2600 ~:200 we:260 glow:1200', { bg: [36000, '(ooh,:600 to-:300 night):1000'] }),
  line(40200, "I'll:260 be:220 the:200 glow:520 you:260 fol-:280 low:320 home:1100", { agent: 'v2', alignEnd: true }),
  line(43600, "We're:260 burn-:300 ing:260 bright-:320 er:240 than:220 the:220 moon:1500", { bg: [46200, '(bright-:240 er:220 than:200 the:200 moon):900'] }),
  line(48900, 'Light:360 it:200 up,:600 light:360 it:200 up!:1400', { agent: 'v1000' }),
  line(53200, 'Has-:260 ta:240 que:220 vuel-:320 va:280 el:220 mar:1300', { translation: 'Until the sea comes back to us' }),
  line(57400, 'we:240 hold:380 the:200 har-:300 bor:300 in:200 our:240 hands:1300'),
  line(61600, 'Oh,:700 ~:120 we:240 hold:400 it:300 like:300 a:200 flame:2400'),

  // ~9.5s instrumental break, then Verse 2
  line(76200, 'Salt:420 in:180 the:180 air:400 and:200 stat-:280 ic:220 on:200 the:180 ra-:240 di-:200 o:560'),
  line(80600, 'You:240 hum:360 the:180 cho-:280 rus:280 that:200 we:200 nev-:240 er:200 got:280 to:200 know:900', { agent: 'v2', alignEnd: true }),
  line(85200, '夜-:420 明-:380 け-:360 ま-:380 で:1300', { romanization: 'yoake made', translation: 'until the dawn breaks' }),
  line(88800, "we'll:260 keep:340 on:240 sing-:300 ing,:420 sing-:300 ing:1100"),
  line(92800, 'Ooh-:900 -oh-:700 -oh:2200', { bg: [94900, '(sing-:300 ing):900'] }),

  // Final chorus
  line(98600, 'So:240 light:380 it:200 up,:520 light:380 it:200 up:780'),
  line(101600, 'To-:420 night:2600 ~:200 we:260 glow:1200'),
  line(107200, "I'll:260 be:220 the:200 glow:520 you:260 fol-:280 low:320 home:1100", { agent: 'v2', alignEnd: true }),
  line(110800, "We're:260 burn-:300 ing:260 bright-:320 er:240 than:220 the:220 moon:1700"),
  line(114600, 'pa-:240 per:260 lan-:300 terns:500 ~:200 all:300 the:200 way:500 home:2600'),
];

export const DURATION_MS = 128000;

const SOURCE = {
  syllable: { id: 'amll', name: 'AMLL TTML DB', url: 'https://github.com/Steve-xmh/amll-ttml-db' },
  word: { id: 'lrclib', name: 'LRCLIB (enhanced LRC)' },
  line: { id: 'lrclib', name: 'LRCLIB' },
  none: { id: 'lrclib', name: 'LRCLIB' },
};
const META = { songwriters: ['Mara Vey', 'Jonah Ilse'], language: 'en' };

const clone = (x) => JSON.parse(JSON.stringify(x));

/** merge joinNext runs into whole words */
function toWords(ws) {
  if (!ws) return null;
  const out = [];
  let cur = null;
  for (const w of ws) {
    if (!cur) cur = { text: w.text, start: w.start, end: w.end, joinNext: false };
    else { cur.text += w.text; cur.end = w.end; }
    if (!w.joinNext) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}

export function fixture(level) {
  const lines = clone(SCORE);
  if (level === 'word') {
    for (const l of lines) {
      l.words = toWords(l.words);
      if (l.background) l.background.words = toWords(l.background.words);
    }
  } else if (level === 'line') {
    for (const l of lines) {
      l.words = null;
      if (l.background) l.background.words = null;
    }
  } else if (level === 'none') {
    for (const l of lines) {
      l.words = null;
      l.start = 0; l.end = 0;
      if (l.background) l.background = { ...l.background, start: 0, end: 0, words: null };
    }
  }
  return makeLyrics(lines, { source: SOURCE[level] || SOURCE.syllable, ...META });
}
