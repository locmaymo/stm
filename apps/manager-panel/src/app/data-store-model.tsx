/**
 * Pure schedule presets and storage usage meter helpers for the Storage sheet
 * and Auto-backup card.
 */
import type { R2CloudflareUsage, R2Config } from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { formatSize, localeTagFor } from './data-format.js';

export const R2_UPLOAD_CHOICES = [
  { id: '5m', label: 'dataview.every5m', hotIntervalMinutes: 5, coldIntervalHours: 6 },
  { id: '15m', label: 'dataview.every15m', hotIntervalMinutes: 15, coldIntervalHours: 12 },
  { id: '1h', label: 'dataview.every1h', hotIntervalMinutes: 60, coldIntervalHours: 24 },
] as const;

export type UploadPresetId = (typeof R2_UPLOAD_CHOICES)[number]['id'];

export const R2_HISTORY_CHOICES = [
  { id: '7d', label: 'dataview.keep7d', keepRecent: 24, keepDaily: 7, keepWeekly: 0 },
  { id: '30d', label: 'dataview.keep30d', keepRecent: 24, keepDaily: 30, keepWeekly: 0 },
  { id: '3m', label: 'dataview.keep3m', keepRecent: 24, keepDaily: 14, keepWeekly: 13 },
  { id: '1y', label: 'dataview.keep1y', keepRecent: 24, keepDaily: 14, keepWeekly: 52 },
] as const;

export type HistoryPresetId = (typeof R2_HISTORY_CHOICES)[number]['id'];

export const LOCAL_BACKUP_CHOICES = [
  { id: '30m', label: 'dataview.every30m', intervalMinutes: 30 },
  { id: '1h', label: 'dataview.every1h', intervalMinutes: 60 },
  { id: '6h', label: 'dataview.every6h', intervalMinutes: 360 },
  { id: '1d', label: 'dataview.every1d', intervalMinutes: 1440 },
] as const;

export type LocalSchedulePresetId = (typeof LOCAL_BACKUP_CHOICES)[number]['id'];

export function matchUploadChoice(hotIntervalMinutes: number, coldIntervalHours: number): UploadPresetId | null {
  return R2_UPLOAD_CHOICES.find(
    (choice) => choice.hotIntervalMinutes === hotIntervalMinutes && choice.coldIntervalHours === coldIntervalHours,
  )?.id ?? null;
}

export function matchHistoryChoice(keepRecent: number, keepDaily: number, keepWeekly: number): HistoryPresetId | null {
  return R2_HISTORY_CHOICES.find(
    (choice) => choice.keepRecent === keepRecent && choice.keepDaily === keepDaily && choice.keepWeekly === keepWeekly,
  )?.id ?? null;
}

export interface StorageMeterView {
  readonly usedText: string;
  readonly limitText: string | null;
  readonly percent: number | null;
  readonly warn: boolean;
  readonly note: string | null;
}

/** Real storage usage meter for the Auto-backup card and StoreSheet; null when nothing real is known. */
export function selectCloudMeter(config: R2Config, locale: LocaleCode, t: Translate): StorageMeterView | null {
  if (config.mode === 'google') {
    const storage = config.google?.storage ?? null;
    const backupBytes = storage?.backupBytes ?? config.usage.storageBytes;
    if (storage && storage.limitBytes !== null && storage.limitBytes > 0) {
      const percent = Math.min(100, (storage.usedBytes / storage.limitBytes) * 100);
      return {
        usedText: formatSize(storage.usedBytes, locale),
        limitText: formatSize(storage.limitBytes, locale),
        percent,
        warn: percent > 85,
        note: backupBytes > 0 ? t('dataview.driveBackupShare', { used: formatSize(backupBytes, locale) }) : null,
      };
    }
    if (backupBytes > 0) {
      return { usedText: formatSize(backupBytes, locale), limitText: null, percent: null, warn: false, note: null };
    }
    return null;
  }
  const used = config.usage.storageBytes;
  const limit = config.limits.maxStorageBytes;
  if (limit > 0) {
    const percent = Math.min(100, (used / limit) * 100);
    return {
      usedText: formatSize(used, locale),
      limitText: formatSize(limit, locale),
      percent,
      warn: percent > 85,
      note: null,
    };
  }
  return used > 0
    ? { usedText: formatSize(used, locale), limitText: null, percent: null, warn: false, note: null }
    : null;
}

