// Mock tracks, lyrics, clock, and actions for dev/ui-demo.html.
import { store } from '../src/core/store.js';
import { bus } from '../src/core/bus.js';
import { queue } from '../src/queue/queue.js';
import { PlaybackClock } from '../src/playback/clock.js';
import { makeLyrics } from '../src/lyrics/model.js';
import { clamp, sleep } from '../src/core/util.js';
import { t } from '../src/core/i18n.js';

/** Generate crisp offline SVG album art data URIs with editorial gradients. */
function makeArt(c1, c2, c3, label = '') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="55%" stop-color="${c2}"/>
        <stop offset="100%" stop-color="${c3}"/>
      </linearGradient>
      <radialGradient id="r" cx="72%" cy="28%" r="60%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.34"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="400" height="400" fill="url(#g)"/>
    <rect width="400" height="400" fill="url(#r)"/>
    <circle cx="200" cy="200" r="118" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
    <circle cx="200" cy="200" r="38" fill="rgba(6,6,8,0.34)" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
    <text x="200" y="346" text-anchor="middle" fill="rgba(255,255,255,0.85)" font-family="Georgia, serif" font-style="italic" font-size="30">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const MOCK_TRACKS = [
  {
    key: 'spotify:4u7EnebtmKWzUH433cf5Qv',
    provider: 'spotify',
    id: '4u7EnebtmKWzUH433cf5Qv',
    uri: 'spotify:track:4u7EnebtmKWzUH433cf5Qv',
    title: 'Bohemian Rhapsody',
    artists: ['Queen'],
    album: 'A Night at the Opera',
    art: makeArt('#ff4f7b', '#4d194d', '#0f0c24', 'Queen'),
    artSmall: makeArt('#ff4f7b', '#4d194d', '#0f0c24', 'Q'),
    durationMs: 354_320,
    explicit: false,
    _sync: 'syllable',
    _palette: ['#ff4f7b', '#7b5cff', '#ffb86c'],
  },
  {
    key: 'spotify:0GjEhVFGZW8afUYGChu3Rr',
    provider: 'spotify',
    id: '0GjEhVFGZW8afUYGChu3Rr',
    uri: 'spotify:track:0GjEhVFGZW8afUYGChu3Rr',
    title: 'Dancing Queen',
    artists: ['ABBA'],
    album: 'Arrival',
    art: makeArt('#f7b733', '#fc4a1a', '#2c1138', 'ABBA'),
    artSmall: makeArt('#f7b733', '#fc4a1a', '#2c1138', 'A'),
    durationMs: 230_400,
    explicit: false,
    _sync: 'syllable',
    _palette: ['#ffb347', '#ff4f7b', '#6d5bff'],
  },
  {
    key: 'spotify:003vvx7Niy0yvhvHt4a68B',
    provider: 'spotify',
    id: '003vvx7Niy0yvhvHt4a68B',
    uri: 'spotify:track:003vvx7Niy0yvhvHt4a68B',
    title: 'Mr. Brightside',
    artists: ['The Killers'],
    album: 'Hot Fuss',
    art: makeArt('#00c6ff', '#0072ff', '#10122a', 'Killers'),
    artSmall: makeArt('#00c6ff', '#0072ff', '#10122a', 'K'),
    durationMs: 222_973,
    explicit: false,
    _sync: 'word',
    _palette: ['#38bdf8', '#7b5cff', '#19c3b0'],
  },
  {
    key: 'spotify:2tUBqZG2AbRi7Q0BIrVrEj',
    provider: 'spotify',
    id: '2tUBqZG2AbRi7Q0BIrVrEj',
    uri: 'spotify:track:2tUBqZG2AbRi7Q0BIrVrEj',
    title: 'I Wanna Dance with Somebody',
    artists: ['Whitney Houston'],
    album: 'Whitney',
    art: makeArt('#ff6fd8', '#3813c2', '#110d24', 'Whitney'),
    artSmall: makeArt('#ff6fd8', '#3813c2', '#110d24', 'W'),
    durationMs: 291_293,
    explicit: false,
    _sync: 'syllable',
    _palette: ['#ff6fd8', '#6b4dff', '#ff4f7b'],
  },
  {
    key: 'spotify:54flyrjcdnQdco7300avMJ',
    provider: 'spotify',
    id: '54flyrjcdnQdco7300avMJ',
    uri: 'spotify:track:54flyrjcdnQdco7300avMJ',
    title: "Don't Stop Me Now",
    artists: ['Queen'],
    album: 'Jazz',
    art: makeArt('#ff5e62', '#ff9966', '#211127', 'Jazz'),
    artSmall: makeArt('#ff5e62', '#ff9966', '#211127', 'J'),
    durationMs: 209_413,
    explicit: false,
    _sync: 'syllable',
    _palette: ['#ff6a6a', '#ffaa5e', '#9b5cff'],
  },
  {
    key: 'spotify:2VxeJgXRFvL9xH0qC761B2',
    provider: 'spotify',
    id: '2VxeJgXRFvL9xH0qC761B2',
    uri: 'spotify:track:2VxeJgXRFvL9xH0qC761B2',
    title: 'Shallow',
    artists: ['Lady Gaga', 'Bradley Cooper'],
    album: 'A Star Is Born',
    art: makeArt('#d4a373', '#5f4b32', '#141110', 'Shallow'),
    artSmall: makeArt('#d4a373', '#5f4b32', '#141110', 'S'),
    durationMs: 215_733,
    explicit: false,
    _sync: 'syllable',
    _palette: ['#e2a86b', '#a855f7', '#fb7185'],
  },
  {
    key: 'spotify:54b8qPFqYqIndfdxiLApea',
    provider: 'spotify',
    id: '54b8qPFqYqIndfdxiLApea',
    uri: 'spotify:track:54b8qPFqYqIndfdxiLApea',
    title: 'Y.M.C.A.',
    artists: ['Village People'],
    album: "Cruisin'",
    art: makeArt('#19c3b0', '#2563eb', '#0f172a', 'YMCA'),
    artSmall: makeArt('#19c3b0', '#2563eb', '#0f172a', 'Y'),
    durationMs: 286_240,
    explicit: false,
    _sync: 'word',
    _palette: ['#19c3b0', '#3b82f6', '#f43f5e'],
  },
  {
    key: 'spotify:4bHsxqR3GMrXTxEPLuK5ue',
    provider: 'spotify',
    id: '4bHsxqR3GMrXTxEPLuK5ue',
    uri: 'spotify:track:4bHsxqR3GMrXTxEPLuK5ue',
    title: "Don't Stop Believin'",
    artists: ['Journey'],
    album: 'Escape',
    art: makeArt('#f97316', '#9333ea', '#0c0a1d', 'Escape'),
    artSmall: makeArt('#f97316', '#9333ea', '#0c0a1d', 'E'),
    durationMs: 250_986,
    explicit: false,
    _sync: 'line',
    _palette: ['#fb923c', '#9333ea', '#ec4899'],
  },
  {
    key: 'spotify:2WfaOiMkCvy7F5fcp2zZ8L',
    provider: 'spotify',
    id: '2WfaOiMkCvy7F5fcp2zZ8L',
    uri: 'spotify:track:2WfaOiMkCvy7F5fcp2zZ8L',
    title: 'Take On Me',
    artists: ['a-ha'],
    album: 'Hunting High and Low',
    art: makeArt('#38bdf8', '#818cf8', '#111827', 'a-ha'),
    artSmall: makeArt('#38bdf8', '#818cf8', '#111827', 'a'),
    durationMs: 225_280,
    explicit: false,
    _sync: 'syllable',
    _palette: ['#38bdf8', '#818cf8', '#f472b6'],
  },
  {
    key: 'spotify:47BBI51FKFwOMlIiX6m8ya',
    provider: 'spotify',
    id: '47BBI51FKFwOMlIiX6m8ya',
    uri: 'spotify:track:47BBI51FKFwOMlIiX6m8ya',
    title: 'I Want It That Way',
    artists: ['Backstreet Boys'],
    album: 'Millennium',
    art: makeArt('#a855f7', '#ec4899', '#130b24', 'BSB'),
    artSmall: makeArt('#a855f7', '#ec4899', '#130b24', 'B'),
    durationMs: 213_600,
    explicit: false,
    _sync: 'syllable',
    _palette: ['#c084fc', '#f472b6', '#38bdf8'],
  },
  {
    key: 'spotify:5e0vgBWuDSNbv7f8P3C9lB',
    provider: 'spotify',
    id: '5e0vgBWuDSNbv7f8P3C9lB',
    uri: 'spotify:track:5e0vgBWuDSNbv7f8P3C9lB',
    title: 'Dancing On My Own',
    artists: ['Robyn'],
    album: 'Body Talk',
    art: makeArt('#fb7185', '#4f46e5', '#0b0a18', 'Robyn'),
    artSmall: makeArt('#fb7185', '#4f46e5', '#0b0a18', 'R'),
    durationMs: 288_466,
    explicit: true,
    _sync: 'word',
    _palette: ['#fb7185', '#6366f1', '#14b8a6'],
  },
  {
    key: 'spotify:0ofHAoxe9vBkTCp2UQIavz',
    provider: 'spotify',
    id: '0ofHAoxe9vBkTCp2UQIavz',
    uri: 'spotify:track:0ofHAoxe9vBkTCp2UQIavz',
    title: 'Dreams',
    artists: ['Fleetwood Mac'],
    album: 'Rumours',
    art: makeArt('#f59e0b', '#be123c', '#180d14', 'Rumours'),
    artSmall: makeArt('#f59e0b', '#be123c', '#180d14', 'F'),
    durationMs: 257_800,
    explicit: false,
    _sync: 'line',
    _palette: ['#f59e0b', '#f43f5e', '#8b5cf6'],
  },
];

