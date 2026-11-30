import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackClock } from '../src/playback/clock.js';

function fake() { let t = 1000; const c = new PlaybackClock({ now: () => t }); return { c, adv: (d) => (t += d), at: () => t }; }

test('interpolates while playing, freezes on pause', () => {
  const { c, adv } = fake();
  c.set(0, true); adv(1000);
  assert.equal(Math.round(c.now()), 1000);
  c.pause(1000); adv(5000);
  assert.equal(Math.round(c.now()), 1000);
});

test('small drift corrected smoothly and monotonically', () => {
  const { c, adv } = fake();
  c.set(0, true); adv(1000);
  let jumps = 0; c.onJump(() => jumps++);
  c.sync(800, { playing: true }); // we are 200ms ahead
  let prev = c.now();
  for (let i = 0; i < 200; i++) { adv(10); const n = c.now(); assert.ok(n >= prev, `monotonic at ${i}`); prev = n; }
  // after 2s, displayed converges to truth: 800 + 2000
  assert.ok(Math.abs(c.now() - 2800) < 5, `converged ${c.now()}`);
  assert.equal(jumps, 0);
});

test('large drift / seek jumps and fires onJump', () => {
  const { c, adv } = fake();
  c.set(0, true); adv(500);
  let jumped = null; c.onJump((p) => (jumped = p));
  c.sync(60000, { playing: true });
  assert.equal(jumped, 60000);
  assert.equal(Math.round(c.now()), 60000);
});

test('latency compensation with at', () => {
  const { c, adv, at } = fake();
  c.set(0, true);
  adv(1000);
  const sampleAt = at() - 100; // sample was true 100ms ago
  c.sync(900, { playing: true, at: sampleAt }); // projects to 1000
  assert.ok(Math.abs(c.now() - 1000) < 1);
});
