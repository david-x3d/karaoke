// User-supplied lyric files (.ttml / .lrc / .txt). Highest priority provider.

import { idb } from '../../core/persist.js';
import { t } from '../../core/i18n.js';
import { parseTTML } from '../parse-ttml.js';
import { parseLRC, parsePlain } from '../parse-lrc.js';

const KEY = (trackKey) => `lyrics:user:${trackKey}`;
// Session copy so uploads work even when IndexedDB is unavailable. null = deleted.
const memory = new Map();

export function parseUserFile(fileText, filename = '') {
  const text = String(fileText || '');
  const source = { id: 'user', name: filename || t('lyrics.yours') };
  const ext = filename.toLowerCase().match(/\.(\w+)$/)?.[1];
  if (ext === 'ttml' || ext === 'xml' || /^\s*(<\?xml[^>]*>\s*)?<(\w+:)?tt[\s>]/.test(text.replace(/^﻿/, ''))) {
    return parseTTML(text, { source });
  }
  return ext === 'txt' && !/^\s*\[\d+:\d/m.test(text) ? parsePlain(text, { source }) : parseLRC(text, { source });
}

/** Parse, validate and store. Throws if the file has no lyrics. */
export async function saveUserLyrics(trackKey, fileText, filename) {
  const lyrics = parseUserFile(fileText, filename);
  if (!lyrics.lines.length) throw new Error(t('lyrics.emptyFile'));
  const record = { text: String(fileText), filename: filename || '' };
  memory.set(trackKey, record);
  await idb.set(KEY(trackKey), record);
  return lyrics;
}

export async function removeUserLyrics(trackKey) {
  memory.set(trackKey, null);
  await idb.del(KEY(trackKey));
}

export async function getUserLyrics(trackKey) {
  const record = memory.has(trackKey) ? memory.get(trackKey) : await idb.get(KEY(trackKey));
  if (!record) return null;
  try {
    return parseUserFile(record.text, record.filename);
  } catch {
    return null;
  }
}

export default {
  id: 'user',
  get name() { return t('lyrics.yours'); },
  fetch: (track) => getUserLyrics(track.key),
};
