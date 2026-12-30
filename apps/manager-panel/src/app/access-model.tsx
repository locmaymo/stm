import type { AccessGatewayState, TailscaleAccess, TunnelState } from '../../../../packages/contracts/src/index.js';
import { publicLinks } from '../addresses.js';
import { isLocalHostname } from '../hosting.js';

export type AccessWay = 'wifi' | 'tailscale' | 'tunnel';

export interface PublicLinkView {
  readonly wanted: boolean;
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

/** Derive temporary and fixed public link state from the tunnel snapshot. */
export function resolvePublicLinks(tunnel: TunnelState): PublicLinkView {
  const wanted = tunnel.mode !== 'off';
  const links = publicLinks(tunnel);
  const fixedUrl = links.find((link) => link.kind === 'fixed')?.url ?? null;
  const hiddenFixedUrl = fixedUrl === null && tunnel.linkPreference?.showFixed === false && tunnel.proxyUrl
    ? tunnel.proxyUrl
    : null;
  const fixedPreferred = tunnel.linkPreference?.preferred === 'fixed' && tunnel.linkPreference.showFixed !== false;
  const fixedPending = wanted && fixedUrl === null && tunnel.proxyPending === true;
  const error = tunnel.error ?? null;
  const opening = wanted && !tunnel.url && !error;
  return {
    wanted,
    tempUrl: tunnel.url,
    fixedUrl,
    hiddenFixedUrl,
    fixedPreferred,
    fixedPending,
    opening,
    error,
  };
}
