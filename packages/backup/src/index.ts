import { createHash, randomUUID } from 'node:crypto';
import { createDeflateRaw, createInflateRaw, crc32, inflateRaw } from 'node:zlib';
import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { PassThrough, Transform, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { pipeline } from 'node:stream/promises';
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, truncate, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { BACKUP_KINDS, BACKUP_PURPOSES, backupKind, defaultBackupName, R2_CONNECTION_MODES, REMOTE_NAME_SLUG, type BackupContents, type BackupPurpose, type DataSummary, type R2ConnectionMode, logEvent, logLineText, type BackupFilePreview, type BackupKind, type BackupManifest, type BackupSource, type LogEvent, type KeptData, type LogSink, type Profile, type ProfileLayout, type RestoreLosses, type RestoreMode, type RestorePreview, type LocalBackupSchedule } from '../../contracts/src/index.js';
import { createIoLimiter, ioConcurrency, readJsonState, runPooled, writeJsonState } from '../../platform/src/index.js';
import type { PlatformPaths } from '../../platform/src/index.js';
import { ACCOUNTS_HANDLE, describeContents, listServerPlugins, OTHER_USERS_PREFIX, parseBackupPlugins, parseOtherUserName } from './contents.js';
import { CaseNameTracker, isCaseInsensitivePlatform, isConfigName, MAX_ARCHIVE_WRAPPER_DEPTH, normalizeSeparators, readArchiveShape, RECOGNIZED_DATA_NAMES } from './shape.js';
import { dropKeptSwap, exchangeKeptSwap, prepareSwap, readKeptData, settleKeptSwap, type SwapContext } from './swap.js';

export { ACCOUNTS_HANDLE, describeContents, listServerPlugins, OTHER_USERS_PREFIX, parseBackupPlugins, parseOtherUserName } from './contents.js';
export { isConfigName, MAX_ARCHIVE_WRAPPER_DEPTH, normalizeSeparators, readArchiveShape, RECOGNIZED_DATA_NAMES };

const BACKUP_STATE_FILE = 'backups.json';
const BACKUP_SCHEMA_VERSION = 1 as const;
/**
 * Half an hour: short enough that a lost evening of chat is at most thirty
 * minutes of it, long enough that a full archive of a large profile is not
 * rewritten while the last one is still being written. The frequent copy is
 * R2's job, which sends only what changed.
 */
const DEFAULT_LOCAL_INTERVAL_MINUTES = 30;
const MAX_LOCAL_INTERVAL_MINUTES = 7 * 24 * 60;
/**
 * The largest central directory read into memory: millions of entries.
 *
 * Only a sanity bound on one allocation. An archive's size is not limited -
 * the manager is somebody's own, and a profile of ten gigabytes is theirs to
 * bring back - but a directory claiming more than this is damage, not data.
 */
export const MAX_ZIP_DIRECTORY_BYTES = 1024 * 1024 * 1024;
const MAX_UPLOAD_CHUNK_BYTES = 64 * 1024 * 1024;
/** What a 32-bit zip field holds at most; past it a field says "see ZIP64". */
const ZIP32_MAX = 0xffffffff;
/** What a 16-bit entry count holds at most; the same, for counts. */
const ZIP16_MAX = 0xffff;
/**
 * An entry this large is written with ZIP64 sizes from its first byte.
 *
 * A zip entry's sizes are written after its data, and whether they need 64
 * bits has to be said before it. Deflate can grow incompressible data a
 * little, so the line is drawn well short of four gigabytes.
 */
const ZIP64_ENTRY_BYTES = 0xf0000000;
const DEFAULT_USER_HANDLE = 'default-user';
/**
 * Names SillyTavern owns inside the user directory rather than the operator.
 *
 * A backup carries the whole user directory, so these are the only things a
 * replace leaves alone: deleting a running instance's upload scratch or its
 * cookie secret breaks the process rather than restoring anything.
 */
const PRESERVED_DATA_ROOT_NAMES = new Set(['_storage', '_cache', '_uploads', '_webpack', 'cookie-secret.txt']);
const OVERWRITE_ATTEMPTS = 4;
const FILE_READ_RETRY_DELAYS_MS = [25, 50, 100];
const READ_CHUNK_BYTES = 64 * 1024;
const DEFAULT_LOCAL_RETENTION = 1;
/**
 * How long a safety copy outlives the change it guarded, once there is a
 * newer backup to fall back on. A week is long enough to notice that a
 * restore brought back the wrong thing.
 */
const SAFETY_COPY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOCAL_RETENTION = 50;
const STAGING_PREFIX = '.stm-restore-';
const TRASH_PREFIX = '.stm-trash-';

export interface BackupStoreOptions {
  readonly paths: PlatformPaths;
  readonly now?: () => Date;
  readonly logger?: LogSink;
}

export interface CreateBackupOptions {
  readonly name?: string;
  /** A line or two from the reader about why this one was taken. */
  readonly note?: string;
  /** Why it is being written; a manual backup unless said otherwise. */
  readonly kind?: 'manual' | 'scheduled' | 'before-restore' | 'before-switch';
  readonly onProgress?: (progress: { completed: number; total: number }) => void;
  /** Aborted when the operator stops the operation from the panel. */
  readonly signal?: AbortSignal;
}

export interface ImportEntry {
  /** The archive-relative name, the same one a backup of this profile would use. */
  readonly name: string;
  readonly body: Readable;
  /** How large it is, when known; an entry of unknown size is written with ZIP64 sizes. */
  readonly sizeBytes?: number;
}

export interface ImportEntriesOptions {
  readonly name?: string;
  readonly kind?: 'r2' | 'uploaded';
  /** Where a recovery point came from, for an `r2` one; see `BackupManifest.remote`. */
  readonly remote?: R2ConnectionMode;
  /** When what is imported was taken, for its default name. */
  readonly takenAt?: string;
  readonly entries: AsyncIterable<ImportEntry>;
  /** How many entries are coming, so progress can be a fraction rather than a count. */
  readonly total?: number;
  readonly onProgress?: (progress: { completed: number; total: number }) => void;
  readonly signal?: AbortSignal;
}

export interface RestoreOptions {
  readonly mode: RestoreMode;
  readonly onProgress?: (progress: { completed: number; total: number }) => void;
  readonly onStatus?: (step: LogEvent) => void;
  /** Aborted when the operator stops the operation from the panel. */
  readonly signal?: AbortSignal;
  /**
   * Restore an archive that does not look like a profile anyway.
   *
   * Set only when the reader has been shown what is wrong with it and said to
   * go ahead: the check exists because the wrong file emptied a profile, and a
   * caller that passes this by default has turned it back off for everybody.
   */
  readonly force?: boolean;
  /**
   * Leave the junk out; see `isJunk`.
   *
   * For a machine without room for all of it. A replace still deletes the
   * profile's own junk, since the archive no longer names it.
   */
  readonly trim?: boolean;
  /**
   * Write everything beside the profile first, then exchange it in one step.
   *
   * Called once every file is written and checked, with the exchange to run.
   * The caller stops SillyTavern, runs it, and returns; until then the profile
   * is untouched and may be in use. What the exchange takes out is kept, see
   * `BackupStore.kept`. Absent, the files are written straight into the
   * profile, which the caller has already stopped SillyTavern for.
   */
  readonly swap?: (exchange: () => Promise<void>) => Promise<void>;
  /**
   * Called before each file is written, and before each uploaded chunk is
   * taken; a throw stops the restore there.
   *
   * Saver mode watches memory with it, so a restore that is filling the
   * machine stops before the machine does.
   */
  readonly checkpoint?: () => Promise<void>;
  /**
   * Called once in saver mode, after the files a replace removes are gone and
   * before anything is written, with how much the restore still adds: what it
   * writes less the files it writes over. A throw stops the restore there.
   */
  readonly recheck?: (neededBytes: number) => Promise<void>;
  /**
   * Override whether case-only name collisions are disambiguated with ` (2)`.
   * Defaults to true on case-insensitive platforms (`win32`, `darwin`).
   */
  readonly caseInsensitive?: boolean;
}

/** What a restore adds, before anything is written; see `BackupStore.estimate`. */
export interface RestoreEstimate {
  /** Every file the restore would write. */
  readonly incomingBytes: number;
  /** The part of that which is junk; see `isJunk`. */
  readonly junkBytes: number;
  readonly junkFiles: number;
  /** What the restore removes or overwrites of the profile as it stands. */
  readonly freedBytes: number;
}

type WriteHooks = Pick<RestoreOptions, 'onProgress' | 'signal' | 'checkpoint'>;

/** Directories SillyTavern keeps directly in the user directory and makes again. */
const JUNK_ROOT_DIRECTORIES = new Set(['backups', 'thumbnails', 'vectors', '_cache', '_webpack', '_uploads']);
/** Directories that are junk wherever they are - mostly inside extensions. */
const JUNK_DIRECTORIES = new Set(['.git', 'node_modules', '__pycache__', '.cache', '.github']);

/**
 * Whether a file of a profile can be left out of a restore without losing
 * anything the reader would miss.
 *
 * Measured on a real 3.8 GB backup: 486 MB of it was the git history of three
 * extensions, which SillyTavern needs only to update them and which an
 * extension runs without. SillyTavern's own `backups/`, its thumbnails and its
 * vectors are made again as it runs. Chats, characters, lorebooks, presets,
 * settings and the extensions' own files are never junk.
 *
 * `name` is relative to the user directory, with forward slashes.
 */
export function isJunk(name: string): boolean {
  let inner = name;
  if (inner.startsWith(OTHER_USERS_PREFIX)) {
    const parsed = parseOtherUserName(inner);
    if (!parsed || parsed.handle === ACCOUNTS_HANDLE) return false;
    inner = parsed.inner;
  }
  const segments = inner.split('/');
  if (segments.length > 1 && JUNK_ROOT_DIRECTORIES.has(segments[0]!)) return true;
  return segments.slice(0, -1).some((segment) => JUNK_DIRECTORIES.has(segment));
}

interface PersistedBackups {
  readonly schemaVersion: 1;
  readonly backups: BackupManifest[];
  /** Absent until somebody chooses one, which reads as the default. */
  readonly schedule?: LocalBackupSchedule;
}

/**
 * What a restore needs to know of an entry to plan it.
 *
 * A zip entry says it, and so does a file named in an R2 recovery point, so a
 * recovery point can be restored without first being made into a zip.
 */
interface EntryInfo {
  readonly name: string;
  readonly uncompressedSize: number;
  readonly directory: boolean;
  readonly symlink: boolean;
}

interface ZipEntry extends EntryInfo {
  /** The CRC-32 the directory records, which a streamed restore checks. */
  readonly crc: number;
  readonly compressedSize: number;
  readonly compression: number;
  readonly localOffset: number;
}

/** One file of a restore whose bytes are not in a zip on this disk. */
export interface RestoreFile {
  /** The archive-relative name, the same one a backup of the profile would use. */
  readonly name: string;
  readonly sizeBytes: number;
}

export interface RestoreFilesOptions extends RestoreOptions {
  readonly files: readonly RestoreFile[];
  /**
   * The bytes of one file, as they arrive.
   *
   * Called again for a file whose first write was refused and is retried, so
   * it has to start from the beginning each time.
   */
  readonly open: (file: RestoreFile) => AsyncIterable<Uint8Array>;
}

export interface ArchiveSource {
  readonly name: string;
  readonly path: string;
}

interface UploadState {
  readonly schemaVersion: 1;
  readonly nextIndex: number;
  readonly bytes: number;
}

export class BackupStore {
  readonly paths: PlatformPaths;
  private readonly now: () => Date;
  private readonly logger: LogSink;
  private manifests: BackupManifest[] | null = null;
  private scheduleState: LocalBackupSchedule | null = null;
  /** True when backups.json was corrupt with no valid backup, so orphan sweep must spare intact ZIPs. */
  private indexLost = false;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly sends = new Set<{ readonly stop: AbortController; readonly done: Promise<void> }>();
  private operationTail: Promise<void> = Promise.resolve();
  private cleanupTail: Promise<void> = Promise.resolve();
  private pendingOperations = 0;
  /**
   * Archives something is reading right now, and how many readers each has.
   *
   * Counted rather than flagged: a restore of one archive can be running while
   * something else holds the same one, and the first to let go must not let go
   * for both.
   */
  private readonly inUse = new Map<string, number>();
  /**
   * Saver mode: no archive of the profile is written on this machine.
   *
   * A full archive is the profile a second time on the disk, which is what a
   * host with a few gigabytes for everything cannot afford. The library is
   * still read, restored from and cleared; only writing to it stops. Set by
   * the manager, which owns the switch; see `saver.ts`.
   */
  public saving = false;
  /** Zips being restored as they upload, by id; see `ArchiveStream`. */
  private readonly streams = new Map<string, ArchiveStream>();
  /** The chunk of each upload being written now, and how to stop it; see `appendUploadChunk`. */
  private readonly appending = new Map<string, { readonly done: Promise<unknown>; readonly stop: AbortController }>();

  public constructor(options: BackupStoreOptions) {
    this.paths = options.paths;
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? ((line) => console.log(logLineText(line)));
  }

  public async list(profileId?: string): Promise<BackupManifest[]> {
    const manifests = await this.load();
    return manifests.filter((manifest) => !profileId || manifest.profileId === profileId).map((manifest) => ({ ...manifest }));
  }

  /** How often the scheduler takes a local backup of the active profile. */
  public async getSchedule(): Promise<LocalBackupSchedule> {
    await this.load();
    return this.scheduleState ? { ...this.scheduleState } : { intervalMinutes: DEFAULT_LOCAL_INTERVAL_MINUTES };
  }

  /** `intervalMinutes: 0` turns the schedule off; backups can still be taken by hand. */
  public async setSchedule(input: LocalBackupSchedule): Promise<LocalBackupSchedule> {
    if (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 0 || input.intervalMinutes > MAX_LOCAL_INTERVAL_MINUTES) {
      throw new BackupError('invalid_backup_schedule', `The local backup interval must be 0 (off) or a whole number of minutes from 1 to ${MAX_LOCAL_INTERVAL_MINUTES}`);
    }
    await this.load();
    this.scheduleState = { intervalMinutes: input.intervalMinutes };
    await this.save();
    return { ...this.scheduleState };
  }

  /**
   * Take the interval an older version kept with the R2 settings.
   *
   * Only when nothing has been chosen here, so handing it over again after an
   * interrupted start can never undo a choice made since. A value that was out
   * of range there is dropped rather than carried.
   */
  public async adoptLegacySchedule(intervalMinutes: number): Promise<void> {
    await this.load();
    // The old setting had no "off", so a zero there was never a choice.
    if (this.scheduleState || intervalMinutes < 1) return;
    try {
      await this.setSchedule({ intervalMinutes });
    } catch (error: unknown) {
      if (!(error instanceof BackupError)) throw error;
    }
  }

  public async get(id: string): Promise<BackupManifest | null> {
    return (await this.load()).find((manifest) => manifest.id === id) ?? null;
  }

  /**
   * Keep this archive while something is reading it. Returns the way to let go.
   *
   * A restore reads one archive and, before it does, writes a safety copy of
   * the profile as it stands. Writing that copy sweeps the library, and the
   * sweep keeps only the newest safety copy - so restoring the safety copy
   * from before the last restore deleted the very file the restore was about
   * to open, and the restore failed on a missing archive it had been shown a
   * moment earlier.
   */
  public hold(id: string): () => void {
    this.inUse.set(id, (this.inUse.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const held = (this.inUse.get(id) ?? 1) - 1;
      if (held > 0) this.inUse.set(id, held); else this.inUse.delete(id);
    };
  }

  public async getArchivePath(id: string): Promise<string | null> {
    const manifest = await this.get(id);
    if (!manifest) return null;
    const path = join(this.paths.archives, `${manifest.id}.zip`);
    try {
      await stat(path);
      return path;
    } catch (error: unknown) {
      if (isFileNotFound(error)) return null;
      throw error;
    }
  }

  /** Return a cheap change fingerprint without reading user content into memory. */
  public async fingerprint(profile: Profile): Promise<string> {
    const dataPath = resolve(profile.dataPath);
    const root = await resolveProfileDataRoot(profile);
    let fileCount = 0;
    // Order-independent 256-bit accumulator of per-file (name, size, mtime)
    // hashes, so editing an older file without changing total bytes still moves
    // the fingerprint while stats remain parallel.
    const acc = new Uint32Array(8);
    const limiter = createIoLimiter(ioConcurrency());
    const rootNames = new Set<string>();
    const mix = (entry: string): void => { mixDigest(acc, entry); };
    const visitTree = async (treeRoot: string, current: string, prefix: string): Promise<void> => {
      const rel = current === treeRoot ? (prefix ? prefix.slice(0, -1) : DEFAULT_USER_HANDLE) : `${prefix}${relative(treeRoot, current).replaceAll('\\', '/')}`;
      let details;
      try {
        details = await limiter.run(() => lstat(current));
      } catch (error: unknown) {
        if (isVanishedError(error)) return;
        if (isFsError(error)) { mix(`M\0${rel}`); return; }
        throw error;
      }
      if (details.isSymbolicLink()) { mix(`M\0${rel}`); return; }
      if (!details.isDirectory()) {
        if (!details.isFile()) { mix(`M\0${rel}`); return; }
        if (prefix === '') rootNames.add(rel);
        fileCount += 1;
        mix(`F\0${rel}\0${details.size}\0${Math.floor(details.mtimeMs)}`);
        return;
      }
      let children: string[];
      try {
        children = await limiter.run(() => readdir(current));
      } catch (error: unknown) {
        if (isVanishedError(error)) return;
        if (isFsError(error)) { mix(`M\0${rel}`); return; }
        throw error;
      }
      await Promise.all(children.map((child) => visitTree(treeRoot, join(current, child), prefix)));
    };
    await visitTree(root, root, '');
    if (profile.layout === 'data' && root === join(dataPath, DEFAULT_USER_HANDLE)) {
      const other = await listOtherUserRoots(dataPath, limiter);
      for (const name of other.missing) mix(`M\0${name}`);
      await Promise.all(other.roots.map(({ path, prefix }) => visitTree(path, path, prefix)));
    }
    const configName = profile.configPath.toLowerCase().endsWith('.yml') ? 'config.yml' : 'config.yaml';
    if (!rootNames.has(configName)) {
      try {
        const configDetails = await limiter.run(() => lstat(profile.configPath));
        if (configDetails.isSymbolicLink() || !configDetails.isFile()) {
          mix(`M\0${configName}`);
        } else {
          fileCount += 1;
          mix(`F\0${configName}\0${configDetails.size}\0${Math.floor(configDetails.mtimeMs)}`);
        }
      } catch (error: unknown) {
        if (!isVanishedError(error)) {
          if (isFsError(error)) mix(`M\0${configName}`);
          else throw error;
        }
      }
    }
    const digest = Buffer.alloc(32);
    for (let index = 0; index < 8; index += 1) digest.writeUInt32LE(acc[index]!, index * 4);
    return createHash('sha256').update(`v2:${fileCount}:`, 'utf8').update(digest).digest('hex');
  }

  /**
   * Count chats, characters and total bytes on disk for `profile`.
   *
   * Walks the same tree a backup walks and counts through `describeContents` so
   * the summary agrees with `BackupContents` without a second set of rules.
   * Only lists directories and stats files; never reads file contents.
   *
   * `leaveOut` names the files a copy does not carry, so the size here is the
   * size a copy of it would have and the two can be held side by side.
   */
  public async summarize(profile: Profile, leaveOut: (name: string) => boolean = () => false): Promise<DataSummary> {
    const dataPath = resolve(profile.dataPath);
    const root = await resolveProfileDataRoot(profile);
    const names: string[] = [];
    const rootNames = new Set<string>();
    let sizeBytes = 0;
    const limiter = createIoLimiter(ioConcurrency());

    const recordFile = (rel: string, prefix: string, size: number): void => {
      if (prefix === '') rootNames.add(rel);
      names.push(rel);
      if (!leaveOut(rel)) sizeBytes += size;
    };

    const visitTree = async (treeRoot: string, current: string, prefix: string): Promise<void> => {
      let entries;
      try {
        entries = await limiter.run(() => readdir(current, { withFileTypes: true }));
      } catch (error: unknown) {
        if (isVanishedError(error) || isFsError(error)) return;
        throw error;
      }
      await Promise.all(entries.map(async (entry) => {
        const full = join(current, entry.name);
        if (entry.isSymbolicLink()) return;
        if (entry.isDirectory()) {
          await visitTree(treeRoot, full, prefix);
          return;
        }
        let details;
        try {
          details = await limiter.run(() => lstat(full));
        } catch (error: unknown) {
          if (isVanishedError(error) || isFsError(error)) return;
          throw error;
        }
        if (details.isSymbolicLink()) return;
        if (details.isDirectory()) {
          await visitTree(treeRoot, full, prefix);
          return;
        }
        if (!details.isFile()) return;
        const rel = `${prefix}${relative(treeRoot, full).replaceAll('\\', '/')}`;
        recordFile(rel, prefix, details.size);
      }));
    };

    const visitRoot = async (treeRoot: string, prefix: string): Promise<void> => {
      let details;
      try {
        details = await limiter.run(() => lstat(treeRoot));
      } catch (error: unknown) {
        if (isVanishedError(error) || isFsError(error)) return;
        throw error;
      }
      if (details.isSymbolicLink() || !details.isDirectory()) return;
      await visitTree(treeRoot, treeRoot, prefix);
    };

    await visitRoot(root, '');
    if (profile.layout === 'data' && root === join(dataPath, DEFAULT_USER_HANDLE)) {
      const other = await listOtherUserRoots(dataPath, limiter);
      await Promise.all(other.roots.map(({ path, prefix }) => visitRoot(path, prefix)));
    }

    const configName = profile.configPath.toLowerCase().endsWith('.yml') ? 'config.yml' : 'config.yaml';
    if (!rootNames.has(configName)) {
      try {
        const details = await limiter.run(() => lstat(profile.configPath));
        if (!details.isSymbolicLink() && details.isFile()) {
          recordFile(configName, '', details.size);
        }
      } catch (error: unknown) {
        if (!isVanishedError(error) && !isFsError(error)) throw error;
      }
    }

    const { chats, characters } = describeContents(names);
    return { chats, characters, sizeBytes };
  }

  /**
   * Every file an archive of this profile would hold, with where each one is.
   *
   * The incremental R2 backup walks the same tree the ZIP does, so that the two
   * cannot disagree about what a backup of this profile means - the difference
   * between them is what is sent, not what is included.
   */
  public async sources(profile: Profile): Promise<ArchiveSource[]> {
    return (await this.inventory(profile)).sources;
  }

  /**
   * `sources`, with the files that are there and cannot be put in a backup
   * named beside them. `linked` are the ones among those that are links: no
   * later try will read them, so they are no reason to try again.
   */
  public async inventory(profile: Profile): Promise<{ readonly sources: ArchiveSource[]; readonly missing: string[]; readonly linked: string[] }> {
    const { sources, missing, linked } = await collectInventory(profile);
    return { sources, missing, linked: [...linked] };
  }

  /** Where a name from a backup of this profile lives on this disk, another user's included. */
  public async pathOf(profile: Profile, name: string): Promise<string> {
    validateArchiveEntryName(name);
    const normalized = normalizeSeparators(name);
    if (isConfigName(normalized)) return resolve(profile.configPath);
    if (normalized.startsWith(OTHER_USERS_PREFIX)) return otherUserPath(resolve(profile.dataPath), normalized);
    return safePath(await resolveProfileDataRoot(profile), normalized);
  }

  public async create(profile: Profile, options: CreateBackupOptions = {}): Promise<BackupManifest> {
    if (this.saving) throw new BackupError('saver_mode', 'Local backups are off while saver mode is on');
    const release = await this.acquireOperation();
    try {
      return await this.createUnlocked(profile, options);
    } finally {
      release();
    }
  }

  /** Prevent a scheduled backup from racing a restore or another manual backup. */
  public isOperationRunning(): boolean { return this.pendingOperations > 0; }

  /** The directory the names in a profile's file list are relative to. */
  public async dataRoot(profile: Profile): Promise<string> {
    return await resolveProfileDataRoot(profile);
  }

  /**
   * Run something that rewrites the profile with the backup slot held.
   *
   * Preparing a legacy runtime rewrites the user directory, and persisting one
   * back deletes and rebuilds it outright. A scheduled backup reading that tree
   * at the same time watched its own file list evaporate under it. Taking the
   * slot backups and restores take means the two cannot overlap in either
   * order, rather than only when the backup happens to start second.
   */
  public async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const release = await this.acquireOperation();
    try {
      return await operation();
    } finally {
      release();
    }
  }

  /**
   * Send a copy of the profile somewhere without holding the slot.
   *
   * Sending can take many minutes, and nobody should wait that long to have
   * other data put in place. So it is stopped instead: `work` gets a signal,
   * and whatever rewrites the profile waits only until it has let go.
   */
  public async send<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const run = work(stop.signal);
    const sending = { stop, done: run.then(() => undefined, () => undefined) };
    this.sends.add(sending);
    try { return await run; } finally { this.sends.delete(sending); }
  }

  /** Stop what is being sent and wait until it has let go of the profile. */
  public async stopSending(): Promise<void> {
    const sends = [...this.sends];
    for (const sending of sends) sending.stop.abort();
    await Promise.all(sends.map((sending) => sending.done));
  }

  /**
   * Claim the operation slot before the work that needs it starts.
   *
   * A restore stops SillyTavern, reads the archive and only then asks for a
   * safety copy. The scheduler ticks every minute, and in that gap it saw an
   * idle store and started a full backup - which the restore then queued
   * behind. Reserving first closes the gap; the returned function releases it.
   */
  public reserve(): () => void {
    this.pendingOperations += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pendingOperations -= 1;
    };
  }

  /**
   * Guarantee a recoverable copy of the profile without necessarily writing one.
   *
   * A restore has to be undoable, but if the newest backup still matches the
   * profile byte for byte then it already is that copy, and reading every file
   * again to produce an identical archive is pure cost - on a hosted volume it
   * is minutes of it. Comparing fingerprints is one metadata pass instead.
   */
  public async createSafetyCopy(profile: Profile, options: CreateBackupOptions = {}): Promise<BackupManifest> {
    const release = await this.acquireOperation();
    try {
      const fingerprint = await this.fingerprint(profile);
      const candidate = (await this.load())
        .filter((manifest) =>
          manifest.profileId === profile.id &&
          manifest.source === 'created' &&
          manifest.fingerprint === fingerprint &&
          (manifest.contents?.missing.count ?? 0) === 0,
        )
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
      if (candidate && await this.getArchivePath(candidate.id)) {
        this.logger(logEvent('backup.reusingSafetyCopy', `[backup] reusing ${candidate.name} as the safety copy; the profile has not changed since it was written`, { name: candidate.name }));
        return candidate;
      }
      return await this.createUnlocked(profile, options, true);
    } finally {
      release();
    }
  }

  private async createUnlocked(profile: Profile, options: CreateBackupOptions = {}, requireComplete = false): Promise<BackupManifest> {
    const id = randomUUID();
    const createdAt = this.now().toISOString();
    const fingerprint = await this.fingerprint(profile);
    // Keep the temporary archive beside its final target. A container often
    // has /tmp on a different filesystem from its persistent /data volume;
    // writing there would make the final rename fail with EXDEV.
    const temporary = join(this.paths.archives, `.${id}.zip.tmp`);
    const target = join(this.paths.archives, `${id}.zip`);
    await mkdir(this.paths.tmp, { recursive: true });
    await mkdir(this.paths.archives, { recursive: true });
    let writer: ZipWriter | null = null;
    try {
      const { sources, missing, linked } = await collectInventory(profile);
      // A link is left out and said to be, but a restore leaves it alone too,
      // so it is no reason to refuse the copy that guards one.
      const unreadable = missing.filter((name) => !linked.has(name));
      if (requireComplete && unreadable.length > 0) {
        throw new BackupError('incomplete_backup', `Safety copy could not read ${unreadable.length} file(s), starting with ${unreadable[0]}`);
      }
      writer = new ZipWriter(temporary);
      let completed = 0;
      const vanished: string[] = [];
      const writtenNames: string[] = [];
      for (const source of sources) {
        throwIfStopped(options.signal);
        const outcome = await writer.addFile(source.name, source.path);
        if (outcome === 'added') writtenNames.push(source.name);
        else if (outcome === 'vanished') vanished.push(source.name);
        else unreadable.push(source.name);
        completed += 1;
        options.onProgress?.({ completed, total: sources.length });
      }
      if (requireComplete && unreadable.length > 0) {
        throw new BackupError('incomplete_backup', `Safety copy could not read ${unreadable.length} file(s), starting with ${unreadable[0]}`);
      }
      if (vanished.length > 0) this.logger(logEvent('backup.skippedMissingFiles', `[backup] skipped ${vanished.length} file(s) removed while the backup was running, starting with ${vanished[0]}`, { count: vanished.length, first: vanished[0] ?? '' }));
      const archive = await writer.finish();
      writer = null;
      if (archive.entries.length !== writtenNames.length) {
        throw new BackupError('backup_verify_failed', `Backup verification failed: expected ${writtenNames.length} entries, wrote ${archive.entries.length}`);
      }
      await verifyArchive(temporary, archive.entries);
      await rename(temporary, target);
      const plugins = await listServerPlugins(profile.runtimePath);
      const contents = describeContents(archive.entries.map((entry) => entry.name), [...linked, ...unreadable], plugins);
      const manifest: BackupManifest = {
        schemaVersion: BACKUP_SCHEMA_VERSION,
        id,
        name: normalizeBackupName(options.name, profile.name, createdAt, options.kind ?? 'manual'),
        createdAt,
        profileId: profile.id,
        profileName: profile.name,
        layout: profile.layout,
        sizeBytes: archive.sizeBytes,
        checksumSha256: archive.checksumSha256,
        fileCount: archive.entries.length,
        kind: options.kind ?? 'manual',
        ...(options.name?.trim() ? {} : { autoNamed: true }),
        ...(normalizeBackupNote(options.note) ? { note: normalizeBackupNote(options.note) } : {}),
        source: 'created',
        // Left off when a file could not be read, so the next scheduled run
        // tries again even if nothing changes.
        ...(unreadable.length === 0 ? { fingerprint } : {}),
        contents,
      };
      await this.save([...await this.load(), manifest]);
      this.logger(logEvent('backup.created', `[backup] created ${manifest.name} (${manifest.fileCount} files)`, { name: manifest.name, files: manifest.fileCount }));
      await this.pruneCreated(profile.id);
      return { ...manifest };
    } catch (error) {
      await writer?.abort();
      await rm(temporary, { force: true });
      throw error;
    }
  }

  /**
   * Drop the archives this manager wrote that a newer one supersedes.
   *
   * The scheduler writes one whenever the data changes and a restore writes
   * another before it touches anything, and nothing removed them - a profile of
   * a couple of gigabytes turned into tens of them inside a day.
   *
   * Each kind is kept by its own rule, because they were all kept by one: the
   * newest archive of any kind survived, so the automatic backup taken half an
   * hour after a backup somebody took on purpose deleted it.
   *
   *   - Manual backups are the operator's, and only the operator removes them.
   *     So are uploads and recovery points brought back from R2.
   *   - Automatic backups keep the newest `STM_LOCAL_BACKUPS` (one by default).
   *   - Safety copies - before a restore, before a profile switch - keep the
   *     newest one, the undo for the last such change, and even that goes once
   *     it is a week old and a newer backup exists to fall back on.
   */
  public async pruneCreated(profileId: string): Promise<number> {
    const manifests = await this.load();
    const newestFirst = manifests
      .filter((manifest) => manifest.profileId === profileId && manifest.source === 'created')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const scheduled = newestFirst.filter((manifest) => backupKind(manifest) === 'scheduled');
    const safety = newestFirst.filter((manifest) => { const kind = backupKind(manifest); return kind === 'before-restore' || kind === 'before-switch'; });
    const now = this.now().getTime();
    const expired = safety.filter((manifest, index) => {
      if (index > 0) return true;
      const newer = newestFirst.some((other) => other.createdAt > manifest.createdAt);
      return newer && now - Date.parse(manifest.createdAt) > SAFETY_COPY_MAX_AGE_MS;
    });
    // Never the archive something is reading: a sweep that removes it turns
    // the restore that asked for it into a missing file.
    // Nor the last one that has everything, while the ones after it are short.
    const whole = (manifest: BackupManifest): boolean => (manifest.contents?.missing.count ?? 0) === 0;
    const lastWhole = newestFirst.find(whole);
    const superseded = [...scheduled.slice(localRetention()), ...expired].filter((manifest) => !this.inUse.has(manifest.id) && manifest !== lastWhole);
    if (superseded.length === 0) return 0;
    const removed = new Set(superseded.map((manifest) => manifest.id));
    // Leave the library first: an interrupted sweep should leave a stray file,
    // never an entry pointing at an archive that is no longer there.
    await this.save(manifests.filter((manifest) => !removed.has(manifest.id)));
    await runPooled(superseded, ioConcurrency(), async (manifest) => { await rm(join(this.paths.archives, `${manifest.id}.zip`), { force: true }); });
    this.logger(logEvent('backup.removedSuperseded', `[backup] removed ${superseded.length} superseded backup(s)`, { count: superseded.length }));
    return superseded.length;
  }

  /** Move an uploaded archive into the active profile's durable library. */
  public async importArchive(profile: Profile, archivePath: string, originalName?: string, options: { readonly kind?: 'r2' | 'uploaded'; readonly remote?: R2ConnectionMode; readonly takenAt?: string } = {}): Promise<{ manifest: BackupManifest; preview: RestorePreview }> {
    const id = randomUUID();
    const createdAt = this.now().toISOString();
    const preview = await this.preview(archivePath, profile.layout);
    const details = await stat(archivePath);
    const target = join(this.paths.archives, `${id}.zip`);
    await mkdir(this.paths.archives, { recursive: true });
    await moveArchive(archivePath, target);
    const manifest: BackupManifest = {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      id,
      name: normalizeBackupName(originalName, profile.name, options.takenAt ?? createdAt, options.kind === 'r2' ? 'r2' : 'manual', options.kind === 'r2' && options.remote ? REMOTE_NAME_SLUG[options.remote] : undefined),
      createdAt,
      profileId: profile.id,
      profileName: profile.name,
      layout: profile.layout,
      sizeBytes: details.size,
      checksumSha256: await checksumFile(target),
      fileCount: preview.fileCount,
      source: 'uploaded',
      kind: options.kind ?? 'uploaded',
      ...(options.kind === 'r2' && !originalName?.trim() ? { autoNamed: true } : {}),
      ...(options.kind === 'r2' && options.remote ? { remote: options.remote } : {}),
      contents: describeContents(preview.files.map((file) => file.name)),
    };
    await this.save([...await this.load(), manifest]);
    this.logger(logEvent('backup.imported', `[backup] imported ${manifest.name} (${manifest.fileCount} files)`, { name: manifest.name, files: manifest.fileCount }));
    return { manifest: { ...manifest }, preview };
  }

  /**
   * Build an archive out of content that is not on this disk, and shelve it.
   *
   * A recovery point pulled back from R2 lands in the same library as anything
   * else, so restoring it is the path that already exists: the same validation,
   * the same preview, the same safety snapshot, the same merge-or-replace
   * choice. Nothing about restoring has to know where an archive came from.
   */
  public async importFromEntries(profile: Profile, options: ImportEntriesOptions): Promise<{ manifest: BackupManifest; preview: RestorePreview }> {
    await mkdir(this.paths.tmp, { recursive: true });
    // Beside its final target, because /tmp is often a different filesystem
    // from the persistent volume and the move would fail with EXDEV.
    await mkdir(this.paths.archives, { recursive: true });
    const temporary = join(this.paths.archives, `.${randomUUID()}.zip.tmp`);
    let writer: ZipWriter | null = null;
    try {
      writer = new ZipWriter(temporary);
      let completed = 0;
      for await (const entry of options.entries) {
        throwIfStopped(options.signal);
        await writer.addStream(entry.name, entry.body, entry.sizeBytes);
        completed += 1;
        options.onProgress?.({ completed, total: options.total ?? completed });
      }
      const archive = await writer.finish();
      writer = null;
      await verifyArchive(temporary, archive.entries);
      return await this.importArchive(profile, temporary, options.name, { ...(options.kind ? { kind: options.kind } : {}), ...(options.remote ? { remote: options.remote } : {}), ...(options.takenAt ? { takenAt: options.takenAt } : {}) });
    } catch (error) {
      await writer?.abort();
      await rm(temporary, { force: true });
      throw error;
    }
  }

  /**
   * Call a safety copy what it turned out to be: an ordinary automatic backup.
   *
   * A restore that stopped before writing anything, or that was put back after
   * being stopped, leaves the profile exactly as its safety copy holds it. The
   * copy then guards nothing, and left as a safety copy it would sit in the
   * library beside the automatic backups that follow. As an automatic backup
   * it is the newest one, and the next one supersedes it.
   */
  public async reclassifyAsScheduled(id: string): Promise<void> {
    const manifests = await this.load();
    const current = manifests.find((manifest) => manifest.id === id);
    if (!current || current.source !== 'created') return;
    const kind = backupKind(current);
    if (kind !== 'before-restore' && kind !== 'before-switch') return;
    const next: BackupManifest = { ...current, kind: 'scheduled', ...(current.autoNamed ? { name: normalizeBackupName(undefined, current.profileName, current.createdAt, 'scheduled') } : {}) };
    await this.save(manifests.map((manifest) => manifest.id === id ? next : manifest));
    await this.pruneCreated(current.profileId);
  }

  /**
   * Keep the safety copy of a restore for good, for `purpose`.
   *
   * A safety copy is the undo for the last restore only, and goes with the
   * next one or after a week. The copy taken before a SillyTavern moved in
   * from elsewhere is the reader's way back to what they had, however long
   * they take to notice they wanted it, so it becomes a backup of theirs:
   * kept until they remove it. Its name is the manager's, so the panel says
   * what it is in the reader's language. A copy somebody already named - an
   * unchanged profile reuses its newest backup - keeps that name.
   */
  public async keep(id: string, purpose: BackupPurpose): Promise<BackupManifest | null> {
    const manifests = await this.load();
    const current = manifests.find((manifest) => manifest.id === id);
    if (!current || current.source !== 'created') return null;
    if (backupKind(current) === 'manual' && !current.autoNamed) return { ...current };
    const next: BackupManifest = { ...current, kind: 'manual', autoNamed: true, purpose, name: normalizeBackupName(defaultBackupName(current.profileName, 'manual', new Date(current.createdAt), purpose), current.profileName, current.createdAt, 'manual') };
    await this.save(manifests.map((manifest) => manifest.id === id ? next : manifest));
    this.logger(logEvent('backup.kept', `[backup] kept ${current.name} as ${next.name}`, { from: current.name, to: next.name }));
    return { ...next };
  }

  public async rename(id: string, name: string): Promise<BackupManifest> {
    const manifests = await this.load();
    const current = manifests.find((manifest) => manifest.id === id);
    if (!current) throw new BackupError('backup_not_found', 'Backup not found');
    const { autoNamed: _auto, ...named } = current;
    const next = { ...named, name: normalizeBackupName(name, current.profileName, current.createdAt, 'manual') };
    await this.save(manifests.map((manifest) => manifest.id === id ? next : manifest));
    this.logger(logEvent('backup.renamed', `[backup] renamed ${current.name} to ${next.name}`, { from: current.name, to: next.name }));
    return { ...next };
  }

  public async remove(id: string): Promise<void> {
    const manifests = await this.load();
    if (!manifests.some((manifest) => manifest.id === id)) throw new BackupError('backup_not_found', 'Backup not found');
    await rm(join(this.paths.archives, `${id}.zip`), { force: true });
    await this.save(manifests.filter((manifest) => manifest.id !== id));
    this.logger(logEvent('backup.deleted', `[backup] deleted ${id}`, { id }));
  }

  public async preview(archivePath: string, fallbackLayout: ProfileLayout = 'data'): Promise<RestorePreview> {
    const entries = await readZipDirectory(archivePath);
    return previewEntries(entries, fallbackLayout);
  }

  public async restore(profile: Profile, archivePath: string, options: RestoreOptions): Promise<RestorePreview> {
    const release = await this.acquireForRewrite();
    try {
      return await this.restoreUnlocked(profile, archivePath, options);
    } finally {
      release();
    }
  }

  /**
   * Write the archive straight into the profile.
   *
   * An earlier version extracted into a staging directory and then renamed the
   * result into place, on the assumption that rename is a metadata operation.
   * On a hosted network volume it is not: renaming a directory of 9,000 files on
   * /mnt/workspace measured 757 seconds, the same order as copying it. Staging
   * therefore cost a second full pass over the data and bought nothing, so
   * entries now go to their final path on the first and only pass.
   *
   * A replace no longer clears the profile first either. Most of the paths in
   * the archive are paths the profile already has, and overwriting them is one
   * operation where deleting and rewriting is two. Only the files the archive
   * does not mention have to be removed, and that set is normally small.
   */
  private async restoreUnlocked(profile: Profile, archivePath: string, options: RestoreOptions): Promise<RestorePreview> {
    throwIfStopped(options.signal);
    // An archive that has gone between being chosen and being read is a
    // sentence, not a filesystem error code from a path nobody recognises.
    const entries = await readZipDirectory(archivePath).catch((error: unknown) => {
      if (isFileNotFound(error)) throw new BackupError('backup_archive_missing', 'That backup is no longer in the library');
      throw error;
    });
    return await this.restorePlanned(profile, entries, options, (plan) => extractPlan(archivePath, plan, options));
  }

  /**
   * Open a restore of a zip that is still in the browser; see `ArchiveStream`.
   *
   * `tail` is the archive from its central directory to its end. Everything a
   * preview checks is checked here, before anything is stopped or written.
   */
  public async openStream(tail: Buffer, archiveSize: number, fallbackLayout: ProfileLayout = 'data'): Promise<ArchiveStream> {
    if (!Number.isSafeInteger(archiveSize) || archiveSize <= 0) throw new BackupError('invalid_archive', 'The size of the uploaded ZIP is missing');
    const entries = await parseStreamDirectory(tail, archiveSize);
    const preview = previewEntries(entries, fallbackLayout);
    for (const entry of entries) {
      if (!entry.directory && entry.compression !== 0 && entry.compression !== 8) throw new BackupError('unsupported_archive', `ZIP compression ${entry.compression} is not supported`);
    }
    if (this.streams.size >= MAX_OPEN_STREAMS) throw new BackupError('upload_busy', 'Too many uploads are open at once; finish or cancel one first');
    let id = '';
    const stream = new ArchiveStream(archiveSize, entries, preview, () => { this.streams.delete(id); });
    id = stream.id;
    this.streams.set(id, stream);
    return stream;
  }

  public getStream(id: string): ArchiveStream | null {
    return this.streams.get(id) ?? null;
  }

  /**
   * Restore the zip a stream is carrying, as its bytes arrive.
   *
   * The same checks, plan and order as any other restore; the difference is
   * only that each file is written when the upload reaches it.
   */
  public async restoreStream(profile: Profile, stream: ArchiveStream, options: RestoreOptions): Promise<RestorePreview> {
    const release = await this.acquireForRewrite();
    try {
      throwIfStopped(options.signal);
      return await this.restorePlanned(profile, stream.entries, options, (plan) => stream.receive(plan, options));
    } catch (error: unknown) {
      stream.fail(error instanceof Error ? error : new Error('The restore failed'));
      throw error;
    } finally {
      release();
    }
  }

  /**
   * How much a restore would add to this profile, before anything is written.
   *
   * Asked in saver mode, of whatever the restore is going to read: an archive
   * in the library, a streamed upload, or the files of a recovery point.
   */
  public async estimate(profile: Profile, source: RestoreSource, mode: RestoreMode): Promise<RestoreEstimate> {
    const entries = await entriesOf(source);
    const dataPath = resolve(profile.dataPath);
    const dataDestination = await resolveProfileDataRoot(profile);
    const configPath = resolve(profile.configPath);
    const plan = planEntries(entries, { dataDestination, dataPath, configPath });
    let incomingBytes = 0;
    let junkBytes = 0;
    let junkFiles = 0;
    for (const item of plan) {
      incomingBytes += item.entry.uncompressedSize;
      if (isJunk(backupRelativeName(dataDestination, dataPath, configPath, item.target))) { junkBytes += item.entry.uncompressedSize; junkFiles += 1; }
    }
    // A replace leaves nothing of the profile (or of any other user the backup
    // includes) but what it writes, so all of that is freed; a merge frees only
    // what it overwrites.
    let freedBytes = 0;
    if (mode === 'replace') {
      freedBytes = await treeBytes(dataDestination, dataDestination === dataPath);
      for (const handle of otherHandlesInPlan(plan, dataDestination, dataPath, configPath)) {
        freedBytes += await treeBytes(join(dataPath, handle), false);
      }
    } else {
      freedBytes = await sizesOf(plan.map((item) => item.target));
    }
    return { incomingBytes, junkBytes, junkFiles, freedBytes };
  }

  /**
   * What a replace would take away from this profile; see `RestoreLosses`.
   *
   * The same list a replace deletes, read the same way, before anything is
   * stopped. Junk is left out of it: losing an extension's git history is not
   * losing the extension.
   */
  public async losses(profile: Profile, source: RestoreSource): Promise<RestoreLosses> {
    const entries = await entriesOf(source);
    const dataPath = resolve(profile.dataPath);
    const dataDestination = await resolveProfileDataRoot(profile);
    const configPath = resolve(profile.configPath);
    const plan = planEntries(entries, { dataDestination, dataPath, configPath });
    const obsolete = await collectAllObsolete(dataDestination, dataPath, otherHandlesInPlan(plan, dataDestination, dataPath, configPath), new Set(plan.map((item) => item.target)));
    const kept = new Set<string>();
    for (const item of plan) {
      const name = backupRelativeName(dataDestination, dataPath, configPath, item.target);
      const extension = extensionOf(name);
      if (extension && !isJunk(name)) kept.add(extension.key);
    }
    const lost = obsolete.filter((path) => !isJunk(backupRelativeName(dataDestination, dataPath, configPath, path)));
    const extensions = new Set<string>();
    for (const path of lost) {
      const extension = extensionOf(backupRelativeName(dataDestination, dataPath, configPath, path));
      if (extension && !kept.has(extension.key)) extensions.add(extension.name);
    }
    return { files: lost.length, bytes: await sizesOf(lost), extensions: [...extensions].sort((left, right) => left.localeCompare(right)) };
  }

  /** What restoring these files would do, the way `preview` says it of a zip. */
  public previewFiles(files: readonly RestoreFile[], fallbackLayout: ProfileLayout = 'data'): RestorePreview {
    return previewEntries(files.map(fileEntry), fallbackLayout);
  }

  /**
   * Restore files that arrive from somewhere other than a zip on this disk.
   *
   * A recovery point in R2 used to be rebuilt into a zip in the library and
   * restored from there, which put the profile on the disk twice - the zip and
   * the files - on a machine that may have room for it once. Each file here is
   * written to its place as its bytes arrive, and nothing else is kept.
   *
   * The checks are the zip's: the same names refused, the same shape read, the
   * same refusal of something that is not a profile unless forced.
   */
  public async restoreFiles(profile: Profile, options: RestoreFilesOptions): Promise<RestorePreview> {
    const release = await this.acquireForRewrite();
    try {
      throwIfStopped(options.signal);
      const byName = new Map(options.files.map((file) => [file.name, file]));
      return await this.restorePlanned(profile, options.files.map(fileEntry), options, (plan) => writePlan(plan, (entry) => options.open(byName.get(entry.name)!), options));
    } finally {
      release();
    }
  }

  /** The data the last replace took out of this profile, or null. */
  public async kept(profile: Profile): Promise<KeptData | null> {
    return await readKeptData(this.swapContext(profile));
  }

  /** Exchange the kept data with what is in use. The caller has stopped SillyTavern. */
  public async exchangeKept(profile: Profile): Promise<KeptData> {
    const release = await this.acquireForRewrite();
    try {
      return await exchangeKeptSwap(this.swapContext(profile));
    } finally {
      release();
    }
  }

  /** Delete the kept data; false when there was none. */
  public async dropKept(profile: Profile): Promise<boolean> {
    const release = await this.acquireOperation();
    try {
      return await dropKeptSwap(this.swapContext(profile));
    } finally {
      release();
    }
  }

  /**
   * Finish what a stopped manager left halfway, before SillyTavern starts.
   *
   * `finished` completed an exchange that was under way, `discarded` removed a
   * half-written copy that never went into use. Kept data past its week goes.
   * With `inUse`, SillyTavern may be running and the profile itself is left be.
   */
  public async settleKept(profile: Profile, options: { readonly inUse?: boolean } = {}): Promise<'nothing' | 'finished' | 'discarded'> {
    const release = await this.acquireOperation();
    try {
      return await settleKeptSwap({ ...this.swapContext(profile), ...(options.inUse ? { inUse: true } : {}) });
    } finally {
      release();
    }
  }

  private swapContext(profile: Profile): SwapContext {
    return {
      profile,
      now: this.now,
      logger: this.logger,
      trackCleanup: (path) => this.trackCleanup(path),
      maxAgeMs: SAFETY_COPY_MAX_AGE_MS,
    };
  }

  private async restorePlanned<T extends EntryInfo>(profile: Profile, entries: readonly T[], options: RestoreOptions, write: (plan: readonly PlannedEntry<T>[]) => Promise<void>): Promise<RestorePreview> {
    const preview = previewEntries(entries, profile.layout, options.caseInsensitive);
    // The one moment that cannot be undone, and the last place to ask. A
    // replace deletes what the archive does not mention, so an archive that is
    // not a profile does not restore a profile - it empties one.
    if (!preview.recognized && !options.force) {
      throw new BackupError('unrecognized_archive', 'This archive holds none of the folders a SillyTavern profile usually has');
    }
    const dataPath = resolve(profile.dataPath);
    const dataDestination = await resolveProfileDataRoot(profile);
    const configPath = resolve(profile.configPath);
    const everything = planEntries(entries, { dataDestination, dataPath, configPath, ...(options.caseInsensitive !== undefined ? { caseInsensitive: options.caseInsensitive } : {}) });
    const plan = options.trim ? everything.filter((item) => !isJunk(backupRelativeName(dataDestination, dataPath, configPath, item.target))) : everything;
    if (plan.length < everything.length) this.logger(logEvent('backup.trimmedJunk', `[backup] leaving out ${everything.length - plan.length} file(s) SillyTavern can do without`, { count: everything.length - plan.length }));
    const otherHandles = otherHandlesInPlan(everything, dataDestination, dataPath, configPath);
    if (options.swap && profile.layout === 'data' && !this.saving) {
      return await this.restoreWithSwap(profile, preview, dataPath, dataDestination, configPath, everything, plan, otherHandles, options, write);
    }
    const keep = new Set(plan.map((item) => item.target));
    // Read the profile's current contents before writing, so a replace knows
    // which of its files the archive is not going to overwrite.
    const listed = options.mode === 'replace'
      ? await this.timed(logEvent('backup.phaseListedObsolete', 'listed files the backup does not contain'), () => collectAllObsolete(dataDestination, dataPath, otherHandles, keep))
      : [];
    const nameOf = (target: string): string => backupRelativeName(dataDestination, dataPath, configPath, target);
    const carried = new Set(everything.map((item) => leftOutFolder(nameOf(item.target))));
    const obsolete = options.trim ? listed : listed.filter((target) => {
      const folder = leftOutFolder(nameOf(target));
      return folder === null || carried.has(folder);
    });
    await mkdir(dataDestination, { recursive: true });
    // Staging directories from older versions are pure waste now; sweep any the
    // upgrade left behind rather than leaving them to confuse SillyTavern.
    await this.sweepAbandonedStaging(resolve(dataDestination, '..'));
    const removeObsolete = async (): Promise<void> => {
      if (obsolete.length === 0) return;
      options.onStatus?.(logEvent('restore.removingObsolete', 'Removing files the backup does not contain'));
      await this.timed(logEvent('backup.phaseRemovedObsolete', `removed ${obsolete.length} files the backup does not contain`, { count: obsolete.length }), () => removeAll(obsolete));
    };
    // In saver mode the files a replace is going to delete go first, so the
    // room they take is free before the new files need it. Either order ends
    // with the same profile; this one never holds both at once.
    if (this.saving) await removeObsolete();
    // And the room is asked about again with them gone, rather than taken on
    // the estimate's word; see `roomCheck` in the manager.
    if (this.saving && options.recheck) {
      const incomingBytes = plan.reduce((total, item) => total + item.entry.uncompressedSize, 0);
      await options.recheck(Math.max(0, incomingBytes - await sizesOf(plan.map((item) => item.target))));
    }
    options.onStatus?.(logEvent('restore.restoringFiles', 'Restoring files'));
    this.logger(logEvent('backup.restoring', `[backup] restoring ${plan.length} files into ${dataDestination}`, { count: plan.length, path: dataDestination }));
    await this.timed(logEvent('backup.phaseWroteFiles', `wrote ${plan.length} files`, { count: plan.length }), () => write(plan));
    if (!this.saving) await removeObsolete();
    if (options.mode === 'replace') {
      await pruneEmptyDirectories(dataDestination, dataDestination === dataPath);
      for (const handle of otherHandles) await pruneEmptyDirectories(join(dataPath, handle), false);
    }
    options.onStatus?.(logEvent('restore.finalizing', 'Finalizing restored data'));
    const targetLabel = profile.layout === 'data' ? relative(resolve(profile.dataPath), dataDestination).replaceAll('\\', '/') || '.' : 'public/';
    this.logger(logEvent('backup.restored', `[backup] restored ${plan.length} files to ${profile.name}/${targetLabel} (${options.mode})`, { count: plan.length, profile: profile.name, target: targetLabel, mode: options.mode }));
    return preview;
  }

  private async restoreWithSwap<T extends EntryInfo>(
    profile: Profile,
    preview: RestorePreview,
    dataPath: string,
    dataDestination: string,
    configPath: string,
    everything: readonly PlannedEntry<T>[],
    plan: readonly PlannedEntry<T>[],
    otherHandles: readonly string[],
    options: RestoreOptions,
    write: (plan: readonly PlannedEntry<T>[]) => Promise<void>,
  ): Promise<RestorePreview> {
    throwIfStopped(options.signal);
    const primaryRoot = relative(dataPath, dataDestination).replaceAll('\\', '/');
    const roots = [primaryRoot, ...otherHandles];
    const leave = options.mode === 'replace' && !options.trim
      ? computeLeaveFolders(everything, roots, dataDestination, dataPath, configPath)
      : [];
    const initialUnits = options.mode === 'merge'
      ? plan.map((item) => unitPathForTarget(item.target, dataPath, configPath))
      : [];

    const prepared = await prepareSwap(this.swapContext(profile), {
      mode: options.mode,
      roots,
      leave,
      initialUnits,
    });

    let exchanged = false;
    let stuck = false;
    try {
      const stagedPlan = plan.map((item) => ({
        entry: item.entry,
        target: prepared.targetFor(item.target),
      }));
      options.onStatus?.(logEvent('restore.restoringFiles', 'Restoring files'));
      this.logger(logEvent('backup.restoring', `[backup] restoring ${plan.length} files into ${dataDestination}`, { count: plan.length, path: dataDestination }));
      await this.timed(logEvent('backup.phaseWroteFiles', `wrote ${plan.length} files`, { count: plan.length }), () => write(stagedPlan));
      throwIfStopped(options.signal);
      await prepared.markReady();

      const exchange = async (): Promise<void> => {
        if (exchanged) return;
        throwIfStopped(options.signal);
        try {
          await prepared.exchange();
          exchanged = true;
        } catch (error: unknown) {
          if (error instanceof BackupError && error.code === 'exchange_stuck') stuck = true;
          throw error;
        }
      };

      await options.swap!(exchange);
      if (!exchanged) {
        throw new BackupError('swap_not_run', 'Restore swap callback returned without exchanging data');
      }
    } catch (error: unknown) {
      if (!exchanged && !stuck) {
        await prepared.discard().catch(() => undefined);
      }
      throw error;
    }

    options.onStatus?.(logEvent('restore.finalizing', 'Finalizing restored data'));
    const targetLabel = relative(dataPath, dataDestination).replaceAll('\\', '/') || '.';
    this.logger(logEvent('backup.restored', `[backup] restored ${plan.length} files to ${profile.name}/${targetLabel} (${options.mode})`, { count: plan.length, profile: profile.name, target: targetLabel, mode: options.mode }));
    return preview;
  }

  private trackCleanup(path: string): void {
    this.cleanupTail = this.cleanupTail
      .then(() => removeTree(path))
      .catch((error: unknown) => { const reason = error instanceof Error ? error.message : 'unknown error'; this.logger(logEvent('backup.deferredCleanupFailed', `[backup] deferred cleanup failed for ${path}: ${reason}`, { path, reason })); });
  }

  /**
   * Drop the manifest list held in memory; see ProfileStore.forget.
   *
   * A reset deletes the archives, and a store still holding their manifests
   * would offer to restore files that are not there any more.
   */
  public async forget(): Promise<void> {
    // A write that failed was for files that are gone; it must not stop the forgetting.
    await this.writeQueue.catch(() => undefined);
    this.manifests = null;
    this.scheduleState = null;
    this.indexLost = false;
  }

  /** Wait for background deletions. Tests and shutdown need a quiet filesystem. */
  public async settle(): Promise<void> {
    await Promise.all([this.cleanupTail, this.writeQueue.catch(() => undefined)]);
  }

  /**
   * Run a restore phase and log how long it took.
   *
   * A hosted volume's speed varies by an order of magnitude between runs, so
   * the only way to know which phase to work on next is to measure each one on
   * the machine that is actually slow.
   */
  private async timed<T>(phase: LogEvent, operation: () => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    try {
      return await operation();
    } finally {
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
      this.logger(logEvent(phase.code, `[backup] ${phase.message} in ${seconds}s`, { ...phase.params, seconds }));
    }
  }

  /** Remove staging and trash directories a previous run could not finish. */
  private async sweepAbandonedStaging(root: string): Promise<void> {
    let names: string[];
    try {
      names = await readdir(root);
    } catch (error: unknown) {
      if (isFileNotFound(error)) return;
      throw error;
    }
    for (const name of names) {
      if (name.startsWith(STAGING_PREFIX) || name.startsWith(TRASH_PREFIX)) this.trackCleanup(join(root, name));
    }
  }

  /** The slot for something that puts other data in the profile. */
  private async acquireForRewrite(): Promise<() => void> {
    const release = await this.acquireOperation();
    await this.stopSending();
    return release;
  }

  private async acquireOperation(): Promise<() => void> {
    this.pendingOperations += 1;
    const previous = this.operationTail;
    let releaseQueue!: () => void;
    this.operationTail = new Promise<void>((resolvePromise) => { releaseQueue = resolvePromise; });
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pendingOperations -= 1;
      releaseQueue();
    };
  }

  /** Store an uploaded ZIP outside the archive library until preview/restore finishes. */
  public async saveUpload(stream: AsyncIterable<Uint8Array>): Promise<string> {
    const target = join(this.paths.tmp, `upload-${randomUUID()}.zip`);
    await mkdir(this.paths.tmp, { recursive: true });
    try {
      await pipeline(Readable.from(stream), createWriteStream(target, { mode: 0o600 }));
      return target;
    } catch (error) {
      await rm(target, { force: true });
      throw error;
    }
  }

  /**
   * Append one bounded upload chunk. A hosting proxy in front of this console
   * may reject large single
   * request bodies, so the panel sends a ZIP as a sequence of chunks. State is
   * persisted beside the part file so a manager restart cannot silently join
   * chunks in the wrong order.
   *
   * A chunk that breaks off part way - a dropped connection, a stopped proxy -
   * is rolled back to the chunks before it rather than taking the upload with
   * it, so the sender can send that chunk again, or ask `uploadProgress` where
   * to carry on from.
   *
   * One chunk of an upload is written at a time, and a new one replaces any
   * still being written: the sender only tries again once it has given up on
   * the last try, whose connection may have died without closing and would
   * otherwise hold the upload for as long as the server waits on a request.
   * That try is stopped and rolled back before the new one starts.
   */
  public async appendUploadChunk(uploadId: string, index: number, stream: AsyncIterable<Uint8Array>): Promise<{ index: number; bytes: number; totalBytes: number }> {
    validateUploadId(uploadId);
    if (!Number.isSafeInteger(index) || index < 0) throw new BackupError('invalid_upload_chunk', 'The upload chunk index is invalid');
    const previous = this.appending.get(uploadId);
    previous?.stop.abort();
    const stop = new AbortController();
    const done = (previous?.done ?? Promise.resolve()).catch(() => undefined).then(() => this.appendChunk(uploadId, index, stream, stop.signal));
    const entry = { done, stop };
    this.appending.set(uploadId, entry);
    try {
      return await done;
    } finally {
      if (this.appending.get(uploadId) === entry) this.appending.delete(uploadId);
    }
  }

  /**
   * How far a chunked upload has got: the index of the chunk it takes next and
   * the bytes it holds. Null when there is no such upload, or nothing of it
   * was kept. Asked by a sender that has given up on the chunk it was
   * sending, so a chunk still being written is stopped and rolled back first.
   */
  public async uploadProgress(uploadId: string): Promise<{ nextIndex: number; bytes: number } | null> {
    validateUploadId(uploadId);
    const writing = this.appending.get(uploadId);
    writing?.stop.abort();
    await writing?.done.catch(() => undefined);
    const state = await this.readUploadState(this.uploadStatePath(uploadId));
    return state ? { nextIndex: state.nextIndex, bytes: state.bytes } : null;
  }

  private async appendChunk(uploadId: string, index: number, stream: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<{ index: number; bytes: number; totalBytes: number }> {
    if (signal.aborted) throw new BackupError('operation_canceled', 'A newer try of this upload chunk took over');
    const partPath = this.uploadPartPath(uploadId);
    const statePath = this.uploadStatePath(uploadId);
    const current = await this.readUploadState(statePath);
    if (current && index < current.nextIndex) {
      // A proxy may reset after the server committed the chunk but before the
      // browser received the response. Treat that retry as idempotent.
      return { index, bytes: 0, totalBytes: current.bytes };
    }
    if (index === 0) {
      if (current && current.nextIndex !== 0) throw new BackupError('upload_already_started', 'The upload has already started');
      await rm(partPath, { force: true });
    } else if (!current || current.nextIndex !== index) {
      throw new BackupError('invalid_upload_chunk', `Expected upload chunk ${current?.nextIndex ?? 0}`);
    } else {
      // Bytes past the last committed chunk are what a write cut off by the
      // manager stopping left behind; they go before this chunk is added.
      const size = (await stat(partPath).catch(() => null))?.size ?? -1;
      if (size < current.bytes) {
        await this.removeUpload(uploadId);
        throw new BackupError('upload_incomplete', 'The upload lost what it had received; start it again');
      }
      if (size > current.bytes) await truncate(partPath, current.bytes);
    }

    let chunkBytes = 0;
    const limiter = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        chunkBytes += chunk.length;
        if (chunkBytes > MAX_UPLOAD_CHUNK_BYTES) {
          callback(new BackupError('upload_chunk_too_large', 'The upload chunk is too large'));
          return;
        }
        callback(null, chunk);
      },
    });
    try {
      await mkdir(this.paths.tmp, { recursive: true });
      // A request is given to the pipeline as it is, so a stop destroys it at
      // once; wrapped, it would wait on a read that a dead connection never ends.
      const source = stream instanceof Readable ? stream : Readable.from(stream);
      await pipeline(source, limiter, createWriteStream(partPath, { flags: index === 0 ? 'w' : 'a', mode: 0o600 }), { signal });
      const totalBytes = (await stat(partPath)).size;
      await this.writeUploadState(statePath, { schemaVersion: 1, nextIndex: index + 1, bytes: totalBytes });
      return { index, bytes: chunkBytes, totalBytes };
    } catch (error) {
      // Back to the chunks before this one, so it can be sent again.
      if (current) await truncate(partPath, current.bytes).catch(() => this.removeUpload(uploadId));
      else await this.removeUpload(uploadId);
      throw error;
    }
  }

  /** Finish a chunked upload and return its temporary archive path. */
  public async finishUpload(uploadId: string, expectedBytes?: number): Promise<string> {
    validateUploadId(uploadId);
    const partPath = this.uploadPartPath(uploadId);
    const statePath = this.uploadStatePath(uploadId);
    const state = await this.readUploadState(statePath);
    if (!state || state.nextIndex < 1) throw new BackupError('upload_incomplete', 'No upload chunks were received');
    const details = await stat(partPath).catch(() => null);
    if (!details) throw new BackupError('upload_incomplete', 'The uploaded archive is missing');
    if (expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes !== details.size)) {
      throw new BackupError('upload_incomplete', `The upload is incomplete: received ${details.size} bytes`);
    }
    await rm(statePath, { force: true });
    return partPath;
  }

  /**
   * Drop chunked uploads nothing is going to finish.
   *
   * Chunks live on the server, not in the browser, so closing the tab mid
   * upload leaves a part file behind and takes the only copy of its upload id
   * with it. Those parts are gigabytes each, so they are swept by age at
   * startup rather than waiting for a tmp directory to be cleared.
   */
  public async sweepStaleUploads(maxAgeMs: number): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.paths.tmp);
    } catch (error: unknown) {
      if (isFileNotFound(error)) return 0;
      throw error;
    }
    const cutoff = this.now().getTime() - maxAgeMs;
    let removed = 0;
    for (const name of names) {
      if (!name.startsWith('upload-') || (!name.endsWith('.zip.part') && !name.endsWith('.json'))) continue;
      const path = join(this.paths.tmp, name);
      try {
        if ((await stat(path)).mtimeMs > cutoff) continue;
        await rm(path, { force: true });
        removed += 1;
      } catch {
        // A file that vanished under us needed no sweeping.
      }
    }
    if (removed > 0) this.logger(logEvent('backup.removedAbandonedUploads', `[backup] removed ${removed} abandoned upload file(s)`, { count: removed }));
    return removed;
  }

  /**
   * Drop archives in the library that nothing points at.
   *
   * A backup writes `.<id>.zip.tmp` and renames it into place, and an import
   * moves the upload in before recording it. Both have an error path that
   * cleans up, but a process that is killed has no error path - and nothing
   * ever looked afterwards. One partial archive here was 1.2 GB.
   *
   * Only safe at startup, before any backup of its own can be in flight.
   */
  public async sweepOrphanArchives(): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.paths.archives);
    } catch (error: unknown) {
      if (isFileNotFound(error)) return 0;
      throw error;
    }
    const known = new Set((await this.load()).map((manifest) => `${manifest.id}.zip`));
    // When backups.json was damaged and no spare copy survived, leave intact
    // ZIP archives alone rather than wiping backups whose index was lost.
    const orphans = names.filter((name) =>
      (name.startsWith('.') && name.endsWith('.zip.tmp'))
      || (!this.indexLost && name.endsWith('.zip') && !known.has(name)),
    );
    if (orphans.length === 0) return 0;
    await runPooled(orphans, ioConcurrency(), async (name) => { await rm(join(this.paths.archives, name), { force: true }); });
    this.logger(logEvent('backup.removedOrphanArchives', `[backup] removed ${orphans.length} archive(s) an interrupted backup left behind`, { count: orphans.length }));
    return orphans.length;
  }

  /** Remove an interrupted chunked upload. */
  public async removeUpload(uploadId: string): Promise<void> {
    validateUploadId(uploadId);
    await Promise.all([
      rm(this.uploadPartPath(uploadId), { force: true }),
      rm(this.uploadStatePath(uploadId), { force: true }),
    ]);
  }

  public async removeTemporary(path: string): Promise<void> {
    const root = resolve(this.paths.tmp);
    const candidate = resolve(path);
    if (!candidate.startsWith(`${root}\\`) && !candidate.startsWith(`${root}/`)) throw new BackupError('invalid_temporary_path', 'The temporary archive path is invalid');
    await rm(candidate, { force: true, recursive: true });
  }

  private uploadPartPath(uploadId: string): string { return join(this.paths.tmp, `upload-${uploadId}.zip.part`); }

  private uploadStatePath(uploadId: string): string { return join(this.paths.tmp, `upload-${uploadId}.json`); }

  private async readUploadState(path: string): Promise<UploadState | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
      if (!isRecord(parsed)) throw new Error('invalid upload state');
      const nextIndex = parsed.nextIndex;
      const bytes = parsed.bytes;
      if (parsed.schemaVersion !== 1 || !Number.isSafeInteger(nextIndex) || (nextIndex as number) < 0 || !Number.isSafeInteger(bytes) || (bytes as number) < 0) throw new Error('invalid upload state');
      return { schemaVersion: 1, nextIndex: nextIndex as number, bytes: bytes as number };
    } catch (error: unknown) {
      if (isFileNotFound(error)) return null;
      throw new BackupError('invalid_upload_state', 'The upload state is invalid; start the upload again');
    }
  }

  private async writeUploadState(path: string, state: UploadState): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, path);
  }

  private async load(): Promise<BackupManifest[]> {
    if (this.manifests) return this.manifests;
    await mkdir(this.paths.state, { recursive: true });
    let corrupt = false;
    const loaded = await readJsonState(
      join(this.paths.state, BACKUP_STATE_FILE),
      (parsed) => {
        if (!isRecord(parsed) || parsed.schemaVersion !== BACKUP_SCHEMA_VERSION || !Array.isArray(parsed.backups)) {
          throw new Error('Invalid backup state');
        }
        return {
          backups: parsed.backups.map(parseManifest),
          schedule: parseSchedule(parsed.schedule),
        };
      },
      {
        now: this.now,
        logger: this.logger,
        onCorrupt: () => { corrupt = true; },
      },
    );
    if (loaded !== null) {
      this.manifests = loaded.backups;
      this.scheduleState = loaded.schedule;
      this.indexLost = false;
    } else {
      this.manifests = [];
      this.scheduleState = null;
      this.indexLost = corrupt;
    }
    return this.manifests;
  }

  /**
   * Write the library down. Without a list, the one current when the write
   * runs - not when it was asked for - so a schedule change queued behind a
   * backup cannot put back the list from before that backup.
   */
  private async save(backups?: BackupManifest[]): Promise<void> {
    const operation = async (): Promise<void> => {
      await mkdir(this.paths.state, { recursive: true });
      const target = join(this.paths.state, BACKUP_STATE_FILE);
      const list = backups ?? this.manifests ?? [];
      const payload: PersistedBackups = { schemaVersion: BACKUP_SCHEMA_VERSION, backups: list, ...(this.scheduleState ? { schedule: this.scheduleState } : {}) };
      await writeJsonState(target, payload, {
        mode: 0o600,
      });
      this.manifests = list;
      this.indexLost = false;
    };
    const previous = this.writeQueue;
    this.writeQueue = previous.then(operation, operation);
    await this.writeQueue;
  }
}

