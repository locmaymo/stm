/**
 * Pure formatting, UTC bucketing, and maker-recognition helpers for the
 * Statistics screen. Keeping these pure lets tests cover UTC boundaries,
 * brand matching, and number formatting directly.
 */
import type { MetricsBucket, MetricsSnapshot } from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import type { BrandId } from './brands.js';

export type StatsDays = 7 | 30 | 90;
export type ChartMeasure = 'requests' | 'totalTokens';

export interface DailyBar {
  readonly id: string;
  readonly axis: string;
  readonly full: string;
  readonly requests: number;
  readonly totalTokens: number;
}

export interface CompactNumber {
  readonly num: string;
  readonly unit: string;
}

const DAY_MS = 86_400_000;

function localeTag(locale: LocaleCode): string {
  return locale === 'vi' ? 'vi-VN' : 'en-US';
}

/** One decimal place using comma in Vietnamese and period in English. */
export function formatDecimal(value: number, locale: LocaleCode): string {
  const fixed = value.toFixed(1);
  return locale === 'vi' ? fixed.replace('.', ',') : fixed;
}

export function formatCount(value: number, locale: LocaleCode): string {
  return Math.round(value).toLocaleString(localeTag(locale));
}

/** Compact number for KPI tiles and row summaries. */
export function formatCompact(value: number, locale: LocaleCode, t: Translate): CompactNumber {
  const safe = Math.max(0, value);
  if (safe < 1_000) return { num: formatCount(safe, locale), unit: '' };
  if (safe >= 1_000_000_000) return { num: formatDecimal(safe / 1_000_000_000, locale), unit: t('statsview.unitBillion') };
  if (safe >= 1_000_000) return { num: formatDecimal(safe / 1_000_000, locale), unit: t('statsview.unitMillion') };
  const num = safe >= 100_000 ? formatCount(Math.round(safe / 1_000), locale) : formatDecimal(safe / 1_000, locale);
  return { num, unit: t('statsview.unitThousand') };
}

/** Compact number joined with its unit, ready to interpolate into a sentence. */
export function formatCompactInline(value: number, locale: LocaleCode, t: Translate): string {
  const { num, unit } = formatCompact(value, locale, t);
  if (!unit) return num;
  return locale === 'vi' ? `${num} ${unit}` : `${num}${unit}`;
}

/** Short tick label for the chart Y-axis so narrow 360px screens never clip. */
export function formatAxisValue(value: number, locale: LocaleCode): string {
  const safe = Math.max(0, value);
  if (safe < 1_000) return String(Math.round(safe));
  if (safe >= 1_000_000) {
    const m = safe / 1_000_000;
    const text = m >= 10 ? String(Math.round(m)) : formatDecimal(m, locale);
    return `${text}M`;
  }
  const k = safe / 1_000;
  const text = k >= 10 ? String(Math.round(k)) : formatDecimal(k, locale);
  return `${text}K`;
}

/** Percentage rate, or `-` when the server had no eligible samples. */
export function formatRate(rate: number | null, locale: LocaleCode): string {
  if (rate === null || !Number.isFinite(rate)) return '-';
  return `${formatDecimal(rate * 100, locale)}%`;
}

/** Average response latency in ms or seconds. */
export function formatLatency(ms: number, requests: number, locale: LocaleCode, t: Translate): string {
  if (requests <= 0 || !Number.isFinite(ms)) return '-';
  if (ms < 1_000) return t('statsview.latencyMs', { value: Math.round(ms) });
  return t('statsview.latencySeconds', { value: formatDecimal(ms / 1_000, locale) });
}

/** Span of app or SillyTavern usage, matching 1.3.6 unit thresholds. */
export function formatUsageDuration(seconds: number, locale: LocaleCode, t: Translate): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  if (safe >= 48 * 3_600) return t('statsview.durationDays', { value: formatDecimal(safe / 86_400, locale) });
  if (safe >= 3_600) return t('statsview.durationHours', { value: formatDecimal(safe / 3_600, locale) });
  if (safe >= 60) return t('statsview.durationMinutes', { value: String(Math.round(safe / 60)) });
  return t('statsview.durationSeconds', { value: String(Math.round(safe)) });
}

/**
 * Recognise a known maker's logo from a model or provider name.
 * Returns null for unknown hosts, custom proxies, and third-party models so no
 * wrong brand mark is ever drawn.
 */
export function brandForMetric(key: string, kind: 'model' | 'provider'): BrandId | null {
  const raw = key.trim().toLowerCase();
  if (!raw || raw === 'unknown') return null;
  if (raw === 'anthropic' || raw.includes('anthropic') || raw.includes('claude')) return 'claude';
  if (raw.includes('gemini')) return 'gemini';
  if (raw === 'google' || raw.includes('googleapis.com') || raw.includes('google-ai') || raw.startsWith('google/') || raw.includes('vertex')) {
    return kind === 'provider' ? 'google' : 'gemini';
  }
  if (raw.includes('deepseek')) return 'deepseek';
  if (raw === 'openai' || raw.includes('openai.com') || raw.startsWith('openai/') || /\b(?:gpt|chatgpt|o[134](?:-|$))/u.test(raw)) {
    return 'openai';
  }
  if (raw.includes('github')) return 'github';
  if (raw.includes('cloudflare') || raw.endsWith('.workers.dev')) return 'cloudflare';
  return null;
}

