// Full-screen cinematic "Next up" interstitial card (#interstitial).
import { el, artistLine, clamp } from '../core/util.js';
import { t } from '../core/i18n.js';
import { icon } from './icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_R = 46;
const RING_CIRC = 2 * Math.PI * RING_R;

/**
 * @param {{ mount: HTMLElement, store: any, actions: any }} opts
 */
export function createInterstitial({ mount, store, actions }) {
  if (!mount) return { destroy() {} };

  let rafId = null;
  let hideTimer = null;
  let activeKey = null;
  let totalMs = 6000;

  function buildRingSvg() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'interstitial-ring');
    svg.setAttribute('aria-hidden', 'true');

    const track = document.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'interstitial-ring-track');
    track.setAttribute('cx', '50');
    track.setAttribute('cy', '50');
    track.setAttribute('r', String(RING_R));

    const prog = document.createElementNS(SVG_NS, 'circle');
    prog.setAttribute('class', 'interstitial-ring-progress');
    prog.setAttribute('cx', '50');
    prog.setAttribute('cy', '50');
    prog.setAttribute('r', String(RING_R));
    prog.setAttribute('stroke-dasharray', String(RING_CIRC));
    prog.setAttribute('stroke-dashoffset', '0');

    svg.append(track, prog);
    return { svg, prog };
  }

  const { svg: ringSvg, prog: ringProgress } = buildRingSvg();
  const coverImg = el('img.interstitial-cover', { alt: '' });
  const countdownEl = el('div.interstitial-countdown.tabular-nums', '6');
  const singerEl = el('h2.interstitial-singer');
  const titleEl = el('div.interstitial-title');
  const artistEl = el('div.interstitial-artist');

  const startBtn = el(
    'button.btn.btn-primary.btn-lg',
    {
      type: 'button',
      onclick: () => actions.startInterstitialNow?.(),
    },
    icon('play', { size: 19 }),
    t('interstitial.startNow')
  );

  const skipBtn = el(
    'button.btn.btn-veil.btn-lg',
    {
      type: 'button',
      onclick: () => actions.skipInterstitial?.(),
    },
    icon('next', { size: 18 }),
    t('interstitial.skip')
  );

  const card = el(
    'div.interstitial-card',
    { role: 'dialog', 'aria-modal': 'true', 'aria-label': t('common.upNext') },
    el('div.interstitial-eyebrow', t('interstitial.eyebrow')),
    el('div.interstitial-visual', coverImg, ringSvg, countdownEl),
    singerEl,
    el('div.interstitial-song', titleEl, artistEl),
    el('div.interstitial-actions', startBtn, skipBtn)
  );

  mount.replaceChildren(card);

  function tick() {
    rafId = null;
    const inter = store.get().ui.interstitial;
    if (!inter) return;

    const remaining = Math.max(0, inter.endsAt - Date.now());
    const frac = clamp(remaining / Math.max(1000, totalMs), 0, 1);
    ringProgress.setAttribute('stroke-dashoffset', String(RING_CIRC * (1 - frac)));
    countdownEl.textContent = String(Math.max(1, Math.ceil(remaining / 1000)));

    if (remaining > 0) {
      rafId = requestAnimationFrame(tick);
    } else {
      countdownEl.textContent = '0';
      ringProgress.setAttribute('stroke-dashoffset', String(RING_CIRC));
    }
  }

  function render(inter) {
    cancelAnimationFrame(rafId);
    rafId = null;
    clearTimeout(hideTimer);

    if (!inter || !inter.entry) {
      activeKey = null;
      mount.classList.remove('is-visible');
      hideTimer = setTimeout(() => {
        if (!store.get().ui.interstitial) mount.hidden = true;
      }, 420);
      return;
    }

    const { entry, endsAt } = inter;
    const key = `${entry.qid}:${endsAt}`;
    if (key !== activeKey) {
      activeKey = key;
      const prefMs = (store.get().prefs.interstitialSec || 6) * 1000;
      totalMs = Math.max(1000, endsAt - Date.now(), prefMs);
    }

    const track = entry.track;
    const art = track.art || track.artSmall || '';
    if (art) {
      coverImg.src = art;
      coverImg.hidden = false;
    } else {
      coverImg.hidden = true;
    }

    singerEl.textContent = entry.singer ? t('interstitial.yourTurn', { name: entry.singer }) : t('common.upNext');
    titleEl.textContent = track.title || t('common.untitled');
    artistEl.textContent = artistLine(track);

    mount.hidden = false;
    requestAnimationFrame(() => {
      mount.classList.add('is-visible');
      tick();
    });
  }

  const unsub = store.subscribe((s) => s.ui.interstitial, render, { immediate: true });

  return {
    destroy() {
      cancelAnimationFrame(rafId);
      clearTimeout(hideTimer);
      unsub();
      mount.replaceChildren();
    },
  };
}