/**
 * Stop between files rather than mid-file.
 *
 * A restore writes entries straight into the profile, so stopping leaves it
 * part old and part new - which is exactly what the pre-restore snapshot the
 * caller takes is for. Stopping between whole files at least means no file is
 * left truncated.
 */
function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new BackupError('operation_canceled', 'The operation was stopped');
}

export class BackupError extends Error {
  public readonly code: string;
  public constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Writes a zip one entry at a time, in ZIP64 wherever the archive needs it.
 *
 * A profile of a few gigabytes, or of more than 65,535 files - an extension
 * with its `node_modules` gets there alone - does not fit the original zip
 * format, whose offsets, sizes and counts stop at four gigabytes and 65,535.
 * ZIP64 is used only for what passes those: an archive that fits the old
 * format is still written in it, and opens in anything that opens a zip.
 *
 * @internal Exported for tests.
 */
export class ZipWriter {
  private readonly output: ReturnType<typeof createWriteStream>;
  private readonly checksum = createHash('sha256');
  private readonly central: Array<{ name: Buffer; crc: number; compressedSize: number; uncompressedSize: number; offset: number }> = [];
  private offset = 0;

  /** `forceZip64` writes every entry and the end of the archive in ZIP64, so tests need not write gigabytes. */
  public constructor(private readonly path: string, private readonly options: { readonly forceZip64?: boolean } = {}) {
    this.output = createWriteStream(path, { mode: 0o600 });
  }

