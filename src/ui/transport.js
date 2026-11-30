// Bottom now-playing transport bar (#transport) with rAF scrubber, morphing
// play/pause button, lyrics sync nudge & quality badge, volume, queue, stage.
import { el, clamp, formatTime, artistLine } from '../core/util.js';
import { syncLabel, SYNC_RANK } from '../lyrics/model.js';
import { t, formatNumber } from '../core/i18n.js';
import { icon } from './icons.js';

// Compact variants of syncLabel() for the transport bar.
const shortSyncLabel = (level) => (level in SYNC_RANK ? t(`syncShort.${level}`) : t('transport.lyrics'));

/**
 * @param {{ mount: HTMLElement, store: any, clock: { now: () => number, playing?: boolean, onJump?: Function }, actions: any }} opts
 */
export function createTransport({ mount, store, clock, actions }) {
  if (!mount) return { destroy() {} };

  let scrubbing = false;
  let scrubPosMs = 0;
  let lastNonZeroVol = 0.8;
  let rafId = null;

  /* ---- Scrubber DOM ----------------------------------------------------- */
  const scrubFill = el('div.scrubber-fill');
  const scrubThumb = el('div.scrubber-thumb');
  const scrubTooltip = el('div.scrubber-tooltip', '0:00');
  const scrubber = el(
    'div.scrubber',
    {
      role: 'slider',
      tabIndex: 0,
      'aria-label': t('transport.progress'),
      'aria-valuemin': '0',
      'aria-valuemax': '0',
      'aria-valuenow': '0',
    },
    el('div.scrubber-rail', scrubFill),
    scrubThumb,
    scrubTooltip
  );

  /* ---- Left: Track Identity --------------------------------------------- */
  const coverImg = el('img.transport-cover', { alt: '' });
  const coverFallback = el(
    'div.transport-cover',
    { style: { display: 'grid', placeItems: 'center', color: 'var(--ink-3)' } },
    icon('music', { size: 20 })
  );
  const coverWrap = el('div.transport-cover-wrap', coverFallback);
  const titleEl = el('div.transport-title');
  const artistEl = el('span.transport-artist');
  const singerEl = el('span.transport-singer', { hidden: true });
  const statusPill = el('div.transport-status-pill', { hidden: true });

  const trackZone = el(
    'div.transport-track',
    coverWrap,
    el(
      'div.transport-meta',
      el('div.transport-title-row', titleEl),
      el('div.transport-sub', artistEl, singerEl),
      statusPill
    )
  );

  /* ---- Center: Transport Controls --------------------------------------- */
  const curTimeEl = el('span.transport-time.transport-time--cur', '0:00');
  const durTimeEl = el('span.transport-time.transport-time--dur', '0:00');

  const prevBtn = el(
    'button.btn-icon.transport-prev-btn',
    {
      type: 'button',
      title: t('transport.previousTitle'),
      'aria-label': t('common.previousSong'),
      onclick: () => actions.previous?.(),
    },
    icon('prev', { size: 20 })
  );

  const playBtn = el(
    'button.play-btn',
    {
      type: 'button',
      title: t('transport.playPauseTitle'),
      'aria-label': t('transport.play'),
      onclick: () => actions.togglePlay?.(),
    },
    el('span.play-btn-icon.icon-play', icon('play', { size: 22 })),
    el('span.play-btn-icon.icon-pause', icon('pause', { size: 22 }))
  );

  const nextBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      title: t('transport.nextTitle'),
      'aria-label': t('common.nextSong'),
      onclick: () => actions.next?.(),
    },
    icon('next', { size: 20 })
  );

  const controlsZone = el(
    'div.transport-controls',
    curTimeEl,
    prevBtn,
    playBtn,
    nextBtn,
    durTimeEl
  );

  /* ---- Right: Sync, Volume, Queue, Stage -------------------------------- */
  const syncDot = el('span.sync-dot');
  const syncQualityText = el('span.sync-quality-text', t('transport.lyrics'));
  const syncSourceSep = el('span.sync-source-sep.sync-quality-text', { hidden: true }, '·');
  const syncSourceName = el('span.sync-source-name.sync-quality-text', { hidden: true });
  const syncQualityEl = el('div.sync-quality', syncDot, syncQualityText, syncSourceSep, syncSourceName);
  const attributionSlot = el('span', { style: { display: 'inline-flex' } });

  const nudgeMinusBtn = el(
    'button.sync-nudge-btn',
    {
      type: 'button',
      title: t('transport.earlierTitle'),
      'aria-label': t('transport.earlierAria'),
      onclick: () => actions.nudgeOffset?.(-50),
    },
    icon('minus', { size: 14 })
  );

  const offsetValBtn = el(
    'button.sync-offset-val.tabular-nums',
    {
      type: 'button',
      title: t('transport.resetTitle'),
      'aria-label': t('transport.resetAria'),
      onclick: () => actions.resetOffset?.(),
    },
    t('unit.ms', { value: 0 })
  );

  const nudgePlusBtn = el(
    'button.sync-nudge-btn',
    {
      type: 'button',
      title: t('transport.laterTitle'),
      'aria-label': t('transport.laterAria'),
      onclick: () => actions.nudgeOffset?.(50),
    },
    icon('plus', { size: 14 })
  );

  const syncGroup = el(
    'div.sync-group',
    syncQualityEl,
    nudgeMinusBtn,
    offsetValBtn,
    nudgePlusBtn
  );

  const volIconWrap = el('span', { style: { display: 'grid', placeItems: 'center' } }, icon('volume-high', { size: 18 }));
  const volBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      title: t('transport.muteTitle'),
      'aria-label': t('transport.muteAria'),
      onclick: () => {
        const cur = store.get().player.volume ?? 0.8;
        if (cur > 0.01) {
          lastNonZeroVol = cur;
          actions.setVolume?.(0);
        } else {
          actions.setVolume?.(lastNonZeroVol || 0.8);
        }
      },
    },
    volIconWrap
  );

  const volSlider = el('input.slider.volume-slider', {
    type: 'range',
    min: '0',
    max: '1',
    step: '0.01',
    value: '0.8',
    'aria-label': t('transport.volume'),
    oninput: (e) => {
      const v = clamp(Number(e.target.value), 0, 1);
      if (v > 0.01) lastNonZeroVol = v;
      actions.setVolume?.(v);
    },
  });

  const queueBadge = el('span.queue-badge', { hidden: true });
  const queueBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      title: t('common.queueShortcut'),
      'aria-label': t('transport.toggleQueue'),
      onclick: () => actions.toggleQueue?.(),
    },
    icon('queue', { size: 19 }),
    queueBadge
  );

  const stageIconWrap = el('span', { style: { display: 'grid', placeItems: 'center' } }, icon('expand', { size: 18 }));
  const stageBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      title: t('common.stageShortcut'),
      'aria-label': t('transport.toggleStage'),
      onclick: () => actions.toggleStage?.(),
    },
    stageIconWrap
  );

  const rightZone = el(
    'div.transport-right',
    attributionSlot,
    syncGroup,
    el('div.volume-group', volBtn, volSlider),
    queueBtn,
    stageBtn
  );

  const barEl = el(
    'div.transport-bar',
    scrubber,
    el('div.transport-body', trackZone, controlsZone, rightZone)
  );

  mount.replaceChildren(barEl);

  /* ---- Scrubber Logic --------------------------------------------------- */
  function getDuration() {
    const s = store.get();
    return s.player.durationMs || s.queue.current?.track?.durationMs || 0;
  }

  function ratioFromClientX(clientX) {
    const rect = scrubber.getBoundingClientRect();
    if (!rect.width) return 0;
    return clamp((clientX - rect.left) / rect.width, 0, 1);
  }

  function paintProgress(posMs, durMs) {
    const pct = durMs > 0 ? clamp((posMs / durMs) * 100, 0, 100) : 0;
    scrubFill.style.width = `${pct}%`;
    scrubThumb.style.left = `${pct}%`;
    curTimeEl.textContent = formatTime(posMs);
    durTimeEl.textContent = formatTime(durMs);
    scrubber.setAttribute('aria-valuemax', String(Math.round(durMs)));
    scrubber.setAttribute('aria-valuenow', String(Math.round(posMs)));
    scrubber.setAttribute('aria-valuetext', t('transport.progressValue', { position: formatTime(posMs), duration: formatTime(durMs) }));
  }

  scrubber.addEventListener('pointermove', (e) => {
    const dur = getDuration();
    if (!dur) return;
    const r = ratioFromClientX(e.clientX);
    const previewMs = r * dur;
    scrubTooltip.style.left = `${r * 100}%`;
    scrubTooltip.textContent = formatTime(previewMs);
    if (scrubbing) {
      scrubPosMs = previewMs;
      paintProgress(scrubPosMs, dur);
    }
  });

  scrubber.addEventListener('pointerdown', (e) => {
    const dur = getDuration();
    if (!dur) return;
    e.preventDefault();
    scrubbing = true;
    scrubber.classList.add('is-dragging');
    scrubber.setPointerCapture(e.pointerId);
    const r = ratioFromClientX(e.clientX);
    scrubPosMs = r * dur;
    scrubTooltip.style.left = `${r * 100}%`;
    scrubTooltip.textContent = formatTime(scrubPosMs);
    paintProgress(scrubPosMs, dur);
  });

  const endScrub = (commit) => {
    if (!scrubbing) return;
    scrubbing = false;
    scrubber.classList.remove('is-dragging');
    if (commit) actions.seek?.(Math.round(scrubPosMs));
  };

  scrubber.addEventListener('pointerup', () => endScrub(true));
  scrubber.addEventListener('pointercancel', () => endScrub(false));

  scrubber.addEventListener('keydown', (e) => {
    const dur = getDuration();
    if (!dur) return;
    const cur = clock ? clock.now() : 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      actions.seek?.(Math.round(clamp(cur + 5000, 0, dur)));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      actions.seek?.(Math.round(clamp(cur - 5000, 0, dur)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      actions.seek?.(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      actions.seek?.(Math.max(0, dur - 1000));
    }
  });

  /* ---- rAF Position Sync ------------------------------------------------ */
  function tick() {
    rafId = null;
    const s = store.get();
    const visible = Boolean(s.queue.current || s.player.track) && !s.ui.idle;
    if (!scrubbing && clock) {
      paintProgress(clock.now(), getDuration());
    }
    if (visible && (s.player.status === 'playing' || clock?.playing)) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function ensureLoop() {
    if (rafId == null) rafId = requestAnimationFrame(tick);
  }

  /* ---- State Rendering -------------------------------------------------- */
  function renderState() {
    const s = store.get();
    const entry = s.queue.current;
    const track = entry?.track || s.player.track;

    if (track) {
      const art = track.artSmall || track.art || '';
      if (art) {
        if (coverImg.src !== art) coverImg.src = art;
        if (coverWrap.firstChild !== coverImg) coverWrap.replaceChildren(coverImg);
      } else if (coverWrap.firstChild !== coverFallback) {
        coverWrap.replaceChildren(coverFallback);
      }
      titleEl.textContent = track.title || t('common.untitled');
      artistEl.textContent = artistLine(track) || t('common.unknownArtist');
      if (entry?.singer && s.prefs.singerNames !== false) {
        singerEl.hidden = false;
        singerEl.textContent = t('transport.sungBy', { name: entry.singer });
      } else {
        singerEl.hidden = true;
      }
    }

    // Status: buffering / loading / error
    const st = s.player.status;
    const isPlaying = st === 'playing';
    const isBuffering = st === 'buffering' || st === 'loading';
    playBtn.classList.toggle('is-playing', isPlaying);
    playBtn.classList.toggle('is-buffering', isBuffering);
    playBtn.setAttribute('aria-label', t(isPlaying ? 'transport.pause' : 'transport.play'));

    if (s.player.error) {
      statusPill.hidden = false;
      statusPill.className = 'transport-status-pill is-error';
      statusPill.replaceChildren(icon('alert', { size: 13 }), el('span.truncate', s.player.error));
    } else if (isBuffering) {
      statusPill.hidden = false;
      statusPill.className = 'transport-status-pill';
      statusPill.textContent = t(st === 'loading' ? 'transport.loading' : 'transport.buffering');
    } else {
      statusPill.hidden = true;
    }

    // Volume
    const vol = clamp(s.player.volume ?? 0.8, 0, 1);
    volSlider.value = String(vol);
    const vIcon = vol <= 0.01 ? 'volume-mute' : vol < 0.5 ? 'volume-low' : 'volume-high';
    volIconWrap.replaceChildren(icon(vIcon, { size: 18 }));

    // Lyrics sync quality + offset
    const lyr = s.lyrics;
    const data = lyr.data;
    const offset = data?.offsetMs ?? 0;
    offsetValBtn.textContent = t('unit.ms', { value: formatNumber(offset, { signDisplay: 'exceptZero' }) });
    offsetValBtn.classList.toggle('is-nonzero', offset !== 0);
    nudgeMinusBtn.disabled = !data;
    nudgePlusBtn.disabled = !data;
    offsetValBtn.disabled = !data || offset === 0;

    if (lyr.status === 'loading') {
      syncDot.className = 'sync-dot';
      syncQualityText.textContent = t('transport.searchingLyrics');
      syncSourceSep.hidden = true;
      syncSourceName.hidden = true;
      syncQualityEl.title = t('transport.searchingSources');
      attributionSlot.replaceChildren();
    } else if (data) {
      const sync = data.sync || 'none';
      const shortLabel = shortSyncLabel(sync);
      const source = data.source || {};
      syncDot.className = `sync-dot is-${sync}`;
      syncQualityText.textContent = shortLabel;
      if (source.name) {
        syncSourceSep.hidden = false;
        syncSourceName.hidden = false;
        syncSourceName.textContent = source.name;
      } else {
        syncSourceSep.hidden = true;
        syncSourceName.hidden = true;
      }
      const sourceSuffix = source.name ? ` · ${source.name}` : '';
      syncQualityEl.title = `${syncLabel(sync) || t('transport.lyrics')}${sourceSuffix}`;

      // Mandatory attribution (e.g. Unison) with clickable link to source.url when provided
      if (source.attribution) {
        const attrNode = source.url
          ? el(
              'a.sync-attribution',
              {
                href: source.url,
                target: '_blank',
                rel: 'noopener noreferrer',
                title: source.attribution,
              },
              source.attribution
            )
          : el('span.sync-attribution', { title: source.attribution }, source.attribution);
        attributionSlot.replaceChildren(attrNode);
      } else {
        attributionSlot.replaceChildren();
      }
    } else if (lyr.status === 'missing') {
      syncDot.className = 'sync-dot';
      syncQualityText.textContent = t('transport.noLyrics');
      syncSourceSep.hidden = true;
      syncSourceName.hidden = true;
      syncQualityEl.title = t('transport.noLyricsTitle');
      attributionSlot.replaceChildren();
    } else {
      syncDot.className = 'sync-dot';
      syncQualityText.textContent = t('transport.lyrics');
      syncSourceSep.hidden = true;
      syncSourceName.hidden = true;
      syncQualityEl.title = t('transport.syncAccuracy');
      attributionSlot.replaceChildren();
    }

    // Queue badge & active states
    const upCount = s.queue.upcoming.length;
    queueBtn.classList.toggle('is-active', s.ui.panel === 'queue');
    queueBadge.hidden = upCount === 0;
    if (upCount > 0) queueBadge.textContent = upCount > 99 ? '99+' : String(upCount);

    stageBtn.classList.toggle('is-active', Boolean(s.ui.stage));
    stageIconWrap.replaceChildren(icon(s.ui.stage ? 'minimize' : 'expand', { size: 18 }));

    nextBtn.disabled = upCount === 0 && !track;
    prevBtn.disabled = !track && s.queue.history.length === 0;

    if (!scrubbing && clock) {
      paintProgress(clock.now(), getDuration());
    }
    ensureLoop();
  }

  const offJump = clock?.onJump?.((pos) => {
    if (!scrubbing) paintProgress(pos, getDuration());
  });

  const unsubs = [
    store.subscribe((s) => s.player, renderState, { immediate: true }),
    store.subscribe((s) => s.queue, renderState),
    store.subscribe((s) => s.lyrics, renderState),
    store.subscribe((s) => s.ui.panel, renderState),
    store.subscribe((s) => s.ui.stage, renderState),
    store.subscribe((s) => s.ui.idle, ensureLoop),
    store.subscribe((s) => s.prefs.singerNames, renderState),
  ];

  return {
    destroy() {
      cancelAnimationFrame(rafId);
      offJump?.();
      unsubs.forEach((u) => u());
      mount.replaceChildren();
    },
  };
}
