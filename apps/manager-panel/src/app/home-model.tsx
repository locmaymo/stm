/**
 * What the home screen says, worked out apart from how it is drawn: the state of
 * SillyTavern, whether the chats are safe, and which notices come first.
 */
import {
  availableUpdate, machineName,
  type BackupHealth, type BackupManifest, type ConsoleStatus, type Installation, type Job,
  type LegalReview, type ManagerRelease, type ManagerUpdateStatus, type OtherDevice,
  type ProcessState, type ProcessStatus, type VersionOption,
} from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime, latestBackupAt } from '../backup-health.js';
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

export type OptimisticProcess = 'starting' | 'stopping' | 'restarting' | null;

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
  // Going down is part of coming back up; one word for the whole of it.
  if (optimistic === 'restarting') return 'starting';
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

/** The ways in from another device that are on right now, by name. */
export function selectAccessWays(status: Pick<ConsoleStatus, 'security' | 'tunnel'>, t: Translate): readonly string[] {
  return [
    ...(status.security.lan === true ? ['Wi-Fi'] : []),
    ...(status.security.tailscale?.enabled === true && status.security.tailscale.status === 'ready' ? ['Tailscale'] : []),
    ...(status.tunnel.mode !== 'off' ? [t('homeview.wayOnline')] : []),
  ];
}

function parseMissingCount(detail: string | null): number | null {
  if (!detail) return null;
  const match = /\d+/u.exec(detail.trim());
  if (!match) return null;
  const count = Number.parseInt(match[0], 10);
  return Number.isFinite(count) && count > 0 ? count : null;
}

export interface SafetyView {
  readonly title: string;
  readonly note: string | null;
  readonly tone: Tone;
  /** What the one button does: back up again, or go where backing up is turned on. */
  readonly act: 'backup' | 'setUp' | 'look';
}

