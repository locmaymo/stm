import { useEffect, useRef, useState, type ReactElement } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription, Button, cn, Popover, PopoverContent, PopoverTrigger } from '../../../packages/ui/src/index.js';
import type { BackupContents, BackupHealth, BackupTroubleCode } from '../../../packages/contracts/src/index.js';
import type { Fail, Translate } from './i18n.js';
import type { LocaleCode } from './preferences.js';
import { POLL_BACKGROUND_MS } from './polling.js';
import { apiFetch } from './session.js';
import { usePoll } from './use-poll.js';

/** Maximum missing file names listed before collapsing the remainder into a count. */
export const MAX_SHOWN_MISSING = 20;
/** Maximum server plugin names listed before collapsing the remainder into `+n`. */
export const MAX_SHOWN_PLUGINS = 3;

export interface MissingFilesView {
  readonly count: number;
  readonly names: readonly string[];
  readonly overflow: number;
}

export type BackupHealthTone = 'success' | 'attention' | 'destructive';
export type BackupHealthAction = 'reconnect' | 'logs' | 'choose' | 'connect' | 'view';

export type BackupHealthView =
  | {
    readonly tone: 'success';
    readonly message: string;
    readonly action: null;
    readonly actionLabel: null;
  }
  | {
    readonly tone: 'attention' | 'destructive';
    readonly message: string;
    readonly action: BackupHealthAction;
    readonly actionLabel: string;
  };

export interface BackupHealthHandlers {
  readonly onReconnect: () => void;
  readonly onOpenLogs: () => void;
  readonly onChoose: () => void;
  readonly onConnect: () => void;
  readonly onView: () => void;
}

