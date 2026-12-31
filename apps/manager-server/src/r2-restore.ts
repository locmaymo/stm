import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { lstat, open as openFile, readdir, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { logEvent, type BackupManifest, type LogEvent, type LogSink, type OtherDevice, type Profile, type R2SnapshotSummary, type RestoreMode, type RestorePreview, type TransferProgress } from '../../../packages/contracts/src/index.js';
import { BackupStore, isConfigName, normalizeSeparators, type ImportEntry, type RestoreFile, type RestoreOptions } from '../../../packages/backup/src/index.js';
import { R2Manager } from '../../../packages/r2/src/index.js';
import type { FileChunk, HashedFile, R2Snapshot } from '../../../packages/r2/src/sync.js';
import { ioConcurrency } from '../../../packages/platform/src/index.js';
import { planChatMerge } from './merge-chats.js';
import { decideTrim, megabytes, memoryGuard, roomCheck } from './headroom.js';

/** Names Windows keeps for devices, with or without an extension. */
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
// eslint-disable-next-line no-control-regex
const WINDOWS_FORBIDDEN = /[<>:"|?*\\\u0000-\u001f]/u;

/** Code-unit order so case-collision decisions agree across devices and locales. */
function byCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Whether a snapshot entry name cannot be stored on this platform's filesystem. */
function isUnholdableName(name: string, windowsNames: boolean): boolean {
  const segments = name.split('/');
  if (name === '' || name.includes('\u0000') || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return true;
  if (!windowsNames) return false;
  if (/^[A-Za-z]:/u.test(name)) return true;
  return segments.some((segment) => WINDOWS_FORBIDDEN.test(segment) || WINDOWS_RESERVED.test(segment) || /[. ]$/u.test(segment));
}

/**
 * Filter another device's snapshot files for restoring onto this device.
 *
 * `config.yaml`/`config.yml` belong to each device (port and local runtime
 * defaults) and are never brought over. Files this filesystem cannot hold
 * (Windows-forbidden names, or case-only collisions on case-insensitive
 * filesystems) are skipped and returned in `unheld` so `tookDevice` carries
 * them forward instead of breaking the restore or deleting them for other devices.
 */
export function filterDeviceFiles(
  files: readonly HashedFile[],
  options: { readonly platform?: NodeJS.Platform } = {},
): { readonly files: HashedFile[]; readonly unheld: string[] } {
  const platform = options.platform ?? process.platform;
  const windowsNames = platform === 'win32';
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const sorted = [...files].sort((left, right) => byCodeUnit(left.name, right.name));
  const kept: HashedFile[] = [];
  const unheld: string[] = [];
  const seen = new Set<string>();
  for (const file of sorted) {
    const normalized = normalizeSeparators(file.name);
    if (isConfigName(normalized)) continue;
    if (isUnholdableName(normalized, windowsNames)) {
      unheld.push(file.name);
      continue;
    }
    const folded = caseInsensitive ? normalized.toLowerCase() : normalized;
    if (seen.has(folded)) {
      unheld.push(file.name);
      continue;
    }
    seen.add(folded);
    kept.push(file);
  }
  return { files: kept, unheld };
}

/** Find the other device whose current recovery point matches `(profileId, snapshotId)`. */
export async function findDeviceForSnapshot(r2: R2Manager, profileId: string, snapshotId: string, options: { readonly refreshIfUnchecked?: boolean } = {}): Promise<OtherDevice | null> {
  let status = await r2.devices().catch(() => null);
  if (options.refreshIfUnchecked && (!status || status.checkedAt === null)) {
    status = await r2.devices({ atMostEvery: 0 }).catch(() => null) ?? status;
  }
  return status?.others.find((device) => device.profileId === profileId && device.snapshotId === snapshotId) ?? null;
}

/**
 * How large a file may be and still be fetched ahead of when it is needed.
 *
 * A profile is mostly small files, and fetching them one at a time means one
 * network round trip each: eleven thousand of those in a row is most of an
 * hour of waiting on latency rather than on bandwidth. Reading ahead fixes
 * that, and the size limit is what stops reading ahead from holding several
 * large files in memory at once - those are few, and their round trips are
 * already paid for by the megabytes that follow them.
 */
const PREFETCH_MAX_FILE_BYTES = 8 * 1024 * 1024;

export interface FetchSnapshotOptions {
  readonly profile: Profile;
  readonly r2: R2Manager;
  readonly backups: BackupStore;
  readonly snapshotId: string;
  /**
   * Which profile in the bucket the recovery point belongs to, when that is not
   * the profile it is being brought back into.
   *
   * Profile identifiers are made on the machine that made the profile, so a
   * machine whose disk was emptied comes back with a new one and finds its own
   * recovery points filed under a name it no longer has. The stored chunks are
   * shared across every profile in the bucket, so reading a point from one and
   * restoring it into another costs nothing extra and is what makes a wiped
   * machine recoverable at all.
   */
  readonly sourceProfileId?: string;
  readonly logger?: LogSink;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: TransferProgress) => void;
}

/**
 * Bring one recovery point back from R2 into the local backup library.
 *
 * It arrives as an ordinary archive, which is the point: restoring it is then
 * the path that already exists and has been proven, rather than a second way
 * of writing into a profile that would have to be made safe all over again.
 */
export async function fetchSnapshotToLibrary(options: FetchSnapshotOptions): Promise<{ manifest: BackupManifest; preview: RestorePreview }> {
  const { profile, r2, backups, snapshotId } = options;
  const snapshot = await r2.readSnapshot(options.sourceProfileId ?? profile.id, snapshotId);
  const files = [...snapshot.files].sort((left, right) => left.name.localeCompare(right.name));
  // Known before the first request, because the recovery point records the size
  // of everything it names. That is what makes an estimate possible at all.
  const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  options.logger?.(logEvent('r2.fetching', `[r2] fetching recovery point ${snapshot.createdAt} (${files.length} files)`, { createdAt: snapshot.createdAt, files: files.length }));
  let completedBytes = 0;
  const remote = (await r2.getConfig()).mode;
  const result = await backups.importFromEntries(profile, {
    kind: 'r2',
    remote,
    takenAt: snapshot.createdAt,
    total: files.length,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? {
      onProgress: ({ completed }: { completed: number; total: number }) => {
        completedBytes += files[completed - 1]?.sizeBytes ?? 0;
        options.onProgress?.({ completedBytes, totalBytes, completedItems: completed, totalItems: files.length });
      },
    } : {}),
    // A machine short of memory reads as few files ahead as its disk does.
    entries: entriesFor(r2, files, backups.saving ? ioConcurrency() : await r2.transfers(), options.signal),
  });
  options.logger?.(logEvent('r2.fetched', `[r2] recovery point ${snapshot.createdAt} is in the backup library as ${result.manifest.name}`, { createdAt: snapshot.createdAt, name: result.manifest.name }));
  return result;
}

export interface RestoreSnapshotOptions {
  readonly profile: Profile;
  readonly r2: R2Manager;
  readonly backups: BackupStore;
  /** Read before anything else happens; see `restoreSnapshotInPlace`. */
  readonly snapshot: R2Snapshot;
  readonly mode: RestoreMode;
  readonly force?: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: TransferProgress) => void;
  readonly onStatus?: (step: LogEvent) => void;
  readonly logger?: LogSink;
  /** Leave the junk out; see `isJunk`. */
  readonly trim?: boolean;
  /** Write beside the profile and exchange in one step; see `RestoreOptions.swap`. */
  readonly swap?: RestoreOptions['swap'];
  /** Called between files; saver mode's memory guard. */
  readonly checkpoint?: () => Promise<void>;
  /** Called once old files are gone and before writing; see `roomCheck`. */
  readonly recheck?: (neededBytes: number) => Promise<void>;
}

