import { logEvent, logLineText, type BackupManifest, type LogSink, type Profile, type TransferProgress } from '../../../packages/contracts/src/index.js';
import { BackupStore, type ArchiveSource } from '../../../packages/backup/src/index.js';
import { listServerPlugins, parseOtherUserName } from '../../../packages/backup/src/contents.js';
import { isWaitingProfile, ProfileStore } from '../../../packages/profiles/src/index.js';
import { R2Manager, type SyncSource } from '../../../packages/r2/src/index.js';
import type { R2Config } from '../../../packages/contracts/src/index.js';
import { hashFile, looksUnchanged, type HashedFile, type R2Snapshot } from '../../../packages/r2/src/sync.js';
import { ioConcurrency, runPooled } from '../../../packages/platform/src/index.js';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';

/**
 * Trees that are rebuilt from what is beside them.
 *
 * A thumbnail is derived from a character card and a vector index from a chat,
 * so sending either one costs storage to hold something the machine can make
 * again in seconds. They are the largest part of a profile that nobody would
 * miss.
 */
const REGENERABLE = ['backups/', 'thumbnails/', 'vectors/', '_webpack/', '_cache/', 'node_modules/', '.git/'];

/** Brief retries for transient file locks (EACCES, EPERM, EBUSY, EIO) before marking a file missing. */
const UNREADABLE_RETRIES = 2;
const UNREADABLE_RETRY_BASE_MS = 25;

/**
 * How often the usage log is allowed to go up, at the most.
 *
 * It used to ride the slow clock, six hours by default, on the reasoning that
 * it is appended to on every request SillyTavern makes and would otherwise be
 * the only thing ever sent. That reasoning was about how often it *changes*,
 * not about what sending it costs - and sending it costs a hash of a local
 * file, plus one chunk and one small index when the file has actually grown.
 * A few operations every quarter of an hour is a rounding error against a free
 * month, and six hours of metrics is six hours of somebody's history that a
 * wipe takes with it.
 *
 * So it gets a clock of its own, floored here and otherwise following whatever
 * the reader chose for the frequent tier: somebody who moved that to an hour
 * to save quota gets the same answer for this.
 */
const METRICS_MIN_INTERVAL_MINUTES = 15;

export interface BackupSchedulerOptions {
  readonly backups: BackupStore;
  readonly profiles: ProfileStore;
  readonly r2: R2Manager;
  readonly logger?: LogSink;
  readonly now?: () => Date;
  readonly tickIntervalMs?: number;
  /**
   * Keep the manager's own settings in the bucket too.
   *
   * Passed in rather than built here, because composing them needs the state
   * store, the runtime and the backup schedule, and this scheduler knows about
   * backups. It does nothing when the settings have not moved.
   */
  readonly saveSettings?: () => Promise<unknown>;
  /**
   * Where the log of what was asked of each provider is, so it goes up too.
   *
   * It is not profile data and does not belong in a recovery point, but it is
   * the one other thing on the machine that cannot be made again.
   */
  readonly metricsFile?: string;
  /**
   * The machine whose setup this bucket is holding, when nobody here has said
   * what to do about it yet; null when there is nothing waiting.
   *
   * Passed in because answering it means reading the bucket's record and
   * comparing it with this machine's own install, which is the server's
   * business rather than the scheduler's. Only delays writing this machine's
   * manager settings; profile data uploads immediately under its own profile.
   */
  readonly handoverPending?: () => Promise<string | null>;
  /** Puts what belongs in the profile there, before it is copied. */
  readonly beforeCopy?: () => Promise<void>;
  /** The SillyTavern version currently installed on this machine. */
  readonly sillyTavernVersion?: () => Promise<string | null>;
}

/** How often the scheduler asks storage about other devices on this account. */
const DEVICES_LOOK_MS = 5 * 60 * 1000;
/** How often a device with other devices on the same storage sends changes, at the most. */
const FAST_HOT_INTERVAL_MINUTES = 1;

/**
 * How long the answer to that question is trusted before asking again.
 *
 * It is a charged read, the clock ticks every minute, and the thing it is
 * waiting for is a person noticing a card - which does not happen in seconds.
 */
const HANDOVER_RECHECK_MS = 2 * 60 * 1000;

