import type {
  ConfigDocument, Installation, OnlineState, R2Config, SaverState, TunnelState,
} from '../../../../packages/contracts/src/index.js';
import type { MessageKey } from '../i18n.js';
import type { ProxyProblem } from '../proxy-address.js';
import type { PushSupport } from '../push.js';
import { shownHostAddress } from './access-model.js';
import { Refusal } from './manager.js';

export type ReplyNotificationMode = 'android' | 'push' | 'blocked' | 'hidden';

/** Which version string to display on the Settings row, or empty until loaded. */
export function activeVersionLabel(
  installations: readonly Installation[] | undefined,
  activeInstallationId: string | null | undefined,
  config: ConfigDocument | null,
): string {
  const active = installations?.find((item) => item.id === activeInstallationId)
    ?? installations?.find((item) => item.status === 'ready');
  return active?.resolvedRef ?? config?.runtimeRef ?? '';
}

/** `config.yaml`, or `config.yml` when that is what the runtime wrote. */
export function configFileName(path: string | null | undefined): string {
  if (!path) return 'config.yaml';
  return path.split(/[\\/]/u).at(-1) || 'config.yaml';
}

/** Show memory saver only when the server turned it on or gave a reason for it. */
export function shouldShowSaver(saver: SaverState | null): boolean {
  return saver !== null && (saver.enabled || saver.reason !== null);
}

/** Extra explanation for why memory saver is active or locked. */
export function saverReasonKey(saver: SaverState): MessageKey | null {
  if (saver.source === 'environment') return 'settingsview.saverFromEnv';
  if (saver.reason === 'inMemory') return 'settingsview.saverInMemory';
  if (saver.reason === 'lowDisk') return 'settingsview.saverLowDisk';
  return null;
}

/** Show keep-awake only when the address indicates STM runs on a remote server. */
export function shouldShowKeepOnline(online: OnlineState | null): boolean {
  if (!online) return false;
  if (shownHostAddress(online.hostAddress) !== null) return true;
  return online.source !== 'local' && shownHostAddress(online.address) !== null;
}

/** Show Cloudflare disconnect here only when Cloudflare is connected for fixed links. */
export function shouldShowCloudflareDisconnect(
  r2Config: R2Config | null,
  tunnel: Pick<TunnelState, 'proxyUrl'>,
  managerTunnel: Pick<TunnelState, 'proxyUrl'>,
): boolean {
  if (!r2Config) return false;
  const cf = r2Config.cloudflare ?? null;
  const connected = Boolean((cf && cf.state !== 'disconnected') || tunnel.proxyUrl || managerTunnel.proxyUrl);
  const usedForBackups = r2Config.mode === 'cloudflare' && r2Config.configured;
  return connected && !usedForBackups;
}

/** Decide how reply notifications should be presented on this device. */
export function replyNotificationMode(hasAppBridge: boolean, support: PushSupport): ReplyNotificationMode {
  if (hasAppBridge) return 'android';
  if (support === 'ready') return 'push';
  if (support === 'blocked') return 'blocked';
  return 'hidden';
}

/** Whether opening remote STM was refused because no manager password exists yet. */
export function isPasswordRequiredError(error: unknown): boolean {
  return error instanceof Refusal
    && error.status === 409
    && (error.code === 'password_required' || error.code === 'manager_password_required');
}

/** Map a proxy validation problem to its locale key. */
export function proxyProblemKey(problem: ProxyProblem): MessageKey {
  if (problem === 'scheme') return 'settingsview.proxyBadScheme';
  if (problem === 'port') return 'settingsview.proxyBadPort';
  return 'settingsview.proxyBadHost';
}
