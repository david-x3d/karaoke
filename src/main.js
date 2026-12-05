// App bootstrap & wiring. Owns the `actions` object every UI module receives.
import { store, DEFAULT_PREFS } from './core/store.js';
import { bus } from './core/bus.js';
import { local, hydrate, flushStorage } from './core/persist.js';
import { t, applyDocumentLang } from './core/i18n.js';
import { queue, initQueuePersistence } from './queue/queue.js';
import { engine } from './playback/engine.js';
import * as auth from './playback/spotify-auth.js';
import { api } from './playback/spotify-api.js';
import { trackFromFile } from './playback/local-player.js';
import { resolveLyrics, probeLyrics, clearLyricsCache, getOffset, setOffset, getLastAppleError } from './lyrics/resolver.js';
import { saveUserLyrics } from './lyrics/providers/user.js';
import { getAppleToken, setAppleToken, testToken as testAppleToken } from './lyrics/providers/apple.js';

import { createBackground } from './ui/background.js';
import { createLyricsView } from './ui/lyrics-view.js';
import { createShell } from './ui/shell.js';
import { createSearch } from './ui/search.js';
import { createQueueView } from './ui/queue-view.js';
import { createTransport } from './ui/transport.js';
import { connectGuestRequests, isActiveGuestHost } from './ui/guest-requests.js';
import { createStage } from './ui/stage.js';
import { createInterstitial } from './ui/interstitial.js';
import { createSetup } from './ui/setup.js';
import { createSettings } from './ui/settings.js';
import { createToasts } from './ui/toast.js';

const $ = (sel) => document.querySelector(sel);
const toast = (message, kind = 'info', extra = {}) => bus.emit('toast', { message, kind, ...extra });

// Durable storage lives on the local server (data/storage.json); pull it first.
await hydrate();
applyDocumentLang();

// ---------------------------------------------------------------------------
// Preferences
store.update('prefs', { ...DEFAULT_PREFS, ...(local.get('prefs') || {}) });
store.update('player', { volume: local.get('volume') ?? 0.8 });
store.subscribe((s) => s.prefs, (p) => local.set('prefs', p));
store.subscribe((s) => s.player.volume, (v) => local.set('volume', v));
store.subscribe((s) => s.prefs.lyricsScale, (v) => document.documentElement.style.setProperty('--lyrics-scale', v), { immediate: true });
store.subscribe((s) => s.prefs.reduceMotion, (v) => document.documentElement.classList.toggle('reduce-motion', !!v), { immediate: true });
/** Auto-start a QR guest request via the countdown interstitial when nothing is playing. */
let pendingGuestCountdownQid = null;
function maybeStartGuestCountdown(qid) {
  if (!isActiveGuestHost()) return false;
  const s = store.get();
  if (s.queue.current || s.player.track || s.ui.interstitial) return false;
  if (s.auth.status === 'connecting') {
    pendingGuestCountdownQid = qid;
    return false;
  }
  if (s.auth.status !== 'connected') return false;
  const entry = s.queue.upcoming[0] || s.queue.upcoming.find((e) => e.qid === qid);
  if (!entry) return false;
  pendingGuestCountdownQid = null;
  return engine.startWithInterstitial(entry);
}

initQueuePersistence({
  onGuestAdded: ({ qid, title, pos }) => {
    toast(t('main.addedAt', { title, pos }), 'success');
    maybeStartGuestCountdown(qid);
  },
});
store.subscribe((s) => s.queue.current, (cur) => {
  if (cur) engine.cancelInterstitial();
});
store.subscribe((s) => s.auth.status, (status) => {
  if (status === 'connected' && pendingGuestCountdownQid) {
    const qid = pendingGuestCountdownQid;
    pendingGuestCountdownQid = null;
    maybeStartGuestCountdown(qid);
  }
});

// ---------------------------------------------------------------------------
// UI modules (assigned below; actions reference them lazily)
const ui = {};

const isAudioFile = (f) => /^audio\//.test(f.type) || /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm)$/i.test(f.name);
const isLyricsFile = (f) => /\.(lrc|ttml|xml|txt|elrc)$/i.test(f.name);

/** Start playing if nothing is on stage. */
function startIfIdle(entry) {
  const { queue: q, ui: u } = store.get();
  if (q.current || u.interstitial) return false;
  const e = queue.jumpTo(entry.qid);
  if (e) engine.playEntry(e);
  return true;
}

