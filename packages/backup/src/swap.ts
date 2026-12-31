import { randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { logEvent, type KeptData, type LogSink, type Profile } from '../../contracts/src/index.js';
import { createIoLimiter, ioConcurrency, runPooled } from '../../platform/src/index.js';
import { BackupError } from './index.js';
import { isCaseInsensitivePlatform } from './shape.js';

export const SWAP_NEXT_DIR = '.stm-next';
export const SWAP_KEPT_DIR = '.stm-kept';
export const SWAP_JOURNAL_FILE = 'journal.json';

const SWAP_TRASH_PREFIX = '.stm-trash-';
const SWAP_STAGING_PREFIX = '.stm-restore-';
const PRESERVED_DATA_ROOT_NAMES = new Set(['_storage', '_cache', '_uploads', '_webpack', 'cookie-secret.txt']);
const CONFIG_UNIT_PATH = 'config.yaml';
const DATA_UNIT_PREFIX = 'data/';
/**
 * Increasing pauses totalling ~6 seconds for transient Windows locks
 * (antivirus, recently closed handles) during rename.
 */
const DEFAULT_RENAME_RETRY_DELAYS_MS: readonly number[] = [50, 100, 200, 400, 800, 1500, 3000];
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);

export type SwapMode = 'merge' | 'replace';
export type SwapState = 'preparing' | 'ready' | 'exchanging' | 'settling' | 'kept';

export interface SwapUnit {
  readonly path: string;
  readonly hasIn: boolean;
  readonly hasLive: boolean;
}

export interface SwapJournal {
  readonly schemaVersion: 1;
  readonly mode: SwapMode;
  readonly state: SwapState;
  readonly roots: readonly string[];
  readonly leave: readonly string[];
  readonly links: readonly string[];
  readonly units: readonly SwapUnit[];
  readonly keptAt: string;
  readonly undone: boolean;
  readonly fileCount?: number;
  readonly sizeBytes?: number;
}

/** @internal Hooks for injecting rename failures and simulated crashes in tests. */
export interface SwapFsHooks {
  readonly rename?: (from: string, to: string) => Promise<void>;
  readonly retryDelaysMs?: readonly number[];
  readonly onJournalWritten?: (journalPath: string, journal: SwapJournal) => Promise<void> | void;
}

export interface SwapContext {
  readonly profile: Profile;
  readonly now: () => Date;
  readonly logger: LogSink;
  readonly trackCleanup: (path: string) => void;
  readonly maxAgeMs: number;
  /** SillyTavern may be using the profile, so nothing in it is moved. */
  readonly inUse?: boolean;
  /** @internal */ readonly hooks?: SwapFsHooks;
}

export interface PrepareSwapSpec {
  readonly mode: SwapMode;
  readonly roots: readonly string[];
  readonly leave: readonly string[];
  readonly initialUnits: readonly string[];
}

export interface PreparedSwap {
  readonly nextDir: string;
  readonly inDir: string;
  readonly targetFor: (liveTarget: string) => string;
  readonly markReady: () => Promise<void>;
  readonly exchange: () => Promise<void>;
  readonly discard: () => Promise<void>;
}

/** Directory beside `profile.dataPath` holding `.stm-next`, `.stm-kept`, and `.stm-trash-*`. */
export function swapSideDir(profile: Profile): string {
  return dirname(resolve(profile.dataPath));
}

export function swapNextDir(profile: Profile): string {
  return join(swapSideDir(profile), SWAP_NEXT_DIR);
}

export function swapKeptDir(profile: Profile): string {
  return join(swapSideDir(profile), SWAP_KEPT_DIR);
}

/**
 * Read and validate a swap journal from `dir`.
 *
 * Returns `null` when absent. When corrupt or carrying unsafe paths, logs once
 * and returns `null` without removing the directory.
 */
export async function readSwapJournal(dir: string, logger: LogSink): Promise<SwapJournal | null> {
  const journalPath = join(dir, SWAP_JOURNAL_FILE);
  let raw: string;
  try {
    raw = await readFile(journalPath, 'utf8');
  } catch (error: unknown) {
    if (isErrorCode(error, 'ENOENT')) return null;
    const reason = error instanceof Error ? error.message : 'unreadable journal';
    logger(logEvent('backup.swapJournalInvalid', `[backup] ignored damaged swap journal at ${journalPath}: ${reason}`, { path: journalPath, reason }));
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parseSwapJournal(parsed);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : 'invalid journal';
    logger(logEvent('backup.swapJournalInvalid', `[backup] ignored damaged swap journal at ${journalPath}: ${reason}`, { path: journalPath, reason }));
    return null;
  }
}

/**
 * Prepare `.stm-next/` beside the profile for a swap restore.
 *
 * Any stale `.stm-next/` is moved to trash first. For `replace`, deep symlinks
 * and junctions inside folders that may be swapped out are recorded now while
 * SillyTavern is still running so the exchange window does no tree walk.
 */
