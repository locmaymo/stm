/**
 * Pure view models for HomeScreen: hero status, summary rows, and the
 * prioritized top notice queue (at most two cards at once).
 */
import {
  availableUpdate, machineName,
  type BackupHealth, type BackupManifest, type ConsoleStatus, type Installation, type Job,
  type LegalReview, type ManagerRelease, type ManagerUpdateStatus, type OtherDevice,
  type ProcessState, type ProcessStatus, type VersionOption,
} from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime, latestBackupAt, selectBackupHealthView } from '../backup-health.js';
import type { CloudProvider } from '../cloud-connect.js';
import { latestProfileChats } from '../devices.js';
import type { Fail, Translate } from '../i18n.js';
import { activeInstallProgress, isInstallStoppable, type InstallProgressView } from '../install-ui.js';
import type { LocaleCode } from '../preferences.js';
import { shouldShowManagerRelease } from '../updates.js';
import type { Tone } from './kit.js';
import type { Resources } from './manager.js';

/** Never crowd the overview with more than two cards above the hero. */
export const MAX_HOME_NOTICES = 2;

export type OptimisticProcess = 'starting' | 'stopping' | null;

export interface ProcessHeroView {
  readonly status: ProcessStatus;
  readonly markState: 'running' | 'stopped' | 'busy';
  readonly tone: Tone;
  readonly label: string;
  readonly error: string | null;
  readonly canStop: boolean;
}

/** Combine server process state with an optimistic click transition. */
export function resolveProcessStatus(server: ProcessStatus, optimistic: OptimisticProcess): ProcessStatus {
  if (optimistic === 'stopping' && server !== 'stopped') return 'stopping';
  if (optimistic === 'starting' && (server === 'stopped' || server === 'error')) return 'starting';
  return server;
}

export function selectProcessHero(
  process: ProcessState,
  optimistic: OptimisticProcess,
  options: { readonly t: Translate; readonly fail: Fail },
): ProcessHeroView {
  const { t, fail } = options;
  const status = resolveProcessStatus(process.status, optimistic);
  const canStop = status === 'running' || status === 'starting';
  switch (status) {
    case 'running':
      return { status, markState: 'running', tone: 'ok', label: t('homeview.stateRunning'), error: null, canStop };
    case 'starting':
      return { status, markState: 'busy', tone: 'go', label: t('homeview.stateStarting'), error: null, canStop };
    case 'stopping':
      return { status, markState: 'busy', tone: 'mu', label: t('homeview.stateStopping'), error: null, canStop };
    case 'error':
      return {
        status,
        markState: 'stopped',
        tone: 'bad',
        label: t('homeview.stateError'),
        error: fail.of(process.errorCode, process.error, t('homeview.processFailed')),
        canStop,
      };
    case 'stopped':
      return { status, markState: 'stopped', tone: 'mu', label: t('homeview.stateStopped'), error: null, canStop };
  }
}

export interface RowSummary {
  readonly value: string;
  readonly tone: Tone;
}

/** Count how many remote-access paths are active right now. */
export function countAccessWays(status: Pick<ConsoleStatus, 'security' | 'tunnel'>): number {
  const wifi = status.security.lan === true;
  const tailscale = status.security.tailscale?.enabled === true && status.security.tailscale.status === 'ready';
  const link = status.tunnel.mode !== 'off';
  return [wifi, tailscale, link].filter(Boolean).length;
}

export function selectAccessRow(status: Pick<ConsoleStatus, 'security' | 'tunnel'>, t: Translate): RowSummary {
  const count = countAccessWays(status);
  if (count === 0) return { value: t('homeview.accessOff'), tone: 'mu' };
  const value = count === 1 ? t('homeview.accessOnOne') : t('homeview.accessOnMany', { count });
  return { value, tone: 'ok' };
}

function parseMissingCount(detail: string | null): number | null {
  if (!detail) return null;
  const match = /\d+/u.exec(detail.trim());
  if (!match) return null;
  const count = Number.parseInt(match[0], 10);
  return Number.isFinite(count) && count > 0 ? count : null;
}