export const actions = {
  // ---- Search / library ---------------------------------------------------
  async searchTracks(query, { signal } = {}) {
    if (store.get().auth.status !== 'connected') {
      throw Object.assign(new Error(t('main.connectToSearch')), { code: 'NO_SESSION' });
    }
    return api.search(query, { limit: 10, signal });
  },
  probeLyrics: (track) => probeLyrics(track),
  async likedSongs(opts) { return api.savedTracks(opts); },
  async playlists(opts) { return api.myPlaylists(opts); },
  async playlistTracks(id, opts) { return api.playlistItems(id, opts); },

  // ---- Queue -----------------------------------------------------------------
  addToQueue(track, { mode = 'end', singer = '' } = {}) {
    engine.activate();
    if (track.playable === false) {
      toast(t('main.unavailable', { title: track.title }), 'error');
      return null;
    }
    const entry = queue.add(track, { mode: mode === 'now' ? 'next' : mode, singer });
    if (mode === 'now') {
      const e = queue.jumpTo(entry.qid);
      engine.playEntry(e);
      return entry;
    }
    if (!startIfIdle(entry)) {
      const pos = store.get().queue.upcoming.findIndex((e) => e.qid === entry.qid) + 1;
      toast(t(mode === 'next' ? 'main.addedNext' : 'main.addedAt', { title: track.title, pos }), 'success', {
        action: { label: t('common.undo'), run: () => queue.remove(entry.qid) },
      });
    }
    return entry;
  },
  remove(qid) {
    const q = store.get().queue;
    const idx = q.upcoming.findIndex((e) => e.qid === qid);
    const entry = q.upcoming[idx];
    queue.remove(qid);
    if (entry) {
      toast(t('main.removed', { title: entry.track.title }), 'info', {
        action: { label: t('common.undo'), run: () => store.update('queue', (s) => {
          const up = s.upcoming.slice();
          up.splice(Math.min(idx, up.length), 0, entry);
          return { ...s, upcoming: up };
        }) },
      });
    }
  },
  move: (qid, toIndex) => queue.move(qid, toIndex),
  playNext: (qid) => queue.playNext(qid),
  jumpTo(qid) {
    engine.activate();
    const e = queue.jumpTo(qid);
    if (e) engine.playEntry(e);
  },
  setSinger: (qid, name) => queue.setSinger(qid, name),
  clearUpcoming() {
    const prev = store.get().queue.upcoming;
    if (!prev.length) return;
    queue.clearUpcoming();
    toast(t('main.queueCleared'), 'info', { action: { label: t('common.undo'), run: () => store.update('queue', (s) => ({ ...s, upcoming: prev })) } });
  },
  shuffle: () => queue.shuffleUpcoming(),

  async addLocalFiles(fileList) {
    const files = [...(fileList || [])];
    const audio = files.filter(isAudioFile);
    const lyricFiles = files.filter((f) => !isAudioFile(f) && isLyricsFile(f));
    for (const f of lyricFiles) {
      const cur = store.get().player.track;
      if (!cur) { toast(t('main.lyricsNeedSong'), 'info'); break; }
      try {
        await saveUserLyrics(cur.key, await f.text(), f.name);
        toast(t('main.lyricsFileUsed', { title: cur.title }), 'success');
        loadLyrics(cur, { force: true });
      } catch (err) {
        toast(t('main.fileReadFailed', { name: f.name, error: err.message }), 'error');
      }
    }
    for (const f of audio) {
      try {
        const track = await trackFromFile(f);
        actions.addToQueue(track, { mode: 'end' });
      } catch (err) {
        toast(t('main.fileAddFailed', { name: f.name, error: err.message }), 'error');
      }
    }
    if (!audio.length && !lyricFiles.length && files.length) toast(t('main.dropHint'), 'info');
  },

  // ---- Transport -------------------------------------------------------------
  togglePlay: () => { engine.activate(); return engine.togglePlay(); },
  next: () => { engine.activate(); return engine.next(); },
  previous: () => { engine.activate(); return engine.previous(); },
  seek: (ms) => engine.seek(ms),
  seekBy: (delta) => engine.seek(Math.max(0, engine.clock.now() + delta)),
  setVolume: (v) => engine.setVolume(v),

  // ---- Lyrics ----------------------------------------------------------------
  nudgeOffset(delta) {
    const { lyrics } = store.get();
    if (!lyrics.data) return;
    const offsetMs = Math.round((lyrics.data.offsetMs || 0) + delta);
    store.update('lyrics', { data: { ...lyrics.data, offsetMs } });
    setOffset(lyrics.trackKey, offsetMs);
  },
  resetOffset() {
    const { lyrics } = store.get();
    if (!lyrics.data) return;
    store.update('lyrics', { data: { ...lyrics.data, offsetMs: 0 } });
    setOffset(lyrics.trackKey, 0);
  },
  async clearLyricsCache() {
    await clearLyricsCache();
    toast(t('main.cacheCleared'), 'success');
    const track = store.get().player.track;
    if (track) loadLyrics(track, { force: true });
  },

  // ---- Panels ----------------------------------------------------------------
  openSearch: (q) => ui.search?.open(q),
  closeSearch: () => ui.search?.close(),
  openQueue: () => ui.queue?.open(),
  toggleQueue: () => ui.queue?.toggle(),
  openSetup: () => ui.setup?.open(),
  openSettings: () => ui.settings?.open(),
  toggleStage: () => ui.stage?.toggle(),

  // ---- Interstitial ----------------------------------------------------------
  startInterstitialNow: () => { engine.activate(); return engine.startInterstitialNow(); },
  skipInterstitial: () => engine.skipInterstitial(),

  // ---- Account ---------------------------------------------------------------
  async connectSpotify(clientId) {
    store.update('auth', { status: 'connecting', error: null });
    try {
      await auth.login(clientId);
    } catch (err) {
      store.update('auth', { status: 'error', error: err.message });
    }
  },
  async disconnectSpotify() {
    await engine.players.spotify?.destroy();
    delete engine.players.spotify;
    auth.logout();
    store.update('auth', { status: 'needs-setup', user: null, error: null });
    toast(t('main.spotifyDisconnected'), 'info');
  },
  setPref(key, value) { store.update('prefs', { [key]: value }); },

  // ---- Apple Music lyrics (opt-in) --------------------------------------------
  async setAppleToken(token) {
    setAppleToken(token);
    if (!getAppleToken()) return actions.removeAppleToken();
    return checkApple({ announce: true });
  },
  removeAppleToken() {
    setAppleToken('');
    store.set({ apple: { status: 'off', storefront: null, error: null } });
    toast(t('main.appleDisabled'), 'info');
    return { ok: true };
  },
};

