// Spotify Web API wrapper (Development-Mode-safe endpoint set, Feb 2026 rules).
import { getToken } from './spotify-auth.js';
import { sleep } from '../core/util.js';
import { t } from '../core/i18n.js';

const BASE = 'https://api.spotify.com/v1';

export class SpotifyError extends Error {
  constructor(status, message, reason) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

async function request(path, { method = 'GET', query, body, signal, retry = true } = {}) {
  const url = new URL(BASE + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, v);
  let token = await getToken();
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && retry && attempt === 0) {
      token = await getToken({ force: true });
      continue;
    }
    if (res.status === 429 && attempt < 2) {
      const json = await res.clone().json().catch(() => null);
      if (json?.error?.reason === 'QUOTA_EXCEEDED') {
        throw new SpotifyError(429, t('spotify.quota'), 'QUOTA_EXCEEDED');
      }
      const wait = Math.min(10, Number(res.headers.get('Retry-After')) || 1);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status === 204 || res.status === 202) return null;
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* some player endpoints return plain text */ }
    if (!res.ok) {
      const msg = json?.error?.message || res.statusText || t('spotify.requestFailed');
      throw new SpotifyError(res.status, friendly(res.status, msg), json?.error?.reason);
    }
    return json;
  }
  throw new SpotifyError(429, t('spotify.rateLimited'));
}

function friendly(status, msg) {
  if (status === 403 && /premium/i.test(msg)) return t('spotify.premiumRequired');
  if (status === 403) return t('spotify.forbidden', { message: msg });
  if (status === 404 && /device/i.test(msg)) return t('spotify.noDevice');
  return t('spotify.error', { status, message: msg });
}

/** Map a Spotify track object to our Track type. */
export function mapTrack(t) {
  if (!t || t.type && t.type !== 'track') return null;
  const images = (t.album?.images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0));
  const small = images.slice().reverse().find((i) => (i.width || 0) >= 160) || images[images.length - 1];
  return {
    key: `spotify:${t.id}`,
    provider: 'spotify',
    id: t.id,
    uri: t.uri || `spotify:track:${t.id}`,
    title: t.name,
    artists: (t.artists || []).map((a) => a.name),
    album: t.album?.name || '',
    art: images[0]?.url || null,
    artSmall: small?.url || images[0]?.url || null,
    durationMs: t.duration_ms,
    isrc: t.external_ids?.isrc || undefined,
    explicit: !!t.explicit,
    playable: t.is_playable !== false,
  };
}

export const api = {
  me: () => request('/me'),

  /** Dev mode caps limit at 10. Returns Track[]. */
  async search(q, { limit = 10, offset = 0, signal } = {}) {
    const json = await request('/search', { query: { q, type: 'track', limit, offset, market: 'from_token' }, signal });
    return (json?.tracks?.items || []).map(mapTrack).filter(Boolean);
  },

  async track(id, { signal } = {}) {
    return mapTrack(await request(`/tracks/${encodeURIComponent(id)}`, { query: { market: 'from_token' }, signal }));
  },

  async savedTracks({ limit = 50, offset = 0, signal } = {}) {
    const json = await request('/me/tracks', { query: { limit, offset, market: 'from_token' }, signal });
    return { items: (json?.items || []).map((i) => mapTrack(i.track)).filter(Boolean), total: json?.total ?? 0 };
  },

  async myPlaylists({ limit = 50, offset = 0, signal } = {}) {
    const json = await request('/me/playlists', { query: { limit, offset }, signal });
    return (json?.items || []).filter(Boolean).map((p) => ({
      id: p.id,
      name: p.name,
      image: p.images?.[0]?.url || null,
      total: p.items?.total ?? p.tracks?.total ?? 0,
      owner: p.owner?.display_name || '',
    }));
  },

  async playlistItems(id, { limit = 50, offset = 0, signal } = {}) {
    const json = await request(`/playlists/${encodeURIComponent(id)}/items`, { query: { limit, offset, market: 'from_token' }, signal });
    return (json?.items || []).map((i) => mapTrack(i.item || i.track)).filter(Boolean);
  },

  // ---- Player -------------------------------------------------------------
  play({ deviceId, uris, positionMs = 0 }) {
    return request('/me/player/play', {
      method: 'PUT',
      query: { device_id: deviceId },
      body: { uris, position_ms: Math.max(0, Math.round(positionMs)) },
    });
  },
  transfer(deviceId, play = false) {
    return request('/me/player', { method: 'PUT', body: { device_ids: [deviceId], play } });
  },
  pause(deviceId) {
    return request('/me/player/pause', { method: 'PUT', query: { device_id: deviceId } });
  },
  /** Turn off Spotify autoplay continuation for our device where possible. */
  setRepeat(deviceId, state = 'off') {
    return request('/me/player/repeat', { method: 'PUT', query: { state, device_id: deviceId } });
  },
};
