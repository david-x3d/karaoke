// Local audio file provider (<audio> element). Implements the Player interface.
// Lets people sing along to their own files — no account needed.
import { Emitter } from '../core/bus.js';
import { PlaybackClock } from './clock.js';
import { VocalMixer } from './vocal-mixer.js';
import { t } from '../core/i18n.js';

export class LocalPlayer extends Emitter {
  kind = 'local';

  constructor({ volume = 0.8 } = {}) {
    super();
    this.clock = new PlaybackClock();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.volume = volume;
    this.track = null;
    this._url = null;
    this._raf = 0;
    // Vocal level (Web Audio graph, built lazily) and AI-stem transport.
    this.mixer = new VocalMixer(this.audio);
    this._stemMode = false;     // playing from separated stems instead of the element
    this._stemPlaying = false;
    this._stemOffset = 0;       // s, position while paused (stem mode)
    this._zeroAt = 0;           // ctx time of song position 0 (stem mode, playing)

    const a = this.audio;
    const sample = (playing = !a.paused && a.readyState >= 3) => {
      if (this._stemMode) return;
      this.clock.sync(this._elementPos(playing), { playing, source: 'audio' });
    };
    const emitState = (status) =>
      this.emit('state', { status, positionMs: a.currentTime * 1000, durationMs: this._duration() });
    // In stem mode the (paused) element is not the transport: ignore its events.
    const on = (ev, fn) => a.addEventListener(ev, (e) => { if (!this._stemMode) fn(e); });

    on('playing', () => { sample(true); emitState('playing'); this._loop(); });
    on('pause', () => { this.clock.pause(a.currentTime * 1000); emitState('paused'); });
    on('waiting', () => { this.clock.pause(a.currentTime * 1000); emitState('buffering'); });
    on('seeked', () => { this.clock.set(a.currentTime * 1000, !a.paused); });
    on('timeupdate', () => sample());
    on('ended', () => { this.clock.pause(this._duration()); this.emit('ended', {}); });
    on('error', () => {
      this.emit('error', { message: t('local.cantPlay') });
    });
  }

  /** Element position as heard: once routed through Web Audio, the graph's
   *  output latency is not part of currentTime, so subtract it while playing. */
  _elementPos(playing) {
    const ms = this.audio.currentTime * 1000;
    return playing && this.mixer.built ? Math.max(0, ms - this.mixer.latencyMs) : ms;
  }

  _duration() {
    if (this._stemMode) return this.mixer.stemDuration * 1000;
    const d = this.audio.duration;
    return Number.isFinite(d) ? d * 1000 : this.track?.durationMs || 0;
  }

