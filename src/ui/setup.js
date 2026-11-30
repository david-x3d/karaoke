// Spotify Premium onboarding & account dialog (#dialog-root).
import { el } from '../core/util.js';
import { t, tParts } from '../core/i18n.js';
import { icon } from './icons.js';

const CLIENT_ID_RE = /^[a-f0-9]{32}$/i;

/**
 * @param {{ mount: HTMLElement, store: any, actions: any }} opts
 */
export function createSetup({ mount, store, actions }) {
  if (!mount) return { open() {}, close() {}, isOpen: () => false, destroy() {} };

  const dialog = el('dialog.ui-dialog.setup-dialog', {
    tabIndex: -1,
    'aria-labelledby': 'setup-dialog-title',
  });

  const bodyEl = el('div.dialog-body');
  const titleEl = el('h2.dialog-title', { id: 'setup-dialog-title' }, t('common.connectSpotify'));

  const closeBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      'aria-label': t('setup.close'),
      onclick: () => close(),
    },
    icon('x', { size: 19 })
  );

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

  dialog.append(
    el('div.dialog-header', titleEl, closeBtn),
    bodyEl,
    fileInput
  );

  // Close when clicking the backdrop outside the dialog box
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  mount.append(dialog);

  let clientIdDraft = store.get().auth.clientId || '';
  let copiedTimeout = null;

  function isLoopbackIp() {
    return location.protocol.startsWith('http') && location.hostname === '127.0.0.1';
  }

  function correctedUrl() {
    const port = location.port || '8888';
    const path = location.protocol === 'file:' ? '/' : `${location.pathname}${location.search}`;
    return `http://127.0.0.1:${port}${path}`;
  }

  function render() {
    const { auth } = store.get();
    const connected = auth.status === 'connected';
    const connecting = auth.status === 'connecting';

    if (!clientIdDraft && auth.clientId) clientIdDraft = auth.clientId;
    titleEl.textContent = t(connected ? 'setup.spotifyAccount' : 'common.connectSpotify');

    const nodes = [];

    // Origin check warning (Spotify requires 127.0.0.1, never localhost or file://)
    if (!isLoopbackIp()) {
      const targetUrl = correctedUrl();
      nodes.push(
        el(
          'div.origin-warning',
          { role: 'alert' },
          icon('alert', { size: 20 }),
          el(
            'div',
            el('strong', t('setup.originTitle')),
            el('div', { style: { marginTop: '4px' } },
              ...tParts('setup.originText', {
                host: el('code', location.protocol === 'file:' ? 'file://' : location.hostname),
                url: el('a', { href: targetUrl }, targetUrl),
              })
            )
          )
        )
      );
    }

    if (connected) {
      const user = auth.user || {};
      const avatar = user.avatar
        ? el('img.connected-avatar', { src: user.avatar, alt: user.name || t('common.account') })
        : el('div.connected-avatar', (user.name || 'S')[0].toUpperCase());

      const plan = user.product
        ? `Spotify ${user.product[0].toUpperCase()}${user.product.slice(1)}`
        : 'Spotify Premium';

      nodes.push(
        el(
          'div.connected-profile',
          avatar,
          el(
            'div.connected-meta',
            el('div.connected-name.truncate', user.name || t('common.connected')),
            el(
              'div.connected-badge',
              el('span.status-dot.is-ok', { 'aria-hidden': 'true' }),
              plan
            )
          )
        ),
        el(
          'div',
          { style: { display: 'flex', gap: 'var(--s-3)', flexWrap: 'wrap' } },
          el(
            'button.btn.btn-danger',
            {
              type: 'button',
              onclick: () => actions.disconnectSpotify?.(),
            },
            t('setup.disconnect')
          ),
          el(
            'button.btn.btn-ghost',
            {
              type: 'button',
              onclick: () => close(),
            },
            t('setup.done')
          )
        )
      );
    } else {
      const redirectUri = `${isLoopbackIp() ? location.origin : `http://127.0.0.1:${location.port || '8888'}`}/callback`;

      const copyBtn = el(
        'button.btn.btn-sm',
        {
          type: 'button',
          onclick: async () => {
            try {
              await navigator.clipboard?.writeText(redirectUri);
              copyBtn.replaceChildren(icon('check', { size: 14 }), t('setup.copied'));
              clearTimeout(copiedTimeout);
              copiedTimeout = setTimeout(() => {
                copyBtn.replaceChildren(icon('copy', { size: 14 }), t('setup.copy'));
              }, 1600);
            } catch {
              /* fallback: select text */
            }
          },
        },
        icon('copy', { size: 14 }),
        t('setup.copy')
      );

      const steps = el(
        'ol.setup-steps',
        el(
          'li.setup-step',
          el('span.setup-step-num', '1'),
          el(
            'div',
            ...tParts('setup.step1', {
              dashboard: el(
                'a.setup-link',
                {
                  href: 'https://developer.spotify.com/dashboard',
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
                'Spotify Developer Dashboard',
                icon('external-link', { size: 13 })
              ),
              premium: el('strong', 'Spotify Premium'),
              create: el('strong', t('setup.createApp')),
            })
          )
        ),
        el(
          'li.setup-step',
          el('span.setup-step-num', '2'),
          el(
            'div',
            ...tParts('setup.step2', {
              redirect: el('strong', t('setup.redirectUris')),
              webApi: el('strong', t('setup.webApi')),
              sdk: el('strong', t('setup.webSdk')),
            }),
            el(
              'div.copy-uri-box',
              el('code.copy-uri-code.selectable', redirectUri),
              copyBtn
            )
          )
        ),
        el(
          'li.setup-step',
          el('span.setup-step-num', '3'),
          el(
            'div',
            ...tParts('setup.step3', { clientId: el('strong', 'Client ID') })
          )
        )
      );

      const validationMsg = el('div.field-hint');
      const connectBtn = el(
        'button.btn.btn-primary.btn-lg',
        { type: 'submit', disabled: connecting || !CLIENT_ID_RE.test(clientIdDraft.trim()) },
        icon('spotify', { size: 19 }),
        t(connecting ? 'common.connectingSpotify' : 'common.connectSpotify')
      );

      const clientInput = el('input.input.mono', {
        id: 'spotify-client-id',
        type: 'text',
        value: clientIdDraft,
        placeholder: t('setup.clientIdPlaceholder'),
        autocomplete: 'off',
        spellcheck: false,
        maxLength: 40,
        oninput: (e) => {
          clientIdDraft = e.target.value;
          updateValidation();
        },
      });

      function updateValidation() {
        const clean = clientIdDraft.trim();
        const valid = CLIENT_ID_RE.test(clean);
        connectBtn.disabled = connecting || !valid;
        if (!clean) {
          validationMsg.className = 'field-hint';
          validationMsg.textContent = t('setup.hintHex');
        } else if (!valid) {
          validationMsg.className = 'field-error';
          validationMsg.textContent = t('setup.hintLength', { count: clean.length });
        } else {
          validationMsg.className = 'field-hint';
          validationMsg.style.color = 'var(--ok)';
          validationMsg.textContent = t('setup.hintOk');
        }
      }
      updateValidation();

      const form = el(
        'form.setup-form',
        {
          onsubmit: (e) => {
            e.preventDefault();
            const clean = clientIdDraft.trim();
            if (!CLIENT_ID_RE.test(clean)) return;
            actions.connectSpotify?.(clean);
          },
        },
        el(
          'label.field-label',
          { for: 'spotify-client-id' },
          el('span', 'Spotify Client ID'),
          el('span', { style: { color: 'var(--ink-3)', fontWeight: '400' } }, t('setup.pkce'))
        ),
        clientInput,
        validationMsg,
        auth.error
          ? el('div.field-error', { role: 'alert' }, icon('alert', { size: 15 }), auth.error)
          : null,
        connectBtn
      );

      nodes.push(steps, form);
    }

    // Optional subtle row for Apple Music lyrics
    nodes.push(
      el(
        'button.setup-optional-row',
        {
          type: 'button',
          onclick: () => {
            close();
            actions.openSettings?.();
          },
        },
        el('span', t('setup.appleOptional')),
        icon('chevron-right', { size: 16 })
      )
    );

    // Secondary local audio fallback
    nodes.push(
      el('div.setup-divider', t('setup.or')),
      el(
        'button.btn.btn-ghost',
        {
          type: 'button',
          style: { width: '100%' },
          onclick: () => {
            close();
            fileInput.click();
          },
        },
        icon('upload', { size: 17 }),
        t('setup.localInstead')
      )
    );

    bodyEl.replaceChildren(...nodes);
  }

  function open() {
    render();
    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
      dialog.focus({ preventScroll: true });
    }
  }

  function close() {
    if (dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  const unsub = store.subscribe((s) => s.auth, () => {
    if (dialog.open) render();
  });

  return {
    open,
    close,
    isOpen: () => dialog.open,
    destroy() {
      clearTimeout(copiedTimeout);
      unsub();
      dialog.remove();
    },
  };
}
