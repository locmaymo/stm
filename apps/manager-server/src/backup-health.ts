import { isLogEvent, type BackupHealth, type BackupManifest, type BackupTroubleCode, type LocalBackupSchedule, type LogLine, type MessageParams, type Profile, type R2Config } from '../../../packages/contracts/src/index.js';
import { isWaitingProfile } from '../../../packages/profiles/src/index.js';

/** A backup-related log event kept in memory so health is answered without network requests. */
export interface BackupLogEvent {
  readonly code: string;
  readonly timestamp: string;
  readonly params?: MessageParams;
}

const RELEVANT_EVENTS = new Set([
  'backup.scheduleSkipped',
  'backup.scheduledSnapshot',
  'backup.r2Synced',
  'backup.awaitingHandover',
  'r2.cloudSignedOut',
  'r2.accountSurrendered',
  'r2.synced',
  'r2.settingsRestored',
  'r2.recovered',
  'r2.targetChanged',
]);

const MAX_RETAINED_EVENTS = 200;

/**
 * Retains only the log events that affect backup health.
 *
 * The full log buffer pages in 500-line slices, so a standing cloud error that
 * the scheduler stopped repeating could scroll out while local snapshots keep
 * running. Keeping these events separately stays tiny and preserves the start
 * of an unbroken failure streak.
 */
export class BackupEventHistory {
  private items: BackupLogEvent[] = [];
  private readonly now: () => Date;

  public constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  public onLog(line: LogLine): void {
    if (!isLogEvent(line) || !RELEVANT_EVENTS.has(line.code)) return;
    const event: BackupLogEvent = {
      code: line.code,
      timestamp: this.now().toISOString(),
      ...(line.params ? { params: line.params } : {}),
    };
    if (event.code === 'backup.r2Synced') {
      // A scheduled cloud sync only runs after the local step succeeded, so
      // nothing earlier can still be an active failure or handover wait.
      this.items = [event];
      return;
    }
    const last = this.items.at(-1);
    if (event.code === 'backup.scheduledSnapshot' && last?.code === 'backup.scheduledSnapshot') {
      this.items[this.items.length - 1] = event;
      return;
    }
    const beforeLast = this.items.length >= 2 ? this.items[this.items.length - 2] : undefined;
    if ((event.code === 'backup.scheduleSkipped' || event.code === 'backup.awaitingHandover')
      && last?.code === event.code && beforeLast?.code === event.code) {
      // Keep the first event of the streak for `since` and update the tail for `detail`.
      this.items[this.items.length - 1] = event;
      return;
    }
    this.items.push(event);
    if (this.items.length > MAX_RETAINED_EVENTS) this.items.shift();
  }

  public events(): readonly BackupLogEvent[] {
    return this.items;
  }
}

export interface BackupHealthDeps {
  /** Active profile, or null when SillyTavern is not installed yet. */
  readonly profile: () => Promise<Profile | null>;
  /** Whether the active profile holds user data worth protecting. */
  readonly hasData: (profile: Profile) => Promise<boolean>;
  /** Local backups recorded for the active profile. */
  readonly backups: (profileId: string) => Promise<readonly BackupManifest[]>;
  /** Local automatic backup schedule. */
  readonly localSchedule: () => Promise<LocalBackupSchedule>;
  /** Whether saver mode has switched local backups off. */
  readonly saving: () => boolean;
  /** Cloud backup configuration, read from local state with no network requests. */
  readonly cloud: () => Promise<R2Config>;
  /** Backup-related log events in chronological order (oldest first). */
  readonly events: () => readonly BackupLogEvent[];
}

/**
 * One answer to "is my data safe?", using only what this machine already knows.
 *
 * Priority of `trouble`:
 *   1. `reconnect_required` — the cloud account signed this manager out.
 *   2. `waiting_for_answer` — cloud holds another machine's setup awaiting a decision.
 *   3. `failing`            — scheduled backups are failing.
 *   4. `nowhere`            — local backups are off and no cloud backup is on (only once data exists).
 *   5. `incomplete`         — the newest local backup missed unreadable files.
 */