  /**
   * Add one file, or report whether it vanished or could not be read.
   *
   * The list of sources comes from a walk that finished before this runs, and
   * the profile does not hold still: SillyTavern rewrites files by renaming
   * over them, and Windows briefly locks files that are being scanned or
   * written. Opening and probing the first chunk before the entry's header is
   * written lets a transient rename or lock be retried and an unreadable file
   * be reported in `missing` with the archive still well formed. A read that
   * fails partway through a larger file after its header is already written
   * cannot be rolled back safely, so it fails the whole backup.
   */
  public async addFile(name: string, path: string): Promise<'added' | 'vanished' | 'missing'> {
    const nameBuffer = Buffer.from(name, 'utf8');
    if (nameBuffer.length > 0xffff) throw new BackupError('invalid_filename', `Archive filename is too long: ${name}`);
    const opened = await openFileForBackup(path);
    if (opened.kind === 'vanished') return 'vanished';
    if (opened.kind === 'missing') return 'missing';
    if (opened.kind === 'buffered') {
      await this.writeEntry(nameBuffer, Readable.from([opened.data]), opened.data.length);
      return 'added';
    }
    try {
      await this.writeEntry(nameBuffer, readHandleRemainder(opened.handle, opened.firstChunk), opened.sizeHint);
      return 'added';
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  }

  /**
   * Add one entry whose bytes are not on this disk.
   *
   * A recovery point fetched from R2 arrives as chunks over the network. Giving
   * them a temporary file each, only to read all of them back, would be a
   * second full pass over gigabytes and a second copy of them on the volume.
   */
  public async addStream(name: string, source: Readable, sizeBytes?: number): Promise<void> {
    const nameBuffer = Buffer.from(name, 'utf8');
    if (nameBuffer.length > 0xffff) throw new BackupError('invalid_filename', `Archive filename is too long: ${name}`);
    await this.writeEntry(nameBuffer, source, sizeBytes);
  }

  /**
   * Write one entry: its header, its deflated bytes, and a descriptor with
   * the sizes and checksum that are only known once the bytes have gone.
   *
   * An entry that may pass four gigabytes - or whose size nobody knows - says
   * so in its header with a ZIP64 field, and its descriptor then carries
   * 64-bit sizes; every other entry is written as it always was.
   */
  private async writeEntry(nameBuffer: Buffer, source: Readable, sizeBytes: number | undefined): Promise<void> {
    const offset = this.offset;
    const wide = this.options.forceZip64 === true || sizeBytes === undefined || sizeBytes >= ZIP64_ENTRY_BYTES;
    const local = Buffer.alloc(30 + nameBuffer.length + (wide ? 20 : 0));
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(wide ? 45 : 20, 4);
    local.writeUInt16LE(0x0808, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(wide ? ZIP32_MAX : 0, 18);
    local.writeUInt32LE(wide ? ZIP32_MAX : 0, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(wide ? 20 : 0, 28);
    nameBuffer.copy(local, 30);
    if (wide) {
      // The ZIP64 field, its sizes left at zero: they follow the data.
      local.writeUInt16LE(0x0001, 30 + nameBuffer.length);
      local.writeUInt16LE(16, 32 + nameBuffer.length);
    }
    await this.write(local);
    const crcTransform = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        crcTransformState.crc = crc32(chunk, crcTransformState.crc);
        crcTransformState.size += chunk.length;
        callback(null, chunk);
      },
    });
    const crcTransformState = { crc: 0, size: 0 };
    const deflate = createDeflateRaw();
    const compressed = source.pipe(crcTransform).pipe(deflate);
    // pipe does not forward errors. A read that fails would emit on the source
    // with nobody listening, and an unhandled error event ends the process -
    // which is how a file removed mid-backup took the whole manager down.
    source.once('error', (error: Error) => deflate.destroy(error));
    crcTransform.once('error', (error: Error) => deflate.destroy(error));
    try {
      for await (const chunk of compressed) await this.write(Buffer.from(chunk));
    } catch (error) {
      source.destroy();
      throw error;
    }
    const compressedSize = this.offset - (offset + local.length);
    const uncompressedSize = crcTransformState.size;
    // A file that grew past four gigabytes between its size being read and
    // its bytes: a 32-bit descriptor has no room to say how large it is.
    if (!wide && (compressedSize >= ZIP32_MAX || uncompressedSize >= ZIP32_MAX)) throw new BackupError('archive_too_large', `A file grew past 4 GB while it was being backed up: ${nameBuffer.toString('utf8')}`);
    const descriptor = Buffer.alloc(wide ? 24 : 16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crcTransformState.crc >>> 0, 4);
    if (wide) {
      descriptor.writeBigUInt64LE(BigInt(compressedSize), 8);
      descriptor.writeBigUInt64LE(BigInt(uncompressedSize), 16);
    } else {
      descriptor.writeUInt32LE(compressedSize, 8);
      descriptor.writeUInt32LE(uncompressedSize, 12);
    }
    await this.write(descriptor);
    this.central.push({ name: nameBuffer, crc: crcTransformState.crc >>> 0, compressedSize, uncompressedSize, offset });
  }

