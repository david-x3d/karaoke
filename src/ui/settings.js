// Preferences & keyboard shortcuts sheet (#dialog-root).
import { el, clamp } from '../core/util.js';
import { t, tParts, formatPercent, getLang, setLang, languages, languageLabel } from '../core/i18n.js';
import { icon } from './icons.js';

const shortcuts = () => [
  { label: t('common.searchSongs'), keys: ['/', '⌘K'] },
  { label: t('shortcut.playPause'), keys: [t('shortcut.space')] },
  { label: t('shortcut.seek'), keys: ['←', '→'] },
  { label: t('common.nextSong'), keys: ['N', '⇧→'] },
  { label: t('common.previousSong'), keys: ['P'] },
  { label: t('shortcut.queue'), keys: ['Q'] },
  { label: t('shortcut.stage'), keys: ['F'] },
  { label: t('shortcut.sync'), keys: ['[', ']'] },
  { label: t('common.lyricsSize'), keys: ['+', '-'] },
  { label: t('shortcut.close'), keys: ['Esc'] },
];

/** Language picker row; null when only English is installed. */
function makeLanguageGroup() {
  const options = languages();
  if (options.length < 2) return null;
  const select = el(
    'select.input.setting-select',
    { id: 'pref-language', onchange: (e) => setLang(e.target.value) },
    ...options.map(({ code, name }) => el('option', { value: code, lang: code }, name))
  );
  select.value = getLang();
  return el(
    'section.settings-group',
    el(
      'div.setting-row',
      el('label.setting-label', { for: 'pref-language' }, languageLabel()),
      select
    )
  );
}

function makeToggle({ id, label, desc, checked, onChange }) {
  const input = el('input', {
    id,
    type: 'checkbox',
    checked,
    onchange: (e) => onChange(e.target.checked),
  });
  return el(
    'div.setting-row',
    el(
      'label',
      { for: id, style: { cursor: 'pointer', flex: '1' } },
      el('div.setting-label', label),
      desc ? el('div.setting-desc', desc) : null
    ),
    el('label.switch', input, el('span.switch-track'))
  );
}

/**
 * @param {{ mount: HTMLElement, store: any, actions: any }} opts
 */
