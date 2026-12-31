/**
 * Pure formatting, counting, validation, and request-building helpers for the
 * restore sheet. Kept free of React and DOM APIs so every branch is testable.
 */
import {
  machineName,
  type BackupContents,
  type BackupFilePreview,
  type BackupManifest,
  type DataSummary,
  type KeptData,
  type ManagerSettingsOffer,
  type OtherDevice,
  type R2SnapshotSummary,
  type RestoreCapacity,
  type RestoreMode,
  type RestorePreview,
} from '../../../../packages/contracts/src/index.js';
import { defaultTakeMode, isVersionNewer, restorePreviewLimits } from '../devices.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import type { RestoreSource } from './restore.js';

/** Maximum missing file names listed inside the red warning box. */
export const MAX_MISSING_FILES = 5;

/** Internal source variants, adding streamed and uploaded ZIPs to `RestoreSource`. */
export type ResolvedRestoreSource =
  | RestoreSource
  | { readonly kind: 'stream'; readonly file: File; readonly uploadId: string }
  | { readonly kind: 'uploaded'; readonly archive: BackupManifest; readonly fromTermux: boolean };

export type ZipValidationProblem = 'not_zip' | 'empty';

export interface MissingFilesSummary {
  readonly count: number;
  readonly names: readonly string[];
  readonly overflow: number;
}

export interface CompareRow {
  readonly id: 'chats' | 'characters' | 'size';
  readonly label: string;
  readonly here: string;
  readonly copy: string;
}

export interface RestoreSheetView {
  readonly title: string;
  readonly doneMessage: string;
  readonly fresh: boolean;
  readonly compare: readonly CompareRow[];
  readonly missing: MissingFilesSummary | null;
  readonly chatCharLossLine: string | null;
  readonly lossLine: string | null;
  readonly versionLine: string | null;
  readonly unrecognized: boolean;
  readonly capacity: RestoreCapacity | null;
  readonly blockedBySize: boolean;
  readonly junkNeeded: boolean;
  readonly junkOffered: boolean;
  readonly junkSize: string | null;
  readonly canSubmit: boolean;
  readonly shouldRestoreSettings: boolean;
  readonly showUndoHint: boolean;
  readonly showSaverNote: boolean;
}