  public async finish(): Promise<{ sizeBytes: number; checksumSha256: string; entries: Array<{ readonly name: string; readonly sizeBytes: number }> }> {
    const force = this.options.forceZip64 === true;
    const centralOffset = this.offset;
    for (const entry of this.central) {
      // A value too large for its field is ZIP32_MAX there and follows in the
      // ZIP64 field, in this order.
      const wideSize = force || entry.uncompressedSize >= ZIP32_MAX;
      const wideCompressed = force || entry.compressedSize >= ZIP32_MAX;
      const wideOffset = force || entry.offset >= ZIP32_MAX;
      const wide = [...(wideSize ? [entry.uncompressedSize] : []), ...(wideCompressed ? [entry.compressedSize] : []), ...(wideOffset ? [entry.offset] : [])];
      const extraLength = wide.length > 0 ? 4 + 8 * wide.length : 0;
      const header = Buffer.alloc(46 + entry.name.length + extraLength);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(wide.length > 0 ? 45 : 20, 4);
      header.writeUInt16LE(wide.length > 0 ? 45 : 20, 6);
      header.writeUInt16LE(0x0808, 8);
      header.writeUInt16LE(8, 10);
      header.writeUInt16LE(0, 12);
      header.writeUInt16LE(0, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(wideCompressed ? ZIP32_MAX : entry.compressedSize, 20);
      header.writeUInt32LE(wideSize ? ZIP32_MAX : entry.uncompressedSize, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(extraLength, 30);
      header.writeUInt16LE(0, 32);
      header.writeUInt16LE(0, 34);
      header.writeUInt16LE(0, 36);
      header.writeUInt32LE(0, 38);
      header.writeUInt32LE(wideOffset ? ZIP32_MAX : entry.offset, 42);
      entry.name.copy(header, 46);
      if (wide.length > 0) {
        const at = 46 + entry.name.length;
        header.writeUInt16LE(0x0001, at);
        header.writeUInt16LE(8 * wide.length, at + 2);
        wide.forEach((value, index) => header.writeBigUInt64LE(BigInt(value), at + 4 + 8 * index));
      }
      await this.write(header);
    }
    const centralSize = this.offset - centralOffset;
    const count = this.central.length;
    const wideEnd = force || count >= ZIP16_MAX || centralOffset >= ZIP32_MAX || centralSize >= ZIP32_MAX;
    if (wideEnd) {
      const recordOffset = this.offset;
      const record = Buffer.alloc(56);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(44n, 4);
      record.writeUInt16LE(45, 12);
      record.writeUInt16LE(45, 14);
      record.writeUInt32LE(0, 16);
      record.writeUInt32LE(0, 20);
      record.writeBigUInt64LE(BigInt(count), 24);
      record.writeBigUInt64LE(BigInt(count), 32);
      record.writeBigUInt64LE(BigInt(centralSize), 40);
      record.writeBigUInt64LE(BigInt(centralOffset), 48);
      await this.write(record);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeUInt32LE(0, 4);
      locator.writeBigUInt64LE(BigInt(recordOffset), 8);
      locator.writeUInt32LE(1, 16);
      await this.write(locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(wideEnd ? ZIP16_MAX : count, 8);
    end.writeUInt16LE(wideEnd ? ZIP16_MAX : count, 10);
    end.writeUInt32LE(wideEnd ? ZIP32_MAX : centralSize, 12);
    end.writeUInt32LE(wideEnd ? ZIP32_MAX : centralOffset, 16);
    end.writeUInt16LE(0, 20);
    await this.write(end);
    this.output.end();
    await finished(this.output);
    return {
      sizeBytes: this.offset,
      checksumSha256: this.checksum.digest('hex'),
      entries: this.central.map((entry) => ({ name: entry.name.toString('utf8'), sizeBytes: entry.uncompressedSize })),
    };
  }

  public async abort(): Promise<void> {
    this.output.destroy();
    await finished(this.output).catch(() => undefined);
  }

  private async write(chunk: Buffer): Promise<void> {
    this.checksum.update(chunk);
    this.offset += chunk.length;
    if (!this.output.write(chunk)) await onceDrain(this.output);
  }
}

/**
 * Re-read a finished archive's central directory and check that every written
 * entry came back with the exact name and size recorded for it.
 *
 * @internal Exported for tests.
 */
export async function verifyArchive(zipPath: string, expected: readonly { readonly name: string; readonly sizeBytes: number }[]): Promise<void> {
  let entries: ZipEntry[];
  try {
    entries = await readZipDirectory(zipPath);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : 'unreadable archive';
    throw new BackupError('backup_verify_failed', `Backup verification failed: ${reason}`);
  }
  if (entries.length !== expected.length) {
    throw new BackupError('backup_verify_failed', `Backup verification failed: expected ${expected.length} entries, found ${entries.length}`);
  }
  const expectedSizes = new Map<string, number>();
  for (const item of expected) expectedSizes.set(item.name, item.sizeBytes);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.directory || entry.symlink) {
      throw new BackupError('backup_verify_failed', `Backup verification failed: unexpected entry kind for ${entry.name}`);
    }
    const size = expectedSizes.get(entry.name);
    if (size === undefined || entry.uncompressedSize !== size || seen.has(entry.name)) {
      throw new BackupError('backup_verify_failed', `Backup verification failed: mismatch for ${entry.name}`);
    }
    seen.add(entry.name);
  }
}

type OpenedBackupFile =
  | { readonly kind: 'vanished' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'buffered'; readonly data: Buffer }
  | { readonly kind: 'stream'; readonly handle: FileHandle; readonly firstChunk: Buffer; readonly sizeHint: number };

async function openFileForBackup(path: string): Promise<OpenedBackupFile> {
  for (let attempt = 0; attempt <= FILE_READ_RETRY_DELAYS_MS.length; attempt += 1) {
    let handle: FileHandle | null = null;
    try {
      const linkDetails = await lstat(path);
      if (linkDetails.isSymbolicLink() || !linkDetails.isFile()) return { kind: 'missing' };
      handle = await open(path, 'r');
      const details = await handle.stat();
      if (!details.isFile()) {
        await handle.close().catch(() => undefined);
        return { kind: 'missing' };
      }
      const probe = Buffer.allocUnsafe(READ_CHUNK_BYTES);
      let filled = 0;
      let eof = false;
      while (filled < probe.length) {
        const { bytesRead } = await handle.read(probe, filled, probe.length - filled, filled);
        if (bytesRead === 0) { eof = true; break; }
        filled += bytesRead;
      }
      const firstChunk = probe.subarray(0, filled);
      if (eof) {
        await handle.close().catch(() => undefined);
        return { kind: 'buffered', data: firstChunk };
      }
      return { kind: 'stream', handle, firstChunk, sizeHint: Math.max(details.size, filled) };
    } catch (error: unknown) {
      if (handle) await handle.close().catch(() => undefined);
      const delay = FILE_READ_RETRY_DELAYS_MS[attempt];
      if (delay !== undefined && isFsError(error)) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, delay));
        continue;
      }
      if (isFileNotFound(error)) return { kind: 'vanished' };
      if (isFsError(error)) return { kind: 'missing' };
      throw error;
    }
  }
  return { kind: 'missing' };
}

