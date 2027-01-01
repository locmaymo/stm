import { createHash } from 'node:crypto';
import { hostname, type as systemType } from 'node:os';
import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatBytes, logEvent, logLineText, type BackupContents, type DevicesStatus, type LogSink, type ManagerSettingsRecord, type OtherDevice, type Profile, type R2CheckResult, type R2CloudflareUsage, type R2Config, type R2ConnectionMode, type R2EnvironmentField, type R2Object, type R2SnapshotSummary, type R2Transfer, type R2Usage, type R2UsageResponse, type R2UsageWarning, type TransferProgress } from '../../contracts/src/index.js';
import { describeContents } from '../../backup/src/contents.js';
import { parseS3Endpoint, R2_FREE_TIER, readR2Usage } from '../../cloudflare/src/index.js';
import { ioConcurrency, readJsonState, removeJsonStateSidecars, runPooled, writeJsonState } from '../../platform/src/index.js';
import type { PlatformPaths } from '../../platform/src/index.js';
import type { CloudflareConnection, KnownBucket } from './cloudflare-connection.js';
import { DRIVE_TARGET_LABEL, type GoogleConnection } from './google-connection.js';
import { DRIVE_TRANSFERS } from './drive-store.js';
import {
  contentKeyOf,
  pictureFoldersDigest,
  settingsDigest,
  deviceCardKey,
  DeviceStateStore,
  DEVICES_PREFIX,
  editsAtOrBelow,
  ensureLegacyLine,
  generateDeviceId,
  generateNonce,
  isOwnNonce,
  isValidDeviceId,
  LEGACY_LINE_OBJECT,
  mergeEdits,
  parseDeviceCard,
  parseDeviceKeyId,
  readDeviceCard,
  readSweepMark,
  relationOf,
  rememberNonce,
  sameEdits,
  SWEEP_OBJECT,
  writeDeviceCard,
  writeSweepMark,
  type CachedDevice,
  type DeviceCard,
  type EditCounts,
} from './devices.js';
import { BlobLedger } from './ledger.js';
import { S3ObjectStore, type R2Credentials } from './s3.js';
import { R2Error, R2HttpError, type Billing, type ObjectRecord, type ObjectStore } from './store.js';
import { addOperations, monthKey, readUsage, writeUsage, USAGE_FLUSH_MS, USAGE_OBJECT } from './usage-record.js';
import { readManagerSettings, settingsUnchanged, writeManagerSettings, MANAGER_SETTINGS_MIN_INTERVAL_MS, MANAGER_SETTINGS_OBJECT, MANAGER_SETTINGS_PREFIX } from './manager-settings.js';
import { readMetricsArchive, writeMetricsArchive, METRICS_OBJECT, METRICS_PREFIX } from './metrics-archive.js';
import {
  blobKey,
  decodeBlob,
  decodeSnapshot,
  encodeBlob,
  encodeSnapshot,
  hashFile,
  looksUnchanged,
  referencedHashes,
  shouldCompress,
  snapshotKey,
  type FileChunk,
  type HashedFile,
  type R2Snapshot,
} from './sync.js';

export { R2Error } from './store.js';
export type { ObjectRecord, ObjectStore } from './store.js';
export { CloudflareConnection } from './cloudflare-connection.js';
export type { KnownBucket } from './cloudflare-connection.js';
export { GoogleConnection } from './google-connection.js';
export type { GoogleAccount, GooglePurpose } from './google-connection.js';
export { contentKeyOf, settingsDigest, pictureFoldersDigest, mergeEdits, parseDeviceCard, relationOf, type DeviceCard, type DeviceVersion, type EditCounts } from './devices.js';
export type { HashedFile, R2Snapshot } from './sync.js';

const R2_STATE_FILE = 'r2-config.json';
/** The connection settings `.env` may provide, and the variable for each. */
const ENVIRONMENT_FIELDS: ReadonlyArray<{ readonly field: R2EnvironmentField; readonly variable: string }> = [
  { field: 'endpoint', variable: 'STM_R2_ENDPOINT' },
  { field: 'bucket', variable: 'STM_R2_BUCKET' },
  { field: 'accessKeyId', variable: 'STM_R2_ACCESS_KEY_ID' },
  { field: 'secretAccessKey', variable: 'STM_R2_SECRET_ACCESS_KEY' },
];
const R2_LEDGER_FILE = 'r2-blobs.log';
const R2_SCHEMA_VERSION = 2 as const;
const MASKED_SECRET = '********';
const OBJECT_PREFIX = 'sillytavern-manager/';
const BLOB_PREFIX = `${OBJECT_PREFIX}blobs/`;
const SNAPSHOT_PREFIX = `${OBJECT_PREFIX}snapshots/`;
const DEVICES_FULL_PREFIX = `${OBJECT_PREFIX}${DEVICES_PREFIX}`;
const SETTINGS_FULL_PREFIX = `${OBJECT_PREFIX}${MANAGER_SETTINGS_PREFIX}`;
const METRICS_FULL_PREFIX = `${OBJECT_PREFIX}${METRICS_PREFIX}`;
const SYNC_PREFIX = `${OBJECT_PREFIX}sync/`;
const SWEEP_KEY = `${OBJECT_PREFIX}${SWEEP_OBJECT}`;
const LEGACY_LINE_KEY = `${OBJECT_PREFIX}${LEGACY_LINE_OBJECT}`;
const LEGACY_CLAIM_KEY = `${OBJECT_PREFIX}owner.json`;
const USAGE_KEY = `${OBJECT_PREFIX}${USAGE_OBJECT}`;
const MANAGER_SETTINGS_KEY = `${OBJECT_PREFIX}${MANAGER_SETTINGS_OBJECT}`;
const LEGACY_SETTINGS_PREVIOUS_KEY = `${OBJECT_PREFIX}manager-previous.json`;
const METRICS_KEY = `${OBJECT_PREFIX}${METRICS_OBJECT}`;
/** How long Cloudflare's usage figures are reused before asking again. */
const CLOUD_USAGE_TTL_MS = 15 * 60 * 1000;
/** How old those figures may be and still count towards the ceilings before a backup. */
const CLOUD_USAGE_GUARD_MAX_AGE_MS = 60 * 60 * 1000;
/** A figure this close to its limit is worth saying something about. */
const WARNING_RATIO = 0.8;
/** How old an unreferenced chunk must be (by storage time) before a sweep removes it. */
const SWEEP_GRACE_MS = 24 * 60 * 60 * 1000;
/** One listing page. R2 caps it here too, so asking for more changes nothing. */
const LIST_PAGE_KEYS = 1000;
/**
 * How often a full re-hash and blob verification runs.
 *
 * Every ordinary run now inspects every file and hashes whatever stat says
 * moved, so `cold` only exists to catch same-size same-mtime edits and verify
 * that stored chunks still exist in the bucket. Reading the whole profile is
 * expensive, so this runs weekly regardless of legacy six-hour settings.
 */
const COLD_VERIFY_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/** How long after tidying a full store the next full one waits before tidying again. */
const FREE_STORAGE_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Brief retry for transient file locks while reading chunks on disk. */
const UNREADABLE_RETRIES = 2;
const UNREADABLE_RETRY_BASE_MS = 25;

/**
 * Defaults chosen against what Cloudflare gives away: 10 GB of storage and a
 * million charged writes a month.
 *
 * Storage is the binding constraint, not operations. Sending only changed
 * chunks means a five-minute schedule costs a handful of small writes per run
 * and nothing at all when nothing changed, so the interval is set by how much
 * work is acceptable to lose rather than by what the quota can bear.
 */
const DEFAULTS = {
  hotIntervalMinutes: 5,
  coldIntervalHours: 6,
  reconcileIntervalHours: 24,
  // Thirty days back: the newest day closely, then one point a day. The panel
  // offers retention as a few plain choices rather than three numbers, so the
  // default has to be one of those choices.
  keepRecent: 24,
  keepDaily: 30,
  keepWeekly: 0,
  // Four fifths of what Cloudflare gives away, in the same decimal units it
  // quotes: 10 GB of storage, a million charged writes, ten million reads.
  maxStorageBytes: 8_000_000_000,
  maxWriteOperations: 800_000,
  maxReadOperations: 8_000_000,
} as const;

interface StoredUsage {
  readonly storageBytes: number;
  readonly blobCount: number;
  readonly snapshotCount: number;
  readonly writeOperations: number;
  readonly readOperations: number;
  readonly periodStartedAt: string;
  readonly legacyObjectCount: number;
  readonly legacyBytes: number;
  readonly lastReconciledAt: string | null;
  /**
   * How much of this month's local count has been added to the bucket's own
   * record; see `usage-record.ts`.
   *
   * The difference between this and the counts above is what this machine
   * still owes the record, which is what the next flush adds. Kept rather than
   * recomputed so that a manager which is stopped mid-month adds what it spent
   * exactly once, however many times it is started again.
   */
  readonly reportedOperations: { readonly classA: number; readonly classB: number };
  /**
   * This month as the bucket's record last had it: every machine's operations,
   * including the part of this one's that has already been reported.
   *
   * Null until a bucket has been read. Kept so the panel can show the month's
   * real total without a request behind every poll of the settings.
   */
  readonly bucketOperations: { readonly classA: number; readonly classB: number; readonly month: string; readonly readAt: string } | null;
  /** When this machine last added its spending to the record in the bucket. */
  readonly reportedAt: string | null;
  /** When a manager first used this bucket, as that record says. */
  readonly countingSince: string | null;
}

interface StoredR2Config {
  readonly schemaVersion: 2;
  readonly mode: R2ConnectionMode;
  /**
   * Which bucket the chunk ledger describes.
   *
   * The ledger is what lets a backup skip chunks the bucket already holds. Kept
   * across a switch to another bucket, it would skip chunks the new bucket has
   * never seen, and every recovery point written there would point at nothing.
   */
  readonly ledgerTarget: string | null;
  readonly enabled: boolean;
  readonly endpoint: string | null;
  readonly bucket: string | null;
  readonly accessKeyId: string | null;
  readonly secretAccessKey: string | null;
  readonly hotIntervalMinutes: number;
  readonly coldIntervalHours: number;
  readonly reconcileIntervalHours: number;
  readonly keepRecent: number;
  readonly keepDaily: number;
  readonly keepWeekly: number;
  readonly maxStorageBytes: number;
  readonly maxWriteOperations: number;
  readonly maxReadOperations: number;
  readonly lastUploadAt: string | null;
  /** The cold tier runs on its own clock, so it is remembered separately. */
  readonly lastColdUploadAt: string | null;
  readonly lastFingerprint: string | null;
  /**
   * The newest recovery point this manager wrote, so the next run does not have
   * to list the bucket to find it.
   *
   * A listing is a charged operation and the frequent run makes one every few
   * minutes for an answer it already knew. It is a cache like the chunk ledger:
   * if it names something the bucket no longer has, the listing is still there
   * to fall back on.
   */
  readonly lastSnapshot: { readonly profileId: string; readonly id: string } | null;
  /** What the manager restored by itself on the way up; see R2Config.lastRecovery. */
  readonly lastRecovery: { readonly at: string; readonly createdAt: string; readonly fileCount: number; readonly sizeBytes?: number } | null;
  /**
   * The usage log as it was when it last went up, so a run that has nothing to
   * add costs one stat rather than a read of the whole file.
   */
  readonly lastMetrics: HashedFile | null;
  /**
   * The setup another machine left here that the reader has already answered.
   *
   * Held as the `writtenAt` of the record they answered about, so a machine
   * that later writes a different setup is something new and is offered again
   * - and so a different bucket, holding a different record, asks again by
   * itself without this having to be cleared when the backups move.
   *
   * It was remembered in the browser, which is not where it belongs: until
   * this machine has said what it wants, nothing here may be uploaded over
   * what the bucket is holding, and that is a decision the manager has to know
   * about rather than one tab of one browser.
   */
  readonly settingsOfferAnswered: string | null;
  readonly usage: StoredUsage;
}

export interface R2ManagerOptions {
  readonly paths: PlatformPaths;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  readonly logger?: LogSink;
  readonly fetchImpl?: typeof fetch;
  /** The signed-in connection, when this manager has a Cloudflare OAuth client. */
  readonly cloudflare?: CloudflareConnection;
  /** The Google Drive connection, when this manager has a Google sign-in. */
  readonly google?: GoogleConnection;
  /**
   * What this machine is called on its device card; see `machineLabel`
   * for what is used when this is not given.
   */
  readonly installationLabel?: string;
}

export interface R2UpdateInput {
  readonly mode?: R2ConnectionMode;
  readonly enabled?: boolean;
  readonly endpoint?: string | null;
  readonly bucket?: string | null;
  readonly accessKeyId?: string | null;
  readonly secretAccessKey?: string | null;
  readonly hotIntervalMinutes?: number;
  readonly coldIntervalHours?: number;
  readonly reconcileIntervalHours?: number;
  readonly keepRecent?: number;
  readonly keepDaily?: number;
  readonly keepWeekly?: number;
  readonly maxStorageBytes?: number;
  readonly maxWriteOperations?: number;
  readonly maxReadOperations?: number;
}

/** One file to consider sending, and where its bytes are on this machine. */
export interface SyncSource {
  readonly file: HashedFile;
  readonly path: string;
}

export interface R2SyncInput {
  readonly profile: Profile;
  /** The files walked and hashed this run. */
  readonly sources: readonly SyncSource[];
  /**
   * Files this run did not look at, taken from the previous snapshot unchanged.
   *
   * This is what lets the frequent run touch only chats and settings while every
   * snapshot it writes is still a complete recovery point: the parts it skipped
   * are already in the bucket, so naming them costs nothing.
   */
  readonly carried?: readonly HashedFile[];
  /** Files present on disk that could not be read on this run. */
  readonly missing?: readonly string[];
  /** The ones among `missing` that are links, which no later run will read either. */
  readonly linked?: readonly string[];
  /** Server plugins beside SillyTavern's runtime, recorded in contents only. */
  readonly plugins?: readonly string[];
  /** What storage last held of this profile, for a file that turns unreadable while it is being sent. */
  readonly known?: readonly HashedFile[];
  /** The newest snapshot this run compared against, to avoid writing duplicates while files stay unreadable. */
  readonly previous?: R2Snapshot | null;
  /** True when the caller just reconciled the ledger against storage in this run. */
  readonly ledgerVerified?: boolean;
  readonly fingerprint: string;
  /** The SillyTavern running here, for a device on another version to be told. */
  readonly sillyTavernVersion?: string | null;
  readonly tier?: 'hot' | 'cold';
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: TransferProgress) => void;
}

export interface R2SyncResult {
  readonly snapshot: R2SnapshotSummary;
  readonly fileCount: number;
  readonly uploadedChunks: number;
  readonly uploadedBytes: number;
  readonly reusedChunks: number;
  readonly usage: R2Usage;
  /** False when no new snapshot was written because nothing changed while files remained unreadable. */
  readonly written?: boolean;
  /** Files there and not readable on this run, which the next one tries again. */
  readonly unreadable: number;
}

export interface R2ReconcileResult {
  readonly blobCount: number;
  readonly collectedBlobs: number;
  readonly collectedBytes: number;
  readonly usage: R2Usage;
}

export class R2Manager {
  readonly paths: PlatformPaths;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly logger: LogSink;
  private readonly fetchImpl: typeof fetch;
  private readonly ledger: BlobLedger;
  /** Per-device cards and local state; see `devices.ts`. */
  private readonly devicesStore: DeviceStateStore;
  /** Single-flight refresh so concurrent `devices()` polls share one listing. */
  private devicesRefresh: Promise<void> | null = null;
  /** Exact cards read via `readDevice`, keyed by `deviceId:snapshotId`, for `tookDevice`. */
  private readonly readCards = new Map<string, DeviceCard>();
  private readonly cloudflare: CloudflareConnection | null;
  private readonly google: GoogleConnection | null;
  private readonly fixedLabel: string | null;
  /** Where a browser last reached this manager from outside; see `noteAddress`. */
  private address: string | null = null;
  /** This installation's id, the last resort for a name; see `machineLabel`. */
  private installId: string | null = null;
  private configState: StoredR2Config | null = null;
  /** The local backup interval an older version kept in this file, until it is handed over. */
  private legacyLocalInterval: number | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  /**
   * Held for a sync or a reconcile, never both.
   *
   * Collecting unreferenced chunks reads the snapshots to decide what is still
   * wanted. A sync running beside it has uploaded chunks whose snapshot is not
   * written yet, and those would look exactly like garbage.
   */
  private busy: Promise<unknown> = Promise.resolve();
  /**
   * Charged requests made since they were last written down.
   *
   * The count used to live on the client, and every method that made its own
   * client threw its count away with it - which is how listing the bucket, the
   * most expensive thing the panel did, counted as nothing at all. It belongs
   * to the manager, because the manager is what outlives a request.
   */
  private charges = { write: 0, read: 0 };
  private cloudUsage: { readonly at: number; readonly usage: R2CloudflareUsage } | null = null;
  private chargesWrittenAt = 0;
  /** Held while the bucket's own count is being updated, which is itself charged. */
  private usageFlushing = false;
  /** The manager settings last put in the bucket, so unchanged ones cost nothing. */
  private settingsSent: ManagerSettingsRecord | null = null;
  /** The backup being sent now; see R2Config.transfer. */
  private transfer: R2Transfer | null = null;
  private settingsSentAt = 0;