/** Summarize backup health for the overview row; null while still loading. */
export function selectBackupRow(
  health: BackupHealth | null,
  options: { readonly t: Translate; readonly locale: LocaleCode; readonly fail: Fail; readonly now?: number },
): RowSummary | null {
  if (health === null) return null;
  const { t, locale, fail, now } = options;
  const view = selectBackupHealthView(health, { t, locale, fail, ...(now !== undefined ? { now } : {}) });
  if (health.trouble === null) {
    // The same moment the data page shows. A copy on this very machine is one
    // too, but losing the machine loses it, so it does not read as safe.
    const lastAt = health.cloud.on && health.cloud.lastAt ? health.cloud.lastAt : latestBackupAt(health);
    if (view?.tone === 'success' && lastAt !== null) {
      const when = formatRelativeTime(lastAt, locale, now);
      return health.cloud.on && health.cloud.lastAt
        ? { value: t('homeview.backupOk', { when }), tone: 'ok' }
        : { value: t('homeview.backupHereOnly', { when }), tone: 'mu' };
    }
    return { value: t('homeview.backupNone'), tone: health.local.on || health.cloud.on ? 'mu' : 'bad' };
  }
  switch (health.trouble.code) {
    case 'nowhere':
      return { value: t('homeview.backupNone'), tone: 'bad' };
    case 'reconnect_required':
    case 'failing':
      return { value: t('homeview.backupStopped'), tone: 'bad' };
    case 'incomplete': {
      const count = parseMissingCount(health.trouble.detail);
      const value = count === 1
        ? t('homeview.backupMissingOne')
        : count !== null
          ? t('homeview.backupMissingMany', { count })
          : t('homeview.backupMissingSome');
      return { value, tone: 'bad' };
    }
  }
}

/** Strip a leading `v` before numeric release tags (`v1.13.4` -> `1.13.4`). */
export function formatVersionTag(raw: string): string {
  return raw.replace(/^v(?=\d)/u, '');
}

/** Current ready installation from the installations resource. */
export function readyInstallation(installations: Resources['installations'] | null): Installation | null {
  if (!installations) return null;
  const active = installations.installations.find((item) => item.id === installations.activeInstallationId && item.status === 'ready');
  return active ?? installations.installations.find((item) => item.status === 'ready') ?? null;
}

/** Summarize the installed SillyTavern version; avoids flashing "up to date" before versions load. */
export function selectVersionRow(
  installations: Resources['installations'] | null,
  versions: readonly VersionOption[] | null,
  t: Translate,
): RowSummary | null {
  const current = readyInstallation(installations);
  if (!current) return null;
  const version = formatVersionTag(current.resolvedRef || current.selector);
  if (versions === null) return { value: version, tone: 'mu' };
  const update = availableUpdate(versions, current);
  if (update) return { value: t('homeview.versionUpdate', { version }), tone: 'go' };
  if (current.selector === 'staging') return { value: version, tone: 'mu' };
  return { value: t('homeview.versionLatest', { version }), tone: 'mu' };
}

/** Which OAuth cloud provider needs re-authentication, when backup health asks for it. */
export function reconnectProvider(r2: Resources['r2'] | null): CloudProvider | null {
  if (!r2) return null;
  if (r2.config.google?.state === 'reconnect_required') return 'google';
  if (r2.config.cloudflare?.state === 'reconnect_required') return 'cloudflare';
  if (r2.config.mode === 'google') return 'google';
  if (r2.config.mode === 'cloudflare') return 'cloudflare';
  return null;
}

export function providerDisplayName(provider: CloudProvider): string {
  return provider === 'google' ? 'Google Drive' : 'Cloudflare';
}

export function formatDeviceAheadSubtitle(
  device: OtherDevice,
  options: { readonly t: Translate; readonly locale: LocaleCode; readonly hereChats: number | null; readonly now?: number },
): string {
  const { t, locale, hereChats, now } = options;
  const when = formatRelativeTime(device.at, locale, now);
  const extraChats = device.contents !== undefined && typeof hereChats === 'number' && device.contents.chats > hereChats
    ? device.contents.chats - hereChats
    : 0;
  if (extraChats === 1) return t('homeview.deviceMoreChatsOne', { when });
  if (extraChats > 1) return t('homeview.deviceMoreChatsMany', { when, count: extraChats });
  return when;
}

