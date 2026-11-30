// Toast notifications (#toasts). Listens to bus 'toast' events.
import { el } from '../core/util.js';
import { t } from '../core/i18n.js';
import { icon } from './icons.js';

const MAX_TOASTS = 4;

/**
 * @param {{ mount: HTMLElement, bus: { on: Function } }} opts
 */
export function createToasts({ mount, bus }) {
  if (!mount) return { show() {}, destroy() {} };

  /** @type {Set<() => void>} */
  const activeDismiss = new Set();

  /**
   * @param {{ message: string, kind?: 'info'|'success'|'error', action?: { label: string, run: () => void }, timeout?: number }} payload
   */
  function show(payload) {
    if (!payload?.message) return;
    const { message, kind = 'info', action, timeout = action ? 5500 : 3200 } = payload;

    // Trim oldest if stacked too high
    while (mount.children.length >= MAX_TOASTS) {
      const oldest = mount.firstElementChild;
      if (oldest && typeof oldest._dismiss === 'function') oldest._dismiss(true);
      else oldest?.remove();
    }

    let timer = null;
    let remaining = timeout;
    let startedAt = Date.now();
    let dismissed = false;

    const dismiss = (instant = false) => {
      if (dismissed) return;
      dismissed = true;
      clearTimeout(timer);
      activeDismiss.delete(dismiss);
      if (instant) {
        node.remove();
        return;
      }
      node.classList.add('is-leaving');
      setTimeout(() => node.remove(), 200);
    };

    const startTimer = () => {
      if (remaining <= 0) return;
      startedAt = Date.now();
      clearTimeout(timer);
      timer = setTimeout(() => dismiss(false), remaining);
    };

    const pauseTimer = () => {
      clearTimeout(timer);
      remaining = Math.max(800, remaining - (Date.now() - startedAt));
    };

    const actionBtn = action?.label
      ? el(
          'button.toast-action',
          {
            type: 'button',
            onclick: () => {
              try { action.run?.(); } catch (err) { console.error('[toast] action failed', err); }
              dismiss(false);
            },
          },
          action.label
        )
      : null;

    const closeBtn = el(
      'button.toast-close',
      {
        type: 'button',
        'aria-label': t('toast.close'),
        onclick: () => dismiss(false),
      },
      icon('x', { size: 14 })
    );

    const node = el(
      `div.toast.toast--${kind}`,
      {
        role: kind === 'error' ? 'alert' : 'status',
        onpointerenter: pauseTimer,
        onpointerleave: startTimer,
      },
      el('span.toast-dot', { 'aria-hidden': 'true' }),
      el('span.toast-message', message),
      actionBtn,
      closeBtn
    );

    node._dismiss = dismiss;
    activeDismiss.add(dismiss);
    mount.append(node);
    startTimer();
  }

  const off = bus.on('toast', show);

  return {
    show,
    destroy() {
      off?.();
      for (const fn of [...activeDismiss]) fn(true);
      mount.replaceChildren();
    },
  };
}