/** Live state reported by the scheduler so health does not guess from logs. */
export interface SchedulerHealth {
  readonly failing: { readonly since: string; readonly reason: string; readonly code?: string } | null;
}

/**
 * Extract a manager/storage error code (lowercase snake_case) from an error,
 * ignoring Node/OS errno codes like `ENOENT` or `EBUSY`.
 */
export function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{1,63}$/u.test(code) ? code : undefined;
}

/** Small, bounded scheduler. It only runs after the manager is ready and never blocks requests. */
export class BackupScheduler {
  private readonly backups: BackupStore;
  private readonly profiles: ProfileStore;
  private readonly r2: R2Manager;
  private readonly logger: LogSink;
  private readonly now: () => Date;
  private readonly tickIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private reportedBusy = false;
  /**
   * Current standing failure streak, if the last tick threw.
   *
   * Holds the first failure's timestamp (`since`) and the latest reason so
   * repeated identical reasons are logged once while health reports how long
   * backups have been failing.
   */
  private failingState: { readonly since: string; readonly reason: string; readonly code?: string } | null = null;
  /** Standing handover wait, kept separate from failures so neither masks the other. */
  /** When the frequent tier last went up, so its clock survives a tick that did nothing. */
  private lastHotUploadAt: number | null = null;
  /** The same, for the usage log, which now has a clock rather than a tier. */
  private lastMetricsUploadAt: number | null = null;
  private readonly saveSettings: () => Promise<unknown>;
  private readonly metricsFile: string | null;
  private readonly handoverPending: () => Promise<string | null>;
  private readonly beforeCopy: () => Promise<void>;
  private readonly sillyTavernVersion: () => Promise<string | null>;
  /** Set when something asked for the next run not to wait for the clock. */
  private pushRequested = false;
  /** Fingerprint of the last run that had unreadable files, so pushNow does not spin every few seconds. */
  private lastMissingFingerprint: string | null = null;
  /** The last answer about a waiting handover, and when it was given. */
  private handover: { readonly at: number; readonly label: string | null } | null = null;

  public constructor(options: BackupSchedulerOptions) {
    this.backups = options.backups;
    this.profiles = options.profiles;
    this.r2 = options.r2;
    this.logger = options.logger ?? ((line) => console.log(logLineText(line)));
    this.now = options.now ?? (() => new Date());
    this.tickIntervalMs = options.tickIntervalMs ?? 60_000;
    this.saveSettings = options.saveSettings ?? (async () => undefined);
    this.metricsFile = options.metricsFile ?? null;
    this.handoverPending = options.handoverPending ?? (async () => null);
    this.beforeCopy = options.beforeCopy ?? (async () => undefined);
    this.sillyTavernVersion = options.sillyTavernVersion ?? (async () => null);
  }

  /**
   * Send what changed now instead of waiting for the schedule, when other
   * devices share this storage.
   *
   * For the moments a device is likely to be walked away from: a reply just
   * finished, the app went to the background, SillyTavern was stopped, or the
   * manager is closing. When this device is alone on the storage, it keeps the
   * user's schedule untouched.
   */
  public async pushNow(): Promise<void> {
    // A run already under way has read the disk; the next one is told not to wait.
    if (this.running) { this.pushRequested = true; return; }
    this.running = true;
    try {
      const config = await this.r2.getConfig();
      if (!config.enabled || !config.configured) return;
      if (((await this.readDevices())?.others.length ?? 0) === 0) return;
      if (this.backups.isOperationRunning()) return;
      const profile = await this.profiles.getActive();
      if (!profile || isWaitingProfile(profile)) return;
      const fingerprint = await this.backups.fingerprint(profile);
      if (config.lastFingerprint === fingerprint) return;
      const interval = Math.min(config.schedule.hotIntervalMinutes, FAST_HOT_INTERVAL_MINUTES);
      if (
        this.lastMissingFingerprint === fingerprint
        && this.lastHotUploadAt !== null
        && this.now().getTime() - this.lastHotUploadAt < interval * 60 * 1000
      ) return;
      await this.sendChanges(profile, fingerprint, 'hot');
    } catch (error: unknown) {
      if (stoppedForOtherData(error)) return;
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger(logEvent('sync.pushFailed', `[sync] what changed could not be sent just now; the next run sends it: ${reason}`, { reason }));
    } finally {
      this.running = false;
    }
  }

