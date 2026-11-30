import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeTitle, normalizeArtist, scoreCandidate, cleanTitle } from '../src/lyrics/match.js';
import { parseIndex, buildIndex, matchIndex } from '../src/lyrics/providers/amll.js';

const track = { title: 'Y.M.C.A. - Original Version 1978', artists: ['Village People'], album: "Cruisin'", durationMs: 287000, isrc: 'FR6V80878846' };
const cand = (o) => ({ title: 'YMCA', artists: ['Village People'], durationMs: 287000, ...o });

test('title normalization drops neutral qualifiers only', () => {
  assert.equal(normalizeTitle('Song - Remastered 2011'), 'song');
  assert.equal(normalizeTitle('Song - 2003 Remaster'), 'song');
  assert.equal(normalizeTitle('Song (feat. X) [Remastered]'), 'song');
  assert.equal(cleanTitle('(I Can\'t Get No) Satisfaction - Mono Version'), "(I Can't Get No) Satisfaction");
  for (const q of ['Live', 'Acoustic', 'Remix', 'Radio Edit', 'Extended', 'Instrumental', 'Sped Up']) {
    assert.notEqual(normalizeTitle(`Song - ${q}`), 'song', q);
  }
  assert.equal(normalizeArtist('The Weeknd'), 'weeknd');
});

test('scoring: duration, versions, artists', () => {
  assert.ok(scoreCandidate(track, cand()) >= 0.9);
  const weak = scoreCandidate(track, cand({ durationMs: 291000 }));
  assert.ok(weak >= 0.75 && weak < scoreCandidate(track, cand()));
  assert.equal(scoreCandidate(track, cand({ durationMs: 293000 })), 0);
  assert.equal(scoreCandidate(track, cand({ title: 'YMCA (Live)' })), 0);
  assert.equal(scoreCandidate(track, cand({ title: 'YMCA - Live / Remastered' })), 0);
  assert.equal(scoreCandidate(track, cand({ title: 'Macho Man' })), 0);
  assert.equal(scoreCandidate(track, cand({ artists: ['Someone Else'] })), 0);
  assert.ok(scoreCandidate({ ...track, title: 'APT.', artists: ['ROSÉ', 'Bruno Mars'] }, cand({ title: 'APT.', artists: 'Rosé, Bruno Mars, Rose' })) > 0.9);
  assert.ok(scoreCandidate({ title: 'Live and Let Die', artists: ['Wings'] }, { title: 'Live And Let Die - Remastered', artists: ['Wings'] }) > 0.8);
});

test('AMLL index: shape, isrc and name lookup for another Spotify id', () => {
  const entries = parseIndex(readFileSync(new URL('./fixtures/amll-index.sample.jsonl', import.meta.url), 'utf8') + '\nbroken{');
  const index = buildIndex(entries);
  const other = { ...track, key: 'spotify:4YOJFyjqh8eAcbKFfv88mV' };
  assert.equal(matchIndex(index, other)[0].matchedBy, 'isrc');
  assert.equal(matchIndex(index, { ...other, isrc: undefined })[0].matchedBy, 'name');
  assert.equal(matchIndex(index, { ...other, isrc: undefined, artists: ['Nobody'] }).length, 0);
  assert.equal(matchIndex(index, { ...other, key: 'spotify:54OR1VDpfkBuOY5zZjhZAY' })[0].matchedBy, 'spotify');
});
