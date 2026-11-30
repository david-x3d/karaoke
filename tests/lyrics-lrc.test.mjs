import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLRC, parsePlain } from '../src/lyrics/parse-lrc.js';
import { parseLyricsfile, parseYAML } from '../src/lyrics/parse-lyricsfile.js';
import { fromRecord } from '../src/lyrics/providers/lrclib.js';

const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('plain LRC fixture is line-synced and never gets words', () => {
  const l = parseLRC(fixture('lrclib-plain-line.lrc'));
  assert.equal(l.sync, 'line');
  assert.equal(l.lines[0].start, 27390);
  assert.equal(l.lines[0].end, 30180);
  assert.ok(l.lines.every((x) => x.words === null));
});

test('multiple timestamps, offset, metadata, gaps', () => {
  const l = parseLRC('[ti:x]\n[ar:y]\n[offset:+500]\n[00:12.00][01:30.00]chorus\n[00:20.00]verse\n[00:25.50]\n[00:40]last');
  assert.deepEqual(l.lines.map((x) => [x.text, x.start, x.end]), [
    ['chorus', 11500, 19500], ['verse', 19500, 25000], ['last', 39500, 89500], ['chorus', 89500, 94500],
  ]);
  assert.equal(parseLRC('[offset:-250]\n[00:01.00]a').lines[0].start, 1250);
});

test('A2 fixture: words, syllables, speaker prefix', () => {
  const l = parseLRC(fixture('lrclib-a2.lrc'));
  assert.equal(l.sync, 'syllable');
  const first = l.lines[0];
  assert.equal(first.agent, 'v2');
  assert.equal(first.alignEnd, true);
  assert.equal(first.text, 'apateu apateu');
  assert.deepEqual(first.words[0], { text: 'a', start: 6677, end: 7066, joinNext: true });
  assert.equal(first.words[1].joinNext, false);
  assert.equal(first.words.at(-1).end, 8240);
  assert.equal(first.end, 8240);
  assert.equal(parseLRC('[00:01.00]v1: <00:01.00>x<00:02.00>').lines[0].alignEnd, false);
});

test('A2 without trailing tag uses next line start; last line invents nothing', () => {
  const l = parseLRC('[00:01.00]<00:01.00>one <00:01.50>two\n[00:03.00]<00:03.00>end');
  assert.equal(l.lines[0].words[1].end, 3000);
  assert.deepEqual(l.lines[1].words[0], { text: 'end', start: 3000, end: 3000, joinNext: false });
});

test('A2 gaps, leading text, broken tags', () => {
  const l = parseLRC('[00:01.00]Hi <00:02.00>you<00:02.50> <00:03.00>there<00:04.00>\n[00:10.00]<00:12.00>b <00:11.00>a');
  assert.deepEqual(l.lines[0].words.map((w) => [w.text, w.start, w.end, w.joinNext]), [
    ['Hi', 1000, 2000, false], ['you', 2000, 2500, false], ['there', 3000, 4000, false],
  ]);
  assert.equal(l.lines[1].words, null);
  assert.equal(l.lines[1].text, 'b a');
});

test('plain text and untimed LRC', () => {
  const l = parsePlain('v1: a\n\nv2: b\n');
  assert.equal(l.sync, 'none');
  assert.deepEqual(l.lines.map((x) => [x.text, x.start, x.alignEnd]), [['a', 0, false], ['b', 0, true]]);
  assert.equal(parseLRC('just text').sync, 'none');
});

test('lyricsfile fixture: word ends and syllable splits', () => {
  const record = JSON.parse(fixture('lrclib-390-wordsync.json'));
  const l = parseLyricsfile(record.lyricsfile);
  assert.equal(l.sync, 'syllable');
  const [first, second] = l.lines;
  assert.deepEqual(first.words.map((w) => [w.text, w.start, w.end]), [
    ['I', 27395, 27549], ['been', 27549, 27740], ['tryna', 27740, 28077], ['call', 28077, 28960],
  ]);
  assert.equal(first.end, 28960);
  const e = second.words.find((w) => w.text === 'e');
  assert.equal(e.joinNext, true);
  assert.match(second.text, /long enough$/);
  assert.equal(fromRecord(record).source.url, 'https://lrclib.net/api/get/390');
});

test('lyricsfile carrying raw A2 text, and fromRecord picks the best form', () => {
  const record = JSON.parse(fixture('lrclib-16659711-a2.json'));
  const viaFile = parseLyricsfile(record.lyricsfile);
  assert.equal(viaFile.sync, 'syllable');
  assert.equal(viaFile.lines[0].text, 'apateu apateu');
  assert.equal(viaFile.lines[0].agent, 'v2');
  const l = fromRecord(record);
  assert.equal(l.sync, 'syllable');
  assert.doesNotMatch(l.lines[0].text, /<|v2:/);
});

test('YAML subset: quotes, block scalars, empty collections, instrumental', () => {
  const y = parseYAML('a: \'it\'\'s\'\nb: "x\\n\\u00e9"\nc: |-\n  one\n  two\nd: []\ne:\n  - f: 1\n    g: true\n  - h\ni: long plain\n  continued\nj: \'folded\n  quote\'\n');
  assert.deepEqual(y, { a: "it's", b: 'x\né', c: 'one\ntwo', d: [], e: [{ f: 1, g: true }, 'h'], i: 'long plain continued', j: 'folded quote' });
  const l = parseLyricsfile("version: '1.0'\nmetadata:\n  title: x\n  instrumental: true\nlines: []\n");
  assert.equal(l.instrumental, true);
  assert.equal(l.sync, 'none');
  assert.equal(l.lines.length, 0);
});

test('lyricsfile without end_ms uses next starts; plain-only is unsynced', () => {
  const l = parseLyricsfile('version: "1.0"\nlines:\n- text: a b\n  start_ms: 1000\n  words:\n  - text: "a "\n    start_ms: 1000\n  - text: b\n    start_ms: 1500\n- text: c\n  start_ms: 4000\n');
  assert.equal(l.lines[0].words[1].end, 4000);
  assert.equal(l.sync, 'word');
  assert.equal(parseLyricsfile('version: "1.0"\nlines: []\nplain: |-\n  x\n  y\n').lines.length, 2);
});