  // Resample a few times per second for precise drift correction (currentTime
  // is the real audio clock, so this is the most accurate source we have; in
  // stem mode the AudioContext's output timestamp is).
  _loop() {
    cancelAnimationFrame(this._raf);
    let last = 0;
    const tick = (t) => {
      if (this._stemMode ? !this._stemPlaying : this.audio.paused) return;
      if (t - last > 200) {
        last = t;
        if (this._stemMode) {
          const { positionMs, at } = this.mixer.stemSample(this._zeroAt);
          this.clock.sync(Math.max(0, positionMs), { playing: true, at, source: 'stems' });
        } else {
          this.clock.sync(this._elementPos(true), { playing: true, source: 'audio' });
        }
      }
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  async init() {}
  activate() {}

  async load(track, { autoplay = true, positionMs = 0 } = {}) {
    if (!track.file) throw new Error(t('local.fileGone'));
    this._leaveStems();
    this.track = track;
    if (this._url) URL.revokeObjectURL(this._url);
    this._url = URL.createObjectURL(track.file);
    this.audio.src = this._url;
    this.clock.set(positionMs, false);
    this.emit('state', { status: 'loading', positionMs, durationMs: track.durationMs });
    await new Promise((resolve, reject) => {
      const ok = () => { cleanup(); resolve(); };
      const bad = () => { cleanup(); reject(new Error(t('local.cantPlay'))); };
      const cleanup = () => {
        this.audio.removeEventListener('loadedmetadata', ok);
        this.audio.removeEventListener('error', bad);
      };
      this.audio.addEventListener('loadedmetadata', ok);
      this.audio.addEventListener('error', bad);
    });
    if (positionMs) this.audio.currentTime = positionMs / 1000;
    if (autoplay) await this.play();
  }

  async play() {
    if (this.mixer.built) await this.mixer.resume();
    if (this._stemMode) {
      if (this._stemPlaying) return;
      this._startStems(this._stemOffset);
      this.emit('state', { status: 'playing', positionMs: this._stemOffset * 1000, durationMs: this._duration() });
      return;
    }
    try { await this.audio.play(); }
    catch (err) { this.emit('error', { message: t('local.autoplayBlocked'), code: 'AUTOPLAY' }); }
  }
  async pause() {
    if (this._stemMode) {
      if (!this._stemPlaying) return;
      this._stemOffset = this._stemPos();
      this._stemPlaying = false;
      this.mixer.stopStems();
      this.clock.pause(this._stemOffset * 1000);
      this.emit('state', { status: 'paused', positionMs: this._stemOffset * 1000, durationMs: this._duration() });
      return;
    }
    this.audio.pause();
  }
  async toggle() {
    const paused = this._stemMode ? !this._stemPlaying : this.audio.paused;
    return paused ? this.play() : this.pause();
  }
  async seek(ms) {
    const d = this._duration() || Infinity;
    ms = Math.max(0, Math.min(ms, d - 100));
    if (this._stemMode) {
      this._stemOffset = ms / 1000;
      if (this._stemPlaying) this._startStems(this._stemOffset);
      this.clock.set(ms, this._stemPlaying);
      return;
    }
    this.clock.set(ms, !this.audio.paused);
    this.audio.currentTime = ms / 1000;
  }
  async setVolume(v) { this.mixer.setVolume(Math.max(0, Math.min(1, v))); }
  async stop() {
    this._leaveStems();
    this.audio.pause();
    this.track = null;
    this.clock.pause(0);
  }
  async destroy() {
    await this.stop();
    if (this._url) URL.revokeObjectURL(this._url);
  }

  // ---- Vocal level ---------------------------------------------------------

  /** 0 = instrumental … 1 = original. Builds the Web Audio graph on first use. */
  setVocalLevel(level) {
    if (level < 0.999 && !this.mixer.built) {
      if (!this.mixer.ensure()) return false;
      if (!this.audio.paused) this.mixer.resume();
    }
    this.mixer.setLevel(level);
    return true;
  }

  /** 'ai' | 'simple' | null (Web Audio unavailable) */
  get vocalMode() {
    if (this._stemMode) return 'ai';
    return this.mixer.failed ? null : 'simple';
  }

  /**
   * Switch seamlessly to separated stems (sample-locked mix + vocals buffers).
   * Called while the original keeps playing; cross-fades at the current spot.
   * @param {string} trackKey  ignored if another track is loaded by now
   * @param {{mix: AudioBuffer, vocals: AudioBuffer}} stems
   */
  async useStems(trackKey, stems) {
    if (!this.track || this.track.key !== trackKey || this._stemMode) return false;
    if (!this.mixer.ensure()) return false;
    const a = this.audio;
    this.mixer.setStems(stems);
    const ctx = this.mixer.ctx;
    if (a.paused) {
      this._stemOffset = a.currentTime;
      this._stemMode = true;
      this._stemPlaying = false;
      this.mixer.route(true, { fade: 0 });
      return true;
    }
    await this.mixer.resume();
    if (!this.track || this.track.key !== trackKey || a.paused) return this.useStems(trackKey, stems);
    // The graph renders the element's current sample at ctx.currentTime, so the
    // stem position that lines up with ctx time `when` is currentTime + lead.
    const lead = 0.08;
    const when = ctx.currentTime + lead;
    const offset = a.currentTime + lead;
    this._stemMode = true;
    this._stemPlaying = true;
    this._zeroAt = this.mixer.startStems(offset, when, () => this._onStemsEnded());
    this.mixer.route(true, { at: when });
    setTimeout(() => { if (this._stemMode) a.pause(); }, (lead + 0.2) * 1000);
    this._loop();
    return true;
  }

  _startStems(offset) {
    this._zeroAt = this.mixer.startStems(offset, undefined, () => this._onStemsEnded());
    this._stemPlaying = true;
    this.clock.sync(offset * 1000, { playing: true, source: 'stems' });
    this._loop();
  }

  _stemPos() {
    if (!this._stemPlaying) return this._stemOffset;
    return Math.max(0, Math.min(this.mixer.stemDuration, this.mixer.ctx.currentTime - this._zeroAt));
  }

  _onStemsEnded() {
    if (!this._stemMode || !this._stemPlaying) return;
    this._stemPlaying = false;
    this._stemOffset = 0;
    this.clock.pause(this._duration());
    this.emit('ended', {});
  }

  _leaveStems() {
    if (!this._stemMode && !this.mixer.hasStems) return;
    const wasPlaying = this._stemPlaying;
    const pos = this._stemPos();
    this._stemMode = false;
    this._stemPlaying = false;
    this.mixer.setStems(null);
    if (this.mixer.built) this.mixer.route(false, { fade: 0 });
    return { wasPlaying, pos };
  }
}

// ---------------------------------------------------------------------------
// Local file → Track (reads ID3v2 tags for title/artist/album/cover; falls back
// to "Artist - Title" filename parsing).

export async function trackFromFile(file) {
  const tags = await readId3(file).catch(() => ({}));
  const base = file.name.replace(/\.[^.]+$/, '');
  let title = tags.title;
  let artists = tags.artist ? splitArtists(tags.artist) : [];
  if (!title) {
    const m = base.match(/^\s*(?:\d+[\s.\-_]+)?(.+?)\s+[-–—]\s+(.+)$/);
    if (m) { artists = artists.length ? artists : splitArtists(m[1]); title = m[2]; }
    else title = base;
  }
  const durationMs = await probeDuration(file);
  const hash = await quickHash(file);
  const art = tags.picture ? URL.createObjectURL(tags.picture) : null;
  return {
    key: `local:${hash}`,
    provider: 'local',
    id: hash,
    title: title.trim(),
    artists: artists.length ? artists : [t('common.unknownArtist')],
    album: tags.album || '',
    art,
    artSmall: art,
    durationMs,
    file,
  };
}

const splitArtists = (s) => s.split(/\s*(?:;|\/|,|\s&\s|\sfeat\.?\s|\sft\.?\s)\s*/i).filter(Boolean);

function probeDuration(file) {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(file);
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : 0);
    a.onerror = () => done(0);
    a.src = url;
  });
}

