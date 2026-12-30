import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import en from '../../../packages/ui/locales/en.json' with { type: 'json' };
import vi from '../../../packages/ui/locales/vi.json' with { type: 'json' };
import { interpolate, isLogEvent, type BackupHealth, type Job, type LogLine, type ManagerNotification, type MessageParams, type NotificationKind, type NotificationLevel } from '../../../packages/contracts/src/index.js';
import type { PlatformPaths } from '../../../packages/platform/src/index.js';

const STATE_FILE = 'notifications.json';

export type NotificationLocale = 'en' | 'vi';

/** How a notification is handed to the Android app: a line of output starting with this. */
export const APP_NOTIFICATION_PREFIX = 'STM-NOTIFY ';
/** How anything else the Android app acts on is handed to it, the same way. */
export const APP_EVENT_PREFIX = 'STM-EVENT ';

/** A notification in words, as a push or the Android app shows it. */
export interface RenderedNotification {
  readonly id: string;
  readonly level: NotificationLevel;
  readonly title: string;
  readonly body: string;
  /** Where a press should go: null opens the console. */
  readonly url: string | null;
  /** Notifications of one kind replace each other on a phone rather than piling up. */
  readonly tag: string;
}

export interface EmitOptions {
  readonly params?: MessageParams;
  /**
   * Said once per key within `dedupeMs`. Most kinds are things that can
   * happen again and again - a backup failing every tick, a disk that stays
   * full - and repeating the same alert forty times makes people mute it.
   */
  readonly dedupeKey?: string;
  readonly dedupeMs?: number;
}

interface PersistedNotifications {
  readonly schemaVersion: 1;
  /** When each dedupe key last produced a notification. */
  readonly said: Readonly<Record<string, string>>;
  /** The language used for channels that cannot ask, like app stdout. */
  readonly locale: NotificationLocale;
}

export interface NotificationCenterOptions {
  readonly paths: PlatformPaths;
  readonly now?: () => Date;
  readonly locale?: NotificationLocale;
}

type Listener = (notification: ManagerNotification) => void;

/**
 * Deduplicating dispatcher for manager notifications sent to push subscribers
 * and the Android/desktop app.
 *
 * Dedupe timestamps are kept in a small file so an alert already sent before a
 * restart (such as a release update or 24-hour backup warning) does not fire
 * again immediately after restarting.
 */
export class NotificationCenter {
  private readonly paths: PlatformPaths;
  private readonly now: () => Date;
  private state: PersistedNotifications;
  private loading: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<Listener>();

  public constructor(options: NotificationCenterOptions) {
    this.paths = options.paths;
    this.now = options.now ?? (() => new Date());
    this.state = { schemaVersion: 1, said: {}, locale: options.locale ?? 'en' };
  }

  /** One read, shared: concurrent emits wait for the same initial load. */
  public load(): Promise<void> {
    this.loading ??= (async () => {
      try {
        this.state = parseState(JSON.parse(await readFile(join(this.paths.state, STATE_FILE), 'utf8')), this.state.locale);
      } catch {
        // Absent on a first run; unreadable is the same as absent.
      }
    })();
    return this.loading;
  }

  /** Hand every new notification to a channel: web push, the Android or desktop app. */
  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  public get locale(): NotificationLocale { return this.state.locale; }

  /** Remember the language for channels that cannot ask. */
  public async setLocale(locale: NotificationLocale): Promise<void> {
    await this.load();
    if (this.state.locale === locale) return;
    this.state = { ...this.state, locale };
    await this.save();
  }

  /** Emit one, unless the same thing was said too recently. Null when suppressed. */
  public async emit(kind: NotificationKind, level: NotificationLevel, options: EmitOptions = {}): Promise<ManagerNotification | null> {
    await this.load();
    const now = this.now();
    if (options.dedupeKey) {
      const last = Date.parse(this.state.said[options.dedupeKey] ?? '');
      if (Number.isFinite(last) && now.getTime() - last < (options.dedupeMs ?? Number.POSITIVE_INFINITY)) return null;
    }
    const notification: ManagerNotification = {
      id: `${now.getTime().toString(36)}-${randomUUID().slice(0, 8)}`,
      kind,
      level,
      createdAt: now.toISOString(),
      ...(options.params ? { params: options.params } : {}),
    };
    if (options.dedupeKey) {
      const said = { ...this.state.said, [options.dedupeKey]: now.toISOString() };
      this.state = { ...this.state, said: trimSaid(said, now) };
    }
    for (const listener of this.listeners) {
      try { listener(notification); } catch { /* one channel failing must not stop the others */ }
    }
    if (options.dedupeKey) {
      await this.save();
    }
    return notification;
  }

