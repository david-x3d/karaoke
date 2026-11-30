// Tiny reactive store. See docs/ARCHITECTURE.md for the state shape.

/** @template T @param {T} initial */
export function createStore(initial) {
  let state = initial;
  /** @type {Set<{sel:(s:any)=>any, cb:(v:any, prev:any)=>void, last:any}>} */
  const subs = new Set();
  let notifying = false;
  let pending = false;

  function notify() {
    if (notifying) { pending = true; return; }
    notifying = true;
    try {
      do {
        pending = false;
        for (const s of [...subs]) {
          if (!subs.has(s)) continue;
          const next = s.sel(state);
          if (!Object.is(next, s.last)) {
            const prev = s.last;
            s.last = next;
            try { s.cb(next, prev); } catch (e) { console.error('[store] subscriber failed', e); }
          }
        }
      } while (pending);
    } finally {
      notifying = false;
    }
  }

  return {
    get: () => state,
    /** shallow-merge top-level keys */
    set(partial) {
      state = { ...state, ...partial };
      notify();
    },
    /** update one top-level key with a function, or shallow-merge an object into it */
    update(key, fnOrPatch) {
      const cur = state[key];
      const next = typeof fnOrPatch === 'function' ? fnOrPatch(cur) : { ...cur, ...fnOrPatch };
      if (Object.is(next, cur)) return;
      state = { ...state, [key]: next };
      notify();
    },
    /** cb(selected, prev) is called immediately when `immediate` is true, then on change. */
    subscribe(sel, cb, { immediate = false } = {}) {
      const s = { sel, cb, last: sel(state) };
      subs.add(s);
      if (immediate) cb(s.last, undefined);
      return () => subs.delete(s);
    },
  };
}

export const DEFAULT_PREFS = {
  singerNames: true,
  interstitialSec: 6,
  lyricsScale: 1,
  showTranslation: true,
  showRomanization: false,
  autoAdvance: true,
  reduceMotion: false,
};

export const store = createStore({
  auth: { status: 'none', clientId: null, user: null, error: null },
  player: { status: 'idle', provider: null, track: null, durationMs: 0, volume: 0.8, error: null, deviceReady: false },
  queue: { current: null, upcoming: [], history: [] },
  lyrics: { status: 'idle', data: null, trackKey: null },
  ui: { panel: null, stage: false, idle: false, interstitial: null },
  prefs: { ...DEFAULT_PREFS },
  apple: { status: 'off', storefront: null, error: null },
});

if (typeof window !== 'undefined') window.__store = store; // handy for debugging