export interface RestoreRequestSpec {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

const SIZE_UNITS = ['B', 'kB', 'MB', 'GB', 'TB'] as const;
const MANAGER_ARCHIVE_SUFFIX = /-(scheduled|prerestore|preswitch)\.zip$|-r2-[^.]+\.zip$|-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.zip$/u;

function localeTag(locale: LocaleCode): string {
  return locale === 'vi' ? 'vi-VN' : 'en-GB';
}

/** Decimal byte size formatted in the reader's locale (e.g. "1,8 GB" in vi). */
export function formatSize(bytes: number, locale: LocaleCode): string {
  let size = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  let unit = 0;
  while (size >= 1000 && unit < SIZE_UNITS.length - 1) {
    size /= 1000;
    unit += 1;
  }
  const formatted = new Intl.NumberFormat(localeTag(locale), {
    minimumFractionDigits: unit === 0 ? 0 : 1,
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(unit === 0 ? Math.round(size) : size);
  return `${formatted} ${SIZE_UNITS[unit]}`;
}

/** Integer count formatted in the reader's locale. */
export function formatCount(value: number, locale: LocaleCode): string {
  return new Intl.NumberFormat(localeTag(locale)).format(Math.max(0, Math.round(value)));
}

/**
 * Format an ISO timestamp as "Today, 08:30", "Yesterday, 22:10", or "28 December"
 * (with year when not in the current year), matching the reader's locale.
 */
export function formatPointTime(iso: string, t: Translate, locale: LocaleCode, now = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const tag = localeTag(locale);
  const current = new Date(now);
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(current) - startOfDay(date)) / 86_400_000);
  const time = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  if (dayDiff === 0) return t('restoring.today', { time });
  if (dayDiff === 1) return t('restoring.yesterday', { time });
  if (date.getFullYear() === current.getFullYear()) {
    return new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long' }).format(date);
  }
  return new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

/** Count chats and characters from `RestorePreview.files` when `contents` is absent. */
export function countPreviewContents(files: readonly BackupFilePreview[]): { readonly chats: number; readonly characters: number } {
  let chats = 0;
  let characters = 0;
  for (const file of files) {
    let name = file.name;
    if (name.startsWith('_users/')) {
      const rest = name.slice('_users/'.length);
      const slash = rest.indexOf('/');
      if (slash < 1) continue;
      if (rest.slice(0, slash) === '_storage') continue;
      name = rest.slice(slash + 1);
    }
    const parts = name.split('/');
    const lower = name.toLowerCase();
    if (((parts[0] === 'chats' && parts.length === 3) || (parts[0] === 'group chats' && parts.length === 2)) && lower.endsWith('.jsonl')) {
      chats += 1;
    } else if (parts[0] === 'characters' && parts.length === 2 && lower.endsWith('.png')) {
      characters += 1;
    }
  }
  return { chats, characters };
}

/** Cap the missing-file list at 5 entries plus an overflow count. */
export function missingFilesSummary(contents: BackupContents | undefined, maxNames = MAX_MISSING_FILES): MissingFilesSummary | null {
  if (!contents || contents.missing.count <= 0) return null;
  const names = contents.missing.names.slice(0, maxNames);
  const overflow = Math.max(0, contents.missing.count - names.length);
  return { count: contents.missing.count, names, overflow };
}

function isManagerArchiveName(archive: BackupManifest): boolean {
  if (archive.autoNamed) return true;
  if (archive.kind) return false;
  return MANAGER_ARCHIVE_SUFFIX.test(archive.name);
}

/** Title shown at the top of the restore sheet for any source. */
export function restoreTitle(source: ResolvedRestoreSource, t: Translate, locale: LocaleCode, now = Date.now()): string {
  switch (source.kind) {
    case 'snapshot':
      return formatPointTime(source.snapshot.createdAt, t, locale, now);
    case 'device':
      return t('restoring.fromDevice', { name: machineName(source.device.label) });
    case 'archive':
      if (source.archive.source === 'uploaded') return source.archive.name;
      if (!isManagerArchiveName(source.archive)) return source.archive.name;
      return formatPointTime(source.archive.createdAt, t, locale, now);
    case 'stream':
      return source.file.name;
    case 'uploaded':
      return source.fromTermux ? t('restoring.fromTermux') : source.archive.name;
  }
}

/** Post-restore toast sentence matching the source's phrasing. */
export function restoreDoneMessage(source: ResolvedRestoreSource, title: string, t: Translate): string {
  if (source.kind === 'device') return t('restoring.done', { name: title });
  return t('restoring.donePoint', { name: title });
}

/** Quick client-side check before reading or uploading a chosen file. */
export function validateZipFile(file: { readonly name: string; readonly size: number }): ZipValidationProblem | null {
  if (file.size <= 0) return 'empty';
  if (!/\.zip$/iu.test(file.name) || file.size < 22) return 'not_zip';
  return null;
}

/** Default state of "Also keep current chats" for a source. */
export function defaultMergeFor(source: ResolvedRestoreSource): boolean {
  return source.kind === 'device' ? defaultTakeMode(source.device.relation) === 'merge' : false;
}

/**
 * True when nothing here is the person's own, so comparison and merge choice are
 * hidden. SillyTavern brings one character with it; more than that are theirs,
 * chatted with or not.
 */
export function isFreshMachine(summary: DataSummary | null): boolean {
  return summary !== null && summary.chats === 0 && summary.characters <= 1;
}

function sourceContents(source: ResolvedRestoreSource): BackupContents | undefined {
  switch (source.kind) {
    case 'snapshot': return source.snapshot.contents;
    case 'device': return source.device.contents;
    case 'archive':
    case 'uploaded':
      return source.archive.contents;
    case 'stream':
      return undefined;
  }
}

/** Build the full presentational view model for `RestoreSheet`. */
export function selectRestoreView(options: {
  readonly source: ResolvedRestoreSource;
  readonly preview: RestorePreview;
  readonly hereVersion?: string | null;
  readonly summary: DataSummary | null;
  readonly merge: boolean;
  readonly anyway: boolean;
  readonly trim: boolean;
  readonly saving: boolean;
  readonly settingsOffer: ManagerSettingsOffer | null;
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly now?: number;
}): RestoreSheetView {
  const { source, preview, hereVersion, summary, merge, anyway, trim, saving, settingsOffer, t, locale, now } = options;
  const fresh = isFreshMachine(summary);
  const mode: RestoreMode = fresh ? 'replace' : (merge ? 'merge' : 'replace');
  const limits = restorePreviewLimits(preview, mode, trim);
  const title = restoreTitle(source, t, locale, now);
  const contents = sourceContents(source);
  const counted = contents ? { chats: contents.chats, characters: contents.characters } : countPreviewContents(preview.files);
  const copyBytes = limits.trimmed ? Math.max(0, preview.totalBytes - limits.trimmed.bytes) : preview.totalBytes;

  const compare: CompareRow[] = [
    {
      id: 'chats',
      label: t('restoring.chats'),
      here: summary ? formatCount(summary.chats, locale) : '…',
      copy: formatCount(counted.chats, locale),
    },
    {
      id: 'characters',
      label: t('restoring.characters'),
      here: summary ? formatCount(summary.characters, locale) : '…',
      copy: formatCount(counted.characters, locale),
    },
    {
      id: 'size',
      label: t('restoring.size'),
      here: summary ? formatSize(summary.sizeBytes, locale) : '…',
      copy: formatSize(copyBytes, locale),
    },
  ];

  const missing = missingFilesSummary(contents);
  const lostChats = !fresh && mode === 'replace' && summary !== null ? Math.max(0, summary.chats - counted.chats) : 0;
  const lostChars = !fresh && mode === 'replace' && summary !== null ? Math.max(0, summary.characters - counted.characters) : 0;
  const chatCharLossLine = lostChats > 0 && lostChars > 0
    ? t('restoring.lossChatsAndChars', {
      chats: formatCount(lostChats, locale),
      characters: formatCount(lostChars, locale),
    })
    : lostChats > 0
      ? t('restoring.lossChatsOnly', { chats: formatCount(lostChats, locale) })
      : lostChars > 0
        ? t('restoring.lossCharsOnly', { characters: formatCount(lostChars, locale) })
        : null;

  const losses = !fresh && mode === 'replace' && preview.losses && preview.losses.files > 0 ? preview.losses : null;
  const lossLine = losses
    ? losses.extensions.length > 0
      ? t('restoring.lossesExtensions', {
        files: formatCount(losses.files, locale),
        size: formatSize(losses.bytes, locale),
        extensions: formatCount(losses.extensions.length, locale),
      })
      : t('restoring.losses', {
        files: formatCount(losses.files, locale),
        size: formatSize(losses.bytes, locale),
      })
    : null;

  const versionLine = source.kind === 'device'
    && source.device.sillyTavernVersion
    && isVersionNewer(source.device.sillyTavernVersion, hereVersion)
    ? t('restoring.newerVersion', { name: machineName(source.device.label), version: source.device.sillyTavernVersion })
    : null;

  const shouldRestoreSettings = fresh
    && (source.kind === 'snapshot' || source.kind === 'device')
    && Boolean(settingsOffer?.available && !settingsOffer.mine);

  return {
    title,
    doneMessage: restoreDoneMessage(source, title, t),
    fresh,
    compare,
    missing,
    chatCharLossLine,
    lossLine,
    versionLine,
    unrecognized: limits.unrecognized,
    capacity: limits.capacity,
    blockedBySize: limits.blockedBySize,
    junkNeeded: limits.junkNeeded,
    junkOffered: limits.junkOffered,
    junkSize: limits.junk ? formatSize(limits.junk.bytes, locale) : null,
    canSubmit: !limits.blockedBySize && (!limits.unrecognized || anyway),
    shouldRestoreSettings,
    showUndoHint: !saving && !fresh,
    showSaverNote: saving,
  };
}

/** Build the API path and JSON body for starting a restore, preserving legacy parameters. */
export function buildRestoreRequest(
  source: ResolvedRestoreSource,
  options: { readonly mode: RestoreMode; readonly force: boolean; readonly trim: boolean },
): RestoreRequestSpec {
  const flags: Record<string, unknown> = {
    mode: options.mode,
    ...(options.force ? { force: true } : {}),
    ...(options.trim ? { trim: true } : {}),
  };
  switch (source.kind) {
    case 'snapshot':
      return {
        path: `/api/v1/r2/snapshots/${encodeURIComponent(source.snapshot.id)}/restore`,
        body: { profileId: source.snapshot.profileId, ...flags },
      };
    case 'device':
      return {
        path: `/api/v1/devices/${encodeURIComponent(source.device.id)}/take`,
        body: flags,
      };
    case 'archive':
      return {
        path: `/api/v1/backups/${encodeURIComponent(source.archive.id)}/restore`,
        body: flags,
      };
    case 'uploaded':
      return {
        path: `/api/v1/backups/${encodeURIComponent(source.archive.id)}/restore`,
        body: {
          ...flags,
          discard: true,
          ...(source.fromTermux ? { keepSafetyFor: 'before-termux' } : {}),
        },
      };
    case 'stream':
      return {
        path: '/api/v1/backups/stream/restore',
        body: { uploadId: source.uploadId, ...flags },
      };
  }
}

/** Build the API path and optional body for previewing a source before restoring. */
export function buildPreviewRequest(source: RestoreSource): { readonly path: string; readonly body?: Record<string, unknown> } {
  switch (source.kind) {
    case 'snapshot':
      return {
        path: `/api/v1/r2/snapshots/${encodeURIComponent(source.snapshot.id)}/preview`,
        body: { profileId: source.snapshot.profileId },
      };
    case 'device':
      return { path: `/api/v1/devices/${encodeURIComponent(source.device.id)}/preview` };
    case 'archive':
      return { path: `/api/v1/backups/${encodeURIComponent(source.archive.id)}/preview` };
  }
}

/** Snapshot/archive/device type guard for preview payloads returned by the server. */
export function isRestorePreview(value: unknown): value is RestorePreview {
  return typeof value === 'object'
    && value !== null
    && 'files' in value
    && Array.isArray((value as RestorePreview).files);
}

/** Confirmation sheet copy shown when chats were written after a restore. */
export interface UndoConfirmView {
  readonly title: string;
  readonly body: string;
  readonly act: string;
}

/** Return confirmation copy when undoing would set aside newer chats, or null to undo immediately. */
export function selectUndoConfirm(kept: KeptData | null, t: Translate): UndoConfirmView | null {
  if (!kept?.changedSince) return null;
  const returnButton = kept.undone ? t('kit.undo') : t('dataview.useAgain');
  return {
    title: t('restoring.undoConfirmTitle'),
    body: t('restoring.undoConfirmBody', { button: returnButton }),
    act: kept.undone ? t('dataview.useAgain') : t('kit.undo'),
  };
}

/** Re-export for convenience where a caller inspects snapshot metadata. */
export type { R2SnapshotSummary, OtherDevice, BackupManifest };