  private async save(): Promise<void> {
    const operation = async (): Promise<void> => {
      await mkdir(this.paths.state, { recursive: true });
      const target = join(this.paths.state, STATE_FILE);
      const temporary = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(temporary, `${JSON.stringify(this.state)}\n`, { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, target);
    };
    const previous = this.writing;
    this.writing = previous.then(operation, operation);
    await this.writing;
  }
}

const CATALOGS: Readonly<Record<NotificationLocale, unknown>> = { en, vi };

/** A notification in one language, for a channel that shows words rather than codes. */
export function renderNotification(notification: ManagerNotification, locale: NotificationLocale): RenderedNotification {
  const base = { id: notification.id, level: notification.level, tag: notification.kind };
  const params = localizedParams(notification.params, (path) => lookup(CATALOGS[locale], path) ?? lookup(CATALOGS.en, path));
  const words = (field: 'title' | 'body'): string => {
    const template = lookup(CATALOGS[locale], `notify.${notification.kind}.${field}`) ?? lookup(CATALOGS.en, `notify.${notification.kind}.${field}`) ?? '';
    return interpolate(template, params);
  };
  return { ...base, title: words('title'), body: words('body'), url: null };
}

/**
 * Parameters that are codes rather than words - which job, which ceiling -
 * turned into words from `notify.<group>.<code>` before they are put in a
 * sentence. The same rule the console applies, so both say the same thing.
 */
export const NOTIFY_WORD_PARAMS: Readonly<Record<string, string>> = { job: 'notify.jobs', what: 'notify.quota' };

export function localizedParams(params: MessageParams | undefined, find: (path: string) => string | undefined): MessageParams | undefined {
  if (!params) return params;
  return Object.fromEntries(Object.entries(params).map(([key, value]) => {
    const group = NOTIFY_WORD_PARAMS[key];
    return [key, group ? find(`${group}.${String(value)}`) ?? String(value) : value];
  }));
}

function lookup(catalog: unknown, path: string): string | undefined {
  let current: unknown = catalog;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === 'string' ? current : undefined;
}

function trimSaid(said: Readonly<Record<string, string>>, now: Date): Record<string, string> {
  // Kept for a year: an update announced once should not come back after a restart.
  const cutoff = now.getTime() - 366 * 24 * 60 * 60 * 1000;
  return Object.fromEntries(Object.entries(said).filter(([, at]) => Date.parse(at) >= cutoff));
}

function parseState(value: unknown, locale: NotificationLocale): PersistedNotifications {
  if (typeof value !== 'object' || value === null) throw new Error('not a notifications file');
  const record = value as Record<string, unknown>;
  // Legacy files also carried `items`; ignored now that only dedupe and locale are kept.
  const said = typeof record.said === 'object' && record.said !== null
    ? Object.fromEntries(Object.entries(record.said as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {};
  return { schemaVersion: 1, said, locale: record.locale === 'vi' || record.locale === 'en' ? record.locale : locale };
}

const HOUR = 60 * 60 * 1000;

/** A size for a sentence: `180 MB`, `0.4 MB`. */
function megabytes(bytes: number): string {
  const value = bytes / (1024 * 1024);
  return `${value >= 10 ? Math.round(value).toString() : value.toFixed(1)} MB`;
}

export interface NotificationRulesDeps {
  readonly center: NotificationCenter;
  /** Whether the tunnel that was on is still meant to be on, and whether it is up. */
  readonly tunnelDown: () => boolean;
  /** Free space where the data is, or null where it cannot be told. */
  readonly freeBytes: () => Promise<{ readonly free: number; readonly total: number } | null>;
  /** How close the bucket is to the ceilings set for it, as fractions; null when there is no bucket. */
  readonly cloudUse: () => Promise<{ readonly storage: number; readonly writes: number; readonly reads: number } | null>;
  /** A SillyTavern release newer than the one installed, or null. */
  readonly sillyTavernUpdate: () => Promise<string | null>;
  /** A manager release newer than this one, or null. */
  readonly managerUpdate: () => Promise<string | null>;
  /** The largest file in the active profile's data, for a SillyTavern that ran out of memory; null when there is none. */
  readonly largestFile?: () => Promise<{ readonly name: string; readonly bytes: number } | null>;
  /** Current backup health, derived locally with no network calls. */
  readonly backupHealth?: () => Promise<BackupHealth>;
  readonly now?: () => Date;
  /** How long a dropped tunnel may stay down before anybody is told; shortened by tests. */
  readonly tunnelGraceMs?: number;
}

/**
 * What is worth a notification, read off what the manager already says.
 *
 * Nearly everything here is a log line the manager was writing anyway: the
 * code on it says what happened, so the bell does not need a second way of
 * finding out. The rest - space running out, a release appearing - nothing
 * logs, so a slow clock looks.
 */
export class NotificationRules {
  private readonly deps: NotificationRulesDeps;
  private readonly tunnelGraceMs: number;
  private tunnelTimer: NodeJS.Timeout | null = null;
  private clock: NodeJS.Timeout | null = null;

  public constructor(deps: NotificationRulesDeps) {
    this.deps = deps;
    this.tunnelGraceMs = deps.tunnelGraceMs ?? 2 * 60 * 1000;
  }

  /** A line the manager wrote. Never throws: logging must not fail because of the bell. */
  public onLog(line: LogLine): void {
    if (!isLogEvent(line)) return;
    const { center } = this.deps;
    const params = line.params ?? {};
    const say = (kind: NotificationKind, level: NotificationLevel, options: EmitOptions = {}): void => { void center.emit(kind, level, { params, ...options }).catch(() => undefined); };
    switch (line.code) {
      case 'sillytavern.exited':
        say('sillytavernCrashed', 'error', { dedupeKey: 'sillytavernCrashed', dedupeMs: 10 * 60 * 1000 });
        break;
      case 'sillytavern.outOfMemory':
        // Said with the largest file, which is nearly always what filled it:
        // SillyTavern reads a whole chat or settings file at once.
        void (this.deps.largestFile?.() ?? Promise.resolve(null)).catch(() => null).then((largest) => {
          if (largest) say('sillytavernOutOfMemory', 'error', { params: { heap: String(params.heap ?? ''), file: largest.name, size: megabytes(largest.bytes) }, dedupeKey: 'sillytavernCrashed', dedupeMs: 10 * 60 * 1000 });
          else say('sillytavernCrashed', 'error', { params: { detail: String(params.detail ?? '') }, dedupeKey: 'sillytavernCrashed', dedupeMs: 10 * 60 * 1000 });
        });
        break;
      case 'installer.ready':
        say('installFinished', 'success');
        break;
      case 'installer.failed':
        say('installFailed', 'error');
        break;
      case 'backup.scheduleSkipped':
        // The scheduler suppresses repeated identical reasons; look() reminds
        // every 24 hours while the failure persists, sharing this dedupe key.
        say('backupFailed', 'error', { dedupeKey: 'backupFailed', dedupeMs: 24 * HOUR });
        break;
      case 'backup.scheduleRecovered':
        // Paired with the failure above: a network that comes and goes is one of each a day.
        say('backupRecovered', 'success', { params: {}, dedupeKey: 'backupRecovered', dedupeMs: 24 * HOUR });
        break;
      case 'r2.cloudSignedOut':
        say('cloudSignedOut', 'error', { dedupeKey: 'cloudSignedOut', dedupeMs: 24 * HOUR });
        break;
      case 'cloudflared.exited':
        // It usually comes straight back. Somebody is told only when it has not.
        if (this.tunnelTimer) clearTimeout(this.tunnelTimer);
        this.tunnelTimer = setTimeout(() => {
          this.tunnelTimer = null;
          if (this.deps.tunnelDown()) say('tunnelDown', 'warning', { params: {}, dedupeKey: 'tunnelDown', dedupeMs: HOUR });
        }, this.tunnelGraceMs);
        this.tunnelTimer.unref();
        break;
      default:
        break;
    }
  }

  /** A job the owner started finished while they may have been somewhere else. */
  public onJob(job: Job): void {
    if (job.state !== 'succeeded' && job.state !== 'failed') return;
    const { center } = this.deps;
    if (job.kind === 'installation') return;
    if (job.state === 'failed') {
      void center.emit('operationFailed', 'error', { params: { job: job.kind, reason: job.error ?? '' } }).catch(() => undefined);
      return;
    }
    const kind: NotificationKind | null = job.kind === 'backup' ? 'backupDone'
      : job.kind === 'r2Upload' ? 'cloudBackupDone'
        : job.kind === 'restore' ? 'restoreDone'
          : job.kind === 'r2Fetch' ? 'cloudRestoreDone'
            : null;
    if (kind) void center.emit(kind, 'success').catch(() => undefined);
  }

  /** Look at the things nothing logs. Every quarter of an hour; the first look a minute after start. */
  public start(intervalMs = 15 * 60 * 1000): void {
    if (this.clock) return;
    const first = setTimeout(() => { void this.look(); }, 60_000);
    first.unref();
    this.clock = setInterval(() => { void this.look(); }, intervalMs);
    this.clock.unref();
  }

  public close(): void {
    if (this.clock) clearInterval(this.clock);
    if (this.tunnelTimer) clearTimeout(this.tunnelTimer);
    this.clock = null;
    this.tunnelTimer = null;
  }

  /** One look. Public so a test can take it without waiting for the clock. */
  public async look(): Promise<void> {
    const { center } = this.deps;
    const now = (this.deps.now ?? (() => new Date()))();
    const month = now.toISOString().slice(0, 7);
    const space = await this.deps.freeBytes().catch(() => null);
    // Under a gigabyte, or under five percent of a small disk: either way,
    // the next backup or install is where it runs out.
    if (space && space.total > 0 && (space.free < 1024 ** 3 || space.free / space.total < 0.05)) {
      await center.emit('diskLow', 'warning', { params: { free: formatSize(space.free) }, dedupeKey: 'diskLow', dedupeMs: 24 * HOUR }).catch(() => null);
    }
    const cloud = await this.deps.cloudUse().catch(() => null);
    if (cloud) {
      const worst = Math.max(cloud.storage, cloud.writes, cloud.reads);
      if (worst >= 0.9) {
        const what = worst === cloud.storage ? 'storage' : worst === cloud.writes ? 'writes' : 'reads';
        await center.emit('cloudQuota', 'warning', { params: { percent: Math.floor(worst * 100), what }, dedupeKey: `cloudQuota:${what}:${month}` }).catch(() => null);
      }
    }
    const health = await this.deps.backupHealth?.().catch(() => null) ?? null;
    if (health?.trouble) {
      switch (health.trouble.code) {
        case 'reconnect_required':
          await center.emit('cloudSignedOut', 'error', {
            params: { provider: health.trouble.detail ?? 'Cloud' },
            dedupeKey: 'cloudSignedOut',
            dedupeMs: 24 * HOUR,
          }).catch(() => null);
          break;
        case 'failing':
          await center.emit('backupFailed', 'error', {
            params: { reason: health.trouble.detail ?? '' },
            dedupeKey: 'backupFailed',
            dedupeMs: 24 * HOUR,
          }).catch(() => null);
          break;
        case 'nowhere':
          await center.emit('backupNowhere', 'warning', {
            dedupeKey: 'backupNowhere',
            dedupeMs: 7 * 24 * HOUR,
          }).catch(() => null);
          break;
        case 'incomplete':
          await center.emit('backupIncomplete', 'warning', {
            params: { count: health.trouble.detail ?? '0' },
            dedupeKey: 'backupIncomplete',
            dedupeMs: 24 * HOUR,
          }).catch(() => null);
          break;
        default:
          break;
      }
    }
    const sillyTavern = await this.deps.sillyTavernUpdate().catch(() => null);
    if (sillyTavern) await center.emit('sillytavernUpdate', 'info', { params: { version: sillyTavern }, dedupeKey: `sillytavernUpdate:${sillyTavern}` }).catch(() => null);
    const manager = await this.deps.managerUpdate().catch(() => null);
    if (manager) await center.emit('managerUpdate', 'info', { params: { version: manager }, dedupeKey: `managerUpdate:${manager}` }).catch(() => null);
  }
}

function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}