function readHandleRemainder(handle: FileHandle, firstChunk: Buffer): Readable {
  let sentFirst = false;
  let position = firstChunk.length;
  return new Readable({
    highWaterMark: READ_CHUNK_BYTES,
    read(size: number) {
      if (!sentFirst) {
        sentFirst = true;
        this.push(firstChunk);
        return;
      }
      const buffer = Buffer.allocUnsafe(Math.min(size || READ_CHUNK_BYTES, READ_CHUNK_BYTES));
      handle.read(buffer, 0, buffer.length, position).then(({ bytesRead }) => {
        if (bytesRead === 0) { this.push(null); return; }
        position += bytesRead;
        this.push(buffer.subarray(0, bytesRead));
      }, (error: unknown) => {
        this.destroy(error instanceof Error ? error : new Error('File read failed'));
      });
    },
  });
}

/**
 * Every file in the user directory, any sibling user directories beside
 * `default-user`, and the manager's config, plus anything that could not be
 * read or followed safely.
 */
async function collectInventory(profile: Profile): Promise<{ readonly sources: ArchiveSource[]; readonly missing: string[]; readonly linked: ReadonlySet<string> }> {
  const dataPath = resolve(profile.dataPath);
  const dataRoot = await resolveProfileDataRoot(profile);
  const sources: ArchiveSource[] = [];
  const missing: string[] = [];
  const linked = new Set<string>();
  // A profile whose own folder cannot be opened is a failed backup, not one
  // that is short of a file: it would be written empty, as the newest.
  try { await readdir(dataRoot); }
  catch (error: unknown) { if (!isFileNotFound(error)) throw error; }
  await collectTree(dataRoot, dataRoot, '', sources, missing, linked);
  if (profile.layout === 'data' && dataRoot === join(dataPath, DEFAULT_USER_HANDLE)) {
    const other = await listOtherUserRoots(dataPath);
    missing.push(...other.missing);
    for (const name of other.linked) linked.add(name);
    for (const { path, prefix } of other.roots) {
      await collectTree(path, path, prefix, sources, missing, linked);
    }
  }
  const names = new Set(sources.map((source) => source.name));
  const configName = profile.configPath.toLowerCase().endsWith('.yml') ? 'config.yml' : 'config.yaml';
  if (!names.has(configName)) {
    try {
      const details = await lstat(profile.configPath);
      if (details.isSymbolicLink() || !details.isFile()) missing.push(configName);
      else sources.push({ name: configName, path: profile.configPath });
    } catch (error: unknown) {
      if (!isVanishedError(error)) {
        if (isFsError(error)) missing.push(configName);
        else throw error;
      }
    }
  }
  return { sources, missing, linked };
}

/**
 * Sibling user directories beside `default-user`, plus `_storage/` only when
 * at least one other user exists. Runtime scratch (`_cache`, `_uploads`,
 * `_webpack`, `cookie-secret.txt`) and dot-entries are never included.
 */
async function listOtherUserRoots(dataPath: string, limiter?: ReturnType<typeof createIoLimiter>): Promise<{ readonly roots: Array<{ readonly path: string; readonly prefix: string }>; readonly missing: string[]; readonly linked: string[] }> {
  const run = <T>(work: () => Promise<T>): Promise<T> => (limiter ? limiter.run(work) : work());
  let children: string[];
  try {
    children = await run(() => readdir(dataPath));
  } catch (error: unknown) {
    if (isVanishedError(error)) return { roots: [], missing: [], linked: [] };
    throw error;
  }
  const roots: Array<{ readonly path: string; readonly prefix: string }> = [];
  const missing: string[] = [];
  const linked: string[] = [];
  let hasOtherUser = false;
  for (const child of children) {
    if (child === DEFAULT_USER_HANDLE || child.startsWith('_') || child.startsWith('.') || child === 'cookie-secret.txt') continue;
    const full = join(dataPath, child);
    let details;
    try {
      details = await run(() => lstat(full));
    } catch (error: unknown) {
      if (isVanishedError(error)) continue;
      if (isFsError(error)) { missing.push(`${OTHER_USERS_PREFIX}${child}`); continue; }
      throw error;
    }
    if (details.isSymbolicLink()) { missing.push(`${OTHER_USERS_PREFIX}${child}`); linked.push(`${OTHER_USERS_PREFIX}${child}`); continue; }
    if (!details.isDirectory()) continue;
    hasOtherUser = true;
    roots.push({ path: full, prefix: `${OTHER_USERS_PREFIX}${child}/` });
  }
  if (hasOtherUser) {
    roots.push({ path: join(dataPath, ACCOUNTS_HANDLE), prefix: `${OTHER_USERS_PREFIX}${ACCOUNTS_HANDLE}/` });
  }
  return { roots, missing, linked };
}

