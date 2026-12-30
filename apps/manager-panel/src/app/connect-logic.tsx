/**
 * Pure decision logic for cloud provider connections shared across screens.
 */
import {
  resolveDataConnect,
  resolveLinksConnect,
  type CloudConnectPurpose,
  type CloudProvider,
} from '../cloud-connect.js';
import type { Fail, Translate } from '../i18n.js';
import { cloudflareReturn, type CloudflareReturn, type CollectedResult } from '../oauth.js';

/** Cloudflare dashboard page where an account activates R2 once. */
export const CLOUDFLARE_R2_ACTIVATE_URL = 'https://dash.cloudflare.com/?to=/:account/r2/overview';

const RETURN_QUERY_PARAMS = ['cloudflare', 'cloudflare_error', 'google', 'google_error', 'handoff', 'app'] as const;

const CANCEL_CODES: ReadonlySet<string> = new Set([
  'google_authorization_denied',
  'cloudflare_authorization_denied',
  'access_denied',
  'canceled',
  'cancelled',
]);

export interface ConnectUrlReturn {
  readonly provider: CloudProvider;
  readonly purpose: CloudConnectPurpose;
  readonly returned: CloudflareReturn;
}

/**
 * Read a one-shot OAuth connect result from the page query string.
 * Returns null when the URL carries no connect result.
 */
export function readConnectReturn(search: string): ConnectUrlReturn | null {
  const returned = cloudflareReturn(search);
  if (!returned || returned.outcome === 'signed_in') return null;
  const params = new URLSearchParams(search);
  const provider: CloudProvider = params.has('cloudflare') ? 'cloudflare' : 'google';
  const purpose: CloudConnectPurpose = returned.outcome === 'links' ? 'links' : 'backup';
  return { provider, purpose, returned };
}

/** Remove OAuth return query parameters while keeping unrelated params and the URL hash. */
export function cleanConnectReturnUrl(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  for (const key of RETURN_QUERY_PARAMS) params.delete(key);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ''}${hash}`;
}

/** Whether an OAuth error code means the user canceled or declined permission. */
export function isConnectCanceled(code: string): boolean {
  return CANCEL_CODES.has(code);
}

export type ConnectReaction =
  | { readonly kind: 'connected'; readonly provider: CloudProvider; readonly enableBackup: boolean }
  | { readonly kind: 'links' }
  | { readonly kind: 'choose_account' }
  | { readonly kind: 'activate_r2' }
  | { readonly kind: 'canceled' }
  | { readonly kind: 'error'; readonly provider: CloudProvider; readonly code: string };

/** Decide how `ConnectHost` should react to a completed OAuth result. */
export function planConnectReaction(
  provider: CloudProvider,
  purpose: CloudConnectPurpose,
  result: Pick<CollectedResult, 'outcome' | 'code'>,
): ConnectReaction {
  if (purpose === 'links') {
    const resolved = resolveLinksConnect(result);
    if (resolved.kind === 'links') return { kind: 'links' };
    if (isConnectCanceled(resolved.code)) return { kind: 'canceled' };
    return { kind: 'error', provider, code: resolved.code };
  }
  const resolved = resolveDataConnect(provider, result);
  if (resolved.kind === 'connected') return { kind: 'connected', provider: resolved.provider, enableBackup: true };
  if (resolved.kind === 'links') return { kind: 'links' };
  if (resolved.kind === 'choose_account') return { kind: 'choose_account' };
  if (isConnectCanceled(resolved.code)) return { kind: 'canceled' };
  if (resolved.provider === 'cloudflare' && resolved.code === 'cloudflare_r2_not_enabled') {
    return { kind: 'activate_r2' };
  }
  return { kind: 'error', provider: resolved.provider, code: resolved.code };
}

/** Short, user-facing sentence for a failed connection attempt. */
export function connectErrorMessage(t: Translate, fail: Fail, _provider: CloudProvider, code: string): string {
  if (code === 'login_required') return t('connecting.loginRequired');
  if (code === 'google_state_mismatch' || code === 'cloudflare_state_mismatch') return t('connecting.expired');
  if (
    code === 'google_not_available'
    || code === 'google_broker_unavailable'
    || code === 'google_broker_unreachable'
    || code === 'google_broker_busy'
    || code === 'cloudflare_not_available'
  ) {
    return t('connecting.unavailable');
  }
  return fail.of(code || null, null, t('connecting.failed'));
}

/** Display name for a cloud provider. */
export function providerLabel(provider: CloudProvider, t: Translate): string {
  return provider === 'google' ? t('connecting.googleDrive') : t('connecting.cloudflare');
}
