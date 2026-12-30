/**
 * Opening SillyTavern from anywhere in the console:
 * - inside the Android app, hand off to the app's single SillyTavern WebView;
 * - on this machine over plain http and not nested in another site's frame,
 *   open the full-window embedded screen;
 * - otherwise fall back to opening the best reachable address in a new tab.
 */
import type { ConsoleStatus } from '../../../../packages/contracts/src/index.js';
import { framed } from '../oauth.js';
import { reachableAddresses } from '../addresses.js';
import { hasAppChannel, openInApp } from '../app-bridge.js';
import { isThisMachine } from '../hosting.js';
import type { Translate } from '../i18n.js';
import { Refusal, type Manager } from './manager.js';
import type { Place } from './shell.js';

export type LocationLike = Pick<Location, 'hostname' | 'protocol'>;

/** The gateway address on this machine that the embedded iframe loads. */
export function gatewayEmbedUrl(hostname: string, accessPort: number): string {
  const clean = hostname.trim() || '127.0.0.1';
  const host = clean.includes(':') && !clean.startsWith('[') ? `[${clean}]` : clean;
  return `http://${host}:${accessPort}/`;
}

/**
 * Whether this browser can safely frame the local gateway without hitting
 * mixed-content blocking, frame-ancestors refusal, or third-party cookie
 * partitioning.
 */
export function canEmbedInFrame(location: LocationLike, inOuterFrame: boolean): boolean {
  if (inOuterFrame) return false;
  if (location.protocol !== 'http:') return false;
  return isThisMachine(location.hostname);
}

/** Best URL to open SillyTavern in a new tab when framing is not possible. */
export function bestOpenUrl(status: Pick<ConsoleStatus, 'tunnel' | 'security' | 'ports'>, location: Pick<Location, 'hostname'>): string | null {
  const onThisMachine = isThisMachine(location.hostname);
  const addresses = reachableAddresses(
    status.tunnel,
    status.security,
    status.security.networkHost ?? null,
    status.ports.port,
    onThisMachine,
  );
  const tunnel = addresses.find((address) => address.kind === 'tunnel');
  if (tunnel) return tunnel.url;
  const tailscale = status.security.tailscale;
  if (tailscale?.enabled && tailscale.status === 'ready' && tailscale.url) {
    return tailscale.url;
  }
  return addresses[0]?.url ?? null;
}

export interface OpenSillyTavernOptions {
  readonly status: ConsoleStatus;
  readonly call: Manager['call'];
  readonly go: (place: Place) => void;
  readonly say: (text: string) => void;
  readonly t: Translate;
  readonly location?: LocationLike;
  readonly hasApp?: () => boolean;
  readonly openApp?: (url: string) => boolean;
  readonly inFrame?: () => boolean;
  readonly openTab?: (url: string) => void;
}

/**
 * Open SillyTavern from a button such as HomeScreen's "Open SillyTavern".
 * Uses the Android app's native SillyTavern view when available, otherwise
 * navigates to ChatScreen.
 */
export async function openSillyTavern(options: OpenSillyTavernOptions): Promise<void> {
  const {
    status,
    call,
    go,
    say,
    t,
    location = window.location,
    hasApp = hasAppChannel,
    openApp = openInApp,
    inFrame = framed,
    openTab = (url) => { window.open(url, '_blank', 'noopener,noreferrer'); },
  } = options;

  if (hasApp()) {
    // If SillyTavern is not up yet, ChatScreen starts it and hands off once ready.
    if (status.process.status !== 'running') {
      go('chat');
      return;
    }
    try {
      await call('POST', '/api/v1/access/embed-session');
    } catch (error: unknown) {
      say(error instanceof Refusal ? error.message : t('homeview.embedFailed'));
      return;
    }
    const embedUrl = gatewayEmbedUrl(location.hostname, status.security.port);
    if (openApp(embedUrl)) return;
  } else if (status.process.status === 'running' && !canEmbedInFrame(location, inFrame())) {
    // This browser would refuse the frame, so the click opens the tab itself.
    const url = bestOpenUrl(status, location);
    if (url) { openTab(url); return; }
  }

  go('chat');
}