/** Format a YYYY-MM-DD UTC date key the same way 1.3.6 displays it. */
export function formatUtcDay(key: string, locale: LocaleCode): string {
  const date = new Date(`${key}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return key;
  return date.toLocaleDateString(localeTag(locale), { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function formatAxisDay(key: string, locale: LocaleCode): string {
  const [month, day] = key.slice(5).split('-');
  return locale === 'vi' ? `${day}/${month}` : `${month}/${day}`;
}

/**
 * Build UTC chart bars for 7, 30, or 90 days.
 * 7 and 30 days keep one bar per UTC day; 90 days groups into 30 three-day UTC
 * buckets so every column stays visible and tappable on a 360px phone screen.
 */
export function buildChartBars(
  daily: readonly MetricsBucket[],
  to: string,
  days: StatsDays,
  locale: LocaleCode,
): readonly DailyBar[] {
  const byDay = new Map(daily.map((bucket) => [bucket.key, bucket]));
  const endDate = new Date(`${to.slice(0, 10)}T00:00:00.000Z`);
  const endMs = Number.isNaN(endDate.getTime()) ? Date.now() : endDate.getTime();
  const series = Array.from({ length: days }, (_, index) => {
    const key = new Date(endMs - (days - index - 1) * DAY_MS).toISOString().slice(0, 10);
    const bucket = byDay.get(key);
    return { key, requests: bucket?.requests ?? 0, totalTokens: bucket?.totalTokens ?? 0 };
  });

  if (days === 7) {
    return series.map((day) => ({
      id: day.key,
      axis: formatAxisDay(day.key, locale),
      full: formatUtcDay(day.key, locale),
      requests: day.requests,
      totalTokens: day.totalTokens,
    }));
  }

  const labelIndices = new Set([0, 7, 15, 22, 29]);

  if (days === 30) {
    return series.map((day, index) => ({
      id: day.key,
      axis: labelIndices.has(index) ? formatAxisDay(day.key, locale) : '',
      full: formatUtcDay(day.key, locale),
      requests: day.requests,
      totalTokens: day.totalTokens,
    }));
  }

  // 90 days -> 30 three-day UTC groups.
  const bars: DailyBar[] = [];
  for (let group = 0; group < 30; group += 1) {
    const slice = series.slice(group * 3, group * 3 + 3);
    const first = slice[0]!;
    const last = slice.at(-1)!;
    const requests = slice.reduce((sum, item) => sum + item.requests, 0);
    const totalTokens = slice.reduce((sum, item) => sum + item.totalTokens, 0);
    bars.push({
      id: `${first.key}:${last.key}`,
      axis: labelIndices.has(group) ? formatAxisDay(last.key, locale) : '',
      full: `${formatUtcDay(first.key, locale)} - ${formatUtcDay(last.key, locale)}`,
      requests,
      totalTokens,
    });
  }
  return bars;
}

/** Nice rounded Y-axis ceiling and midpoint for a bar series. */
export function chartScale(values: readonly number[]): { readonly top: number; readonly mid: number } {
  const max = Math.max(0, ...values);
  if (max === 0) return { top: 4, mid: 2 };
  if (max <= 4) return { top: max, mid: Math.floor(max / 2) };
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const scaled = max / magnitude;
  const nice = scaled <= 1.2 ? 1.2
    : scaled <= 1.5 ? 1.5
      : scaled <= 2 ? 2
        : scaled <= 2.5 ? 2.5
          : scaled <= 3 ? 3
            : scaled <= 4 ? 4
              : scaled <= 5 ? 5
                : scaled <= 6 ? 6
                  : scaled <= 8 ? 8 : 10;
  const top = Math.max(4, Math.ceil((nice * magnitude) / 2) * 2);
  return { top, mid: Math.round(top / 2) };
}

/** Default to the latest non-empty bar so mobile readers see a concrete reading right away. */
export function defaultActiveBarId(bars: readonly DailyBar[], measure: ChartMeasure): string | null {
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]!;
    if (bar[measure] > 0) return bar.id;
  }
  return bars.at(-1)?.id ?? null;
}

/** True when no model requests have been recorded in the selected window. */
export function isMetricsEmpty(snapshot: MetricsSnapshot): boolean {
  return snapshot.totals.requests === 0
    && snapshot.daily.length === 0
    && snapshot.models.length === 0
    && snapshot.providers.length === 0;
}
