/**
 * Pure formatting, merging, and state selection helpers for the Data screen.
 */
import {
  machineName,
  type BackupContents,
  type BackupHealth,
  type BackupManifest,
  type DataSummary,
  type DevicesStatus,
  type OtherDevice,
  type R2Config,
  type R2SnapshotSummary,
  type R2Transfer,
} from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime, missingFilesView, type MissingFilesView } from '../backup-health.js';
import type { CloudProvider } from '../cloud-connect.js';
import { snapshotDeviceLabel } from '../devices.js';
import type { Fail, Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { formatKeptTime, formatPointTime, formatSize, localeTagFor } from './data-format.js';
import type { Tone } from './kit.js';
import type { RestoreSource } from './restore.js';

export { formatKeptTime, formatPointTime, formatSize };

export const SAVED_PAGE_SIZE = 8;

/** True when a cloud destination is linked, including one paused by an expired sign-in. */
export function isCloudLinked(config: R2Config): boolean {
  if (config.configured) return true;
  if (config.mode === 'google' && config.google?.state === 'reconnect_required') return true;
  if (config.mode === 'cloudflare' && config.cloudflare?.state === 'reconnect_required') return true;
  return false;
}

/** True when the active cloud destination requires signing in again. */
export function isCloudExpired(config: R2Config, health: BackupHealth | null): boolean {
  if (config.mode === 'google' && config.google?.state === 'reconnect_required') return true;
  if (config.mode === 'cloudflare' && config.cloudflare?.state === 'reconnect_required') return true;
  return health?.trouble?.code === 'reconnect_required';
}

/** Short destination label shown on the cloud card and storage sheet. */
export function cloudPlaceName(config: R2Config, t: Translate): string {
  if (config.mode === 'google') return t('dataview.googleDrive');
  if (config.mode === 'cloudflare') return t('dataview.cloudflare');
  return config.bucket || t('dataview.s3Store');
}

/** Cloud provider behind the current config, or null for manual S3 keys. */
export function cloudReconnectProvider(config: R2Config): CloudProvider | null {
  if (config.mode === 'google') return 'google';
  if (config.mode === 'cloudflare') return 'cloudflare';
  return null;
}

/** Progress percentage (0-100) for an active cloud upload, or null when indeterminate. */
export function transferPercent(transfer: R2Transfer | null, jobProgress: number | null): number | null {
  if (transfer) {
    if (transfer.finishing) return 100;
    if (transfer.totalBytes > 0) {
      return Math.min(100, Math.max(0, Math.round((transfer.completedBytes / transfer.totalBytes) * 100)));
    }
    return null;
  }
  if (jobProgress !== null && Number.isFinite(jobProgress)) {
    return Math.min(100, Math.max(0, Math.round(jobProgress)));
  }
  return null;
}

/** Remaining space line for the small Storage sheet. */
export function selectCloudStorageNote(config: R2Config, locale: LocaleCode, t: Translate): string | null {
  if (config.mode === 'google') {
    const storage = config.google?.storage ?? null;
    if (storage && storage.limitBytes !== null) {
      const remaining = Math.max(0, storage.limitBytes - storage.usedBytes);
      return t('dataview.spaceRemaining', {
        free: formatSize(remaining, locale),
        total: formatSize(storage.limitBytes, locale),
      });
    }
    const used = storage?.backupBytes ?? config.usage.storageBytes;
    return used > 0 ? t('dataview.spaceUsed', { used: formatSize(used, locale) }) : null;
  }
  if (config.limits.maxStorageBytes > 0) {
    const remaining = Math.max(0, config.limits.maxStorageBytes - config.usage.storageBytes);
    return t('dataview.spaceRemaining', {
      free: formatSize(remaining, locale),
      total: formatSize(config.limits.maxStorageBytes, locale),
    });
  }
  return config.usage.storageBytes > 0
    ? t('dataview.spaceUsed', { used: formatSize(config.usage.storageBytes, locale) })
    : null;
}

export type CloudStatusView =
  | { readonly kind: 'expired'; readonly text: string; readonly provider: CloudProvider | null }
  | { readonly kind: 'incomplete'; readonly text: string; readonly missing: MissingFilesView }
  | { readonly kind: 'failing'; readonly text: string }
  | { readonly kind: 'saved'; readonly text: string }
  | { readonly kind: 'off'; readonly text: string }
  | { readonly kind: 'idle'; readonly text: string };

function parseCount(detail: string | null | undefined): number | null {
  if (!detail) return null;
  const match = /\d+/u.exec(detail);
  if (!match) return null;
  const value = Number.parseInt(match[0], 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function newestMissingView(
  snapshots: readonly R2SnapshotSummary[],
  archives: readonly BackupManifest[],
): MissingFilesView | null {
  let bestAt = Number.NEGATIVE_INFINITY;
  let best: MissingFilesView | null = null;
  const consider = (createdAt: string, contents: BackupContents | undefined): void => {
    if (!contents) return;
    const view = missingFilesView(contents);
    if (!view) return;
    const parsed = Date.parse(createdAt);
    const rank = Number.isNaN(parsed) ? 0 : parsed;
    if (rank >= bestAt) {
      bestAt = rank;
      best = view;
    }
  };
  for (const snapshot of snapshots) consider(snapshot.createdAt, snapshot.contents);
  for (const archive of archives) consider(archive.createdAt, archive.contents);
  return best;
}

function newestSnapshot(snapshots: readonly R2SnapshotSummary[]): R2SnapshotSummary | null {
  let newest: R2SnapshotSummary | null = null;
  let newestAt = Number.NEGATIVE_INFINITY;
  for (const snapshot of snapshots) {
    const rank = timestampRank(snapshot.createdAt);
    if (rank >= newestAt) {
      newestAt = rank;
      newest = snapshot;
    }
  }
  return newest;
}

/** Pick the single status sentence shown on the connected cloud card. */
export function selectCloudStatus(
  config: R2Config,
  health: BackupHealth | null,
  snapshots: readonly R2SnapshotSummary[],
  archives: readonly BackupManifest[],
  options: { readonly t: Translate; readonly fail: Fail; readonly locale: LocaleCode; readonly now?: number },
): CloudStatusView {
  const { t, fail, locale, now } = options;
  if (isCloudExpired(config, health)) {
    return {
      kind: 'expired',
      text: t('dataview.stoppedNeedsLogin'),
      provider: cloudReconnectProvider(config),
    };
  }
  const latestSnapshot = newestSnapshot(snapshots);
  const latestSnapshotMissing = latestSnapshot?.contents ? missingFilesView(latestSnapshot.contents) : null;
  if (health?.trouble?.code === 'incomplete' || latestSnapshotMissing) {
    const missing = latestSnapshotMissing
      ?? newestMissingView(snapshots, archives)
      ?? { count: parseCount(health?.trouble?.detail) ?? 1, names: [], overflow: 0 };
    const text = missing.count === 1
      ? t('dataview.missingFilesOne')
      : t('dataview.missingFiles', { count: missing.count });
    return { kind: 'incomplete', text, missing };
  }
  if (health?.trouble?.code === 'failing') {
    const reason = health.trouble.detail ? fail.of(health.trouble.detail, null, '') : '';
    return {
      kind: 'failing',
      text: reason ? t('dataview.backupFailingReason', { reason }) : t('dataview.backupFailing'),
    };
  }
  if (!config.enabled) {
    return { kind: 'off', text: t('dataview.autoBackupOff') };
  }
  const lastAt = health?.cloud.lastAt ?? config.lastUploadAt ?? null;
  if (lastAt) {
    return {
      kind: 'saved',
      text: t('dataview.savedAll', { when: formatRelativeTime(lastAt, locale, now) }),
    };
  }
  return { kind: 'idle', text: t('dataview.notBackedUpYet') };
}

export interface SavedPoint {
  readonly key: string;
  readonly createdAt: string;
  readonly when: string;
  readonly meta: string;
  readonly state: string | null;
  readonly stateTone: Tone;
  readonly source: RestoreSource;
}

function formatChatsPart(count: number, locale: LocaleCode, t: Translate): string {
  if (count === 1) return t('dataview.chatsCountOne');
  const formatted = new Intl.NumberFormat(localeTagFor(locale)).format(count);
  return t('dataview.chatsCount', { count: formatted });
}

function joinMeta(parts: readonly (string | null)[]): string {
  return parts.filter((part): part is string => Boolean(part)).join(', ');
}

function pointState(
  contents: BackupContents | undefined,
  t: Translate,
): { readonly state: string | null; readonly stateTone: Tone } {
  if (!contents) return { state: null, stateTone: 'mu' };
  if (contents.missing.count > 0) {
    return { state: t('dataview.missingShort', { count: contents.missing.count }), stateTone: 'bad' };
  }
  return { state: t('dataview.complete'), stateTone: 'ok' };
}

function timestampRank(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Merge cloud snapshots, other devices' latest copies, and local archives, newest first. */
export function mergeSavedPoints(options: {
  readonly snapshots: readonly R2SnapshotSummary[];
  readonly archives: readonly BackupManifest[];
  readonly devices: DevicesStatus | null;
  readonly ownProfileIds: readonly string[];
  /** What the store is called, which is where this machine's own copies are. */
  readonly place: string;
  readonly locale: LocaleCode;
  readonly t: Translate;
  readonly now?: number;
}): SavedPoint[] {
  const { snapshots, archives, devices, ownProfileIds, place, locale, t, now } = options;
  const deviceBySnapshot = new Map<string, OtherDevice>(
    (devices?.others ?? []).map((device) => [`${device.profileId}/${device.snapshotId}`, device]),
  );
  const includedDevices = new Set<string>();
  const points: SavedPoint[] = [];

  for (const snapshot of snapshots) {
    const mapKey = `${snapshot.profileId}/${snapshot.id}`;
    const matchedDevice = deviceBySnapshot.get(mapKey);
    if (matchedDevice) includedDevices.add(matchedDevice.id);
    const owner = matchedDevice
      ? machineName(matchedDevice.label)
      : ownProfileIds.includes(snapshot.profileId) ? null : snapshotDeviceLabel(snapshot.profileId, { t, ownProfileIds, devices });
    const contents = snapshot.contents ?? matchedDevice?.contents;
    const detail = contents !== undefined
      ? formatChatsPart(contents.chats, locale, t)
      : snapshot.dataBytes !== null
      ? formatSize(snapshot.dataBytes, locale)
      : snapshot.fileCount !== null
      ? t('dataview.filesCount', { count: new Intl.NumberFormat(localeTagFor(locale)).format(snapshot.fileCount) })
      : null;
    const { state, stateTone } = pointState(contents, t);
    points.push({
      key: `cloud:${mapKey}`,
      createdAt: snapshot.createdAt,
      when: formatPointTime(snapshot.createdAt, locale, t, now),
      meta: joinMeta([owner ?? (place || t('dataview.cloudCopy')), detail]),
      state,
      stateTone,
      source: matchedDevice ? { kind: 'device', device: matchedDevice } : { kind: 'snapshot', snapshot },
    });
  }

  for (const device of devices?.others ?? []) {
    if (includedDevices.has(device.id)) continue;
    const detail = device.contents !== undefined
      ? formatChatsPart(device.contents.chats, locale, t)
      : t('dataview.filesCount', { count: new Intl.NumberFormat(localeTagFor(locale)).format(device.fileCount) });
    const { state, stateTone } = pointState(device.contents, t);
    points.push({
      key: `device:${device.id}/${device.snapshotId}`,
      createdAt: device.at,
      when: formatPointTime(device.at, locale, t, now),
      meta: joinMeta([machineName(device.label), detail]),
      state,
      stateTone,
      source: { kind: 'device', device },
    });
  }

  for (const archive of archives) {
    const detail = archive.contents !== undefined
      ? formatChatsPart(archive.contents.chats, locale, t)
      : formatSize(archive.sizeBytes, locale);
    const { state, stateTone } = pointState(archive.contents, t);
    points.push({
      key: `local:${archive.id}`,
      createdAt: archive.createdAt,
      when: formatPointTime(archive.createdAt, locale, t, now),
      meta: joinMeta([t('dataview.onThisDevice'), detail]),
      state,
      stateTone,
      source: { kind: 'archive', archive },
    });
  }

  return points.sort((left, right) => {
    const diff = timestampRank(right.createdAt) - timestampRank(left.createdAt);
    return diff !== 0 ? diff : left.key.localeCompare(right.key);
  });
}

/** Sentence spoken after pressing "Back up now". */
export function backupCompleteText(options: {
  readonly beforeUploadAt: string | null;
  readonly afterUploadAt: string | null;
  readonly unchanged?: boolean;
  readonly summary: DataSummary | null;
  readonly snapshots: readonly R2SnapshotSummary[];
  readonly locale: LocaleCode;
  readonly t: Translate;
}): string {
  const { beforeUploadAt, afterUploadAt, unchanged, summary, snapshots, locale, t } = options;
  if (unchanged || (beforeUploadAt !== null && afterUploadAt === beforeUploadAt)) {
    return t('dataview.nothingNew');
  }
  const counts = summary ?? newestSnapshot(snapshots)?.contents ?? null;
  if (counts) {
    const nf = new Intl.NumberFormat(localeTagFor(locale));
    return t('dataview.backupDoneCounts', {
      chats: nf.format(counts.chats),
      characters: nf.format(counts.characters),
    });
  }
  return t('dataview.backupDone');
}

/** Newest locally created backup archive, used to download after creating a ZIP. */
export function newestCreatedBackup(backups: readonly BackupManifest[]): BackupManifest | null {
  let newest: BackupManifest | null = null;
  let newestAt = Number.NEGATIVE_INFINITY;
  for (const backup of backups) {
    if (backup.source !== 'created') continue;
    const rank = timestampRank(backup.createdAt);
    if (rank >= newestAt) {
      newestAt = rank;
      newest = backup;
    }
  }
  return newest;
}