async function collectTree(root: string, current: string, prefix: string, sources: ArchiveSource[], missing: string[], linked: Set<string>): Promise<void> {
  const rel = current === root ? (prefix ? prefix.slice(0, -1) : DEFAULT_USER_HANDLE) : `${prefix}${relative(root, current).replaceAll('\\', '/')}`;
  let details;
  try {
    details = await lstat(current);
  } catch (error: unknown) {
    if (isVanishedError(error)) return;
    if (isFsError(error)) { missing.push(rel); return; }
    throw error;
  }
  if (details.isSymbolicLink()) { missing.push(rel); linked.add(rel); return; }
  if (!details.isDirectory()) {
    if (!details.isFile()) { missing.push(rel); return; }
    sources.push({ name: rel, path: current });
    return;
  }
  let children: string[];
  try {
    children = await readdir(current);
  } catch (error: unknown) {
    if (isVanishedError(error)) return;
    if (isFsError(error)) { missing.push(rel); return; }
    throw error;
  }
  for (const child of children) {
    await collectTree(root, join(current, child), prefix, sources, missing, linked);
  }
}

function previewEntries(entries: readonly EntryInfo[], fallbackLayout: ProfileLayout, caseInsensitive = isCaseInsensitivePlatform()): RestorePreview {
  for (const entry of entries) {
    validateArchiveEntryName(entry.name);
    if (entry.symlink) throw new BackupError('unsafe_archive', `Symlink entry is not allowed: ${entry.name}`);
  }
  const shape = readArchiveShape(entries);
  const files: BackupFilePreview[] = [];
  let totalBytes = 0;
  const junk = { files: 0, bytes: 0 };
  const tracker = new CaseNameTracker(caseInsensitive);
  let hasConfig = false;
  // Read the way a restore plans it: only what `shape.place` keeps, under the
  // exact names `planEntries` writes.
  for (const entry of entries) {
    if (entry.directory) continue;
    const placed = shape.place(entry.name);
    if (!placed) continue;
    if (isConfigName(placed)) {
      if (hasConfig) throw new BackupError('unsafe_archive', `Duplicate archive entry: ${entry.name}`);
      hasConfig = true;
    }
    const finalName = isConfigName(placed) ? placed : tracker.claim(placed);
    if (!finalName) throw new BackupError('unsafe_archive', `Duplicate archive entry: ${entry.name}`);
    if (finalName.startsWith(OTHER_USERS_PREFIX) && !parseOtherUserName(finalName)) throw new BackupError('unsafe_archive', `Unsafe user archive path: ${entry.name}`);
    files.push({ name: finalName, sizeBytes: entry.uncompressedSize });
    totalBytes += entry.uncompressedSize;
    if (!isConfigName(finalName) && isJunk(finalName)) {
      junk.files += 1;
      junk.bytes += entry.uncompressedSize;
    }
  }
  // An empty archive holds nothing to recognise and nothing to restore; it is
  // refused as the wrong file rather than described as an unusual profile.
  const recognized = shape.recognized && files.length > 0;
  const warnings = recognized ? [] : [logEvent('backup.unknownArchive', 'This archive holds none of the folders a SillyTavern profile usually has.')];
  return { layout: fallbackLayout, fileCount: files.length, totalBytes, files, warnings, recognized, root: shape.prefix, junk };
}

interface PlannedEntry<T extends EntryInfo = ZipEntry> {
  readonly entry: T;
  readonly target: string;
}

interface PlanOptions {
  readonly dataDestination: string;
  readonly dataPath?: string;
  readonly configPath: string;
  readonly caseInsensitive?: boolean;
}

/**
 * Resolve every archive entry to its final path using the same `shape.place`
 * mapping that `previewEntries` displays.
 *
 * Doing this before any I/O means a hostile archive is rejected before a single
 * byte is written, and the write phase below is pure I/O it can run in parallel.
 */
function planEntries<T extends EntryInfo>(entries: readonly T[], options: PlanOptions): PlannedEntry<T>[] {
  const shape = readArchiveShape(entries);
  const planned: PlannedEntry<T>[] = [];
  const tracker = new CaseNameTracker(options.caseInsensitive ?? isCaseInsensitivePlatform());
  const taken = new Set<string>();
  for (const entry of entries) {
    if (entry.directory) continue;
    validateArchiveEntryName(entry.name);
    const placed = shape.place(entry.name);
    if (!placed) continue;
    const finalName = isConfigName(placed) ? placed : tracker.claim(placed);
    if (!finalName) throw new BackupError('unsafe_archive', `Duplicate archive entry: ${entry.name}`);
    const target = isConfigName(finalName)
      ? options.configPath
      : finalName.startsWith(OTHER_USERS_PREFIX)
        ? otherUserPath(options.dataPath ?? options.dataDestination, finalName)
        : safePath(options.dataDestination, finalName);
    if (taken.has(target)) throw new BackupError('unsafe_archive', `Duplicate archive entry: ${entry.name}`);
    taken.add(target);
    planned.push({ entry, target });
  }
  return planned;
}

async function extractPlan(zipPath: string, planned: readonly PlannedEntry[], hooks: WriteHooks): Promise<void> {
  const { onProgress, signal } = hooks;
  const parents = new Set<string>();
  for (const item of planned) parents.add(resolve(item.target, '..'));
  const total = planned.length;
  const concurrency = Math.max(1, Math.min(ioConcurrency(), total));
  await runPooled([...parents], concurrency, async (parent) => { await mkdir(parent, { recursive: true }); });
  // One handle per worker. Reads are positional, so the workers never disturb
  // each other's position, and opening the archive once per worker beats
  // opening a multi-gigabyte file once per entry.
  const handles = await Promise.all(Array.from({ length: concurrency }, () => open(zipPath, 'r')));
  let completed = 0;
  try {
    await runPooled(planned, concurrency, async (item, slot) => {
      throwIfStopped(signal);
      await hooks.checkpoint?.();
      await extractEntry(handles[slot]!, item.entry, item.target);
      completed += 1;
      // Updating the in-memory job for every tiny preset makes a remote
      // filesystem restore slower without giving the operator more useful
      // information. Keep the visible counter responsive while batching the
      // progress updates like the SillyTavern backup tool does.
      if (completed === total || completed % 25 === 0) onProgress?.({ completed, total });
    });
  } finally {
    await Promise.all(handles.map((handle) => handle.close().catch(() => undefined)));
  }
}

/**
 * Write files whose bytes come from `open`, a few at a time.
 *
 * The same pool, the same progress batching and the same read-only retry as a
 * zip's entries; only where the bytes come from differs. Each file's size is
 * checked against what the source said it would be, so a truncated download
 * fails the restore rather than leaving a short file behind in silence.
 */
async function writePlan<T extends EntryInfo>(planned: readonly PlannedEntry<T>[], open: (entry: T) => AsyncIterable<Uint8Array>, hooks: WriteHooks): Promise<void> {
  const { onProgress, signal } = hooks;
  const parents = new Set<string>();
  for (const item of planned) parents.add(resolve(item.target, '..'));
  const total = planned.length;
  const concurrency = Math.max(1, Math.min(ioConcurrency(), total));
  await runPooled([...parents], concurrency, async (parent) => { await mkdir(parent, { recursive: true }); });
  let completed = 0;
  await runPooled(planned, concurrency, async (item) => {
    throwIfStopped(signal);
    await hooks.checkpoint?.();
    await retryReadOnly(item.target, async () => {
      const counter = new ByteCounter();
      await pipeline(Readable.from(open(item.entry)), counter, createWriteStream(item.target, { mode: 0o600 }));
      if (counter.bytes !== item.entry.uncompressedSize) throw new BackupError('invalid_archive', `Restored file size mismatch: ${item.entry.name}`);
    });
    completed += 1;
    if (completed === total || completed % 25 === 0) onProgress?.({ completed, total });
  });
}

/** `target` as an archive-relative name (including `_users/<handle>/...`), the shape `isJunk` and `extensionOf` read. */
function backupRelativeName(dataDestination: string, dataPath: string, configPath: string, target: string): string {
  if (target === configPath) return 'config.yaml';
  const inDefault = relative(dataDestination, target).replaceAll('\\', '/');
  if (inDefault && !inDefault.startsWith('..') && !isAbsolute(inDefault)) return inDefault;
  if (dataDestination !== dataPath) {
    const inData = relative(dataPath, target).replaceAll('\\', '/');
    if (inData && !inData.startsWith('..') && !isAbsolute(inData)) return `${OTHER_USERS_PREFIX}${inData}`;
  }
  return inDefault;
}

/** Sibling user handles (and `_storage`) present in a restore plan, excluding `dataDestination`. */
function otherHandlesInPlan(plan: readonly PlannedEntry<EntryInfo>[], dataDestination: string, dataPath: string, configPath: string): string[] {
  const handles = new Set<string>();
  const isFlatDataRoot = dataDestination === dataPath;
  for (const item of plan) {
    if (item.target === configPath) continue;
    const rel = relative(dataPath, item.target).replaceAll('\\', '/');
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    const handle = rel.split('/')[0]!;
    if (!handle) continue;
    if (!isFlatDataRoot && resolve(dataPath, handle) === dataDestination) continue;
    if (isFlatDataRoot && handle !== ACCOUNTS_HANDLE) continue;
    handles.add(handle);
  }
  return [...handles];
}

async function collectAllObsolete(dataDestination: string, dataPath: string, otherHandles: readonly string[], keep: ReadonlySet<string>): Promise<string[]> {
  const obsolete = await collectObsolete(dataDestination, dataDestination === dataPath, keep);
  for (const handle of otherHandles) {
    obsolete.push(...await collectObsolete(join(dataPath, handle), false, keep));
  }
  return obsolete;
}

/**
 * The folder of this name's user that a cloud backup leaves out, or null.
 *
 * SillyTavern's own copies of chats and its vector index are not sent to the
 * cloud. A backup with nothing in such a folder says nothing about it, so a
 * replace from one leaves what is there: the copies are somebody's way back,
 * and the index costs a provider's time to make again. Thumbnails are not
 * here; one left behind would show the picture that was replaced.
 */
function leftOutFolder(name: string): string | null {
  const other = parseOtherUserName(name);
  const folder = /^(?:backups|vectors)(?=\/)/u.exec(other ? other.inner : name)?.[0];
  return folder ? `${other?.handle ?? ''}/${folder}` : null;
}

function computeLeaveFolders<T extends EntryInfo>(
  everything: readonly PlannedEntry<T>[],
  roots: readonly string[],
  dataDestination: string,
  dataPath: string,
  configPath: string,
): string[] {
  const carried = new Set(everything.map((item) => leftOutFolder(backupRelativeName(dataDestination, dataPath, configPath, item.target))));
  const leave: string[] = [];
  for (let index = 0; index < roots.length; index += 1) {
    const root = roots[index]!;
    if (index > 0 && root === ACCOUNTS_HANDLE) continue;
    const handleKey = index === 0 ? '' : root;
    for (const folder of ['backups', 'vectors'] as const) {
      if (!carried.has(`${handleKey}/${folder}`)) {
        leave.push(root ? `${root}/${folder}` : folder);
      }
    }
  }
  return leave;
}

function unitPathForTarget(target: string, dataPath: string, configPath: string): string {
  if (resolve(target) === configPath) return 'config.yaml';
  return `data/${relative(dataPath, resolve(target)).replaceAll('\\', '/')}`;
}

/** Every byte under `root`, less what a replace leaves alone. */
async function treeBytes(root: string, isDataRoot: boolean): Promise<number> {
  let total = 0;
  const limiter = createIoLimiter(ioConcurrency());
  const visit = async (current: string, depth: number): Promise<void> => {
    let children;
    try { children = await limiter.run(() => readdir(current, { withFileTypes: true })); } catch { return; }
    await Promise.all(children.map(async (child) => {
      if (depth === 0 && isPreservedAtRoot(child.name, isDataRoot)) return;
      const full = join(current, child.name);
      if (child.isSymbolicLink()) return;
      if (child.isDirectory()) { await visit(full, depth + 1); return; }
      // Read before adding: `total += await ...` reads `total` before the
      // await, so writers running at once would each put back their own sum.
      let size = 0;
      try { size = (await limiter.run(() => lstat(full))).size; } catch { /* gone since the listing */ }
      total += size;
    }));
  };
  await visit(root, 0);
  return total;
}

/** The sizes of whichever of these files exist. */
async function sizesOf(paths: readonly string[]): Promise<number> {
  let total = 0;
  await runPooled(paths, ioConcurrency(), async (path) => {
    let size = 0;
    try { size = (await lstat(path)).size; } catch { /* not there to overwrite */ }
    total += size;
  });
  return total;
}

/** The extension folder a name belongs to (per user), if any. */
function extensionOf(name: string): { readonly key: string; readonly name: string } | null {
  let handle = DEFAULT_USER_HANDLE;
  let inner = name;
  if (inner.startsWith(OTHER_USERS_PREFIX)) {
    const parsed = parseOtherUserName(inner);
    if (!parsed || parsed.handle === ACCOUNTS_HANDLE) return null;
    handle = parsed.handle;
    inner = parsed.inner;
  }
  const segments = inner.split('/');
  return segments.length > 2 && segments[0] === 'extensions' ? { key: `${handle}/${segments[1]!}`, name: segments[1]! } : null;
}

/** Whatever a restore is going to read: an archive in the library, a streamed upload, or a recovery point's files. */
export type RestoreSource = { readonly archivePath: string } | { readonly stream: ArchiveStream } | { readonly files: readonly RestoreFile[] };

async function entriesOf(source: RestoreSource): Promise<readonly EntryInfo[]> {
  return 'archivePath' in source ? await readZipDirectory(source.archivePath) : 'stream' in source ? source.stream.entries : source.files.map(fileEntry);
}

/** A file of a restore, described the way a zip entry is. */
function fileEntry(file: RestoreFile): EntryInfo {
  return { name: file.name, uncompressedSize: file.sizeBytes, directory: false, symlink: false };
}

/**
 * Write one archive entry, taking the target from a read-only file if it must.
 *
 * Git stores its loose objects read-only, and Windows refuses to open a
 * read-only file for writing at all. A profile holding a git-cloned extension
 * therefore fails on the second restore of an archive whose first restore - on
 * to a tree that did not have those objects yet - succeeded. A scanner that has
 * just seen a newly written file can hold it for the same EPERM, so a cleared
 * attribute is followed by a short wait rather than an immediate give-up.
 */
async function extractEntry(archive: FileHandle, entry: ZipEntry, target: string): Promise<void> {
  await retryReadOnly(target, () => writeEntry(archive, entry, target));
}

async function retryReadOnly(target: string, write: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await write();
      return;
    } catch (error: unknown) {
      if (!isPermissionError(error) || attempt === OVERWRITE_ATTEMPTS - 1) throw error;
      await chmod(target, 0o600).catch(() => undefined);
      if (attempt > 0) await new Promise((resolvePromise) => setTimeout(resolvePromise, 150 * attempt));
    }
  }
}

async function writeEntry(archive: FileHandle, entry: ZipEntry, target: string): Promise<void> {
  const local = Buffer.alloc(30);
  await readAt(archive, local, entry.localOffset);
  if (local.readUInt32LE(0) !== 0x04034b50) throw new BackupError('invalid_archive', 'The ZIP local header is corrupt');
  const dataOffset = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  if (entry.compressedSize === 0) {
    if (entry.uncompressedSize !== 0) throw new BackupError('invalid_archive', `Archive entry size mismatch: ${entry.name}`);
    if (entry.crc !== 0) throw new BackupError('invalid_archive', `Archive entry is damaged: ${entry.name}`);
    await writeFile(target, Buffer.alloc(0), { mode: 0o600 });
    return;
  }
  const source = readEntry(archive, dataOffset, entry.compressedSize, entry.name);
  const destination = createWriteStream(target, { mode: 0o600 });
  const guard = new SizeGuard(entry.uncompressedSize, entry.name);
  if (entry.compression === 0) await pipeline(source, guard, destination);
  else if (entry.compression === 8) await pipeline(source, createInflateRaw(), guard, destination);
  else {
    source.destroy();
    destination.destroy();
    throw new BackupError('unsupported_archive', `ZIP compression ${entry.compression} is not supported`);
  }
  if (guard.bytes !== entry.uncompressedSize) throw new BackupError('invalid_archive', `Archive entry size mismatch: ${entry.name}`);
  if (guard.crc !== entry.crc) throw new BackupError('invalid_archive', `Archive entry is damaged: ${entry.name}`);
}

/**
 * Read one entry's bytes through positional reads on the shared archive handle.
 *
 * Handing that descriptor to a read stream makes it the stream's to close.
 * Destroying such a stream closes the descriptor even when it was created with
 * autoClose false, and a pipeline destroys its source whenever the destination
 * fails to open - so one unwritable file cost the worker its archive handle and
 * every entry after it failed with EBADF. Reading by position never transfers
 * ownership, and the workers do not disturb each other's offset either.
 */
function readEntry(archive: FileHandle, start: number, length: number, name: string): Readable {
  let position = start;
  let remaining = length;
  return new Readable({
    highWaterMark: READ_CHUNK_BYTES,
    read(size: number) {
      if (remaining === 0) { this.push(null); return; }
      const buffer = Buffer.allocUnsafe(Math.min(size || READ_CHUNK_BYTES, remaining, READ_CHUNK_BYTES));
      archive.read(buffer, 0, buffer.length, position).then(({ bytesRead }) => {
        if (bytesRead === 0) { this.destroy(new BackupError('invalid_archive', `Archive entry is truncated: ${name}`)); return; }
        position += bytesRead;
        remaining -= bytesRead;
        this.push(buffer.subarray(0, bytesRead));
      }, (error: unknown) => { this.destroy(error instanceof Error ? error : new Error('Archive read failed')); });
    },
  });
}

class ByteCounter extends Transform {
  public bytes = 0;

  public constructor() {
    super({
      transform: (chunk: Buffer, _encoding, callback) => {
        this.bytes += chunk.length;
        callback(null, chunk);
      },
    });
  }
}

async function readAt(archive: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let offset = 0;
  while (offset < buffer.length) {
    const result = await archive.read(buffer, offset, buffer.length - offset, position + offset);
    if (result.bytesRead === 0) throw new BackupError('invalid_archive', 'The ZIP local header is truncated');
    offset += result.bytesRead;
  }
}