const TROUBLE_CODES: ReadonlySet<string> = new Set<BackupTroubleCode>([
  'reconnect_required',
  'failing',
  'waiting_for_answer',
  'nowhere',
  'incomplete',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isHealthSide(value: unknown): value is { readonly on: boolean; readonly lastAt: string | null } {
  return isRecord(value)
    && typeof value.on === 'boolean'
    && (value.lastAt === null || typeof value.lastAt === 'string');
}

/** Validate the `/api/v1/backups/health` response before showing anything from it. */
export function isBackupHealth(value: unknown): value is BackupHealth {
  if (!isRecord(value)) return false;
  if (!isHealthSide(value.local) || !isHealthSide(value.cloud)) return false;
  if (value.trouble === null) return true;
  if (!isRecord(value.trouble)) return false;
  return typeof value.trouble.code === 'string'
    && TROUBLE_CODES.has(value.trouble.code)
    && (value.trouble.since === null || typeof value.trouble.since === 'string')
    && (value.trouble.detail === null || typeof value.trouble.detail === 'string');
}

/** Format server plugins omitted from a backup (up to 3 names, then `+n`). */
export function formatBackupPlugins(t: Translate, plugins: readonly string[] | undefined): string | null {
  if (!plugins || plugins.length === 0) return null;
  const shown = plugins.slice(0, MAX_SHOWN_PLUGINS);
  const overflow = plugins.length - shown.length;
  const names = overflow > 0 ? `${shown.join(', ')} +${overflow}` : shown.join(', ');
  return t('console.backupContentsPlugins', { names });
}

/** Summarize a backup's contents; chats and characters always show, zeroes hide. */
export function formatBackupContents(t: Translate, contents: BackupContents): string {
  const parts: string[] = [
    t('console.backupContentsChats', { count: contents.chats }),
    t('console.backupContentsCharacters', { count: contents.characters }),
  ];
  if (contents.worlds > 0) parts.push(t('console.backupContentsWorlds', { count: contents.worlds }));
  if (contents.backgrounds > 0) parts.push(t('console.backupContentsBackgrounds', { count: contents.backgrounds }));
  if (contents.extensions > 0) parts.push(t('console.backupContentsExtensions', { count: contents.extensions }));
  if (contents.users > 1) parts.push(t('console.backupContentsUsers', { count: contents.users }));
  const plugins = formatBackupPlugins(t, contents.plugins);
  if (plugins) parts.push(plugins);
  return parts.join(' \u00b7 ');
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
  if (elapsed < 60_000) return format.format(0, 'second');
  if (elapsed < 3_600_000) return format.format(-Math.max(1, Math.round(elapsed / 60_000)), 'minute');
  if (elapsed < 86_400_000) return format.format(-Math.max(1, Math.round(elapsed / 3_600_000)), 'hour');
  if (elapsed < 30 * 86_400_000) return format.format(-Math.max(1, Math.round(elapsed / 86_400_000)), 'day');
  return new Date(at).toLocaleDateString(localeTag, { day: 'numeric', month: 'short', year: 'numeric' });
}

function parseMissingCount(detail: string | null): number | null {
  if (!detail) return null;
  const match = /\d+/u.exec(detail.trim());
  if (!match) return null;
  const count = Number.parseInt(match[0], 10);
  return Number.isFinite(count) && count > 0 ? count : null;
}

/** Choose the sentence, tone and single action button for a `BackupHealth` snapshot. */
export function selectBackupHealthView(
  health: BackupHealth | null,
  options: { readonly t: Translate; readonly locale: LocaleCode; readonly fail: Fail; readonly now?: number },
): BackupHealthView | null {
  if (health === null) return null;
  const { t, locale, fail, now } = options;
  if (health.trouble === null) {
    const lastAt = latestBackupAt(health);
    if (lastAt === null) return null;
    return {
      tone: 'success',
      message: t('console.backupHealthOk', { when: formatRelativeTime(lastAt, locale, now) }),
      action: null,
      actionLabel: null,
    };
  }
  switch (health.trouble.code) {
    case 'reconnect_required':
      return {
        tone: 'destructive',
        message: t('console.backupHealthReconnect'),
        action: 'reconnect',
        actionLabel: t('console.backupHealthReconnectAction'),
      };
    case 'failing': {
      // Only append a reason when the existing error catalogue can translate the code.
      const reason = health.trouble.detail ? fail.of(health.trouble.detail, null, '') : '';
      return {
        tone: 'destructive',
        message: reason ? t('console.backupHealthFailingReason', { reason }) : t('console.backupHealthFailing'),
        action: 'logs',
        actionLabel: t('console.backupHealthFailingAction'),
      };
    }
    case 'waiting_for_answer':
      return {
        tone: 'attention',
        message: t('console.backupHealthWaiting'),
        action: 'choose',
        actionLabel: t('console.backupHealthWaitingAction'),
      };
    case 'nowhere':
      return {
        tone: 'attention',
        message: t('console.backupHealthNowhere'),
        action: 'connect',
        actionLabel: t('console.backupHealthNowhereAction'),
      };
    case 'incomplete': {
      const count = parseMissingCount(health.trouble.detail);
      return {
        tone: 'attention',
        message: count !== null ? t('console.backupHealthIncomplete', { count }) : t('console.backupHealthIncompleteUnknown'),
        action: 'view',
        actionLabel: t('console.backupHealthIncompleteAction'),
      };
    }
  }
}

export interface BackupContentsLineProps {
  readonly t: Translate;
  readonly contents: BackupContents | undefined;
}

/**
 * One small line under a backup's name saying what it holds, or which files
 * could not be read. Older backups without `contents` render nothing.
 */
export function BackupContentsLine({ t, contents }: BackupContentsLineProps): ReactElement | null {
  if (!contents) return null;
  const missing = missingFilesView(contents);
  const plugins = formatBackupPlugins(t, contents.plugins);
  if (missing) {
    const label = t('console.backupMissingFiles', { count: missing.count });
    const missingControl = (
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1 text-left text-xs font-medium text-destructive underline-offset-2 hover:underline"
          >
            <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
            <span>{label}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" collisionPadding={12} className="w-80 max-w-[calc(100vw-24px)] p-3">
          <p className="text-xs font-medium text-destructive">{label}</p>
          {missing.names.length > 0 ? (
            <ul className="mt-2 grid max-h-60 gap-1 overflow-y-auto font-mono text-xs text-foreground">
              {missing.names.map((name) => <li key={name} className="break-all">{name}</li>)}
            </ul>
          ) : null}
          {missing.overflow > 0 && missing.names.length > 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">{t('console.backupMissingMore', { count: missing.overflow })}</p>
          ) : null}
        </PopoverContent>
      </Popover>
    );
    if (!plugins) return missingControl;
    return (
      <span className="grid gap-0.5">
        {missingControl}
        <span className="text-xs leading-snug text-muted-foreground">{plugins}</span>
      </span>
    );
  }
  return <span className="text-xs leading-snug text-muted-foreground">{formatBackupContents(t, contents)}</span>;
}

function actionHandler(handlers: BackupHealthHandlers, action: BackupHealthAction): () => void {
  switch (action) {
    case 'reconnect': return handlers.onReconnect;
    case 'logs': return handlers.onOpenLogs;
    case 'choose': return handlers.onChoose;
    case 'connect': return handlers.onConnect;
    case 'view': return handlers.onView;
  }
}

export interface BackupHealthBannerProps {
  readonly view: BackupHealthView | null;
  readonly handlers: BackupHealthHandlers;
  readonly className?: string | undefined;
}

/** Pure presentational strip for a resolved `BackupHealthView`. */
export function BackupHealthBanner({ view, handlers, className }: BackupHealthBannerProps): ReactElement | null {
  if (!view) return null;
  if (view.tone === 'success') {
    return (
      <Alert
        variant="success"
        role="status"
        aria-live="polite"
        className={cn('items-center px-3 py-2 text-xs', className)}
      >
        <CircleCheck aria-hidden="true" />
        <AlertDescription className="w-full min-w-0 text-xs font-medium text-(--success)">
          {view.message}
        </AlertDescription>
      </Alert>
    );
  }
  const onAction = actionHandler(handlers, view.action);
  return (
    <Alert
      variant={view.tone}
      role="status"
      aria-live="polite"
      className={cn('px-3.5 py-2.5 text-sm', className)}
    >
      <TriangleAlert aria-hidden="true" />
      <AlertDescription className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 text-sm text-foreground">
        <span className="min-w-0 flex-1 break-words">{view.message}</span>
        <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={onAction}>
          {view.actionLabel}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export interface BackupHealthStripProps {
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly fail: Fail;
  readonly handlers: BackupHealthHandlers;
  /** Polling interval; matches the backup card's own cadence. */
  readonly intervalMs?: number | undefined;
  /** Changes trigger an immediate re-read alongside the parent's own refresh. */
  readonly refreshKey?: string | number | undefined;
  /** Pauses polling when the hosting page is kept mounted while hidden. */
  readonly enabled?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Fetches `/api/v1/backups/health` and renders the current backup health strip.
 * Renders nothing on 404, request failure, or when no backup exists yet.
 */
export function BackupHealthStrip({
  t,
  locale,
  fail,
  handlers,
  intervalMs = POLL_BACKGROUND_MS,
  refreshKey,
  enabled = true,
  className,
}: BackupHealthStripProps): ReactElement | null {
  const [health, setHealth] = useState<BackupHealth | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = async (): Promise<void> => {
    try {
      const response = await apiFetch('/api/v1/backups/health', { credentials: 'same-origin' });
      if (!response.ok) {
        if (mounted.current) setHealth(null);
        return;
      }
      const payload: unknown = await response.json();
      if (mounted.current) setHealth(isBackupHealth(payload) ? payload : null);
    } catch {
      if (mounted.current) setHealth(null);
    }
  };

  usePoll(load, { intervalMs, enabled });

  const seenKey = useRef(refreshKey);
  useEffect(() => {
    if (seenKey.current === refreshKey) return;
    seenKey.current = refreshKey;
    if (enabled) void load();
  }, [refreshKey, enabled]);

  const view = selectBackupHealthView(health, { t, locale, fail });
  return <BackupHealthBanner view={view} handlers={handlers} className={className} />;
}
