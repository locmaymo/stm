/**
 * Pure state selection, validation, and search helpers for Settings, Tune, and
 * Advanced screens.
 */
import {
  availableUpdate,
  foldForSearch,
  type AvailableUpdate,
  type ConfigDocument,
  type Installation,
  type OnlineState,
  type PortSettings,
  type R2Config,
  type SaverState,
  type TunnelState,
  type VersionOption,
} from '../../../../packages/contracts/src/index.js';
import type { MessageKey } from '../i18n.js';
import type { ProxyProblem } from '../proxy-address.js';
import type { PushSupport } from '../push.js';
import { shownHostAddress } from './access-model.js';
import { Refusal } from './manager.js';

export type ReplyNotificationMode = 'android' | 'push' | 'blocked' | 'hidden';

export const LOWEST_PORT = 1024;
export const HIGHEST_PORT = 65535;
export const KEEP_ONLINE_INTERVALS = [5, 10, 15, 30, 60] as const;

/** Strip a leading `v` before numeric release tags (`v1.13.5` -> `1.13.5`). */
export function cleanVersionLabel(raw: string): string {
  return raw.replace(/^v(?=\d)/u, '');
}

/** Find the currently active ready installation, if any. */
export function activeReadyInstallation(
  installations: readonly Installation[] | undefined,
  activeInstallationId: string | null | undefined,
): Installation | null {
  if (!installations) return null;
  const active = installations.find((item) => item.id === activeInstallationId && item.status === 'ready');
  return active ?? installations.find((item) => item.status === 'ready') ?? null;
}

/** Which SillyTavern version string to display on the Settings row, or empty until loaded. */
export function activeVersionLabel(
  installations: readonly Installation[] | undefined,
  activeInstallationId: string | null | undefined,
  config: ConfigDocument | null,
): string {
  const active = activeReadyInstallation(installations, activeInstallationId)
    ?? installations?.find((item) => item.id === activeInstallationId);
  const raw = active?.resolvedRef ?? config?.runtimeRef ?? '';
  return raw ? cleanVersionLabel(raw) : '';
}

/** Newer SillyTavern release available for the installed copy, or null. */
export function sillyTavernUpdate(
  versions: readonly VersionOption[] | undefined,
  installations: readonly Installation[] | undefined,
  activeInstallationId: string | null | undefined,
): AvailableUpdate | null {
  if (!versions) return null;
  const active = activeReadyInstallation(installations, activeInstallationId);
  return availableUpdate(versions, active);
}

/** `config.yaml`, or `config.yml` when that is what the runtime wrote. */
export function configFileName(path: string | null | undefined): string {
  if (!path) return 'config.yaml';
  return path.split(/[\\/]/u).at(-1) || 'config.yaml';
}

/** Show memory saver automatically when the server turned it on or gave a reason for it. */
export function shouldShowSaver(saver: SaverState | null): boolean {
  return saver !== null && (saver.enabled || saver.reason !== null);
}

/** Extra explanation for why RAM saver is active or locked. */
export function saverReasonKey(saver: SaverState): MessageKey | null {
  if (saver.source === 'environment') return 'machineview.saverFromEnv';
  if (saver.reason === 'inMemory') return 'machineview.saverInMemory';
  if (saver.reason === 'lowDisk') return 'machineview.saverLowDisk';
  return null;
}

/** Show keep-awake only when the address indicates STM runs on a remote server. */
export function shouldShowKeepOnline(online: OnlineState | null): boolean {
  if (!online) return false;
  if (shownHostAddress(online.hostAddress) !== null) return true;
  return online.source !== 'local' && shownHostAddress(online.address) !== null;
}

/** Offered keep-awake intervals, preserving a custom stored value if present. */
export function keepOnlineIntervals(currentMinutes: number | null | undefined): readonly number[] {
  if (typeof currentMinutes !== 'number' || !Number.isInteger(currentMinutes) || currentMinutes <= 0) {
    return KEEP_ONLINE_INTERVALS;
  }
  if ((KEEP_ONLINE_INTERVALS as readonly number[]).includes(currentMinutes)) {
    return KEEP_ONLINE_INTERVALS;
  }
  return [...KEEP_ONLINE_INTERVALS, currentMinutes].sort((left, right) => left - right);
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

export interface PortValidationError {
  readonly key: MessageKey;
  readonly params: Readonly<Record<string, string | number>>;
}

/** Validate a typed SillyTavern port number against range and reserved manager ports. */
export function validateSillyTavernPort(
  raw: string,
  reserved: PortSettings['reserved'],
): PortValidationError | null {
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) {
    return { key: 'advancedview.portInvalid', params: { lowest: LOWEST_PORT, highest: HIGHEST_PORT } };
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < LOWEST_PORT || port > HIGHEST_PORT) {
    return { key: 'advancedview.portInvalid', params: { lowest: LOWEST_PORT, highest: HIGHEST_PORT } };
  }
  if (port === reserved.manager) {
    return { key: 'advancedview.portTakenByManager', params: { port } };
  }
  if (port === reserved.access) {
    return { key: 'advancedview.portTakenByAccess', params: { port } };
  }
  return null;
}

/** Case- and diacritic-insensitive search matcher for Tune settings. */
export function matchesTuneQuery(query: string, keywords: string): boolean {
  const needle = foldForSearch(query);
  if (needle === '') return true;
  return foldForSearch(keywords).includes(needle);
}

/** Whether the typed confirmation word authorizes wiping local data. */
export function isResetConfirmationReady(typed: string): boolean {
  const folded = foldForSearch(typed);
  return folded === 'xoa' || folded === 'xoa het' || folded === 'erase' || folded === 'delete';
}
