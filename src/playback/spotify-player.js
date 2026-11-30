// Spotify Web Playback SDK provider. Implements the Player interface.
//
// Timing: the SDK's state carries `position` and `timestamp` (Date.now() when the
// state was produced). We convert that into a performance.now() anchor and feed
// the PlaybackClock, which interpolates per frame. `getCurrentState()` merely
// extrapolates from the same anchor, so polling is only a safety net for missed
// events (it's cheap and catches seeks that don't emit events).
import { Emitter } from '../core/bus.js';
import { PlaybackClock } from './clock.js';
import { getToken } from './spotify-auth.js';
import { api, SpotifyError } from './spotify-api.js';
import { sleep } from '../core/util.js';
import { t } from '../core/i18n.js';

const SDK_URL = 'https://sdk.scdn.co/spotify-player.js';
let sdkPromise = null;

function loadSdk() {
  if (window.Spotify?.Player) return Promise.resolve();
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const s = document.createElement('script');
    s.src = SDK_URL;
    s.async = true;
    s.onerror = () => { sdkPromise = null; reject(new Error(t('spotify.sdkLoadFailed'))); };
    document.head.append(s);
  });
  return sdkPromise;
}

export class SpotifyPlayer extends Emitter {
  kind = 'spotify';

  constructor({ name = t('spotify.deviceName'), volume = 0.8 } = {}) {
    super();
    this.name = name;
    this.volume = volume;
    this.clock = new PlaybackClock();
    this.player = null;
    this.deviceId = null;
    this.track = null;          // Track we asked to play
    this.state = null;          // last SDK state
    this._ready = null;
    this._readyResolve = null;
    this._poll = null;
    this._endedFor = null;      // qid/uri we've already emitted 'ended' for
    this._loadToken = 0;
    this._lastPlayingPos = 0;
    this._expectStart = false;
  }

  /** Idempotent. Resolves when the browser device is registered with Spotify. */
  init() {
    if (this._ready) return this._ready;
    this._ready = new Promise((resolve, reject) => {
      this._readyResolve = resolve;
      this._readyReject = reject;
    });
    this._ready.catch(() => {});
    this._setup().catch((err) => {
      this._readyReject(err);
      this._ready = null;
      this.emit('error', { message: err.message, fatal: true });
    });
    return this._ready;
  }

  async _setup() {
    await loadSdk();
    const player = new window.Spotify.Player({
      name: this.name,
      volume: this.volume,
      getOAuthToken: (cb) => {
        getToken().then(cb).catch((err) => this.emit('error', { message: err.message, code: err.code, fatal: true }));
      },
    });
    this.player = player;

    player.addListener('ready', ({ device_id }) => {
      this.deviceId = device_id;
      this.emit('device', { ready: true, deviceId: device_id });
      this._readyResolve?.(device_id);
    });
    player.addListener('not_ready', () => {
      this.emit('device', { ready: false });
    });
    player.addListener('initialization_error', ({ message }) => {
      this._fail(t('spotify.unsupported', { message }));
    });
    player.addListener('authentication_error', ({ message }) => {
      this._fail(t('spotify.signInFailed', { message }), 'AUTH');
    });
    player.addListener('account_error', () => {
      this._fail(t('spotify.premiumRequired'), 'PREMIUM');
    });
    player.addListener('playback_error', ({ message }) => {
      this.emit('error', { message: t('spotify.playbackError', { message }) });
    });
    player.addListener('autoplay_failed', () => {
      this.emit('error', { message: t('spotify.autoplayBlocked'), code: 'AUTOPLAY' });
    });
    player.addListener('player_state_changed', (s) => this._onState(s));

    const ok = await player.connect();
    if (!ok) throw new Error(t('spotify.connectFailed'));
  }

  _fail(message, code) {
    this._readyReject?.(Object.assign(new Error(message), { code }));
    this.emit('error', { message, code, fatal: true });
  }

  /** Must be called from a user gesture at least once (autoplay policies). */
  activate() {
    try { this.player?.activateElement?.(); } catch { /* not needed in all browsers */ }
  }

  _matches(sdkTrack) {
    if (!sdkTrack || !this.track) return false;
    const want = this.track.uri;
    if (sdkTrack.uri === want || sdkTrack.linked_from?.uri === want) return true;
    if (sdkTrack.id && sdkTrack.id === this.track.id) return true;
    // Track relinking can swap ids; fall back to name + duration.
    return sdkTrack.name === this.track.title && Math.abs((sdkTrack.duration_ms || 0) - this.track.durationMs) < 3000;
  }

