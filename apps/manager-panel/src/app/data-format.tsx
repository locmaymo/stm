/**
 * Locale-aware size and timestamp formatters for the Data screen.
 */
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';

const BYTE_UNITS = ['B', 'kB', 'MB', 'GB', 'TB'] as const;

export function localeTagFor(locale: LocaleCode): string {
  return locale === 'vi' ? 'vi-VN' : 'en-GB';
}

/** Format a byte size with decimal units and the reader's locale separator (e.g. "1,8 GB"). */
export function formatSize(bytes: number, locale: LocaleCode): string {
  let size = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  let unit = 0;
  while (size >= 1000 && unit < BYTE_UNITS.length - 1) {
    size /= 1000;
    unit += 1;
  }
  const formatter = new Intl.NumberFormat(localeTagFor(locale), {
    minimumFractionDigits: unit === 0 ? 0 : 1,
    maximumFractionDigits: unit === 0 ? 0 : 1,
  });
  return `${formatter.format(unit === 0 ? Math.round(size) : size)} ${BYTE_UNITS[unit]}`;
}

function isSameLocalDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

export function formatClockDate(date: Date, locale: LocaleCode): string {
  return new Intl.DateTimeFormat(localeTagFor(locale), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/** Format an ISO timestamp as local 24-hour clock (e.g. "14:05"). */
export function formatClock(iso: string, locale: LocaleCode): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return formatClockDate(at, locale);
}

/** Local calendar day key ("YYYY-MM-DD") for grouping backups by day. */
export function dayKeyFor(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Day group heading: "Today", "Yesterday", or "28 December" (with year if older). */
export function formatDayHeading(
  iso: string,
  locale: LocaleCode,
  t: Translate,
  now: number = Date.now(),
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const today = new Date(now);
  if (isSameLocalDay(at, today)) return t('dataview.today');
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (isSameLocalDay(at, yesterday)) return t('dataview.yesterday');
  const sameYear = at.getFullYear() === today.getFullYear();
  return new Intl.DateTimeFormat(localeTagFor(locale), {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
}

/** Format a saved copy timestamp as "Today, 14:05", "Yesterday, 22:10", or "28 December". */
export function formatPointTime(
  iso: string,
  locale: LocaleCode,
  t: Translate,
  now: number = Date.now(),
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const today = new Date(now);
  if (isSameLocalDay(at, today)) return t('dataview.todayAt', { time: formatClockDate(at, locale) });
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (isSameLocalDay(at, yesterday)) return t('dataview.yesterdayAt', { time: formatClockDate(at, locale) });
  const sameYear = at.getFullYear() === today.getFullYear();
  return new Intl.DateTimeFormat(localeTagFor(locale), {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
}

/** Lowercase-friendly timestamp for inline kept-data copy ("today 14:05", "yesterday 22:10", or date). */
export function formatKeptTime(
  iso: string,
  locale: LocaleCode,
  t: Translate,
  now: number = Date.now(),
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const today = new Date(now);
  if (isSameLocalDay(at, today)) return t('dataview.todayAtLower', { time: formatClockDate(at, locale) });
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (isSameLocalDay(at, yesterday)) return t('dataview.yesterdayAtLower', { time: formatClockDate(at, locale) });
  const sameYear = at.getFullYear() === today.getFullYear();
  return new Intl.DateTimeFormat(localeTagFor(locale), {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
}
