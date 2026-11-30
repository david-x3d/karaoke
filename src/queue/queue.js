// Karaoke queue model. Pure logic + persistence via store.
import { store } from '../core/store.js';
import { local } from '../core/persist.js';
import { uid } from '../core/util.js';

const KEY = 'queue.v1';
const HISTORY_MAX = 50;

/** Pure reducer helpers (exported for tests) ------------------------------ */
export function makeEntry(track, singer) {
  return { qid: uid('q'), track, singer: singer?.trim() || '', addedAt: Date.now() };
}

export function addTo(q, entry, mode = 'end') {
  if (mode === 'now') {
    const history = q.current ? [q.current, ...q.history].slice(0, HISTORY_MAX) : q.history;
    return { current: entry, upcoming: q.upcoming, history };
  }
  if (mode === 'next') return { ...q, upcoming: [entry, ...q.upcoming] };
  return { ...q, upcoming: [...q.upcoming, entry] };
}

export function removeFrom(q, qid) {
  return { ...q, upcoming: q.upcoming.filter((e) => e.qid !== qid) };
}

export function moveIn(q, qid, toIndex) {
  const from = q.upcoming.findIndex((e) => e.qid === qid);
  if (from < 0) return q;
  const list = q.upcoming.slice();
  const [item] = list.splice(from, 1);
  const idx = Math.max(0, Math.min(list.length, toIndex));
  list.splice(idx, 0, item);
  return { ...q, upcoming: list };
}

export function advanceIn(q) {
  const [next, ...rest] = q.upcoming;
  const history = q.current ? [q.current, ...q.history].slice(0, HISTORY_MAX) : q.history;
  return { current: next || null, upcoming: rest, history };
}

export function backIn(q) {
  const [prev, ...rest] = q.history;
  if (!prev) return q;
  const upcoming = q.current ? [q.current, ...q.upcoming] : q.upcoming;
  return { current: prev, upcoming, history: rest };
}

/** Store-bound API --------------------------------------------------------- */
const set = (fn) => store.update('queue', fn);
const get = () => store.get().queue;

export const queue = {
  get,
  /** @returns {object} the created entry */
  add(track, { mode = 'end', singer = '' } = {}) {
    const entry = makeEntry(track, singer);
    set((q) => addTo(q, entry, mode));
    return entry;
  },
  remove(qid) { set((q) => removeFrom(q, qid)); },
  move(qid, toIndex) { set((q) => moveIn(q, qid, toIndex)); },
  playNext(qid) { set((q) => moveIn(q, qid, 0)); },
  setSinger(qid, singer) {
    set((q) => ({
      ...q,
      current: q.current?.qid === qid ? { ...q.current, singer } : q.current,
      upcoming: q.upcoming.map((e) => (e.qid === qid ? { ...e, singer } : e)),
    }));
  },
  advance() { set(advanceIn); return get().current; },
  back() { set(backIn); return get().current; },
  /** Jump directly to an upcoming entry (skipping the ones before it into history). */
  jumpTo(qid) {
    set((q) => {
      const idx = q.upcoming.findIndex((e) => e.qid === qid);
      if (idx < 0) return q;
      const skipped = q.upcoming.slice(0, idx);
      const entry = q.upcoming[idx];
      const history = [...skipped.reverse(), ...(q.current ? [q.current] : []), ...q.history].slice(0, HISTORY_MAX);
      return { current: entry, upcoming: q.upcoming.slice(idx + 1), history };
    });
    return get().current;
  },
  clearUpcoming() { set((q) => ({ ...q, upcoming: [] })); },
  shuffleUpcoming() {
    set((q) => {
      const a = q.upcoming.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return { ...q, upcoming: a };
    });
  },
};

/** Restore + persist (local files can't survive a reload, drop them). */
export function initQueuePersistence() {
  const saved = local.get(KEY);
  if (saved && Array.isArray(saved.upcoming)) {
    const ok = (e) => e && e.track && e.track.provider !== 'local';
    store.update('queue', () => ({
      current: null, // never auto-resume playback on reload; current goes back to the front
      upcoming: [saved.current, ...saved.upcoming].filter(ok),
      history: (saved.history || []).filter(ok),
    }));
  }
  const strip = (e) => e && { ...e, track: { ...e.track, file: undefined } };
  store.subscribe((s) => s.queue, (q) => {
    local.set(KEY, {
      current: strip(q.current),
      upcoming: q.upcoming.map(strip),
      history: q.history.slice(0, 20).map(strip),
    });
  });
}
