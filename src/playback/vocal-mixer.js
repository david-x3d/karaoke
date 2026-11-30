// Web Audio graph for local files: live vocal level 0..1 without interrupting
// playback. Two paths feed one master gain:
//
//  1. Element path (<audio> → MediaElementSource) with the "simple" vocal
//     reducer: classic center-channel (mid) cancellation limited to the vocal
//     band, so bass/kick (<120 Hz) and air (>8 kHz) stay:
//        out_ch = in_ch − k·(M − LP120(M) − HP8k(M)),   M = (L+R)/2,  k = 1 − level
//     The in-band mid is cancelled exactly (same samples, no filter phase in the
//     subtracted term); only the kept bands go through filters.
//  2. Stem path (AI): two sample-locked AudioBufferSourceNodes,
//        out = mix + (level − 1)·vocals
//     i.e. 100 % = untouched original, 0 % = original minus the vocal stem.
//
// Switching paths cross-fades in ~150 ms. The graph is built lazily (first
// time a level below 100 % or stems are needed) so plain playback stays on the
// element's own output path.

const LOW_CUT = 120;
const HIGH_CUT = 8000;
const SMOOTH = 0.03;   // s, time constant for slider moves (no zipper noise)
const XFADE = 0.15;    // s, element ↔ stems cross-fade

export class VocalMixer {
  /** @param {HTMLMediaElement} audio */
  constructor(audio) {
    this.audio = audio;
    this.ctx = null;
    this.level = 1;
    this.volume = audio.volume;
    this.failed = false;
    this._stems = null;   // { mix: AudioBuffer, vocals: AudioBuffer }
    this._srcs = null;    // active AudioBufferSourceNodes
  }

  get built() { return !!this.ctx; }

  /** Build the graph. Returns false when Web Audio is unavailable. */
  ensure() {
    if (this.ctx) return true;
    if (this.failed) return false;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx({ latencyHint: 'playback' });
      const g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
      const biquad = (type, f) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = Math.SQRT1_2; return n; };

      const master = g(this.volume);
      master.connect(ctx.destination);

      // --- Element path with the simple (mid/side) vocal reducer.
      const src = ctx.createMediaElementSource(this.audio);
      const elemGain = g(1);
      const split = ctx.createChannelSplitter(2);
      const merge = ctx.createChannelMerger(2);
      src.connect(split);
      split.connect(merge, 0, 0);
      split.connect(merge, 1, 1);
      const mid = g(1);
      const halfL = g(0.5);
      const halfR = g(0.5);
      split.connect(halfL, 0); split.connect(halfR, 1);
      halfL.connect(mid); halfR.connect(mid);
      // D = LP(M) + HP(M) − M  (= −vocal band of M); 4th-order skirts.
      const d = g(1);
      const lp1 = biquad('lowpass', LOW_CUT), lp2 = biquad('lowpass', LOW_CUT);
      const hp1 = biquad('highpass', HIGH_CUT), hp2 = biquad('highpass', HIGH_CUT);
      mid.connect(lp1).connect(lp2).connect(d);
      mid.connect(hp1).connect(hp2).connect(d);
      mid.connect(g(-1)).connect(d);
      const cut = g(1 - this.level);
      d.connect(cut);
      cut.connect(merge, 0, 0);
      cut.connect(merge, 0, 1);
      merge.connect(elemGain).connect(master);

      // --- Stem path.
      const stemBus = g(0);
      const mixGain = g(1);
      const vocGain = g(this.level - 1);
      mixGain.connect(stemBus);
      vocGain.connect(stemBus);
      stemBus.connect(master);

      this.ctx = ctx;
      this.n = { master, elemGain, cut, stemBus, mixGain, vocGain };
      this.audio.volume = 1; // volume now lives in `master`
      return true;
    } catch (err) {
      console.warn('[vocal-mixer] Web Audio unavailable', err);
      this.failed = true;
      this.ctx = null;
      return false;
    }
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
  }

  /** Extra output delay the graph adds on top of the element's own clock (ms). */
  get latencyMs() {
    if (!this.ctx) return 0;
    return ((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000;
  }

  setLevel(level) {
    this.level = Math.max(0, Math.min(1, level));
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.n.cut.gain.setTargetAtTime(1 - this.level, t, SMOOTH);
    this.n.vocGain.gain.setTargetAtTime(this.level - 1, t, SMOOTH);
  }

  setVolume(v) {
    this.volume = v;
    if (!this.ctx) { this.audio.volume = v; return; }
    this.n.master.gain.setTargetAtTime(v, this.ctx.currentTime, SMOOTH);
  }

  // ---- Stem transport ------------------------------------------------------
  get hasStems() { return !!this._stems; }
  get stemDuration() { return this._stems ? this._stems.mix.duration : 0; }

  setStems(stems) {
    this.stopStems();
    this._stems = stems;
  }

  /**
   * Start both stems sample-locked at `offset` seconds, audible from ctx time `when`.
   * @returns {number} ctx time that corresponds to song position 0
   */
  startStems(offset, when = this.ctx.currentTime + 0.03, onEnded) {
    this.stopStems();
    const { mix, vocals } = this._stems;
    const a = new AudioBufferSourceNode(this.ctx, { buffer: mix });
    const b = new AudioBufferSourceNode(this.ctx, { buffer: vocals });
    a.connect(this.n.mixGain);
    b.connect(this.n.vocGain);
    offset = Math.max(0, Math.min(offset, mix.duration));
    a.start(when, offset);
    b.start(when, offset);
    const srcs = [a, b];
    this._srcs = srcs;
    a.onended = () => { if (this._srcs === srcs) { this._srcs = null; onEnded?.(); } };
    return when - offset;
  }

  stopStems() {
    const s = this._srcs;
    this._srcs = null;
    if (!s) return;
    for (const n of s) { try { n.onended = null; n.stop(); n.disconnect(); } catch { /* already stopped */ } }
  }

  /** Route audio to the stem path (true) or the element path (false), cross-faded. */
  route(toStems, { at = this.ctx.currentTime, fade = XFADE } = {}) {
    const { elemGain, stemBus } = this.n;
    const end = at + fade;
    for (const [node, target] of [[elemGain, toStems ? 0 : 1], [stemBus, toStems ? 1 : 0]]) {
      node.gain.cancelScheduledValues(at);
      node.gain.setValueAtTime(node.gain.value, at);
      if (fade > 0) node.gain.linearRampToValueAtTime(target, end);
      else node.gain.setValueAtTime(target, at);
    }
  }

  /**
   * Latency-compensated stem position: song time (ms) that is audible at
   * performance.now()-time `at`.
   */
  stemSample(zeroAt) {
    const ctx = this.ctx;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.performanceTime > 0 && ts.contextTime > 0) {
      return { positionMs: (ts.contextTime - zeroAt) * 1000, at: ts.performanceTime };
    }
    return { positionMs: (ctx.currentTime - zeroAt) * 1000 - this.latencyMs, at: performance.now() };
  }
}
