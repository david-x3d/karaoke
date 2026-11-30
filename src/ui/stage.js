// Stage / TV fullscreen mode orchestration + "Up next" ambient corner ticker.
import { el, artistLine } from '../core/util.js';
import { t } from '../core/i18n.js';
import { lineIndexAt } from '../lyrics/model.js';

const UP_NEXT_WINDOW_MS = 30_000;
const INSTRUMENTAL_GAP_MS = 8_000;
const GAP_MARGIN_MS = 1_500;

/**
 * Determine whether playback time `t` sits inside an instrumental break (>= 8s).
 */
function isInstrumentalBreak(lyrics, t) {
  const lines = lyrics?.lines;
  if (!lines?.length || lyrics.sync === 'none') return false;

  // Long intro before the first vocal line
  if (t < lines[0].start - GAP_MARGIN_MS && lines[0].start >= INSTRUMENTAL_GAP_MS) {
    return t > 1500;
  }

  const idx = lineIndexAt(lyrics, t);
  if (idx < 0 || idx >= lines.length - 1) return false;
  const cur = lines[idx];
  const next = lines[idx + 1];
  const gap = next.start - cur.end;
  return gap >= INSTRUMENTAL_GAP_MS && t > cur.end + GAP_MARGIN_MS && t < next.start - GAP_MARGIN_MS;
}

/**
 * @param {{ store: any, clock?: { now: () => number, playing?: boolean }, actions: any }} opts
 */
export function createStage({ store, clock, actions }) {
  const container = document.getElementById('app') || document.body;

  // Floating "Up next" corner ticker for stage mode
  const coverImg = el('img.stage-upnext-cover', { alt: '' });
  const titleEl = el('div.stage-upnext-title');
  const ticker = el(
    'aside.stage-upnext',
    { 'aria-live': 'polite', 'aria-label': t('common.upNext') },
    coverImg,
    el(
      'div.stage-upnext-text',
      el('div.stage-upnext-label', t('common.upNext')),
      titleEl
    )
  );
  container.append(ticker);

  let enteredFullscreenByUs = false;
  let lastStage = false;
  let tickerTimer = null;

  async function syncFullscreen(wantStage) {
    document.body.classList.toggle('is-stage', wantStage);
    if (wantStage === lastStage) return;
    lastStage = wantStage;

    if (wantStage) {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        try {
          enteredFullscreenByUs = true;
          await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        } catch {
          // Headless browsers or gestures without user activation may reject; CSS stage mode still works.
          enteredFullscreenByUs = false;
        }
      }
    } else if (document.fullscreenElement && document.exitFullscreen) {
      try {
        await document.exitFullscreen();
      } catch {
        /* ignore */
      }
      enteredFullscreenByUs = false;
    }
  }

  function onFullscreenChange() {
    const isFs = Boolean(document.fullscreenElement);
    if (!isFs && enteredFullscreenByUs && store.get().ui.stage) {
      enteredFullscreenByUs = false;
      store.update('ui', { stage: false });
    }
  }

  function updateTicker() {
    const s = store.get();
    const nextEntry = s.queue.upcoming[0];
    const hasCurrent = Boolean(s.queue.current || s.player.track);
    const shouldConsider = Boolean(s.ui.stage && nextEntry && hasCurrent && !s.ui.interstitial);

    if (!shouldConsider) {
      ticker.classList.remove('is-visible');
      return;
    }

    let show = false;
    const durationMs = s.player.durationMs || s.queue.current?.track?.durationMs || 0;
    const pos = clock ? clock.now() : null;

    if (pos != null && durationMs > 0) {
      const remaining = durationMs - pos;
      if (remaining > 0 && remaining <= UP_NEXT_WINDOW_MS) {
        show = true;
      } else if (isInstrumentalBreak(s.lyrics.data, pos + (s.lyrics.data?.offsetMs || 0))) {
        show = true;
      }
    } else if (!clock) {
      // Fallback if no clock is injected: still surface up-next subtly in stage mode
      show = true;
    }

    if (show) {
      const track = nextEntry.track;
      const art = track.artSmall || track.art || '';
      if (art) {
        coverImg.src = art;
        coverImg.hidden = false;
      } else {
        coverImg.hidden = true;
      }
      const lead = nextEntry.singer ? `${nextEntry.singer} — ${track.title}` : `${track.title} · ${artistLine(track)}`;
      titleEl.textContent = lead;
      ticker.classList.add('is-visible');
    } else {
      ticker.classList.remove('is-visible');
    }
  }

  function syncTickerLoop() {
    const s = store.get();
    clearInterval(tickerTimer);
    tickerTimer = null;
    updateTicker();
    if (s.ui.stage && s.queue.upcoming.length > 0) {
      tickerTimer = setInterval(updateTicker, 300);
    }
  }

  function enter() {
    if (!store.get().ui.stage) store.update('ui', { stage: true });
  }

  function exit() {
    if (store.get().ui.stage) store.update('ui', { stage: false });
  }

  function toggle() {
    store.update('ui', (u) => ({ ...u, stage: !u.stage }));
  }

  document.addEventListener('fullscreenchange', onFullscreenChange);

  const unsubs = [
    store.subscribe((s) => s.ui.stage, (stage) => {
      syncFullscreen(Boolean(stage));
      syncTickerLoop();
    }, { immediate: true }),
    store.subscribe((s) => s.queue.upcoming[0], syncTickerLoop),
    store.subscribe((s) => s.queue.current, syncTickerLoop),
    store.subscribe((s) => s.ui.interstitial, updateTicker),
    store.subscribe((s) => s.player.status, updateTicker),
  ];

  return {
    enter,
    exit,
    toggle,
    destroy() {
      clearInterval(tickerTimer);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      unsubs.forEach((u) => u());
      document.body.classList.remove('is-stage');
      ticker.remove();
    },
  };
}
