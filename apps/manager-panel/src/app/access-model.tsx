/**
 * Pure view models for AccessScreen: active QR ways, public Quick/Worker/Named
 * link state, custom domain validation, and device sync merging.
 */
import type {
  AccessGatewayState,
  AccessLinkKind,
  DevicesStatus,
  R2Config,
  TailscaleAccess,
  TunnelMode,
  TunnelState,
} from '../../../../packages/contracts/src/index.js';
import { publicLinks } from '../addresses.js';
import { isLocalHostname } from '../hosting.js';
import type { MessageKey, Translate } from '../i18n.js';

export type AccessStorage = Pick<Storage, 'getItem' | 'setItem'>;

export type AccessWay = 'wifi' | 'tailscale' | 'tunnel';

const CUSTOM_DOMAIN_STORAGE_KEY = 'stm-custom-domain';
const DIRECT_HIDDEN_STORAGE_KEY = 'stm-access-hide-direct';

export interface PublicLinkView {
  readonly mode: TunnelMode;
  readonly wanted: boolean;
  readonly running: boolean;
  readonly tempUrl: string | null;
  readonly fixedUrl: string | null;
  /** Fixed link exists on the server, but the reader hid it earlier. */
  readonly hiddenFixedUrl: string | null;
  readonly fixedPreferred: boolean;
  readonly fixedPending: boolean;
  readonly opening: boolean;
  readonly error: string | null;
}

export interface TailscaleView {
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly url: string | null;
}

export interface ActiveQrWay {
  readonly id: AccessWay;
  readonly labelKey: MessageKey;
  readonly captionKey: MessageKey;
  readonly url: string;
}

export interface VisiblePublicLinks {
  readonly showDirect: boolean;
  readonly showFixed: boolean;
  readonly canHideDirect: boolean;
  readonly canHideFixed: boolean;
  readonly preferred: AccessLinkKind;
  readonly primaryUrl: string | null;
}

/** The local Wi-Fi address for SillyTavern's gateway, or null when offline. */
export function wifiAddress(security: Pick<AccessGatewayState, 'networkHost' | 'port'>): string | null {
  return security.networkHost ? `http://${security.networkHost}:${security.port}` : null;
}

/** The server's own public address when it is not this machine or its LAN. */
export function shownHostAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  try {
    return isLocalHostname(new URL(address).hostname) ? null : address;
  } catch {
    return null;
  }
}

/** Normalize the optional Tailscale block from status into a view model. */
export function tailscaleView(tailscale: TailscaleAccess | undefined): TailscaleView {
  const enabled = tailscale?.enabled === true;
  const url = tailscale?.status === 'ready' && tailscale.url ? tailscale.url : null;
  return { enabled, ready: url !== null, url };
}

/** Derive Quick, Fixed Worker, and Named Tunnel link state from the tunnel snapshot. */
export function resolvePublicLinks(tunnel: TunnelState): PublicLinkView {
  const wanted = tunnel.mode !== 'off';
  const running = tunnel.status === 'running';
  const error = tunnel.error ?? null;
  const live = wanted && running && !error;
  const fixedPending = wanted && tunnel.mode === 'quick' && !error && tunnel.proxyPending === true;
  const links = live ? publicLinks(tunnel) : [];
  const fixedUrl = live && tunnel.mode === 'quick' && !fixedPending
    ? (links.find((link) => link.kind === 'fixed')?.url ?? null)
    : null;
  const hiddenFixedUrl = live && fixedUrl === null && !fixedPending && tunnel.linkPreference?.showFixed === false && tunnel.proxyUrl
    ? tunnel.proxyUrl
    : null;
  const fixedPreferred = tunnel.linkPreference?.preferred === 'fixed' && tunnel.linkPreference.showFixed !== false;
  const tempUrl = live && tunnel.mode === 'quick' ? tunnel.url : null;
  const opening = wanted && !error && (tunnel.mode === 'named' ? !running : !running || !tunnel.url);
  return {
    mode: tunnel.mode,
    wanted,
    running,
    tempUrl,
    fixedUrl,
    hiddenFixedUrl,
    fixedPreferred,
    fixedPending,
    opening,
    error,
  };
}

/** Decide which of the direct and fixed public links are visible and which is primary. */
export function visiblePublicLinks(pub: PublicLinkView, hideDirect: boolean): VisiblePublicLinks {
  const hasDirect = pub.tempUrl !== null;
  const hasFixed = pub.fixedUrl !== null;
  // Never hide the only available link.
  const showDirect = hasDirect && (!hideDirect || !hasFixed);
  const showFixed = hasFixed;
  const preferred: AccessLinkKind = showFixed && (pub.fixedPreferred || !showDirect) ? 'fixed' : 'tunnel';
  const primaryUrl = preferred === 'fixed'
    ? (pub.fixedUrl ?? pub.tempUrl)
    : (pub.tempUrl ?? pub.fixedUrl);
  return {
    showDirect,
    showFixed,
    canHideDirect: showDirect && showFixed,
    canHideFixed: showFixed && hasDirect,
    preferred,
    primaryUrl,
  };
}

