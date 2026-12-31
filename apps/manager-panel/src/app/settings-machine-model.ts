/**
 * Pure sampling, formatting, and option helpers for the RAM & storage screen.
 */
import type { BackupManifest, SystemSnapshot } from '../../../../packages/contracts/src/index.js';

export const MAX_METRIC_SAMPLES = 30;
export const MEMORY_CACHE_PRESETS = ['0', '50mb', '100mb', '250mb', '500mb'] as const;
export const CHAT_BACKUP_PRESETS = [5, 20, 50, 100, 200] as const;

export interface MetricSample {
  readonly generatedAt: string;
  readonly cpu: number | null;
  readonly ramPercent: number;
  readonly diskPercent: number | null;
}

/** Clamp a percentage into [0, 100]. */
export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/** Convert a live SystemSnapshot into one real time-series sample. */
export function sampleFromSnapshot(snapshot: SystemSnapshot): MetricSample {
  const cpu = snapshot.cpu.usagePercent === null ? null : clampPercent(snapshot.cpu.usagePercent);
  const ramPercent = snapshot.memory.totalBytes > 0
    ? Math.round(clampPercent((snapshot.memory.usedBytes / snapshot.memory.totalBytes) * 100))
    : 0;
  let diskPercent: number | null = null;
  if (!snapshot.storage.inMemory && snapshot.storage.totalBytes !== null && snapshot.storage.freeBytes !== null && snapshot.storage.totalBytes > 0) {
    const used = Math.max(0, snapshot.storage.totalBytes - snapshot.storage.freeBytes);
    diskPercent = Math.round(clampPercent((used / snapshot.storage.totalBytes) * 100));
  }
  return { generatedAt: snapshot.generatedAt, cpu, ramPercent, diskPercent };
}

/** Append a real sample to a bounded ring buffer, ignoring duplicate timestamps. */
export function appendMetricSample(
  history: readonly MetricSample[],
  snapshot: SystemSnapshot,
  max: number = MAX_METRIC_SAMPLES,
): readonly MetricSample[] {
  if (history.at(-1)?.generatedAt === snapshot.generatedAt) return history;
  const next = [...history, sampleFromSnapshot(snapshot)];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Extract non-null numeric series from collected samples. */
export function extractSeries(
  history: readonly MetricSample[],
  pick: (sample: MetricSample) => number | null,
): readonly number[] {
  const values: number[] = [];
  for (const sample of history) {
    const value = pick(sample);
    if (value !== null && Number.isFinite(value)) values.push(value);
  }
  return values;
}

/** Build an SVG path for real sparkline points (requires at least 2 points). */
export function sparklinePath(
  points: readonly number[],
  width: number = 180,
  height: number = 42,
  padY: number = 4,
): string {
  if (points.length < 2) return '';
  const span = points.length - 1;
  return points
    .map((value, index) => {
      const x = (index / span) * width;
      const clamped = clampPercent(value);
      const y = height - padY - (clamped / 100) * (height - padY * 2);
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
}

/** Memory cache choices, preserving a hand-edited value from config.yaml if present. */
export function memoryCacheOptions(current: string | undefined): readonly string[] {
  const trimmed = current?.trim();
  if (!trimmed || (MEMORY_CACHE_PRESETS as readonly string[]).includes(trimmed)) {
    return MEMORY_CACHE_PRESETS;
  }
  return [...MEMORY_CACHE_PRESETS, trimmed];
}

/** Chat backup count choices, preserving a hand-edited value from config.yaml if present. */
export function chatBackupCountOptions(current: number | undefined): readonly number[] {
  if (typeof current !== 'number' || !Number.isInteger(current) || current < 1) {
    return CHAT_BACKUP_PRESETS;
  }
  if ((CHAT_BACKUP_PRESETS as readonly number[]).includes(current)) {
    return CHAT_BACKUP_PRESETS;
  }
  return [...CHAT_BACKUP_PRESETS, current].sort((left, right) => left - right);
}

/** Human label for a SillyTavern memoryCacheCapacity string (`100mb` -> `100 MB`, `0` -> off). */
export function formatMemoryCacheLabel(value: string, offLabel: string): string {
  if (value === '0') return offLabel;
  const match = /^(\d+)(kb|mb|gb)$/iu.exec(value.trim());
  if (!match) return value;
  return `${match[1]} ${match[2]!.toUpperCase()}`;
}

/** Total byte size of local backup archives held on this machine. */
export function sumArchiveBytes(archives: readonly Pick<BackupManifest, 'sizeBytes'>[]): number {
  let total = 0;
  for (const archive of archives) {
    if (Number.isFinite(archive.sizeBytes) && archive.sizeBytes > 0) total += archive.sizeBytes;
  }
  return total;
}
