// PlaybackEngine — owns the providers, the active clock and queue advancement.
import { store } from '../core/store.js';
import { bus } from '../core/bus.js';
import { queue } from '../queue/queue.js';
import { ClockProxy } from './clock.js';
import { SpotifyPlayer } from './spotify-player.js';
import { LocalPlayer } from './local-player.js';

const setPlayer = (patch) => store.update('player', patch);

class PlaybackEngine {
  constructor() {
    this.clock = new ClockProxy();
    this.players = {};
    this.active = null;
    this._interTimer = null;
    this._playToken = 0;
  }

  /** Lazily create a provider and wire its events. */
  provider(kind) {
    if (this.players[kind]) return this.players[kind];
    const volume = store.get().player.volume;
    const p = kind === 'spotify' ? new SpotifyPlayer({ volume }) : new LocalPlayer({ volume });
    p.on('state', (st) => {
      if (this.active !== p) return;
      setPlayer({ status: st.status, durationMs: st.durationMs || store.get().player.durationMs, error: null });
    });
    p.on('ended', () => {
      if (this.active !== p) return;
      this._onEnded();
    });
    p.on('error', (e) => {
      if (e.fatal || this.active === p) setPlayer({ error: e.message, status: e.code === 'AUTOPLAY' ? 'paused' : 'error' });
      bus.emit('toast', { message: e.message, kind: 'error' });
    });
    p.on('device', ({ ready }) => setPlayer({ deviceReady: ready }));
    this.players[kind] = p;
    return p;
  }

  /** Call from any user gesture: unlocks audio for the Spotify SDK. */
  activate() {
    this.players.spotify?.activate();
  }

  async prepareSpotify() {
    try { await this.provider('spotify').init(); } catch { /* surfaced via error event */ }
  }

  async playEntry(entry, { positionMs = 0 } = {}) {
    const token = ++this._playToken;
    this._clearInterstitial();
    if (!entry) return this.stop();
    const track = entry.track;
    const p = this.provider(track.provider);
    // Silence the other provider.
    for (const other of Object.values(this.players)) if (other !== p && other.track) other.stop?.();
    this.active = p;
    this.clock.attach(p.clock);
    setPlayer({ provider: track.provider, track, durationMs: track.durationMs, status: 'loading', error: null });
    bus.emit('track:started', { entry });
    try {
      p.activate?.();
      await p.load(track, { autoplay: true, positionMs });
    } catch (err) {
      if (token !== this._playToken) return;
      setPlayer({ status: 'error', error: err.message });
    }
  }

  async togglePlay() {
    const q = store.get().queue;
    if (!q.current) {
      if (q.upcoming.length) return this.next();
      return;
    }
    if (!this.active?.track) return this.playEntry(q.current);
    this.activate();
    await this.active.toggle();
  }

  async play() { this.activate(); await this.active?.play(); }
  async pause() { await this.active?.pause(); }

  async seek(ms) {
    if (!this.active) return;
    await this.active.seek(ms);
    bus.emit('seek:done', { positionMs: ms });
  }

  async setVolume(v) {
    setPlayer({ volume: v });
    await Promise.all(Object.values(this.players).map((p) => p.setVolume(v)));
  }

  /** Skip to the next entry immediately (no interstitial). */
  async next() {
    const entry = queue.advance();
    if (entry) await this.playEntry(entry);
    else await this.stop();
  }

  async previous() {
    if (this.clock.now() > 3000 && this.active?.track) return this.seek(0);
    const entry = queue.back();
    if (entry && entry !== store.get().queue.upcoming[0]) await this.playEntry(entry);
  }

  async stop() {
    this._clearInterstitial();
    await this.active?.stop?.();
    setPlayer({ status: 'idle', track: null, durationMs: 0 });
  }

  // ---- Auto-advance with "Next up" interstitial ---------------------------
  _onEnded() {
    const { prefs, queue: q } = store.get();
    const nextEntry = q.upcoming[0];
    if (!nextEntry || !prefs.autoAdvance) {
      queue.advance(); // current -> history (also when nothing is next)
      if (!nextEntry) {
        setPlayer({ status: 'idle', track: null });
        bus.emit('queue:finished', {});
      } else {
        setPlayer({ status: 'paused' });
      }
      return;
    }
    const sec = prefs.interstitialSec;
    if (sec > 0) this._showInterstitial(nextEntry, sec);
    else this.next();
  }

  startWithInterstitial(entry, sec = store.get().prefs.interstitialSec) {
    if (!entry) return false;
    const duration = sec > 0 ? sec : 6;
    this._showInterstitial(entry, duration);
    return true;
  }

  cancelInterstitial() {
    this._clearInterstitial();
  }

  _showInterstitial(entry, sec) {
    this._clearInterstitial();
    // Move the finished song to history now so the UI shows the right "now" state.
    if (store.get().queue.current) {
      store.update('queue', (q) => ({
        current: null,
        upcoming: q.upcoming,
        history: q.current ? [q.current, ...q.history].slice(0, 50) : q.history,
      }));
    }
    setPlayer({ status: 'idle', track: null });
    const endsAt = Date.now() + sec * 1000;
    store.update('ui', { interstitial: { entry, endsAt } });
    this._interTimer = setTimeout(() => this.startInterstitialNow(), sec * 1000);
  }

  _clearInterstitial() {
    clearTimeout(this._interTimer);
    this._interTimer = null;
    if (store.get().ui.interstitial) store.update('ui', { interstitial: null });
  }

  async startInterstitialNow() {
    const inter = store.get().ui.interstitial;
    this._clearInterstitial();
    if (!inter) return;
    this.activate();
    const entry = queue.jumpTo(inter.entry.qid);
    if (entry) await this.playEntry(entry);
  }

  skipInterstitial() {
    const inter = store.get().ui.interstitial;
    if (!inter) return;
    queue.remove(inter.entry.qid);
    this._clearInterstitial();
    const next = store.get().queue.upcoming[0];
    if (next) this._showInterstitial(next, Math.max(3, store.get().prefs.interstitialSec));
  }
}

export const engine = new PlaybackEngine();
if (typeof window !== 'undefined') window.__engine = engine;