  /** One backup to storage. */
  private async sendChanges(
    profile: Profile,
    fingerprint: string,
    tier: 'hot' | 'cold',
    ledgerVerified = false,
  ): Promise<Awaited<ReturnType<typeof syncProfileToR2>>> {
    const sillyTavernVersion = await this.sillyTavernVersion().catch(() => null);
    const result = await this.backups.send((signal) => syncProfileToR2({
      profile, backups: this.backups, r2: this.r2, tier, fingerprint, sillyTavernVersion, logger: this.logger, signal,
      ...(ledgerVerified ? { ledgerVerified: true } : {}),
    }));
    this.lastHotUploadAt = this.now().getTime();
    this.lastMissingFingerprint = result.unreadable > 0 ? fingerprint : null;
    if (result.written !== false || result.uploadedChunks > 0) {
      this.logger(logEvent('backup.r2Synced', `[backup] ${tier === 'cold' ? 'full' : 'frequent'} R2 backup: ${result.uploadedChunks} chunk(s) sent, ${result.fileCount} file(s) recorded`, { tier, chunks: result.uploadedChunks, files: result.fileCount }));
    }
    return result;
  }

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.tickIntervalMs);
    this.timer.unref();
  }

  /** What the scheduler knows about its own standing trouble. */
  public health(): SchedulerHealth {
    return {
      failing: this.failingState ? { ...this.failingState } : null,
    };
  }

  /** Record a manual backup failure so `/backups/health` warns immediately too. */
  public recordFailure(reason: string, code?: string): void {
    const previous = this.failingState;
    this.failingState = {
      since: previous?.since ?? this.now().toISOString(),
      reason,
      ...(code ? { code } : {}),
    };
  }

  /** Clear any standing failure once a manual backup succeeds. */
  public recordSuccess(): void {
    this.clearFailure();
  }

  private clearFailure(): void {
    if (!this.failingState) return;
    this.failingState = null;
    this.logger(logEvent('backup.scheduleRecovered', '[backup] scheduled backups are working again'));
  }

  public async tick(): Promise<void> {
    if (this.running) return;
    if (this.backups.isOperationRunning()) {
      // A restore can hold the lock for many minutes. Saying so once is
      // useful; saying it every minute buries the lines that matter.
      if (!this.reportedBusy) {
        this.reportedBusy = true;
        this.logger(logEvent('backup.schedulePaused', '[backup] scheduled backup paused while another backup or restore is running'));
      }
      return;
    }
    this.reportedBusy = false;
    this.running = true;
    try {
      // Read here rather than after the local snapshot, because the settings
      // below need to know whether there is a bucket. Reading it is a local
      // file and decides nothing about the copy taken on this machine: a
      // bucket that is off, not set up or unreadable still has no say over
      // that, which is what it used to have when this interval came out of
      // the R2 settings.
      const config = await this.r2.getConfig();
      const remote = config.enabled && config.configured;
      if (remote) await this.readDevices({ atMostEvery: DEVICES_LOOK_MS });
      /*
       * Each device writes its own profile data, so data uploads never wait on
       * another machine. Only writing this machine's manager settings waits
       * while the card offering another machine's settings is unanswered.
       */
      const waiting = remote ? await this.waitingOnHandover(config) : false;
      if (remote && !waiting) await this.saveSettings();
      if (remote) await this.syncMetrics(config);
      const profile = await this.profiles.getActive();
      /*
       * A profile still waiting for SillyTavern holds nothing, and a copy of
       * nothing is worse than none: sent to the bucket it becomes the newest
       * recovery point there, and the machine that is about to install and
       * recover would be given back an empty profile.
       */
      if (profile && !isWaitingProfile(profile)) {
        /*
         * A profile whose data is not where it is recorded is not an empty one.
         *
         * The directory is gone, or not reachable from here: storage that has
         * not come up, or a manager that looked for it in the wrong place. A
         * copy taken now is a ZIP with nothing in it, written as the newest
         * backup - the one a restore reaches for first.
         */
        if (!await fs.lstat(profile.dataPath).then(() => true, () => false)) throw new Error(`the profile's data is not at ${profile.dataPath}, so there is nothing to copy from there`);
        // Safety copies expire on a clock, not only when something new is written.
        await this.backups.pruneCreated(profile.id);
        await this.beforeCopy();
        const fingerprint = await this.backups.fingerprint(profile);
        await this.runLocalSnapshot(profile, fingerprint, (await this.backups.getSchedule()).intervalMinutes);
        if (remote) await this.runRemoteSync(profile, fingerprint, config);
      }
      this.clearFailure();
    } catch (error: unknown) {
      if (stoppedForOtherData(error)) return;
      const reason = error instanceof Error ? error.message : 'unknown error';
      const code = errorCodeOf(error);
      const previous = this.failingState;
      this.failingState = { since: previous?.since ?? this.now().toISOString(), reason, ...(code ? { code } : {}) };
      if (reason !== previous?.reason) {
        this.logger(logEvent('backup.scheduleSkipped', `[backup] scheduled backup skipped: ${reason}`, { reason }));
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Whether this machine is still waiting to be told what to do with another
   * machine's settings in storage. Only delays saving this machine's own
   * manager settings; data uploads proceed immediately.
   */
  private async waitingOnHandover(config: R2Config): Promise<boolean> {
    if (!config.enabled || !config.configured) return false;
    const now = this.now().getTime();
    if (!this.handover || now - this.handover.at > HANDOVER_RECHECK_MS) {
      const label = await this.handoverPending().catch(() => null);
      this.handover = { at: now, label };
    }
    const label = this.handover.label;
    if (label === null) return false;
    return true;
  }

  /**
   * The local ZIP, which R2 does not replace.
   *
   * It is the copy a restore can use with nothing but this machine, and the one
   * the restore itself falls back on. R2 is the copy that survives this machine
   * being gone.
   */
  private async runLocalSnapshot(profile: Profile, fingerprint: string, intervalMinutes: number): Promise<BackupManifest | undefined> {
    // Turned off by the operator, or by saver mode, which cannot spare the
    // disk for a second copy of the profile. R2, if it is on, still runs.
    if (intervalMinutes === 0 || this.backups.saving) return undefined;
    const created = (await this.backups.list(profile.id))
      .filter((backup) => backup.source === 'created')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const latest = created[0];
    const due = !latest || (latest.fingerprint !== fingerprint && elapsed(this.now(), latest.createdAt) >= intervalMinutes * 60 * 1000);
    if (!due) return undefined;
    const manifest = await this.backups.create(profile, { kind: 'scheduled' });
    this.logger(logEvent('backup.scheduledSnapshot', `[backup] scheduled local snapshot ${manifest.name}`, { name: manifest.name }));
    return manifest;
  }

  /**
   * The usage log, on its own clock.
   *
   * The first one goes up as soon as there is anything to send, whatever the
   * clock says: until it has been up once there is nothing in the bucket for a
   * wiped machine to come back to, so a machine wiped before its first tick
   * lost every figure it had ever recorded and came back reading zero - which
   * is the state every new installation starts in, on an account that is also
   * new.
   *
   * After that it is the interval above. A tick where the file has not grown
   * costs one stat and no request at all, which is what makes a quarter of an
   * hour affordable.
   */
  private async syncMetrics(config: Awaited<ReturnType<R2Manager['getConfig']>>): Promise<void> {
    if (!this.metricsFile) return;
    const intervalMs = Math.max(config.schedule.hotIntervalMinutes, METRICS_MIN_INTERVAL_MINUTES) * 60 * 1000;
    const due = this.lastMetricsUploadAt === null
      ? true
      : this.now().getTime() - this.lastMetricsUploadAt >= intervalMs;
    if (!due) return;
    // Recorded whether or not anything was sent: the clock is about how often
    // the question is asked, and asking it is the part that has a cost.
    this.lastMetricsUploadAt = this.now().getTime();
    await this.r2.syncMetricsFile(this.metricsFile).catch(() => null);
  }

  private async runRemoteSync(profile: Profile, fingerprint: string, config: Awaited<ReturnType<R2Manager['getConfig']>>): Promise<void> {
    const coldDue = await this.r2.coldDue();
    // When other devices share this storage, send changes sooner so switching
    // devices does not leave the newest messages behind. Alone, keep the user's schedule.
    const hasOthers = ((await this.readDevices())?.others.length ?? 0) > 0;
    const interval = hasOthers ? Math.min(config.schedule.hotIntervalMinutes, FAST_HOT_INTERVAL_MINUTES) : config.schedule.hotIntervalMinutes;
    const asked = hasOthers && this.pushRequested;
    this.pushRequested = false;
    const hotDue = asked || this.lastHotUploadAt === null || this.now().getTime() - this.lastHotUploadAt >= interval * 60 * 1000;
    // Nothing has changed and the verification clock is not up: the cheapest
    // tick there is, and the common one. No further request is made at all.
    if (!coldDue && (!hotDue || config.lastFingerprint === fingerprint)) return;

    const tier = coldDue ? 'cold' : 'hot';
    // On a weekly verification pass, run a due reconcile first so its listing
    // refreshes the blob ledger and the cold run does not list blobs twice.
    let ledgerVerified = false;
    if (tier === 'cold' && await this.r2.reconcileDue()) {
      if (await this.r2.pruneDue()) await this.r2.pruneSnapshots(profile.id);
      try {
        await this.r2.reconcile();
        ledgerVerified = true;
      } catch {
        // Let the cold backup proceed and list blobs directly.
      }
    }
    await this.sendChanges(profile, fingerprint, tier, ledgerVerified);

    // Thinning needs a listing, which is charged. Asking for one after every
    // upload spent it on being told there was nothing to thin.
    if (await this.r2.pruneDue()) await this.r2.pruneSnapshots(profile.id);
    // The only sweep whose cost grows with how much is stored, so it runs on
    // its own slow clock rather than after every upload.
    if (await this.r2.reconcileDue()) await this.r2.reconcile();
  }

  private async readDevices(options: { readonly atMostEvery?: number } = {}) {
    if (typeof this.r2.devices !== 'function') return null;
    return await this.r2.devices(options).catch(() => null);
  }

  public async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Stopped because a restore or an undo is putting other data in place, which the next run sends. */
function stoppedForOtherData(error: unknown): boolean {
  return errorCodeOf(error) === 'r2_upload_stopped';
}

export interface SyncProfileOptions {
  readonly profile: Profile;
  readonly backups: BackupStore;
  readonly r2: R2Manager;
  /** `cold` re-hashes every file and verifies stored chunks; `hot` hashes only what stat says moved. */
  readonly tier: 'hot' | 'cold';
  readonly fingerprint?: string;
  /** The SillyTavern version running here, recorded on this device's card. */
  readonly sillyTavernVersion?: string | null;
  readonly logger?: LogSink;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: TransferProgress) => void;
  /** True when the caller already reconciled the blob ledger right before a cold run. */
  readonly ledgerVerified?: boolean;
}

/**
 * Send one recovery point to R2, sharing everything the bucket already holds.
 *
 * Every run walks the full profile via `inventory`, stats every file, and reads
 * only what changed (`hot`) or re-hashes everything (`cold`). An unreadable
 * previous snapshot only means reading more files, never writing a partial one.
 */
export async function syncProfileToR2(options: SyncProfileOptions): Promise<Awaited<ReturnType<R2Manager['syncProfile']>>> {
  const { profile, backups, r2, tier } = options;
  const fingerprint = options.fingerprint ?? await backups.fingerprint(profile);
  const previous = await previousSnapshot(r2, profile.id, options.logger);
  const previousFiles = previous?.files ?? [];
  const known = new Map(previousFiles.map((file) => [file.name, file]));
  const inventory = await backups.inventory(profile);
  const sources = inventory.sources.filter((source) => !isRegenerable(source.name));
  const invMissing = inventory.missing.filter((name) => !isRegenerable(name));
  const { hashed, carried, missing: readMissing } = await hashChanged(sources, known, tier === 'cold');
  const seen = new Set<string>([...hashed.map((source) => source.file.name), ...carried.map((file) => file.name)]);
  // Keep previously known entries for files or folders that could not be read,
  // so another device never mistakes a transient lock for a deletion.
  const carriedMissing = carryMissing(invMissing, previousFiles, seen);
  const missing = [...new Set([...invMissing, ...readMissing])].sort();
  const plugins = await listServerPlugins(profile.runtimePath);
  return await r2.syncProfile({
    profile,
    sources: hashed,
    carried: [...carried, ...carriedMissing],
    missing,
    linked: inventory.linked,
    ...(plugins.length > 0 ? { plugins } : {}),
    known: previousFiles,
    previous,
    fingerprint,
    ...(options.sillyTavernVersion !== undefined ? { sillyTavernVersion: options.sillyTavernVersion } : {}),
    tier,
    ...(options.ledgerVerified ? { ledgerVerified: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
}

/**
 * Hash what a stat says may have moved, and carry the rest forward untouched.
 *
 * When `rehashAll` is true (a `cold` pass), `looksUnchanged` is bypassed so
 * edits that preserved size and modification time are still caught. Files that
 * vanish (ENOENT) leave the snapshot; files that fail with another error are
 * retried briefly, then carried from `known` (if available) and listed in
 * `missing`.
 */
async function hashChanged(
  sources: readonly ArchiveSource[],
  known: ReadonlyMap<string, HashedFile>,
  rehashAll: boolean,
): Promise<{ hashed: SyncSource[]; carried: HashedFile[]; missing: string[] }> {
  const hashed: SyncSource[] = [];
  const carried: HashedFile[] = [];
  const missing: string[] = [];
  await runPooled(sources, ioConcurrency(), async (source) => {
    const previous = known.get(source.name);
    const details = await statWithRetry(source.path);
    if (details === 'gone') return;
    if (details === 'unreadable') {
      if (previous) carried.push(previous);
      missing.push(source.name);
      return;
    }
    if (!rehashAll && looksUnchanged(previous, details.size, details.mtimeMs)) { carried.push(previous); return; }
    const file = await hashWithRetry(source.name, source.path);
    if (file === 'gone') return;
    if (file === 'unreadable') {
      if (previous) carried.push(previous);
      missing.push(source.name);
      return;
    }
    hashed.push({ file, path: source.path });
  });
  return { hashed, carried, missing };
}

async function statWithRetry(path: string): Promise<Stats | 'gone' | 'unreadable'> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fs.lstat(path);
    } catch (error: unknown) {
      if (isVanished(error)) return 'gone';
      if (attempt >= UNREADABLE_RETRIES) return 'unreadable';
      await new Promise((resolve) => { setTimeout(resolve, UNREADABLE_RETRY_BASE_MS * (attempt + 1)); });
    }
  }
}

async function hashWithRetry(name: string, path: string): Promise<HashedFile | 'gone' | 'unreadable'> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const file = await hashFile(name, path);
      return file ?? 'gone';
    } catch (error: unknown) {
      if (isVanished(error)) return 'gone';
      if (attempt >= UNREADABLE_RETRIES) return 'unreadable';
      await new Promise((resolve) => { setTimeout(resolve, UNREADABLE_RETRY_BASE_MS * (attempt + 1)); });
    }
  }
}