export function buildDemoLyrics(track, { useUnison = false } = {}) {
  const source = useUnison
    ? {
        id: 'unison',
        name: 'Unison',
        attribution: t('lyrics.unison'),
        url: 'https://unison.audio',
      }
    : track._sync === 'syllable'
      ? { id: 'apple', name: 'Apple Music' }
      : { id: 'amll', name: 'AMLL TTML DB' };

  return makeLyrics(
    [
      {
        start: 12000,
        end: 17500,
        text: 'Lights come up, the room turns warm and beautiful',
        words: [
          { text: 'Lights', start: 12000, end: 12600, joinNext: false },
          { text: 'come', start: 12600, end: 13100, joinNext: false },
          { text: 'up,', start: 13100, end: 13500, joinNext: false },
          { text: 'the', start: 13500, end: 14300, joinNext: false },
          { text: 'room', start: 14300, end: 15100, joinNext: false },
          { text: 'turns', start: 15200, end: 15600, joinNext: false },
          { text: 'warm', start: 15600, end: 16000, joinNext: false },
          { text: 'and', start: 16000, end: 16500, joinNext: false },
          { text: 'beau', start: 16500, end: 16850, joinNext: true },
          { text: 'ti', start: 16850, end: 17150, joinNext: true },
          { text: 'ful', start: 17150, end: 17500, joinNext: false },
        ],
      },
      { start: 18000, end: 23500, text: 'We pull the chairs back to the wall' },
      { start: 24200, end: 30000, text: 'Lift up your voice until the ceiling hums along' },
      { start: 42000, end: 48500, text: 'The first verse wobbles, still nobody looks away' },
      { start: 49200, end: 55000, text: 'A little high, a little low, we find our tone' },
      { start: 56000, end: 64000, text: 'Outside the streetlight quietly keeps our time' },
      { start: 70000, end: 79000, text: 'One more round, the kitchen clock says, and stands still for joy' },
      { start: 80000, end: 88500, text: 'Then we will simply sing it twice' },
    ],
    { source }
  );
}

