/**
 * One shared flow for connecting Google Drive or Cloudflare from anywhere in
 * the panel: the first-run screen, the Data page, the temporary-storage
 * warning, and the fixed-links button.
 *
 * In the phone and desktop apps the OAuth flow runs in the system browser
 * while the app stays on this page, so every connect must remember the pending
 * handoff (`rememberSignIn`) and poll for its result (`collectCloudflareResult`)
 * — and resume any waiting handoff if the page was recreated while away.
 */

import {
  collectCloudflareResult,
  forgetSignIn,
  framed,
  inStmApp,
  openReturnWindow,
  popupsBlocked,
  rememberSignIn,
  waitingSignIns,
  whenAbandoned,
  type CollectedResult,
  type SignInStorage,
  type WaitingSignIn,
} from './oauth.js';
import { apiFetch } from './session.js';

export type CloudProvider = 'google' | 'cloudflare';
export type CloudConnectPurpose = 'backup' | 'links';

export function connectEndpoint(
  provider: CloudProvider,
  purpose: CloudConnectPurpose,
  handoff: boolean,
): string {
  const params = new URLSearchParams();
  if (provider === 'cloudflare' && purpose === 'links') params.set('for', 'links');
  if (handoff) params.set('handoff', '1');
  const query = params.toString();
  return `/api/v1/r2/${provider}/connect${query ? `?${query}` : ''}`;
}

export interface CloudConnectDeps {
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly inFrame?: boolean;
  readonly inApp?: boolean;
  readonly isPopupsBlocked?: () => boolean;
  readonly openWindow?: () => Window | null;
  readonly assign?: (url: string) => void;
  readonly remember?: (signIn: WaitingSignIn) => void;
  readonly forget?: (handoff?: string) => void;
  readonly collect?: typeof collectCloudflareResult;
  readonly watchAbandoned?: typeof whenAbandoned;
  readonly now?: () => number;
}

export interface StartCloudConnectOptions {
  readonly provider: CloudProvider;
  readonly purpose?: CloudConnectPurpose;
  readonly setup?: boolean;
  readonly csrfToken: string;
  readonly onResult: (result: CollectedResult) => void;
  readonly onLost?: () => void;
  readonly onAbandoned?: () => void;
  readonly onHandOver?: (url: string) => void;
  readonly onError: (payload: unknown) => void;
  readonly deps?: CloudConnectDeps;
}

/**
 * Start connecting Google Drive or Cloudflare, returning a stop callback for
 * any background handoff polling (or null when navigation replaced the page or
 * the request failed).
 */
export async function startCloudConnect(
  options: StartCloudConnectOptions,
): Promise<(() => void) | null> {
  const {
    provider,
    purpose = 'backup',
    setup = false,
    csrfToken,
    onResult,
    onLost,
    onAbandoned,
    onHandOver,
    onError,
    deps = {},
  } = options;
  const fetchImpl = deps.fetchImpl ?? apiFetch;
  const inFrame = deps.inFrame ?? framed();
  const inApp = deps.inApp ?? inStmApp();
  const isBlocked = deps.isPopupsBlocked ?? popupsBlocked;
  const openWindow = deps.openWindow ?? openReturnWindow;
  const assign = deps.assign ?? ((url: string) => { window.location.assign(url); });
  const remember = deps.remember ?? rememberSignIn;
  const forget = deps.forget ?? forgetSignIn;
  const collect = deps.collect ?? collectCloudflareResult;
  const watchAbandoned = deps.watchAbandoned ?? whenAbandoned;
  const now = deps.now ?? Date.now;

  const needsHandoff = inFrame || inApp;
  // Open the popup synchronously on the click before awaiting the request so
  // browsers do not block it as an unsolicited pop-up.
  const tab = inFrame && !isBlocked() ? openWindow() : null;

  try {
    const response = await fetchImpl(connectEndpoint(provider, purpose, needsHandoff), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-csrf-token': csrfToken },
    });
    const payload = await response.json().catch(() => null) as {
      url?: string;
      handoff?: string;
      error?: { message?: string };
    } | null;
    if (!response.ok || !payload?.url) {
      tab?.close();
      onError(payload);
      return null;
    }
    if (!needsHandoff) {
      assign(payload.url);
      return null;
    }

    let stopAll: (() => void) | null = null;
    if (payload.handoff) {
      const signIn: WaitingSignIn = {
        handoff: payload.handoff,
        setup,
        provider,
        purpose,
        startedAt: now(),
      };
      remember(signIn);
      let stopWatch: (() => void) | null = null;
      const stopCollect = collect(
        signIn.handoff,
        (result) => {
          stopWatch?.();
          forget(signIn.handoff);
          onResult(result);
        },
        {
          lost: () => {
            stopWatch?.();
            forget(signIn.handoff);
            onLost?.();
          },
        },
      );
      if (tab) {
        stopWatch = watchAbandoned(tab, () => {
          stopCollect();
          forget(signIn.handoff);
          onAbandoned?.();
        });
      }
      stopAll = () => {
        stopCollect();
        stopWatch?.();
      };
    }

    if (tab) {
      tab.location.href = payload.url;
      return stopAll;
    }
    if (inApp) {
      assign(payload.url);
      return stopAll;
    }
    onHandOver?.(payload.url);
    return stopAll;
  } catch {
    tab?.close();
    onError(null);
    return null;
  }
}

