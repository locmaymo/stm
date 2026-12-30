import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { BackupContents } from '../../contracts/src/index.js';

/**
 * Where a backup keeps the users other than `default-user`.
 *
 * Names in a backup are relative to `default-user`, which is all there is on
 * nearly every SillyTavern. One with user accounts turned on has a directory
 * per user beside it, so those go in as `_users/<handle>/...`, and SillyTavern's
 * own list of accounts as `_users/_storage/...`. Both the ZIP and the cloud use
 * these names. A name without the prefix still means what it always did.
 */
export const OTHER_USERS_PREFIX = '_users/';
/** SillyTavern's account list, which only means something beside other users. */
export const ACCOUNTS_HANDLE = '_storage';

/** How many missing files are named; the rest are only counted. */
const MAX_MISSING_NAMES = 20;

const SERVER_PLUGIN_SCRIPT = /\.(?:js|mjs|cjs)$/iu;
const IGNORED_PLUGIN_NAMES = new Set(['node_modules', 'package.json']);

/**
 * Server plugins found in `<runtimePath>/plugins/`, which backups never copy.
 *
 * Subdirectories and `.js/.mjs/.cjs` files count; dotfiles, `node_modules`
 * and `package.json` do not. A missing or unreadable directory reads as none
 * rather than failing or marking the backup incomplete.
 */
export async function listServerPlugins(runtimePath: string): Promise<string[]> {
  const directory = join(runtimePath, 'plugins');
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_PLUGIN_NAMES.has(entry.name)) continue;
    if (entry.isDirectory()) {
      names.push(entry.name);
      continue;
    }
    if (entry.isFile()) {
      if (SERVER_PLUGIN_SCRIPT.test(entry.name)) names.push(entry.name);
      continue;
    }
    if (entry.isSymbolicLink()) {
      try {
        const target = await stat(join(directory, entry.name));
        if (target.isDirectory() || (target.isFile() && SERVER_PLUGIN_SCRIPT.test(entry.name))) {
          names.push(entry.name);
        }
      } catch {
        // Broken or unreadable links are ignored, never reported as missing.
      }
    }
  }
  return names.sort((left, right) => left.localeCompare(right));
}

/** Read an optional `BackupContents.plugins` list, omitting it when absent or empty. */
export function parseBackupPlugins(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names = value.filter((name): name is string => typeof name === 'string' && name.length > 0);
  return names.length > 0 ? names : undefined;
}

/** Count what somebody would look for in a backup, from the names it holds. */
export function describeContents(names: Iterable<string>, missing: readonly string[] = [], plugins: readonly string[] = []): BackupContents {
  let chats = 0;
  let characters = 0;
  let worlds = 0;
  let backgrounds = 0;
  const extensions = new Set<string>();
  const users = new Set<string>();
  for (const full of names) {
    let name = full;
    let handle = 'default-user';
    if (full.startsWith(OTHER_USERS_PREFIX)) {
      const rest = full.slice(OTHER_USERS_PREFIX.length);
      const slash = rest.indexOf('/');
      if (slash < 1) continue;
      handle = rest.slice(0, slash);
      if (handle === ACCOUNTS_HANDLE) continue;
      name = rest.slice(slash + 1);
    }
    users.add(handle);
    const parts = name.split('/');
    const lower = name.toLowerCase();
    if ((parts[0] === 'chats' && parts.length === 3 || parts[0] === 'group chats' && parts.length === 2) && lower.endsWith('.jsonl')) chats += 1;
    else if (parts[0] === 'characters' && parts.length === 2 && lower.endsWith('.png')) characters += 1;
    else if (parts[0] === 'worlds' && parts.length === 2 && lower.endsWith('.json')) worlds += 1;
    else if (parts[0] === 'backgrounds' && parts.length === 2) backgrounds += 1;
    else if (parts[0] === 'extensions' && parts.length > 2) extensions.add(`${handle}/${parts[1]}`);
  }
  const listedPlugins = plugins.filter((name) => name.length > 0);
  return {
    ...(listedPlugins.length > 0 ? { plugins: listedPlugins } : {}),
    chats, characters, worlds, backgrounds, extensions: extensions.size, users: users.size,
    missing: { count: missing.length, names: missing.slice(0, MAX_MISSING_NAMES) },
  };
}

/**
 * Split `_users/<handle>/<inner>` when valid, or return null when the handle or
 * inner path is malformed or forbidden.
 *
 * A handle is one segment: non-empty, no `..`, and never starting with `.` or
 * `_` except SillyTavern's `_storage` account directory.
 */
export function parseOtherUserName(name: string): { readonly handle: string; readonly inner: string } | null {
  if (!name.startsWith(OTHER_USERS_PREFIX)) return null;
  const after = name.slice(OTHER_USERS_PREFIX.length);
  const slash = after.indexOf('/');
  if (slash < 1) return null;
  const handle = after.slice(0, slash);
  const inner = after.slice(slash + 1);
  if (handle.includes('\\') || handle.includes('\0') || /^[A-Za-z]:/u.test(handle)) return null;
  if (handle.startsWith('.') || (handle.startsWith('_') && handle !== ACCOUNTS_HANDLE)) return null;
  const innerSegments = inner.split('/').filter((piece) => piece.length > 0 && piece !== '.');
  if (innerSegments.length === 0 || innerSegments.includes('..')) return null;
  return { handle, inner };
}
