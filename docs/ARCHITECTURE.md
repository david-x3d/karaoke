# Karaoke — Architecture Contract

This file is the single source of truth for module boundaries. Every contributor
(human or agent) MUST follow these interfaces. If you need to change one, write
it down here in the same change.

## Principles

- **No build step.** Plain ES modules (`<script type="module">`), modern evergreen
  browsers (Chrome/Edge/Firefox latest). No TypeScript, no bundler, no npm deps at
  runtime. Use JSDoc types.
- **Launch:** `node server.mjs` → serves the app on `http://127.0.0.1:8888`
  (Spotify only accepts loopback IP redirect URIs, never `localhost`).
  The server is zero-dependency and only serves static files + SPA fallback.
- **All times are milliseconds (number, may be fractional)** everywhere in the app.
- **Never fabricate timing data.** If a source has only line timing, the lyrics are
  `sync: 'line'`; we never interpolate fake word/syllable times. The renderer may
  animate a *line-level* progress hint, but must not present it as word timing.
- **No secrets in the repo.** Spotify uses PKCE (client ID only, which is public).
  The user pastes their own client ID in the in-app setup flow; stored in
  `localStorage`.
- Modules communicate through the **store** (state) and **bus** (events). UI modules
  never call `fetch` on lyrics/music APIs directly; they call services.

## Directory layout & ownership

```
index.html                 app shell, loads styles + src/main.js
server.mjs                 zero-dep static server (127.0.0.1:8888)
styles/
  tokens.css               design tokens (colors, type scale, motion) — shared
  base.css                 reset, typography, utility primitives
  app.css                  shell layout, panels, search, queue, transport, dialogs
  lyrics.css               lyrics renderer styles
src/
  main.js                  bootstrap + wiring (integration owner)
  core/
    store.js               reactive store (see below)
    bus.js                 global event bus
    util.js                small helpers (clamp, debounce, formatTime, normalize, uid, el())
    persist.js             localStorage/IndexedDB helpers (try/catch everywhere)
    i18n.js                t(), language selection, locale formatting
    color.js               album-art palette extraction
  playback/
    clock.js               PlaybackClock — accurate interpolated position
    spotify-auth.js        PKCE login, token refresh, logout
    spotify-api.js         Web API wrapper
    spotify-player.js      Web Playback SDK provider  (implements Player)
    local-player.js        <audio> provider for local files (implements Player)
    engine.js              PlaybackEngine: providers + queue advancement
  i18n/*.js                dictionaries (en.js; optional local de.js)
  queue/queue.js           Queue model (pure logic, persisted)
  lyrics/
    model.js               Lyrics types + helpers (lineAt, wordAt, quality ranking)
    parse-ttml.js          TTML (Apple/AMLL) → Lyrics
    parse-lrc.js           LRC + enhanced LRC (A2 word tags) → Lyrics
    match.js               title/artist normalization, candidate scoring
    resolver.js            provider chain, caching, best-quality selection
    providers/*.js         one file per source
  ui/
    lyrics-view.js         THE karaoke renderer (centerpiece)
    background.js          animated ambient background from album art
    search.js              search overlay
    queue-view.js          queue panel
    transport.js           now-playing + transport controls
    stage.js               fullscreen/TV mode orchestration
    setup.js               Spotify connection onboarding
    toast.js               notifications
tests/                     node --test unit tests for pure modules (parsers, queue, match, clock)
```

## Core data types

```js
/** @typedef {Object} Track
 * @property {string} key          stable id: 'spotify:<id>' | 'local:<hash>'
 * @property {'spotify'|'local'} provider
 * @property {string} id           provider-native id (spotify track id)
 * @property {string} [uri]        spotify:track:<id>
 * @property {string} title
 * @property {string[]} artists
 * @property {string} [album]
 * @property {string} [art]        large cover URL (>=600px if available) or blob: URL
 * @property {string} [artSmall]   small cover URL (~64-300px)
 * @property {number} durationMs
 * @property {string} [isrc]
 * @property {boolean} [explicit]
 * @property {File} [file]         local provider only (not persisted)
 */

/** @typedef {Object} QueueEntry
 * @property {string} qid          unique per queue entry (same track may be queued twice)
 * @property {Track} track
 * @property {string} [singer]     optional singer name ("who's up")
 * @property {number} addedAt
 */
```

### Lyrics model (`src/lyrics/model.js`)