async function checkApple({ announce = false } = {}) {
  if (!getAppleToken()) {
    store.set({ apple: { status: 'off', storefront: null, error: null } });
    return { ok: false };
  }
  store.set({ apple: { status: 'checking', storefront: null, error: null } });
  try {
    const storefront = await testAppleToken();
    store.set({ apple: { status: 'connected', storefront, error: null } });
    if (announce) {
      toast(t('main.appleConnected'), 'success');
      const track = store.get().player.track;
      if (track) loadLyrics(track, { force: true });
    }
    return { ok: true, storefront };
  } catch (err) {
    const error = err.status === 404 ? t('main.appleNeedsServer') : err.message;
    store.set({ apple: { status: 'error', storefront: null, error } });
    return { ok: false, error };
  }
}

if (typeof window !== 'undefined') window.__actions = actions;

// ---------------------------------------------------------------------------
// Lyrics loading
let lyricsAbort = null;
async function loadLyrics(track, { force = false } = {}) {
  lyricsAbort?.abort();
  if (!track) {
    store.set({ lyrics: { status: 'idle', data: null, trackKey: null } });
    return;
  }
  const ctrl = new AbortController();
  lyricsAbort = ctrl;
  store.set({ lyrics: { status: 'loading', data: null, trackKey: track.key } });
  try {
    const data = await resolveLyrics(track, { signal: ctrl.signal, force });
    if (ctrl.signal.aborted) return;
    if (getLastAppleError()?.tokenRejected && store.get().apple.status !== 'error') {
      const error = t('main.appleExpired');
      store.set({ apple: { status: 'error', storefront: null, error } });
      toast(error, 'error', { action: { label: t('common.settings'), run: () => actions.openSettings() } });
    }
    if (data) data.offsetMs = getOffset(track.key) ?? data.offsetMs ?? 0;
    store.set({ lyrics: { status: data && (data.lines?.length || data.instrumental) ? 'ready' : 'missing', data, trackKey: track.key } });
  } catch (err) {
    if (ctrl.signal.aborted || err?.name === 'AbortError') return;
    console.error('[lyrics]', err);
    store.set({ lyrics: { status: 'error', data: null, trackKey: track.key } });
  }
}