export function createSettings({ mount, store, actions }) {
  if (!mount) return { open() {}, close() {}, isOpen: () => false, destroy() {} };

  const dialog = el('dialog.ui-dialog.sheet-dialog.settings-dialog', {
    tabIndex: -1,
    'aria-labelledby': 'settings-dialog-title',
  });

  const bodyEl = el('div.dialog-body');
  const closeBtn = el(
    'button.btn-icon',
    {
      type: 'button',
      'aria-label': t('settings.close'),
      onclick: () => close(),
    },
    icon('x', { size: 19 })
  );

  dialog.append(
    el(
      'div.dialog-header',
      el('h2.dialog-title', { id: 'settings-dialog-title' }, t('common.settings')),
      closeBtn
    ),
    bodyEl
  );

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  dialog.addEventListener('close', () => {
    if (store.get().ui.panel === 'settings') {
      store.update('ui', { panel: null });
    }
  });

  mount.append(dialog);

  let cacheClearedTimer = null;
  let appleTokenDraft = '';
  let appleBusy = false;

  function render() {
    const s = store.get();
    const prefs = s.prefs;
    const auth = s.auth;
    const apple = s.apple || { status: 'off', storefront: null, error: null };

    // 1. Lyrics & Display
    const scaleVal = el('span.setting-value.tabular-nums', formatPercent(prefs.lyricsScale ?? 1));
    const scaleSlider = el('input.slider', {
      id: 'pref-lyrics-scale',
      type: 'range',
      min: '0.75',
      max: '1.5',
      step: '0.05',
      value: String(clamp(prefs.lyricsScale ?? 1, 0.75, 1.5)),
      oninput: (e) => {
        const v = Number(e.target.value);
        scaleVal.textContent = formatPercent(v);
        actions.setPref?.('lyricsScale', v);
      },
    });

    const lyricsGroup = el(
      'section.settings-group',
      el('div.settings-group-title', t('settings.displayGroup')),
      el(
        'div.setting-row.setting-row--stack',
        el(
          'div.setting-row-head',
          el('label.setting-label', { for: 'pref-lyrics-scale' }, t('common.lyricsSize')),
          scaleVal
        ),
        scaleSlider
      ),
      makeToggle({
        id: 'pref-show-translation',
        label: t('settings.translation'),
        desc: t('settings.translationDesc'),
        checked: Boolean(prefs.showTranslation),
        onChange: (v) => actions.setPref?.('showTranslation', v),
      }),
      makeToggle({
        id: 'pref-show-romanization',
        label: t('settings.romanization'),
        desc: t('settings.romanizationDesc'),
        checked: Boolean(prefs.showRomanization),
        onChange: (v) => actions.setPref?.('showRomanization', v),
      }),
      makeToggle({
        id: 'pref-reduce-motion',
        label: t('settings.reduceMotion'),
        desc: t('settings.reduceMotionDesc'),
        checked: Boolean(prefs.reduceMotion),
        onChange: (v) => actions.setPref?.('reduceMotion', v),
      })
    );

    // 2. Party & Queue
    const curSec = prefs.interstitialSec ?? 6;
    const countdownVal = el(
      'span.setting-value.tabular-nums',
      curSec === 0 ? t('settings.off') : t('unit.sec', { value: curSec })
    );
    // Range maps 0 = Off, 2 = 3s .. 14 = 15s (clean step without dead 1s/2s values)
    const secToSlider = (sec) => (sec <= 0 ? 0 : clamp(sec - 2, 1, 13));
    const sliderToSec = (v) => (v <= 0 ? 0 : clamp(v + 2, 3, 15));

    const countdownSlider = el('input.slider', {
      id: 'pref-interstitial-sec',
      type: 'range',
      min: '0',
      max: '13',
      step: '1',
      value: String(secToSlider(curSec)),
      oninput: (e) => {
        const sec = sliderToSec(Number(e.target.value));
        countdownVal.textContent = sec === 0 ? t('settings.off') : t('unit.sec', { value: sec });
        actions.setPref?.('interstitialSec', sec);
      },
    });

    const partyGroup = el(
      'section.settings-group',
      el('div.settings-group-title', t('settings.partyGroup')),
      el(
        'div.setting-row.setting-row--stack',
        el(
          'div.setting-row-head',
          el('label.setting-label', { for: 'pref-interstitial-sec' }, t('settings.countdown')),
          countdownVal
        ),
        countdownSlider,
        el('div.setting-desc', t('settings.countdownDesc'))
      ),
      makeToggle({
        id: 'pref-singer-names',
        label: t('settings.singerNames'),
        desc: t('settings.singerNamesDesc'),
        checked: prefs.singerNames !== false,
        onChange: (v) => actions.setPref?.('singerNames', v),
      }),
      makeToggle({
        id: 'pref-auto-advance',
        label: t('settings.autoAdvance'),
        desc: t('settings.autoAdvanceDesc'),
        checked: prefs.autoAdvance !== false,
        onChange: (v) => actions.setPref?.('autoAdvance', v),
      })
    );

    // 3. Apple Music Lyrics (opt-in top lyrics source)
    const appleStatus = appleBusy ? 'checking' : (apple.status || 'off');
    let appleStatusText = t('settings.appleNotConnected');
    let appleDotClass = 'status-dot';
    let appleStatusClass = 'apple-status-line';
    if (appleStatus === 'checking') {
      appleStatusText = t('settings.appleChecking');
      appleDotClass = 'status-dot is-warn';
    } else if (appleStatus === 'connected') {
      appleStatusText = apple.storefront
        ? t('settings.appleRegion', { region: apple.storefront })
        : t('common.connected');
      appleDotClass = 'status-dot is-ok';
      appleStatusClass = 'apple-status-line is-connected';
    } else if (appleStatus === 'error') {
      appleStatusText = apple.error ? t('settings.appleRejectedWith', { error: apple.error }) : t('settings.appleRejected');
      appleDotClass = 'status-dot is-error';
      appleStatusClass = 'apple-status-line is-error';
    }

    const appleInput = el('input.input.mono', {
      id: 'apple-media-token',
      type: 'password',
      value: appleTokenDraft,
      placeholder: t(appleStatus === 'connected' ? 'settings.appleSaved' : 'settings.applePaste'),
      autocomplete: 'off',
      spellcheck: false,
      oninput: (e) => {
        appleTokenDraft = e.target.value;
        saveAppleBtn.disabled = appleBusy || !appleTokenDraft.trim();
      },
    });

    const saveAppleBtn = el(
      'button.btn.btn-primary.btn-sm',
      {
        type: 'submit',
        disabled: appleBusy || !appleTokenDraft.trim(),
      },
      t(appleStatus === 'checking' ? 'settings.checking' : 'settings.saveTest')
    );

    const removeAppleBtn = el(
      'button.btn.btn-ghost.btn-sm',
      {
        type: 'button',
        disabled: appleBusy || (appleStatus === 'off' && !appleTokenDraft.trim()),
        onclick: () => {
          appleTokenDraft = '';
          actions.removeAppleToken?.();
          if (dialog.open) render();
        },
      },
      t('common.remove')
    );

    const appleForm = el(
      'form.setup-form',
      {
        onsubmit: async (e) => {
          e.preventDefault();
          const token = appleTokenDraft.trim();
          if (!token || !actions.setAppleToken || appleBusy) return;
          appleBusy = true;
          render();
          try {
            const res = await actions.setAppleToken(token);
            if (res?.ok) appleTokenDraft = '';
          } finally {
            appleBusy = false;
            if (dialog.open) render();
          }
        },
      },
      appleInput,
      el('div.apple-token-actions', saveAppleBtn, removeAppleBtn)
    );

    const appleHowTo = el(
      'details.apple-howto',
      el(
        'summary',
        el('span', t('settings.howTo')),
        icon('chevron-right', { size: 15 })
      ),
      el(
        'ol.apple-howto-steps',
        el(
          'li',
          ...tParts('settings.howToOpen', {
            site: el(
              'a.setup-link',
              { href: 'https://music.apple.com', target: '_blank', rel: 'noopener noreferrer' },
              'music.apple.com'
            ),
          })
        ),
        el(
          'li',
          ...tParts('settings.howToDevtools', {
            key: el('code', 'F12'),
            storage: el('strong', 'Application / Storage'),
            cookies: el('strong', 'Cookies'),
            url: el('code', 'https://music.apple.com'),
          })
        ),
        el('li', ...tParts('settings.howToCopy', { token: el('code', 'media-user-token') }))
      )
    );

    const appleGroup = el(
      'section.settings-group',
      el('div.settings-group-title', t('settings.appleGroup')),
      el(
        'div.setting-row.setting-row--stack',
        el(
          'div.setting-desc',
          { style: { marginTop: '0', fontSize: 'var(--fs-sm)', color: 'var(--ink-2)' } },
          t('settings.appleDesc')
        ),
        el(
          'div',
          { class: appleStatusClass },
          el('span', { class: appleDotClass, 'aria-hidden': 'true' }),
          appleStatusText
        ),
        appleForm,
        appleHowTo,
        el(
          'p.apple-note',
          t('settings.appleNote')
        )
      )
    );

    // 4. Spotify Account & Data
    const connected = auth.status === 'connected';
    const clearCacheBtn = el(
      'button.btn.btn-sm',
      {
        type: 'button',
        onclick: async () => {
          await actions.clearLyricsCache?.();
          clearCacheBtn.replaceChildren(icon('check', { size: 14 }), t('settings.cleared'));
          clearTimeout(cacheClearedTimer);
          cacheClearedTimer = setTimeout(() => {
            clearCacheBtn.replaceChildren(t('settings.clearCache'));
          }, 1800);
        },
      },
      t('settings.clearCache')
    );

    const accountGroup = el(
      'section.settings-group',
      el('div.settings-group-title', t('settings.accountGroup')),
      el(
        'div.setting-row',
        el(
          'div',
          el('div.setting-label', 'Spotify Premium'),
          el(
            'div.setting-desc',
            connected
              ? t('common.connectedAs', { name: auth.user?.name || t('setup.spotifyAccount') })
              : t('settings.notConnected')
          )
        ),
        el(
          'button.btn.btn-sm',
          {
            type: 'button',
            onclick: () => {
              close();
              actions.openSetup?.();
            },
          },
          icon('spotify', { size: 15 }),
          t(connected ? 'settings.manage' : 'settings.connect')
        )
      ),
      el(
        'div.setting-row',
        el(
          'div',
          el('div.setting-label', t('settings.lyricsCache')),
          el('div.setting-desc', t('settings.lyricsCacheDesc'))
        ),
        clearCacheBtn
      )
    );

    // 5. Keyboard Shortcuts
    const shortcutsGroup = el(
      'section.settings-group',
      el('div.settings-group-title', t('settings.shortcuts')),
      el(
        'div.shortcut-grid',
        ...shortcuts().map((sc) =>
          el(
            'div.shortcut-row',
            el('span', sc.label),
            el('span.shortcut-keys', ...sc.keys.map((k) => el('kbd.kbd', k)))
          )
        )
      )
    );

    bodyEl.replaceChildren(
      ...[makeLanguageGroup(), lyricsGroup, partyGroup, appleGroup, accountGroup, shortcutsGroup].filter(Boolean)
    );
  }

  function showDialog() {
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

  function hideDialog() {
    if (dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  function open() {
    if (store.get().ui.panel !== 'settings') {
      store.update('ui', { panel: 'settings' });
    }
    showDialog();
  }

  function close() {
    hideDialog();
    if (store.get().ui.panel === 'settings') {
      store.update('ui', { panel: null });
    }
  }

  const unsubs = [
    store.subscribe((s) => s.ui.panel, (panel) => {
      if (panel === 'settings') showDialog();
      else if (dialog.open) hideDialog();
    }),
    store.subscribe((s) => s.prefs, () => { if (dialog.open) render(); }),
    store.subscribe((s) => s.auth, () => { if (dialog.open) render(); }),
    store.subscribe((s) => s.apple, () => { if (dialog.open) render(); }),
  ];

  return {
    open,
    close,
    isOpen: () => dialog.open,
    destroy() {
      clearTimeout(cacheClearedTimer);
      unsubs.forEach((u) => u());
      dialog.remove();
    },
  };
}
