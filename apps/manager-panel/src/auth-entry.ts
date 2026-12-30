/**
 * Choosing the entry screen and holding the app's own sign-in token.
 *
 * The Android and Windows apps open the console with `#app=<token>`. That
 * token is taken off the address bar before anything renders, kept in memory
 * and `sessionStorage`, and exchanged at `/api/v1/auth/app` before any login
 * screen is shown. If the session expires later (401), the token is exchanged
 * once more before falling back to the login screen.
 */

import type { SetupStatus } from '../../../packages/contracts/src/index.js';

export type EntryScreen = 'app' | 'needsReset' | 'setup' | 'login';

/**
 * Which screen a visitor without a session sees.
 *
 * Priority matters: an app without a password must never look like a fresh
 * server waiting for browser setup, and a server with existing data whose
 * password was lost (`needsReset`) must never offer to create a new install.
 */
export function chooseEntryScreen(
  status: Pick<SetupStatus, 'setupRequired' | 'app' | 'needsReset'>,
): EntryScreen {
  if (status.app) return 'app';
  if (status.needsReset) return 'needsReset';
  if (status.setupRequired) return 'setup';
  return 'login';
}

export type AppTokenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const APP_TOKEN_KEY = 'stm_app_token';
let heldAppToken: string | null = null;

/** Read the token from a `#app=<token>` URL fragment, or null if absent. */
export function readAppTokenFromHash(hash: string): string | null {
  if (!hash.startsWith('#app=')) return null;
  const raw = hash.slice('#app='.length);
  if (!raw) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const trimmed = decoded.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Keep the app token in memory and in `sessionStorage`.
 *
 * Kept in both for the same reason the session token is: a tab reload keeps
 * `sessionStorage`, while a context with storage blocked still keeps the
 * in-memory copy for the life of the page.
 */
export function setAppToken(token: string | null, storage?: AppTokenStorage | null): void {
  heldAppToken = token && token.length > 0 ? token : null;
  try {
    const store = storage === undefined ? globalThis.sessionStorage : storage;
    if (heldAppToken) store?.setItem(APP_TOKEN_KEY, heldAppToken);
    else store?.removeItem(APP_TOKEN_KEY);
  } catch {
    // Storage unavailable; the variable above holds it for this page.
  }
}

export function appToken(storage?: AppTokenStorage | null): string | null {
  if (heldAppToken) return heldAppToken;
  try {
    const store = storage === undefined ? globalThis.sessionStorage : storage;
    const stored = store?.getItem(APP_TOKEN_KEY) ?? null;
    heldAppToken = stored && stored.length > 0 ? stored : null;
  } catch {
    heldAppToken = null;
  }
  return heldAppToken;
}

/**
 * Pull `#app=<token>` out of the current address, store it, and erase the
 * fragment from the browser history so it does not linger in the URL bar or
 * interfere with `#page` navigation.
 */
export function takeAppTokenFromLocation(
  location: Pick<Location, 'pathname' | 'search' | 'hash'>,
  history: Pick<History, 'replaceState'>,
  storage?: AppTokenStorage | null,
): string | null {
  const token = readAppTokenFromHash(location.hash);
  if (!token) return null;
  setAppToken(token, storage);
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  return token;
}

export interface AppAuthSession {
  readonly csrfToken: string;
  readonly token: string | null;
  readonly firstRun: boolean;
  readonly managerPassword: boolean | null;
}

/** Exchange an app token for a console session via `POST /api/v1/auth/app`. */
export async function exchangeAppToken(
  token: string,
  fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init),
): Promise<AppAuthSession | null> {
  try {
    const response = await fetchImpl('/api/v1/auth/app', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null) as {
      session?: { csrfToken?: string };
      token?: string;
      firstRun?: boolean;
      managerPassword?: boolean;
    } | null;
    const csrfToken = payload?.session?.csrfToken;
    if (typeof csrfToken !== 'string' || !csrfToken) return null;
    return {
      csrfToken,
      token: typeof payload?.token === 'string' && payload.token ? payload.token : null,
      firstRun: payload?.firstRun === true,
      managerPassword: typeof payload?.managerPassword === 'boolean' ? payload.managerPassword : null,
    };
  } catch {
    return null;
  }
}

export interface AppReauth {
  /** Try exchanging the held app token once; returns null if unavailable, already tried, or rejected. */
  readonly tryRecover: () => Promise<AppAuthSession | null>;
  /** Mark the current session as working so a future expiry may recover again. */
  readonly markHealthy: () => void;
  readonly attempted: () => boolean;
}

/**
 * Guard against infinite 401 -> `/auth/app` -> 401 loops.
 *
 * Allows one automatic re-exchange after a 401. Only once a subsequent
 * authenticated call actually succeeds (`markHealthy`) is another retry
 * permitted.
 */
export function createAppReauth(options: {
  readonly readToken?: () => string | null;
  readonly exchange?: (token: string) => Promise<AppAuthSession | null>;
} = {}): AppReauth {
  const readToken = options.readToken ?? (() => appToken());
  const exchange = options.exchange ?? ((token) => exchangeAppToken(token));
  let tried = false;
  let pending: Promise<AppAuthSession | null> | null = null;

  return {
    tryRecover: async () => {
      if (pending) return pending;
      if (tried) return null;
      const token = readToken();
      if (!token) return null;
      tried = true;
      pending = exchange(token).finally(() => { pending = null; });
      return pending;
    },
    markHealthy: () => { tried = false; },
    attempted: () => tried,
  };
}