export async function prepareSwap(ctx: SwapContext, spec: PrepareSwapSpec): Promise<PreparedSwap> {
  const dataPath = resolve(ctx.profile.dataPath);
  const configPath = resolve(ctx.profile.configPath);
  const nextDir = swapNextDir(ctx.profile);
  const inDir = join(nextDir, 'in');

  await moveDirToTrashIfExists(ctx, nextDir);

  const links = spec.mode === 'replace'
    ? await findDeepLinks(dataPath, spec.roots, spec.leave)
    : [];

  await mkdir(inDir, { recursive: true });
  const journal: SwapJournal = {
    schemaVersion: 1,
    mode: spec.mode,
    state: 'preparing',
    roots: [...spec.roots],
    leave: [...spec.leave],
    links,
    units: spec.initialUnits.map((path) => ({ path, hasIn: true, hasLive: false })),
    keptAt: '',
    undone: false,
  };
  await writeSwapJournal(nextDir, journal, ctx.hooks);

  let current = journal;
  // What a merge brings that is already there, and how the live file stood when
  // that was seen; see `splitUnchanged`.
  let unchanged: readonly UnchangedFile[] = [];

  return {
    nextDir,
    inDir,
    targetFor: (liveTarget: string): string => {
      if (resolve(liveTarget) === configPath) return join(inDir, CONFIG_UNIT_PATH);
      const rel = relative(dataPath, resolve(liveTarget)).replaceAll('\\', '/');
      if (!isSafeRelativePath(rel)) throw new BackupError('unsafe_archive', `Swap path escapes data directory: ${liveTarget}`);
      return safeChildPath(join(inDir, 'data'), rel);
    },
    markReady: async (): Promise<void> => {
      if (spec.mode === 'merge') {
        const split = await splitUnchanged(ctx.profile, nextDir, current.units);
        unchanged = split.unchanged;
        current = { ...current, units: split.changing };
      }
      current = { ...current, state: 'ready' };
      await writeSwapJournal(nextDir, current, ctx.hooks);
    },
    exchange: async (): Promise<void> => {
      const since = await changedSince(ctx.profile, nextDir, unchanged);
      if (since.length > 0) current = { ...current, units: [...current.units, ...since] };
      await performExchange(ctx, nextDir, current, false);
    },
    discard: async (): Promise<void> => {
      await moveDirToTrashIfExists(ctx, nextDir);
    },
  };
}

/** Return metadata for the profile's kept data, measuring and caching size on first read. */
export async function readKeptData(ctx: SwapContext): Promise<KeptData | null> {
  if (ctx.profile.layout !== 'data') return null;
  const keptDir = swapKeptDir(ctx.profile);
  const journal = await readSwapJournal(keptDir, ctx.logger);
  if (!journal || journal.state !== 'kept') return null;

  let fileCount = journal.fileCount;
  let sizeBytes = journal.sizeBytes;
  if (fileCount === undefined || sizeBytes === undefined) {
    const measured = await measureTree(join(keptDir, 'in'));
    fileCount = measured.fileCount;
    sizeBytes = measured.sizeBytes;
    const updated: SwapJournal = { ...journal, fileCount, sizeBytes };
    try {
      await writeSwapJournal(keptDir, updated, ctx.hooks);
    } catch (error: unknown) {
      if (!isErrorCode(error, 'ENOENT')) throw error;
      return null;
    }
  }
  const changedSince = await hasChatsChangedSince(resolve(ctx.profile.dataPath), Date.parse(journal.keptAt));
  return {
    profileId: ctx.profile.id,
    keptAt: journal.keptAt,
    fileCount,
    sizeBytes,
    undone: journal.undone,
    changedSince,
  };
}

/**
 * Whether any chat or group chat file in the active profile data has been
 * written after `sinceMs`, across both single-user and multi-user layouts.
 */
export async function hasChatsChangedSince(dataPath: string, sinceMs: number): Promise<boolean> {
  if (!Number.isFinite(sinceMs)) return false;
  if (await userChatsChangedSince(dataPath, sinceMs)) return true;
  const entries = await readDirDirents(dataPath);
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    if (entry.name === 'chats' || entry.name === 'group chats') continue;
    if (await userChatsChangedSince(join(dataPath, entry.name), sinceMs)) return true;
  }
  return false;
}