export async function backupHealth(deps: BackupHealthDeps): Promise<BackupHealth> {
  const [profile, schedule, config] = await Promise.all([
    deps.profile(),
    deps.localSchedule(),
    deps.cloud(),
  ]);
  const readyProfile = profile && !isWaitingProfile(profile) ? profile : null;
  const [hasData, manifests] = readyProfile
    ? await Promise.all([deps.hasData(readyProfile), deps.backups(readyProfile.id)])
    : [false, [] as readonly BackupManifest[]];

  const localOn = !deps.saving() && schedule.intervalMinutes > 0;
  const createdLocal = manifests
    .filter((manifest) => manifest.source === 'created')
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const newestLocal = createdLocal[0] ?? null;
  const lastGoodLocal = createdLocal.find((manifest) => (manifest.contents?.missing.count ?? 0) === 0) ?? null;

  const reconnectProvider = reconnectProviderFor(config);
  const cloudOn = config.enabled && (config.configured || reconnectProvider !== null);
  const cloudLastAt = config.lastUploadAt;

  const observed = observeEvents(deps.events(), cloudOn);
  const trouble = pickTrouble({
    reconnectProvider,
    signedOutAt: observed.signedOutAt,
    cloudOn,
    cloudConfigured: config.configured,
    cloudLastAt,
    localOn,
    hasData,
    waiting: observed.waiting,
    failing: observed.failing,
    newestLocal,
  });

  return {
    local: { on: localOn, lastAt: lastGoodLocal?.createdAt ?? null },
    cloud: { on: cloudOn, lastAt: cloudLastAt },
    trouble,
  };
}

function reconnectProviderFor(config: R2Config): string | null {
  if (!config.enabled) return null;
  // Read connection state rather than config.configured, which drops to false
  // on sign-out and would make cloud backup look quietly unconfigured.
  if (config.mode === 'google' && config.google?.state === 'reconnect_required') return 'Google Drive';
  if (config.mode === 'cloudflare' && config.cloudflare?.state === 'reconnect_required') return 'Cloudflare';
  return null;
}

interface ObservedEvents {
  readonly failing: { readonly since: string; readonly detail: string | null } | null;
  readonly waiting: { readonly since: string; readonly detail: string | null } | null;
  readonly signedOutAt: string | null;
}

function observeEvents(events: readonly BackupLogEvent[], cloudOn: boolean): ObservedEvents {
  let failing: { since: string; detail: string | null } | null = null;
  let waiting: { since: string; detail: string | null } | null = null;
  let signedOutAt: string | null = null;

  for (const event of events) {
    switch (event.code) {
      case 'r2.cloudSignedOut':
      case 'r2.accountSurrendered':
        signedOutAt = event.timestamp;
        break;
      case 'backup.awaitingHandover': {
        const label = stringParam(event.params, 'label');
        waiting = waiting
          ? { since: waiting.since, detail: label ?? waiting.detail }
          : { since: event.timestamp, detail: label };
        break;
      }
      case 'backup.scheduleSkipped': {
        const reason = stringParam(event.params, 'reason');
        failing = failing
          ? { since: failing.since, detail: reason ?? failing.detail }
          : { since: event.timestamp, detail: reason };
        break;
      }
      case 'backup.scheduledSnapshot':
        // Each tick writes the local ZIP first and syncs to the cloud second.
        // Because the scheduler suppresses repeated identical errors, a local
        // ZIP succeeding does not prove the cloud step recovered.
        if (!cloudOn) failing = null;
        break;
      case 'backup.r2Synced':
        failing = null;
        waiting = null;
        break;
      case 'r2.synced':
      case 'r2.settingsRestored':
      case 'r2.recovered':
      case 'r2.targetChanged':
        waiting = null;
        break;
      default:
        break;
    }
  }
  return { failing, waiting, signedOutAt };
}

function pickTrouble(input: {
  readonly reconnectProvider: string | null;
  readonly signedOutAt: string | null;
  readonly cloudOn: boolean;
  readonly cloudConfigured: boolean;
  readonly cloudLastAt: string | null;
  readonly localOn: boolean;
  readonly hasData: boolean;
  readonly waiting: { readonly since: string; readonly detail: string | null } | null;
  readonly failing: { readonly since: string; readonly detail: string | null } | null;
  readonly newestLocal: BackupManifest | null;
}): { readonly code: BackupTroubleCode; readonly since: string | null; readonly detail: string | null } | null {
  if (input.reconnectProvider !== null) {
    return { code: 'reconnect_required', since: input.signedOutAt, detail: input.reconnectProvider };
  }
  if (input.cloudOn && input.cloudConfigured && input.cloudLastAt === null && input.waiting !== null) {
    return { code: 'waiting_for_answer', since: input.waiting.since, detail: input.waiting.detail };
  }
  if ((input.localOn || input.cloudOn) && input.failing !== null) {
    return { code: 'failing', since: input.failing.since, detail: input.failing.detail };
  }
  if (input.hasData && !input.localOn && !input.cloudOn) {
    return { code: 'nowhere', since: null, detail: null };
  }
  const missingCount = input.newestLocal?.contents?.missing.count ?? 0;
  if (input.newestLocal !== null && missingCount > 0) {
    return { code: 'incomplete', since: input.newestLocal.createdAt, detail: String(missingCount) };
  }
  return null;
}

function stringParam(params: MessageParams | undefined, key: string): string | null {
  const value = params?.[key];
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}