```js
/** @typedef {'syllable'|'word'|'line'|'none'} SyncLevel   // ranking: syllable > word > line > none */

/** @typedef {Object} LyricWord   // a timed unit: a syllable or a whole word
 * @property {string} text         text WITHOUT trailing whitespace
 * @property {number} start        ms
 * @property {number} end          ms
 * @property {boolean} joinNext    true => no space between this unit and the next
 *                                 (syllables of one word). false => a space follows.
 */

/** @typedef {Object} LyricVocal  // a vocal track inside a line (main or background)
 * @property {string} text         full display text
 * @property {number} start
 * @property {number} end
 * @property {LyricWord[]|null} words   null when only line-timed
 */

/** @typedef {Object} LyricLine
 * @property {string} id
 * @property {number} start        ms
 * @property {number} end          ms (if source has no end: next line start, or start+5000 for last)
 * @property {string} text         main vocal text
 * @property {LyricWord[]|null} words      main vocal timed units (null if line-level)
 * @property {LyricVocal|null} background  background/ad-lib vocal (TTML x-bg), may be null
 * @property {string|null} agent   'v1' | 'v2' | 'v1000' (group) | null
 * @property {boolean} alignEnd    duet: render on the opposite side (second singer)
 * @property {string|null} translation
 * @property {string|null} romanization
 * @property {boolean} [instrumental]  synthetic gap marker inserted by renderer only (never by parsers)
 */

/** @typedef {Object} Lyrics
 * @property {SyncLevel} sync
 * @property {LyricLine[]} lines   sorted by start; for sync 'none' all times are 0
 * @property {{id:string, name:string, url?:string, license?:string}} source
 * @property {string[]} [songwriters]
 * @property {number} offsetMs     user/auto offset applied at render time: lyricTime = playbackTime + offsetMs
 * @property {string} [language]
 */
```

`sync` is computed from content: `syllable` if any timed unit has `joinNext === true`
(i.e. a word was split into multiple timed parts), else `word` if units exist,
else `line` if lines have times, else `none`.

### Lyrics resolver (`src/lyrics/resolver.js`)

