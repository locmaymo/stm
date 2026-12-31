import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Profile } from '../../../packages/contracts/src/index.js';
import type { BackupStore } from '../../../packages/backup/src/index.js';
import type { R2Manager } from '../../../packages/r2/src/index.js';
import type { HashedFile } from '../../../packages/r2/src/sync.js';

const CHAT = /^(?:_users\/[^/]+\/)?(?:chats|group chats)\/.+\.jsonl$/u;
const GROUP_CHAT = /^(?:_users\/[^/]+\/)?group chats\//u;

/** What a merge leaves alone, and what it writes beside the files that arrive. */
export interface ChatMerge {
  /** Chats here that already hold everything the arriving copy does. */
  readonly keep: ReadonlySet<string>;
  /**
   * This machine's side of a chat both sides wrote in, under a name of its
   * own, and the arriving groups with such a chat added to their list.
   */
  readonly copies: ReadonlyMap<string, Buffer>;
}

/**
 * Merge without losing a message, and without mixing two chats into one.
 *
 * A merge takes the arriving copy of a file both sides have. For a chat that
 * would drop what was written here since, so a chat that only grew here stays
 * as it is, and one that was written on both sides ends up as two chats.
 */
export async function planChatMerge(options: {
  readonly profile: Profile;
  readonly backups: BackupStore;
  readonly r2: R2Manager;
  readonly files: readonly HashedFile[];
  /** What this machine is called, for naming its side of a chat. */
  readonly label: string;
}): Promise<ChatMerge> {
  const { profile, backups, r2, files } = options;
  const keep = new Set<string>();
  const copies = new Map<string, Buffer>();
  const taken = new Set(files.map((file) => file.name.toLowerCase()));
  for (const file of files) {
    if (!CHAT.test(file.name)) continue;
    const path = await backups.pathOf(profile, file.name).catch(() => null);
    const here = path ? await readFile(path).catch(() => null) : null;
    if (!here || here.length === 0 || matches(here, file)) continue;
    const parts: Buffer[] = [];
    for (const chunk of file.chunks) parts.push(await r2.readBlob(chunk.hash, file.name));
    const arriving = Buffer.concat(parts);
    const mine = messages(here);
    const theirs = messages(arriving);
    if (startsWith(theirs, mine)) continue;
    if (startsWith(mine, theirs)) { keep.add(file.name); continue; }
    const name = await freeName(file.name, options.label, taken, async (name) => {
      const there = await backups.pathOf(profile, name).catch(() => null);
      return there !== null && await readFile(there).then(() => true, () => false);
    });
    // A group names its chats one by one, so one it does not name is never
    // seen. Without a group to name it, the undo copy is what holds this side.
    if (GROUP_CHAT.test(file.name) && !await nameInGroup(file.name, name)) continue;
    copies.set(name, here);
  }
  return { keep, copies };

  async function nameInGroup(chat: string, added: string): Promise<boolean> {
    const folder = chat.replace(/group chats\/[^/]+$/u, 'groups/');
    for (const file of files) {
      if (!file.name.startsWith(folder) || !file.name.endsWith('.json')) continue;
      const bytes = copies.get(file.name) ?? Buffer.concat(await Promise.all(file.chunks.map((chunk) => r2.readBlob(chunk.hash, file.name))));
      let group: { chats?: unknown };
      try { group = JSON.parse(bytes.toString('utf8')) as { chats?: unknown }; } catch { continue; }
      if (!Array.isArray(group?.chats) || !group.chats.includes(chatId(chat))) continue;
      copies.set(file.name, Buffer.from(JSON.stringify({ ...group, chats: [...group.chats, chatId(added)] }, null, 4), 'utf8'));
      return true;
    }
    return false;
  }
}

/** Whether these bytes are the file a recovery point names, told from its hashes alone. */
function matches(bytes: Buffer, file: HashedFile): boolean {
  return bytes.length === file.sizeBytes && file.chunks.every((chunk) =>
    createHash('sha256').update(bytes.subarray(chunk.offset, chunk.offset + chunk.length)).digest('hex') === chunk.hash);
}

function chatId(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1, -'.jsonl'.length);
}

/** The messages of a chat. The first line is SillyTavern's own notes on it, which change without anybody writing. */
function messages(bytes: Buffer): string[] {
  return bytes.toString('utf8').split('\n').map((line) => line.trimEnd()).filter((line) => line !== '').slice(1);
}

function startsWith(long: readonly string[], short: readonly string[]): boolean {
  return short.length <= long.length && short.every((line, index) => line === long[index]);
}

async function freeName(name: string, label: string, taken: Set<string>, exists: (name: string) => Promise<boolean>): Promise<string> {
  // eslint-disable-next-line no-control-regex
  const safe = label.replace(/[<>:"|?*\\/\u0000-\u001f]/gu, '-').replace(/[. ]+$/u, '').trim().slice(0, 40) || 'this machine';
  const base = name.slice(0, -'.jsonl'.length);
  for (let count = 1; ; count += 1) {
    const candidate = `${base} - ${safe}${count > 1 ? ` ${count}` : ''}.jsonl`;
    if (taken.has(candidate.toLowerCase()) || await exists(candidate)) continue;
    taken.add(candidate.toLowerCase());
    return candidate;
  }
}