export type HomeNotice =
  | { readonly kind: 'reconnect'; readonly provider: CloudProvider }
  | { readonly kind: 'install'; readonly job: Job | null; readonly target: string | null; readonly progress: InstallProgressView; readonly stoppable: boolean }
  | { readonly kind: 'wentBack'; readonly id: string; readonly message: string }
  | { readonly kind: 'operation'; readonly job: Job }
  | { readonly kind: 'device'; readonly device: OtherDevice; readonly name: string; readonly subtitle: string }
  | { readonly kind: 'ephemeral'; readonly canConnectDrive: boolean }
  | { readonly kind: 'legal'; readonly legal: LegalReview }
  | { readonly kind: 'stmUpdate'; readonly release: ManagerRelease };

export interface SelectHomeNoticesInput {
  readonly status: ConsoleStatus;
  readonly installations: Resources['installations'] | null;
  readonly health: BackupHealth | null;
  readonly r2: Resources['r2'] | null;
  readonly legal: LegalReview | null;
  readonly update: ManagerUpdateStatus | null;
  readonly dismissedManagerRelease: string | null;
  readonly archives: readonly BackupManifest[];
  readonly activeProfileId: string | null;
  readonly reachedStartJobId: string | null;
  readonly wentBackNotice: { readonly id: string; readonly message: string } | null;
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly now?: number;
}

/**
 * Pick up to two notices for the top of HomeScreen, in strict priority order:
 * (a) backup reconnect, (b) install / wentBack / background operation,
 * (c) newer device, (d) ephemeral storage without cloud backup,
 * (e) revised terms, (f) newer STM release.
 */
export function selectHomeNotices(input: SelectHomeNoticesInput): readonly HomeNotice[] {
  const notices: HomeNotice[] = [];
  const { status, installations, health, r2, legal, update, dismissedManagerRelease, archives, activeProfileId, reachedStartJobId, wentBackNotice, t, locale, now } = input;

  // (a) Backup paused because cloud sign-in expired.
  if (health?.trouble?.code === 'reconnect_required') {
    const provider = reconnectProvider(r2);
    if (provider) notices.push({ kind: 'reconnect', provider });
  }

  // (b) Preparing a SillyTavern version, a just-reverted switch, or a background job.
  const pendingInstall = installations?.installations.find((item) => item.id === status.install?.installationId)
    ?? installations?.installations.find((item) => item.status !== 'ready' && item.status !== 'failed');
  const installProgress = activeInstallProgress(pendingInstall, status.install);
  if (installProgress) {
    const rawTarget = pendingInstall?.resolvedRef || pendingInstall?.selector
      || (typeof installProgress.stepParams?.ref === 'string' ? installProgress.stepParams.ref : null);
    const target = rawTarget ? formatVersionTag(rawTarget) : null;
    const reachedStart = status.install !== null && status.install.id === reachedStartJobId;
    const stoppable = status.install !== null && isInstallStoppable(installProgress.stepCode, reachedStart);
    notices.push({ kind: 'install', job: status.install, target, progress: installProgress, stoppable });
  } else if (wentBackNotice) {
    notices.push({ kind: 'wentBack', id: wentBackNotice.id, message: wentBackNotice.message });
  } else if (status.operation && (status.operation.state === 'running' || status.operation.state === 'queued')) {
    notices.push({ kind: 'operation', job: status.operation });
  }

  // (c) Another device has newer chats.
  const ahead = status.devices?.ahead ?? null;
  if (ahead) {
    const hereChats = latestProfileChats(archives, activeProfileId ?? status.process.profileId ?? null);
    const subtitle = formatDeviceAheadSubtitle(ahead, { t, locale, hereChats, ...(now !== undefined ? { now } : {}) });
    notices.push({ kind: 'device', device: ahead, name: machineName(ahead.label), subtitle });
  }

  // (d) Temporary host storage with no cloud backup configured.
  if (r2 && r2.storage?.durable === false && !r2.config.configured) {
    notices.push({ kind: 'ephemeral', canConnectDrive: Boolean(r2.config.google) });
  }

  // (e) Revised legal terms awaiting acknowledgement.
  if (legal?.required) {
    notices.push({ kind: 'legal', legal });
  }

  // (f) Newer STM release available and not dismissed.
  if (update?.update && shouldShowManagerRelease(update.update, dismissedManagerRelease)) {
    notices.push({ kind: 'stmUpdate', release: update.update });
  }

  return notices.slice(0, MAX_HOME_NOTICES);
}