async function readZipDirectory(zipPath: string): Promise<ZipEntry[]> {
  const details = await stat(zipPath);
  const tailLength = Math.min(details.size, ZIP_TAIL_BYTES);
  const handle = await open(zipPath, 'r');
  try {
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tail.length, details.size - tail.length);
    const location = await locateDirectory(tail, details.size - tail.length, async (position, length) => {
      const record = Buffer.alloc(length);
      const { bytesRead } = await handle.read(record, 0, length, position);
      return record.subarray(0, bytesRead);
    });
    const directory = Buffer.alloc(location.directorySize);
    const { bytesRead } = await handle.read(directory, 0, directory.length, location.directoryOffset);
    if (bytesRead !== directory.length) throw new BackupError('invalid_archive', 'The ZIP central directory is truncated');
    return parseDirectoryEntries(directory, location.entryCount);
  } finally {
    await handle.close();
  }
}

/**
 * How much of a zip's end can hold where its directory is: the end record
 * with the longest comment allowed after it, and the ZIP64 record and locator
 * a large archive puts in front of it.
 */
const ZIP_TAIL_BYTES = 22 + 0xffff + 20 + 56;

interface DirectoryLocation {
  readonly entryCount: number;
  readonly directorySize: number;
  readonly directoryOffset: number;
}

/**
 * Where an archive's central directory is, read from the end of it.
 *
 * `tail` is the end of the archive and `tailStart` where in the archive it
 * begins. An archive past four gigabytes or 65,535 entries says so in its end
 * record with fields at their largest, and keeps the real values in a ZIP64
 * record that a locator just in front of the end record points at; `readMore`
 * fetches that record when it lies before the tail.
 */
async function locateDirectory(tail: Buffer, tailStart: number, readMore: (position: number, length: number) => Promise<Buffer>): Promise<DirectoryLocation & { readonly end: number }> {
  // Only the end can hold the end record; a long tail is not searched whole.
  const searchFrom = Math.max(0, tail.length - ZIP_TAIL_BYTES);
  const found = findSignature(tail.subarray(searchFrom), 0x06054b50);
  const eocd = found < 0 ? -1 : searchFrom + found;
  if (eocd < 0 || eocd + 22 > tail.length) throw new BackupError('invalid_archive', 'The uploaded file is not a ZIP archive');
  let entryCount = tail.readUInt16LE(eocd + 10);
  let directorySize = tail.readUInt32LE(eocd + 12);
  let directoryOffset = tail.readUInt32LE(eocd + 16);
  // Where the directory's records end: the end record, or the ZIP64 record before it.
  let end = eocd;
  const locator = eocd - 20;
  if (locator >= 0 && tail.readUInt32LE(locator) === 0x07064b50) {
    const recordPosition = Number(tail.readBigUInt64LE(locator + 8));
    if (!Number.isSafeInteger(recordPosition) || recordPosition < 0 || recordPosition + 56 > tailStart + locator) throw new BackupError('invalid_archive', 'The ZIP64 end record is missing');
    const inTail = recordPosition - tailStart;
    const record = inTail >= 0 ? tail.subarray(inTail, inTail + 56) : await readMore(recordPosition, 56);
    if (record.length < 56 || record.readUInt32LE(0) !== 0x06064b50) throw new BackupError('invalid_archive', 'The ZIP64 end record is missing');
    entryCount = safeNumber(record.readBigUInt64LE(32));
    directorySize = safeNumber(record.readBigUInt64LE(40));
    directoryOffset = safeNumber(record.readBigUInt64LE(48));
    if (inTail >= 0) end = inTail;
  } else if (directorySize === ZIP32_MAX || directoryOffset === ZIP32_MAX) {
    throw new BackupError('invalid_archive', 'The ZIP64 end record is missing');
  }
  if (directorySize > MAX_ZIP_DIRECTORY_BYTES) throw new BackupError('archive_too_large', 'The ZIP central directory is larger than any backup could need; the file is damaged');
  return { entryCount, directorySize, directoryOffset, end };
}

/** A 64-bit zip field as a number, refused where a number cannot hold it exactly. */
function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new BackupError('invalid_archive', 'A ZIP64 field is out of range');
  return Number(value);
}

function parseDirectoryEntries(directory: Buffer, entryCount: number): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let offset = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > directory.length || directory.readUInt32LE(offset) !== 0x02014b50) throw new BackupError('invalid_archive', 'The ZIP central directory is corrupt');
    const flags = directory.readUInt16LE(offset + 8);
    const compression = directory.readUInt16LE(offset + 10);
    const crc = directory.readUInt32LE(offset + 16);
    let compressedSize = directory.readUInt32LE(offset + 20);
    let uncompressedSize = directory.readUInt32LE(offset + 24);
    const nameLength = directory.readUInt16LE(offset + 28);
    const extraLength = directory.readUInt16LE(offset + 30);
    const commentLength = directory.readUInt16LE(offset + 32);
    let localOffset = directory.readUInt32LE(offset + 42);
    if (offset + 46 + nameLength + extraLength + commentLength > directory.length) throw new BackupError('invalid_archive', 'The ZIP central directory is corrupt');
    const nameBytes = directory.subarray(offset + 46, offset + 46 + nameLength);
    const extraBytes = directory.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
    const name = normalizeSeparators(decodeZipEntryName(nameBytes, extraBytes, flags));
    if (uncompressedSize === ZIP32_MAX || compressedSize === ZIP32_MAX || localOffset === ZIP32_MAX) {
      // The values too large for their fields, in the ZIP64 field, in order.
      const wide = zip64Field(extraBytes);
      const take = (): number => {
        const value = wide.shift();
        if (value === undefined) throw new BackupError('invalid_archive', `The ZIP64 sizes of ${name} are missing`);
        return value;
      };
      if (uncompressedSize === ZIP32_MAX) uncompressedSize = take();
      if (compressedSize === ZIP32_MAX) compressedSize = take();
      if (localOffset === ZIP32_MAX) localOffset = take();
    }
    const externalAttributes = directory.readUInt32LE(offset + 38);
    entries.push({ name, crc, compressedSize, uncompressedSize, compression, localOffset, directory: name.endsWith('/') || (externalAttributes & 0x10) !== 0, symlink: ((externalAttributes >>> 16) & 0xf000) === 0xa000 });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true });
/** IBM CP437 high-byte (0x80..0xFF) Unicode code points, used by ZIPs without the UTF-8 flag. */
const CP437_HIGH: readonly number[] = [
  0x00c7, 0x00fc, 0x00e9, 0x00e2, 0x00e4, 0x00e0, 0x00e5, 0x00e7,
  0x00ea, 0x00eb, 0x00e8, 0x00ef, 0x00ee, 0x00ec, 0x00c4, 0x00c5,
  0x00c9, 0x00e6, 0x00c6, 0x00f4, 0x00f6, 0x00f2, 0x00fb, 0x00f9,
  0x00ff, 0x00d6, 0x00dc, 0x00a2, 0x00a3, 0x00a5, 0x20a7, 0x0192,
  0x00e1, 0x00ed, 0x00f3, 0x00fa, 0x00f1, 0x00d1, 0x00aa, 0x00ba,
  0x00bf, 0x2310, 0x00ac, 0x00bd, 0x00bc, 0x00a1, 0x00ab, 0x00bb,
  0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561, 0x2562, 0x2556,
  0x2555, 0x2563, 0x2551, 0x2557, 0x255d, 0x255c, 0x255b, 0x2510,
  0x2514, 0x2534, 0x252c, 0x251c, 0x2500, 0x253c, 0x255e, 0x255f,
  0x255a, 0x2554, 0x2569, 0x2566, 0x2560, 0x2550, 0x256c, 0x2567,
  0x2568, 0x2564, 0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256b,
  0x256a, 0x2518, 0x250c, 0x2588, 0x2584, 0x258c, 0x2590, 0x2580,
  0x03b1, 0x00df, 0x0393, 0x03c0, 0x03a3, 0x03c3, 0x00b5, 0x03c4,
  0x03a6, 0x0398, 0x03a9, 0x03b4, 0x221e, 0x03c6, 0x03b5, 0x2229,
  0x2261, 0x00b1, 0x2265, 0x2264, 0x2320, 0x2321, 0x00f7, 0x2248,
  0x00b0, 0x2219, 0x00b7, 0x221a, 0x207f, 0x00b2, 0x25a0, 0x00a0,
];

/**
 * Decode a ZIP central-directory filename without throwing or emitting U+FFFD.
 *
 * When bit 11 (UTF-8) is unset, try strict UTF-8 first, then the Info-ZIP
 * Unicode Path extra field (`0x7075`), and finally CP437. If `0x7075` carries
 * a valid Unicode name whose CRC matches the raw name bytes, prefer it over a
 * plain ASCII placeholder so non-ASCII Windows archives keep their true names.
 */
function decodeZipEntryName(nameBytes: Buffer, extra: Buffer, flags: number): string {
  if ((flags & 0x800) !== 0) {
    const utf8 = tryStrictUtf8(nameBytes);
    if (utf8 !== null) return utf8;
  }
  const unicodePath = unicodePathField(extra, nameBytes);
  if (unicodePath !== null) return unicodePath;
  const utf8 = tryStrictUtf8(nameBytes);
  if (utf8 !== null) return utf8;
  return decodeCp437(nameBytes);
}

function tryStrictUtf8(bytes: Buffer): string | null {
  try {
    const decoded = STRICT_UTF8.decode(bytes);
    return decoded.includes('\uFFFD') ? null : decoded;
  } catch {
    return null;
  }
}

/** Read the Info-ZIP Unicode Path extra field (`0x7075`) if version and CRC match. */
function unicodePathField(extra: Buffer, nameBytes: Buffer): string | null {
  for (let at = 0; at + 4 <= extra.length;) {
    const id = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    if (at + 4 + size > extra.length) break;
    if (id === 0x7075 && size >= 5) {
      const version = extra.readUInt8(at + 4);
      const expectedCrc = extra.readUInt32LE(at + 5);
      if (version === 1 && expectedCrc === (crc32(nameBytes) >>> 0)) {
        const decoded = tryStrictUtf8(extra.subarray(at + 9, at + 4 + size));
        if (decoded !== null) return decoded;
      }
    }
    at += 4 + size;
  }
  return null;
}

function decodeCp437(bytes: Buffer): string {
  let result = '';
  for (const byte of bytes) {
    result += String.fromCharCode(byte < 0x80 ? byte : CP437_HIGH[byte - 0x80]!);
  }
  return result;
}

/** The 64-bit values of an entry's ZIP64 extra field, or none. */
function zip64Field(extra: Buffer): number[] {
  for (let at = 0; at + 4 <= extra.length;) {
    const id = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    if (at + 4 + size > extra.length) break;
    if (id === 0x0001) {
      const values: number[] = [];
      for (let field = at + 4; field + 8 <= at + 4 + size; field += 8) values.push(safeNumber(extra.readBigUInt64LE(field)));
      return values;
    }
    at += 4 + size;
  }
  return [];
}

/**
 * The entries of an archive that has not arrived, from the end of it that has.
 *
 * `tail` is the archive from the start of its central directory to its last
 * byte, which a browser can cut out of the file it is holding without sending
 * the rest. The directory's own record of where it starts has to agree with
 * the size of the archive, or the tail is not the one it claims to be.
 */
async function parseStreamDirectory(tail: Buffer, archiveSize: number): Promise<ZipEntry[]> {
  const tailStart = archiveSize - tail.length;
  if (tailStart < 0) throw new BackupError('invalid_archive', 'The ZIP central directory did not arrive whole');
  const location = await locateDirectory(tail, tailStart, () => { throw new BackupError('invalid_archive', 'The ZIP central directory did not arrive whole'); });
  if (location.directoryOffset !== tailStart || location.directorySize > location.end) throw new BackupError('invalid_archive', 'The ZIP central directory did not arrive whole');
  return parseDirectoryEntries(tail.subarray(0, location.directorySize), location.entryCount);
}
/** How long a streamed restore waits for the browser before giving up on it. */
const STREAM_IDLE_MS = 10 * 60 * 1000;
/**
 * An entry this small is gathered whole and written beside the others.
 *
 * A profile is thousands of small files, and writing them one after another
 * in the order they arrive would wait on the disk once per file. Gathered, a
 * handful are written at once while the next ones come in; large files are
 * streamed through on their own, so their size is never their cost in memory.
 */
const STREAM_BUFFERED_ENTRY_BYTES = 1024 * 1024;
/** How many streamed restores may be open at once, each holding its directory. */
const MAX_OPEN_STREAMS = 4;

interface EntrySink {
  write: (piece: Buffer) => Promise<void>;
  close: () => Promise<void>;
  abort: () => void;
}

type StreamState =
  | { readonly kind: 'seek' }
  | { readonly kind: 'header'; readonly parts: Buffer[]; length: number; need: number }
  | { readonly kind: 'data'; remaining: number; readonly sink: EntrySink };

/**
 * A zip restored as it is uploaded, with no copy of it kept anywhere.
 *
 * Saver mode's upload. A zip written to the disk before it is restored is the
 * profile twice over, which a machine with a few gigabytes for everything does
 * not have room for. Here the browser sends the central directory first, which
 * is enough to check the archive and show what it holds; then the archive
 * itself in order, a chunk at a time, and each entry is written to its place
 * as its bytes go past. Bytes no planned entry needs are passed over.
 *
 * The central directory is the authority on where each entry starts and how
 * long it is, so entries written with a data descriptor - sizes unknown in the
 * local header - stream as well as any other.
 */
export class ArchiveStream {
  public readonly id = randomUUID();
  /** The next chunk expected; an earlier one is a retry of one already taken. */
  public nextIndex = 0;
  private position = 0;
  private plan: readonly PlannedEntry[] = [];
  private next = 0;
  private state: StreamState = { kind: 'seek' };
  private receiving = false;
  private finished = false;
  private failure: Error | null = null;
  private readonly readyWaiters = new Set<() => void>();
  private readonly pending = new Set<Promise<void>>();
  private completed = 0;
  private onProgress: ((progress: { completed: number; total: number }) => void) | undefined;
  private settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | null = null;
  private checkpoint: (() => Promise<void>) | undefined;

  public constructor(
    public readonly archiveSize: number,
    /** @internal */ public readonly entries: readonly ZipEntry[],
    public readonly preview: RestorePreview,
    private readonly onEnd: () => void,
  ) {
    this.touch();
  }

  /** Bytes of the archive taken so far. */
  public get received(): number { return this.position; }

  /** Whether every file the restore needs has been written. */
  public get done(): boolean { return this.finished; }

  /**
   * Wait until the restore is ready for bytes, for up to `ms`.
   *
   * It is not ready until SillyTavern has stopped and the current data has
   * gone to R2, which can be minutes; the browser asks again rather than
   * holding one request open that long.
   */
  public async whenReady(ms: number): Promise<boolean> {
    if (this.receiving || this.failure) return this.receiving;
    await new Promise<void>((resolvePromise) => {
      const timer = setTimeout(() => { this.readyWaiters.delete(wake); resolvePromise(); }, ms);
      const wake = (): void => { clearTimeout(timer); resolvePromise(); };
      this.readyWaiters.add(wake);
    });
    if (this.failure) throw this.failure;
    return this.receiving;
  }

  /**
   * Take chunk `index`, and write whatever it completes.
   *
   * Chunks are taken strictly in order and one at a time. A chunk sent again
   * because its answer was lost is recognised by its index and taken once.
   */
  public async push(index: number, chunk: Buffer): Promise<{ done: boolean; received: number }> {
    const run = this.lock.then(async () => {
      if (this.failure) throw this.failure;
      if (!this.receiving) throw new BackupError('upload_not_ready', 'The restore is not ready for the upload yet');
      if (index < this.nextIndex || this.finished) return { done: this.finished, received: this.position };
      if (index !== this.nextIndex) throw new BackupError('invalid_upload_chunk', `Expected upload chunk ${this.nextIndex}`);
      this.touch();
      try {
        await this.checkpoint?.();
        await this.consume(chunk);
        this.nextIndex += 1;
        if (this.position > this.archiveSize) throw new BackupError('upload_too_large', 'More was uploaded than the archive holds');
        if (this.next >= this.plan.length) await this.complete();
        else if (this.position === this.archiveSize) throw new BackupError('invalid_archive', 'The archive ended before every file in it had arrived');
      } catch (error: unknown) {
        this.fail(error instanceof Error ? error : new Error('The upload failed'));
        throw this.failure;
      }
      return { done: this.finished, received: this.position };
    });
    this.lock = run.catch(() => undefined);
    return await run;
  }

  /** Give up: the restore waiting on this fails with `error`. */
  public fail(error: Error): void {
    if (this.failure || this.finished) return;
    this.failure = error;
    if (this.state.kind === 'data') this.state.sink.abort();
    this.stopClock();
    for (const wake of this.readyWaiters) wake();
    this.settle?.reject(error);
    this.onEnd();
  }

  /** @internal Called by the restore once it has planned where each entry goes. */
  public async receive(plan: readonly PlannedEntry[], hooks: WriteHooks = {}): Promise<void> {
    const { onProgress, signal } = hooks;
    this.checkpoint = hooks.checkpoint;
    if (this.failure) throw this.failure;
    this.plan = [...plan].sort((left, right) => left.entry.localOffset - right.entry.localOffset);
    this.onProgress = onProgress;
    const parents = new Set(this.plan.map((item) => resolve(item.target, '..')));
    await runPooled([...parents], ioConcurrency(), async (parent) => { await mkdir(parent, { recursive: true }); });
    const settled = new Promise<void>((resolvePromise, reject) => { this.settle = { resolve: resolvePromise, reject }; });
    signal?.addEventListener('abort', () => this.fail(new BackupError('operation_canceled', 'The operation was stopped')), { once: true });
    if (signal?.aborted) this.fail(new BackupError('operation_canceled', 'The operation was stopped'));
    if (this.failure) throw this.failure;
    this.receiving = true;
    this.touch();
    for (const wake of this.readyWaiters) wake();
    if (this.plan.length === 0) await this.complete();
    return await settled;
  }

