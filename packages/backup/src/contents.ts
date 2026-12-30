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

/** Count what somebody would look for in a backup, from the names it holds. */
export function describeContents(names: Iterable<string>, missing: readonly string[] = []): BackupContents {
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
  return {
    chats, characters, worlds, backgrounds, extensions: extensions.size, users: users.size,
    missing: { count: missing.length, names: missing.slice(0, MAX_MISSING_NAMES) },
  };
}
