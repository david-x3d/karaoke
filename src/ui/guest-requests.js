import { t } from '../core/i18n.js';
import { getQueueRev, syncQueueFromServer } from '../core/persist.js';

const endpoint = '/api/guest-host';
const headers = { 'X-Karaoke': '1', 'Content-Type': 'application/json' };
let activeGuestHost = true;

export function isActiveGuestHost() {
  return activeGuestHost;
}

function queueEntry(entry) {
  if (!entry?.track) return null;
  const { title, artists, artSmall, art } = entry.track;
  const image = artSmall || art;
  return { title, artists, cover: image?.startsWith('https://i.scdn.co/image/') ? image : null, singer: entry.singer };
}

export function showGuestQr(stage, { url, image }) {
  const link = document.createElement('a');
  link.className = 'guest-qr';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const qr = document.createElement('img');
  qr.src = image;
  qr.alt = '';
  const label = document.createElement('span');
  label.textContent = t('guest.scan');
  link.append(qr, label);
  stage.append(link);
  stage.classList.add('has-guest-qr');
}

export async function connectGuestRequests({ stage, store, search, add }) {
  const config = await fetch(endpoint, { headers });
  if (!config.ok) return;
  const { url, image } = await config.json();
  if (!url || !image) return;
  showGuestQr(stage, { url, image });

  const owner = crypto.randomUUID();
  const active = new Set();
  const results = new Map();

  async function complete(job) {
    try {
      if (Date.now() >= job.deadline || store.get().auth.status !== 'connected') {
        return { id: job.id, ok: false };
      }
      if (job.kind === 'add') {
        await add(job.track, job.singer);
        return { id: job.id, ok: true };
      }
      const tracks = await search(job.query, { signal: AbortSignal.timeout(8_000) });
      return { id: job.id, ok: true, tracks };
    } catch {
      return { id: job.id, ok: false };
    }
  }

  let pollTimer = null;
  let polling = false;

  async function poll() {
    if (polling) return;
    clearTimeout(pollTimer);
    polling = true;
    try {
      const sent = [...results.values()];
      const { auth, queue } = store.get();
      const lineup = {
        current: queueEntry(queue.current),
        upcoming: queue.upcoming.slice(0, 100).map(queueEntry),
        total: queue.upcoming.length,
      };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          owner,
          ready: auth.status === 'connected',
          visible: typeof document === 'undefined' ? true : !document.hidden,
          protocol: 2,
          results: sent,
          lineup,
        }),
        signal: AbortSignal.timeout(4_000),
      });
      if (res.ok) {
        const { jobs, queueRev, isOwner, lastGuestAdded } = await res.json();
        if (typeof isOwner === 'boolean') activeGuestHost = isOwner;
        if (Number.isSafeInteger(queueRev) && queueRev > getQueueRev()) {
          void syncQueueFromServer({
            guestAdded: lastGuestAdded?.rev === queueRev ? lastGuestAdded : null,
          });
        }
        for (const { id } of sent) results.delete(id);
        for (const job of jobs) {
          if (active.has(job.id) || results.has(job.id)) continue;
          active.add(job.id);
          complete(job).then((result) => {
            results.set(job.id, result);
            active.delete(job.id);
          });
        }
      }
    } catch {
      // Keep results until acknowledged so a lost response does not repeat an add.
    } finally {
      polling = false;
      pollTimer = setTimeout(poll, 750);
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) poll();
    });
  }

  poll();
}