/** Build the ordered list of active sharing ways that have a scannable URL right now. */
export function activeQrWays(input: {
  readonly lan: boolean;
  readonly lanUrl: string | null;
  readonly lanError?: string | null;
  readonly tailscale: TailscaleView;
  readonly pub: PublicLinkView;
  readonly publicPrimaryUrl: string | null;
  readonly customDomain: string;
  readonly opening?: boolean;
}): readonly ActiveQrWay[] {
  const ways: ActiveQrWay[] = [];
  if (input.lan && input.lanUrl && !input.lanError) {
    ways.push({
      id: 'wifi',
      labelKey: 'access.wifi',
      captionKey: 'access.qrWifiCaption',
      url: input.lanUrl,
    });
  }
  if (input.tailscale.enabled && input.tailscale.ready && input.tailscale.url) {
    ways.push({
      id: 'tailscale',
      labelKey: 'access.tailscale',
      captionKey: 'access.qrTailscaleCaption',
      url: input.tailscale.url,
    });
  }
  if (input.pub.wanted && input.pub.running && !input.pub.error && !input.opening) {
    const onlineUrl = input.pub.mode === 'named'
      ? (input.customDomain ? `https://${input.customDomain}` : null)
      : input.publicPrimaryUrl;
    if (onlineUrl) {
      ways.push({
        id: 'tunnel',
        labelKey: 'access.online',
        captionKey: 'access.qrOnlineCaption',
        url: onlineUrl,
      });
    }
  }
  return ways;
}

/** True when `href` points at this machine's SillyTavern or gateway loopback port. */
export function isLocalTavernLink(href: string, sillyTavernPort: number, accessPort?: number): boolean {
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
    const port = parsed.port ? Number(parsed.port) : 80;
    return port === sillyTavernPort || (accessPort !== undefined && port === accessPort);
  } catch {
    return false;
  }
}

/** Pick the active QR way to display, keeping the user's choice while it stays active. */
export function pickQrWay(ways: readonly ActiveQrWay[], selected: AccessWay | null): ActiveQrWay | null {
  if (ways.length === 0) return null;
  if (selected) {
    const match = ways.find((way) => way.id === selected);
    if (match) return match;
  }
  return ways[0] ?? null;
}

/** Strip scheme and path from a custom domain input and validate its hostname syntax. */
export function normalizeCustomDomain(raw: string): { readonly ok: true; readonly domain: string } | { readonly ok: false } {
  const cleaned = raw.trim().replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '').toLowerCase();
  if (cleaned === '') return { ok: true, domain: '' };
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/iu.test(cleaned)) {
    return { ok: false };
  }
  return { ok: true, domain: cleaned };
}

export function readSavedCustomDomain(storage?: AccessStorage | null): string {
  try {
    const raw = storage?.getItem(CUSTOM_DOMAIN_STORAGE_KEY) ?? '';
    const parsed = normalizeCustomDomain(raw);
    return parsed.ok ? parsed.domain : '';
  } catch {
    return '';
  }
}

export function saveCustomDomain(domain: string, storage?: AccessStorage | null): void {
  try {
    if (!storage) return;
    storage.setItem(CUSTOM_DOMAIN_STORAGE_KEY, domain);
  } catch {
    // Private browsing or blocked storage.
  }
}

export function readHideDirectLink(storage?: AccessStorage | null): boolean {
  try {
    return storage?.getItem(DIRECT_HIDDEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveHideDirectLink(hidden: boolean, storage?: AccessStorage | null): void {
  try {
    if (!storage) return;
    storage.setItem(DIRECT_HIDDEN_STORAGE_KEY, hidden ? '1' : '0');
  } catch {
    // Private browsing or blocked storage.
  }
}

/** Keep whichever DevicesStatus snapshot was checked more recently. */
export function mergeDevicesStatus(
  live: DevicesStatus | null | undefined,
  checked: DevicesStatus | null,
): DevicesStatus | null {
  const current = live ?? null;
  if (!checked) return current;
  if (!current) return checked;
  const liveAt = current.checkedAt ? Date.parse(current.checkedAt) : 0;
  const checkedAt = checked.checkedAt ? Date.parse(checked.checkedAt) : 0;
  return liveAt > checkedAt ? current : checked;
}

/** Name of the active cloud backup store for the Your Devices hint, or null when unconfigured. */
export function storeDisplayName(config: R2Config | null | undefined, t: Translate): string | null {
  if (!config || !config.configured || !config.enabled) return null;
  if (config.mode === 'google') return t('dataview.googleDrive');
  if (config.mode === 'cloudflare') return t('dataview.cloudflareR2');
  return t('dataview.s3Store');
}