export interface ResumeCloudConnectsOptions {
  readonly match: (signIn: WaitingSignIn) => boolean;
  readonly onResult: (signIn: WaitingSignIn, result: CollectedResult) => void;
  readonly onLost?: (signIn: WaitingSignIn) => void;
  readonly deps?: {
    readonly list?: () => readonly WaitingSignIn[];
    readonly forget?: (handoff?: string) => void;
    readonly collect?: typeof collectCloudflareResult;
    readonly storage?: SignInStorage;
    readonly now?: () => number;
  };
}

/**
 * Resume polling for any in-flight connections that survived a page reload
 * (for example, Android recreating the WebView while the user signed in via
 * Chrome). Returns a cleanup callback that stops polling without discarding
 * still-pending handoffs from storage.
 */
export function resumeCloudConnects(options: ResumeCloudConnectsOptions): () => void {
  const { match, onResult, onLost, deps = {} } = options;
  const now = deps.now ?? Date.now;
  const list = deps.list ?? (() => waitingSignIns(now(), deps.storage));
  const forget = deps.forget ?? ((handoff?: string) => forgetSignIn(handoff, deps.storage));
  const collect = deps.collect ?? collectCloudflareResult;

  const stops: Array<() => void> = [];
  for (const signIn of list()) {
    if (!match(signIn)) continue;
    stops.push(collect(
      signIn.handoff,
      (result) => {
        forget(signIn.handoff);
        onResult(signIn, result);
      },
      {
        lost: () => {
          forget(signIn.handoff);
          onLost?.(signIn);
        },
      },
    ));
  }
  return () => {
    for (const stop of stops) stop();
  };
}

export type FirstRunConnectOutcome =
  | { readonly kind: 'done'; readonly openConnect: boolean }
  | { readonly kind: 'error'; readonly provider: CloudProvider; readonly code: string };

/** Decide how the first-run screen reacts to a completed connect handoff. */
export function resolveFirstRunConnect(
  provider: CloudProvider,
  result: Pick<CollectedResult, 'outcome' | 'code'>,
): FirstRunConnectOutcome {
  if (result.outcome === 'connected' || result.outcome === 'links') {
    return { kind: 'done', openConnect: false };
  }
  if (result.outcome === 'choose_account') {
    return { kind: 'done', openConnect: true };
  }
  return { kind: 'error', provider, code: result.code };
}

export type DataConnectOutcome =
  | { readonly kind: 'connected'; readonly provider: CloudProvider }
  | { readonly kind: 'links' }
  | { readonly kind: 'choose_account' }
  | { readonly kind: 'error'; readonly provider: CloudProvider; readonly code: string };

/** Decide how the Data page reacts to a completed Google or Cloudflare connect. */
export function resolveDataConnect(
  provider: CloudProvider,
  result: Pick<CollectedResult, 'outcome' | 'code'>,
): DataConnectOutcome {
  if (result.outcome === 'connected') return { kind: 'connected', provider };
  if (provider === 'cloudflare' && result.outcome === 'links') return { kind: 'links' };
  if (provider === 'cloudflare' && result.outcome === 'choose_account') return { kind: 'choose_account' };
  return { kind: 'error', provider, code: result.code };
}

export type LinksConnectOutcome =
  | { readonly kind: 'links' }
  | { readonly kind: 'error'; readonly code: string };

/** Decide how the fixed-links flow reacts to a completed Cloudflare connect. */
export function resolveLinksConnect(
  result: Pick<CollectedResult, 'outcome' | 'code'>,
): LinksConnectOutcome {
  if (result.outcome === 'links') return { kind: 'links' };
  return { kind: 'error', code: result.code };
}