  public constructor(options: R2ManagerOptions) {
    this.paths = options.paths;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? ((line) => console.log(logLineText(line)));
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.ledger = new BlobLedger({ path: join(this.paths.state, R2_LEDGER_FILE) });
    this.devicesStore = new DeviceStateStore(this.paths.state);
    this.cloudflare = options.cloudflare ?? null;
    this.google = options.google ?? null;
    this.fixedLabel = options.installationLabel ? options.installationLabel.slice(0, 120) : null;
  }

  /**
   * Remember the address a browser reached this manager at, for its label.
   *
   * Only used where the hostname says nothing; see `machineLabel`. Addresses
   * on this machine or its network are ignored: they name nothing the other
   * machine's owner would recognise.
   */
  public noteAddress(host: string | null | undefined): void {
    if (!host || isPrivateHost(host)) return;
    this.address = host.slice(0, 120);
  }

  /** Say which installation this is, for a machine with nothing better to be called. */
  public noteInstallation(id: string): void {
    this.installId = id;
  }

  private installationLabel(): string {
    return this.fixedLabel ?? machineLabel(hostname(), this.address, this.installId);
  }

  public async getConfig(): Promise<R2Config> {
    return await this.toPublic(await this.load());
  }

  public async update(requested: R2UpdateInput): Promise<R2Config> {
    const current = await this.load();
    // A connection field set in `.env` belongs to `.env`. The panel shows it
    // and cannot change it, so a stale form cannot quietly replace it either.
    const locked = new Set<string>(this.environmentFields());
    const input = Object.fromEntries(Object.entries(requested).filter(([key]) => !locked.has(key))) as R2UpdateInput;
    if (input.mode !== undefined && input.mode !== 'keys' && input.mode !== 'cloudflare' && input.mode !== 'google') throw new R2Error('invalid_r2_mode', 'The R2 connection mode is not valid');
    if (input.mode === 'cloudflare' && !this.cloudflare) throw new R2Error('cloudflare_not_available', 'This manager has no Cloudflare sign-in configured');
    if (input.mode === 'google' && !this.google) throw new R2Error('google_not_available', 'This manager has no Google sign-in configured');
    const next: StoredR2Config = {
      ...current,
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.endpoint !== undefined ? { endpoint: normalizeNullable(input.endpoint) } : {}),
      ...(input.bucket !== undefined ? { bucket: normalizeNullable(input.bucket) } : {}),
      ...(input.accessKeyId !== undefined ? { accessKeyId: preserveSecret(input.accessKeyId, current.accessKeyId) } : {}),
      ...(input.secretAccessKey !== undefined ? { secretAccessKey: preserveSecret(input.secretAccessKey, current.secretAccessKey) } : {}),
      ...(input.hotIntervalMinutes !== undefined ? { hotIntervalMinutes: integerInRange(input.hotIntervalMinutes, 1, 7 * 24 * 60, 'frequent upload interval') } : {}),
      ...(input.coldIntervalHours !== undefined ? { coldIntervalHours: integerInRange(input.coldIntervalHours, 1, 30 * 24, 'full upload interval') } : {}),
      ...(input.reconcileIntervalHours !== undefined ? { reconcileIntervalHours: integerInRange(input.reconcileIntervalHours, 1, 30 * 24, 'reconcile interval') } : {}),
      ...(input.keepRecent !== undefined ? { keepRecent: integerInRange(input.keepRecent, 1, 1000, 'recent retention') } : {}),
      ...(input.keepDaily !== undefined ? { keepDaily: integerInRange(input.keepDaily, 0, 365, 'daily retention') } : {}),
      ...(input.keepWeekly !== undefined ? { keepWeekly: integerInRange(input.keepWeekly, 0, 520, 'weekly retention') } : {}),
      ...(input.maxStorageBytes !== undefined ? { maxStorageBytes: integerInRange(input.maxStorageBytes, 1024 * 1024, 1024 ** 4, 'storage ceiling') } : {}),
      ...(input.maxWriteOperations !== undefined ? { maxWriteOperations: integerInRange(input.maxWriteOperations, 1000, 1_000_000_000, 'write ceiling') } : {}),
      ...(input.maxReadOperations !== undefined ? { maxReadOperations: integerInRange(input.maxReadOperations, 1000, 1_000_000_000, 'read ceiling') } : {}),
    };
    validateStoredConfig(next);
    // Disconnected or rotated credentials must not linger in `.bak` or `.corrupt-*` files.
    const clearingSecrets = (current.accessKeyId !== null && next.accessKeyId === null)
      || (current.secretAccessKey !== null && next.secretAccessKey === null)
      || input.accessKeyId === null
      || input.secretAccessKey === null
      || (input.enabled === false && next.accessKeyId === null && next.secretAccessKey === null);
    const rotatingSecrets = current.accessKeyId !== next.accessKeyId || current.secretAccessKey !== next.secretAccessKey;
    const noSecretsLeft = next.accessKeyId === null && next.secretAccessKey === null;
    await this.save(next, {
      purgeBackup: clearingSecrets && noSecretsLeft,
      purgeSidecars: clearingSecrets || rotatingSecrets,
    });
    return await this.toPublic(next);
  }

  /**
   * The R2 bucket the S3 settings name, when they name one.
   *
   * Signing in to Cloudflare carries on in this bucket if it is in the account
   * signed in to, so switching to a sign-in keeps the recovery points in view.
   */
  public async keysBucket(): Promise<KnownBucket | null> {
    const config = await this.load();
    const parsed = config.endpoint && config.bucket ? parseS3Endpoint(config.endpoint) : null;
    return parsed && config.bucket ? { accountId: parsed.accountId, jurisdiction: parsed.jurisdiction, bucket: config.bucket } : null;
  }

  /**
   * Read the bucket once, and say what is in it.
   *
   * This is the one thing the panel asks when somebody wants to know whether
   * the connection works. It settles that by doing the thing a backup does -
   * listing the bucket - so a listing that comes back is proof rather than a
   * guess, and the counts it comes back with replace the ones the manager has
   * been keeping in its head since the last time it looked. That is what the
   * separate "Refresh" was for.
   *
   * What it does not do is delete anything. Collecting chunks no recovery point
   * names is a sweep that reads every index, runs on its own daily clock, and
   * has no business happening because somebody pressed Check.
   *
   * A bucket that cannot be reached is the answer, not an error: it comes back
   * in `failure` so the panel can show it where the figures would have been.
   */
  public async inspect(): Promise<R2CheckResult> {
    const checkedAt = this.now().toISOString();
    const bucket = await this.bucketName();
    try {
      const config = await this.requireUsable();
      const objects = await this.listAll(config, OBJECT_PREFIX);
      const found = summarizeObjects(objects);
      const previous = await this.currentPeriod(config);
      const usage: StoredUsage = {
        ...previous,
        storageBytes: found.totalBytes,
        blobCount: found.blobs.size,
        snapshotCount: found.snapshotKeys.length,
        legacyObjectCount: found.legacyObjectCount,
        legacyBytes: found.legacyBytes,
      };
      await this.save({ ...(await this.load()), usage });
      await this.recordCharges();
      // Pressing Check is the moment to settle up: it is what somebody does
      // after connecting an account on a new machine, and the figures they are
      // about to read are the month's, not this installation's.
      await this.syncUsageRecord({ force: true });
      this.logger(logEvent('r2.checked', `[r2] the bucket answered: ${objects.length} object(s), ${formatBytes(found.totalBytes)}, ${found.snapshotKeys.length} recovery point(s)`, { objects: objects.length, size: formatBytes(found.totalBytes), points: found.snapshotKeys.length }));
      return {
        ok: true,
        checkedAt,
        bucket,
        objectCount: objects.length,
        totalBytes: found.totalBytes,
        snapshotCount: found.snapshotKeys.length,
        legacyObjectCount: found.legacyObjectCount,
        legacyBytes: found.legacyBytes,
        // Read back rather than reported from the variable above, so the
        // answer carries what the bucket's own record just said about the
        // month rather than only what this machine had counted.
        usage: toPublicUsage((await this.load()).usage),
        failure: null,
      };
    } catch (error: unknown) {
      await this.recordCharges().catch(() => undefined);
      const code = error instanceof R2Error ? error.code : 'r2_check_failed';
      const message = error instanceof Error ? error.message : 'The bucket could not be read';
      this.logger(logEvent('r2.checkFailed', `[r2] the bucket could not be read: ${message}`, { reason: message }));
      return { ok: false, checkedAt, bucket, objectCount: 0, totalBytes: 0, snapshotCount: 0, legacyObjectCount: 0, legacyBytes: 0, usage: null, failure: { code, message } };
    }
  }

  /** What to call the bucket on screen, whichever way it is connected. */
  private async bucketName(): Promise<string | null> {
    const config = await this.load();
    if (config.mode === 'cloudflare') return (await this.cloudflare?.target())?.bucket ?? null;
    if (config.mode === 'google') return (await this.google?.target()) ? DRIVE_TARGET_LABEL : null;
    return config.bucket;
  }

  /**
   * Every object under the manager's prefix.
   *
   * One listing per thousand objects, each one charged, so this is for when
   * somebody asked to see the bucket - not for telling the panel how many
   * things are in it. The counts it keeps answer that for free.
   */
  public async listObjects(): Promise<R2Object[]> {
    const config = await this.load();
    try {
      return (await this.listAll(config, OBJECT_PREFIX)).map(toPublicObject);
    } finally {
      await this.recordCharges();
    }
  }

  /**
   * Send whatever of this profile the bucket does not already hold.
   *
   * Nothing is compared against the bucket during the run: the ledger says what
   * is already there, which is the difference between a handful of writes and
   * one per file. The snapshot naming every chunk is written last, so a run
   * killed halfway leaves chunks nothing points at - wasted space that the next
   * reconcile collects, never a recovery point with holes in it.
   */
  public async syncProfile(input: R2SyncInput): Promise<R2SyncResult> {
    try {
      return await this.syncProfileOnce(input);
    } catch (error: unknown) {
      // Tidying lists the whole store, which is charged, and one that did not
      // make room a minute ago will not have by now.
      if (!isStorageFullError(error) || this.now().getTime() - this.lastFreedAt < FREE_STORAGE_INTERVAL_MS) throw error;
      this.lastFreedAt = this.now().getTime();
      await this.freeStorageForRetry(input.profile.id, error);
      return await this.syncProfileOnce({ ...input, ledgerVerified: true });
    }
  }

  private lastFreedAt = Number.NEGATIVE_INFINITY;
  private lastFreedBytes = 0;

  private async freeStorageForRetry(profileId: string, originalError: unknown): Promise<void> {
    this.logger(logEvent('r2.freeingSpace', '[r2] storage is at its limit; thinning old recovery points and collecting unused chunks before retrying once'));
    try {
      const before = (await this.load()).usage.storageBytes;
      await this.pruneSnapshots(profileId);
      await this.reconcile();
      this.lastFreedBytes = Math.max(0, before - (await this.load()).usage.storageBytes);
    } catch {
      // If cleanup itself cannot run, surface the original storage-full error.
      throw originalError;
    }
  }

  private async syncProfileOnce(input: R2SyncInput): Promise<R2SyncResult> {
    return await this.exclusive(async () => {
      throwIfStopped(input.signal);
      const targetSync = await this.syncTarget(await this.requireUsable());
      const config = targetSync.config;
      const target = targetSync.target;
      let ledgerVerified = Boolean(input.ledgerVerified) || targetSync.listed;
      const client = this.client(config);
      const sweepCheck = await this.trustLedger(config, target, client);
      if (sweepCheck.rebuilt) ledgerVerified = true;
      const usage = await this.currentPeriod(config);
      // Cloudflare sees what this manager's own count cannot: another machine
      // on the same bucket, or objects put there some other way. The larger of
      // the two is the one to hold the ceiling against. Its figure lags, so
      // what tidying has just cleared is taken off one read before that.
      const cloud = config.mode === 'cloudflare' ? await this.recentCloudUsage() : null;
      const cleared = cloud && Date.parse(cloud.fetchedAt) <= this.lastFreedAt ? this.lastFreedBytes : 0;
      const cloudStorage = Math.max(0, (cloud?.bucket.storageBytes ?? 0) - cleared);
      const storageUsed = Math.max(usage.storageBytes, cloudStorage);
      const writesUsed = Math.max(usage.writeOperations, cloud?.bucket.operations.classA ?? 0);
      if (storageUsed >= config.maxStorageBytes) {
        throw new R2Error('r2_storage_ceiling', `The bucket is holding ${formatBytes(storageUsed)}, at or above the ${formatBytes(config.maxStorageBytes)} ceiling. Lower retention or raise the ceiling.`);
      }
      if (writesUsed >= config.maxWriteOperations) {
        throw new R2Error('r2_operation_ceiling', `${writesUsed} charged writes have been used this month, at or above the ${config.maxWriteOperations} ceiling.`);
      }

      if (input.tier === 'cold' && !ledgerVerified) {
        // Verify that chunks recorded in the ledger are still in storage so
        // externally deleted blobs are re-uploaded from disk instead of leaving
        // holes in the new snapshot.
        const found = summarizeObjects(await this.listAll(config, BLOB_PREFIX, client));
        await this.ledger.reconcile(found.blobs.keys());
      }

      const planned = planUpload(input.sources, this.ledger);
      const startedAt = this.now();
      if (planned.files.length > 0) {
        this.logger(logEvent('r2.sending', `[r2] sending ${planned.files.length} changed file(s), ${formatBytes(planned.bytes)}`, { files: planned.files.length, size: formatBytes(planned.bytes) }));
      }
      this.transfer = { tier: input.tier ?? 'hot', startedAt: startedAt.toISOString(), completedBytes: 0, totalBytes: planned.bytes, completedItems: 0, totalItems: planned.files.length, finishing: false };
      try {
        let uploadedChunks = 0;
        let uploadedBytes = 0;
        let completed = 0;
        // What is left to send, which is the only number that says how long this
        // will take. A count of files cannot: one of them is a settings file and
        // the next is a twenty megabyte character card.
        let sentBytes = 0;
        const dropped = new Set<string>();
        const unreadable = new Set<string>(input.missing ?? []);
        const carriedFallback = new Map<string, HashedFile>();
        const previousByName = new Map((input.known ?? input.previous?.files ?? []).map((file) => [file.name, file]));
        const uploadedHashes: string[] = [];
        // Files that changed between being hashed and being sent, as hashed again.
        const rehashed = new Map<string, HashedFile>();
        await runPooled(planned.files, this.transferConcurrency(config), async (entry) => {
          throwIfStopped(input.signal);
          let current: PlannedFile = entry;
          let sent = await this.uploadChunks(client, current);
          /*
           * Written to while this run was reading it - SillyTavern saves its
           * settings whenever they change - so what is there now is not what was
           * hashed. It is hashed again and the new version sent, a few times at
           * most; a file rewritten faster than that leaves this point.
           */
          for (let attempt = 0; sent === 'changed' && attempt < CHANGED_FILE_RETRIES; attempt += 1) {
            throwIfStopped(input.signal);
            const file = await hashFile(entry.source.file.name, entry.source.path);
            if (!file) { sent = 'gone'; break; }
            rehashed.set(file.name, file);
            current = { source: { file, path: entry.source.path }, chunks: file.chunks.filter((chunk) => !this.ledger.has(chunk.hash) && !uploadedHashes.includes(chunk.hash)) };
            sent = await this.uploadChunks(client, current);
          }
          if (sent === 'unreadable') {
            unreadable.add(entry.source.file.name);
            const prior = previousByName.get(entry.source.file.name);
            if (prior) carriedFallback.set(entry.source.file.name, prior);
            else dropped.add(entry.source.file.name);
            rehashed.delete(entry.source.file.name);
          } else if (sent === 'gone' || sent === 'changed') {
            // Gone since the walk, or never still long enough to read. Naming it
            // in the snapshot would point at a chunk that was never stored, so
            // the file leaves this recovery point.
            dropped.add(entry.source.file.name);
            rehashed.delete(entry.source.file.name);
          } else {
            uploadedChunks += sent.hashes.length;
            uploadedBytes += sent.bytes;
            uploadedHashes.push(...sent.hashes);
          }
          completed += 1;
          // Measured as the data it holds rather than as what went over the wire,
          // so the total is known before the first byte is compressed.
          sentBytes += plannedBytes(entry);
          if (this.transfer) this.transfer = { ...this.transfer, completedBytes: sentBytes, completedItems: completed };
          input.onProgress?.({ completedBytes: sentBytes, totalBytes: planned.bytes, completedItems: completed, totalItems: planned.files.length });
        });
        // Only after the bytes are in the bucket, and only once, so an interrupted
        // run never records a chunk it did not finish sending.
        if (this.transfer) this.transfer = { ...this.transfer, finishing: true };
        await client.flush?.();
        await this.ledger.add(uploadedHashes);

        const sources = input.sources
          .filter((source) => !carriedFallback.has(source.file.name))
          .map((source) => { const file = rehashed.get(source.file.name); return file ? { ...source, file } : source; });
        const carried = [...(input.carried ?? []), ...carriedFallback.values()];
        const deviceState = await this.devicesStore.forTarget(target, this.installId);
        const inputNames = new Set<string>([
          ...sources.filter((source) => !dropped.has(source.file.name)).map((source) => source.file.name),
          ...carried.map((file) => file.name),
        ]);
        // Keep unheld files from another device until a file with that name appears here.
        const keptUnheld = deviceState.unheld.filter((file) => !inputNames.has(file.name));
        let files = mergeFiles(sources, [...carried, ...keptUnheld], dropped);
        const missing = [...unreadable].sort();
        const links = new Set(input.linked ?? []);
        const retry = missing.filter((name) => !links.has(name)).length;
        const contents = describeContents(files.map((file) => file.name), missing, input.plugins);
        const createdAt = this.now().toISOString();
        const nextContentKey = contentKeyOf(files, await this.settingsOf(files, sources));

        const sameAsPrevious = input.previous != null
          && sameFileList(files, input.previous.files)
          && sameMissing(contents.missing, input.previous.contents?.missing);
        // Nothing new to send: reuse the previous snapshot, and still publish a
        // device card pointing to it when this storage does not have ours yet.
        if (sameAsPrevious && (retry > 0 || uploadedChunks === 0)) {
          const needsCard = deviceState.nonce === null
            || deviceState.cardSnapshotId !== input.previous.id
            || deviceState.contentKey !== nextContentKey
            || keptUnheld.length !== deviceState.unheld.length;
          let cardOk = true;
          if (needsCard) {
            await this.markLegacyLine(client, target, input.previous.profileId);
            cardOk = await this.publishDeviceCard(client, target, {
              profileId: input.previous.profileId,
              snapshotId: input.previous.id,
              sillyTavernVersion: input.sillyTavernVersion ?? null,
              fileCount: files.length,
              contents,
              contentKey: nextContentKey,
              keptUnheld,
              createdAt,
            });
          }
          const nextFingerprint = (retry > 0 || !cardOk)
            ? (config.lastFingerprint === input.fingerprint ? null : config.lastFingerprint)
            : input.fingerprint;
          const nextUsage: StoredUsage = {
            ...usage,
            storageBytes: usage.storageBytes + uploadedBytes,
            blobCount: usage.blobCount + uploadedChunks,
          };
          await this.save({
            ...config,
            ...(input.tier === 'cold' ? { lastColdUploadAt: createdAt } : {}),
            lastFingerprint: nextFingerprint,
            usage: nextUsage,
          });
          await this.recordCharges();
          await this.syncUsageRecord();
          return {
            snapshot: {
              id: input.previous.id,
              profileId: input.previous.profileId,
              createdAt: input.previous.createdAt,
              indexBytes: 0,
              fileCount: files.length,
              dataBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
              contents,
            },
            fileCount: files.length,
            uploadedChunks,
            uploadedBytes,
            reusedChunks: planned.reused,
            usage: toPublicUsage(nextUsage),
            written: false,
            unreadable: retry,
          };
        }

        // Re-check the sweep mark right before writing the snapshot: if another
        // device swept while we were uploading, verify and re-upload any lost chunks.
        const markNow = await readSweepMark(client, SWEEP_KEY);
        if (markNow !== sweepCheck.mark) {
          const repaired = await this.repairAfterSweep(config, target, client, files, sources, markNow, input.signal);
          files = repaired.files;
          uploadedChunks += repaired.uploadedChunks;
          uploadedBytes += repaired.uploadedBytes;
        }

        const finalContents = describeContents(files.map((file) => file.name), missing, input.plugins);
        const finalContentKey = contentKeyOf(files, await this.settingsOf(files, sources));
        const snapshot: R2Snapshot = {
          schemaVersion: 1,
          id: snapshotId(createdAt, files, finalContents),
          createdAt,
          profileId: input.profile.id,
          profileName: input.profile.name,
          layout: input.profile.layout,
          fingerprint: input.fingerprint,
          files,
          contents: finalContents,
        };
        throwIfStopped(input.signal);
        const body = await encodeSnapshot(snapshot);
        const key = snapshotKey(OBJECT_PREFIX, input.profile.id, snapshot.id);
        await client.putObject(key, body, 'application/gzip');

        // Keep older managers (1.3.0-1.3.6) from claiming owner.json or sweeping without grace.
        await this.markLegacyLine(client, target, input.profile.id);

        // Publish our device card; failure here must not fail the backup itself.
        const cardWritten = await this.publishDeviceCard(client, target, {
          profileId: input.profile.id,
          snapshotId: snapshot.id,
          sillyTavernVersion: input.sillyTavernVersion ?? null,
          fileCount: files.length,
          contents: finalContents,
          contentKey: finalContentKey,
          keptUnheld,
          createdAt,
        });
        const nextFingerprint = (retry > 0 || !cardWritten)
          ? (config.lastFingerprint === input.fingerprint ? null : config.lastFingerprint)
          : input.fingerprint;

        const nextUsage: StoredUsage = {
          ...usage,
          storageBytes: usage.storageBytes + uploadedBytes + body.byteLength,
          blobCount: usage.blobCount + uploadedChunks,
          snapshotCount: usage.snapshotCount + 1,
        };
        await this.save({
          ...config,
          lastUploadAt: createdAt,
          ...(input.tier === 'cold' ? { lastColdUploadAt: createdAt } : {}),
          lastFingerprint: nextFingerprint,
          lastSnapshot: { profileId: input.profile.id, id: snapshot.id },
          usage: nextUsage,
        });
        await this.recordCharges();
        // On its own clock, so an upload every five minutes does not mean two
        // more requests every five minutes.
        await this.syncUsageRecord();
        if (dropped.size > 0) this.logger(logEvent('r2.skippedMissingFiles', `[r2] skipped ${dropped.size} file(s) removed while the upload was running`, { count: dropped.size }));
        const seconds = Math.max(0, Math.round((this.now().getTime() - startedAt.getTime()) / 1000));
        this.logger(logEvent('r2.synced', `[r2] sent ${uploadedChunks} changed chunk(s), ${formatBytes(uploadedBytes)}, of ${files.length} file(s) in ${seconds}s`, { chunks: uploadedChunks, bytes: formatBytes(uploadedBytes), files: files.length, seconds }));
        return {
          snapshot: {
            id: snapshot.id,
            profileId: snapshot.profileId,
            createdAt: snapshot.createdAt,
            indexBytes: body.byteLength,
            fileCount: files.length,
            dataBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
            contents: finalContents,
          },
          fileCount: files.length,
          uploadedChunks,
          uploadedBytes,
          reusedChunks: planned.reused,
          usage: toPublicUsage(nextUsage),
          written: true,
          unreadable: retry,
        };
      } finally {
        this.transfer = null;
      }
    });
  }

  /**
   * How many files a backup or a restore moves at once.
   *
   * The disk's figure for R2, which answers fast. Drive waits a second or two
   * on every request, so it gets more at once - unless the operator set the
   * figure themselves, which is how a small machine keeps its memory.
   */
  public async transfers(): Promise<number> {
    return this.transferConcurrency(await this.load());
  }

  private transferConcurrency(config: StoredR2Config): number {
    if (config.mode !== 'google' || this.env.STM_IO_CONCURRENCY) return ioConcurrency(this.env);
    return Math.max(ioConcurrency(this.env), DRIVE_TRANSFERS);
  }

  /** The recovery points in the bucket, newest first. */
  public async listSnapshots(profileId?: string): Promise<R2SnapshotSummary[]> {
    const config = await this.load();
    const prefix = profileId ? `${SNAPSHOT_PREFIX}${profileId}/` : SNAPSHOT_PREFIX;
    try {
      return (await this.listAll(config, prefix))
        .map((object) => toSnapshotSummary(object))
        .filter((summary): summary is R2SnapshotSummary => summary !== null)
        .sort((left, right) => right.id.localeCompare(left.id));
    } finally {
      await this.recordCharges();
    }
  }

  /**
   * The recovery point to compare this run against, without asking the bucket.
   *
   * Listing is a charged operation, and the frequent run would make one every
   * few minutes to be told what it wrote itself last time. The stored answer is
   * a cache: anything unexpected about it falls back to the listing, which is
   * still the truth.
   */
  public async latestSnapshot(profileId: string): Promise<R2Snapshot | null> {
    const config = await this.load();
    const remembered = config.lastSnapshot?.profileId === profileId ? config.lastSnapshot.id : null;
    if (remembered) {
      try {
        return await this.readSnapshot(profileId, remembered);
      } catch {
        // Pruned, or never landed. The listing below settles it.
      }
    }
    const listed = (await this.listSnapshots(profileId))[0];
    return listed ? await this.readSnapshot(profileId, listed.id) : null;
  }

  /**
   * The best recovery point for a blank machine: among the newest point of each
   * profile (preferring what a device card points to), the newest one that holds
   * chats; or the newest point overall when none holds chats.
   */
  public async newestForRecovery(exceptProfileId?: string): Promise<R2SnapshotSummary | null> {
    const config = await this.load();
    const client = this.client(config);
    try {
      const listed = (await this.listAll(config, SNAPSHOT_PREFIX, client))
        .map((object) => toSnapshotSummary(object))
        .filter((summary): summary is R2SnapshotSummary => summary !== null && summary.profileId !== exceptProfileId)
        .sort((left, right) => right.id.localeCompare(left.id));
      if (listed.length === 0) return null;

      const byKey = new Map<string, R2SnapshotSummary>();
      const newestByProfile = new Map<string, R2SnapshotSummary>();
      for (const summary of listed) {
        byKey.set(`${summary.profileId}/${summary.id}`, summary);
        if (!newestByProfile.has(summary.profileId)) newestByProfile.set(summary.profileId, summary);
      }

      // Prefer the recovery point a device card explicitly points to for its profile.
      const cardObjects = await this.listAll(config, DEVICES_FULL_PREFIX, client).catch(() => [] as ObjectRecord[]);
      const bestCardAt = new Map<string, number>();
      for (const object of cardObjects) {
        const id = parseDeviceKeyId(object.key, OBJECT_PREFIX);
        if (!id) continue;
        const card = await readDeviceCard(client, object.key).catch(() => null);
        if (!card || card.id !== id || card.profileId === exceptProfileId) continue;
        const referenced = byKey.get(`${card.profileId}/${card.snapshotId}`);
        if (!referenced) continue;
        const at = Date.parse(card.at);
        const previousAt = bestCardAt.get(card.profileId);
        if (previousAt !== undefined && Number.isFinite(previousAt) && (!Number.isFinite(at) || at <= previousAt)) continue;
        bestCardAt.set(card.profileId, at);
        newestByProfile.set(card.profileId, referenced.contents === undefined && card.contents ? { ...referenced, contents: card.contents } : referenced);
      }

      const candidates = [...newestByProfile.values()].sort(compareSummariesNewestFirst);
      for (const candidate of candidates) {
        if (await this.summaryHasChats(client, candidate)) return candidate;
      }
      return candidates[0] ?? null;
    } finally {
      await this.recordCharges().catch(() => undefined);
    }
  }

  private async summaryHasChats(client: ObjectStore, summary: R2SnapshotSummary): Promise<boolean> {
    if (summary.contents !== undefined) return summary.contents.chats > 0;
    try {
      const snapshot = await decodeSnapshot(await client.getObject(snapshotKey(OBJECT_PREFIX, summary.profileId, summary.id)));
      const contents = snapshot.contents ?? describeContents(snapshot.files.map((file) => file.name));
      return contents.chats > 0;
    } catch {
      return false;
    }
  }

  /** How many files the newest recovery point sent from here is short of, read from its name. */
  public async newestMissing(): Promise<number> {
    const { lastSnapshot } = await this.load();
    return lastSnapshot ? Number(SNAPSHOT_TOTALS.exec(lastSnapshot.id)?.[9] ?? 0) : 0;
  }

  /**
   * Whether there are more recovery points than retention allows.
   *
   * Answered from the local count so that the listing thinning needs is made
   * only when there is something to thin, rather than after every upload.
   */
  public async pruneDue(): Promise<boolean> {
    const config = await this.load();
    return config.usage.snapshotCount > config.keepRecent + config.keepDaily + config.keepWeekly;
  }

  /** Read one recovery point, for showing what it holds or for restoring it. */
  public async readSnapshot(profileId: string, snapshotIdentifier: string): Promise<R2Snapshot> {
    const config = await this.load();
    try {
      return await decodeSnapshot(await this.client(config).getObject(snapshotKey(OBJECT_PREFIX, profileId, snapshotIdentifier)));
    } finally {
      await this.recordCharges();
    }
  }

  /**
   * Fetch one stored chunk, already decoded back to the bytes it holds.
   *
   * Checked against the hash it is stored under, which is the hash of what it
   * must hold. A chunk that does not match was written wrong - see
   * `uploadChunks` - and handing it on would write a damaged file into the
   * profile without a word: a settings file one byte short, and a SillyTavern
   * that never gets past starting. Refused instead, naming the file.
   */
  public async readBlob(hash: string, name?: string): Promise<Buffer> {
    const config = await this.load();
    const blob = await decodeBlob(await this.client(config).getObject(blobKey(OBJECT_PREFIX, hash)));
    if (sha256(blob) !== hash) {
      throw new R2Error('r2_chunk_damaged', `${name ?? 'A file'} in this recovery point was stored damaged and cannot be brought back. Choose another recovery point.`);
    }
    // A restore is one of these per file. Writing the counters down after each
    // one would be thousands of state writes for a figure nobody reads that
    // often, so they are folded in a few times a minute instead.
    await this.recordCharges({ atMostEvery: 5_000 });
    return blob;
  }

  /**
   * Thin the recovery points of `profileId` down to what retention asks for.
   *
   * Never touches any other profile's recovery points, and never deletes a
   * recovery point that any device card points to.
   */
  public async pruneSnapshots(profileId: string): Promise<R2SnapshotSummary[]> {
    return await this.exclusive(async () => {
      const config = await this.load();
      const client = this.client(config);
      const snapshots = await this.listSnapshots(profileId);
      const keep = selectRetained(snapshots, config);
      if (config.lastSnapshot?.profileId === profileId) keep.add(config.lastSnapshot.id);
      // Protect any recovery point referenced by a device card, whatever its age.
      const cardObjects = await this.listAll(config, DEVICES_FULL_PREFIX, client);
      for (const object of cardObjects) {
        const id = parseDeviceKeyId(object.key, OBJECT_PREFIX);
        if (!id) continue;
        const card = await readDeviceCard(client, object.key);
        if (card && card.id === id && card.profileId === profileId) keep.add(card.snapshotId);
      }
      const removed = snapshots.filter((snapshot) => !keep.has(snapshot.id));
      if (removed.length === 0) {
        await this.recordCharges();
        return [];
      }
      for (const snapshot of removed) await client.deleteObject(snapshotKey(OBJECT_PREFIX, profileId, snapshot.id));
      const usage = await this.currentPeriod(config);
      await this.save({
        ...config,
        usage: {
          ...usage,
          snapshotCount: Math.max(0, usage.snapshotCount - removed.length),
        },
      });
      await this.recordCharges();
      this.logger(logEvent('r2.pruned', `[r2] dropped ${removed.length} superseded recovery point(s)`, { count: removed.length }));
      return removed;
    });
  }

  /**
   * Make what the manager believes match what the bucket holds, and take back
   * the space nothing points at any more.
   *
   * Always assumes another device may be mid-upload: only unreferenced chunks
   * older than 24 hours (measured by storage's own `lastModified` clock) are
   * collected, and `sync/sweep.json` is written before the first deletion so
   * other devices rebuild their chunk ledger before trusting it.
   */
  public async reconcile(): Promise<R2ReconcileResult> {
    return await this.exclusive(async () => {
      const config = await this.requireUsable();
      const target = await this.storageTarget(config);
      const client = this.client(config);
      const objects = await this.listAll(config, OBJECT_PREFIX, client);
      const { blobs, snapshotKeys, metricsKeys, legacyObjectCount, legacyBytes } = summarizeObjects(objects);
      /*
       * A listing without the recovery point this machine wrote last is not
       * the whole bucket, whatever it says.
       */
      const remembered = config.lastSnapshot ? snapshotKey(OBJECT_PREFIX, config.lastSnapshot.profileId, config.lastSnapshot.id) : null;
      const lostRemembered = remembered !== null && !snapshotKeys.includes(remembered);
      const lostAll = snapshotKeys.length === 0 && config.usage.snapshotCount > 0;
      if (blobs.size > 0 && (lostRemembered || lostAll)) {
        throw new R2Error('r2_listing_incomplete', 'The bucket listing did not include the newest recovery point, so nothing was collected. The next sweep tries again.');
      }

      const snapshots: R2Snapshot[] = [];
      for (const key of snapshotKeys) {
        try {
          snapshots.push(await decodeSnapshot(await client.getObject(key)));
        } catch (error: unknown) {
          // One damaged index must not make every chunk look collectable.
          throw new R2Error('r2_unreadable_snapshot', `A recovery point could not be read, so nothing was collected: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
      }
      const wanted = referencedHashes(snapshots);
      /*
       * Keep chunks referenced by every metrics archive (each device's
       * `metrics/<deviceId>.json` and the legacy `metrics.json`).
       */
      for (const key of metricsKeys) {
        const archive = await readMetricsArchive(client, key);
        for (const chunk of archive?.chunks ?? []) wanted.add(chunk.hash);
      }

      // Measure "now" by storage's own clock (max lastModified in the listing),
      // falling back to local clock only when no object carries a timestamp.
      const storageNow = latestObjectTime(objects) ?? this.now().getTime();
      const collectBefore = storageNow - SWEEP_GRACE_MS;

      let collectedBlobs = 0;
      let collectedBytes = 0;
      const collected: string[] = [];
      let marked = false;
      for (const [hash, object] of blobs) {
        if (wanted.has(hash)) continue;
        const stored = object.lastModified ? Date.parse(object.lastModified) : Number.NaN;
        if (!Number.isFinite(stored) || stored > collectBefore) continue;
        if (!marked) {
          const markId = await writeSweepMark(client, SWEEP_KEY, this.now());
          await this.devicesStore.update(target, this.installId, (latest) => ({ ...latest, sweep: markId }));
          marked = true;
        }
        await client.deleteObject(object.key);
        collected.push(hash);
        collectedBlobs += 1;
        collectedBytes += object.sizeBytes;
      }
      for (const hash of collected) blobs.delete(hash);
      // A store that keeps chunks inside packs frees their space only here.
      // When storage is already full, rewriting a partially live pack may fail;
      // keep the space already freed from solo blobs and empty packs.
      const compacted = await client.compact?.().catch((error: unknown) => {
        if (isStorageFullError(error)) return undefined;
        throw error;
      });
      if (compacted && (compacted.removedPacks > 0 || compacted.rewrittenPacks > 0 || compacted.gatheredFiles > 0)) {
        this.logger(logEvent('r2.compacted', `[r2] tidied the packs: ${compacted.removedPacks} removed, ${compacted.rewrittenPacks} rewritten, ${compacted.gatheredFiles} small file(s) gathered`, { removed: compacted.removedPacks, rewritten: compacted.rewrittenPacks, gathered: compacted.gatheredFiles }));
      }
      await this.ledger.load();
      await this.ledger.reconcile(blobs.keys());

      const snapshotBytesTotal = objects.filter((object) => object.key.startsWith(SNAPSHOT_PREFIX)).reduce((sum, object) => sum + object.sizeBytes, 0);
      const blobBytesTotal = [...blobs.values()].reduce((sum, object) => sum + object.sizeBytes, 0);
      const previous = await this.currentPeriod(config);
      const usage: StoredUsage = {
        ...previous,
        storageBytes: blobBytesTotal + snapshotBytesTotal + legacyBytes,
        blobCount: blobs.size,
        snapshotCount: snapshots.length,
        legacyObjectCount,
        legacyBytes,
        lastReconciledAt: this.now().toISOString(),
      };
      await this.save({ ...(await this.load()), ledgerTarget: target, usage });
      await this.recordCharges();
      // The sweep is the most expensive thing the manager does to a bucket -
      // one listing per thousand objects - so what it spent is worth writing
      // down rather than waiting for the next upload to carry it.
      await this.syncUsageRecord({ force: true });
      this.logger(logEvent('r2.reconciled', `[r2] ${blobs.size} stored chunk(s), ${formatBytes(usage.storageBytes)}; collected ${collectedBlobs}`, { chunks: blobs.size, size: formatBytes(usage.storageBytes), collected: collectedBlobs }));
      return { blobCount: blobs.size, collectedBlobs, collectedBytes, usage: toPublicUsage((await this.load()).usage) };
    });
  }

  /**
   * Remove the whole-ZIP archives the previous scheme uploaded.
   *
   * Never automatic. They are the operator's backups, taken under a design that
   * no longer runs, and deciding they are worthless is not this manager's call
   * to make on its own.
   */
  public async deleteLegacyObjects(): Promise<{ removed: number; bytes: number }> {
    return await this.exclusive(async () => {
      const config = await this.requireUsable();
      const client = this.client(config);
      const objects = await this.listAll(config, OBJECT_PREFIX, client);
      const legacy = objects.filter((object) => isLegacyObjectKey(object.key));
      let bytes = 0;
      for (const object of legacy) {
        await client.deleteObject(object.key);
        bytes += object.sizeBytes;
      }
      const usage = await this.currentPeriod(config);
      await this.save({
        ...config,
        usage: {
          ...usage,
          storageBytes: Math.max(0, usage.storageBytes - bytes),
          legacyObjectCount: 0,
          legacyBytes: 0,
        },
      });
      await this.recordCharges();
      this.logger(logEvent('r2.legacyRemoved', `[r2] removed ${legacy.length} archive(s) in the old whole-file format, ${formatBytes(bytes)}`, { count: legacy.length, size: formatBytes(bytes) }));
      return { removed: legacy.length, bytes };
    });
  }

  /**
   * Remove every backup from the connected Google Drive, for "delete the
   * backups too" when disconnecting.
   *
   * What this machine believes is stored goes with them: the ledger would
   * otherwise tell the next backup to the same account that chunks are there
   * which no longer are, and it would write recovery points with holes in.
   */
  public async deleteDriveBackups(): Promise<{ readonly files: number; readonly bytes: number }> {
    return await this.exclusive(async () => {
      if (!this.google) throw new R2Error('google_not_available', 'This manager has no Google sign-in configured');
      const removed = await this.google.deleteBackups();
      const config = await this.load();
      if (config.mode === 'google') {
        await this.ledger.load();
        await this.ledger.reconcile([]);
        await this.devicesStore.update(null, this.installId, (latest) => ({
          ...latest,
          nonce: null,
          pendingNonce: null,
          ownLastModified: null,
          ownEtag: null,
          cardSnapshotId: null,
          checkedAt: null,
          others: {},
          putOff: {},
          sweep: null,
          legacyLineMarked: false,
        }));
        await this.save({
          ...config,
          ledgerTarget: null,
          lastUploadAt: null,
          lastColdUploadAt: null,
          lastFingerprint: null,
          lastSnapshot: null,
          usage: { ...config.usage, storageBytes: 0, blobCount: 0, snapshotCount: 0, legacyObjectCount: 0, legacyBytes: 0, lastReconciledAt: null },
        });
      }
      this.logger(logEvent('r2.driveBackupsDeleted', `[r2] removed the backups from Google Drive: ${removed.files} file(s), ${formatBytes(removed.bytes)}`, { files: removed.files, size: formatBytes(removed.bytes) }));
      return removed;
    });
  }

  public async deleteObject(key: string): Promise<void> {
    if (!key.startsWith(OBJECT_PREFIX) || key.includes('..')) throw new R2Error('invalid_object_key', 'The R2 object key is invalid');
    const config = await this.load();
    await this.client(config).deleteObject(key);
    await this.recordCharges();
  }

  /**
   * What Cloudflare's analytics say the signed-in bucket and its account used
   * this month, with warnings for anything close to a limit.
   *
   * Asked for at most every fifteen minutes unless `refresh` says otherwise: the
   * analytics API has a limit of its own, and the figures lag anyway. A query
   * that fails still returns the last figures, with the error beside them.
   */
  public async cloudflareUsage(options: { readonly refresh?: boolean } = {}): Promise<R2UsageResponse> {
    const config = await this.load();
    if (config.mode !== 'cloudflare' || !this.cloudflare) return { usage: null, unavailable: 'keys_mode', error: null };
    const status = await this.cloudflare.status();
    if (status.state !== 'connected') return { usage: null, unavailable: 'not_connected', error: null };
    if (!status.analyticsGranted) return { usage: null, unavailable: 'analytics_not_granted', error: null };
    const cached = this.cloudUsage;
    if (cached && !options.refresh && this.now().getTime() - cached.at < CLOUD_USAGE_TTL_MS) return { usage: cached.usage, unavailable: null, error: null };
    try {
      const target = await this.cloudflare.target();
      if (!target) return { usage: null, unavailable: 'not_connected', error: null };
      const now = this.now();
      // Analytics name a bucket bound to a jurisdiction with the jurisdiction in front.
      const bucketName = target.jurisdiction === 'default' ? target.bucket : `${target.jurisdiction}_${target.bucket}`;
      const report = await readR2Usage(this.cloudflare.cloudflareApi(), target.account.id, bucketName, now);
      const usage: R2CloudflareUsage = { ...report, fetchedAt: now.toISOString(), freeTier: { ...R2_FREE_TIER }, warnings: usageWarnings(report, config) };
      this.cloudUsage = { at: now.getTime(), usage };
      return { usage, unavailable: null, error: null };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'The usage figures could not be read';
      return { usage: cached?.usage ?? null, unavailable: cached ? null : 'query_failed', error: message };
    }
  }

  /** Cloudflare's figures if they are recent enough to hold a ceiling against, fetched if not. */
  private async recentCloudUsage(): Promise<R2CloudflareUsage | null> {
    const cached = this.cloudUsage;
    if (cached && this.now().getTime() - cached.at < CLOUD_USAGE_GUARD_MAX_AGE_MS) return cached.usage;
    // A backup never waits on, or fails because of, the analytics being down.
    const fetched = await this.cloudflareUsage().catch(() => null);
    return fetched?.usage && this.now().getTime() - Date.parse(fetched.usage.fetchedAt) < CLOUD_USAGE_GUARD_MAX_AGE_MS ? fetched.usage : null;
  }

  /**
   * Write down that the manager put a recovery point back by itself.
   *
   * Said once, on the card, because it happened while nobody was watching and
   * the reader would otherwise have to work out from the chat history whether
   * their data came back.
   */
  public async recordRecovery(recovery: { readonly createdAt: string; readonly fileCount: number; readonly sizeBytes?: number }): Promise<void> {
    const config = await this.load();
    await this.save({ ...config, lastRecovery: { at: this.now().toISOString(), createdAt: recovery.createdAt, fileCount: recovery.fileCount, ...(recovery.sizeBytes === undefined ? {} : { sizeBytes: recovery.sizeBytes }) } });
  }

  public async markFingerprint(fingerprint: string): Promise<void> {
    const config = await this.load();
    await this.save({ ...config, lastFingerprint: fingerprint });
  }

  /** Upload every chunk of one file the bucket is missing, or report the file is gone. */
  /**
   * Send the chunks of one file that the bucket does not hold yet.
   *
   * The file is read a second time here, after it was hashed, and it may have
   * been rewritten in between. Every chunk is hashed again as it is read: a
   * chunk is stored under the hash of what it holds, and one holding the new
   * version under the old version's hash is a damaged file in every recovery
   * point that names it - and, being in the ledger, it is never sent again.
   * `changed` asks the caller to hash the file afresh; `gone`, that it was
   * removed.
   */
  private async uploadChunks(client: ObjectStore, entry: PlannedFile): Promise<{ hashes: string[]; bytes: number } | 'gone' | 'changed' | 'unreadable'> {
    const opened = await openForRead(entry.source.path);
    if (opened === 'gone' || opened === 'unreadable') return opened;
    const handle = opened;
    try {
      const hashes: string[] = [];
      let bytes = 0;
      const compress = shouldCompress(entry.source.file.name);
      for (const chunk of entry.chunks) {
        const read = await readChunk(handle, chunk);
        if (read === 'gone' || read === 'unreadable') return read;
        if (read.bytesRead !== chunk.length || sha256(read.raw) !== chunk.hash) return 'changed';
        const body = await encodeBlob(read.raw, compress);
        await client.putObject(blobKey(OBJECT_PREFIX, chunk.hash), body, 'application/octet-stream');
        hashes.push(chunk.hash);
        bytes += body.byteLength;
      }
      return { hashes, bytes };
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  private async listAll(config: StoredR2Config, prefix: string, client?: ObjectStore): Promise<ObjectRecord[]> {
    const target = client ?? this.client(config);
    const objects: ObjectRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = await target.listObjects(prefix, LIST_PAGE_KEYS, cursor);
      objects.push(...page.objects);
      cursor = page.cursor;
    } while (cursor);
    return objects;
  }

  /**
   * Ensure this device's chunk ledger reflects any sweep another device ran.
   *
   * Returns the current sweep mark and whether the ledger was rebuilt.
   */
  private async trustLedger(config: StoredR2Config, target: string, client: ObjectStore): Promise<{ readonly mark: string | null; readonly rebuilt: boolean }> {
    const state = await this.devicesStore.forTarget(target, this.installId);
    const mark = await readSweepMark(client, SWEEP_KEY);
    if (mark === state.sweep) return { mark, rebuilt: false };
    const found = summarizeObjects(await this.listAll(config, BLOB_PREFIX, client));
    await this.ledger.load();
    await this.ledger.reconcile(found.blobs.keys());
    await this.devicesStore.update(target, this.installId, (latest) => ({ ...latest, sweep: mark }));
    this.logger(logEvent('sync.ledgerRebuilt', `[sync] another device tidied storage, so the list of stored chunks was read again: ${found.blobs.size}`, { chunks: found.blobs.size }));
    return { mark, rebuilt: true };
  }

  /**
   * Another device swept while this upload was running: re-list blobs, verify
   * every chunk about to be named in the snapshot, and re-upload any that went.
   */
  private async repairAfterSweep(
    config: StoredR2Config,
    target: string,
    client: ObjectStore,
    files: HashedFile[],
    sources: readonly SyncSource[],
    markNow: string | null,
    signal?: AbortSignal,
  ): Promise<{ readonly files: HashedFile[]; readonly uploadedChunks: number; readonly uploadedBytes: number }> {
    const found = summarizeObjects(await this.listAll(config, BLOB_PREFIX, client));
    await this.ledger.load();
    await this.ledger.reconcile(found.blobs.keys());
    await this.devicesStore.update(target, this.installId, (latest) => ({ ...latest, sweep: markNow }));
    this.logger(logEvent('sync.ledgerRebuilt', `[sync] another device tidied storage, so the list of stored chunks was read again: ${found.blobs.size}`, { chunks: found.blobs.size }));

    const sourceByName = new Map(sources.map((source) => [source.file.name, source]));
    const claimed = new Set<string>();
    const missingEntries: PlannedFile[] = [];
    for (const file of files) {
      const missingChunks = file.chunks.filter((chunk) => {
        if (found.blobs.has(chunk.hash) || claimed.has(chunk.hash)) return false;
        claimed.add(chunk.hash);
        return true;
      });
      if (missingChunks.length === 0) continue;
      const source = sourceByName.get(file.name);
      if (!source) {
        throw new R2Error('r2_sweep_missing_chunk', 'Another device swept storage while this backup was running, so a full check is needed before saving.');
      }
      missingEntries.push({ source, chunks: missingChunks });
    }
    if (missingEntries.length === 0) return { files, uploadedChunks: 0, uploadedBytes: 0 };

    let uploadedChunks = 0;
    let uploadedBytes = 0;
    const uploadedHashes: string[] = [];
    const rehashed = new Map<string, HashedFile>();
    const dropped = new Set<string>();
    await runPooled(missingEntries, this.transferConcurrency(config), async (entry) => {
      throwIfStopped(signal);
      let current: PlannedFile = entry;
      let sent = await this.uploadChunks(client, current);
      for (let attempt = 0; sent === 'changed' && attempt < CHANGED_FILE_RETRIES; attempt += 1) {
        throwIfStopped(signal);
        const refreshed = await hashFile(entry.source.file.name, entry.source.path);
        if (!refreshed) { sent = 'gone'; break; }
        rehashed.set(refreshed.name, refreshed);
        current = { source: { file: refreshed, path: entry.source.path }, chunks: refreshed.chunks.filter((chunk) => !this.ledger.has(chunk.hash) && !uploadedHashes.includes(chunk.hash)) };
        sent = await this.uploadChunks(client, current);
      }
      if (sent === 'gone' || sent === 'changed' || sent === 'unreadable') {
        dropped.add(entry.source.file.name);
        rehashed.delete(entry.source.file.name);
      } else {
        uploadedChunks += sent.hashes.length;
        uploadedBytes += sent.bytes;
        uploadedHashes.push(...sent.hashes);
      }
    });
    await client.flush?.();
    await this.ledger.add(uploadedHashes);
    const updatedFiles = files
      .filter((file) => !dropped.has(file.name))
      .map((file) => rehashed.get(file.name) ?? file);
    return { files: updatedFiles, uploadedChunks, uploadedBytes };
  }

  /** Write `sync/line.json` once per storage target so 1.3.0-1.3.6 managers stand down. */
  private async markLegacyLine(client: ObjectStore, target: string, profileId: string): Promise<void> {
    const state = await this.devicesStore.forTarget(target, this.installId);
    if (state.legacyLineMarked) return;
    try {
      await ensureLegacyLine(client, LEGACY_LINE_KEY, profileId, this.installationLabel(), this.now());
      await this.devicesStore.update(target, this.installId, (latest) => ({ ...latest, legacyLineMarked: true }));
    } catch {
      // Best effort: retried on the next write.
    }
  }

  /**
   * Publish this device's card after its recovery point is in storage.
   *
   * Failure is logged and swallowed so the backup still succeeds; the caller
   * leaves `lastFingerprint` unset so the next run tries again.
   */
  private async publishDeviceCard(
    client: ObjectStore,
    target: string,
    info: {
      readonly profileId: string;
      readonly snapshotId: string;
      readonly sillyTavernVersion: string | null;
      readonly fileCount: number;
      readonly contents: BackupContents;
      readonly contentKey: string;
      readonly keptUnheld: readonly HashedFile[];
      readonly createdAt: string;
    },
  ): Promise<boolean> {
    try {
      const before = await this.devicesStore.forTarget(target, this.installId);
      const startedDeviceId = before.deviceId;
      const startedNonce = before.nonce;
      const startedPendingNonce = before.pendingNonce;

      // Check our card on storage before writing to detect a cloned data directory.
      const existing = await readDeviceCard(client, deviceCardKey(OBJECT_PREFIX, startedDeviceId));

      let cardDeviceId = startedDeviceId;
      let cardEdits: Record<string, number> = {};
      const nextNonce = generateNonce();
      let rotated = false;

      // Atomically compute next edits and persist pendingNonce BEFORE PUT.
      await this.devicesStore.update(target, this.installId, (latest) => {
        let deviceId = latest.deviceId;
        let baseEdits = latest.edits;
        let effectiveContentKey = latest.contentKey;
        let nextNonces = latest.nonces;
        const nextOthers: Record<string, CachedDevice> = { ...latest.others };

        if (existing && existing.id === startedDeviceId && latest.deviceId === startedDeviceId) {
          if (isOwnNonce(latest, existing.nonce)) {
            if (latest.pendingNonce === existing.nonce) {
              baseEdits = mergeEdits(baseEdits, existing.edits);
              if (existing.contentKey) effectiveContentKey = existing.contentKey;
            }
          } else if (latest.nonce === startedNonce && latest.pendingNonce === startedPendingNonce) {
            // Another machine holds this deviceId; pick a new one and keep old edits.
            const avoid = new Set<string>([deviceId, ...Object.keys(nextOthers)]);
            const oldId = deviceId;
            deviceId = generateDeviceId(avoid);
            nextOthers[oldId] = { lastModified: null, etag: null, card: existing };
            nextNonces = [];
            rotated = true;
          }
        }

        // If another known device already has identical content, merge its edits.
        for (const entry of Object.values(nextOthers)) {
          if (info.contentKey && entry.card.contentKey && info.contentKey === entry.card.contentKey) {
            baseEdits = mergeEdits(baseEdits, entry.card.edits);
          }
        }

        const contentChanged = effectiveContentKey !== info.contentKey;
        const nextEdits: Record<string, number> = { ...baseEdits };
        // A new device whose SillyTavern was only just opened holds stock files and
        // no chat: nothing of its own that another device's data would replace.
        const nothingYet = info.contents.chats === 0 && Object.keys(latest.edits).length === 0;
        if (contentChanged && !nothingYet) {
          nextEdits[deviceId] = (nextEdits[deviceId] ?? 0) + 1;
        } else if (rotated && nextEdits[deviceId] === undefined) {
          nextEdits[deviceId] = 0;
        }

        cardDeviceId = deviceId;
        cardEdits = nextEdits;

        return {
          ...latest,
          deviceId,
          others: nextOthers,
          nonce: rotated ? null : latest.nonce,
          pendingNonce: nextNonce,
          nonces: rememberNonce(nextNonces, nextNonce),
          ownLastModified: rotated ? null : latest.ownLastModified,
          ownEtag: rotated ? null : latest.ownEtag,
          cardSnapshotId: rotated ? null : latest.cardSnapshotId,
          unheld: info.keptUnheld,
        };
      });

      if (rotated) {
        this.logger(logEvent('r2.deviceIdRotated', '[r2] another device is using the same device ID on this storage, so this device took a new ID'));
      }

      const card: DeviceCard = {
        schemaVersion: 1,
        id: cardDeviceId,
        label: this.installationLabel(),
        at: info.createdAt,
        profileId: info.profileId,
        snapshotId: info.snapshotId,
        sillyTavernVersion: info.sillyTavernVersion,
        fileCount: info.fileCount,
        contents: info.contents,
        contentKey: info.contentKey,
        edits: cardEdits,
        nonce: nextNonce,
      };
      await writeDeviceCard(client, deviceCardKey(OBJECT_PREFIX, cardDeviceId), card);

      await this.devicesStore.update(target, this.installId, (latest) => ({
        ...latest,
        edits: mergeEdits(latest.edits, cardEdits),
        contentKey: info.contentKey,
        nonce: nextNonce,
        pendingNonce: latest.pendingNonce === nextNonce ? null : latest.pendingNonce,
        nonces: rememberNonce(latest.nonces, nextNonce),
        ownLastModified: null,
        ownEtag: null,
        cardSnapshotId: info.snapshotId,
        unheld: info.keptUnheld,
      }));
      return true;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger(logEvent('r2.deviceCardSkipped', `[r2] the device card could not be updated in storage; the backup succeeded and the card will be written next time: ${reason}`, { reason }));
      return false;
    }
  }

  /**
   * The other devices on this storage and how their data stands against this
   * one's. Read from memory; storage is asked first when what is known is
   * older than `atMostEvery` milliseconds (absent: never asked). Null when no
   * storage is connected. Never throws: storage that cannot be reached leaves
   * what was last known.
   */
  public async devices(options: { readonly atMostEvery?: number } = {}): Promise<DevicesStatus | null> {
    const config = await this.load();
    if (!config.enabled || !await this.isConnected(config)) return null;
    let target: string;
    try {
      target = await this.storageTarget(config);
    } catch {
      return null;
    }
    let state = await this.devicesStore.forTarget(target, this.installId);
    if (options.atMostEvery !== undefined) {
      const age = state.checkedAt === null ? Number.POSITIVE_INFINITY : this.now().getTime() - Date.parse(state.checkedAt);
      if (!Number.isFinite(age) || age >= options.atMostEvery) {
        if (!this.devicesRefresh) {
          this.devicesRefresh = this.refreshDevices(config, target).finally(() => { this.devicesRefresh = null; });
        }
        await this.devicesRefresh;
        state = await this.devicesStore.forTarget(target, this.installId);
      }
    }
    return this.buildDevicesStatus(state);
  }

  private async refreshDevices(config: StoredR2Config, target: string): Promise<void> {
    try {
      const before = await this.devicesStore.forTarget(target, this.installId);
      const startedDeviceId = before.deviceId;
      const startedNonce = before.nonce;
      const startedPendingNonce = before.pendingNonce;
      const startedOwnVersion = { lastModified: before.ownLastModified, etag: before.ownEtag };

      const client = this.client(config);
      const listed = await this.listAll(config, DEVICES_FULL_PREFIX, client);
      const byId = new Map<string, ObjectRecord>();
      for (const object of listed) {
        const id = parseDeviceKeyId(object.key, OBJECT_PREFIX);
        if (id) byId.set(id, object);
      }

      // Inspect our own card over the network if its lastModified or etag moved.
      const ownObject = byId.get(startedDeviceId) ?? null;
      let ownCard: DeviceCard | null = null;
      if (ownObject && !sameObjectVersion(startedOwnVersion, ownObject)) {
        const read = await readDeviceCard(client, ownObject.key).catch(() => null);
        if (read && read.id === startedDeviceId) ownCard = read;
      }

      // Read every other card whose lastModified or etag moved since last cached.
      const fetchedOthers = new Map<string, CachedDevice>();
      for (const [id, object] of byId) {
        if (id === startedDeviceId) continue;
        const cached = before.others[id];
        if (cached && sameObjectVersion(cached, object)) continue;
        const card = await readDeviceCard(client, object.key).catch(() => null);
        if (!card || card.id !== id) continue;
        fetchedOthers.set(id, { lastModified: object.lastModified, etag: object.etag, card });
      }

      let rotated = false;
      const checkedAt = this.now().toISOString();
      // Merge only our refresh results into the LATEST state so concurrent
      // publishDeviceCard / tookDevice / putOffDevice / trustLedger writes survive.
      await this.devicesStore.update(target, this.installId, (latest) => {
        if (latest.target !== target) return latest;

        let deviceId = latest.deviceId;
        let edits: EditCounts = latest.edits;
        let contentKey = latest.contentKey;
        let nonce = latest.nonce;
        let pendingNonce = latest.pendingNonce;
        let nonces = latest.nonces;
        let ownLastModified = latest.ownLastModified;
        let ownEtag = latest.ownEtag;
        let cardSnapshotId = latest.cardSnapshotId;
        const nextOthers: Record<string, CachedDevice> = {};

        const localUnchanged = latest.deviceId === startedDeviceId
          && latest.nonce === startedNonce
          && latest.pendingNonce === startedPendingNonce;

        if (ownObject && ownCard) {
          if (latest.deviceId === startedDeviceId) {
            if (isOwnNonce(latest, ownCard.nonce)) {
              if (latest.pendingNonce === ownCard.nonce) {
                nonce = ownCard.nonce;
                pendingNonce = null;
                nonces = rememberNonce(nonces, ownCard.nonce);
                edits = mergeEdits(edits, ownCard.edits);
                if (ownCard.contentKey) contentKey = ownCard.contentKey;
                cardSnapshotId = ownCard.snapshotId;
              }
              if (localUnchanged) {
                ownLastModified = ownObject.lastModified;
                ownEtag = ownObject.etag;
              }
            } else if (localUnchanged) {
              // Only conclude duplicate deviceId when our local nonce/pendingNonce did not change in flight.
              const avoid = new Set<string>([deviceId, ...byId.keys(), ...Object.keys(latest.others)]);
              const oldId = deviceId;
              deviceId = generateDeviceId(avoid);
              const nextEdits: Record<string, number> = { ...edits };
              if (nextEdits[deviceId] === undefined) nextEdits[deviceId] = 0;
              edits = nextEdits;
              nonce = null;
              pendingNonce = null;
              nonces = [];
              ownLastModified = null;
              ownEtag = null;
              cardSnapshotId = null;
              nextOthers[oldId] = { lastModified: ownObject.lastModified, etag: ownObject.etag, card: ownCard };
              rotated = true;
            }
          } else {
            // Concurrent publishDeviceCard already rotated away from startedDeviceId.
            nextOthers[startedDeviceId] = { lastModified: ownObject.lastModified, etag: ownObject.etag, card: ownCard };
          }
        }

        for (const [id, object] of byId) {
          if (id === deviceId || nextOthers[id]) continue;
          const fresh = fetchedOthers.get(id);
          if (fresh) {
            nextOthers[id] = fresh;
            continue;
          }
          const kept = latest.others[id] ?? before.others[id];
          // A card that could not be read just now keeps its last known version; the next look reads it again.
          if (kept) nextOthers[id] = kept;
        }

        // Matching contentKey means identical data: merge edits to component-wise max.
        for (const entry of Object.values(nextOthers)) {
          if (contentKey && entry.card.contentKey && contentKey === entry.card.contentKey) {
            const merged = mergeEdits(edits, entry.card.edits);
            if (!sameEdits(edits, merged)) edits = merged;
          }
        }

        return {
          ...latest,
          deviceId,
          edits,
          contentKey,
          nonce,
          pendingNonce,
          nonces,
          ownLastModified,
          ownEtag,
          cardSnapshotId,
          others: nextOthers,
          checkedAt,
        };
      });

      if (rotated) {
        this.logger(logEvent('r2.deviceIdRotated', '[r2] another device is using the same device ID on this storage, so this device took a new ID'));
      }
    } catch {
      // Never throws: leave what was last known in place.
    } finally {
      await this.recordCharges().catch(() => undefined);
    }
  }

  private buildDevicesStatus(state: {
    readonly deviceId: string;
    readonly edits: EditCounts;
    readonly contentKey: string | null;
    readonly checkedAt: string | null;
    readonly others: Readonly<Record<string, CachedDevice>>;
    readonly putOff: Readonly<Record<string, EditCounts>>;
  }): DevicesStatus {
    const mine = { edits: state.edits, contentKey: state.contentKey };
    const entries = Object.values(state.others)
      .filter((entry) => entry.card.id !== state.deviceId)
      .map((entry) => {
        const relation = relationOf(mine, { edits: entry.card.edits, contentKey: entry.card.contentKey });
        return { card: entry.card, device: toOtherDevice(entry.card, relation) };
      })
      .sort((left, right) => compareTimestampsDesc(left.card.at, right.card.at) || left.card.id.localeCompare(right.card.id));

    const aheadEntry = entries.find(({ card, device }, index) => {
      // Newest first: an older card under the same name is what that machine was
      // before the app was installed on it again, and not one more machine to ask about.
      if (entries.findIndex((entry) => entry.device.label === device.label) !== index) return false;
      if (device.relation !== 'newer' && device.relation !== 'both') return false;
      const dismissed = state.putOff[device.id];
      if (dismissed && editsAtOrBelow(card.edits, dismissed)) return false;
      return true;
    });

    return {
      thisDevice: { id: state.deviceId, label: this.installationLabel() },
      others: entries.map((entry) => entry.device),
      ahead: aheadEntry?.device ?? null,
      checkedAt: state.checkedAt,
    };
  }

  /** The newest data of another device, read from storage now. Throws `device_unknown`. */
  public async readDevice(id: string): Promise<{ readonly device: OtherDevice; readonly snapshot: R2Snapshot }> {
    if (!isValidDeviceId(id)) throw new R2Error('device_unknown', 'That device is not on this storage');
    const config = await this.requireUsable();
    const target = await this.storageTarget(config);
    const client = this.client(config);
    try {
      const card = await readDeviceCard(client, deviceCardKey(OBJECT_PREFIX, id));
      if (!card || card.id !== id) throw new R2Error('device_unknown', 'That device is not on this storage');
      const snapshot = await decodeSnapshot(await client.getObject(snapshotKey(OBJECT_PREFIX, card.profileId, card.snapshotId)));
      this.readCards.set(`${card.id}:${card.snapshotId}`, card);
      const state = await this.devicesStore.update(target, this.installId, (latest) => {
        if (card.id === latest.deviceId) return latest;
        const previous = latest.others[card.id];
        return {
          ...latest,
          others: { ...latest.others, [card.id]: { lastModified: previous?.lastModified ?? null, etag: previous?.etag ?? null, card } },
        };
      });
      const relation = relationOf({ edits: state.edits, contentKey: state.contentKey }, { edits: card.edits, contentKey: card.contentKey });
      return { device: toOtherDevice(card, relation), snapshot };
    } finally {
      await this.recordCharges().catch(() => undefined);
    }
  }

  /** What somebody chose in the files of a recovery point that SillyTavern also rewrites by itself. */
  private async settingsOf(files: readonly HashedFile[], sources: readonly { readonly file: HashedFile; readonly path: string }[] = []): Promise<string | null> {
    const settings = settingsDigest(await this.wholeFile('settings.json', files, sources));
    const folders = pictureFoldersDigest(await this.wholeFile('image-metadata.json', files, sources));
    return folders === null ? settings : `${settings ?? ''}+${folders}`;
  }

  /** One file of a recovery point, from the disk where it is still the same file. */
  private async wholeFile(name: string, files: readonly HashedFile[], sources: readonly { readonly file: HashedFile; readonly path: string }[]): Promise<Buffer | null> {
    const file = files.find((entry) => entry.name === name);
    if (!file) return null;
    const path = sources.find((source) => source.file.name === file.name)?.path;
    const here = path ? await readFile(path).catch(() => null) : null;
    const same = here?.length === file.sizeBytes && file.chunks.every((chunk) => sha256(here.subarray(chunk.offset, chunk.offset + chunk.length)) === chunk.hash);
    if (same) return here;
    const stored = await Promise.all(file.chunks.map((chunk) => this.readBlob(chunk.hash, file.name))).catch(() => null);
    return stored ? Buffer.concat(stored) : null;
  }

  /** Wait for whatever is being sent or read, so nothing lands after an erase. */
  public async settle(): Promise<void> {
    await Promise.all([this.busy, this.writeQueue.catch(() => undefined)]);
  }

  /**
   * Hold nothing of the store this machine was connected to.
   *
   * Everything is read once and kept, so erasing the files alone left the
   * running manager signed in: it wrote its settings back to the account and
   * brought the erased data home again.
   */
  public async forget(): Promise<void> {
    await Promise.all([this.busy, this.devicesRefresh?.catch(() => undefined), this.writeQueue.catch(() => undefined)]);
    this.configState = null;
    this.legacyLocalInterval = null;
    this.cloudUsage = null;
    this.charges = { write: 0, read: 0 };
    this.settingsSent = null;
    this.settingsSentAt = 0;
    this.transfer = null;
    this.readCards.clear();
    await Promise.all([this.ledger.drop(), this.devicesStore.forget(), this.google?.forget(), this.cloudflare?.forget()]);
  }

  /**
   * Record that this device took another one's data in, once it is in place.
   * `unheld` names the files this device's file system cannot hold: they stay
   * in every recovery point this device sends until it holds them.
   */
  public async tookDevice(device: OtherDevice, snapshot: R2Snapshot, unheld: readonly string[] = [], keptAt: string | null = null): Promise<void> {
    const config = await this.load();
    let target: string | null = null;
    try { target = await this.storageTarget(config); } catch { target = null; }
    const settings = await this.settingsOf(snapshot.files);
    const unheldSet = new Set(unheld);
    const nextUnheld = unheldSet.size === 0 ? [] : snapshot.files.filter((file) => unheldSet.has(file.name));
    await this.devicesStore.update(target, this.installId, (latest) => {
      const theirCard = this.readCards.get(`${device.id}:${snapshot.id}`) ?? latest.others[device.id]?.card ?? null;
      const nextContentKey = theirCard?.snapshotId === snapshot.id ? theirCard.contentKey : contentKeyOf(snapshot.files, settings);
      let nextEdits = theirCard ? mergeEdits(latest.edits, theirCard.edits) : latest.edits;
      // A third device holding this same data has nothing newer to offer either.
      for (const { card } of Object.values(latest.others)) if (card.contentKey === nextContentKey) nextEdits = mergeEdits(nextEdits, card.edits);
      const nextPutOff = { ...latest.putOff };
      delete nextPutOff[device.id];
      return {
        ...latest,
        edits: nextEdits,
        contentKey: nextContentKey,
        unheld: nextUnheld,
        putOff: nextPutOff,
        aside: keptAt === null ? null : { keptAt, edits: latest.edits, contentKey: latest.contentKey, unheld: latest.unheld },
      };
    });
    if (config.lastFingerprint !== null) {
      await this.save({ ...config, lastFingerprint: null });
    }
  }

  /**
   * The data put aside has changed places with the data in use: an undo, or its opposite.
   *
   * What each of them stood for changes places with it. Otherwise a machine that
   * took another's chats and then undid it would still claim to hold them, and
   * the other one would be offered data without them as something newer.
   */
  public async swappedAside(before: string, after: string): Promise<void> {
    const config = await this.load();
    const target = await this.storageTarget(config).catch(() => null);
    let swapped = false;
    await this.devicesStore.update(target, this.installId, (latest) => {
      const aside = latest.aside;
      if (!aside || aside.keptAt !== before) return latest;
      swapped = true;
      const id = latest.deviceId;
      const edits: Record<string, number> = { ...aside.edits };
      const own = Math.max(latest.edits[id] ?? 0, aside.edits[id] ?? 0);
      // Going back is a change of its own, so it never shares a number with what was sent in between.
      if (own > 0) edits[id] = own + 1;
      // The reader has just said no to these; they are offered again once they have something more.
      const putOff = { ...latest.putOff };
      for (const [other, { card }] of Object.entries(latest.others)) if (editsAtOrBelow(card.edits, latest.edits)) putOff[other] = { ...card.edits };
      return {
        ...latest,
        edits,
        contentKey: aside.contentKey,
        unheld: aside.unheld,
        putOff,
        aside: { keptAt: after, edits: latest.edits, contentKey: latest.contentKey, unheld: latest.unheld },
      };
    });
    if (swapped && config.lastFingerprint !== null) await this.save({ ...config, lastFingerprint: null });
  }

  /** Stop offering a device until it sends something newer than it has now. */
  public async putOffDevice(id: string): Promise<void> {
    const config = await this.load();
    let target: string | null = null;
    try { target = await this.storageTarget(config); } catch { target = null; }
    await this.devicesStore.update(target, this.installId, (latest) => {
      const cached = latest.others[id];
      if (!cached) return latest;
      return {
        ...latest,
        putOff: { ...latest.putOff, [id]: { ...cached.card.edits } },
      };
    });
  }

  /** Take this device's card away, for one that is being disconnected. True when no other device is left. Best effort. */
  public async forgetThisDevice(): Promise<boolean> {
    const config = await this.load();
    let target: string;
    try {
      target = await this.storageTarget(config);
    } catch {
      return true;
    }
    const state = await this.devicesStore.forTarget(target, this.installId);
    const client = this.client(config);
    let othersLeft = false;
    try {
      // Remove only the device card; settings/<id>.json stays for reinstalls.
      await client.deleteObject(deviceCardKey(OBJECT_PREFIX, state.deviceId)).catch(() => undefined);
      try {
        const listed = await this.listAll(config, DEVICES_FULL_PREFIX, client);
        othersLeft = listed.some((object) => {
          const id = parseDeviceKeyId(object.key, OBJECT_PREFIX);
          return id !== null && id !== state.deviceId;
        });
      } catch {
        othersLeft = Object.keys(state.others).some((id) => id !== state.deviceId);
      }
      await this.devicesStore.update(target, this.installId, (latest) => ({
        ...latest,
        nonce: null,
        pendingNonce: null,
        ownLastModified: null,
        ownEtag: null,
        cardSnapshotId: null,
      }));
    } finally {
      await this.recordCharges().catch(() => undefined);
    }
    return !othersLeft;
  }

  /** What this device is called where the others read about it. */
  public deviceLabel(): string {
    return this.installationLabel();
  }

  /**
   * Whether this machine has anything of its own in this bucket yet.
   *
   * What makes the question above worth asking at all: a machine that has
   * uploaded here has already settled with this bucket, and everything after
   * that is ordinary backing up.
   */
  public async neverUploaded(): Promise<boolean> {
    return await this.lastUploadHere(await this.load()) === null;
  }

  /**
   * When the storage in use now last got a backup.
   *
   * The recorded time belongs to the storage it was sent to. Just after another
   * account is connected it still speaks of the old one, and showing it would
   * say the data is safe in a place that has none of it yet.
   */
  private async lastUploadHere(config: StoredR2Config): Promise<string | null> {
    if (config.lastUploadAt === null || config.ledgerTarget === null) return config.lastUploadAt;
    // Signed out, there is nothing to compare with, and the time still holds.
    const target = await this.storageTarget(config).catch(() => null);
    return target === null || target === canonicalTarget(config.ledgerTarget) ? config.lastUploadAt : null;
  }

  /** The offer the reader has answered, as the record's `writtenAt`. */
  public async answeredSettingsOffer(): Promise<string | null> {
    return (await this.load()).settingsOfferAnswered;
  }

  /**
   * Remember that the reader has answered the setup this bucket was offering.
   *
   * Either answer counts. Restoring it makes this machine the machine the
   * record describes; waving it away means they want this machine as it is.
   * Both of them end the wait, and the wait is what stops a machine that has
   * just connected from uploading over a library it has not looked at yet.
   */
  public async answerSettingsOffer(writtenAt: string): Promise<void> {
    const config = await this.load();
    if (config.settingsOfferAnswered === writtenAt) return;
    await this.save({ ...config, settingsOfferAnswered: writtenAt });
  }

  private async isConnected(config: StoredR2Config): Promise<boolean> {
    if (config.mode === 'google') return (await this.google?.status())?.state === 'connected';
    if (config.mode === 'cloudflare') return (await this.cloudflare?.status())?.state === 'connected';
    return Boolean(config.endpoint && config.bucket && config.accessKeyId && config.secretAccessKey);
  }

  private async requireUsable(): Promise<StoredR2Config> {
    const config = await this.load();
    if (!config.enabled) throw new R2Error('r2_disabled', 'R2 backup is switched off');
    if (config.mode === 'google') {
      const status = await this.google?.status();
      if (status?.state === 'reconnect_required') throw new R2Error('google_reconnect_required', 'Reconnect Google Drive to continue backing up');
      if (status?.state !== 'connected') throw new R2Error('r2_not_configured', 'Connect Google Drive first');
    } else if (config.mode === 'cloudflare') {
      const status = await this.cloudflare?.status();
      if (status?.state === 'reconnect_required') throw new R2Error('cloudflare_reconnect_required', 'Reconnect to Cloudflare to continue backing up');
      if (status?.state !== 'connected') throw new R2Error('r2_not_configured', 'Connect to Cloudflare and choose an account first');
    } else {
      toCredentials(config);
    }
    return config;
  }

  /**
   * Where objects go right now, as the chunk ledger needs to know it.
   *
   * An R2 bucket is named the same way whether it is reached with S3 keys or
   * through a sign-in, so moving between the two on one bucket keeps the ledger.
   */
  private async storageTarget(config: StoredR2Config): Promise<string> {
    if (config.mode === 'google') {
      const target = await this.google?.target();
      if (!target) throw new R2Error('r2_not_configured', 'Connect Google Drive first');
      return `google:appdata:${target.accountId}`;
    }
    if (config.mode === 'cloudflare') {
      const target = await this.cloudflare?.target();
      if (!target) throw new R2Error('r2_not_configured', 'Connect to Cloudflare and choose an account first');
      return `cloudflare:${target.account.id}/${target.jurisdiction}/${target.bucket}`;
    }
    const credentials = toCredentials(config);
    return canonicalTarget(`s3:${credentials.endpoint.replace(/\/+$/u, '')}/${credentials.bucket}`);
  }

  /**
   * The config for a run, with the ledger made to describe the bucket being written.
   *
   * A different bucket is read before anything is sent to it: the ledger is
   * rebuilt from the chunks it already holds, so a bucket that has this
   * profile's data costs a listing rather than every chunk again, and an empty
   * one gets everything. A config from before this was recorded is taken to
   * describe the keys bucket it was already using, so upgrading costs nothing.
   */
  private async onTarget(config: StoredR2Config): Promise<StoredR2Config> {
    return (await this.syncTarget(config)).config;
  }

  private async syncTarget(config: StoredR2Config): Promise<{ readonly config: StoredR2Config; readonly target: string; readonly listed: boolean }> {
    await this.ledger.load();
    const target = await this.storageTarget(config);
    await this.devicesStore.forTarget(target, this.installId);
    const recorded = config.ledgerTarget === null ? null : canonicalTarget(config.ledgerTarget);
    if (recorded === target || (recorded === null && config.mode === 'keys')) {
      if (config.ledgerTarget === target) return { config, target, listed: false };
      const adopted = { ...config, ledgerTarget: target };
      await this.save(adopted);
      return { config: adopted, target, listed: false };
    }
    const found = summarizeObjects(await this.listAll(config, OBJECT_PREFIX));
    await this.ledger.reconcile(found.blobs.keys());
    const switched: StoredR2Config = {
      ...config,
      ledgerTarget: target,
      lastUploadAt: null,
      lastColdUploadAt: null,
      lastFingerprint: null,
      lastSnapshot: null,
      usage: {
        ...config.usage,
        storageBytes: found.totalBytes,
        blobCount: found.blobs.size,
        snapshotCount: found.snapshotKeys.length,
        legacyObjectCount: found.legacyObjectCount,
        legacyBytes: found.legacyBytes,
        lastReconciledAt: null,
      },
    };
    await this.save(switched);
    this.logger(logEvent('r2.targetChanged', `[r2] backups now go to a different bucket, which already holds ${found.blobs.size} chunk(s); only what it is missing is sent`, { chunks: found.blobs.size }));
    return { config: switched, target, listed: true };
  }

  /**
   * The usage counters, with the operation counts reset when the month turns
   * over.
   *
   * Cloudflare's allowance is monthly and so are both counts. Only the write
   * count used to be reset here, so the read count was a running total since
   * the manager was installed, held against a monthly ceiling - a figure that
   * could only ever grow towards a limit it was never measured against.
   *
   * What has been reported to the bucket is reset with them: it is a position
   * within a month, and in a new month this machine has reported nothing.
   */
  private async currentPeriod(config: StoredR2Config): Promise<StoredUsage> {
    const period = monthStart(this.now());
    if (config.usage.periodStartedAt === period) return config.usage;
    return {
      ...config.usage,
      writeOperations: 0,
      readOperations: 0,
      periodStartedAt: period,
      reportedOperations: { classA: 0, classB: 0 },
      bucketOperations: null,
    };
  }

  private client(config: StoredR2Config): ObjectStore {
    const count = (kind: Billing): void => {
      if (kind === 'charged') this.charges.write += 1;
      else if (kind === 'read') this.charges.read += 1;
    };
    if (config.mode === 'cloudflare') {
      if (!this.cloudflare) throw new R2Error('cloudflare_not_available', 'This manager has no Cloudflare sign-in configured');
      return this.cloudflare.objectStore(count);
    }
    if (config.mode === 'google') {
      if (!this.google) throw new R2Error('google_not_available', 'This manager has no Google sign-in configured');
      // Drive is not billed per request, so nothing is counted against the R2 allowance.
      return this.google.objectStore();
    }
    return new S3ObjectStore(toCredentials(config), this.fetchImpl, count);
  }

  /**
   * Write down what has been charged since the last time.
   *
   * Called at the end of every operation that talks to R2, including the ones
   * that only read, so the figure the panel shows is the whole bill rather than
   * the part that happened to pass through a saved result.
   */
  private async recordCharges(options: { readonly atMostEvery?: number } = {}): Promise<void> {
    if (this.charges.write === 0 && this.charges.read === 0) return;
    const since = this.now().getTime() - this.chargesWrittenAt;
    if (options.atMostEvery !== undefined && since < options.atMostEvery) return;
    this.chargesWrittenAt = this.now().getTime();
    const config = await this.load();
    const usage = await this.currentPeriod(config);
    const taken = this.charges;
    this.charges = { write: 0, read: 0 };
    await this.save({
      ...config,
      usage: { ...usage, writeOperations: usage.writeOperations + taken.write, readOperations: usage.readOperations + taken.read },
    });
  }

  /**
   * Add what this machine has spent to the record kept in the bucket, and read
   * back the month's total.
   *
   * See `usage-record.ts` for why the count lives there. Two requests, once
   * every quarter of an hour at most, which is what makes a figure that
   * outlives this machine cost about three hundred operations a month out of a
   * million.
   *
   * Nothing here is allowed to fail an operation. A bucket that cannot be
   * reached leaves the local count exactly as it was, so the next flush adds
   * everything that was owed rather than losing it; the figure on screen falls
   * back to what this machine remembers, which is what it always used to be.
   */
  private async syncUsageRecord(options: { readonly force?: boolean } = {}): Promise<void> {
    if (this.usageFlushing) return;
    const config = await this.load();
    if (!config.enabled && !options.force) return;
    const usage = await this.currentPeriod(config);
    const owed = {
      classA: Math.max(0, usage.writeOperations - usage.reportedOperations.classA),
      classB: Math.max(0, usage.readOperations - usage.reportedOperations.classB),
    };
    const now = this.now();
    const since = usage.reportedAt === null ? Number.POSITIVE_INFINITY : now.getTime() - Date.parse(usage.reportedAt);
    if (!options.force && since < USAGE_FLUSH_MS) return;
    // Nothing owed and a record already read this month: there is nothing the
    // bucket could tell us that we do not know, so it is not asked.
    if (!options.force && owed.classA === 0 && owed.classB === 0 && usage.bucketOperations?.month === monthKey(now)) return;
    this.usageFlushing = true;
    try {
      const client = this.client(config);
      const month = monthKey(now);
      const previous = await readUsage(client, USAGE_KEY);
      const next = addOperations(previous, month, owed, now);
      await writeUsage(client, USAGE_KEY, next);
      const total = next.months[month] ?? { classA: 0, classB: 0 };
      // Reading and writing the record are themselves a charged read and a
      // charged write. They are counted like any others and owed to the next
      // flush, rather than quietly left out of the figure they produce.
      await this.recordCharges();
      const current = await this.load();
      const fresh = await this.currentPeriod(current);
      await this.save({
        ...current,
        usage: {
          ...fresh,
          // Against `fresh`, not against what was read at the top: an upload
          // running beside this one has been charged meanwhile, and that part
          // is owed to the next flush rather than written off by this one.
          reportedOperations: { classA: Math.min(fresh.writeOperations, usage.reportedOperations.classA + owed.classA), classB: Math.min(fresh.readOperations, usage.reportedOperations.classB + owed.classB) },
          bucketOperations: { classA: total.classA, classB: total.classB, month, readAt: now.toISOString() },
          reportedAt: now.toISOString(),
          countingSince: next.startedAt,
        },
      });
    } catch (error: unknown) {
      this.logger(logEvent('r2.usageRecordSkipped', `[r2] the bucket's own count of charged operations could not be updated: ${error instanceof Error ? error.message : 'unknown error'}`, { reason: error instanceof Error ? error.message : 'unknown error' }));
    } finally {
      this.usageFlushing = false;
    }
  }

  /**
   * Keep this device's own manager settings in storage (`settings/<deviceId>.json`).
   *
   * Never throws. A bucket that cannot be reached means the settings are not
   * backed up this time, which is not a reason to fail whatever asked.
   */
  public async saveManagerSettings(record: Omit<ManagerSettingsRecord, 'label' | 'writtenAt'>, options: { readonly force?: boolean } = {}): Promise<boolean> {
    const config = await this.load();
    if (!config.enabled) return false;
    const now = this.now();
    const full: ManagerSettingsRecord = { ...record, schemaVersion: 1, label: this.installationLabel(), writtenAt: now.toISOString() };
    if (!options.force && settingsUnchanged(this.settingsSent, full) && this.settingsSent?.installId === full.installId && now.getTime() - this.settingsSentAt < MANAGER_SETTINGS_MIN_INTERVAL_MS) return false;
    try {
      const usable = await this.requireUsable();
      const target = await this.storageTarget(usable);
      const state = await this.devicesStore.forTarget(target, this.installId);
      const client = this.client(usable);
      const key = `${SETTINGS_FULL_PREFIX}${state.deviceId}.json`;
      const stored = await readManagerSettings(client, key);
      if (settingsUnchanged(stored, full) && stored?.installId === full.installId) {
        this.settingsSent = stored;
        this.settingsSentAt = now.getTime();
        await this.recordCharges();
        return false;
      }
      await writeManagerSettings(client, key, full);
      this.settingsSent = full;
      this.settingsSentAt = now.getTime();
      await this.recordCharges();
      this.logger(logEvent('r2.settingsSaved', '[r2] manager settings saved to the cloud', {}));
      return true;
    } catch (error: unknown) {
      this.logger(logEvent('r2.settingsSaveSkipped', `[r2] the manager’s own settings could not be saved to the bucket: ${error instanceof Error ? error.message : 'unknown error'}`, { reason: error instanceof Error ? error.message : 'unknown error' }));
      return false;
    }
  }

  /**
   * Send whatever of this device's usage log (`metrics/<deviceId>.json`) the
   * bucket does not already hold.
   */
  public async syncMetricsFile(path: string, options: { readonly force?: boolean } = {}): Promise<{ readonly uploadedChunks: number; readonly sizeBytes: number } | null> {
    const config = await this.load();
    if (!config.enabled) return null;
    const file = await hashFile(METRICS_OBJECT, path);
    if (!file || file.chunks.length === 0) return null;
    if (!options.force && looksUnchanged(config.lastMetrics ?? undefined, file.sizeBytes, file.mtimeMs)) return null;
    return await this.exclusive(async () => {
      const targetSync = await this.syncTarget(await this.requireUsable());
      const usable = targetSync.config;
      const client = this.client(usable);
      await this.trustLedger(usable, targetSync.target, client);
      const state = await this.devicesStore.forTarget(targetSync.target, this.installId);
      await this.ledger.load();
      const missing = file.chunks.filter((chunk) => !this.ledger.has(chunk.hash));
      const sent = missing.length === 0
        ? { hashes: [], bytes: 0 }
        : await this.uploadChunks(client, { source: { file, path }, chunks: missing });
      // Appended to past a chunk boundary mid-read, or briefly locked; the next run sends it.
      if (sent === 'gone' || sent === 'changed' || sent === 'unreadable') return null;
      await client.flush?.();
      await this.ledger.add(sent.hashes);
      const key = `${METRICS_FULL_PREFIX}${state.deviceId}.json`;
      await writeMetricsArchive(client, key, { schemaVersion: 1, updatedAt: this.now().toISOString(), sizeBytes: file.sizeBytes, chunks: file.chunks });
      await this.save({ ...(await this.load()), lastMetrics: file });
      await this.recordCharges();
      this.logger(logEvent('r2.metricsSynced', `[r2] sent ${sent.hashes.length} chunk(s) of the usage log, now ${formatBytes(file.sizeBytes)}`, { chunks: sent.hashes.length, size: formatBytes(file.sizeBytes) }));
      return { uploadedChunks: sent.hashes.length, sizeBytes: file.sizeBytes };
    });
  }

  /**
   * Put the usage log back, reading this device's own archive first and then
   * falling back to the legacy `metrics.json`.
   */
  public async restoreMetricsFile(path: string): Promise<{ readonly sizeBytes: number } | null> {
    const config = await this.requireUsable();
    const target = await this.storageTarget(config);
    const state = await this.devicesStore.forTarget(target, this.installId);
    const client = this.client(config);
    try {
      const own = await readMetricsArchive(client, `${METRICS_FULL_PREFIX}${state.deviceId}.json`);
      const archive = own && own.chunks.length > 0 ? own : await readMetricsArchive(client, METRICS_KEY);
      if (!archive || archive.chunks.length === 0) return null;
      await mkdir(dirname(path), { recursive: true });
      const handle = await open(path, 'w');
      try {
        for (const chunk of archive.chunks) {
          const body = await decodeBlob(await client.getObject(blobKey(OBJECT_PREFIX, chunk.hash)));
          await handle.write(body, 0, body.byteLength, chunk.offset);
        }
      } finally {
        await handle.close().catch(() => undefined);
      }
      this.logger(logEvent('r2.metricsRestored', `[r2] brought back ${formatBytes(archive.sizeBytes)} of usage history`, { size: formatBytes(archive.sizeBytes) }));
      return { sizeBytes: archive.sizeBytes };
    } finally {
      await this.recordCharges().catch(() => undefined);
    }
  }

  /**
   * The newest manager settings written by another device (including the legacy
   * `manager.json` when it does not belong to this device).
   */
  public async loadManagerSettings(): Promise<ManagerSettingsRecord | null> {
    const config = await this.requireUsable();
    const target = await this.storageTarget(config);
    const state = await this.devicesStore.forTarget(target, this.installId);
    const client = this.client(config);
    try {
      const candidates: ManagerSettingsRecord[] = [];
      const listed = await this.listAll(config, SETTINGS_FULL_PREFIX, client);
      for (const object of listed) {
        const id = parsePrefixedJsonId(object.key, SETTINGS_FULL_PREFIX);
        if (!id || id === state.deviceId) continue;
        const record = await readManagerSettings(client, object.key).catch(() => null);
        if (record) candidates.push(record);
      }
      const legacy = await readManagerSettings(client, MANAGER_SETTINGS_KEY).catch(() => null);
      if (legacy && !isOwnManagerSettings(legacy, state.deviceId, this.installId)) {
        candidates.push(legacy);
      }
      if (candidates.length === 0) return null;
      candidates.sort((left, right) => compareTimestampsDesc(left.writtenAt, right.writtenAt));
      return candidates[0] ?? null;
    } finally {
      await this.recordCharges().catch(() => undefined);
    }
  }

  /** This device's own manager settings in storage, falling back to legacy `manager.json` if it is ours. */
  public async loadOwnManagerSettings(): Promise<ManagerSettingsRecord | null> {
    const config = await this.requireUsable();
    const target = await this.storageTarget(config);
    const state = await this.devicesStore.forTarget(target, this.installId);
    const client = this.client(config);
    try {
      const own = await readManagerSettings(client, `${SETTINGS_FULL_PREFIX}${state.deviceId}.json`);
      if (own) return own;
      const legacy = await readManagerSettings(client, MANAGER_SETTINGS_KEY);
      return legacy && isOwnManagerSettings(legacy, state.deviceId, this.installId) ? legacy : null;
    } finally {
      await this.recordCharges().catch(() => undefined);
    }
  }

  /** Run one whole-store operation at a time, whatever else is asked for meanwhile. */
  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.busy.then(operation, operation);
    this.busy = run.catch(() => undefined);
    return await run;
  }

  private async toPublic(config: StoredR2Config): Promise<R2Config> {
    const cloudflare = this.cloudflare ? await this.cloudflare.status() : null;
    const google = this.google ? await this.google.status() : null;
    // The month is rolled over for the reader as well as for the writer. Taken
    // straight from the file, the panel went on showing last month's figures
    // against this month's allowance until something happened to write them.
    const usage = await this.currentPeriod(config);
    return {
      mode: config.mode,
      cloudflare,
      google,
      enabled: config.enabled,
      endpoint: config.endpoint,
      bucket: config.bucket,
      environmentFields: this.environmentFields(),
      configured: config.mode === 'google'
        ? google?.state === 'connected'
        : config.mode === 'cloudflare'
        ? cloudflare?.state === 'connected'
        : Boolean(config.endpoint && config.bucket && config.accessKeyId && config.secretAccessKey),
      lastUploadAt: await this.lastUploadHere(config),
      transfer: this.transfer,
      accessKeyIdMasked: config.accessKeyId ? maskSecret(config.accessKeyId) : null,
      secretAccessKeyConfigured: Boolean(config.secretAccessKey),
      schedule: {
        hotIntervalMinutes: config.hotIntervalMinutes,
        coldIntervalHours: config.coldIntervalHours,
        reconcileIntervalHours: config.reconcileIntervalHours,
      },
      retention: { keepRecent: config.keepRecent, keepDaily: config.keepDaily, keepWeekly: config.keepWeekly },
      limits: { maxStorageBytes: config.maxStorageBytes, maxWriteOperations: config.maxWriteOperations, maxReadOperations: config.maxReadOperations },
      usage: toPublicUsage(usage),
      lastFingerprint: config.lastFingerprint,
      lastRecovery: config.lastRecovery,
    };
  }

  /**
   * The local backup interval this file still holds from an older version.
   *
   * It is not an R2 setting and never was: it decides how often a ZIP is taken
   * on this machine, bucket or no bucket. The backup library owns it now, and
   * the server hands this value over once, then calls forgetLegacyLocalInterval.
   */
  public async legacyLocalIntervalMinutes(): Promise<number | null> {
    await this.load();
    return this.legacyLocalInterval;
  }

  public async forgetLegacyLocalInterval(): Promise<void> {
    const config = await this.load();
    if (this.legacyLocalInterval === null) return;
    this.legacyLocalInterval = null;
    await this.save(config);
  }

  /** When the weekly full re-hash and blob verification is next owed. */
  public async coldDue(): Promise<boolean> {
    const config = await this.load();
    if (!config.lastColdUploadAt) return true;
    const elapsed = this.now().getTime() - Date.parse(config.lastColdUploadAt);
    return !Number.isFinite(elapsed) || elapsed >= COLD_VERIFY_INTERVAL_MS;
  }

  /** Whether a listing of the whole store is owed, which is the only costly sweep. */
  public async reconcileDue(): Promise<boolean> {
    const config = await this.load();
    if (!config.usage.lastReconciledAt) return true;
    const elapsed = this.now().getTime() - Date.parse(config.usage.lastReconciledAt);
    return !Number.isFinite(elapsed) || elapsed >= config.reconcileIntervalHours * 60 * 60 * 1000;
  }

  private async load(): Promise<StoredR2Config> {
    if (this.configState) return this.configState;
    await mkdir(this.paths.state, { recursive: true });
    const loaded = await readJsonState(
      join(this.paths.state, R2_STATE_FILE),
      (parsed) => {
        const legacyLocalInterval = isRecord(parsed) && typeof parsed.localIntervalMinutes === 'number' ? parsed.localIntervalMinutes : null;
        const stored = this.withEnvironment(parseStoredConfig(parsed));
        validateStoredConfig(stored);
        return { stored, legacyLocalInterval };
      },
      { now: this.now, logger: this.logger },
    );
    if (loaded !== null) {
      this.legacyLocalInterval = loaded.legacyLocalInterval;
      this.configState = loaded.stored;
      return this.configState;
    }
    // A complete connection in `.env` is somebody asking for R2 backups, so
    // the first start takes it as switched on. The panel can still turn it off.
    const seeded: StoredR2Config = {
      ...this.withEnvironment(defaultStoredConfig(this.now())),
      enabled: this.environmentFields().length === ENVIRONMENT_FIELDS.length,
    };
    validateStoredConfig(seeded);
    await this.save(seeded);
    if (!this.configState) throw new Error('R2 configuration could not be loaded');
    return this.configState;
  }

  /**
   * The connection fields `.env` sets.
   *
   * `.env` is read on every start rather than copied once into the state file.
   * Copying it meant editing `.env` afterwards changed nothing, and the secret
   * ended up written in a second place the operator never put it.
   */
  private environmentFields(): R2EnvironmentField[] {
    return ENVIRONMENT_FIELDS.filter(({ variable }) => nullableEnvironment(this.env[variable]) !== null).map(({ field }) => field);
  }

  private withEnvironment(config: StoredR2Config): StoredR2Config {
    const next: Record<string, unknown> = { ...config };
    for (const { field, variable } of ENVIRONMENT_FIELDS) {
      const value = nullableEnvironment(this.env[variable]);
      if (value !== null) next[field] = value;
    }
    return next as unknown as StoredR2Config;
  }

  private async save(config: StoredR2Config, options: { readonly purgeBackup?: boolean; readonly purgeSidecars?: boolean } = {}): Promise<void> {
    const operation = async (): Promise<void> => {
      await mkdir(this.paths.state, { recursive: true });
      const target = join(this.paths.state, R2_STATE_FILE);
      // What `.env` supplies stays in `.env`: the file records nothing for it.
      const onDisk: Record<string, unknown> = { ...config };
      for (const field of this.environmentFields()) onDisk[field] = null;
      await writeJsonState(target, onDisk, {
        mode: 0o600,
        backup: !options.purgeBackup,
      });
      if (options.purgeBackup || options.purgeSidecars) {
        await removeJsonStateSidecars(target, { includeBackup: options.purgeBackup === true });
      }
      this.configState = config;
    };
    const previous = this.writeQueue;
    this.writeQueue = previous.then(operation, operation);
    await this.writeQueue;
  }
}

function usageWarnings(report: Pick<R2CloudflareUsage, 'bucket' | 'account'>, config: StoredR2Config): R2UsageWarning[] {
  const warnings: R2UsageWarning[] = [];
  const check = (scope: R2UsageWarning['scope'], metric: R2UsageWarning['metric'], used: number | null, limit: number): void => {
    if (used !== null && limit > 0 && used >= limit * WARNING_RATIO) warnings.push({ scope, metric, used, limit });
  };
  check('account', 'storage', report.account.storageBytes, R2_FREE_TIER.storageBytes);
  check('account', 'classA', report.account.operations.classA, R2_FREE_TIER.classA);
  check('account', 'classB', report.account.operations.classB, R2_FREE_TIER.classB);
  check('bucket', 'storage', report.bucket.storageBytes, config.maxStorageBytes);
  check('bucket', 'classA', report.bucket.operations.classA, config.maxWriteOperations);
  check('bucket', 'classB', report.bucket.operations.classB, config.maxReadOperations);
  return warnings;
}

interface PlannedFile {
  readonly source: SyncSource;
  readonly chunks: readonly FileChunk[];
}

interface UploadPlan {
  readonly files: readonly PlannedFile[];
  readonly reused: number;
  /** How much data has to go, for saying how long that will take. */
  readonly bytes: number;
}

function plannedBytes(entry: PlannedFile): number {
  let total = 0;
  for (const chunk of entry.chunks) total += chunk.length;
  return total;
}

/**
 * Decide what actually has to be sent.
 *
 * A chunk shared by two files is claimed by the first one here rather than
 * being raced for during the upload: identical content is identical wherever it
 * came from, so sending it once is both correct and the point.
 */
/** How many times a file that keeps changing under an upload is hashed again; see `syncProfile`. */
const CHANGED_FILE_RETRIES = 3;

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function planUpload(sources: readonly SyncSource[], ledger: BlobLedger): UploadPlan {
  const claimed = new Set<string>();
  const files: PlannedFile[] = [];
  let reused = 0;
  // In the order a restore reads them back, so chunks a restore wants together
  // are stored together where a store packs them.
  const ordered = [...sources].sort((left, right) => left.file.name.localeCompare(right.file.name));
  for (const source of ordered) {
    const chunks = source.file.chunks.filter((chunk) => {
      if (ledger.has(chunk.hash) || claimed.has(chunk.hash)) { reused += 1; return false; }
      claimed.add(chunk.hash);
      return true;
    });
    if (chunks.length > 0) files.push({ source, chunks });
  }
  return { files, reused, bytes: files.reduce((sum, entry) => sum + plannedBytes(entry), 0) };
}

/** The complete file list for a snapshot: what this run walked, plus what it carried. */
function mergeFiles(sources: readonly SyncSource[], carried: readonly HashedFile[], dropped: ReadonlySet<string>): HashedFile[] {
  const files = new Map<string, HashedFile>();
  for (const file of carried) if (!dropped.has(file.name)) files.set(file.name, file);
  for (const source of sources) if (!dropped.has(source.file.name)) files.set(source.file.name, source.file);
  return [...files.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Which recovery points survive: the newest few, then one a day, then one a week.
 *
 * Thinning rather than expiring is what makes a five-minute schedule affordable
 * to keep: an hour ago is worth every point, last month is worth one.
 */
function selectRetained(snapshots: readonly R2SnapshotSummary[], config: { keepRecent: number; keepDaily: number; keepWeekly: number }): Set<string> {
  const ordered = [...snapshots].sort((left, right) => right.id.localeCompare(left.id));
  // Never drop the newest recovery point, whatever retention says.
  const keep = new Set<string>(ordered.slice(0, Math.max(1, config.keepRecent)).map((snapshot) => snapshot.id));
  const claimFirst = (limit: number, bucket: (snapshot: R2SnapshotSummary) => string): void => {
    const seen = new Set<string>();
    for (const snapshot of ordered) {
      const period = bucket(snapshot);
      if (seen.has(period)) continue;
      seen.add(period);
      if (seen.size > limit) return;
      keep.add(snapshot.id);
    }
  };
  claimFirst(config.keepDaily, (snapshot) => snapshot.createdAt.slice(0, 10));
  claimFirst(config.keepWeekly, (snapshot) => isoWeek(snapshot.createdAt));
  return keep;
}

/** The ISO week a timestamp falls in, so "one a week" means the same week to everyone. */
function isoWeek(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp.slice(0, 10);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // Thursday decides the year a week belongs to, which is what makes the turn
  // of the year one week rather than two partial ones.
  target.setUTCDate(target.getUTCDate() + 4 - (target.getUTCDay() || 7));
  const yearStart = Date.UTC(target.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((target.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function toSnapshotSummary(object: ObjectRecord): R2SnapshotSummary | null {
  const rest = object.key.slice(SNAPSHOT_PREFIX.length);
  const separator = rest.indexOf('/');
  if (separator <= 0 || !rest.endsWith('.json.gz')) return null;
  const identifier = rest.slice(separator + 1, -'.json.gz'.length);
  if (!identifier) return null;
  const totals = SNAPSHOT_TOTALS.exec(identifier);
  const contents: BackupContents | undefined = totals && totals[3] !== undefined ? {
    chats: Number(totals[3]),
    characters: Number(totals[4]),
    worlds: Number(totals[5]),
    backgrounds: Number(totals[6]),
    extensions: Number(totals[7]),
    users: Number(totals[8]),
    missing: { count: Number(totals[9]), names: [] },
  } : undefined;
  return {
    id: identifier,
    profileId: rest.slice(0, separator),
    createdAt: snapshotTimestamp(identifier),
    indexBytes: object.sizeBytes,
    fileCount: totals ? Number(totals[1]) : null,
    dataBytes: totals ? Number(totals[2]) : null,
    ...(contents ? { contents } : {}),
  };
}

/**
 * How many files a recovery point names, how much data they hold, and its
 * contents counts, read from its name.
 *
 * A listing is all the panel can afford to ask for - reading every index to
 * learn its size or contents is a charged read each. The object's own size is
 * the index, a couple of hundred kilobytes, which the table used to show as
 * the size of a recovery point that then took hundreds of megabytes to bring
 * back. Points written before this carry no totals or contents, and omit them
 * rather than guess.
 */
const SNAPSHOT_TOTALS = /\.f(\d+)\.b(\d+)(?:\.c(\d+)-(\d+)-(\d+)-(\d+)-(\d+)-(\d+)-(\d+))?$/u;

/**
 * Snapshot names are timestamps with the punctuation a key cannot carry.
 *
 * Naming them this way means a listing comes back in chronological order and
 * retention never has to read a single index to know what is oldest.
 */
function snapshotId(createdAt: string, files: readonly HashedFile[], contents: BackupContents): string {
  const dataBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const counts = `${contents.chats}-${contents.characters}-${contents.worlds}-${contents.backgrounds}-${contents.extensions}-${contents.users}-${contents.missing.count}`;
  return `${createdAt.replace(/[:.]/gu, '-')}.f${files.length}.b${dataBytes}.c${counts}`;
}

function snapshotTimestamp(identifier: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:\.f\d+\.b\d+(?:\.c\d+-\d+-\d+-\d+-\d+-\d+-\d+)?)?$/u.exec(identifier);
  return match ? `${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z` : identifier;
}

function monthStart(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01T00:00:00.000Z`;
}

function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new R2Error('r2_upload_stopped', 'The upload was stopped');
}

function sameObjectVersion(
  cached: { readonly lastModified: string | null; readonly etag: string | null },
  listed: { readonly lastModified: string | null; readonly etag: string | null },
): boolean {
  if (cached.lastModified === null || listed.lastModified === null) return false;
  if (cached.lastModified !== listed.lastModified) return false;
  if (cached.etag !== null && listed.etag !== null && cached.etag !== listed.etag) return false;
  return true;
}

function toOtherDevice(card: DeviceCard, relation: OtherDevice['relation']): OtherDevice {
  return {
    id: card.id,
    label: card.label,
    at: card.at,
    profileId: card.profileId,
    snapshotId: card.snapshotId,
    sillyTavernVersion: card.sillyTavernVersion,
    fileCount: card.fileCount,
    ...(card.contents ? { contents: card.contents } : {}),
    relation,
  };
}

function compareTimestampsDesc(left: string, right: string): number {
  const a = Date.parse(left);
  const b = Date.parse(right);
  if (Number.isFinite(a) && Number.isFinite(b) && a !== b) return b - a;
  return right.localeCompare(left);
}

function compareSummariesNewestFirst(left: R2SnapshotSummary, right: R2SnapshotSummary): number {
  return compareTimestampsDesc(left.createdAt, right.createdAt) || right.id.localeCompare(left.id);
}

function latestObjectTime(objects: readonly ObjectRecord[]): number | null {
  let latest = Number.NEGATIVE_INFINITY;
  for (const object of objects) {
    if (!object.lastModified) continue;
    const parsed = Date.parse(object.lastModified);
    if (Number.isFinite(parsed) && parsed > latest) latest = parsed;
  }
  return Number.isFinite(latest) ? latest : null;
}

function parsePrefixedJsonId(key: string, prefix: string): string | null {
  if (!key.startsWith(prefix) || !key.endsWith('.json')) return null;
  const id = key.slice(prefix.length, -'.json'.length);
  if (!id || id.includes('/') || !isValidDeviceId(id)) return null;
  return id;
}

function isOwnManagerSettings(record: ManagerSettingsRecord, deviceId: string, installId: string | null): boolean {
  if (!record.installId) return false;
  return record.installId === deviceId || (installId !== null && record.installId === installId);
}

function isLegacyObjectKey(key: string): boolean {
  return !key.startsWith(BLOB_PREFIX)
    && !key.startsWith(SNAPSHOT_PREFIX)
    && !key.startsWith(DEVICES_FULL_PREFIX)
    && !key.startsWith(SETTINGS_FULL_PREFIX)
    && !key.startsWith(METRICS_FULL_PREFIX)
    && !key.startsWith(SYNC_PREFIX)
    && key !== LEGACY_CLAIM_KEY
    && key !== USAGE_KEY
    && key !== MANAGER_SETTINGS_KEY
    && key !== LEGACY_SETTINGS_PREVIOUS_KEY
    && key !== METRICS_KEY;
}

/** What a listing of the manager's prefix holds, sorted by kind. */
function summarizeObjects(objects: readonly ObjectRecord[]): { blobs: Map<string, ObjectRecord>; snapshotKeys: string[]; metricsKeys: string[]; legacyObjectCount: number; legacyBytes: number; totalBytes: number } {
  const blobs = new Map<string, ObjectRecord>();
  const snapshotKeys: string[] = [];
  const metricsKeys: string[] = [];
  let legacyObjectCount = 0;
  let legacyBytes = 0;
  let totalBytes = 0;
  for (const object of objects) {
    totalBytes += object.sizeBytes;
    if (object.key.startsWith(BLOB_PREFIX)) {
      const hash = object.key.slice(object.key.lastIndexOf('/') + 1);
      if (/^[0-9a-f]{64}$/u.test(hash)) blobs.set(hash, object);
      continue;
    }
    if (object.key.startsWith(SNAPSHOT_PREFIX)) { snapshotKeys.push(object.key); continue; }
    if (object.key === METRICS_KEY || parsePrefixedJsonId(object.key, METRICS_FULL_PREFIX) !== null) {
      metricsKeys.push(object.key);
      continue;
    }
    if (!isLegacyObjectKey(object.key)) continue;
    // Whole-ZIP archives from the version before this one. They are not
    // read and not deleted behind the operator's back; the panel offers it.
    legacyObjectCount += 1;
    legacyBytes += object.sizeBytes;
  }
  return { blobs, snapshotKeys, metricsKeys, legacyObjectCount, legacyBytes, totalBytes };
}

/**
 * A ledger target in the form that names an R2 bucket the same way however it
 * is reached: an S3 endpoint on R2 becomes the account, jurisdiction and bucket.
 */
function canonicalTarget(target: string): string {
  const match = /^s3:(.+)\/([^/]+)$/u.exec(target);
  const parsed = match?.[1] ? parseS3Endpoint(match[1]) : null;
  return parsed && match?.[2] ? `cloudflare:${parsed.accountId}/${parsed.jurisdiction}/${match[2]}` : target;
}

function toCredentials(config: StoredR2Config): R2Credentials {
  if (!config.endpoint || !config.bucket || !config.accessKeyId || !config.secretAccessKey) throw new R2Error('r2_not_configured', 'Configure the R2 endpoint, bucket, access key, and secret key first');
  return { endpoint: config.endpoint, bucket: config.bucket, accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey };
}

function validateStoredConfig(config: StoredR2Config): void {
  if (config.endpoint !== null) {
    let parsed: URL;
    try { parsed = new URL(config.endpoint); } catch { throw new R2Error('invalid_r2_endpoint', 'R2 endpoint must be a valid HTTPS URL'); }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new R2Error('invalid_r2_endpoint', 'R2 endpoint must use HTTPS');
    if (parsed.search || parsed.hash) throw new R2Error('invalid_r2_endpoint', 'R2 endpoint must not contain a query or fragment');
  }
  if (config.bucket !== null && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(config.bucket)) throw new R2Error('invalid_r2_bucket', 'R2 bucket name is invalid');
}

/**
 * Read the stored settings, including one written by the version that uploaded
 * whole ZIP files.
 *
 * What the operator typed is kept - the endpoint, the bucket and the keys are
 * not something to make them find again. The schedule and retention are not:
 * they described a different scheme, and carrying "keep 7 archives" forward
 * into one where a recovery point is an index would mean nothing.
 */
function parseStoredConfig(value: unknown): StoredR2Config {
  if (!isRecord(value)) throw new Error('Unsupported R2 configuration schema');
  const defaults = defaultStoredConfig(new Date());
  if (value.schemaVersion === 1) {
    const migrated: StoredR2Config = {
      ...defaults,
      enabled: typeof value.enabled === 'boolean' ? value.enabled : false,
      endpoint: typeof value.endpoint === 'string' ? value.endpoint : null,
      bucket: typeof value.bucket === 'string' ? value.bucket : null,
      accessKeyId: typeof value.accessKeyId === 'string' ? value.accessKeyId : null,
      secretAccessKey: typeof value.secretAccessKey === 'string' ? value.secretAccessKey : null,
    };
    validateStoredConfig(migrated);
    return migrated;
  }
  if (value.schemaVersion !== R2_SCHEMA_VERSION) throw new Error('Unsupported R2 configuration schema');
  const usage = isRecord(value.usage) ? value.usage : {};
  // Account ID was asked for and never used: the endpoint already names the
  // account. A file that still has one keeps nothing of it.
  const current: Record<string, unknown> = { ...value };
  delete current.accountId;
  // The local backup interval moved to the backup library; see legacyLocalIntervalMinutes.
  delete current.localIntervalMinutes;
  // Bucket ownership claims were replaced by per-device cards.
  delete current.claim;
  const config: StoredR2Config = {
    ...defaults,
    ...current,
    schemaVersion: R2_SCHEMA_VERSION,
    usage: { ...defaults.usage, ...usage } as StoredUsage,
  } as StoredR2Config;
  validateStoredConfig(config);
  return config;
}

function defaultStoredConfig(now: Date): StoredR2Config {
  return {
    schemaVersion: R2_SCHEMA_VERSION,
    mode: 'keys',
    ledgerTarget: null,
    enabled: false,
    endpoint: null,
    bucket: null,
    accessKeyId: null,
    secretAccessKey: null,
    ...DEFAULTS,
    lastUploadAt: null,
    lastColdUploadAt: null,
    lastFingerprint: null,
    lastSnapshot: null,
    lastRecovery: null,
    lastMetrics: null,
    settingsOfferAnswered: null,
    usage: {
      storageBytes: 0,
      blobCount: 0,
      snapshotCount: 0,
      writeOperations: 0,
      readOperations: 0,
      periodStartedAt: monthStart(now),
      legacyObjectCount: 0,
      legacyBytes: 0,
      lastReconciledAt: null,
      reportedOperations: { classA: 0, classB: 0 },
      bucketOperations: null,
      reportedAt: null,
      countingSince: null,
    },
  };
}

/**
 * The counts to show, which are the bucket's where the bucket has them.
 *
 * The local figure is what this machine has spent since it last started
 * counting; the record in the bucket is what every machine has spent this
 * month, and is the one that survives a reinstall or a move to another
 * computer. What has not been added to the record yet is added here, so the
 * figure on screen does not sit still for fifteen minutes during a backup.
 */
function toPublicUsage(usage: StoredUsage): R2Usage {
  const bucket = usage.bucketOperations;
  const owed = { classA: Math.max(0, usage.writeOperations - usage.reportedOperations.classA), classB: Math.max(0, usage.readOperations - usage.reportedOperations.classB) };
  return {
    storageBytes: usage.storageBytes,
    blobCount: usage.blobCount,
    snapshotCount: usage.snapshotCount,
    writeOperations: bucket ? bucket.classA + owed.classA : usage.writeOperations,
    readOperations: bucket ? bucket.classB + owed.classB : usage.readOperations,
    periodStartedAt: usage.periodStartedAt,
    legacyObjectCount: usage.legacyObjectCount,
    legacyBytes: usage.legacyBytes,
    lastReconciledAt: usage.lastReconciledAt,
    ...(usage.countingSince ? { countingSince: usage.countingSince } : {}),
    sharedRecord: bucket !== null,
  };
}

function normalizeNullable(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function preserveSecret(value: string | null, previous: string | null): string | null {
  if (value === MASKED_SECRET) return previous;
  return normalizeNullable(value);
}

function integerInRange(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new R2Error('invalid_r2_schedule', `The ${label} is out of range`);
  return value;
}

function maskSecret(value: string): string {
  if (value.length <= 4) return MASKED_SECRET;
  return `${value.slice(0, 2)}${MASKED_SECRET}${value.slice(-2)}`;
}

function toPublicObject(object: ObjectRecord): R2Object {
  return { key: object.key, sizeBytes: object.sizeBytes, lastModified: object.lastModified, etag: object.etag };
}



function nullableEnvironment(value: string | undefined): string | null {
  return value?.trim() || null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFileNotFound(error: unknown): boolean {
  return isRecord(error) && (error.code === 'ENOENT' || error.code === 'EISDIR');
}

function isUnreadableFsError(error: unknown): boolean {
  return isRecord(error) && typeof error.code === 'string' && /^(?:EACCES|EPERM|EBUSY|EIO|EMFILE|ENFILE)$/u.test(error.code);
}

function isStorageFullError(error: unknown): boolean {
  return error instanceof R2Error && (error.code === 'r2_storage_ceiling' || error.code === 'store_full');
}

async function openForRead(path: string): Promise<Awaited<ReturnType<typeof open>> | 'gone' | 'unreadable'> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await open(path, 'r');
    } catch (error: unknown) {
      if (isFileNotFound(error)) return 'gone';
      if (!isUnreadableFsError(error)) throw error;
      if (attempt >= UNREADABLE_RETRIES) return 'unreadable';
      await new Promise((resolve) => { setTimeout(resolve, UNREADABLE_RETRY_BASE_MS * (attempt + 1)); });
    }
  }
}

async function readChunk(handle: Awaited<ReturnType<typeof open>>, chunk: FileChunk): Promise<{ raw: Buffer; bytesRead: number } | 'gone' | 'unreadable'> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const raw = Buffer.allocUnsafe(chunk.length);
      const { bytesRead } = await handle.read(raw, 0, chunk.length, chunk.offset);
      return { raw, bytesRead };
    } catch (error: unknown) {
      if (isFileNotFound(error)) return 'gone';
      if (!isUnreadableFsError(error)) throw error;
      if (attempt >= UNREADABLE_RETRIES) return 'unreadable';
      await new Promise((resolve) => { setTimeout(resolve, UNREADABLE_RETRY_BASE_MS * (attempt + 1)); });
    }
  }
}

function sameFileList(left: readonly HashedFile[], right: readonly HashedFile[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (a.name !== b.name || a.sizeBytes !== b.sizeBytes || a.chunks.length !== b.chunks.length) return false;
    for (let part = 0; part < a.chunks.length; part += 1) {
      const ca = a.chunks[part]!;
      const cb = b.chunks[part]!;
      if (ca.hash !== cb.hash || ca.offset !== cb.offset || ca.length !== cb.length) return false;
    }
  }
  return true;
}

function sameMissing(current: BackupContents['missing'], previous: BackupContents['missing'] | undefined): boolean {
  if (!previous) return current.count === 0;
  return current.count === previous.count
    && current.names.length === previous.names.length
    && current.names.every((name, index) => name === previous.names[index]);
}

/**
 * What this machine is called to the other machines on the account.
 *
 * Its hostname, which is what the owner named it - except where the hostname
 * names nothing: a container host that calls every machine `localhost`, or
 * one that uses the container's id. There the card on the other machine said
 * "localhost signed in with this account", which is no help to anybody. The
 * address the console was opened at is what the owner knows that machine by,
 * so that is used instead, and the console shortens it for display. Before
 * anybody has opened it from outside, it is the operating system and the
 * start of the installation id - `Linux-12345678` - which at least tells two
 * such machines apart.
 */
export function machineLabel(host: string, address: string | null, installId: string | null, system: string = systemType()): string {
  // A container host adds an ID of its own to the name, a new one at every
  // start: `my-app-1234-0a1b2c3d4e-x7k2p` is `my-app`.
  const name = host.trim().replace(/(?:-(?=[0-9a-f]*\d)[0-9a-f]{4,})*-[0-9a-f]{8,10}-[0-9a-z]{5}$/u, '');
  const meaningless = !name || /^localhost(\.localdomain)?$/iu.test(name) || /^[0-9a-f]{12}([0-9a-f]{52})?$/iu.test(name);
  if (!meaningless) return name.slice(0, 120);
  if (address) return address;
  if (installId) return `${systemName(system)}-${installId.slice(0, 8)}`;
  return name.slice(0, 120) || 'this machine';
}

/** What `os.type()` says, as people say it. */
function systemName(system: string): string {
  if (system === 'Windows_NT') return 'Windows';
  if (system === 'Darwin') return 'macOS';
  return system || 'Machine';
}

/** Whether a host is this machine or somewhere on its network. */
function isPrivateHost(host: string): boolean {
  const name = host.toLowerCase().replace(/:\d+$/u, '').replace(/^\[|\]$/gu, '');
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name === '::1' || name === '0.0.0.0') return true;
  if (/^f[cd][0-9a-f]{2}:/u.test(name) || name.startsWith('fe80:')) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(name);
  if (!ipv4) return false;
  const first = Number(ipv4[1]);
  const second = Number(ipv4[2]);
  return first === 127 || first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168) || (first === 100 && second >= 64 && second <= 127);
}
