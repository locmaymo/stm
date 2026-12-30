import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { translateLogEntry, type LogEntry, type LogPage, type LogSourceFilter } from '../../../../packages/contracts/src/index.js';
import { logCatalog, type MessageKey } from '../i18n.js';
import { apiFetch } from '../session.js';
import { useLiveLogs } from '../use-live-logs.js';
import { usePoll } from '../use-poll.js';
import { Button, copyText, Page, useTalk } from './kit.js';
import { useManager } from './manager.js';

export type LogTab = 'all' | 'error' | 'sillytavern' | 'stm';

const LOG_POLL_MS = 3000;
const BOTTOM_SLACK_PX = 48;

const TABS: ReadonlyArray<{ readonly id: LogTab; readonly label: MessageKey }> = [
  { id: 'all', label: 'logview.all' },
  { id: 'error', label: 'logview.errors' },
  { id: 'sillytavern', label: 'logview.sillytavern' },
  { id: 'stm', label: 'logview.stm' },
];

/** Which server source filter to poll for a given log tab. */
export function logSourceForTab(tab: LogTab): LogSourceFilter {
  return tab === 'sillytavern' ? 'sillytavern' : 'all';
}

/** Narrow a log buffer to the entries belonging to the active tab. */
export function filterLogEntries(entries: readonly LogEntry[], tab: LogTab): readonly LogEntry[] {
  if (tab === 'all') return entries;
  if (tab === 'error') return entries.filter((entry) => entry.level === 'error');
  if (tab === 'sillytavern') return entries.filter((entry) => entry.source === 'sillytavern');
  return entries.filter((entry) => entry.source !== 'sillytavern');
}

/** Format an ISO timestamp as 24-hour HH:MM in local time. */
export function formatLogTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Join visible log lines into plain text for the clipboard. */
export function formatLogsForCopy(entries: readonly LogEntry[], catalog: Record<string, unknown>): string {
  return entries
    .map((entry) => {
      const at = formatLogTime(entry.timestamp);
      const text = translateLogEntry(entry, catalog);
      return at ? `${at} ${text}` : text;
    })
    .join('\n');
}

/** Whether a scroll viewport is close enough to the bottom to keep following new lines. */
export function isNearBottom(scrollTop: number, clientHeight: number, scrollHeight: number, slack: number = BOTTOM_SLACK_PX): boolean {
  return scrollHeight - scrollTop - clientHeight <= slack;
}

export function LogsScreen({ back }: { back: () => void }) {
  const { t, preferences } = useManager();
  const { say } = useTalk();
  const [tab, setTab] = useState<LogTab>('all');
  const source = logSourceForTab(tab);
  const live = useLiveLogs(source);
  const [loaded, setLoaded] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const anchorRef = useRef<{ readonly height: number; readonly top: number } | null>(null);

  useEffect(() => {
    setLoaded(false);
    atBottomRef.current = true;
    anchorRef.current = null;
  }, [source]);

  useEffect(() => {
    atBottomRef.current = true;
  }, [tab]);

  const poll = useCallback(async () => {
    const asked = source;
    try {
      const response = await apiFetch(`/api/v1/logs?after=${live.cursor()}&source=${asked}`, { credentials: 'same-origin' });
      if (!response.ok) return;
      const page = await response.json() as LogPage;
      live.accept(page, asked);
      setLoaded(true);
    } catch {
      // Next tick retries.
    }
  }, [live, source]);

  usePoll(poll, { intervalMs: LOG_POLL_MS });

  const catalog = useMemo(() => logCatalog(preferences.locale), [preferences.locale]);
  const shown = useMemo(() => filterLogEntries(live.entries, tab), [live.entries, tab]);
  const oldestId = shown[0]?.id ?? null;
  const latestId = shown.at(-1)?.id ?? null;

  useEffect(() => {
    if (live.entries.length > 0) setLoaded(true);
  }, [live.entries.length]);

  // Keep the reader's position steady when older lines are prepended above.
  useEffect(() => {
    const element = listRef.current;
    const previous = anchorRef.current;
    if (!element || !previous) return;
    anchorRef.current = null;
    element.scrollTop = previous.top + (element.scrollHeight - previous.height);
  }, [oldestId]);

  // Follow the newest line automatically while the reader is at the bottom.
  useEffect(() => {
    const element = listRef.current;
    if (!element || !atBottomRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [latestId, tab]);

  const onScroll = () => {
    const element = listRef.current;
    if (!element) return;
    atBottomRef.current = isNearBottom(element.scrollTop, element.clientHeight, element.scrollHeight);
  };

  const loadOlder = () => {
    const element = listRef.current;
    if (element) anchorRef.current = { height: element.scrollHeight, top: element.scrollTop };
    live.loadOlder();
  };

  const copyAll = () => {
    const text = formatLogsForCopy(shown, catalog);
    void copyText(text).then((done) => say(done ? t('kit.copied') : t('kit.copyFailed')));
  };

  return <Page
    t={t}
    title={t('logview.title')}
    back={back}
    end={<Button size="small" disabled={shown.length === 0} onClick={copyAll}>{t('logview.copyAll')}</Button>}
  >
    <div className="line" style={{ flexWrap: 'wrap', gap: 8 }}>
      {TABS.map((item) => (
        <Button
          key={item.id}
          size="small"
          tone={tab === item.id ? 'go' : 'plain'}
          aria-pressed={tab === item.id}
          onClick={() => setTab(item.id)}
        >
          {t(item.label)}
        </Button>
      ))}
    </div>

    <div
      ref={listRef}
      className="card"
      role="log"
      aria-label={t('logview.title')}
      onScroll={onScroll}
      style={{ maxHeight: '65dvh', overflow: 'auto', padding: '6px 16px' }}
    >
      {live.hasOlder ? <div className="center" style={{ padding: '6px 0' }}>
        <Button size="small" tone="text" disabled={live.loadingOlder} onClick={loadOlder}>
          {live.loadingOlder ? t('logview.loadingOlder') : t('logview.loadOlder')}
        </Button>
      </div> : null}
      {shown.length > 0
        ? shown.map((entry) => (
          <p key={entry.id} className="sm" style={{ padding: '9px 0', display: 'flex', gap: 12 }}>
            <span className="mu nums" style={{ flex: 'none' }}>{formatLogTime(entry.timestamp)}</span>
            <span className={entry.level === 'error' ? 'grow tone-bad' : 'grow'} style={{ overflowWrap: 'anywhere' }}>
              {translateLogEntry(entry, catalog)}
            </span>
          </p>
        ))
        : loaded
          ? <p className="sm mu center" style={{ padding: '18px 0' }}>{t('logview.empty')}</p>
          : null}
    </div>
  </Page>;
}