export function applyTrackPalette(track) {
  const pal = track?._palette || ['#ff4f7b', '#7b5cff', '#19c3b0'];
  const root = document.documentElement.style;
  root.setProperty('--light-1', pal[0]);
  root.setProperty('--light-2', pal[1]);
  root.setProperty('--light-3', pal[2]);
  root.setProperty('--accent', pal[0]);
}

export function createMockHarness({ useUnison = false } = {}) {
  const clock = new PlaybackClock();
  let uiRefs = {};

  // Ensure store has apple key initialized
  if (!store.get().apple) {
    store.set({ apple: { status: 'off', storefront: null, error: null } });
  }

  function loadEntry(entry, { startPos = 0, autoplay = true } = {}) {
    if (!entry) {
      clock.pause(0);
      store.update('player', { status: 'idle', track: null, durationMs: 0, error: null });
      store.update('lyrics', { status: 'idle', data: null, trackKey: null });
      return;
    }
    const track = entry.track;
    applyTrackPalette(track);
    clock.set(startPos, autoplay);
    store.update('player', {
      status: autoplay ? 'playing' : 'paused',
      provider: track.provider,
      track,
      durationMs: track.durationMs,
      error: null,
      deviceReady: true,
    });
    store.update('lyrics', {
      status: 'ready',
      data: buildDemoLyrics(track, { useUnison }),
      trackKey: track.key,
    });
    bus.emit('track:started', { entry });
  }

  const actions = {
    bindUI(refs) {
      uiRefs = refs;
    },

    // Navigation & overlays
    openSearch(initialQuery) { uiRefs.search?.open(initialQuery); },
    toggleQueue() { uiRefs.queueView?.toggle(); },
    openSettings() { uiRefs.settings?.open(); },
    openSetup() { uiRefs.setup?.open(); },
    toggleStage() { uiRefs.stage?.toggle(); },
    closeOverlays() {
      uiRefs.search?.close();
      uiRefs.queueView?.close();
      uiRefs.settings?.close();
      uiRefs.setup?.close();
      store.update('ui', { panel: null });
    },

    // Search & Lyrics probe
    async searchTracks(q, { signal } = {}) {
      await sleep(160);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const needle = q.trim().toLowerCase();
      if (!needle) return [];
      const hits = MOCK_TRACKS.filter((t) =>
        `${t.title} ${t.artists.join(' ')} ${t.album}`.toLowerCase().includes(needle)
      );
      return hits.length ? hits : MOCK_TRACKS.slice(0, 6);
    },

    async probeLyrics(track) {
      await sleep(90 + Math.random() * 140);
      return track._sync || 'line';
    },

    // Queue ops
    addToQueue(track, { mode = 'end', singer = '' } = {}) {
      const hadCurrent = Boolean(store.get().queue.current);
      const effectiveMode = !hadCurrent ? 'now' : mode;
      const entry = queue.add(track, { mode: effectiveMode, singer });
      if (effectiveMode === 'now') {
        loadEntry(entry, { startPos: 0, autoplay: true });
      }
      return entry;
    },
    remove(qid) { queue.remove(qid); },
    move(qid, toIndex) { queue.move(qid, toIndex); },
    playNext(qid) { queue.playNext(qid); },
    jumpTo(qid) {
      const entry = queue.jumpTo(qid);
      if (entry) loadEntry(entry, { startPos: 0, autoplay: true });
    },
    setSinger(qid, name) { queue.setSinger(qid, name); },
    clearUpcoming() {
      queue.clearUpcoming();
      bus.emit('toast', { message: t('main.queueCleared'), kind: 'info' });
    },
    shuffle() {
      queue.shuffleUpcoming();
      bus.emit('toast', { message: 'Upcoming songs shuffled', kind: 'info' });
    },
    startQueue() {
      const entry = queue.advance();
      if (entry) loadEntry(entry, { startPos: 0, autoplay: true });
    },

    // Playback controls
    togglePlay() {
      const s = store.get().player;
      if (!s.track) {
        if (store.get().queue.upcoming.length) actions.startQueue();
        return;
      }
      if (s.status === 'playing') {
        clock.pause();
        store.update('player', { status: 'paused' });
      } else {
        clock.set(clock.now(), true);
        store.update('player', { status: 'playing' });
      }
    },
    seek(ms) {
      const dur = store.get().player.durationMs || 0;
      const clamped = clamp(ms, 0, dur);
      clock.set(clamped, clock.playing);
      bus.emit('seek', { positionMs: clamped });
    },
    seekBy(deltaMs) {
      actions.seek(clock.now() + deltaMs);
    },
    next() {
      const nextEntry = queue.advance();
      loadEntry(nextEntry, { startPos: 0, autoplay: Boolean(nextEntry) });
    },
    previous() {
      if (clock.now() > 3000) {
        actions.seek(0);
        return;
      }
      const prevEntry = queue.back();
      if (prevEntry) loadEntry(prevEntry, { startPos: 0, autoplay: true });
    },
    setVolume(v) {
      store.update('player', { volume: clamp(v, 0, 1) });
    },

    // Lyrics offset & cache
    nudgeOffset(deltaMs) {
      store.update('lyrics', (l) => {
        if (!l.data) return l;
        return { ...l, data: { ...l.data, offsetMs: (l.data.offsetMs || 0) + deltaMs } };
      });
    },
    resetOffset() {
      store.update('lyrics', (l) => {
        if (!l.data) return l;
        return { ...l, data: { ...l.data, offsetMs: 0 } };
      });
    },
    async clearLyricsCache() {
      await sleep(120);
      bus.emit('toast', { message: t('main.cacheCleared'), kind: 'success' });
    },

    // Interstitial
    startInterstitialNow() {
      const inter = store.get().ui.interstitial;
      store.update('ui', { interstitial: null });
      if (inter?.entry) {
        const entry = queue.advance() || inter.entry;
        loadEntry(entry, { startPos: 0, autoplay: true });
      }
    },
    skipInterstitial() {
      store.update('ui', { interstitial: null });
      queue.advance();
      const next = queue.advance();
      loadEntry(next, { startPos: 0, autoplay: Boolean(next) });
    },

    // Local files
    addLocalFiles(files) {
      const list = Array.from(files || []);
      if (!list.length) return;
      list.forEach((f, i) => {
        const title = f.name.replace(/\.[^.]+$/, '');
        const track = {
          key: `local:${f.name}:${f.size}`,
          provider: 'local',
          id: f.name,
          title,
          artists: ['Your audio file'],
          album: 'Dropped file',
          art: makeArt('#19c3b0', '#0f766e', '#0a1416', 'Local'),
          artSmall: makeArt('#19c3b0', '#0f766e', '#0a1416', 'L'),
          durationMs: 210_000,
          file: f,
          _sync: 'line',
        };
        actions.addToQueue(track, { mode: i === 0 && !store.get().queue.current ? 'now' : 'end', singer: '' });
      });
      bus.emit('toast', {
        message: `${list.length} ${list.length === 1 ? 'file' : 'files'} added`,
        kind: 'success',
      });
    },

    // Spotify auth
    async connectSpotify(clientId) {
      store.update('auth', { status: 'connecting', clientId, error: null });
      await sleep(450);
      store.update('auth', {
        status: 'connected',
        clientId,
        user: { name: 'Maya Lin', avatar: null, product: 'premium' },
        error: null,
      });
      bus.emit('toast', { message: 'Connected to Spotify Premium', kind: 'success' });
      uiRefs.setup?.close();
    },
    disconnectSpotify() {
      store.update('auth', { status: 'needs-setup', user: null, error: null });
      bus.emit('toast', { message: t('main.spotifyDisconnected'), kind: 'info' });
    },

    // Apple Music lyrics token
    async setAppleToken(token) {
      store.update('apple', { status: 'checking', storefront: null, error: null });
      await sleep(450);
      if (!token || token.length < 12) {
        const err = 'The token looks too short';
        store.update('apple', { status: 'error', storefront: null, error: err });
        return { ok: false, error: err };
      }
      store.update('apple', { status: 'connected', storefront: 'us', error: null });
      bus.emit('toast', { message: `${t('main.appleConnected')} (us)`, kind: 'success' });
      return { ok: true, storefront: 'us' };
    },
    removeAppleToken() {
      store.update('apple', { status: 'off', storefront: null, error: null });
      bus.emit('toast', { message: 'Apple Music token removed', kind: 'info' });
    },

    // Prefs
    setPref(key, value) {
      store.update('prefs', { [key]: value });
    },
  };

  return { clock, actions, loadEntry };
}