/** Whether the chats are safe, in one line; null while that is not known yet. */
export function selectSafety(
  health: BackupHealth | null,
  options: { readonly t: Translate; readonly locale: LocaleCode; readonly now?: number },
): SafetyView | null {
  if (health === null) return null;
  const { t, locale, now } = options;
  const ago = (at: string | null): string | null => at === null ? null : formatRelativeTime(at, locale, now);
  switch (health.trouble?.code) {
    case 'nowhere':
      return { title: t('homeview.backupNone'), note: null, tone: 'bad', act: 'setUp' };
    case 'reconnect_required':
    case 'failing':
      return { title: t('homeview.backupStopped'), note: ago(health.cloud.lastAt ?? health.local.lastAt), tone: 'bad', act: 'look' };
    case 'incomplete': {
      const count = parseMissingCount(health.trouble?.detail ?? null);
      const note = count === 1 ? t('homeview.backupMissingOne') : count !== null ? t('homeview.backupMissingMany', { count }) : t('homeview.backupMissingSome');
      return { title: t('homeview.backupPartly'), note, tone: 'bad', act: 'look' };
    }
    case undefined:
      break;
  }
  if (health.cloud.on) return { title: health.cloud.lastAt ? t('homeview.backupOk') : t('homeview.backupNotYet'), note: ago(health.cloud.lastAt), tone: health.cloud.lastAt ? 'ok' : 'mu', act: 'backup' };
  // A copy on this very machine is one too, but losing the machine loses it, so
  // it does not read as safe.
  const here = latestBackupAt(health);
  return here ? { title: t('homeview.backupHereOnly'), note: ago(here), tone: 'mu', act: 'setUp' } : { title: t('homeview.backupNone'), note: null, tone: 'bad', act: 'setUp' };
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

/** The version of SillyTavern that is in use, as people write it. */
export function installedVersion(installations: Resources['installations'] | null): string | null {
  const current = readyInstallation(installations);
  return current ? formatVersionTag(current.resolvedRef || current.selector) : null;
}

/** A newer SillyTavern than the one in use; null too while either is unknown. */
export function newerTavern(installations: Resources['installations'] | null, versions: readonly VersionOption[] | null): string | null {
  const found = versions === null ? null : availableUpdate(versions, readyInstallation(installations));
  return found ? formatVersionTag(found.label) : null;
}

export interface InstallWork {
  readonly job: Job | null;
  readonly target: string | null;
  readonly progress: InstallProgressView;
  readonly stoppable: boolean;
}

/** A version being made ready, which the hero shows where it is going to run. */
export function selectInstallWork(status: Pick<ConsoleStatus, 'install'>, installations: Resources['installations'] | null, reachedStartJobId: string | null, latest: string | null = null): InstallWork | null {
  const pending = installations?.installations.find((item) => item.id === status.install?.installationId)
    ?? installations?.installations.find((item) => item.status !== 'ready' && item.status !== 'failed');
  const progress = activeInstallProgress(pending, status.install);
  if (!progress) return null;
  const raw = pending?.resolvedRef || pending?.selector || (typeof progress.stepParams?.ref === 'string' ? progress.stepParams.ref : null);
  // "latest" is how it was asked for, not what it is called.
  const target = raw === 'latest' ? latest : raw ? formatVersionTag(raw) : null;
  const reachedStart = status.install !== null && status.install.id === reachedStartJobId;
  return { job: status.install, target, progress, stoppable: status.install !== null && isInstallStoppable(progress.stepCode, reachedStart) };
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
  | { readonly kind: 'wentBack'; readonly id: string; readonly message: string }
  | { readonly kind: 'operation'; readonly job: Job }
  | { readonly kind: 'device'; readonly device: OtherDevice; readonly name: string; readonly subtitle: string }
  | { readonly kind: 'ephemeral'; readonly canConnectDrive: boolean }
  | { readonly kind: 'legal'; readonly legal: LegalReview }
  | { readonly kind: 'stmUpdate'; readonly release: ManagerRelease }
  | { readonly kind: 'tavernUpdate'; readonly version: string };

export interface SelectHomeNoticesInput {
  readonly status: ConsoleStatus;
  readonly health: BackupHealth | null;
  readonly r2: Resources['r2'] | null;
  readonly legal: LegalReview | null;
  readonly update: ManagerUpdateStatus | null;
  readonly dismissedManagerRelease: string | null;
  /** A newer SillyTavern, unless the reader has put that one off. */
  readonly newerTavern: string | null;
  /** Making a version ready is shown in the hero and speaks for itself. */
  readonly installing: boolean;
  readonly archives: readonly BackupManifest[];
  readonly activeProfileId: string | null;
  readonly wentBackNotice: { readonly id: string; readonly message: string } | null;
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly now?: number;
}

/**
 * Pick up to two notices for the top of HomeScreen, in strict priority order:
 * (a) backup reconnect, (b) a switch that was taken back, or work under way,
 * (c) newer device, (d) ephemeral storage without cloud backup,
 * (e) revised terms, (f) newer SillyTavern, (g) newer STM.
 */
export function selectHomeNotices(input: SelectHomeNoticesInput): readonly HomeNotice[] {
  const notices: HomeNotice[] = [];
  const { status, installing, health, r2, legal, update, dismissedManagerRelease, newerTavern: newer, archives, activeProfileId, wentBackNotice, t, locale, now } = input;

  // (a) Backup paused because cloud sign-in expired.
  if (health?.trouble?.code === 'reconnect_required') {
    const provider = reconnectProvider(r2);
    if (provider) notices.push({ kind: 'reconnect', provider });
  }

  // (b) A switch that was taken back, or something running that has no place of
  // its own on the screen. Backing up has one: the line under the buttons.
  if (!installing && wentBackNotice) {
    notices.push({ kind: 'wentBack', id: wentBackNotice.id, message: wentBackNotice.message });
  } else if (status.operation && status.operation.kind !== 'r2Upload' && (status.operation.state === 'running' || status.operation.state === 'queued')) {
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

  // (f) Newer SillyTavern, which is not offered while one is being made ready.
  if (newer && !installing) notices.push({ kind: 'tavernUpdate', version: newer });

  // (g) Newer STM release available and not dismissed.
  if (update?.update && shouldShowManagerRelease(update.update, dismissedManagerRelease)) {
    notices.push({ kind: 'stmUpdate', release: update.update });
  }

  return notices.slice(0, MAX_HOME_NOTICES);
}