store.subscribe((s) => s.player.track?.key ?? null, () => loadLyrics(store.get().player.track));

// Warm the cache for the next song so it starts instantly.
store.subscribe((s) => s.queue.upcoming[0]?.track?.key ?? null, () => {
  const next = store.get().queue.upcoming[0]?.track;
  if (next) setTimeout(() => resolveLyrics(next, {}).catch(() => {}), 1500);
});

bus.on('seek', ({ positionMs }) => engine.seek(positionMs));

// ---------------------------------------------------------------------------
// Auth bootstrap
async function initAuth() {
  const clientId = auth.getClientId();
  store.update('auth', { clientId });
  const cb = await auth.handleCallback();
  if (cb && !cb.ok) {
    store.update('auth', { status: 'error', error: cb.error });
    toast(cb.error, 'error');
    ui.setup?.open();
    return;
  }
  if (!auth.hasSession()) {
    store.update('auth', { status: 'needs-setup' });
    return;
  }
  store.update('auth', { status: 'connecting' });
  try {
    const me = await api.me();
    store.update('auth', {
      status: 'connected',
      error: null,
      user: { name: me.display_name || me.id, avatar: me.images?.[0]?.url || null, id: me.id },
    });
    if (cb?.ok) toast(t('common.connectedAs', { name: me.display_name || me.id }), 'success');
    engine.prepareSpotify();
  } catch (err) {
    const noSession = err.code === 'NO_SESSION' || err.status === 401;
    store.update('auth', { status: noSession ? 'needs-setup' : 'error', error: err.message });
    if (!noSession) toast(err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Mount
function mount() {
  ui.background = createBackground({ mount: $('#bg') });
  ui.lyrics = createLyricsView({ mount: $('#lyrics'), clock: engine.clock, store });
  ui.toasts = createToasts({ mount: $('#toasts'), bus });
  ui.search = createSearch({ mount: $('#search-overlay'), store, actions });
  ui.queue = createQueueView({ mount: $('#queue-panel'), store, actions });
  ui.transport = createTransport({ mount: $('#transport'), store, clock: engine.clock, actions });
  ui.stage = createStage({ store, actions, clock: engine.clock });
  ui.interstitial = createInterstitial({ mount: $('#interstitial'), store, actions });
  ui.setup = createSetup({ mount: $('#dialog-root'), store, actions });
  ui.settings = createSettings({ mount: $('#dialog-root'), store, actions });
  ui.shell = createShell({ store, bus, actions, clock: engine.clock });

  store.subscribe((s) => s.lyrics, (l) => ui.lyrics.setLyrics(l.data, { status: l.status }), { immediate: true });
  store.subscribe((s) => s.ui.stage, (v) => ui.lyrics.setStageMode(!!v), { immediate: true });
  store.subscribe((s) => s.player.track?.art ?? null, (art) => ui.background.setArtwork(art), { immediate: true });
  store.subscribe((s) => s.player.status === 'playing', (v) => ui.background.setPlaying(v), { immediate: true });
  store.subscribe((s) => s.player.track, (track) => {
    document.title = track ? `${track.title} · ${track.artists.join(', ')} — ${t('app.title')}` : t('app.title');
  });

  // Unlock audio on the first interaction (Spotify SDK autoplay requirement).
  const unlock = () => engine.activate();
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });

  // Media Session (hardware keys, OS media controls)
  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    ms.setActionHandler?.('play', () => actions.togglePlay());
    ms.setActionHandler?.('pause', () => actions.togglePlay());
    ms.setActionHandler?.('nexttrack', () => actions.next());
    ms.setActionHandler?.('previoustrack', () => actions.previous());
    store.subscribe((s) => s.player.track, (t) => {
      if (!t || typeof MediaMetadata === 'undefined') return;
      ms.metadata = new MediaMetadata({ title: t.title, artist: t.artists.join(', '), album: t.album || '', artwork: t.art ? [{ src: t.art, sizes: '640x640' }] : [] });
    });
  }
}

mount();
connectGuestRequests({
  stage: $('#stage'),
  store,
  search: actions.searchTracks,
  add: async (track, singer) => {
    const entry = queue.add(track, { singer });
    await flushStorage();
    const pos = store.get().queue.upcoming.length;
    toast(t('main.addedAt', { title: track.title, pos }), 'success');
    maybeStartGuestCountdown(entry.qid);
  },
}).catch((error) => console.warn('[guest requests]', error));
initAuth();
checkApple();
