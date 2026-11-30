import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseXML, attr, textContent } from '../src/lyrics/xml.js';
import { parseTTML, parseTime } from '../src/lyrics/parse-ttml.js';

const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const doc = (body, head = '') =>
  `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><head><metadata>${head}</metadata></head><body><div>${body}</div></body></tt>`;

test('xml: entities, CDATA, comments, self-closing, quoted ">"', () => {
  const root = parseXML(`<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><!-- c --><ns:a k="1 &gt; 0" q='>'>&amp;&lt;&#65;&#x42;&apos;&quot;&bogus;<![CDATA[<raw&>]]><b/><!-- <c> --></ns:a>`);
  assert.equal(root.local, 'a');
  assert.equal(root.prefix, 'ns');
  assert.equal(attr(root, 'k'), '1 > 0');
  assert.equal(attr(root, 'q'), '>');
  assert.equal(textContent(root), '&<AB\'"&bogus;<raw&>');
  assert.equal(root.children.filter((c) => typeof c !== 'string').length, 1);
  assert.throws(() => parseXML('not xml'));
});

test('time formats', () => {
  assert.equal(parseTime('01:02:03.456'), 3723456);
  assert.equal(parseTime('02:03.456'), 123456);
  assert.equal(parseTime('0:27.440'), 27440);
  assert.equal(parseTime('62.345'), 62345);
  assert.equal(parseTime('62.345s'), 62345);
  assert.equal(parseTime('62345ms'), 62345);
  assert.equal(parseTime('1.5m'), 90000);
  for (const bad of [null, '', 'abc', '1:2:3:4', '-1s']) assert.equal(parseTime(bad), null);
});

test('YMCA: syllables, translations excluded, source metadata', () => {
  const l = parseTTML(fixture('amll-ymca.ttml'), { source: { id: 'amll', name: 'AMLL' } });
  assert.equal(l.sync, 'syllable');
  assert.equal(l.lines[0].text, "Young man, there's no need to feel down");
  assert.deepEqual(l.lines[0].words[0], { text: 'Young', start: 27629, end: 27764, joinNext: false });
  assert.match(l.lines[0].translation, /年轻人/);
  assert.equal(l.translationLang, 'zh-CN');
  const all = l.lines.flatMap((x) => x.words || []);
  assert.ok(all.every((w) => !/\p{Script=Han}/u.test(w.text)));
  const i = all.findIndex((w, n) => w.text === 'un' && all[n + 1]?.text.startsWith('happy'));
  assert.ok(i >= 0, 'un+happy present');
  assert.equal(all[i].joinNext, true);
  assert.ok(l.lines.some((x) => x.text.includes('unhappy')));
});

test('APT.: duet, background vocals, malformed span, Korean syllables', () => {
  const l = parseTTML(fixture('amll-apt.ttml'));
  assert.equal(l.sync, 'syllable');
  assert.equal(l.lines[0].text, '채영이가 좋아하는');
  assert.equal(l.lines[0].words[0].joinNext, true);
  assert.equal(l.lines[0].words[3].joinNext, false);
  assert.ok(l.lines.filter((x) => x.agent === 'v2').every((x) => x.alignEnd));
  assert.ok(l.lines.filter((x) => x.agent === 'v1').every((x) => !x.alignEnd));

  const l15 = l.lines.find((x) => x.id === 'L15');
  assert.equal(l15.text, "I'm trying to kiss your lips for real");
  assert.equal(l15.background.text, '(Uh huh uh huh)');
  assert.equal(l15.background.start, 25012);
  assert.equal(l15.background.words.length, 4);
  assert.equal(l15.end, 26007);

  const l72 = l.lines.find((x) => x.id === 'L72');
  assert.equal(l72.text, 'Just meet me at the');
  assert.deepEqual(l72.words.at(-1), { text: 'at the', start: 154041, end: 154487, joinNext: false });
  assert.equal(l72.start, 153146);
  assert.equal(l72.background.words[0].text, '(Uh,');
  assert.equal(l72.background.words[0].joinNext, false); // trailing space inside the span
  for (const line of l.lines) for (const w of line.words) assert.ok(w.start > 0 && w.end >= w.start);
});

