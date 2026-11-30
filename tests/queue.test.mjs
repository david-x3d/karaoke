import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEntry, addTo, removeFrom, moveIn, advanceIn, backIn } from '../src/queue/queue.js';
const T = (n) => ({ key: 'spotify:' + n, title: n });
const empty = { current: null, upcoming: [], history: [] };
test('add / next / now / advance / back / move / remove', () => {
  let q = empty;
  const a = makeEntry(T('a')), b = makeEntry(T('b')), c = makeEntry(T('c')), d = makeEntry(T('d'));
  q = addTo(q, a); q = addTo(q, b); q = addTo(q, c, 'next');
  assert.deepEqual(q.upcoming.map((e) => e.track.title), ['c', 'a', 'b']);
  q = advanceIn(q); assert.equal(q.current.track.title, 'c');
  q = addTo(q, d, 'now'); assert.equal(q.current.track.title, 'd'); assert.equal(q.history[0].track.title, 'c');
  q = backIn(q); assert.equal(q.current.track.title, 'c'); assert.equal(q.upcoming[0].track.title, 'd');
  q = moveIn(q, b.qid, 0); assert.equal(q.upcoming[0].track.title, 'b');
  q = removeFrom(q, a.qid); assert.ok(!q.upcoming.find((e) => e.qid === a.qid));
});