```js
export async function resolveLyrics(track, { signal, onProgress, force }) -> Promise<Lyrics|null>
export function getLastAppleError() -> {tokenRejected:boolean, ...}|null
```
Provider order: user file → Apple Music (opt-in, via server proxy `/api/apple/*`,
user's `media-user-token`) → AMLL TTML DB → (Unison ∥ LRCLIB). Equal sync levels
prefer apple > amll > unison > lrclib; a syllable result stops the search early.
`force` bypasses the result cache. Runs providers (highest quality first), validates duration/title match, returns the
best quality result; caches by `track.key` (memory + IndexedDB, 14 days; negative
cache 1 day). Emits nothing; the engine/main sets `store.lyrics`.

Each provider: `export default { id, name, async fetch(track, {signal}) -> Lyrics|null }`.

## Internationalization (`src/core/i18n.js`)

Every user-visible string comes from a dictionary; keys are flat and namespaced
(`'search.queue'`). `src/i18n/en.js` ships with the project; `src/i18n/de.js` is
an optional, local-only dictionary loaded if present (without it the app is
English-only and Settings hides the language picker).

```js
t(key, params?)            // '{name}' interpolation; { one, other } plurals via params.n
tParts(key, nodes)         // same, with DOM nodes as placeholders
getLang(); setLang(lang)   // persisted as local 'lang'; setLang reloads the page
useLang(lang)              // non-persisted override (tests, dev harness ?lang=)
getLocale(); formatNumber(n, opts); formatPercent(ratio)
```
Default: saved choice, else the browser language if a dictionary exists, else
English. Never call `t()` at module top level (storage hydrates after imports).

## Persistence (`src/core/persist.js`)

`local.get/set/remove` (sync, localStorage) is mirrored to the server's
`data/storage.json` via `/api/storage` (GET all / PATCH partial, same-origin +
`X-Karaoke: 1` header only). `main.js` awaits `hydrate()` before anything reads
state. Never use raw localStorage elsewhere. `idb` (IndexedDB) is for caches.

## Store (`src/core/store.js`)

```js
import { store } from './core/store.js';
store.get()                       // full state snapshot (do not mutate)
store.set(partial)                // shallow-merge top-level keys, notify
store.update(key, fn)             // store.update('queue', q => ({...q, ...}))
store.subscribe(selector, cb)     // cb(selected, prevSelected) when selected value changes (Object.is); returns unsubscribe
```

State shape:

```js
{
  auth:   { status: 'none'|'needs-setup'|'connecting'|'connected'|'error', clientId, user: {name, avatar, product}|null, error },
  player: { status: 'idle'|'loading'|'ready'|'playing'|'paused'|'buffering'|'error',
            provider: 'spotify'|'local'|null, track: Track|null, durationMs, volume, error, deviceReady: bool },
  queue:  { current: QueueEntry|null, upcoming: QueueEntry[], history: QueueEntry[] },
  lyrics: { status: 'idle'|'loading'|'ready'|'missing'|'error', data: Lyrics|null, trackKey },
  ui:     { panel: null|'queue'|'search'|'settings', stage: bool (fullscreen TV mode), idle: bool (chrome hidden),
            interstitial: null|{ entry: QueueEntry, endsAt: number } }
  apple:  { status: 'off'|'checking'|'connected'|'error', storefront, error },
  prefs:  { singerNames: bool, interstitialSec: number, lyricsScale: number, showTranslation: bool,
            autoAdvance: bool, crossfadeUi: bool, reduceMotion: bool }
}
```

## Event bus (`src/core/bus.js`)

```js
bus.on(name, fn) -> off;  bus.emit(name, payload);  bus.once(name, fn)
```
Events: `track:ended`, `track:started` {entry}, `seek` {positionMs}, `toast` {message, kind},
`lyrics:offset` {deltaMs}, `ui:open` {panel}, `queue:add` {track, mode:'end'|'next'|'now', singer}.

## Playback

### Player interface (spotify-player.js, local-player.js)

```js
class Player {
  kind                           // 'spotify' | 'local'
  async init()                   // idempotent
  async load(track, { autoplay=true, positionMs=0 })
  async play(); async pause(); async toggle()
  async seek(ms)
  async setVolume(v /*0..1*/)
  get clock()                    // PlaybackClock instance (shared contract below)
  on(event, fn) -> off           // 'state' {status, positionMs, durationMs}, 'ended', 'error' {message}
  async destroy()
}
```

### PlaybackClock (`src/playback/clock.js`)

The lyrics renderer reads time ONLY from the clock, every animation frame.

```js
clock.now() -> ms                // interpolated playback position (performance.now() based)
clock.sync(positionMs, { playing, at = performance.now(), rate = 1, source })
                                 // feed an authoritative sample; clock slews smoothly
                                 // for small drift (<~250ms) and jumps for seeks/large drift
clock.playing -> bool
clock.onJump(fn) -> off          // fired on seek/discontinuity (renderer re-centers instantly)
```
Requirements: monotonic while playing (never runs backwards for small corrections),
freezes exactly on pause, jumps on seek, handles buffering (provider reports
`playing:false` while loading). Spotify provider polls `getCurrentState()` ~every
500ms while playing plus on every `player_state_changed`, using the SDK
`timestamp` field when available to compensate for latency.

### PlaybackEngine (`src/playback/engine.js`)

```js
engine.playEntry(entry)          // load + play via the right provider
engine.next(); engine.previous() // previous: restart if >3s in, else go back in history
engine.togglePlay(); engine.seek(ms); engine.setVolume(v)
engine.clock                     // the active provider's clock (stable proxy object)
```
Auto-advance: on `ended`, if `prefs.interstitialSec > 0` and something is upcoming,
set `ui.interstitial` (a "Next up: <singer> — <title>" card with countdown), then play.

## Queue (`src/queue/queue.js`)

Pure, testable, persisted to localStorage (tracks only; local files dropped on reload).
```js
queue.add(track, { mode:'end'|'next'|'now', singer })
queue.remove(qid); queue.move(qid, toIndex); queue.playNext(qid)
queue.advance() -> QueueEntry|null   // current -> history, shift upcoming
queue.back() -> QueueEntry|null
queue.clear()
```

## Design language (summary — tokens in styles/tokens.css)

"Cinematic stage." Near-black canvas lit by a slow, living color field extracted
from the album art. Lyrics are the hero: huge, tight, heavy grotesk type;
sung text glows to full white, unsung text sits at ~28% opacity. Chrome is minimal,
translucent, and disappears when idle. No cards-in-cards, no borders for structure,
spacing and type do the work. Motion: springy but calm, 60fps, transform/opacity only.