/**
 * Put a recovery point straight into the profile, with no archive in between.
 *
 * Saver mode's way back from R2. Bringing a point into the library first put
 * the profile on the disk twice - the rebuilt zip and then the files - and a
 * machine with a few gigabytes for everything had room for it once. Here each
 * file goes to its place as its chunks arrive; the restore's own checks are
 * the ones a zip gets.
 *
 * The recovery point is read by the caller before SillyTavern is stopped or
 * anything is sent to R2: what the restore is going to write is then fixed in
 * memory, so a copy of the current data pushed to the bucket a moment later
 * cannot thin away the index being restored. Its chunks stay, because only the
 * daily sweep collects chunks and the scheduler does not run during a restore.
 *
 * The caller owns stopping SillyTavern.
 */
export async function restoreSnapshotInPlace(options: RestoreSnapshotOptions): Promise<RestorePreview> {
  const { profile, r2, backups, snapshot, signal } = options;
  const merge = options.mode === 'merge'
    ? await planChatMerge({ profile, backups, r2, files: snapshot.files, label: r2.deviceLabel() })
    : null;
  const files = snapshot.files.filter((file) => !merge?.keep.has(file.name) && !merge?.copies.has(file.name)).sort((left, right) => left.name.localeCompare(right.name));
  const copies = merge?.copies ?? new Map<string, Buffer>();
  const byName = new Map(files.map((file) => [file.name, file]));
  const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  options.logger?.(logEvent('r2.restoringInPlace', `[r2] restoring recovery point ${snapshot.createdAt} straight into the profile (${files.length} files)`, { createdAt: snapshot.createdAt, files: files.length }));
  // Counted per file, so a file whose write is retried is not counted twice.
  const counted = new Map<string, number>();
  let completedBytes = 0;
  let completedItems = 0;
  const report = (): void => options.onProgress?.({ completedBytes, totalBytes, completedItems, totalItems: files.length });
  async function* open(file: RestoreFile): AsyncGenerator<Buffer> {
    const copy = copies.get(file.name);
    if (copy) { yield copy; return; }
    const hashed = byName.get(file.name);
    if (!hashed) return;
    const here = await backups.pathOf(profile, file.name).catch(() => null);
    let position = 0;
    for (const chunk of hashed.chunks) {
      throwIfStopped(signal);
      // Most of a profile is the same as last time, so what this machine already
      // holds byte for byte is copied from its own disk instead of downloaded.
      const bytes = (here ? await readMatching(here, chunk) : null) ?? await r2.readBlob(chunk.hash, file.name);
      position += bytes.length;
      const before = counted.get(file.name) ?? 0;
      if (position > before) { completedBytes += position - before; counted.set(file.name, position); report(); }
      yield bytes;
    }
  }
  const preview = await backups.restoreFiles(profile, {
    mode: options.mode,
    files: [
      ...files.map((file) => ({ name: file.name, sizeBytes: file.sizeBytes })),
      ...[...copies].map(([name, bytes]) => ({ name, sizeBytes: bytes.length })),
    ],
    open,
    ...(options.force ? { force: true } : {}),
    ...(options.trim ? { trim: true } : {}),
    ...(options.swap ? { swap: options.swap } : {}),
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    ...(options.recheck ? { recheck: options.recheck } : {}),
    ...(signal ? { signal } : {}),
    ...(options.onStatus ? { onStatus: options.onStatus } : {}),
    onProgress: ({ completed }) => { completedItems = completed; report(); },
  });
  options.logger?.(logEvent('r2.restoredInPlace', `[r2] recovery point ${snapshot.createdAt} is back in this profile`, { createdAt: snapshot.createdAt }));
  return preview;
}

