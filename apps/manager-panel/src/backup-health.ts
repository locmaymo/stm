/** What the console says about backups: when, and which files are missing. */
import type { BackupContents, BackupHealth } from '../../../packages/contracts/src/index.js';
import type { LocaleCode } from './preferences.js';

/** Maximum missing file names listed before the rest become a count. */
const MAX_SHOWN_MISSING = 20;

export interface MissingFilesView {
  readonly count: number;
  readonly names: readonly string[];
  readonly overflow: number;
}

/** Prepare the missing-file list (capped at 20 names) when a backup is short. */
export function missingFilesView(contents: BackupContents): MissingFilesView | null {
  if (contents.missing.count <= 0) return null;
  const names = contents.missing.names.slice(0, MAX_SHOWN_MISSING);
  const overflow = Math.max(0, contents.missing.count - names.length);
  return { count: contents.missing.count, names, overflow };
}

/** The newer of the local and cloud timestamps, or null if neither has a backup yet. */
export function latestBackupAt(health: BackupHealth): string | null {
  const localIso = health.local.lastAt;
  const cloudIso = health.cloud.lastAt;
  const localMs = localIso ? Date.parse(localIso) : Number.NaN;
  const cloudMs = cloudIso ? Date.parse(cloudIso) : Number.NaN;
  const localValid = !Number.isNaN(localMs);
  const cloudValid = !Number.isNaN(cloudMs);
  if (!localValid && !cloudValid) return null;
  if (localValid && !cloudValid) return localIso;
  if (!localValid && cloudValid) return cloudIso;
  return cloudMs > localMs ? cloudIso : localIso;
}

/** Format an ISO timestamp as a short relative phrase in the reader's language. */
export function formatRelativeTime(iso: string, locale: LocaleCode, now = Date.now()): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const elapsed = Math.max(0, now - at);
  const localeTag = locale === 'vi' ? 'vi-VN' : 'en-GB';
  const format = new Intl.RelativeTimeFormat(localeTag, { numeric: 'auto' });
  if (elapsed < 60_000) return locale === 'vi' ? 'vừa xong' : 'just now';
  if (elapsed < 3_600_000) return format.format(-Math.max(1, Math.round(elapsed / 60_000)), 'minute');
  if (elapsed < 86_400_000) return format.format(-Math.max(1, Math.round(elapsed / 3_600_000)), 'hour');
  if (elapsed < 30 * 86_400_000) return format.format(-Math.max(1, Math.round(elapsed / 86_400_000)), 'day');
  return new Date(at).toLocaleDateString(localeTag, { day: 'numeric', month: 'short', year: 'numeric' });
}
