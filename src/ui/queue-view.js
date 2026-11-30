// Queue drawer (#queue-panel): Now singing, drag-to-reorder Up Next (pointer
// events + FLIP animation + Alt+Arrow keyboard reorder), and collapsible History.
import { el, artistLine, prefersReducedMotion } from '../core/util.js';
import { bus as defaultBus } from '../core/bus.js';
import { t } from '../core/i18n.js';
import { icon } from './icons.js';

/**
 * @param {{ mount: HTMLElement, store: any, actions: any, bus?: any }} opts
 */
export function createQueueView({ mount, store, actions, bus = defaultBus }) {
  if (!mount) return { open() {}, close() {}, toggle() {}, isOpen: () => false, destroy() {} };

  let openState = false;
  let historyExpanded = false;
  let editingSingerQid = null;
  let isDragging = false;

  // Backdrop scrim for closing drawer when clicking outside
  const backdrop = el('div.drawer-backdrop', {
    'aria-hidden': 'true',
    onclick: () => close(),
  });
  mount.parentElement?.insertBefore(backdrop, mount);

  const countEl = el('span.queue-count.tabular-nums');
  const shuffleBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      title: t('queue.shuffle'),
      'aria-label': t('queue.shuffleAria'),
      onclick: () => actions.shuffle?.(),
    },
    icon('shuffle', { size: 17 })
  );
  const clearBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      title: t('queue.clear'),
      'aria-label': t('queue.clearAria'),
      onclick: () => actions.clearUpcoming?.(),
    },
    icon('trash', { size: 17 })
  );
  const closeBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      title: t('queue.closeTitle'),
      'aria-label': t('queue.close'),
      onclick: () => close(),
    },
    icon('x', { size: 19 })
  );

  const scrollEl = el('div.queue-scroll');

  mount.setAttribute('aria-label', t('queue.title'));
  mount.replaceChildren(
    el(
      'div.queue-header',
      el(
        'div.queue-heading-wrap',
        el('h2.queue-heading', t('queue.title')),
        countEl
      ),
      el('div.queue-header-actions', shuffleBtn, clearBtn, closeBtn)
    ),
    scrollEl
  );

  /* ---- Inline Singer Editor --------------------------------------------- */
  function makeSingerControl(entry) {
    if (store.get().prefs.singerNames === false) return null;

    if (editingSingerQid === entry.qid) {
      const inp = el('input.singer-inline-input', {
        type: 'text',
        value: entry.singer || '',
        placeholder: t('queue.namePlaceholder'),
        maxLength: 32,
        'aria-label': t('queue.editName'),
        onclick: (e) => e.stopPropagation(),
      });

      let saved = false;
      const commit = (cancel = false) => {
        if (saved) return;
        saved = true;
        editingSingerQid = null;
        if (!cancel) {
          const val = inp.value.trim();
          if (val !== (entry.singer || '')) actions.setSinger?.(entry.qid, val);
          else render();
        } else {
          render();
        }
      };

      inp.addEventListener('blur', () => commit(false));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(false);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          commit(true);
        }
      });

      requestAnimationFrame(() => {
        inp.focus();
        inp.select();
      });
      return inp;
    }

    const hasSinger = Boolean(entry.singer);
    return el(
      'button.singer-edit-btn',
      {
        type: 'button',
        class: hasSinger ? 'has-singer' : '',
        title: hasSinger ? t('queue.singerTitle', { name: entry.singer }) : t('queue.addName'),
        onclick: (e) => {
          e.stopPropagation();
          editingSingerQid = entry.qid;
          render();
        },
      },
      icon('mic', { size: 11 }),
      hasSinger ? entry.singer : t('common.singNamed')
    );
  }

  /* ---- Pointer Drag-to-Reorder + FLIP Animation ------------------------- */
  function attachDrag(gripEl, rowEl, listEl, qid, initialIdx) {
    gripEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();

      const rows = () => Array.from(listEl.querySelectorAll('.queue-item'));
      if (rows().length < 2) return;

      isDragging = true;
      gripEl.setPointerCapture(e.pointerId);

      let startY = e.clientY;
      let currentIdx = initialIdx;
      const reduceMotion = Boolean(store.get().prefs.reduceMotion) || prefersReducedMotion();

      rowEl.classList.add('is-dragging');

      const animateFlip = (prevRects, movedNode) => {
        if (reduceMotion) return;
        for (const r of rows()) {
          if (r === movedNode) continue;
          const prev = prevRects.get(r);
          if (!prev) continue;
          const next = r.getBoundingClientRect();
          const dy = prev.top - next.top;
          if (Math.abs(dy) < 0.5) continue;
          r.style.transition = 'none';
          r.style.transform = `translate3d(0, ${dy}px, 0)`;
          void r.offsetHeight;
          r.style.transition = 'transform 260ms var(--ease-spring)';
          r.style.transform = '';
        }
      };

      const onMove = (ev) => {
        const dy = ev.clientY - startY;
        rowEl.style.transform = `translate3d(0, ${dy}px, 0) scale(1.015)`;

        const items = rows();
        const myIndex = items.indexOf(rowEl);
        const myRect = rowEl.getBoundingClientRect();
        const myMid = myRect.top + myRect.height / 2;

        // Check swap with previous sibling
        if (myIndex > 0) {
          const prevEl = items[myIndex - 1];
          const prevRect = prevEl.getBoundingClientRect();
          if (myMid < prevRect.top + prevRect.height / 2) {
            const rectMap = new Map(items.map((r) => [r, r.getBoundingClientRect()]));
            const beforeTop = rowEl.getBoundingClientRect().top;
            listEl.insertBefore(rowEl, prevEl);
            const afterTop = rowEl.getBoundingClientRect().top;
            startY += afterTop - beforeTop;
            currentIdx = myIndex - 1;
            rowEl.style.transform = `translate3d(0, ${ev.clientY - startY}px, 0) scale(1.015)`;
            animateFlip(rectMap, rowEl);
            return;
          }
        }

        // Check swap with next sibling
        if (myIndex < items.length - 1) {
          const nextEl = items[myIndex + 1];
          const nextRect = nextEl.getBoundingClientRect();
          if (myMid > nextRect.top + nextRect.height / 2) {
            const rectMap = new Map(items.map((r) => [r, r.getBoundingClientRect()]));
            const beforeTop = rowEl.getBoundingClientRect().top;
            listEl.insertBefore(nextEl, rowEl);
            const afterTop = rowEl.getBoundingClientRect().top;
            startY += afterTop - beforeTop;
            currentIdx = myIndex + 1;
            rowEl.style.transform = `translate3d(0, ${ev.clientY - startY}px, 0) scale(1.015)`;
            animateFlip(rectMap, rowEl);
          }
        }
      };

      const finish = () => {
        gripEl.removeEventListener('pointermove', onMove);
        gripEl.removeEventListener('pointerup', finish);
        gripEl.removeEventListener('pointercancel', finish);
        rowEl.classList.remove('is-dragging');
        rowEl.style.transform = '';
        isDragging = false;
        if (currentIdx !== initialIdx) {
          actions.move?.(qid, currentIdx);
        } else {
          render();
        }
      };

      gripEl.addEventListener('pointermove', onMove);
      gripEl.addEventListener('pointerup', finish);
      gripEl.addEventListener('pointercancel', finish);
    });
  }

  /* ---- Remove with Undo Toast ------------------------------------------- */
  function removeWithUndo(entry, prevIndex) {
    actions.remove?.(entry.qid);
    bus.emit('toast', {
      message: t('main.removed', { title: entry.track.title }),
      kind: 'info',
      action: {
        label: t('common.undo'),
        run: () => {
          const restored = actions.addToQueue?.(entry.track, { mode: 'end', singer: entry.singer });
          const newQid = restored?.qid || store.get().queue.upcoming.at(-1)?.qid;
          if (newQid && prevIndex >= 0) {
            actions.move?.(newQid, prevIndex);
          }
        },
      },
    });
  }

  /* ---- Render ----------------------------------------------------------- */
  function render(focusQid = null) {
    if (isDragging) return;
    const s = store.get();
    const { current, upcoming, history } = s.queue;
    const isPlaying = s.player.status === 'playing';

    countEl.textContent = upcoming.length ? t('queue.count', { n: upcoming.length }) : '';
    shuffleBtn.disabled = upcoming.length < 2;
    clearBtn.disabled = upcoming.length === 0;

    const sections = [];

    // 1. Now Singing
    if (current) {
      const art = current.track.artSmall || current.track.art || '';
      const coverWrap = el(
        'div.queue-cover-wrap',
        art
          ? el('img.queue-cover', { src: art, alt: '' })
          : el('div.queue-cover', { style: { display: 'grid', placeItems: 'center', color: 'var(--ink-3)' } }, icon('music', { size: 20 })),
        isPlaying ? el('div.eq-bars', { 'aria-hidden': 'true' }, el('span'), el('span'), el('span')) : null
      );

      sections.push(
        el(
          'section',
          el('div.queue-section-label', el('span', t('shell.nowSinging'))),
          el(
            'div.queue-now-card',
            coverWrap,
            el(
              'div.queue-item-body',
              el('div.truncate', { style: { fontWeight: '600', fontSize: 'var(--fs-md)' } }, current.track.title),
              el(
                'div.queue-item-sub',
                el('span.queue-item-artist', artistLine(current.track)),
                makeSingerControl(current)
              )
            )
          )
        )
      );
    }

    // 2. Up Next
    const upNextSection = el('section');
    upNextSection.append(
      el(
        'div.queue-section-label',
        el('span', upcoming.length ? t('queue.upNextCount', { n: upcoming.length }) : t('common.upNext')),
        upcoming.length > 1
          ? el('span', { style: { fontWeight: '400', textTransform: 'none', letterSpacing: '0' } }, t('queue.reorderHint'))
          : null
      )
    );

    if (upcoming.length === 0) {
      upNextSection.append(
        el(
          'div.queue-empty',
          el('div.queue-empty-title', t('queue.emptyTitle')),
          el('p', { style: { fontSize: 'var(--fs-sm)' } }, t('queue.emptySub')),
          el(
            'button.btn.btn-primary.btn-sm',
            {
              type: 'button',
              onclick: () => actions.openSearch?.(),
            },
            icon('search', { size: 15 }),
            t('common.searchSongs')
          )
        )
      );
    } else {
      const listEl = el('div.queue-list', { role: 'list' });

      upcoming.forEach((entry, idx) => {
        const gripBtn = el(
          'button.queue-grip',
          {
            type: 'button',
            tabIndex: -1,
            'aria-label': t('queue.dragAria', { title: entry.track.title }),
            title: t('queue.dragTitle'),
          },
          icon('grip', { size: 16 })
        );

        const art = entry.track.artSmall || entry.track.art || '';
        const artNode = art
          ? el('img.queue-item-art', {
              src: art,
              alt: '',
              loading: 'lazy',
              onclick: () => actions.jumpTo?.(entry.qid),
            })
          : el(
              'div.queue-item-art',
              {
                style: { display: 'grid', placeItems: 'center', color: 'var(--ink-3)' },
                onclick: () => actions.jumpTo?.(entry.qid),
              },
              icon('music', { size: 18 })
            );

        const titleBtn = el(
          'button.queue-item-title-btn',
          {
            type: 'button',
            title: t('queue.jumpTo', { title: entry.track.title }),
            onclick: () => actions.jumpTo?.(entry.qid),
          },
          entry.track.title
        );

        const playNextBtn = idx > 0
          ? el(
              'button.btn-icon',
              {
                type: 'button',
                title: t('queue.moveTop'),
                'aria-label': t('queue.playNextAria', { title: entry.track.title }),
                onclick: (e) => {
                  e.stopPropagation();
                  actions.playNext?.(entry.qid);
                },
              },
              icon('play-next', { size: 15 })
            )
          : null;

        const removeBtn = el(
          'button.btn-icon',
          {
            type: 'button',
            title: t('queue.removeTitle'),
            'aria-label': t('queue.removeAria', { title: entry.track.title }),
            onclick: (e) => {
              e.stopPropagation();
              removeWithUndo(entry, idx);
            },
          },
          icon('x', { size: 15 })
        );

        const rowEl = el(
          'div.queue-item',
          {
            role: 'listitem',
            tabIndex: 0,
            dataset: { qid: entry.qid },
            onkeydown: (e) => {
              if (e.altKey && e.key === 'ArrowUp' && idx > 0) {
                e.preventDefault();
                actions.move?.(entry.qid, idx - 1);
                requestAnimationFrame(() => {
                  mount.querySelector(`.queue-item[data-qid="${entry.qid}"]`)?.focus();
                });
              } else if (e.altKey && e.key === 'ArrowDown' && idx < upcoming.length - 1) {
                e.preventDefault();
                actions.move?.(entry.qid, idx + 1);
                requestAnimationFrame(() => {
                  mount.querySelector(`.queue-item[data-qid="${entry.qid}"]`)?.focus();
                });
              } else if (e.key === 'Delete' || e.key === 'Backspace') {
                if (e.target === rowEl) {
                  e.preventDefault();
                  removeWithUndo(entry, idx);
                }
              }
            },
          },
          gripBtn,
          artNode,
          el(
            'div.queue-item-body',
            titleBtn,
            el(
              'div.queue-item-sub',
              el('span.queue-item-artist', artistLine(entry.track)),
              makeSingerControl(entry)
            )
          ),
          el('div.queue-item-actions', playNextBtn, removeBtn)
        );

        attachDrag(gripBtn, rowEl, listEl, entry.qid, idx);
        listEl.append(rowEl);
      });

      upNextSection.append(listEl);
    }

    sections.push(upNextSection);

    // 3. History (collapsed by default)
    if (history.length > 0) {
      const toggleBtn = el(
        'button.history-toggle',
        {
          type: 'button',
          'aria-expanded': String(historyExpanded),
          onclick: () => {
            historyExpanded = !historyExpanded;
            render();
          },
        },
        el('span', t('queue.history', { n: history.length })),
        el('span.history-toggle-chevron', icon('chevron-right', { size: 15 }))
      );

      const historySection = el('section', toggleBtn);
      if (historyExpanded) {
        const histList = el(
          'div.queue-list',
          { style: { marginTop: '6px' } },
          ...history.map((entry) => {
            const art = entry.track.artSmall || entry.track.art || '';
            return el(
              'div.history-item',
              art
                ? el('img.history-item-art', { src: art, alt: '', loading: 'lazy' })
                : el('div.history-item-art', { style: { display: 'grid', placeItems: 'center', color: 'var(--ink-3)', background: 'rgb(255 255 255 / 0.06)' } }, icon('music', { size: 16 })),
              el(
                'div.queue-item-body',
                el('div.truncate', { style: { fontSize: 'var(--fs-sm)', fontWeight: '500' } }, entry.track.title),
                el(
                  'div.queue-item-sub',
                  el('span.queue-item-artist', artistLine(entry.track)),
                  entry.singer ? el('span', { style: { color: 'var(--ink-3)' } }, `· ${entry.singer}`) : null
                )
              ),
              el(
                'button.btn.btn-ghost.btn-sm',
                {
                  type: 'button',
                  title: t('queue.requeueTitle'),
                  onclick: () => {
                    actions.addToQueue?.(entry.track, { mode: 'end', singer: entry.singer || '' });
                    bus.emit('toast', { message: t('queue.requeued', { title: entry.track.title }), kind: 'success' });
                  },
                },
                icon('rotate-ccw', { size: 13 }),
                t('queue.again')
              )
            );
          })
        );
        historySection.append(histList);
      }

      sections.push(historySection);
    }

    scrollEl.replaceChildren(...sections);

    if (focusQid) {
      mount.querySelector(`.queue-item[data-qid="${focusQid}"]`)?.focus();
    }
  }

  /* ---- Open / Close / Toggle -------------------------------------------- */
  function setVisible(show) {
    openState = show;
    mount.classList.toggle('is-open', show);
    backdrop.classList.toggle('is-open', show);
    mount.setAttribute('aria-hidden', String(!show));
    if (show) render();
  }

  function open() {
    if (store.get().ui.panel !== 'queue') store.update('ui', { panel: 'queue' });
    setVisible(true);
  }

  function close() {
    setVisible(false);
    if (store.get().ui.panel === 'queue') store.update('ui', { panel: null });
  }

  function toggle() {
    if (openState) close();
    else open();
  }

  const unsubs = [
    store.subscribe((s) => s.ui.panel, (panel) => {
      setVisible(panel === 'queue');
    }, { immediate: true }),
    store.subscribe((s) => s.queue, () => { if (openState) render(); }),
    store.subscribe((s) => s.player.status, () => { if (openState) render(); }),
    store.subscribe((s) => s.prefs.singerNames, () => { if (openState) render(); }),
  ];

  return {
    open,
    close,
    toggle,
    isOpen: () => openState,
    destroy() {
      unsubs.forEach((u) => u());
      backdrop.remove();
      mount.replaceChildren();
    },
  };
}
