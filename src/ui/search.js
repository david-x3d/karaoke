// Full-screen command-palette search overlay (#search-overlay).
import { el, debounce, formatTime, artistLine, prefersReducedMotion } from '../core/util.js';
import { local } from '../core/persist.js';
import { syncLabel } from '../lyrics/model.js';
import { t } from '../core/i18n.js';
import { icon } from './icons.js';

const RECENT_SEARCHES_KEY = 'recent-searches.v1';
const RECENT_SINGERS_KEY = 'recent-singers.v1';
const TRY_CHIPS = [
  'Y.M.C.A.',
  'Bohemian Rhapsody',
  'Dancing Queen',
  'Mr. Brightside',
  'Shallow',
  'I Want It That Way',
];

function flyCoverToQueue(sourceImg, reduceMotion) {
  if (!sourceImg || reduceMotion || prefersReducedMotion()) return;
  const target = document.querySelector('[data-queue-target]');
  if (!target) return;

  const from = sourceImg.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  if (!from.width || !to.width) return;

  const clone = document.createElement('img');
  clone.src = sourceImg.src;
  clone.className = 'fly-cover';
  clone.style.left = `${from.left}px`;
  clone.style.top = `${from.top}px`;
  clone.style.width = `${from.width}px`;
  clone.style.height = `${from.height}px`;
  document.body.append(clone);

  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const midX = dx * 0.45;
  const midY = Math.min(dy * 0.35, -60);

  const anim = clone.animate(
    [
      { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
      { transform: `translate3d(${midX}px, ${midY}px, 0) scale(0.82)`, opacity: 0.96, offset: 0.48 },
      { transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.28)`, opacity: 0.15 },
    ],
    {
      duration: 540,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards',
    }
  );

  anim.onfinish = () => clone.remove();
  anim.oncancel = () => clone.remove();
}

/**
 * @param {{ mount: HTMLElement, store: any, actions: any }} opts
 */
export function createSearch({ mount, store, actions }) {
  if (!mount) return { open() {}, close() {}, isOpen: () => false, destroy() {} };

  let openState = false;
  let query = '';
  let singer = '';
  let results = [];
  let selectedIndex = 0;
  let status = 'idle'; // 'idle' | 'loading' | 'results' | 'empty' | 'error'
  let errorMessage = '';
  let abortCtrl = null;
  let searchSeq = 0;
  /** @type {Map<string, string|null>} */
  const probeCache = new Map();

  let recentSearches = local.get(RECENT_SEARCHES_KEY, []);
  if (!Array.isArray(recentSearches)) recentSearches = [];
  let recentSingers = local.get(RECENT_SINGERS_KEY, []);
  if (!Array.isArray(recentSingers)) recentSingers = [];

  /* ---- Persistent Overlay DOM ------------------------------------------- */
  const searchInput = el('input.search-input', {
    type: 'search',
    placeholder: t('common.searchPlaceholder'),
    autocomplete: 'off',
    autocorrect: 'off',
    spellcheck: false,
    'aria-label': t('common.searchSongs'),
  });

  const clearBtn = el(
    'button.btn.btn-ghost.btn-sm',
    {
      type: 'button',
      'aria-label': t('search.clearAria'),
      hidden: true,
      onclick: () => {
        searchInput.value = '';
        handleQueryChange('');
        searchInput.focus();
      },
    },
    t('common.clear')
  );

  const closeBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      'aria-label': t('search.closeAria'),
      onclick: () => close(),
    },
    icon('x', { size: 20 })
  );

  const singerInput = el('input.search-singer-input', {
    type: 'text',
    placeholder: t('search.singerPlaceholder'),
    maxLength: 32,
    'aria-label': t('search.singerAria'),
    oninput: (e) => {
      singer = e.target.value;
      renderSingerChips();
    },
    onkeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        searchInput.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    },
  });

  const singerChipsWrap = el('div.search-singer-chips');

  const singerBar = el(
    'div.search-singer-bar',
    el('span.search-singer-label', icon('mic', { size: 14 }), t('common.singNamed')),
    singerInput,
    singerChipsWrap
  );

  const bodyEl = el('div.search-body', { role: 'listbox', 'aria-label': t('search.results') });

  const localFileInput = el('input', {
    type: 'file',
    accept: 'audio/*',
    multiple: true,
    hidden: true,
    onchange: () => {
      const files = Array.from(localFileInput.files || []);
      if (files.length) {
        actions.addLocalFiles?.(files);
        close();
      }
      localFileInput.value = '';
    },
  });

  const footerEl = el(
    'div.search-footer',
    el(
      'div.search-hints',
      el('span.search-hint', el('kbd.kbd', '↑↓'), t('search.hintSelect')),
      el('span.search-hint', el('kbd.kbd', '↵'), t('search.queue')),
      el('span.search-hint', el('kbd.kbd', '⇧↵'), t('search.playNext')),
      el('span.search-hint', el('kbd.kbd', '⌘↵'), t('search.singNow'))
    ),
    el(
      'button.btn.btn-ghost.btn-sm',
      {
        type: 'button',
        onclick: () => localFileInput.click(),
      },
      icon('upload', { size: 15 }),
      t('common.playOwnAudio')
    ),
    localFileInput
  );

  const shellEl = el(
    'div.search-shell',
    {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('common.searchSongs'),
      onclick: (e) => e.stopPropagation(),
    },
    el(
      'div.search-header',
      el('span.search-header-icon', icon('search', { size: 22 })),
      searchInput,
      clearBtn,
      closeBtn
    ),
    singerBar,
    bodyEl,
    footerEl
  );

  mount.replaceChildren(shellEl);
  mount.addEventListener('click', () => close());

  /* ---- Helpers ---------------------------------------------------------- */
  function saveRecentSearch(q) {
    const clean = q.trim();
    if (clean.length < 2) return;
    recentSearches = [clean, ...recentSearches.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 6);
    local.set(RECENT_SEARCHES_KEY, recentSearches);
  }

  function saveRecentSinger(name) {
    const clean = name.trim();
    if (!clean) return;
    recentSingers = [clean, ...recentSingers.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 5);
    local.set(RECENT_SINGERS_KEY, recentSingers);
    renderSingerChips();
  }

  function renderSingerChips() {
    const q = store.get().queue;
    const fromQueue = [q.current?.singer, ...q.upcoming.map((e) => e.singer)].filter(Boolean);
    const merged = [];
    for (const n of [...recentSingers, ...fromQueue]) {
      if (n && !merged.some((x) => x.toLowerCase() === n.toLowerCase())) merged.push(n);
      if (merged.length >= 5) break;
    }
    singerChipsWrap.replaceChildren(
      ...merged.map((name) =>
        el(
          'button.singer-pill',
          {
            type: 'button',
            class: singer.trim().toLowerCase() === name.toLowerCase() ? 'is-active' : '',
            onclick: () => {
              singer = singer.trim().toLowerCase() === name.toLowerCase() ? '' : name;
              singerInput.value = singer;
              renderSingerChips();
            },
          },
          name
        )
      )
    );
  }

  function syncSingerBarVisibility() {
    const show = store.get().prefs.singerNames !== false;
    singerBar.hidden = !show;
    if (show) renderSingerChips();
  }

  function addTrack(track, mode, rowEl, triggerBtn) {
    const activeSinger = store.get().prefs.singerNames !== false ? singer.trim() : '';
    if (activeSinger) saveRecentSinger(activeSinger);
    saveRecentSearch(query);

    const hadTrack = Boolean(store.get().queue.current || store.get().player.track);
    const artImg = rowEl?.querySelector('.search-row-art');

    actions.addToQueue?.(track, { mode, singer: activeSinger });

    if (mode === 'now' || !hadTrack) {
      close();
      return;
    }

    // Visual confirmation + flying cover micro-interaction
    flyCoverToQueue(artImg, Boolean(store.get().prefs.reduceMotion));
    if (triggerBtn) {
      triggerBtn.classList.add('is-added');
      const prevNodes = [...triggerBtn.childNodes];
      triggerBtn.replaceChildren(icon('check', { size: 15 }), el('span.search-row-btn-label', t(mode === 'next' ? 'search.addedNext' : 'search.added')));
      setTimeout(() => {
        triggerBtn.classList.remove('is-added');
        triggerBtn.replaceChildren(...prevNodes);
      }, 1100);
    }
  }

  function makeSyncChip(level) {
    const label = syncLabel(level);
    if (!label) return null;
    return el(
      `span.sync-chip.sync-chip--${level}`,
      level === 'syllable' ? icon('sparkles', { size: 11 }) : null,
      label
    );
  }

  function renderBody() {
    if (status === 'idle') {
      const blocks = [];
      if (recentSearches.length > 0) {
        blocks.push(
          el(
            'div.search-section-head',
            el('span', t('search.recent')),
            el(
              'button.btn-ghost.btn-sm',
              {
                type: 'button',
                style: { minHeight: '28px', padding: '0 8px' },
                onclick: () => {
                  recentSearches = [];
                  local.remove(RECENT_SEARCHES_KEY);
                  renderBody();
                },
              },
              t('common.clear')
            )
          ),
          el(
            'div.search-chip-grid',
            ...recentSearches.map((term) =>
              el(
                'button.chip',
                {
                  type: 'button',
                  onclick: () => {
                    searchInput.value = term;
                    handleQueryChange(term, true);
                    searchInput.focus();
                  },
                },
                icon('search', { size: 14 }),
                term
              )
            )
          )
        );
      }

      blocks.push(
        el('div.search-section-head', el('span', t('search.partyHits'))),
        el(
          'div.search-chip-grid',
          ...TRY_CHIPS.map((term) =>
            el(
              'button.chip',
              {
                type: 'button',
                onclick: () => {
                  searchInput.value = term;
                  handleQueryChange(term, true);
                  searchInput.focus();
                },
              },
              term
            )
          )
        )
      );

      if (store.get().auth.status !== 'connected') {
        blocks.push(
          el(
            'div.search-empty',
            { style: { paddingTop: '20px', paddingBottom: '20px' } },
            el('p', { style: { fontSize: 'var(--fs-sm)', color: 'var(--ink-3)' } }, t('search.connectPitch')),
            el(
              'button.btn.btn-veil.btn-sm',
              {
                type: 'button',
                onclick: () => {
                  close();
                  actions.openSetup?.();
                },
              },
              icon('spotify', { size: 16 }),
              t('common.connectSpotify')
            )
          )
        );
      }

      bodyEl.replaceChildren(...blocks);
      return;
    }

    if (status === 'loading') {
      const skels = Array.from({ length: 6 }, () =>
        el(
          'div.search-skeleton',
          el('div.skel-box', { style: { width: '48px', height: '48px' } }),
          el(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            el('div.skel-box', { style: { width: '46%', height: '15px' } }),
            el('div.skel-box', { style: { width: '32%', height: '12px' } })
          ),
          el('div.skel-box', { style: { width: '36px', height: '13px' } })
        )
      );
      bodyEl.replaceChildren(...skels);
      return;
    }

    if (status === 'error') {
      const isAuthErr = store.get().auth.status !== 'connected' || /spotify|auth|token/i.test(errorMessage);
      bodyEl.replaceChildren(
        el(
          'div.search-empty',
          el('div.search-empty-title', t(isAuthErr ? 'search.connectTitle' : 'search.paused')),
          el('p', errorMessage || t('search.genericError')),
          el(
            'div.hero-cta-row',
            isAuthErr
              ? el(
                  'button.btn.btn-primary',
                  {
                    type: 'button',
                    onclick: () => {
                      close();
                      actions.openSetup?.();
                    },
                  },
                  icon('spotify', { size: 18 }),
                  t('common.connectSpotify')
                )
              : el(
                  'button.btn.btn-primary',
                  { type: 'button', onclick: () => runSearch(query) },
                  t('search.retry')
                ),
            el(
              'button.btn.btn-ghost',
              { type: 'button', onclick: () => localFileInput.click() },
              icon('upload', { size: 16 }),
              t('search.playOwnFile')
            )
          )
        )
      );
      return;
    }

    if (status === 'empty') {
      bodyEl.replaceChildren(
        el(
          'div.search-empty',
          el('div.search-empty-title', t('search.noResults')),
          el('p', t('search.noResultsFor', { query: query.trim() })),
          el(
            'button.btn.btn-ghost',
            { type: 'button', onclick: () => localFileInput.click() },
            icon('upload', { size: 16 }),
            t('search.playOwnInstead')
          )
        )
      );
      return;
    }

    // Results list
    const list = el('div.search-results');
    const seqAtRender = searchSeq;

    results.forEach((track, idx) => {
      const badgeSlot = el('span', { style: { display: 'inline-flex' } });
      const cachedLevel = probeCache.get(track.key);
      if (cachedLevel) {
        const chip = makeSyncChip(cachedLevel);
        if (chip) badgeSlot.replaceChildren(chip);
      } else if (actions.probeLyrics && !probeCache.has(track.key)) {
        Promise.resolve()
          .then(() => actions.probeLyrics(track))
          .then((level) => {
            probeCache.set(track.key, level || null);
            if (seqAtRender !== searchSeq || !openState) return;
            const chip = makeSyncChip(level);
            if (chip) badgeSlot.replaceChildren(chip);
          })
          .catch(() => {
            probeCache.set(track.key, null);
          });
      }

      const artSrc = track.artSmall || track.art || '';
      const artNode = artSrc
        ? el('img.search-row-art', { src: artSrc, alt: '', loading: 'lazy' })
        : el('div.search-row-art', { style: { display: 'grid', placeItems: 'center', color: 'var(--ink-3)' } }, icon('music', { size: 20 }));

      const playNextBtn = el(
        'button.search-row-btn',
        {
          type: 'button',
          title: t('search.playNextTitle'),
          onclick: (e) => {
            e.stopPropagation();
            addTrack(track, 'next', row, playNextBtn);
          },
        },
        icon('play-next', { size: 14 }),
        el('span.search-row-btn-label', t('search.playNext'))
      );

      const singNowBtn = el(
        'button.search-row-btn.search-row-btn--singnow',
        {
          type: 'button',
          title: t('search.singNowTitle'),
          onclick: (e) => {
            e.stopPropagation();
            addTrack(track, 'now', row, singNowBtn);
          },
        },
        icon('play', { size: 13 }),
        el('span.search-row-btn-label', t('search.singNow'))
      );

      const addBtn = el(
        'button.search-row-btn.search-row-btn--primary',
        {
          type: 'button',
          title: t('search.queueTitle'),
          onclick: (e) => {
            e.stopPropagation();
            addTrack(track, 'end', row, addBtn);
          },
        },
        icon('plus', { size: 14 }),
        el('span.search-row-btn-label', t('search.queue'))
      );

      const subtitle = [artistLine(track), track.album].filter(Boolean).join(' · ');

      const row = el(
        'div.search-row',
        {
          role: 'option',
          'aria-selected': String(idx === selectedIndex),
          class: idx === selectedIndex ? 'is-selected' : '',
          dataset: { idx: String(idx) },
          onpointerenter: () => setSelection(idx, false),
          onclick: () => addTrack(track, 'end', row, addBtn),
        },
        artNode,
        el(
          'div.search-row-info',
          el(
            'div.search-row-title-line',
            el('span.search-row-title', track.title),
            track.explicit ? el('span.explicit-mark', { title: t('search.explicit') }, 'E') : null,
            badgeSlot
          ),
          el('div.search-row-sub', subtitle)
        ),
        el(
          'div.search-row-right',
          el('span.search-row-dur.tabular-nums', formatTime(track.durationMs)),
          el('div.search-row-actions', playNextBtn, singNowBtn, addBtn)
        )
      );

      list.append(row);
    });

    bodyEl.replaceChildren(list);
  }

  function setSelection(idx, scroll = true) {
    if (!results.length) return;
    selectedIndex = ((idx % results.length) + results.length) % results.length;
    const rows = bodyEl.querySelectorAll('.search-row');
    rows.forEach((r, i) => {
      const sel = i === selectedIndex;
      r.classList.toggle('is-selected', sel);
      r.setAttribute('aria-selected', String(sel));
      if (sel && scroll) r.scrollIntoView({ block: 'nearest' });
    });
  }

  async function runSearch(q) {
    abortCtrl?.abort();
    const trimmed = q.trim();
    if (!trimmed) {
      status = 'idle';
      results = [];
      renderBody();
      return;
    }

    const mySeq = ++searchSeq;
    abortCtrl = new AbortController();
    status = 'loading';
    renderBody();

    try {
      const tracks = await actions.searchTracks?.(trimmed, { signal: abortCtrl.signal });
      if (mySeq !== searchSeq || abortCtrl.signal.aborted) return;
      results = Array.isArray(tracks) ? tracks : [];
      selectedIndex = 0;
      status = results.length ? 'results' : 'empty';
      renderBody();
    } catch (err) {
      if (err?.name === 'AbortError' || mySeq !== searchSeq) return;
      status = 'error';
      // TypeError = fetch failed; its message is the browser's English text.
      errorMessage = err instanceof TypeError
        ? t('search.offline')
        : err?.message || t('search.failed');
      renderBody();
    }
  }

  const debouncedSearch = debounce((q) => runSearch(q), 220);

  function handleQueryChange(val, immediate = false) {
    query = val;
    clearBtn.hidden = !val.length;
    if (!val.trim()) {
      debouncedSearch.cancel();
      abortCtrl?.abort();
      status = 'idle';
      results = [];
      renderBody();
      return;
    }
    if (immediate) {
      debouncedSearch.cancel();
      runSearch(val);
    } else {
      debouncedSearch(val);
    }
  }

  searchInput.addEventListener('input', (e) => handleQueryChange(e.target.value));

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault();
      setSelection(selectedIndex + 1, true);
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault();
      setSelection(selectedIndex - 1, true);
    } else if (e.key === 'Enter' && results.length) {
      e.preventDefault();
      const track = results[selectedIndex];
      const rowEl = bodyEl.querySelector(`.search-row[data-idx="${selectedIndex}"]`);
      const mode = (e.metaKey || e.ctrlKey) ? 'now' : e.shiftKey ? 'next' : 'end';
      const btn = rowEl?.querySelector('.search-row-btn--primary');
      addTrack(track, mode, rowEl, btn);
    }
  });

  /* ---- Open / Close ----------------------------------------------------- */
  let closeTimer = null;

  function showOverlay(initialQuery) {
    clearTimeout(closeTimer);
    openState = true;
    mount.hidden = false;
    syncSingerBarVisibility();
    singerInput.value = singer;

    if (typeof initialQuery === 'string') {
      searchInput.value = initialQuery;
      handleQueryChange(initialQuery, Boolean(initialQuery.trim()));
    } else if (!query.trim()) {
      renderBody();
    }

    requestAnimationFrame(() => {
      mount.classList.add('is-open');
      searchInput.focus();
      searchInput.select();
    });
  }

  function hideOverlay() {
    if (!openState && mount.hidden) return;
    openState = false;
    abortCtrl?.abort();
    debouncedSearch.cancel();
    mount.classList.remove('is-open');
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      if (!openState) mount.hidden = true;
    }, 260);
  }

  function open(initialQuery) {
    if (store.get().ui.panel !== 'search') {
      store.update('ui', { panel: 'search' });
    }
    showOverlay(initialQuery);
  }

  function close() {
    hideOverlay();
    if (store.get().ui.panel === 'search') {
      store.update('ui', { panel: null });
    }
  }

  const unsubs = [
    store.subscribe((s) => s.ui.panel, (panel) => {
      if (panel === 'search' && !openState) showOverlay();
      else if (panel !== 'search' && openState) hideOverlay();
    }),
    store.subscribe((s) => s.prefs.singerNames, syncSingerBarVisibility),
    store.subscribe((s) => s.auth.status, () => {
      if (openState && (status === 'idle' || status === 'error')) renderBody();
    }),
  ];

  return {
    open,
    close,
    isOpen: () => openState,
    destroy() {
      clearTimeout(closeTimer);
      abortCtrl?.abort();
      debouncedSearch.cancel();
      unsubs.forEach((u) => u());
      mount.replaceChildren();
    },
  };
}