  private async consume(chunk: Buffer): Promise<void> {
    let at = 0;
    while (at < chunk.length && !this.finished) {
      const absolute = this.position + at;
      const state = this.state;
      if (state.kind === 'seek') {
        const item = this.plan[this.next];
        if (!item) break;
        if (item.entry.localOffset < absolute) throw new BackupError('unsafe_archive', `Archive entries overlap: ${item.entry.name}`);
        const skip = Math.min(chunk.length - at, item.entry.localOffset - absolute);
        at += skip;
        if (absolute + skip === item.entry.localOffset) this.state = { kind: 'header', parts: [], length: 0, need: 30 };
        continue;
      }
      if (state.kind === 'header') {
        const take = Math.min(state.need - state.length, chunk.length - at);
        state.parts.push(chunk.subarray(at, at + take));
        state.length += take;
        at += take;
        if (state.length < state.need) continue;
        const header = Buffer.concat(state.parts);
        if (header.readUInt32LE(0) !== 0x04034b50) throw new BackupError('invalid_archive', 'The ZIP local header is corrupt');
        const need = 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        if (state.need < need) { state.need = need; continue; }
        await this.startEntry();
        continue;
      }
      const take = Math.min(state.remaining, chunk.length - at);
      await state.sink.write(chunk.subarray(at, at + take));
      state.remaining -= take;
      at += take;
      if (state.remaining === 0) await this.endEntry(state.sink);
    }
    this.position += chunk.length;
  }

  private async startEntry(): Promise<void> {
    const item = this.plan[this.next]!;
    const sink = item.entry.compressedSize <= STREAM_BUFFERED_ENTRY_BYTES && item.entry.uncompressedSize <= STREAM_BUFFERED_ENTRY_BYTES * 8
      ? this.bufferedSink(item)
      : await streamedSink(item);
    this.state = { kind: 'data', remaining: item.entry.compressedSize, sink };
    if (item.entry.compressedSize === 0) await this.endEntry(sink);
  }

  private async endEntry(sink: EntrySink): Promise<void> {
    this.state = { kind: 'seek' };
    this.next += 1;
    await sink.close();
  }

  /** Gather the entry, then write it beside the others while the next arrive. */
  private bufferedSink(item: PlannedEntry): EntrySink {
    const parts: Buffer[] = [];
    return {
      write: async (piece) => { parts.push(Buffer.from(piece)); },
      abort: () => undefined,
      close: async () => {
        const task = writeBuffered(item, Buffer.concat(parts)).then(
          () => this.fileWritten(),
          (error: unknown) => this.fail(error instanceof Error ? error : new Error('A file could not be written')),
        );
        this.pending.add(task);
        void task.finally(() => this.pending.delete(task));
        while (this.pending.size >= ioConcurrency() && !this.failure) await Promise.race(this.pending);
        if (this.failure) throw this.failure;
      },
    };
  }

  private fileWritten(): void {
    this.completed += 1;
    const total = this.plan.length;
    if (this.completed === total || this.completed % 25 === 0) this.onProgress?.({ completed: this.completed, total });
  }

  private async complete(): Promise<void> {
    while (this.pending.size > 0) await Promise.race(this.pending);
    if (this.failure) throw this.failure;
    // A large entry is written in line and counted here; a buffered one is
    // counted when its write lands.
    this.completed = this.plan.length;
    this.onProgress?.({ completed: this.completed, total: this.plan.length });
    this.finished = true;
    this.stopClock();
    this.settle?.resolve();
    this.onEnd();
  }

  /** A browser that stops sending is a browser that has gone. */
  private touch(): void {
    this.stopClock();
    this.idle = setTimeout(() => this.fail(new BackupError('upload_abandoned', 'Nothing arrived from the browser for ten minutes, so the upload was given up')), STREAM_IDLE_MS);
    this.idle.unref();
  }

  private stopClock(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }
}

async function writeBuffered(item: PlannedEntry, data: Buffer): Promise<void> {
  const { entry, target } = item;
  let bytes: Buffer;
  if (entry.compressedSize === 0) bytes = Buffer.alloc(0);
  else if (entry.compression === 0) bytes = data;
  // Bounded by what the directory says, so a small entry that inflates to
  // gigabytes fails here instead of in the process's memory.
  else bytes = await new Promise<Buffer>((resolvePromise, reject) => {
    inflateRaw(data, { maxOutputLength: Math.max(1, entry.uncompressedSize) }, (error, result) => { if (error) reject(new BackupError('invalid_archive', `Archive entry size mismatch: ${entry.name}`)); else resolvePromise(result); });
  });
  if (bytes.length !== entry.uncompressedSize) throw new BackupError('invalid_archive', `Archive entry size mismatch: ${entry.name}`);
  // Nothing else stands between a damaged upload and the profile: there is no
  // copy of the archive to read again.
  if ((crc32(bytes) >>> 0) !== entry.crc) throw new BackupError('invalid_archive', `Archive entry is damaged: ${entry.name}`);
  await retryReadOnly(target, () => writeFile(target, bytes, { mode: 0o600 }));
}

/** Stream a large entry straight through to its file, never holding it whole. */
async function streamedSink(item: PlannedEntry): Promise<EntrySink> {
  const { entry, target } = item;
  // Git's read-only objects refuse to be opened for writing; a stream cannot
  // be retried, so the attribute is cleared first rather than after a failure.
  await chmod(target, 0o600).catch(() => undefined);
  const input = new PassThrough();
  const guard = new SizeGuard(entry.uncompressedSize, entry.name);
  const output = createWriteStream(target, { mode: 0o600 });
  const done = entry.compression === 8 ? pipeline(input, createInflateRaw(), guard, output) : pipeline(input, guard, output);
  done.catch(() => undefined);
  return {
    write: async (piece) => {
      if (!input.write(piece)) await Promise.race([once(input, 'drain'), done]);
    },
    abort: () => { input.destroy(); },
    close: async () => {
      input.end();
      await done;
      if (guard.bytes !== entry.uncompressedSize) throw new BackupError('invalid_archive', `Archive entry size mismatch: ${entry.name}`);
      if (guard.crc !== entry.crc) throw new BackupError('invalid_archive', `Archive entry is damaged: ${entry.name}`);
    },
  };
}

/** Count and checksum what passes, and refuse more than the directory said there would be. */
class SizeGuard extends Transform {
  public bytes = 0;
  private running = 0;

  public get crc(): number { return this.running >>> 0; }

  public constructor(limit: number, name: string) {
    super({
      transform: (chunk: Buffer, _encoding, callback) => {
        this.bytes += chunk.length;
        this.running = crc32(chunk, this.running);
        if (this.bytes > limit) { callback(new BackupError('invalid_archive', `Archive entry size mismatch: ${name}`)); return; }
        callback(null, chunk);
      },
    });
  }
}

function validateArchiveEntryName(name: string): void {
  const normalized = name.replaceAll('\\', '/');
  if (normalized.includes('\0') || normalized.startsWith('/') || /^[A-Za-z]:/u.test(normalized) || normalized.split('/').includes('..')) throw new BackupError('unsafe_archive', `Unsafe archive path: ${name}`);
}

function safePath(root: string, name: string): string {
  const candidate = resolve(root, ...name.replaceAll('\\', '/').split('/').filter((piece) => piece.length > 0 && piece !== '.'));
  const rootResolved = resolve(root);
  const relativeCandidate = relative(rootResolved, candidate);
  if (relativeCandidate.startsWith('..') || relativeCandidate.split(/[\\/]/u).includes('..')) throw new BackupError('unsafe_archive', `Archive path escapes destination: ${name}`);
  return candidate;
}

function otherUserPath(dataPath: string, name: string): string {
  const parsed = parseOtherUserName(name);
  if (!parsed) throw new BackupError('unsafe_archive', `Unsafe user archive path: ${name}`);
  const userRoot = safePath(dataPath, parsed.handle);
  const target = safePath(userRoot, parsed.inner);
  if (target === userRoot) throw new BackupError('unsafe_archive', `Unsafe user archive path: ${name}`);
  return target;
}

function mixDigest(acc: Uint32Array, entry: string): void {
  const digest = createHash('sha256').update(entry, 'utf8').digest();
  let carry = 0;
  for (let index = 0; index < 8; index += 1) {
    const sum = acc[index]! + digest.readUInt32LE(index * 4) + carry;
    acc[index] = sum >>> 0;
    carry = sum >= 0x100000000 ? 1 : 0;
  }
}

async function resolveProfileDataRoot(profile: Profile): Promise<string> {
  if (profile.layout !== 'data') return resolve(profile.dataPath);
  const defaultUserRoot = join(resolve(profile.dataPath), DEFAULT_USER_HANDLE);
  if (await exists(defaultUserRoot)) return defaultUserRoot;
  const legacyMarkers = ['settings.json', 'characters', 'chats', 'worlds', 'groups'];
  if ((await Promise.all(legacyMarkers.map((name) => exists(join(profile.dataPath, name)))).then((items) => items.some(Boolean)))) return resolve(profile.dataPath);
  return defaultUserRoot;
}

/**
 * List the profile's files that the archive is not going to overwrite.
 *
 * This is what a replace has to delete, so that the profile ends up holding
 * exactly what the backup held. Only the directories SillyTavern keeps for its
 * own running state are exempt; use merge when the archive is meant to be laid
 * over the current data rather than to become it.
 */
async function collectObsolete(root: string, isDataRoot: boolean, keep: ReadonlySet<string>): Promise<string[]> {
  const obsolete: string[] = [];
  const limiter = createIoLimiter(ioConcurrency());
  const visit = async (current: string, depth: number): Promise<void> => {
    let children;
    try {
      children = await limiter.run(() => readdir(current, { withFileTypes: true }));
    } catch (error: unknown) {
      if (isFileNotFound(error)) return;
      throw error;
    }
    await Promise.all(children.map(async (child) => {
      if (depth === 0 && isPreservedAtRoot(child.name, isDataRoot)) return;
      const full = join(current, child.name);
      if (child.isSymbolicLink()) return;
      if (child.isDirectory()) {
        await visit(full, depth + 1);
        return;
      }
      if (!keep.has(full)) obsolete.push(full);
    }));
  };
  await visit(root, 0);
  return obsolete;
}

/**
 * Remove the folders a replace leaves with nothing in them.
 *
 * A replace deletes files, and the folders that held them stayed behind. An
 * extension the backup did not hold became an empty folder, and SillyTavern
 * named every one of them in its log on each start as an extension with no
 * manifest. The profile is meant to end up as the backup was, and the backup
 * had no such folder.
 *
 * The user directory's own top-level folders are left alone even when empty:
 * they are SillyTavern's layout, not anything restored.
 */
async function pruneEmptyDirectories(root: string, isDataRoot: boolean): Promise<void> {
  const limiter = createIoLimiter(ioConcurrency());
  // Whether `current` is empty once its empty folders are gone.
  const visit = async (current: string, depth: number): Promise<boolean> => {
    let children;
    try {
      children = await limiter.run(() => readdir(current, { withFileTypes: true }));
    } catch {
      return false;
    }
    const emptied = await Promise.all(children.map(async (child) => {
      if (depth === 0 && isPreservedAtRoot(child.name, isDataRoot)) return false;
      if (child.isSymbolicLink() || !child.isDirectory()) return false;
      const full = join(current, child.name);
      if (!await visit(full, depth + 1) || depth === 0) return false;
      try {
        await limiter.run(() => rmdir(full));
        return true;
      } catch {
        return false;
      }
    }));
    return emptied.every(Boolean);
  };
  await visit(root, 0);
}

function isPreservedAtRoot(name: string, isDataRoot: boolean): boolean {
  if (name.startsWith(STAGING_PREFIX) || name.startsWith(TRASH_PREFIX)) return true;
  return isDataRoot && PRESERVED_DATA_ROOT_NAMES.has(name);
}

async function removeAll(paths: readonly string[]): Promise<void> {
  await runPooled(paths, ioConcurrency(), async (path) => {
    try {
      await rm(path, { force: true });
    } catch (error: unknown) {
      // The same read-only git objects a write trips over also refuse deletion.
      if (!isPermissionError(error)) throw error;
      await chmod(path, 0o600).catch(() => undefined);
      await rm(path, { force: true });
    }
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error: unknown) {
    return isFileNotFound(error) ? false : Promise.reject(error);
  }
}

/** A hosted network volume can report ENOTEMPTY while a recursive delete is settling. */
async function removeTree(path: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 250 });
      return;
    } catch (error: unknown) {
      if (!isRetryableRemoveError(error) || attempt === 7) throw error;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 500 * (attempt + 1)));
    }
  }
}

/** A name somebody gave, or the default for its kind, made safe to be a file name. */
function normalizeBackupName(value: string | undefined, profileName: string, createdAt: string, kind: Exclude<BackupKind, 'uploaded'>, slug?: string): string {
  const base = (value?.trim() || defaultBackupName(profileName, kind, new Date(createdAt), slug)).replaceAll(/[\\/:*?"<>|]/gu, '-').slice(0, 120);
  return base.endsWith('.zip') ? base : `${base}.zip`;
}

/** A note is for reading back in a list, so it is kept to a paragraph. */
export const MAX_BACKUP_NOTE_LENGTH = 500;
function normalizeBackupNote(value: string | undefined): string {
  return (value ?? '').trim().slice(0, MAX_BACKUP_NOTE_LENGTH);
}

async function checksumFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function parseManifest(value: unknown): BackupManifest {
  if (!isRecord(value) || value.schemaVersion !== BACKUP_SCHEMA_VERSION || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.createdAt !== 'string' || typeof value.profileId !== 'string' || typeof value.profileName !== 'string' || (value.layout !== 'data' && value.layout !== 'public') || typeof value.sizeBytes !== 'number' || typeof value.checksumSha256 !== 'string' || typeof value.fileCount !== 'number') throw new Error('Invalid backup manifest');
  const source: BackupSource = value.source === 'uploaded' ? 'uploaded' : 'created';
  const kind = typeof value.kind === 'string' && (BACKUP_KINDS as readonly string[]).includes(value.kind) ? value.kind : undefined;
  const { kind: _stored, autoNamed, note, purpose, remote, contents: rawContents, ...rest } = value;
  const kept = typeof note === 'string' ? normalizeBackupNote(note) : '';
  const why = typeof purpose === 'string' && (BACKUP_PURPOSES as readonly string[]).includes(purpose) ? purpose : undefined;
  const from = typeof remote === 'string' && (R2_CONNECTION_MODES as readonly string[]).includes(remote) ? remote : undefined;
  const contents = parseContents(rawContents);
  return { ...rest, source, ...(kind ? { kind } : {}), ...(autoNamed === true ? { autoNamed: true } : {}), ...(why ? { purpose: why } : {}), ...(kept ? { note: kept } : {}), ...(from ? { remote: from } : {}), ...(contents ? { contents } : {}) } as unknown as BackupManifest;
}

function parseContents(value: unknown): BackupContents | undefined {
  if (!isRecord(value) || !isRecord(value.missing)) return undefined;
  const { chats, characters, worlds, backgrounds, extensions, users, missing } = value;
  if (
    typeof chats !== 'number' || typeof characters !== 'number' || typeof worlds !== 'number' ||
    typeof backgrounds !== 'number' || typeof extensions !== 'number' || typeof users !== 'number' ||
    typeof missing.count !== 'number' || !Array.isArray(missing.names) ||
    !missing.names.every((name) => typeof name === 'string')
  ) return undefined;
  const plugins = parseBackupPlugins(value.plugins);
  return {
    ...(plugins ? { plugins } : {}),
    chats, characters, worlds, backgrounds, extensions, users,
    missing: { count: missing.count, names: [...missing.names] },
  };
}

function parseSchedule(value: unknown): LocalBackupSchedule | null {
  if (!isRecord(value)) return null;
  const minutes = value.intervalMinutes;
  return typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 0 && minutes <= MAX_LOCAL_INTERVAL_MINUTES ? { intervalMinutes: minutes } : null;
}

/** How many manager-written archives a profile keeps. One, unless asked otherwise. */
function localRetention(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.STM_LOCAL_BACKUPS);
  if (Number.isSafeInteger(configured) && configured >= 1 && configured <= MAX_LOCAL_RETENTION) return configured;
  return DEFAULT_LOCAL_RETENTION;
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }
function isFsError(error: unknown): boolean { return isRecord(error) && typeof error.code === 'string'; }
function isFileNotFound(error: unknown): boolean { return isRecord(error) && error.code === 'ENOENT'; }
function isVanishedError(error: unknown): boolean { return isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR'); }
function isRetryableRemoveError(error: unknown): boolean { return isRecord(error) && ['EBUSY', 'ENOTEMPTY', 'EPERM'].includes(String(error.code)); }
function isPermissionError(error: unknown): boolean { return isRecord(error) && ['EPERM', 'EACCES'].includes(String(error.code)); }
function findSignature(buffer: Buffer, signature: number): number { for (let index = buffer.length - 4; index >= 0; index -= 1) if (buffer.readUInt32LE(index) === signature) return index; return -1; }
function validateUploadId(value: string): void {
  if (!/^[A-Za-z0-9_-]{8,64}$/u.test(value)) throw new BackupError('invalid_upload_id', 'The upload id is invalid');
}

async function moveArchive(source: string, target: string): Promise<void> {
  try {
    await rename(source, target);
  } catch (error: unknown) {
    if (!isRecord(error) || error.code !== 'EXDEV') throw error;
    await pipeline(createReadStream(source), createWriteStream(target, { mode: 0o600 }));
    await rm(source, { force: true });
  }
}

function onceDrain(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    // Take both listeners off on the first event. Leaving the error listener
    // behind on every backpressure wait accumulated one per pause, which is
    // what made a long backup warn about eleven error listeners on one stream.
    function onDrain(): void { stream.removeListener('error', onError); resolvePromise(); }
    function onError(error: Error): void { stream.removeListener('drain', onDrain); reject(error); }
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}
