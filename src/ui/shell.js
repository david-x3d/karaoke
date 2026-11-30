// Application shell: #topbar, #hero empty stage, idle auto-hide,
// global keyboard shortcuts, and window-wide audio drag & drop.
import { el, clamp } from '../core/util.js';
import { t, formatPercent, formatNumber } from '../core/i18n.js';
import { icon } from './icons.js';

const IDLE_MS = 3000;
const HERO_CHIPS = [
  'Bohemian Rhapsody',
  'Dancing Queen',
  'Mr. Brightside',
  'Shallow',
  'Y.M.C.A.',
];

const AUDIO_EXT_RE = /\.(mp3|m4a|wav|ogg|flac|aac|opus|webm|mp4)$/i;

function isEditableTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * @param {{ store: any, bus: any, actions: any, clock?: { now: () => number } }} opts
 */
export function createShell({ store, bus, actions, clock }) {
  const topbar = document.getElementById('topbar');
  const hero = document.getElementById('hero');

  // Hidden local file picker for hero / drop fallback
  const fileInput = el('input', {
    type: 'file',
    accept: 'audio/*',
    multiple: true,
    hidden: true,
    onchange: () => {
      const files = Array.from(fileInput.files || []);
      if (files.length) actions.addLocalFiles?.(files);
      fileInput.value = '';
    },
  });
  document.body.append(fileInput);

  // Full-screen drag-and-drop audio overlay
  const dropOverlay = el(
    'div.drop-overlay',
    { 'aria-hidden': 'true' },
    el(
      'div.drop-overlay-frame',
      icon('upload', { size: 36 }),
      el('div.drop-overlay-title', t('shell.dropTitle')),
      el('div.drop-overlay-sub', t('shell.dropSub'))
    )
  );
  document.body.append(dropOverlay);

  /* ---- Topbar DOM ------------------------------------------------------- */
  const leftSlot = el('div.topbar-left');

  const searchTrigger = el(
    'button.topbar-search',
    {
      type: 'button',
      'aria-label': t('shell.searchAria'),
      onclick: () => actions.openSearch?.(),
    },
    icon('search', { size: 18 }),
    el('span.topbar-search-text', t('shell.searchTrigger')),
    el('kbd.kbd', '/')
  );

  const queueBadge = el('span.queue-badge', { hidden: true });
  const queueBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      'aria-label': t('shell.openQueue'),
      title: t('common.queueShortcut'),
      dataset: { queueTarget: 'true' },
      onclick: () => actions.toggleQueue?.(),
    },
    icon('queue', { size: 20 }),
    queueBadge
  );

  const stageIconWrap = el('span', { style: { display: 'grid', placeItems: 'center' } }, icon('expand', { size: 19 }));
  const stageBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      'aria-label': t('shell.stageFullscreen'),
      title: t('common.stageShortcut'),
      onclick: () => actions.toggleStage?.(),
    },
    stageIconWrap
  );

  const settingsBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      'aria-label': t('common.settings'),
      title: t('common.settings'),
      onclick: () => actions.openSettings?.(),
    },
    icon('settings', { size: 19 })
  );

  const accountBtn = el('button.account-btn', {
    type: 'button',
    'aria-label': t('shell.accountAria'),
    onclick: () => actions.openSetup?.(),
  });

  if (topbar) {
    topbar.replaceChildren(
      leftSlot,
      searchTrigger,
      el(
        'div.topbar-right',
        el('div.topbar-pill-group', queueBtn, stageBtn, settingsBtn),
        accountBtn
      )
    );
  }

  let prevUpcomingCount = store.get().queue.upcoming.length;

  function renderTopbar() {
    const s = store.get();
    const cur = s.queue.current;
    const track = cur?.track || s.player.track;

    // Left slot: subtle now-singing context when a track is loaded, brand mark when idle
    if (track) {
      const label = t(cur?.singer ? 'shell.nowSinging' : 'shell.nowPlaying');
      const val = cur?.singer || track.title;
      leftSlot.replaceChildren(
        el(
          'div.topbar-context',
          el('span.topbar-context-dot', { 'aria-hidden': 'true' }),
          el('span.topbar-context-label', label),
          el('span.topbar-context-value', val)
        )
      );
    } else {
      leftSlot.replaceChildren(
        el(
          'div.brand-mark',
          el('span.brand-dot', { 'aria-hidden': 'true' }),
          t('app.title')
        )
      );
    }

    // Queue badge + pulse animation when upcoming count increases
    const count = s.queue.upcoming.length;
    queueBtn.classList.toggle('is-active', s.ui.panel === 'queue');
    queueBtn.setAttribute('aria-expanded', String(s.ui.panel === 'queue'));
    if (count > 0) {
      queueBadge.hidden = false;
      queueBadge.textContent = count > 99 ? '99+' : String(count);
      if (count > prevUpcomingCount) {
        queueBadge.classList.remove('is-bump');
        void queueBadge.offsetWidth;
        queueBadge.classList.add('is-bump');
      }
    } else {
      queueBadge.hidden = true;
    }
    prevUpcomingCount = count;

    // Stage button icon & state
    stageBtn.classList.toggle('is-active', Boolean(s.ui.stage));
    stageBtn.setAttribute('aria-pressed', String(Boolean(s.ui.stage)));
    stageBtn.title = t(s.ui.stage ? 'shell.exitStage' : 'common.stageShortcut');
    stageIconWrap.replaceChildren(icon(s.ui.stage ? 'minimize' : 'expand', { size: 19 }));

    settingsBtn.classList.toggle('is-active', s.ui.panel === 'settings');

    // Account button
    const { auth } = s;
    if (auth.status === 'connected' && auth.user) {
      const avatar = auth.user.avatar
        ? el('img.account-avatar', { src: auth.user.avatar, alt: auth.user.name || t('common.account') })
        : el('span.account-avatar', (auth.user.name || 'S')[0].toUpperCase());
      accountBtn.replaceChildren(
        avatar,
        el('span.status-dot.is-ok', { 'aria-hidden': 'true' }),
        el('span.account-label.truncate', auth.user.name || t('common.connected'))
      );
      accountBtn.title = t('common.connectedAs', { name: auth.user.name || 'Spotify' });
    } else if (auth.status === 'connecting') {
      accountBtn.replaceChildren(
        el('span.account-avatar', icon('spotify', { size: 16 })),
        el('span.status-dot.is-warn', { 'aria-hidden': 'true' }),
        el('span.account-label', t('shell.connecting'))
      );
      accountBtn.title = t('common.connectingSpotify');
    } else {
      accountBtn.replaceChildren(
        el('span.account-avatar', icon('spotify', { size: 16 })),
        el(`span.status-dot${auth.status === 'error' ? '.is-error' : ''}`, { 'aria-hidden': 'true' }),
        el('span.account-label', t('shell.connect'))
      );
      accountBtn.title = t('shell.connectPremium');
    }
  }

  /* ---- Hero Empty State (#hero) ----------------------------------------- */
  function renderHero() {
    if (!hero) return;
    const s = store.get();
    const hasTrack = Boolean(s.queue.current || s.player.track);
    document.body.classList.toggle('has-track', hasTrack);
    if (hasTrack) return;

    const upcoming = s.queue.upcoming;
    const connected = s.auth.status === 'connected';
    const firstUp = upcoming[0];

    const eyebrow = el(
      'div.hero-eyebrow',
      el(`span.status-dot${connected ? '.is-ok' : ''}`, { 'aria-hidden': 'true' }),
      connected
        ? s.auth.user?.name
          ? t('shell.spotifyConnectedAs', { name: s.auth.user.name })
          : t('shell.spotifyConnected')
        : t('shell.yourStage')
    );

    const headline = el(
      'h1.hero-headline',
      t(upcoming.length > 0 ? 'shell.heroReady' : 'shell.heroWho')
    );

    const sub = el(
      'p.hero-sub',
      upcoming.length > 0
        ? t(firstUp.singer ? 'shell.heroWaitingFor' : 'shell.heroWaiting', {
            n: upcoming.length,
            title: firstUp.track.title,
            singer: firstUp.singer,
          })
        : t('shell.heroPitch')
    );

    const startPartyBtn = upcoming.length > 0
      ? el(
          'button.btn.btn-primary.hero-start-btn',
          {
            type: 'button',
            onclick: () => (actions.startQueue ? actions.startQueue() : actions.next?.()),
          },
          icon('play', { size: 20 }),
          t('shell.startParty')
        )
      : null;

    const heroSearchBtn = el(
      'button.hero-search-trigger',
      {
        type: 'button',
        onclick: () => actions.openSearch?.(),
      },
      icon('search', { size: 22 }),
      el('span.hero-search-placeholder', t('common.searchPlaceholder')),
      el('kbd.kbd', '/')
    );

    const secondaryActions = el(
      'div.hero-cta-row',
      !connected
        ? el(
            'button.btn.btn-veil',
            {
              type: 'button',
              onclick: () => actions.openSetup?.(),
            },
            icon('spotify', { size: 18 }),
            t('common.connectSpotify')
          )
        : null,
      el(
        'button.btn.btn-ghost',
        {
          type: 'button',
          onclick: () => fileInput.click(),
        },
        icon('upload', { size: 17 }),
        t('common.playOwnAudio')
      )
    );

    const suggestions = el(
      'div.hero-suggestions',
      el('span.hero-suggestions-label', t('shell.try')),
      ...HERO_CHIPS.map((term) =>
        el(
          'button.chip',
          {
            type: 'button',
            onclick: () => actions.openSearch?.(term),
          },
          term
        )
      )
    );

    hero.replaceChildren(
      el(
        'div.hero-inner',
        eyebrow,
        headline,
        sub,
        startPartyBtn,
        heroSearchBtn,
        secondaryActions,
        suggestions
      )
    );
  }

  /* ---- Idle Auto-Hide Chrome -------------------------------------------- */
  let idleTimer = null;
  let pointerOnChrome = false;

  function setIdle(flag) {
    if (store.get().ui.idle !== flag) {
      store.update('ui', { idle: flag });
    }
    document.body.classList.toggle('is-idle', flag);
  }

  function scheduleIdle() {
    clearTimeout(idleTimer);
    const s = store.get();
    const canHide =
      s.player.status === 'playing' &&
      !s.ui.panel &&
      !s.ui.interstitial &&
      !pointerOnChrome;
    if (!canHide) {
      setIdle(false);
      return;
    }
    idleTimer = setTimeout(() => {
      const cur = store.get();
      if (cur.player.status === 'playing' && !cur.ui.panel && !cur.ui.interstitial && !pointerOnChrome) {
        setIdle(true);
      }
    }, IDLE_MS);
  }

  function onUserActivity() {
    if (store.get().ui.idle) setIdle(false);
    scheduleIdle();
  }

  const onChromeEnter = () => {
    pointerOnChrome = true;
    setIdle(false);
    clearTimeout(idleTimer);
  };
  const onChromeLeave = () => {
    pointerOnChrome = false;
    scheduleIdle();
  };

  const transportEl = document.getElementById('transport');
  topbar?.addEventListener('pointerenter', onChromeEnter);
  topbar?.addEventListener('pointerleave', onChromeLeave);
  transportEl?.addEventListener('pointerenter', onChromeEnter);
  transportEl?.addEventListener('pointerleave', onChromeLeave);

  const activityEvents = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];
  activityEvents.forEach((ev) => window.addEventListener(ev, onUserActivity, { passive: true }));

  /* ---- Global Keyboard Shortcuts ---------------------------------------- */
  function seekBy(deltaMs) {
    if (actions.seekBy) {
      actions.seekBy(deltaMs);
      return;
    }
    if (clock && actions.seek) {
      const dur = store.get().player.durationMs || store.get().queue.current?.track?.durationMs || Infinity;
      const target = clamp(clock.now() + deltaMs, 0, dur);
      actions.seek(target);
      return;
    }
    bus.emit('seek:by', { deltaMs });
  }

  function adjustLyricsScale(delta) {
    const cur = store.get().prefs.lyricsScale ?? 1;
    const next = Math.round(clamp(cur + delta, 0.75, 1.5) * 20) / 20;
    if (next === cur) return;
    actions.setPref?.('lyricsScale', next);
    bus.emit('toast', { message: t('shell.lyricsSizeToast', { value: formatPercent(next) }), kind: 'info', timeout: 1800 });
  }

  function toastOffset() {
    const offset = store.get().lyrics.data?.offsetMs ?? 0;
    const value = t('unit.ms', { value: formatNumber(offset, { signDisplay: 'always' }) });
    bus.emit('toast', { message: t('shell.syncToast', { value }), kind: 'info', timeout: 1800 });
  }

  function onKeyDown(e) {
    // Cmd/Ctrl + K always opens search
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      actions.openSearch?.();
      return;
    }

    if (e.key === 'Escape') {
      const s = store.get();
      if (s.ui.panel) {
        e.preventDefault();
        if (actions.closeOverlays) actions.closeOverlays();
        else store.update('ui', { panel: null });
        return;
      }
      if (s.ui.stage && !document.fullscreenElement) {
        e.preventDefault();
        actions.toggleStage?.();
      }
      return;
    }

    // Ignore shortcuts when typing inside inputs or when search/dialog owns focus
    if (isEditableTarget(e.target)) return;
    const s = store.get();
    if (s.ui.panel === 'search' || s.ui.panel === 'settings') return;
    if (document.querySelector('dialog[open]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key;
    if (key === '/') {
      e.preventDefault();
      actions.openSearch?.();
    } else if (key === ' ') {
      e.preventDefault();
      actions.togglePlay?.();
    } else if (key === 'ArrowLeft') {
      e.preventDefault();
      seekBy(-5000);
    } else if (key === 'ArrowRight') {
      e.preventDefault();
      if (e.shiftKey) actions.next?.();
      else seekBy(5000);
    } else if (key === 'n' || key === 'N') {
      e.preventDefault();
      actions.next?.();
    } else if (key === 'p' || key === 'P') {
      e.preventDefault();
      actions.previous?.();
    } else if (key === 'q' || key === 'Q') {
      e.preventDefault();
      actions.toggleQueue?.();
    } else if (key === 'f' || key === 'F') {
      e.preventDefault();
      actions.toggleStage?.();
    } else if (key === '[') {
      e.preventDefault();
      actions.nudgeOffset?.(-50);
      toastOffset();
    } else if (key === ']') {
      e.preventDefault();
      actions.nudgeOffset?.(50);
      toastOffset();
    } else if (key === '+' || key === '=') {
      e.preventDefault();
      adjustLyricsScale(0.1);
    } else if (key === '-' || key === '_') {
      e.preventDefault();
      adjustLyricsScale(-0.1);
    }
  }

  window.addEventListener('keydown', onKeyDown);

  /* ---- Window-wide Audio Drag & Drop ------------------------------------ */
  let dragDepth = 0;

  function hasFilePayload(e) {
    return Array.from(e.dataTransfer?.types || []).includes('Files');
  }

  function onDragEnter(e) {
    if (!hasFilePayload(e)) return;
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.add('is-active');
  }

  function onDragOver(e) {
    if (!hasFilePayload(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }

  function onDragLeave(e) {
    if (!hasFilePayload(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.remove('is-active');
  }

  function onDrop(e) {
    if (!hasFilePayload(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.remove('is-active');
    const allFiles = Array.from(e.dataTransfer?.files || []);
    const audioFiles = allFiles.filter(
      (f) => f.type.startsWith('audio/') || AUDIO_EXT_RE.test(f.name)
    );
    if (audioFiles.length > 0) {
      actions.addLocalFiles?.(audioFiles);
    } else if (allFiles.length > 0) {
      bus.emit('toast', { message: t('shell.dropAudioOnly'), kind: 'error' });
    }
  }

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);

  /* ---- Store Subscriptions ---------------------------------------------- */
  function syncPrefs(prefs) {
    document.body.classList.toggle('reduce-motion', Boolean(prefs?.reduceMotion));
    document.documentElement.style.setProperty('--lyrics-scale', String(prefs?.lyricsScale ?? 1));
  }

  const unsubs = [
    store.subscribe((s) => s.queue, () => { renderTopbar(); renderHero(); }, { immediate: true }),
    store.subscribe((s) => s.player.track, () => { renderTopbar(); renderHero(); }),
    store.subscribe((s) => s.auth, () => { renderTopbar(); renderHero(); }),
    store.subscribe((s) => s.ui.panel, () => { renderTopbar(); scheduleIdle(); }),
    store.subscribe((s) => s.ui.stage, () => { renderTopbar(); scheduleIdle(); }),
    store.subscribe((s) => s.ui.interstitial, scheduleIdle),
    store.subscribe((s) => s.player.status, scheduleIdle),
    store.subscribe((s) => s.ui.idle, (idle) => document.body.classList.toggle('is-idle', Boolean(idle)), { immediate: true }),
    store.subscribe((s) => s.prefs, syncPrefs, { immediate: true }),
  ];

  return {
    openFilePicker: () => fileInput.click(),
    destroy() {
      clearTimeout(idleTimer);
      unsubs.forEach((u) => u());
      activityEvents.forEach((ev) => window.removeEventListener(ev, onUserActivity));
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      topbar?.removeEventListener('pointerenter', onChromeEnter);
      topbar?.removeEventListener('pointerleave', onChromeLeave);
      transportEl?.removeEventListener('pointerenter', onChromeEnter);
      transportEl?.removeEventListener('pointerleave', onChromeLeave);
      fileInput.remove();
      dropOverlay.remove();
    },
  };
}
