import { randomBytes } from 'node:crypto';
import { access, chmod, mkdir, open, readFile, readdir, rename, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const DEFAULT_FILE_MODE = 0o600;
const WIN32_RENAME_DELAYS_MS = [20, 50, 100];

export interface ReadJsonStateOptions {
  readonly now?: () => Date;
  readonly logger?: (message: string) => void;
  /** Called when the primary file was damaged and no valid `.bak` copy could recover it. */
  readonly onCorrupt?: (info: { readonly file: string; readonly quarantined: string }) => void;
}

export interface WriteJsonStateOptions {
  readonly mode?: number;
  /** Keep a `.bak` copy beside the file (default `true`). */
  readonly backup?: boolean;
}

/**
 * Read a persisted JSON state file with `.bak` fallback and quarantine on corruption.
 *
 * - Missing file (`ENOENT`) returns `null`.
 * - Valid JSON that passes `parse` returns the parsed value.
 * - Damaged JSON (`SyntaxError`, empty file, wrong root shape) falls back to `<file>.bak`,
 *   quarantines the damaged file as `<file>.corrupt-<timestamp>`, and restores the primary file.
 * - When `.bak` is missing or also damaged, quarantines the damaged file(s) and returns `null`.
 * - Non-`ENOENT` filesystem errors (such as `EACCES` or `EISDIR`) are always rethrown.
 */
export async function readJsonState<T>(
  filePath: string,
  parse: (raw: unknown) => T,
  options: ReadJsonStateOptions = {},
): Promise<T | null> {
  const now = options.now ?? (() => new Date());
  const raw = await readTextOrNull(filePath);
  if (raw === null) return null;

  try {
    const value = parse(JSON.parse(raw) as unknown);
    await keepFirstCopy(filePath, raw);
    return value;
  } catch {
    // Primary file is unreadable or structurally invalid; try `.bak` below.
  }

  const backupPath = backupPathOf(filePath);
  const backupRaw = await readTextOrNull(backupPath);
  if (backupRaw !== null) {
    try {
      const recovered = parse(JSON.parse(backupRaw) as unknown);
      const quarantined = await quarantineFile(filePath, now);
      // Heal the primary file from the valid backup so the next restart reads it directly.
      await writeAtomicFile(filePath, backupRaw, DEFAULT_FILE_MODE).catch(() => undefined);
      options.logger?.(`[state] ${basename(filePath)} was unreadable and moved to ${quarantined}; restored from ${basename(backupPath)}`);
      return recovered;
    } catch {
      // `.bak` is also damaged; quarantine both files below.
      await quarantineFile(backupPath, now);
    }
  }

  const quarantined = await quarantineFile(filePath, now);
  options.logger?.(`[state] ${basename(filePath)} was unreadable and moved to ${quarantined}; no valid backup was available`);
  options.onCorrupt?.({ file: filePath, quarantined });
  return null;
}

/**
 * Write a JSON state file atomically with fsync, `0o600` permissions, and a `.bak` copy.
 *
 * The file is synced and renamed into place before its copy is touched, so a
 * power cut at any moment leaves at least one of the two whole.
 */
export async function writeJsonState(
  filePath: string,
  value: unknown,
  options: WriteJsonStateOptions = {},
): Promise<void> {
  const mode = options.mode ?? DEFAULT_FILE_MODE;
  const keepBackup = options.backup !== false;
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  await mkdir(dirname(filePath), { recursive: true });

  await writeAtomicFile(filePath, serialized, mode);
  if (keepBackup) {
    await writeAtomicFile(backupPathOf(filePath), serialized, mode);
  }
}

/** Remove a JSON state file together with its `.bak` and any `.corrupt-*` copies. */
export async function removeJsonState(filePath: string): Promise<void> {
  await rm(filePath, { force: true });
  await removeJsonStateSidecars(filePath, { includeBackup: true });
}

/** Remove `.corrupt-*` files (and `.bak` when requested) belonging to `filePath`. */
export async function removeJsonStateSidecars(
  filePath: string,
  options: { readonly includeBackup?: boolean } = {},
): Promise<void> {
  const directory = dirname(filePath);
  const base = basename(filePath);
  if (options.includeBackup) {
    await rm(backupPathOf(filePath), { force: true }).catch(() => undefined);
  }
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error: unknown) {
    if (isFileNotFound(error)) return;
    throw error;
  }
  const removable = names.filter((name) => isJsonStateSidecarName(base, name, options.includeBackup === true));
  await Promise.all(removable.map((name) => rm(join(directory, name), { force: true }).catch(() => undefined)));
}

/** Whether `candidate` is a `.corrupt-*` (or optionally `.bak`) sidecar of `baseName`. */
export function isJsonStateSidecarName(baseName: string, candidate: string, includeBackup: boolean): boolean {
  if (includeBackup && candidate === `${baseName}.bak`) return true;
  return candidate.startsWith(`${baseName}.corrupt-`) || candidate.startsWith(`${baseName}.bak.corrupt-`);
}

/** Format a filesystem-safe quarantine filename for a damaged state file. */
export function quarantineFileName(baseName: string, now: Date, suffix: string): string {
  const stamp = now.toISOString().replace(/[:.]/gu, '-');
  return `${baseName}.corrupt-${stamp}-${suffix}`;
}

function backupPathOf(filePath: string): string {
  return `${filePath}.bak`;
}

/** A file written by a version that kept no copies gets one as soon as it is read, not at its next write. */
async function keepFirstCopy(filePath: string, text: string): Promise<void> {
  const backupPath = backupPathOf(filePath);
  if (await access(backupPath).then(() => true, () => false)) return;
  await writeAtomicFile(backupPath, text, DEFAULT_FILE_MODE).catch(() => undefined);
}

async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    if (isFileNotFound(error)) return null;
    throw error;
  }
}

async function quarantineFile(filePath: string, now: () => Date): Promise<string> {
  const target = join(dirname(filePath), quarantineFileName(basename(filePath), now(), randomBytes(3).toString('hex')));
  try {
    await renameFile(filePath, target);
    return basename(target);
  } catch {
    return basename(filePath);
  }
}

async function writeAtomicFile(target: string, text: string, mode: number): Promise<void> {
  const temporary = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let handle: FileHandle | null = null;
  try {
    handle = await open(temporary, 'w', mode);
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, mode).catch(() => undefined);
    await renameFile(temporary, target);
  } catch (error: unknown) {
    if (handle) await handle.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function renameFile(source: string, target: string): Promise<void> {
  if (process.platform !== 'win32') {
    await rename(source, target);
    return;
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(source, target);
      return;
    } catch (error: unknown) {
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : '';
      const delay = WIN32_RENAME_DELAYS_MS[attempt];
      if ((code === 'EBUSY' || code === 'EPERM') && delay !== undefined) {
        await new Promise((done) => setTimeout(done, delay));
        continue;
      }
      throw error;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFileNotFound(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT';
}