  _onState(s) {
    this.state = s;
    if (!s) {
      // Playback moved to another device or stopped.
      this.clock.pause();
      this.emit('state', { status: 'paused', positionMs: this.clock.now(), durationMs: this.track?.durationMs || 0, detached: true });
      return;
    }
    const cur = s.track_window?.current_track;
    const matches = this._matches(cur);
    const now = Date.now();
    const at = performance.now() - Math.max(0, now - (s.timestamp || now));
    const loading = !!s.loading;
    const playing = !s.paused && !loading;

    if (this.track && !matches) {
      // Spotify continued into something we didn't ask for (autoplay/radio).
      const prevMatched = s.track_window?.previous_tracks?.some((t) => this._matches(t));
      if (prevMatched && !this._expectStart) {
        this._emitEnded();
        return;
      }
      if (!this._expectStart) return; // stale/unrelated state; ignore
      return;
    }

    if (matches) this._expectStart = false;
    const duration = s.duration || this.track?.durationMs || 0;
    const pos = Math.min(s.position, duration || Infinity);
    this.clock.sync(pos, { playing, at, source: 'spotify' });
    if (playing) this._lastPlayingPos = pos;

    // Natural end: SDK pauses at position 0 with the finished track in previous_tracks,
    // or pauses right at the end.
    if (s.paused && this.track && !this._expectStart) {
      const inPrev = s.track_window?.previous_tracks?.some((t) => this._matches(t));
      const nearEnd = duration && this._lastPlayingPos > duration - 2500;
      if ((pos === 0 && (inPrev || nearEnd)) || (duration && pos >= duration - 400)) {
        this._emitEnded();
        return;
      }
    }

    this.emit('state', {
      status: loading ? 'buffering' : s.paused ? 'paused' : 'playing',
      positionMs: pos,
      durationMs: duration,
    });
    this._ensurePolling(playing);
  }

  _emitEnded() {
    const key = this._endToken;
    if (this._endedFor === key) return;
    this._endedFor = key;
    this.clock.pause(this.track?.durationMs || this.clock.now());
    this.emit('ended', {});
  }

  _ensurePolling(playing) {
    if (playing && !this._poll) {
      this._poll = setInterval(async () => {
        if (!this.player) return;
        const s = await this.player.getCurrentState().catch(() => null);
        if (s) this._onState(s);
        // Fallback end detection if no event arrives.
        if (this.track && this.clock.playing && this.clock.now() > this.track.durationMs + 1500) this._emitEnded();
      }, 1000);
    } else if (!playing && this._poll) {
      clearInterval(this._poll);
      this._poll = null;
    }
  }

  async load(track, { autoplay = true, positionMs = 0 } = {}) {
    const token = ++this._loadToken;
    await this.init();
    if (token !== this._loadToken) return;
    this.track = track;
    this._endToken = `${track.key}:${token}`;
    this._endedFor = null;
    this._expectStart = true;
    this._lastPlayingPos = 0;
    this.clock.set(positionMs, false);
    this.emit('state', { status: 'loading', positionMs, durationMs: track.durationMs });

    const start = async () => api.play({ deviceId: this.deviceId, uris: [track.uri], positionMs });
    try {
      try {
        await start();
      } catch (err) {
        // Freshly-created devices sometimes aren't routable yet: transfer, then retry.
        if (err instanceof SpotifyError && (err.status === 404 || err.status === 502)) {
          await api.transfer(this.deviceId, false).catch(() => {});
          await sleep(700);
          if (token !== this._loadToken) return;
          await start();
        } else throw err;
      }
      api.setRepeat(this.deviceId, 'off').catch(() => {});
      if (!autoplay) {
        await sleep(400);
        await this.player.pause().catch(() => {});
      }
    } catch (err) {
      this._expectStart = false;
      this.emit('error', { message: err.message || t('spotify.playFailed'), code: err.reason || err.status });
      throw err;
    }
  }

  async play() {
    if (!this.player) return;
    this.activate();
    await this.player.resume();
  }

  async pause() {
    if (!this.player) return;
    this.clock.pause();
    await this.player.pause();
  }

  async toggle() {
    return this.clock.playing ? this.pause() : this.play();
  }

  async seek(ms) {
    if (!this.player) return;
    const d = this.track?.durationMs || Infinity;
    ms = Math.max(0, Math.min(ms, d - 250));
    this.clock.set(ms, this.clock.playing);
    await this.player.seek(Math.round(ms));
  }

  async setVolume(v) {
    this.volume = v;
    await this.player?.setVolume(Math.max(0, Math.min(1, v)));
  }

  async stop() {
    this.track = null;
    this._expectStart = false;
    this._ensurePolling(false);
    this.clock.pause();
    await this.player?.pause().catch(() => {});
  }

  async destroy() {
    this._ensurePolling(false);
    this.player?.disconnect();
    this.player = null;
    this._ready = null;
  }
}
