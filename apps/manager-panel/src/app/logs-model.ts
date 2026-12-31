/**
 * Pure helpers for the Logs screen and reusable LogLines viewer: tab/search
 * filtering, formatting for copy and download, scroll detection, and plain
 * error hints.
 */
import {
  foldForSearch,
  translateLogEntry,
  type LogEntry,
  type LogSourceFilter,
} from '../../../../packages/contracts/src/index.js';
import type { MessageKey } from '../i18n.js';

export type LogTab = 'all' | 'error' | 'sillytavern' | 'stm';

export const BOTTOM_SLACK_PX = 48;

export interface LogAdvice {
  readonly titleKey: MessageKey;
  readonly noteKey: MessageKey;
}

/** Which server source filter to poll for a given log tab. */
export function logSourceForTab(tab: LogTab): LogSourceFilter {
  return tab === 'sillytavern' ? 'sillytavern' : 'all';
}

/** Format an ISO timestamp as 24-hour HH:MM:SS in local time. */
export function formatLogTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Narrow a log buffer by active tab and optional accent-insensitive search text. */
export function filterLogEntries(
  entries: readonly LogEntry[],
  tab: LogTab,
  query = '',
  catalog: Record<string, unknown> = {},
): readonly LogEntry[] {
  const byTab = tab === 'all'
    ? entries
    : tab === 'error'
      ? entries.filter((entry) => entry.level === 'error')
      : tab === 'sillytavern'
        ? entries.filter((entry) => entry.source === 'sillytavern')
        : entries.filter((entry) => entry.source !== 'sillytavern');
  const needle = foldForSearch(query.trim());
  if (!needle) return byTab;
  return byTab.filter((entry) => {
    const translated = translateLogEntry(entry, catalog);
    const time = formatLogTime(entry.timestamp);
    const haystack = foldForSearch(`${time} ${entry.source} ${entry.message} ${translated}`);
    return haystack.includes(needle);
  });
}

/** Join visible log lines into plain text for clipboard copy or `.txt` download. */
export function formatLogsForCopy(entries: readonly LogEntry[], catalog: Record<string, unknown>): string {
  return entries
    .map((entry) => {
      const at = formatLogTime(entry.timestamp);
      const tag = entry.source === 'sillytavern' ? 'SillyTavern' : 'STM';
      const text = translateLogEntry(entry, catalog);
      return at ? `${at} [${tag}] ${text}` : `[${tag}] ${text}`;
    })
    .join('\n');
}

/** Filename for a downloaded log snapshot: `stm-logs-YYYY-MM-DD-HH-mm.txt`. */
export function logsDownloadFilename(at: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}-${pad(at.getMinutes())}`;
  return `stm-logs-${date}-${time}.txt`;
}

/** Whether a scroll viewport is close enough to the bottom to keep following new lines. */
export function isNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  slack: number = BOTTOM_SLACK_PX,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= slack;
}

/** Match the latest familiar error line to a plain-language troubleshooting hint. */
export function explainLatestError(
  entries: readonly LogEntry[],
  catalog: Record<string, unknown> = {},
): LogAdvice | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry || entry.level !== 'error') continue;
    const text = `${entry.message} ${translateLogEntry(entry, catalog)}`.toLowerCase();
    if (text.includes('401') || text.includes('api-key') || text.includes('unauthorized')) {
      return { titleKey: 'logview.adviceAuthTitle', noteKey: 'logview.adviceAuthNote' };
    }
    if (text.includes('429') || text.includes('rate_limit') || text.includes('too many requests')) {
      return { titleKey: 'logview.adviceRateTitle', noteKey: 'logview.adviceRateNote' };
    }
    if (text.includes('econnrefused') || text.includes('etimedout') || text.includes('enotfound')) {
      return { titleKey: 'logview.adviceNetTitle', noteKey: 'logview.adviceNetNote' };
    }
  }
  return null;
}