function isVanished(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'EISDIR');
}

function carryMissing(missingNames: readonly string[], previousFiles: readonly HashedFile[], seen: Set<string>): HashedFile[] {
  if (missingNames.length === 0) return [];
  const carried: HashedFile[] = [];
  for (const file of previousFiles) {
    if (seen.has(file.name)) continue;
    if (missingNames.some((name) => file.name === name || file.name.startsWith(`${name}/`))) {
      carried.push(file);
      seen.add(file.name);
    }
  }
  return carried;
}

async function previousSnapshot(r2: R2Manager, profileId: string, logger?: LogSink): Promise<R2Snapshot | null> {
  try {
    return await r2.latestSnapshot(profileId);
  } catch (error: unknown) {
    // An unreadable index is not a reason to stop backing up. It only means
    // this run compares against nothing and sends more than it had to.
    const reason = error instanceof Error ? error.message : 'unknown error';
    logger?.(logEvent('backup.r2SnapshotUnreadable', `[backup] the last R2 recovery point could not be read, so this run compares against nothing: ${reason}`, { reason }));
    return null;
  }
}

export function isRegenerable(name: string): boolean {
  const inner = parseOtherUserName(name)?.inner ?? name;
  return REGENERABLE.some((prefix) => inner === prefix.slice(0, -1) || inner.startsWith(prefix));
}

function elapsed(now: Date, timestamp: string): number {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? Math.max(0, now.getTime() - parsed) : Number.POSITIVE_INFINITY;
}
