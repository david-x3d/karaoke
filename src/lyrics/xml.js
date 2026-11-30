// Minimal, forgiving, dependency-free XML parser (enough for TTML lyrics).
// Node shape: { name, prefix, local, attrs: {rawName: value}, children: Array<Node|string> }
import { t } from '../core/i18n.js';

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] !== '#') return Object.hasOwn(NAMED, e) ? NAMED[e] : m;
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}

function element(name) {
  const i = name.indexOf(':');
  return {
    name,
    prefix: i < 0 ? '' : name.slice(0, i),
    local: i < 0 ? name : name.slice(i + 1),
    attrs: Object.create(null),
    children: [],
  };
}

const START = /<([^\s/>]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/y;
const ATTR = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/** Parse XML text and return the root element. Throws if there is none. */
export function parseXML(input) {
  const s = String(input).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const doc = element('#document');
  const stack = [doc];
  const addText = (t) => {
    if (!t) return;
    const kids = stack[stack.length - 1].children;
    if (typeof kids[kids.length - 1] === 'string') kids[kids.length - 1] += t;
    else kids.push(t);
  };
  const skipTo = (from, marker) => {
    const j = s.indexOf(marker, from);
    return j < 0 ? s.length : j + marker.length;
  };

  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { addText(decodeEntities(s.slice(i))); break; }
    if (lt > i) addText(decodeEntities(s.slice(i, lt)));
    i = lt;
    if (s.startsWith('<!--', i)) { i = skipTo(i + 4, '-->'); continue; }
    if (s.startsWith('<![CDATA[', i)) {
      const j = s.indexOf(']]>', i + 9);
      addText(s.slice(i + 9, j < 0 ? s.length : j));
      i = j < 0 ? s.length : j + 3;
      continue;
    }
    if (s.startsWith('<?', i)) { i = skipTo(i + 2, '?>'); continue; }
    if (s.startsWith('<!', i)) { // DOCTYPE, possibly with an internal subset
      let depth = 0, j = i + 2;
      for (; j < s.length; j++) {
        if (s[j] === '[') depth++;
        else if (s[j] === ']') depth--;
        else if (s[j] === '>' && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    if (s[i + 1] === '/') {
      const j = s.indexOf('>', i + 2);
      const name = s.slice(i + 2, j < 0 ? s.length : j).trim();
      // Close the nearest matching element; ignore stray end tags.
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) { stack.length = k; break; }
      }
      i = j < 0 ? s.length : j + 1;
      continue;
    }
    START.lastIndex = i;
    const m = START.exec(s);
    if (!m) { addText('<'); i++; continue; }
    const el = element(m[1]);
    for (const a of m[2].matchAll(ATTR)) el.attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    stack[stack.length - 1].children.push(el);
    if (!m[3]) stack.push(el);
    i = START.lastIndex;
  }
  const root = doc.children.find((c) => typeof c !== 'string');
  if (!root) throw new Error(t('lyrics.xmlNoRoot'));
  return root;
}

/** Attribute by local name, preferring an unprefixed attribute. */
export function attr(el, local) {
  if (local in el.attrs) return el.attrs[local];
  for (const k in el.attrs) {
    if (!k.startsWith('xmlns') && k.slice(k.indexOf(':') + 1) === local) return el.attrs[k];
  }
  return null;
}

/** All descendant elements (document order) with the given local name. */
export function findAll(el, local, out = []) {
  for (const c of el.children) {
    if (typeof c === 'string') continue;
    if (c.local === local) out.push(c);
    findAll(c, local, out);
  }
  return out;
}

export const textContent = (el) =>
  el.children.map((c) => (typeof c === 'string' ? c : textContent(c))).join('');
