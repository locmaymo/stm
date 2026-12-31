/**
 * Live log viewer for both the full Logs screen and the compact LogLines panel
 * embedded inside SillyTavern's STM side deck.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, Copy, Download, Search, X } from 'lucide-react';
import { translateLogEntry, type LogPage } from '../../../../packages/contracts/src/index.js';
import { logCatalog, type MessageKey } from '../i18n.js';
import { apiFetch } from '../session.js';
import { useLiveLogs } from '../use-live-logs.js';
import { usePoll } from '../use-poll.js';
import { Logo } from './brands.js';
import { Button, copyText, Notice, useTalk } from './kit.js';
import { useManager } from './manager.js';
import { Badge, Choice, Page } from './parts.js';
import {
  explainLatestError,
  filterLogEntries,
  formatLogsForCopy,
  formatLogTime,
  isNearBottom,
  logsDownloadFilename,
  logSourceForTab,
  type LogTab,
} from './logs-model.js';

export {
  explainLatestError,
  filterLogEntries,
  formatLogsForCopy,
  formatLogTime,
  isNearBottom,
  logsDownloadFilename,
  logSourceForTab,
  type LogAdvice,
  type LogTab,
} from './logs-model.js';

const LOG_POLL_MS = 3000;

const TABS: ReadonlyArray<{ readonly id: LogTab; readonly labelKey: MessageKey }> = [
  { id: 'all', labelKey: 'logview.all' },
  { id: 'error', labelKey: 'logview.errors' },
  { id: 'sillytavern', labelKey: 'logview.sillytavern' },
  { id: 'stm', labelKey: 'logview.stm' },
];

/** Trigger a plain-text file download in the browser. */
function downloadTextFile(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** The reusable log list with filter, search, copy, download, history, and follow controls. */
export function LogLines({ compact = true }: { compact?: boolean }) {
  const { t, preferences } = useManager();
  const { say } = useTalk();
  const [tab, setTab] = useState<LogTab>('all');
  const [query, setQuery] = useState('');
  const [paused, setPaused] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [unread, setUnread] = useState(0);

  const source = logSourceForTab(tab);
  const live = useLiveLogs(source);

  const listRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const anchorRef = useRef<{ readonly height: number; readonly top: number } | null>(null);
  const lastSeenIdRef = useRef<number | null>(null);

  useEffect(() => {
    atBottomRef.current = true;
    setAtBottom(true);
    setUnread(0);
    anchorRef.current = null;
    lastSeenIdRef.current = null;
  }, [source]);

  useEffect(() => {
    atBottomRef.current = true;
    setAtBottom(true);
    setUnread(0);
  }, [tab]);

  const poll = useCallback(async () => {
    const asked = source;
    try {
      const response = await apiFetch(`/api/v1/logs?after=${live.cursor()}&source=${asked}`, { credentials: 'same-origin' });
      if (!response.ok) return;
      const page = await response.json() as LogPage;
      live.accept(page, asked);
    } catch {
      // Next tick retries.
    }
  }, [live, source]);

  usePoll(poll, { intervalMs: LOG_POLL_MS, enabled: !paused });

  const catalog = useMemo(() => logCatalog(preferences.locale), [preferences.locale]);
  const shown = useMemo(() => filterLogEntries(live.entries, tab, query, catalog), [live.entries, tab, query, catalog]);
  const advice = useMemo(() => explainLatestError(shown, catalog), [shown, catalog]);
  const oldestId = shown[0]?.id ?? null;
  const latestId = shown.at(-1)?.id ?? null;

  // Keep the reader's position steady when older lines are prepended above.
  useEffect(() => {
    const element = listRef.current;
    const previous = anchorRef.current;
    if (!element || !previous) return;
    anchorRef.current = null;
    element.scrollTop = previous.top + (element.scrollHeight - previous.height);
  }, [oldestId]);

  // Follow the newest line while at the bottom; otherwise count unread arrivals.
  useEffect(() => {
    const element = listRef.current;
    if (latestId === null) {
      lastSeenIdRef.current = null;
      return;
    }
    const previousId = lastSeenIdRef.current;
    lastSeenIdRef.current = latestId;
    if (!element) return;
    if (atBottomRef.current && !paused) {
      element.scrollTop = element.scrollHeight;
      return;
    }
    if (previousId !== null && latestId > previousId) {
      setUnread((count) => count + 1);
    }
  }, [latestId, paused, tab, query]);

  const onScroll = (): void => {
    const element = listRef.current;
    if (!element) return;
    const near = isNearBottom(element.scrollTop, element.clientHeight, element.scrollHeight);
    atBottomRef.current = near;
    setAtBottom(near);
    if (near) setUnread(0);
  };

  const scrollToBottom = (): void => {
    const element = listRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
    setUnread(0);
  };

  const togglePaused = (): void => {
    setPaused((now) => {
      const next = !now;
      if (!next) {
        const element = listRef.current;
        if (element) element.scrollTop = element.scrollHeight;
        atBottomRef.current = true;
        setAtBottom(true);
        setUnread(0);
      }
      return next;
    });
  };

  const loadOlder = (): void => {
    const element = listRef.current;
    if (element) anchorRef.current = { height: element.scrollHeight, top: element.scrollTop };
    live.loadOlder();
  };

  const copyAll = (): void => {
    const text = formatLogsForCopy(shown, catalog);
    void copyText(text).then((done) => say(done ? t('logview.copiedCount', { count: shown.length }) : t('kit.copyFailed')));
  };

  const downloadAll = (): void => {
    const text = formatLogsForCopy(shown, catalog);
    downloadTextFile(logsDownloadFilename(), text);
    say(t('logview.downloadedCount', { count: shown.length }));
  };

  const tabOptions = useMemo(
    () => TABS.map((item) => ({ id: item.id, label: t(item.labelKey) })),
    [t],
  );

  const following = !paused && atBottom;

  return <div className="con-log-stack" data-compact={compact || undefined}>
    {advice ? (
      <Notice
        tone="bad"
        lead={<Badge icon={AlertCircle} tint="red" />}
        title={t(advice.titleKey)}
        note={t(advice.noteKey)}
      />
    ) : null}

    <div className="con-log-search">
      <Search size={18} className="con-log-search-ico" aria-hidden="true" />
      <input
        type="search"
        value={query}
        placeholder={t('logview.searchPlaceholder')}
        aria-label={t('logview.searchLabel')}
        onChange={(event) => setQuery(event.target.value)}
      />
      {query ? (
        <button
          type="button"
          className="con-log-search-clear"
          aria-label={t('logview.clearSearch')}
          onClick={() => setQuery('')}
        >
          <X size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>

    <div className="con-log-choice">
      <Choice<LogTab>
        label={t('logview.filterLabel')}
        value={tab}
        options={tabOptions}
        onPick={setTab}
      />
    </div>

    <div className="con-log-bar">
      <span className="con-log-live">
        <span className="con-log-dot" data-on={following || undefined} aria-hidden="true" />
        {following ? t('logview.following') : t('logview.paused')}
      </span>
      <span className="con-log-actions">
        <Button size="small" onClick={togglePaused}>
          {paused ? t('logview.resume') : t('logview.pause')}
        </Button>
        <Button size="small" disabled={shown.length === 0} onClick={copyAll}>
          <Copy size={16} aria-hidden="true" />
          {t('logview.copyAll')}
        </Button>
        {compact ? null : (
          <Button size="small" disabled={shown.length === 0} onClick={downloadAll}>
            <Download size={16} aria-hidden="true" />
            {t('logview.download')}
          </Button>
        )}
      </span>
    </div>

    <div className="con-log-wrap">
      <div
        ref={listRef}
        className="card con-log-box"
        role="log"
        aria-label={t('logview.title')}
        data-compact={compact || undefined}
        onScroll={onScroll}
      >
        {live.hasOlder ? (
          <div className="con-log-older">
            <Button size="small" tone="text" disabled={live.loadingOlder} onClick={loadOlder}>
              {live.loadingOlder ? t('logview.loadingOlder') : t('logview.loadOlder')}
            </Button>
          </div>
        ) : null}

        {shown.length > 0 ? shown.map((entry) => {
          const isSt = entry.source === 'sillytavern';
          return <div key={entry.id} className="con-log-line" data-level={entry.level}>
            <span className="con-log-time nums">{formatLogTime(entry.timestamp)}</span>
            <span className="con-log-src" title={isSt ? 'SillyTavern' : 'STM'}>
              <Logo id={isSt ? 'sillytavern' : 'stm'} size={18} />
            </span>
            <span className="con-log-msg">{translateLogEntry(entry, catalog)}</span>
          </div>;
        }) : live.loaded ? (
          <p className="sm mu con-log-empty">
            {query.trim() ? t('logview.noMatches') : t('logview.empty')}
          </p>
        ) : null}
      </div>

      {!atBottom && shown.length > 0 ? (
        <button
          type="button"
          className="con-log-jump"
          onClick={scrollToBottom}
        >
          <ArrowDown size={15} aria-hidden="true" />
          <span>{unread > 0 ? t('logview.jumpBottomNew', { count: unread }) : t('logview.jumpBottom')}</span>
          {unread > 0 ? <span className="con-log-jump-dot" aria-hidden="true" /> : null}
        </button>
      ) : null}
    </div>
  </div>;
}

export function LogsScreen() {
  const { t } = useManager();
  return <Page title={t('logview.title')}>
    <div className="con-log-page">
      <LogLines compact={false} />
    </div>
  </Page>;
}