test('Cruel Summer: songwriters, agents, bg, header translations', () => {
  const l = parseTTML(fixture('amll-cruel-summer.ttml'));
  assert.deepEqual(l.songwriters, ['Taylor Swift', 'Jack Antonoff', 'Annie Clark']);
  assert.equal(l.language, 'en');
  assert.equal(l.lines[0].agent, 'v2');
  assert.equal(l.lines[0].alignEnd, true);
  const l3 = l.lines.find((x) => x.id === 'L3');
  assert.match(l3.translation, /脑海中的狂热幻想/);
  const l4 = l.lines.find((x) => x.id === 'L4');
  assert.match(l4.text, /^You know that I caught it$/);
  assert.match(l4.background.text, /^\(Oh yeah, you're right, I want it\)$/);
});

test('formatted file: newline indentation joins, inner trailing spaces separate', () => {
  const l = parseTTML(doc(`<p begin="1s" end="3s">
      <span begin="1s" end="1.5s">Hel</span>
      <span begin="1.5s" end="2s">lo </span>
      <span begin="2s" end="3s">there</span>
    </p>`));
  assert.equal(l.lines[0].text, 'Hello there');
  assert.equal(l.sync, 'syllable');
});

test('formatted file without any spacing evidence keeps Latin words apart', () => {
  const l = parseTTML(doc(`<p begin="1s" end="3s">
      <span begin="1s" end="2s">Hello</span>
      <span begin="2s" end="3s">there</span>
    </p>`));
  assert.equal(l.lines[0].text, 'Hello there');
  assert.equal(l.sync, 'word');
});

test('line-level, unsynced, agents, transliteration and x-roman', () => {
  const head = `<ttm:agent xml:id="v1" type="person"/><ttm:agent xml:id="v2" type="person"/><ttm:agent xml:id="v1000" type="group"/>
    <iTunesMetadata><translations><translation xml:lang="es"><text for="L1">Hola</text></translation></translations>
    <transliterations><transliteration xml:lang="ko-Latn"><text for="L1"><span begin="1s" end="2s">an</span><span begin="2s" end="3s">nyeong</span></text></transliteration></transliterations></iTunesMetadata>`;
  const l = parseTTML(doc('<p begin="1s" end="3s" itunes:key="L1" ttm:agent="v1">안녕</p><p begin="3s" end="4s" ttm:agent="v2">B<span ttm:role="x-roman">bee</span></p><p begin="4s" end="5s" ttm:agent="v1000">All</p>', head));
  assert.equal(l.sync, 'line');
  assert.equal(l.lines[0].words, null);
  assert.equal(l.lines[0].translation, 'Hola');
  assert.equal(l.lines[0].romanization, 'annyeong');
  assert.equal(l.lines[1].text, 'B');
  assert.equal(l.lines[1].romanization, 'bee');
  assert.deepEqual(l.lines.map((x) => x.alignEnd), [false, true, false]);

  const plain = parseTTML(doc('<p>one</p><p>two</p>'));
  assert.equal(plain.sync, 'none');
  assert.deepEqual(plain.lines.map((x) => [x.text, x.start, x.end]), [['one', 0, 0], ['two', 0, 0]]);
});

test('mostly-bad timing falls back to line level; leading bad span merges forward', () => {
  const l = parseTTML(doc('<p begin="10s" end="12s"><span begin="0s" end="0s">a</span> <span begin="0s" end="0s">b</span> <span begin="11s" end="12s">c</span></p><p begin="13s" end="15s"><span begin="0s" end="0s">x</span> <span begin="13s" end="14s">y</span> <span begin="14s" end="15s">z</span></p>'));
  assert.equal(l.lines[0].words, null);
  assert.equal(l.lines[0].text, 'a b c');
  assert.deepEqual(l.lines[1].words.map((w) => w.text), ['x y', 'z']);
  assert.equal(l.lines[1].words[0].start, 13000);
});