/** One piece of a file on this disk, or null when it is not the piece asked for. */
async function readMatching(path: string, chunk: FileChunk): Promise<Buffer | null> {
  let handle: FileHandle | null = null;
  try {
    if (!(await lstat(path)).isFile()) return null;
    handle = await openFile(path, 'r');
    const bytes = Buffer.alloc(chunk.length);
    const { bytesRead } = await handle.read(bytes, 0, chunk.length, chunk.offset);
    return bytesRead === chunk.length && createHash('sha256').update(bytes).digest('hex') === chunk.hash ? bytes : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * The archive entries for a recovery point, in order, reading ahead where it pays.
 *
 * Order matters because the archive is written as it is produced, so this
 * cannot simply fetch whatever finishes first.
 */
async function* entriesFor(r2: R2Manager, files: readonly HashedFile[], ahead: number, signal?: AbortSignal): AsyncGenerator<ImportEntry> {
  for await (const { file, buffered } of readAhead(r2, files, Math.max(1, ahead), signal)) {
    yield {
      name: file.name,
      // A file small enough to have been read ahead is already here. A large
      // one is streamed a chunk at a time, so its size is never its cost in
      // memory.
      body: buffered ? Readable.from([buffered]) : Readable.from(chunkStream(r2, file, signal)),
    };
  }
}

async function* chunkStream(r2: R2Manager, file: HashedFile, signal?: AbortSignal): AsyncGenerator<Buffer> {
  for (const chunk of file.chunks) {
    throwIfStopped(signal);
    yield await r2.readBlob(chunk.hash, file.name);
  }
}

/**
 * Fetch up to `limit` files at once while handing them back in the original order.
 *
 * Every started fetch is settled before it is looked at, so one that fails does
 * not reject with nobody listening - an unhandled rejection ends the manager
 * process, and this runs against a network that does fail.
 */
async function* readAhead(r2: R2Manager, files: readonly HashedFile[], limit: number, signal?: AbortSignal): AsyncGenerator<{ file: HashedFile; buffered: Buffer | null }> {
  type Settled = { file: HashedFile; buffered: Buffer | null; error?: unknown };
  const inFlight: Array<Promise<Settled>> = [];
  let next = 0;
  const fill = (): void => {
    while (inFlight.length < limit && next < files.length) {
      const file = files[next]!;
      next += 1;
      inFlight.push(load(r2, file, signal).then(
        (buffered) => ({ file, buffered }),
        (error: unknown) => ({ file, buffered: null, error }),
      ));
    }
  };
  fill();
  while (inFlight.length > 0) {
    const settled = await inFlight.shift()!;
    fill();
    if (settled.error !== undefined) throw settled.error;
    yield settled;
  }
}

async function load(r2: R2Manager, file: HashedFile, signal?: AbortSignal): Promise<Buffer | null> {
  throwIfStopped(signal);
  if (file.sizeBytes > PREFETCH_MAX_FILE_BYTES) return null;
  if (file.chunks.length === 0) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  for (const chunk of file.chunks) parts.push(await r2.readBlob(chunk.hash, file.name));
  return Buffer.concat(parts);
}

function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('The download was stopped');
}

export interface RecoverProfileOptions {
  readonly profile: Profile;
  readonly r2: R2Manager;
  readonly backups: BackupStore;
  readonly logger?: LogSink;
  /** Puts the fetched archive into the profile; the caller owns stopping SillyTavern. */
  readonly restore: (archivePath: string) => Promise<void>;
  /**
   * Where the usage log belongs on this machine, when it is wanted back too.
   *
   * Absent leaves it alone. It is not part of the recovery point - it is not
   * profile data and restoring one must never write it into somebody's chat
   * directory - so it is fetched separately, and only here.
   */
  readonly metricsFile?: string;
  /**
   * Where the bytes are, while they are coming.
   *
   * A profile is gigabytes and this runs without anybody having asked for it,
   * so the one thing the reader can be given is a bar that moves. Without it
   * the console showed a line in the log and then nothing at all for however
   * long a few thousand files take, which is the shape of a manager that has
   * hung on first use.
   */
  readonly onProgress?: (progress: TransferProgress) => void;
  /** Stops the download, so a recovery nobody wants is not a thing to sit out. */
  readonly signal?: AbortSignal;
  /**
   * Bring the data back over a profile that already has some.
   *
   * Off by default, and the default is what every automatic path uses: this
   * runs without anybody having asked, and writing over somebody's chats
   * unasked is the one thing it must never do.
   *
   * On when a person pressed Restore everything. They are looking at a card
   * that says what it will do, and the restore underneath takes a safety copy
   * before it writes, so what was here is still in the backup library
   * afterwards.
   */
  readonly force?: boolean;
  /**
   * Write the point straight into the profile rather than through the library.
   *
   * Saver mode, which has no room for the archive; see
   * `restoreSnapshotInPlace`. `restore` is not called.
   */
  readonly inPlace?: boolean;
}

export interface RecoveredProfile {
  /** The archive it came through, or null when it went straight in. */
  readonly manifest: BackupManifest | null;
  readonly point: R2SnapshotSummary;
  readonly fileCount: number;
  readonly sizeBytes: number;
}

/**
 * Bring the newest recovery point back into a profile that has nothing in it.
 *
 * This is what makes a machine that does not keep its disk usable for more than
 * one sitting. Such a host starts every time from the repository as it was
 * checked in: no profile, no chats, no settings - and no stored R2 settings
 * either, which is why the ones that matter here are the ones read from the
 * environment, because the environment is the only part that survives. Given
 * those, the console can notice on the way up that the bucket holds a profile
 * this machine has lost, and put it back before SillyTavern is started on an
 * empty one.
 *
 * Two things make it safe to do without asking. It runs only when the profile
 * holds nothing, so there is nothing it can overwrite; and the recovery point
 * it picks is the newest in the bucket, which is the one the reader would have
 * picked. Anything else - a profile with data in it, a bucket with no recovery
 * points, a fetch that fails - leaves the profile exactly as it was and says so
 * in the log.
 *
 * Returns the recovery point that came back and the archive it arrived as, or
 * null when there was nothing to do.
 */
export async function recoverProfileFromR2(options: RecoverProfileOptions): Promise<RecoveredProfile | null> {
  const { profile, r2, backups, logger } = options;
  const startedEmpty = await isProfileEmpty(profile);
  if (!options.force && !startedEmpty) return null;
  let preferred: R2SnapshotSummary | null;
  try {
    // Pick the newest recovery point from another profile via newestForRecovery.
    preferred = await r2.newestForRecovery(profile.id);
  } catch (error: unknown) {
    // A bucket that cannot be reached on the way up is not a reason to refuse
    // to start. The profile is empty either way, and the reader can restore by
    // hand once the console is open.
    logger?.(logEvent('r2.recoveryUnavailable', `[r2] the bucket could not be checked for a recovery point: ${error instanceof Error ? error.message : 'unknown error'}`, { reason: error instanceof Error ? error.message : 'unknown error' }));
    return null;
  }
  if (!preferred) return null;
  /*
   * Try the chosen point first, and fall back to older points only if it fails
   * to read back (for example, a snapshot written before all chunks arrived).
   */
  const candidates: R2SnapshotSummary[] = [preferred];
  let expanded = false;
  const failures: string[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    logger?.(logEvent('r2.recovering', `[r2] this profile is empty and the bucket holds a recovery point from ${candidate.createdAt}; bringing it back`, { createdAt: candidate.createdAt }));
    try {
      const sourceDevice = await findDeviceForSnapshot(r2, candidate.profileId, candidate.id, { refreshIfUnchecked: true });
      let recovered: Omit<RecoveredProfile, 'point'>;
      let originalSnapshot: R2Snapshot | null = null;
      let unheld: string[] = [];
      if (options.inPlace) {
        originalSnapshot = await r2.readSnapshot(candidate.profileId, candidate.id);
        let targetSnapshot = originalSnapshot;
        if (sourceDevice) {
          const filtered = filterDeviceFiles(originalSnapshot.files);
          targetSnapshot = { ...originalSnapshot, files: filtered.files };
          unheld = filtered.unheld;
        }
        // Nobody is here to be asked, so the fit is decided for them: whole if
        // it fits, without its junk if only that does, and otherwise not - a
        // restore larger than the machine takes the machine down with it.
        const files = targetSnapshot.files.map((file) => ({ name: file.name, sizeBytes: file.sizeBytes }));
        const fit = await decideTrim(backups, profile, { files }, 'replace');
        if (!fit) throw new Error('it is larger than this machine has room for, even without the files SillyTavern can do without');
        if (fit.trim) logger?.(logEvent('r2.recoveryTrimmed', `[r2] leaving out ${megabytes(fit.capacity?.junkBytes ?? 0)} SillyTavern can do without, so the recovery point fits on this machine`, { size: megabytes(fit.capacity?.junkBytes ?? 0) }));
        const preview = await restoreSnapshotInPlace({
          profile, r2, backups, snapshot: targetSnapshot, mode: 'replace', force: true,
          ...(fit.trim ? { trim: true } : {}),
          ...(backups.saving ? { checkpoint: memoryGuard(profile.dataPath), recheck: roomCheck(profile.dataPath) } : {}),
          ...(logger ? { logger } : {}),
          ...(options.onProgress ? { onProgress: options.onProgress } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        recovered = { manifest: null, fileCount: preview.fileCount, sizeBytes: preview.totalBytes };
      } else {
        if (sourceDevice) {
          originalSnapshot = await r2.readSnapshot(candidate.profileId, candidate.id);
          unheld = filterDeviceFiles(originalSnapshot.files).unheld;
        }
        const { manifest } = await fetchSnapshotToLibrary({
          profile, r2, backups,
          snapshotId: candidate.id,
          sourceProfileId: candidate.profileId,
          ...(logger ? { logger } : {}),
          ...(options.onProgress ? { onProgress: options.onProgress } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        const archivePath = await backups.getArchivePath(manifest.id);
        if (!archivePath) throw new Error('the fetched recovery point could not be found in the backup library');
        await options.restore(archivePath);
        recovered = { manifest, fileCount: manifest.fileCount, sizeBytes: manifest.sizeBytes };
      }
      if (sourceDevice && originalSnapshot) {
        await r2.tookDevice(sourceDevice, originalSnapshot, unheld);
      }
      /*
       * The usage history comes back with it, where there is one.
       *
       * Only onto a machine that was empty, which is the state this whole
       * function is for: the log is append-only, and writing the bucket's copy
       * over one that has been added to since would lose whatever was added.
       */
      if (options.metricsFile) {
        await r2.restoreMetricsFile(options.metricsFile).catch((error: unknown) => {
          logger?.(logEvent('r2.metricsRecoveryFailed', `[r2] the usage history could not be brought back: ${error instanceof Error ? error.message : 'unknown error'}`, { reason: error instanceof Error ? error.message : 'unknown error' }));
          return null;
        });
      }
      logger?.(logEvent('r2.recovered', `[r2] the recovery point from ${candidate.createdAt} is back in this profile`, { createdAt: candidate.createdAt }));
      return { ...recovered, point: candidate };
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      failures.push(reason);
      logger?.(logEvent('r2.recoveryPointFailed', `[r2] the recovery point from ${candidate.createdAt} could not be read back (${reason}); trying the one before it`, { createdAt: candidate.createdAt, reason }));
      if (options.inPlace && startedEmpty) await emptyDirectory(profile.dataPath);
      if (options.signal?.aborted) break;
      if (!options.force && !await isProfileEmpty(profile)) break;
      if (!expanded) {
        expanded = true;
        const listed = await r2.listSnapshots().catch(() => [] as R2SnapshotSummary[]);
        for (const older of listed) {
          if (older.profileId === profile.id) continue;
          if (older.profileId === preferred.profileId && older.id === preferred.id) continue;
          candidates.push(older);
        }
      }
    }
  }
  logger?.(logEvent('r2.recoveryFailed', `[r2] no recovery point in the bucket could be brought back: ${failures[0] ?? 'unknown error'}`, { reason: failures[0] ?? 'unknown error' }));
  return null;
}

/**
 * Whether this profile holds nothing worth keeping.
 *
 * A profile directory that a manager has only just made is empty; one that
 * SillyTavern has been started on once is not. Asked by reading the directory
 * rather than by measuring it, because the question is "is there anything here"
 * and walking a profile of eleven thousand files to answer it would be the
 * slowest thing on the way up.
 */
async function emptyDirectory(path: string): Promise<void> {
  const names = await readdir(path).catch(() => [] as string[]);
  await Promise.all(names.map((name) => rm(join(path, name), { recursive: true, force: true, maxRetries: 2 })));
}

export async function isProfileEmpty(profile: Profile): Promise<boolean> {
  try {
    return (await readdir(profile.dataPath)).length === 0;
  } catch {
    // No directory at all is as empty as a directory can be, but it is also the
    // shape of a profile something else is wrong with. Leave it alone.
    return false;
  }
}
