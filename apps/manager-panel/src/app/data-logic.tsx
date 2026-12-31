/**
 * Pure formatting, merging, filtering, and state selection helpers for the Data screen.
 */
import {
  backupKind,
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
import { otherDeviceName } from '../devices.js';
import type { Fail, Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import {
  dayKeyFor,
  formatClock,
  formatDayHeading,
  formatKeptTime,
  formatPointTime,
  formatSize,
  localeTagFor,
} from './data-format.js';
import type { Tone } from './kit.js';
import type { RestoreSource } from './restore.js';

export { dayKeyFor, formatClock, formatDayHeading, formatKeptTime, formatPointTime, formatSize, localeTagFor };
export {
  LOCAL_BACKUP_CHOICES,
  R2_HISTORY_CHOICES,
  R2_UPLOAD_CHOICES,
  matchHistoryChoice,
  matchUploadChoice,
  selectCloudMeter,
  selectUsageBars,
  type HistoryPresetId,
  type LocalSchedulePresetId,
  type StorageMeterView,
  type UploadPresetId,
  type UsageBarItem,
} from './data-store-model.js';

export const SAVED_PAGE_SIZE = 5;

/** Two copies of the same profile taken within this window with matching counts merge into one row. */
const SAME_COPY_WINDOW_MS = 2 * 60 * 1000;
const MANAGER_ARCHIVE_SUFFIX = /-(scheduled|prerestore|preswitch)\.zip$|-r2-[^.]+\.zip$|-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.zip$/u;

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

/** Account email, Cloudflare account name, or S3 host for the connected destination. */
export function cloudAccountLabel(config: R2Config): string | null {
  if (config.mode === 'google') return config.google?.email ?? null;
  if (config.mode === 'cloudflare') return config.cloudflare?.account?.name ?? null;
  if (config.endpoint) return config.endpoint.replace(/^https?:\/\//u, '').replace(/\/.*$/u, '') || config.endpoint;
  return null;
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

/** Remaining space line for the Storage sheet. */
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
  readonly here: boolean;
  readonly cloud: boolean;
  readonly archive: BackupManifest | null;
  readonly snapshot: R2SnapshotSummary | null;
  readonly device: OtherDevice | null;
  readonly customName: string | null;
  readonly timeLabel: string;
  readonly dayKey: string;
  readonly dayLabel: string;
  readonly rowTitle: string;
  readonly rowSub: string;
  readonly why: string | null;
  readonly ownerName: string | null;
  readonly chats: number | null;
  readonly characters: number | null;
  readonly worlds: number | null;
  readonly extensions: number | null;
  readonly fileCount: number | null;
  readonly sizeBytes: number | null;
  readonly missingCount: number;
  readonly missingNames: readonly string[];
  readonly placesText: string;
  readonly placesAria: string;
}

function isManagerArchiveName(archive: BackupManifest): boolean {
  if (archive.autoNamed) return true;
  if (archive.kind) return false;
  return MANAGER_ARCHIVE_SUFFIX.test(archive.name);
}

function customArchiveName(archive: BackupManifest | null): string | null {
  if (!archive) return null;
  if (archive.source === 'uploaded') return archive.name;
  return isManagerArchiveName(archive) ? null : archive.name;
}

function archiveWhyText(archive: BackupManifest | null, t: Translate): string | null {
  if (!archive) return null;
  if (archive.purpose === 'before-termux') return t('dataview.whyBeforeTermux');
  const kind = backupKind(archive);
  if (kind === 'manual') return t('dataview.whyHand');
  if (kind === 'before-restore' || kind === 'before-switch') return t('dataview.whyBefore');
  if (kind === 'uploaded') return t('dataview.whyFile');
  return null;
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

/** True when a local archive and a cloud snapshot represent the same backup point. */
function isSameBackupCopy(
  archive: BackupManifest,
  snapshot: R2SnapshotSummary,
  ownProfileIds: readonly string[],
): boolean {
  if (archive.createdAt === snapshot.createdAt) return true;
  const kind = backupKind(archive);
  if (kind === 'uploaded' || kind === 'before-restore' || kind === 'before-switch') return false;
  const sameOwnProfile = ownProfileIds.includes(snapshot.profileId) && archive.profileId === snapshot.profileId;
  if (!sameOwnProfile) return false;
  const delta = Math.abs(timestampRank(archive.createdAt) - timestampRank(snapshot.createdAt));
  if (delta > SAME_COPY_WINDOW_MS) return false;
  if (archive.contents && snapshot.contents) {
    return archive.contents.chats === snapshot.contents.chats
      && archive.contents.characters === snapshot.contents.characters;
  }
  return false;
}

function buildPlacesLabels(here: boolean, cloud: boolean, place: string, t: Translate): { readonly text: string; readonly aria: string } {
  const cloudName = place || t('dataview.cloudCopy');
  const text = here && cloud
    ? t('dataview.placesBoth', { cloud: cloudName })
    : cloud
      ? t('dataview.placesOnlyCloud', { cloud: cloudName })
      : t('dataview.placesOnlyHere');
  return { text, aria: t('dataview.placesAria', { where: text }) };
}

function buildRowSub(options: {
  readonly ownerName: string | null;
  readonly chats: number | null;
  readonly sizeBytes: number | null;
  readonly fileCount: number | null;
  readonly why: string | null;
  readonly missingCount: number;
  readonly locale: LocaleCode;
  readonly t: Translate;
}): string {
  const { ownerName, chats, sizeBytes, fileCount, why, missingCount, locale, t } = options;
  const nf = new Intl.NumberFormat(localeTagFor(locale));
  const core: string[] = [];
  if (chats !== null) core.push(formatChatsPart(chats, locale, t));
  if (sizeBytes !== null) core.push(formatSize(sizeBytes, locale));
  else if (chats === null && fileCount !== null) core.push(t('dataview.filesCount', { count: nf.format(fileCount) }));
  const tail: string[] = [];
  if (ownerName) tail.push(ownerName);
  if (why) tail.push(why);
  if (missingCount > 0) tail.push(t('dataview.missingShort', { count: missingCount }));
  const main = core.join(', ');
  if (tail.length === 0) return main;
  return main ? `${main} · ${tail.join(' · ')}` : tail.join(' · ');
}

function makeSavedPoint(input: {
  readonly key: string;
  readonly createdAt: string;
  readonly meta: string;
  readonly source: RestoreSource;
  readonly here: boolean;
  readonly cloud: boolean;
  readonly archive: BackupManifest | null;
  readonly snapshot: R2SnapshotSummary | null;
  readonly device: OtherDevice | null;
  readonly contents: BackupContents | undefined;
  readonly ownerName: string | null;
  readonly sizeBytes: number | null;
  readonly fileCount: number | null;
  readonly place: string;
  readonly locale: LocaleCode;
  readonly t: Translate;
  readonly now: number | undefined;
}): SavedPoint {
  const { key, createdAt, meta, source, here, cloud, archive, snapshot, device, contents, ownerName, sizeBytes, fileCount, place, locale, t, now } = input;
  const { state, stateTone } = pointState(contents, t);
  const customName = customArchiveName(archive);
  const timeLabel = formatClock(createdAt, locale);
  const why = archiveWhyText(archive, t);
  const places = buildPlacesLabels(here, cloud, place, t);
  return {
    key,
    createdAt,
    when: formatPointTime(createdAt, locale, t, now),
    meta,
    state,
    stateTone,
    source,
    here,
    cloud,
    archive,
    snapshot,
    device,
    customName,
    timeLabel,
    dayKey: dayKeyFor(createdAt),
    dayLabel: formatDayHeading(createdAt, locale, t, now),
    rowTitle: customName ?? timeLabel,
    rowSub: buildRowSub({ ownerName, chats: contents?.chats ?? null, sizeBytes, fileCount, why, missingCount: contents?.missing.count ?? 0, locale, t }),
    why,
    ownerName,
    chats: contents?.chats ?? null,
    characters: contents?.characters ?? null,
    worlds: contents?.worlds ?? null,
    extensions: contents?.extensions ?? null,
    fileCount,
    sizeBytes,
    missingCount: contents?.missing.count ?? 0,
    missingNames: contents?.missing.names ?? [],
    placesText: places.text,
    placesAria: places.aria,
  };
}

/** Merge cloud snapshots, other devices' latest copies, and local archives into one unified list. */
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
  const matchedArchives = new Set<string>();
  const points: SavedPoint[] = [];

  for (const snapshot of snapshots) {
    const mapKey = `${snapshot.profileId}/${snapshot.id}`;
    const matchedDevice = deviceBySnapshot.get(mapKey) ?? null;
    if (matchedDevice) includedDevices.add(matchedDevice.id);
    const matchedArchive = archives.find((archive) => !matchedArchives.has(archive.id) && isSameBackupCopy(archive, snapshot, ownProfileIds)) ?? null;
    if (matchedArchive) matchedArchives.add(matchedArchive.id);
    const ownerName = matchedDevice
      ? machineName(matchedDevice.label)
      : ownProfileIds.includes(snapshot.profileId) ? null : otherDeviceName(snapshot.profileId, devices);
    const contents = matchedArchive?.contents ?? snapshot.contents ?? matchedDevice?.contents;
    const sizeBytes = matchedArchive?.sizeBytes ?? snapshot.dataBytes ?? null;
    const fileCount = matchedArchive?.fileCount ?? snapshot.fileCount ?? matchedDevice?.fileCount ?? null;
    const detail = contents !== undefined
      ? formatChatsPart(contents.chats, locale, t)
      : sizeBytes !== null
        ? formatSize(sizeBytes, locale)
        : fileCount !== null
          ? t('dataview.filesCount', { count: new Intl.NumberFormat(localeTagFor(locale)).format(fileCount) })
          : null;
    const source: RestoreSource = matchedDevice
      ? { kind: 'device', device: matchedDevice }
      : matchedArchive
        ? { kind: 'archive', archive: matchedArchive }
        : { kind: 'snapshot', snapshot };
    points.push(makeSavedPoint({
      key: `cloud:${mapKey}`,
      createdAt: snapshot.createdAt,
      meta: joinMeta([ownerName ?? (place || t('dataview.cloudCopy')), detail]),
      source,
      here: matchedArchive !== null,
      cloud: true,
      archive: matchedArchive,
      snapshot,
      device: matchedDevice,
      contents,
      ownerName,
      sizeBytes,
      fileCount,
      place,
      locale,
      t,
      now,
    }));
  }

  for (const device of devices?.others ?? []) {
    if (includedDevices.has(device.id)) continue;
    const ownerName = machineName(device.label);
    const detail = device.contents !== undefined
      ? formatChatsPart(device.contents.chats, locale, t)
      : t('dataview.filesCount', { count: new Intl.NumberFormat(localeTagFor(locale)).format(device.fileCount) });
    points.push(makeSavedPoint({
      key: `device:${device.id}/${device.snapshotId}`,
      createdAt: device.at,
      meta: joinMeta([ownerName, detail]),
      source: { kind: 'device', device },
      here: false,
      cloud: true,
      archive: null,
      snapshot: null,
      device,
      contents: device.contents,
      ownerName,
      sizeBytes: null,
      fileCount: device.fileCount,
      place,
      locale,
      t,
      now,
    }));
  }

  for (const archive of archives) {
    if (matchedArchives.has(archive.id)) continue;
    const detail = archive.contents !== undefined
      ? formatChatsPart(archive.contents.chats, locale, t)
      : formatSize(archive.sizeBytes, locale);
    points.push(makeSavedPoint({
      key: `local:${archive.id}`,
      createdAt: archive.createdAt,
      meta: joinMeta([t('dataview.onThisDevice'), detail]),
      source: { kind: 'archive', archive },
      here: true,
      cloud: false,
      archive,
      snapshot: null,
      device: null,
      contents: archive.contents,
      ownerName: null,
      sizeBytes: archive.sizeBytes,
      fileCount: archive.fileCount,
      place,
      locale,
      t,
      now,
    }));
  }

  return points.sort((left, right) => {
    const diff = timestampRank(right.createdAt) - timestampRank(left.createdAt);
    return diff !== 0 ? diff : left.key.localeCompare(right.key);
  });
}

export type CopyFilter = 'all' | 'here' | 'cloud';

/** Filter the unified backup list by location and free-text query. */
export function filterSavedPoints(
  points: readonly SavedPoint[],
  filter: CopyFilter,
  query: string,
): SavedPoint[] {
  const needle = query.trim().toLowerCase();
  return points.filter((point) => {
    if (filter === 'here' && !point.here) return false;
    if (filter === 'cloud' && !point.cloud) return false;
    if (!needle) return true;
    const haystack = `${point.rowTitle} ${point.dayLabel} ${point.when} ${point.why ?? ''} ${point.ownerName ?? ''}`.toLowerCase();
    return haystack.includes(needle);
  });
}

export interface DayGroup {
  readonly dayKey: string;
  readonly day: string;
  readonly items: readonly SavedPoint[];
}

/** Group already-ordered backup rows under their local day heading. */
export function groupPointsByDay(points: readonly SavedPoint[]): readonly DayGroup[] {
  const groups: { readonly dayKey: string; readonly day: string; readonly items: SavedPoint[] }[] = [];
  for (const point of points) {
    const existing = groups.find((entry) => entry.dayKey === point.dayKey);
    if (existing) existing.items.push(point);
    else groups.push({ dayKey: point.dayKey, day: point.dayLabel, items: [point] });
  }
  return groups;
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
