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
import type { LocaleCode } from '../preferences.js';
import type { Place } from './shell.js';

export type LocationLike = Pick<Location, 'hostname' | 'protocol'>;

const WINDOW_PATH = '/__stm/window';

/** The gateway tools window on this machine that the embedded iframe or app WebView loads. */
export function gatewayEmbedUrl(hostname: string, accessPort: number): string {
  const clean = hostname.trim() || '127.0.0.1';
  const host = clean.includes(':') && !clean.startsWith('[') ? `[${clean}]` : clean;
  return `http://${host}:${accessPort}${WINDOW_PATH}`;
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

/** Best URL to open SillyTavern's tools window in a new tab when framing is not possible. */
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
  if (tunnel) return `${tunnel.url.replace(/\/$/u, '')}${WINDOW_PATH}`;
  const tailscale = status.security.tailscale;
  if (tailscale?.enabled && tailscale.status === 'ready' && tailscale.url) {
    return `${tailscale.url.replace(/\/$/u, '')}${WINDOW_PATH}`;
  }
  const first = addresses[0];
  if (!first) return null;
  if (first.kind === 'local') {
    return gatewayEmbedUrl(location.hostname, status.security.port);
  }
  return `${first.url.replace(/\/$/u, '')}${WINDOW_PATH}`;
}

/** The same page in the language the console is in; without it the browser's own is used. */
export function inLanguage(url: string, locale: LocaleCode): string {
  return `${url}?lang=${locale}`;
}

export interface OpenSillyTavernOptions {
  readonly status: ConsoleStatus;
  readonly call: Manager['call'];
  readonly go: (place: Place) => void;
  readonly say: (text: string) => void;
  readonly t: Translate;
  readonly locale: LocaleCode;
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
 *
 * True when SillyTavern opened over or beside this page, which then stays as it
 * is and is what the person comes back to.
 */
export async function openSillyTavern(options: OpenSillyTavernOptions): Promise<boolean> {
  const {
    status,
    call,
    go,
    say,
    t,
    locale,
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
      return false;
    }
    try {
      await call('POST', '/api/v1/access/embed-session');
    } catch (error: unknown) {
      say(error instanceof Refusal ? error.message : t('homeview.embedFailed'));
      return false;
    }
    const embedUrl = inLanguage(gatewayEmbedUrl(location.hostname, status.security.port), locale);
    if (openApp(embedUrl)) return true;
  } else if (status.process.status === 'running' && !canEmbedInFrame(location, inFrame())) {
    // The tab asks for the PIN, and without one it is a door nobody can open.
    if (!status.security.passwordConfigured) {
      say(t('access.pinRequiredTitle'));
      go('access');
      return false;
    }
    // This browser would refuse the frame, so the click opens the tab itself.
    const url = bestOpenUrl(status, location);
    if (url) { openTab(inLanguage(url, locale)); return true; }
  }

  go('chat');
  return false;
}
