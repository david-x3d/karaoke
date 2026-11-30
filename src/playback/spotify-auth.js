// Spotify Authorization Code + PKCE (no client secret; the client ID is public).
// Redirect URI must be http://127.0.0.1:<port>/callback (Spotify rejects "localhost").
import { local } from '../core/persist.js';
import { t } from '../core/i18n.js';

const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
];

const K_CLIENT = 'spotify.clientId';
const K_TOKENS = 'spotify.tokens';
const K_PKCE = 'spotify.pkce';

export const redirectUri = () => `${location.origin}/callback`;

export function getClientId() { return local.get(K_CLIENT); }
export function setClientId(id) { local.set(K_CLIENT, String(id || '').trim()); }
export const isValidClientId = (id) => /^[0-9a-f]{32}$/i.test(String(id || '').trim());

function getTokens() { return local.get(K_TOKENS); }
function setTokens(t) { local.set(K_TOKENS, t); }

export function hasSession() {
  const tok = getTokens();
  return !!(tok && (tok.refresh_token || tok.expires_at > Date.now()));
}

/** Loopback-IP origin check: Spotify only allows http on 127.0.0.1 / [::1]. */
export function originProblem() {
  if (location.protocol === 'file:') return 'file';
  if (location.protocol === 'http:' && !/^(127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return 'host';
  return null;
}

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function randomString(len = 64) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** Redirects the browser to Spotify's consent screen. */
export async function login(clientId = getClientId()) {
  if (!isValidClientId(clientId)) throw new Error(t('spotify.invalidClientId'));
  setClientId(clientId);
  const verifier = randomString(64);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomString(16);
  local.set(K_PKCE, { verifier, state, returnTo: location.pathname === '/callback' ? '/' : location.pathname + location.search });
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
    scope: SCOPES.join(' '),
  });
  location.assign(`${AUTH_URL}?${params}`);
}

/**
 * If we're on /callback, finish the PKCE exchange.
 * @returns {Promise<{ok:boolean, error?:string}|null>} null when not a callback
 */
export async function handleCallback() {
  if (location.pathname !== '/callback') return null;
  const params = new URLSearchParams(location.search);
  const pkce = local.get(K_PKCE);
  local.remove(K_PKCE);
  const finish = (res) => {
    history.replaceState(null, '', pkce?.returnTo || '/');
    return res;
  };
  if (params.get('error')) {
    const e = params.get('error');
    return finish({ ok: false, error: e === 'access_denied' ? t('spotify.accessDenied') : t('spotify.authError', { message: e }) });
  }
  const code = params.get('code');
  if (!code || !pkce || params.get('state') !== pkce.state) {
    return finish({ ok: false, error: t('spotify.stateMismatch') });
  }
  try {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri(),
        client_id: getClientId(),
        code_verifier: pkce.verifier,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return finish({ ok: false, error: describeTokenError(json) });
    storeTokenResponse(json);
    return finish({ ok: true });
  } catch (err) {
    return finish({ ok: false, error: t('spotify.unreachable', { message: err.message }) });
  }
}

function describeTokenError(json) {
  const d = json?.error_description || json?.error || t('spotify.unknownError');
  if (/redirect/i.test(d)) return t('spotify.redirectMismatch', { uri: redirectUri() });
  if (/client/i.test(d)) return t('spotify.badClient');
  return t('spotify.loginFailed', { message: d });
}

function storeTokenResponse(json) {
  const prev = getTokens() || {};
  setTokens({
    access_token: json.access_token,
    // Spotify may or may not rotate the refresh token; keep the old one if absent.
    refresh_token: json.refresh_token || prev.refresh_token,
    expires_at: Date.now() + (json.expires_in || 3600) * 1000,
    scope: json.scope || prev.scope,
  });
}

let refreshing = null;
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const tok = getTokens();
    if (!tok?.refresh_token) throw Object.assign(new Error(t('spotify.notSignedIn')), { code: 'NO_SESSION' });
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: getClientId() }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (json?.error === 'invalid_grant' || res.status === 400) {
        local.remove(K_TOKENS);
        throw Object.assign(new Error(t('spotify.sessionExpired')), { code: 'NO_SESSION' });
      }
      throw new Error(t('spotify.refreshFailed', { status: res.status }));
    }
    storeTokenResponse(json);
    return getTokens().access_token;
  })();
  try { return await refreshing; } finally { refreshing = null; }
}

/** Returns a valid access token, refreshing if it expires within 60s. */
export async function getToken({ force = false } = {}) {
  const tok = getTokens();
  if (!tok) throw Object.assign(new Error(t('spotify.notSignedIn')), { code: 'NO_SESSION' });
  if (!force && tok.access_token && tok.expires_at - Date.now() > 60_000) return tok.access_token;
  return refresh();
}

export function logout() {
  local.remove(K_TOKENS);
}
