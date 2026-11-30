import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DICTIONARIES, t, tParts, useLang, detectLang, formatPercent } from '../src/core/i18n.js';
import { SYNC_LABEL, syncLabel } from '../src/lyrics/model.js';

const { en, de } = DICTIONARIES;
const placeholders = (v) => [...new Set(JSON.stringify(v).match(/\{\w+\}/g) || [])].sort();

test('en and de have the same keys, shapes and placeholders', { skip: !de && 'no de dictionary installed' }, () => {
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    assert.equal(typeof de[key], typeof en[key], key);
    assert.deepEqual(placeholders(de[key]), placeholders(en[key]), key);
  }
});

test('every literal key used in the source exists', () => {
  const namespaces = new Set(Object.keys(en).map((k) => k.split('.')[0]));
  const root = new URL('../src/', import.meta.url);
  const files = readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js'));
  for (const file of files) {
    const source = readFileSync(new URL(file, root), 'utf8');
    // Keys passed to t()/tr()/tParts(), including `t(flag ? 'a.b' : 'a.c')`.
    for (const line of source.split('\n').filter((l) => /\b(t|tr|tParts)\(/.test(l))) {
      for (const [, key] of line.matchAll(/'([a-z][a-zA-Z]*\.[a-zA-Z0-9]+)'/g)) {
        // Selectors such as 'kbd.kbd' share the shape but not a namespace.
        if (namespaces.has(key.split('.')[0])) assert.ok(key in en, `${file}: ${key}`);
      }
    }
  }
});

test('interpolation, plurals, parts and sync labels', () => {
  useLang('en');
  assert.equal(t('queue.count', { n: 1 }), '1 song');
  assert.equal(t('queue.count', { n: 1200 }), '1,200 songs');
  assert.equal(t('common.connectedAs', { name: 'Ann' }), 'Connected as Ann');
  assert.equal(t('missing.key'), 'missing.key');
  assert.deepEqual(tParts('settings.howToCopy', { token: 7 }), ['Copy the value of ', 7, ' and paste it here.']);
  assert.equal(formatPercent(0.75), '75%');
  assert.equal(syncLabel('syllable'), 'Syllable sync');
  assert.equal(SYNC_LABEL.word, 'Word sync');
  assert.equal(syncLabel('bogus'), '');
});

test('language detection falls back to English', () => {
  assert.equal(detectLang('fr-FR'), 'en');
  assert.equal(detectLang(''), 'en');
  assert.equal(detectLang('de-AT'), de ? 'de' : 'en');
});