async function userChatsChangedSince(userDir: string, sinceMs: number): Promise<boolean> {
  const chatsDir = join(userDir, 'chats');
  for (const entry of await readDirDirents(chatsDir)) {
    if (entry.isSymbolicLink()) continue;
    const full = join(chatsDir, entry.name);
    if (entry.isDirectory()) {
      for (const child of await readDirDirents(full)) {
        if (child.isSymbolicLink() || !child.isFile() || !child.name.toLowerCase().endsWith('.jsonl')) continue;
        if (await mtimeAfter(join(full, child.name), sinceMs)) return true;
      }
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl') && await mtimeAfter(full, sinceMs)) return true;
  }
  const groupChatsDir = join(userDir, 'group chats');
  for (const entry of await readDirDirents(groupChatsDir)) {
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl')) continue;
    if (await mtimeAfter(join(groupChatsDir, entry.name), sinceMs)) return true;
  }
  return false;
}

async function mtimeAfter(filePath: string, sinceMs: number): Promise<boolean> {
  try {
    const details = await lstat(filePath);
    return details.isFile() && Math.floor(details.mtimeMs) > sinceMs;
  } catch {
    return false;
  }
}

/** Exchange the kept data in `.stm-kept/` with what is currently live. */
export async function exchangeKeptSwap(ctx: SwapContext): Promise<KeptData> {
  if (ctx.profile.layout !== 'data') {
    throw new BackupError('nothing_kept', 'There is no earlier data to put back');
  }
  const keptDir = swapKeptDir(ctx.profile);
  const journal = await readSwapJournal(keptDir, ctx.logger);
  if (!journal || journal.state !== 'kept') {
    throw new BackupError('nothing_kept', 'There is no earlier data to put back');
  }
  const finalJournal = await performExchange(ctx, keptDir, journal, true);
  if (finalJournal.state !== 'kept') return { profileId: ctx.profile.id, keptAt: ctx.now().toISOString(), fileCount: 0, sizeBytes: 0, undone: !journal.undone };
  const measured = await measureTree(join(keptDir, 'in'));
  const withStats: SwapJournal = { ...finalJournal, fileCount: measured.fileCount, sizeBytes: measured.sizeBytes };
  await writeSwapJournal(keptDir, withStats, ctx.hooks);
  return {
    profileId: ctx.profile.id,
    keptAt: withStats.keptAt,
    fileCount: measured.fileCount,
    sizeBytes: measured.sizeBytes,
    undone: withStats.undone,
  };
}

/** Move `.stm-kept/` to trash for background deletion; returns false when nothing valid is kept. */
export async function dropKeptSwap(ctx: SwapContext): Promise<boolean> {
  if (ctx.profile.layout !== 'data') return false;
  const keptDir = swapKeptDir(ctx.profile);
  const journal = await readSwapJournal(keptDir, ctx.logger);
  if (!journal || journal.state !== 'kept') return false;
  return await moveDirToTrashIfExists(ctx, keptDir);
}

/**
 * Recover any interrupted swap, expire kept data older than `maxAgeMs`, and
 * schedule background deletion for any leftover `.stm-trash-*` directories.
 */
export async function settleKeptSwap(ctx: SwapContext): Promise<'nothing' | 'finished' | 'discarded'> {
  if (ctx.profile.layout !== 'data') return 'nothing';
  const side = swapSideDir(ctx.profile);
  const nextDir = swapNextDir(ctx.profile);
  const keptDir = swapKeptDir(ctx.profile);
  const queuedTrash = new Set<string>();
  const trackOnce = (path: string): void => {
    const resolved = resolve(path);
    if (queuedTrash.has(resolved)) return;
    queuedTrash.add(resolved);
    ctx.trackCleanup(resolved);
  };
  const settleCtx: SwapContext = { ...ctx, trackCleanup: trackOnce };

  let outcome: 'nothing' | 'finished' | 'discarded' = 'nothing';

  // 1. Settle `.stm-next` if a restore was interrupted.
  if (await existsLstat(nextDir)) {
    const journal = await readSwapJournal(nextDir, settleCtx.logger);
    if (!journal || journal.state === 'preparing' || journal.state === 'ready' || journal.state === 'kept') {
      await moveDirToTrashIfExists(settleCtx, nextDir);
      outcome = 'discarded';
    } else if (journal.state === 'exchanging') {
      if (!ctx.inUse) outcome = await recoverExchanging(settleCtx, nextDir, journal, false);
    } else if (journal.state === 'settling') {
      await finishSettling(settleCtx, nextDir, journal, false);
      outcome = 'finished';
    }
  }

  // 2. Settle `.stm-kept` if an undo (or the very end of a first restore) was interrupted,
  //    or expire it once it is older than maxAgeMs. Never delete a corrupt `.stm-kept`.
  if (await existsLstat(keptDir)) {
    const journal = await readSwapJournal(keptDir, settleCtx.logger);
    if (journal) {
      if (journal.state === 'exchanging') {
        if (!ctx.inUse) outcome = await recoverExchanging(settleCtx, keptDir, journal, true);
      } else if (journal.state === 'settling') {
        await finishSettling(settleCtx, keptDir, journal, true);
        outcome = 'finished';
      } else if (journal.state === 'kept') {
        const keptMs = Date.parse(journal.keptAt);
        if (Number.isFinite(keptMs) && settleCtx.now().getTime() - keptMs > settleCtx.maxAgeMs) {
          await moveDirToTrashIfExists(settleCtx, keptDir);
        }
      }
    }
  }

  // 3. Queue any leftover `.stm-trash-*` directories for background removal.
  let names: string[];
  try {
    names = await readdir(side);
  } catch (error: unknown) {
    if (!isErrorCode(error, 'ENOENT')) throw error;
    names = [];
  }
  for (const name of names) {
    if (name.startsWith(SWAP_TRASH_PREFIX)) trackOnce(join(side, name));
  }

  return outcome;
}

interface UnchangedFile {
  readonly unit: SwapUnit;
  readonly size: number;
  readonly mtimeMs: number;
}

/**
 * Set aside what a merge brings that the profile already holds, byte for byte.
 *
 * Merging a backup of the same profile is nearly all such files, and moving
 * each of them twice for nothing kept SillyTavern off for twenty seconds. They
 * are compared here, while it still runs.
 */
async function splitUnchanged(profile: Profile, dir: string, units: readonly SwapUnit[]): Promise<{ readonly changing: SwapUnit[]; readonly unchanged: UnchangedFile[] }> {
  const dataPath = resolve(profile.dataPath);
  const configPath = resolve(profile.configPath);
  const changing: SwapUnit[] = [];
  const unchanged: UnchangedFile[] = [];
  await runPooled(units, ioConcurrency(), async (unit) => {
    const { inPath, livePath } = resolveUnitPaths(unit.path, dataPath, configPath, dir);
    try {
      const [incoming, live] = await Promise.all([lstat(inPath), lstat(livePath)]);
      if (live.isFile() && incoming.size === live.size && await sameBytes(inPath, livePath)) {
        unchanged.push({ unit, size: live.size, mtimeMs: live.mtimeMs });
        return;
      }
    } catch { /* not there, or not readable: it is exchanged */ }
    changing.push(unit);
  });
  return { changing, unchanged };
}

/** Of those, the ones SillyTavern wrote to after they were compared. */
async function changedSince(profile: Profile, dir: string, files: readonly UnchangedFile[]): Promise<SwapUnit[]> {
  const dataPath = resolve(profile.dataPath);
  const configPath = resolve(profile.configPath);
  const changed: SwapUnit[] = [];
  await runPooled(files, ioConcurrency(), async ({ unit, size, mtimeMs }) => {
    const live = await lstat(resolveUnitPaths(unit.path, dataPath, configPath, dir).livePath).catch(() => null);
    if (!live?.isFile() || live.size !== size || live.mtimeMs !== mtimeMs) changed.push(unit);
  });
  return changed;
}

async function sameBytes(left: string, right: string): Promise<boolean> {
  const other = createReadStream(right)[Symbol.asyncIterator]();
  let rest: Buffer = Buffer.alloc(0);
  try {
    for await (const chunk of createReadStream(left) as AsyncIterable<Buffer>) {
      while (rest.length < chunk.length) {
        const next = await other.next() as IteratorResult<Buffer>;
        if (next.done) return false;
        rest = rest.length === 0 ? next.value : Buffer.concat([rest, next.value]);
      }
      if (!chunk.equals(rest.subarray(0, chunk.length))) return false;
      rest = rest.subarray(chunk.length);
    }
    return rest.length === 0 && (await other.next()).done === true;
  } finally {
    await other.return?.();
  }
}

async function performExchange(ctx: SwapContext, dir: string, journal: SwapJournal, isUndo: boolean): Promise<SwapJournal> {
  const units = await computeExchangeUnits(ctx.profile, dir, journal, isUndo);
  const exchanging: SwapJournal = {
    schemaVersion: 1,
    mode: journal.mode,
    state: 'exchanging',
    roots: journal.roots,
    leave: journal.leave,
    links: journal.links,
    units,
    keptAt: journal.keptAt,
    undone: journal.undone,
  };
  await writeSwapJournal(dir, exchanging, ctx.hooks);

  try {
    await moveAllUnitsForward(ctx, dir, exchanging, true);
  } catch (error: unknown) {
    const stuckPath = error instanceof UnitRenameError ? error.unitPath : 'profile data';
    try {
      await rollbackAllUnits(ctx, dir, exchanging);
    } catch (rollbackError: unknown) {
      const reason = rollbackError instanceof Error ? rollbackError.message : 'unknown error';
      throw new BackupError('exchange_stuck', `Could not finish or roll back the exchange at ${stuckPath}: ${reason}`);
    }
    const restored: SwapJournal = {
      schemaVersion: 1,
      mode: journal.mode,
      state: isUndo ? 'kept' : 'ready',
      roots: journal.roots,
      leave: journal.leave,
      links: journal.links,
      units: journal.units,
      keptAt: journal.keptAt,
      undone: journal.undone,
    };
    await writeSwapJournal(dir, restored, ctx.hooks);
    throw new BackupError('profile_in_use', `Could not exchange ${stuckPath} because it is in use; your data was not changed`);
  }

  // Everything is in its place now. What is left is tidying, and a folder held
  // open there must not report a failure: the caller would throw away what was
  // taken out, which is the only copy of it. `settleKept` finishes it later.
  const settling: SwapJournal = { ...exchanging, state: 'settling' };
  try {
    await restoreDeepLinks(ctx, dir, exchanging);
    await writeSwapJournal(dir, settling, ctx.hooks);
    return await finishSettling(ctx, dir, settling, isUndo);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    ctx.logger(logEvent('backup.swapTidyLater', `[backup] the data is in place; putting the earlier data aside will be finished later: ${reason}`, { reason }));
    return settling;
  }
}

async function recoverExchanging(
  ctx: SwapContext,
  dir: string,
  journal: SwapJournal,
  isUndo: boolean,
): Promise<'finished' | 'discarded'> {
  try {
    await moveAllUnitsForward(ctx, dir, journal);
  } catch (error: unknown) {
    const stuckPath = error instanceof UnitRenameError ? error.unitPath : 'profile data';
    try {
      await rollbackAllUnits(ctx, dir, journal);
    } catch (rollbackError: unknown) {
      const reason = rollbackError instanceof Error ? rollbackError.message : 'unknown error';
      throw new BackupError('exchange_stuck', `Could not finish or roll back the exchange at ${stuckPath}: ${reason}`);
    }
    if (isUndo) {
      const restored: SwapJournal = {
        schemaVersion: 1,
        mode: journal.mode,
        state: 'kept',
        roots: journal.roots,
        leave: journal.leave,
        links: journal.links,
        units: journal.units,
        keptAt: journal.keptAt,
        undone: journal.undone,
      };
      await writeSwapJournal(dir, restored, ctx.hooks);
    } else {
      const restored: SwapJournal = { ...journal, state: 'ready' };
      await writeSwapJournal(dir, restored, ctx.hooks);
      await moveDirToTrashIfExists(ctx, dir);
    }
    return 'discarded';
  }

  await restoreDeepLinks(ctx, dir, journal);
  const settling: SwapJournal = { ...journal, state: 'settling' };
  await writeSwapJournal(dir, settling, ctx.hooks);
  await finishSettling(ctx, dir, settling, isUndo);
  return 'finished';
}

async function finishSettling(
  ctx: SwapContext,
  dir: string,
  journal: SwapJournal,
  isUndo: boolean,
): Promise<SwapJournal> {
  const inDir = join(dir, 'in');
  const outDir = join(dir, 'out');
  if (await existsLstat(outDir)) {
    await moveDirToTrashIfExists(ctx, inDir);
    await renameWithRetry(outDir, inDir, ctx.hooks);
  }

  let finalDir = dir;
  if (!isUndo) {
    const keptDir = swapKeptDir(ctx.profile);
    if (resolve(dir) !== resolve(keptDir)) {
      await moveDirToTrashIfExists(ctx, keptDir);
      await renameWithRetry(dir, keptDir, ctx.hooks);
      finalDir = keptDir;
    }
  }

  // `keptAt === ''` means this is a first restore (including recovery if the
  // process crashed right after renaming `.stm-next` to `.stm-kept`).
  const nextUndone = journal.keptAt === '' ? false : !journal.undone;
  const kept: SwapJournal = {
    schemaVersion: 1,
    mode: journal.mode,
    state: 'kept',
    roots: journal.roots,
    leave: journal.leave,
    links: journal.links,
    units: journal.units,
    keptAt: ctx.now().toISOString(),
    undone: nextUndone,
  };
  await writeSwapJournal(finalDir, kept, ctx.hooks);
  return kept;
}

async function computeExchangeUnits(
  profile: Profile,
  dir: string,
  journal: SwapJournal,
  isUndo: boolean,
): Promise<SwapUnit[]> {
  const dataPath = resolve(profile.dataPath);
  const configPath = resolve(profile.configPath);
  const inDir = join(dir, 'in');

  if (journal.mode === 'merge') {
    const units: SwapUnit[] = [];
    for (const entry of journal.units) {
      const paths = resolveUnitPaths(entry.path, dataPath, configPath, dir);
      units.push({
        path: entry.path,
        hasIn: await existsLstat(paths.inPath),
        hasLive: await existsLstat(paths.livePath),
      });
    }
    return units;
  }

  const caseInsensitive = isCaseInsensitivePlatform();
  const keyOf = (value: string): string => (caseInsensitive ? value.toLowerCase() : value);
  const leaveKeys = new Set(journal.leave.map(keyOf));
  const unitPaths: string[] = [];

  for (const root of journal.roots) {
    const isDataRoot = root === '';
    const inRoot = root ? safeChildPath(join(inDir, 'data'), root) : join(inDir, 'data');
    const liveRoot = root ? safeChildPath(dataPath, root) : dataPath;
    const inNames = await readDirNames(inRoot);
    const liveEntries = await readDirDirents(liveRoot);
    const liveSymlinkKeys = new Set<string>();
    for (const entry of liveEntries) {
      if (entry.isSymbolicLink()) liveSymlinkKeys.add(keyOf(entry.name));
    }

    // Prefer the incoming name's casing when the same name exists in both
    // trees on a case-insensitive filesystem so the unit is never listed twice.
    const merged = new Map<string, string>();
    for (const name of inNames) {
      const key = keyOf(name);
      if (!merged.has(key)) merged.set(key, name);
    }
    for (const entry of liveEntries) {
      const key = keyOf(entry.name);
      if (!merged.has(key)) merged.set(key, entry.name);
    }

    const sortedNames = [...merged.values()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    for (const name of sortedNames) {
      if (isPreservedAtRoot(name, isDataRoot)) continue;
      if (liveSymlinkKeys.has(keyOf(name))) continue;
      const relToData = root ? `${root}/${name}` : name;
      if (leaveKeys.has(keyOf(relToData))) continue;
      unitPaths.push(`${DATA_UNIT_PREFIX}${relToData}`);
    }
  }

  const includeConfig = isUndo
    ? journal.units.some((unit) => unit.path === CONFIG_UNIT_PATH)
    : await existsLstat(join(inDir, CONFIG_UNIT_PATH));
  if (includeConfig) unitPaths.push(CONFIG_UNIT_PATH);

  const units: SwapUnit[] = [];
  for (const path of unitPaths) {
    const paths = resolveUnitPaths(path, dataPath, configPath, dir);
    units.push({
      path,
      hasIn: await existsLstat(paths.inPath),
      hasLive: await existsLstat(paths.livePath),
    });
  }
  return units;
}

/** `fresh` when nothing has been moved yet, so where each file is needs no asking. */
async function moveAllUnitsForward(ctx: SwapContext, dir: string, journal: SwapJournal, fresh = false): Promise<void> {
  const dataPath = resolve(ctx.profile.dataPath);
  const configPath = resolve(ctx.profile.configPath);
  const outDir = join(dir, 'out');
  await mkdir(outDir, { recursive: true });

  const moveOne = async (unit: SwapUnit): Promise<void> => {
    const { inPath, outPath, livePath } = resolveUnitPaths(unit.path, dataPath, configPath, dir);
    try {
      if (fresh && journal.mode === 'merge') {
        // The folders are made below; a profile's worth of files moves here.
        if (unit.hasLive) await renameWithRetry(livePath, outPath, ctx.hooks);
        if (unit.hasIn) await renameWithRetry(inPath, livePath, ctx.hooks);
        return;
      }
      if (unit.hasLive) {
        if (!await existsLstat(outPath)) {
          await mkdir(dirname(outPath), { recursive: true });
          await renameWithRetry(livePath, outPath, ctx.hooks);
        } else if (!unit.hasIn && await existsLstat(livePath)) {
          // A previous EXDEV file copy wrote `outPath` and stopped before removing `livePath`.
          await removeFileWithChmod(livePath);
        }
      }
      if (unit.hasIn && await existsLstat(inPath)) {
        await mkdir(dirname(livePath), { recursive: true });
        await renameWithRetry(inPath, livePath, ctx.hooks);
      }
    } catch (error: unknown) {
      throw new UnitRenameError(unit.path, error);
    }
  };

  if (journal.mode === 'merge') {
    const outParents = new Set<string>();
    const liveParents = new Set<string>();
    for (const unit of journal.units) {
      const { outPath, livePath } = resolveUnitPaths(unit.path, dataPath, configPath, dir);
      if (unit.hasLive) outParents.add(dirname(outPath));
      if (unit.hasIn) liveParents.add(dirname(livePath));
    }
    const concurrency = ioConcurrency();
    await runPooled([...outParents, ...liveParents], concurrency, async (parent) => {
      await mkdir(parent, { recursive: true });
    });
    await runPooled(journal.units, concurrency, moveOne);
    return;
  }

  for (const unit of journal.units) {
    await moveOne(unit);
  }
}

async function rollbackAllUnits(ctx: SwapContext, dir: string, journal: SwapJournal): Promise<void> {
  const dataPath = resolve(ctx.profile.dataPath);
  const configPath = resolve(ctx.profile.configPath);
  const outDir = join(dir, 'out');

  for (let index = journal.units.length - 1; index >= 0; index -= 1) {
    const unit = journal.units[index]!;
    const { inPath, outPath, livePath } = resolveUnitPaths(unit.path, dataPath, configPath, dir);
    if (unit.hasIn && !await existsLstat(inPath)) {
      if (await existsLstat(livePath)) {
        await mkdir(dirname(inPath), { recursive: true });
        await renameWithRetry(livePath, inPath, ctx.hooks);
      }
    }
    if (await existsLstat(outPath)) {
      await mkdir(dirname(livePath), { recursive: true });
      await renameWithRetry(outPath, livePath, ctx.hooks);
    }
  }

  await rm(outDir, { recursive: true, force: true }).catch(() => undefined);
}

async function restoreDeepLinks(ctx: SwapContext, dir: string, journal: SwapJournal): Promise<void> {
  if (journal.links.length === 0) return;
  const dataPath = resolve(ctx.profile.dataPath);
  const outDataDir = join(dir, 'out', 'data');
  for (const linkRel of journal.links) {
    const outLink = safeChildPath(outDataDir, linkRel);
    const liveLink = safeChildPath(dataPath, linkRel);
    try {
      if (await existsLstat(outLink) && !await existsLstat(liveLink)) {
        await mkdir(dirname(liveLink), { recursive: true });
        await renameWithRetry(outLink, liveLink, ctx.hooks);
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      ctx.logger(logEvent('backup.swapLinkRestoreFailed', `[backup] could not put linked path ${linkRel} back after restore: ${reason}`, { path: linkRel, reason }));
    }
  }
}

async function findDeepLinks(
  dataPath: string,
  roots: readonly string[],
  leave: readonly string[],
): Promise<string[]> {
  const caseInsensitive = isCaseInsensitivePlatform();
  const keyOf = (value: string): string => (caseInsensitive ? value.toLowerCase() : value);
  const leaveKeys = new Set(leave.map(keyOf));
  const links: string[] = [];
  const limiter = createIoLimiter(ioConcurrency());

  const visit = async (current: string, relPrefix: string): Promise<void> => {
    let entries;
    try {
      entries = await limiter.run(() => readdir(current, { withFileTypes: true }));
    } catch (error: unknown) {
      if (isVanishedOrFsError(error)) return;
      throw error;
    }
    await Promise.all(entries.map(async (entry) => {
      const full = join(current, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        links.push(rel);
        return;
      }
      if (entry.isDirectory()) {
        await visit(full, rel);
      }
    }));
  };

  for (const root of roots) {
    const isDataRoot = root === '';
    const liveRoot = root ? safeChildPath(dataPath, root) : dataPath;
    const entries = await readDirDirents(liveRoot);
    await Promise.all(entries.map(async (entry) => {
      if (isPreservedAtRoot(entry.name, isDataRoot)) return;
      if (entry.isSymbolicLink()) return;
      if (!entry.isDirectory()) return;
      const rel = root ? `${root}/${entry.name}` : entry.name;
      if (leaveKeys.has(keyOf(rel))) return;
      await visit(join(liveRoot, entry.name), rel);
    }));
  }

  return links.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

async function moveDirToTrashIfExists(ctx: SwapContext, dir: string): Promise<boolean> {
  if (!await existsLstat(dir)) return false;
  const trashPath = join(swapSideDir(ctx.profile), `${SWAP_TRASH_PREFIX}${randomUUID()}`);
  try {
    await renameWithRetry(dir, trashPath, ctx.hooks);
  } catch (error: unknown) {
    if (isErrorCode(error, 'ENOENT')) return false;
    throw error;
  }
  ctx.trackCleanup(trashPath);
  return true;
}

async function writeSwapJournal(dir: string, journal: SwapJournal, hooks?: SwapFsHooks): Promise<void> {
  const target = join(dir, SWAP_JOURNAL_FILE);
  const temporary = join(dir, `${SWAP_JOURNAL_FILE}.${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(journal, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    await renameWithRetry(temporary, target, hooks);
  } catch (error: unknown) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  await hooks?.onJournalWritten?.(target, journal);
}

async function renameWithRetry(from: string, to: string, hooks?: SwapFsHooks): Promise<void> {
  const doRename = hooks?.rename ?? rename;
  const delays = hooks?.retryDelaysMs ?? DEFAULT_RENAME_RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await doRename(from, to);
      return;
    } catch (error: unknown) {
      if (isErrorCode(error, 'EXDEV')) {
        const details = await lstat(from);
        if (!details.isFile()) throw error;
        await copyAndRemoveFile(from, to, hooks);
        return;
      }
      const code = errorCode(error);
      const delay = delays[attempt];
      if (!code || !RETRYABLE_RENAME_CODES.has(code) || delay === undefined) throw error;
      await sleep(delay);
    }
  }
}

async function copyAndRemoveFile(from: string, to: string, hooks?: SwapFsHooks): Promise<void> {
  const temporary = `${to}.${randomUUID()}.tmp`;
  const doRename = hooks?.rename ?? rename;
  try {
    await copyFile(from, temporary);
    await doRename(temporary, to);
  } catch (error: unknown) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  await removeFileWithChmod(from);
}

async function removeFileWithChmod(path: string): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code !== 'EPERM' && code !== 'EACCES') throw error;
    await chmod(path, 0o600).catch(() => undefined);
    await rm(path, { force: true });
  }
}

async function measureTree(root: string): Promise<{ readonly fileCount: number; readonly sizeBytes: number }> {
  let fileCount = 0;
  let sizeBytes = 0;
  const limiter = createIoLimiter(ioConcurrency());
  const visit = async (current: string): Promise<void> => {
    let entries;
    try {
      entries = await limiter.run(() => readdir(current, { withFileTypes: true }));
    } catch {
      return;
    }
    await Promise.all(entries.map(async (entry) => {
      if (entry.isSymbolicLink()) return;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(full);
        return;
      }
      let details;
      try {
        details = await limiter.run(() => lstat(full));
      } catch {
        return;
      }
      if (!details.isFile()) return;
      fileCount += 1;
      sizeBytes += details.size;
    }));
  };
  await visit(root);
  return { fileCount, sizeBytes };
}

function resolveUnitPaths(
  unitPath: string,
  dataPath: string,
  configPath: string,
  dir: string,
): { readonly inPath: string; readonly outPath: string; readonly livePath: string } {
  if (unitPath === CONFIG_UNIT_PATH) {
    return {
      inPath: join(dir, 'in', CONFIG_UNIT_PATH),
      outPath: join(dir, 'out', CONFIG_UNIT_PATH),
      livePath: configPath,
    };
  }
  const rel = unitPath.slice(DATA_UNIT_PREFIX.length);
  return {
    inPath: safeChildPath(join(dir, 'in', 'data'), rel),
    outPath: safeChildPath(join(dir, 'out', 'data'), rel),
    livePath: safeChildPath(dataPath, rel),
  };
}

function parseSwapJournal(value: unknown): SwapJournal {
  if (!isRecord(value)) throw new Error('journal is not an object');
  if (value.schemaVersion !== 1) throw new Error('unsupported schemaVersion');
  if (value.mode !== 'merge' && value.mode !== 'replace') throw new Error('invalid mode');
  if (
    value.state !== 'preparing' &&
    value.state !== 'ready' &&
    value.state !== 'exchanging' &&
    value.state !== 'settling' &&
    value.state !== 'kept'
  ) {
    throw new Error('invalid state');
  }
  if (typeof value.keptAt !== 'string') throw new Error('invalid keptAt');
  if (typeof value.undone !== 'boolean') throw new Error('invalid undone');

  if (!Array.isArray(value.roots) || !value.roots.every((item) => typeof item === 'string' && (item === '' || isSafeRelativePath(item)))) {
    throw new Error('invalid roots');
  }
  if (!Array.isArray(value.leave) || !value.leave.every((item) => typeof item === 'string' && isSafeRelativePath(item))) {
    throw new Error('invalid leave');
  }
  if (!Array.isArray(value.links) || !value.links.every((item) => typeof item === 'string' && isSafeRelativePath(item))) {
    throw new Error('invalid links');
  }
  if (!Array.isArray(value.units)) throw new Error('invalid units');

  const seenUnits = new Set<string>();
  const units: SwapUnit[] = [];
  for (const item of value.units) {
    if (!isRecord(item) || typeof item.path !== 'string' || typeof item.hasIn !== 'boolean' || typeof item.hasLive !== 'boolean') {
      throw new Error('invalid unit entry');
    }
    if (!isValidUnitPath(item.path)) throw new Error(`unsafe unit path: ${item.path}`);
    if (seenUnits.has(item.path)) throw new Error(`duplicate unit path: ${item.path}`);
    seenUnits.add(item.path);
    units.push({ path: item.path, hasIn: item.hasIn, hasLive: item.hasLive });
  }

  let fileCount: number | undefined;
  if (value.fileCount !== undefined) {
    if (typeof value.fileCount !== 'number' || !Number.isSafeInteger(value.fileCount) || value.fileCount < 0) {
      throw new Error('invalid fileCount');
    }
    fileCount = value.fileCount;
  }
  let sizeBytes: number | undefined;
  if (value.sizeBytes !== undefined) {
    if (typeof value.sizeBytes !== 'number' || !Number.isSafeInteger(value.sizeBytes) || value.sizeBytes < 0) {
      throw new Error('invalid sizeBytes');
    }
    sizeBytes = value.sizeBytes;
  }

  return {
    schemaVersion: 1,
    mode: value.mode,
    state: value.state,
    roots: [...(value.roots as string[])],
    leave: [...(value.leave as string[])],
    links: [...(value.links as string[])],
    units,
    keptAt: value.keptAt,
    undone: value.undone,
    ...(fileCount !== undefined ? { fileCount } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

function isValidUnitPath(path: string): boolean {
  if (path === CONFIG_UNIT_PATH) return true;
  if (!path.startsWith(DATA_UNIT_PREFIX)) return false;
  return isSafeRelativePath(path.slice(DATA_UNIT_PREFIX.length));
}

function isSafeRelativePath(path: string): boolean {
  if (!path || path.includes('\0') || path.includes('\\')) return false;
  if (path.startsWith('/') || path.endsWith('/') || /^[A-Za-z]:/u.test(path)) return false;
  const segments = path.split('/');
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function safeChildPath(root: string, rel: string): string {
  if (!isSafeRelativePath(rel)) throw new Error(`unsafe path: ${rel}`);
  const rootResolved = resolve(root);
  const candidate = resolve(rootResolved, ...rel.split('/'));
  const back = relative(rootResolved, candidate);
  if (!back || back.startsWith('..') || isAbsolute(back) || back.split(/[\\/]/u).includes('..')) {
    throw new Error(`path escapes root: ${rel}`);
  }
  return candidate;
}

function isPreservedAtRoot(name: string, isDataRoot: boolean): boolean {
  if (name.startsWith(SWAP_STAGING_PREFIX) || name.startsWith(SWAP_TRASH_PREFIX)) return true;
  return isDataRoot && PRESERVED_DATA_ROOT_NAMES.has(name);
}

async function existsLstat(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error: unknown) {
    if (isErrorCode(error, 'ENOENT') || isErrorCode(error, 'ENOTDIR')) return false;
    throw error;
  }
}

async function readDirNames(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error: unknown) {
    if (isErrorCode(error, 'ENOENT') || isErrorCode(error, 'ENOTDIR')) return [];
    throw error;
  }
}

async function readDirDirents(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error: unknown) {
    if (isErrorCode(error, 'ENOENT') || isErrorCode(error, 'ENOTDIR')) return [];
    throw error;
  }
}

class UnitRenameError extends Error {
  public constructor(public readonly unitPath: string, public override readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : `Could not rename ${unitPath}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function errorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === 'string' ? error.code : undefined;
}

function isErrorCode(error: unknown, code: string): boolean {
  return errorCode(error) === code;
}

function isVanishedOrFsError(error: unknown): boolean {
  return errorCode(error) !== undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
