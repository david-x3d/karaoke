// Tiny i18n layer: dictionaries in src/i18n/*.js, flat namespaced keys.
// English ships with the app; src/i18n/de.js is an optional local dictionary and
// everything works (English only) when it is absent.
// The language is resolved lazily on every lookup, because persisted storage is
// hydrated after modules are imported — never call t() at module top level.
import { local, flushStorage } from './persist.js';
import en from '../i18n/en.js';

// Resolved before any importer runs, so lookups stay synchronous.
const de = await import('../i18n/de.js').then((m) => m.default, () => null);

/** Available dictionaries by language code. */
export const DICTIONARIES = de ? { en, de } : { en };
const STORAGE_KEY = 'lang';

let override = null; // non-persisted choice (tests, dev harness)
const isSupported = (lang) => Object.hasOwn(DICTIONARIES, lang);

/** The browser's language if we have a dictionary for it, else English. */
export function detectLang(browserLang = globalThis.navigator?.language) {
  const code = String(browserLang || '').toLowerCase().split('-')[0];
  return isSupported(code) ? code : 'en';
}

/** Override, else the saved choice, else the browser language. */
export function getLang() {
  if (override) return override;
  const saved = local.get(STORAGE_KEY);
  if (isSupported(saved)) return saved;
  const pageDefault = globalThis.document?.documentElement.dataset.defaultLanguage;
  return isSupported(pageDefault) ? pageDefault : detectLang();
}

export function applyDocumentLang() {
  if (typeof document !== 'undefined') document.documentElement.lang = getLang();
}

/** Use a language for this session only (`null` clears it). */
export function useLang(lang) {
  override = isSupported(lang) ? lang : null;
  applyDocumentLang();
}

/** Persist the language and (by default) reload so every view re-renders. */
export async function setLang(lang, { reload = true } = {}) {
  if (!isSupported(lang)) return;
  override = null;
  local.set(STORAGE_KEY, lang);
  applyDocumentLang();
  if (!reload || typeof location === 'undefined') return;
  // The server copy wins on startup, so it must be written before reloading.
  await flushStorage();
  location.reload();
}

/** Options for the language picker: [{ code, name }]. */
export const languages = () =>
  Object.entries(DICTIONARIES).map(([code, dict]) => ({ code, name: dict['language.name'] }));
/** The word for "Language" in every available language, so anyone finds it. */
export const languageLabel = () =>
  Object.values(DICTIONARIES).map((dict) => dict['language.label']).join(' / ');

export const getLocale = () => DICTIONARIES[getLang()]['language.locale'];
export const formatNumber = (n, options) => new Intl.NumberFormat(getLocale(), options).format(n);
/** 0.75 -> "75%" / "75 %" */
export const formatPercent = (ratio) => formatNumber(ratio, { style: 'percent', maximumFractionDigits: 0 });

function lookup(key, params) {
  const lang = getLang();
  let entry = DICTIONARIES[lang][key] ?? DICTIONARIES.en[key];
  if (entry && typeof entry === 'object') {
    const form = new Intl.PluralRules(DICTIONARIES[lang]['language.locale']).select(Number(params?.n));
    entry = entry[form] ?? entry.other;
  }
  return entry ?? key;
}

const format = (name, value) => (name === 'n' && typeof value === 'number' ? formatNumber(value) : String(value));

/**
 * Translate `key`, filling `{name}` placeholders. Plural entries are
 * `{ one, other }`, chosen by `params.n`.
 */
export function t(key, params) {
  return lookup(key, params).replace(/\{(\w+)\}/g, (match, name) =>
    (params && params[name] != null ? format(name, params[name]) : match));
}

/**
 * Like t(), but placeholders may be DOM nodes. Returns an array of strings and
 * nodes in the order the translation puts them.
 */
export function tParts(key, slots = {}) {
  return lookup(key, slots)
    .split(/\{(\w+)\}/)
    .map((part, i) => (i % 2 ? slots[part] ?? `{${part}}` : part))
    .filter((part) => part !== '');
}