async function quickHash(file) {
  const head = await file.slice(0, 256 * 1024).arrayBuffer();
  const data = new Uint8Array([...new TextEncoder().encode(`${file.name}|${file.size}|`), ...new Uint8Array(head)]);
  const digest = await crypto.subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(digest).slice(0, 10), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Minimal ID3v2.3/2.4 reader: TIT2, TPE1, TALB, APIC. */
async function readId3(file) {
  const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {};
  const ver = head[3];
  const flags = head[5];
  const size = syncsafe(head, 6);
  const buf = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
  let p = 0;
  if (flags & 0x40) p += ver === 4 ? syncsafe(buf, 0) : (u32(buf, 0) + 4); // extended header
  const out = {};
  while (p + 10 <= buf.length) {
    const id = String.fromCharCode(buf[p], buf[p + 1], buf[p + 2], buf[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const fsize = ver === 4 ? syncsafe(buf, p + 4) : u32(buf, p + 4);
    const body = buf.subarray(p + 10, p + 10 + fsize);
    p += 10 + fsize;
    if (id === 'TIT2') out.title = text(body);
    else if (id === 'TPE1') out.artist = text(body);
    else if (id === 'TALB') out.album = text(body);
    else if (id === 'APIC' && !out.picture) out.picture = picture(body);
  }
  return out;
}

const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

function decode(enc, bytes) {
  const label = enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : enc === 3 ? 'utf-8' : 'latin1';
  return new TextDecoder(label).decode(bytes).replace(/\0+$/g, '').replace(/\0/g, ' / ');
}
const text = (body) => decode(body[0], body.subarray(1)).trim();

function picture(body) {
  const enc = body[0];
  let p = 1;
  let mimeEnd = body.indexOf(0, p);
  const mime = new TextDecoder('latin1').decode(body.subarray(p, mimeEnd)) || 'image/jpeg';
  p = mimeEnd + 2; // skip NUL + picture type
  // description, terminated by 0 (or 00 for utf-16)
  if (enc === 1 || enc === 2) {
    while (p + 1 < body.length && !(body[p] === 0 && body[p + 1] === 0)) p += 2;
    p += 2;
  } else {
    while (p < body.length && body[p] !== 0) p++;
    p += 1;
  }
  return new Blob([body.subarray(p)], { type: mime.includes('/') ? mime : `image/${mime.toLowerCase()}` });
}