export interface UsageBarItem {
  readonly id: 'storage' | 'writes' | 'reads';
  readonly label: string;
  readonly valueText: string;
  readonly percent: number;
  readonly warn: boolean;
}

/** Usage meters for StoreSheet (Cloudflare analytics when available, otherwise STM's own count). */
export function selectUsageBars(
  config: R2Config,
  cfUsage: R2CloudflareUsage | null,
  locale: LocaleCode,
  t: Translate,
): readonly UsageBarItem[] {
  const nf = new Intl.NumberFormat(localeTagFor(locale));
  const pct = (used: number, limit: number): number => (limit > 0 ? Math.min(100, (used / limit) * 100) : 0);

  if (config.mode === 'cloudflare' && cfUsage) {
    const storageUsed = cfUsage.account.storageBytes ?? 0;
    const storageLimit = cfUsage.freeTier.storageBytes;
    const writesUsed = cfUsage.account.operations.classA;
    const writesLimit = cfUsage.freeTier.classA;
    const readsUsed = cfUsage.account.operations.classB;
    const readsLimit = cfUsage.freeTier.classB;
    return [
      {
        id: 'storage',
        label: t('dataview.storageUsed'),
        valueText: cfUsage.account.storageBytes === null
          ? '—'
          : t('dataview.storageSpace', { used: formatSize(storageUsed, locale), limit: formatSize(storageLimit, locale) }),
        percent: pct(storageUsed, storageLimit),
        warn: pct(storageUsed, storageLimit) >= 80,
      },
      {
        id: 'writes',
        label: t('dataview.usageWrites'),
        valueText: `${nf.format(writesUsed)} / ${nf.format(writesLimit)}`,
        percent: pct(writesUsed, writesLimit),
        warn: pct(writesUsed, writesLimit) >= 80,
      },
      {
        id: 'reads',
        label: t('dataview.usageReads'),
        valueText: `${nf.format(readsUsed)} / ${nf.format(readsLimit)}`,
        percent: pct(readsUsed, readsLimit),
        warn: pct(readsUsed, readsLimit) >= 80,
      },
    ];
  }

  const items: UsageBarItem[] = [];
  if (config.limits.maxStorageBytes > 0) {
    const percent = pct(config.usage.storageBytes, config.limits.maxStorageBytes);
    items.push({
      id: 'storage',
      label: t('dataview.storageUsed'),
      valueText: t('dataview.storageSpace', {
        used: formatSize(config.usage.storageBytes, locale),
        limit: formatSize(config.limits.maxStorageBytes, locale),
      }),
      percent,
      warn: percent >= 90,
    });
  }
  if (config.mode !== 'google' && config.limits.maxWriteOperations > 0) {
    const percent = pct(config.usage.writeOperations, config.limits.maxWriteOperations);
    items.push({
      id: 'writes',
      label: t('dataview.usageWrites'),
      valueText: `${nf.format(config.usage.writeOperations)} / ${nf.format(config.limits.maxWriteOperations)}`,
      percent,
      warn: percent >= 90,
    });
  }
  if (config.mode !== 'google' && config.limits.maxReadOperations > 0) {
    const percent = pct(config.usage.readOperations, config.limits.maxReadOperations);
    items.push({
      id: 'reads',
      label: t('dataview.usageReads'),
      valueText: `${nf.format(config.usage.readOperations)} / ${nf.format(config.limits.maxReadOperations)}`,
      percent,
      warn: percent >= 90,
    });
  }
  return items;
}
