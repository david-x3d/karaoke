// PlaybackClock — the single source of "what time is it in the song" for the
// lyrics renderer. Providers feed it authoritative samples; it interpolates with
// performance.now() between samples and corrects small drift smoothly (never
// running backwards while playing) and large drift / seeks instantly.

const JUMP_MS = 350;        // drift beyond this is treated as a discontinuity
const MIN_TAU = 350;        // ms, time constant for smooth drift correction

const perfNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class PlaybackClock {
  constructor({ now = perfNow } = {}) {
    this._now = now;
    this._pos = 0;          // authoritative position at _at
    this._at = now();
    this._rate = 1;
    this._playing = false;
    this._corr = 0;         // display correction (ms) decaying to 0
    this._corrAt = this._at;
    this._tau = MIN_TAU;
    this._jumpFns = new Set();
    this._lastOut = 0;
    this.source = null;
    this.lastSampleAt = 0;
  }

  get playing() { return this._playing; }

  /** raw (uncorrected) position at time t */
  _raw(t) {
    return this._playing ? this._pos + (t - this._at) * this._rate : this._pos;
  }

  _corrAtTime(t) {
    if (!this._corr) return 0;
    const dt = t - this._corrAt;
    const c = this._corr * Math.exp(-dt / this._tau);
    if (Math.abs(c) < 0.5) { this._corr = 0; return 0; }
    return c;
  }

  /** Interpolated playback position in ms. */
  now() {
    const t = this._now();
    let out = this._raw(t) + (this._playing ? this._corrAtTime(t) : 0);
    // Guarantee monotonic output while playing (tiny float jitter, slewing).
    if (this._playing && out < this._lastOut && this._lastOut - out < JUMP_MS) out = this._lastOut;
    this._lastOut = out;
    return Math.max(0, out);
  }

  /**
   * Feed an authoritative sample.
   * @param {number} positionMs
   * @param {{playing:boolean, at?:number, rate?:number, source?:string, force?:boolean}} opts
   *   at: performance.now() timestamp when positionMs was true (latency compensation)
   */
  sync(positionMs, { playing, at, rate = 1, source, force = false } = {}) {
    const t = this._now();
    at = at ?? t;
    // Project the sample to "now".
    const sampleNow = playing ? positionMs + Math.max(0, t - at) * rate : positionMs;
    const displayed = this.now();
    const err = sampleNow - displayed;
    const stateChanged = playing !== this._playing;

    this.source = source ?? this.source;
    this.lastSampleAt = t;
    this._rate = rate;

    if (force || Math.abs(err) > JUMP_MS || !playing) {
      const isJump = force || Math.abs(err) > JUMP_MS;
      this._pos = sampleNow;
      this._at = t;
      this._playing = playing;
      this._corr = 0;
      this._lastOut = sampleNow;
      if (isJump) this._emitJump(sampleNow);
      return;
    }

    if (stateChanged) {
      // resuming from pause: start exactly from the sample
      this._pos = sampleNow;
      this._at = t;
      this._playing = playing;
      this._corr = 0;
      this._lastOut = sampleNow;
      return;
    }

    // Small drift while playing: re-anchor to the truth but keep showing the
    // old curve, decaying the difference away smoothly. Choosing tau > |corr|
    // keeps the displayed rate positive (monotonic).
    this._pos = sampleNow;
    this._at = t;
    this._playing = true;
    this._corr = displayed - sampleNow;
    this._corrAt = t;
    this._tau = Math.max(MIN_TAU, Math.abs(this._corr) * 1.6);
  }

  /** Hard set (seek / track load). Always fires onJump. */
  set(positionMs, playing = this._playing) {
    this.sync(positionMs, { playing, force: true });
  }

  pause(positionMs) {
    this.sync(positionMs ?? this.now(), { playing: false });
  }

  onJump(fn) {
    this._jumpFns.add(fn);
    return () => this._jumpFns.delete(fn);
  }

  _emitJump(pos) {
    for (const fn of [...this._jumpFns]) {
      try { fn(pos); } catch (e) { console.error('[clock] onJump', e); }
    }
  }
}

/**
 * A stable proxy so UI can hold one clock reference while the engine swaps
 * providers underneath.
 */
export class ClockProxy {
  constructor() {
    this._target = new PlaybackClock();
    this._jumpFns = new Set();
    this._off = null;
    this._bind();
  }
  _bind() {
    this._off?.();
    this._off = this._target.onJump((p) => this._jumpFns.forEach((fn) => fn(p)));
  }
  attach(clock) {
    if (clock === this._target) return;
    this._target = clock;
    this._bind();
    this._jumpFns.forEach((fn) => fn(clock.now()));
  }
  now() { return this._target.now(); }
  get playing() { return this._target.playing; }
  get target() { return this._target; }
  onJump(fn) {
    this._jumpFns.add(fn);
    return () => this._jumpFns.delete(fn);
  }
}
