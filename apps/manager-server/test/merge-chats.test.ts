import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { Profile } from '../../../packages/contracts/src/index.js';
import type { BackupStore } from '../../../packages/backup/src/index.js';
import type { R2Manager } from '../../../packages/r2/src/index.js';
import type { HashedFile } from '../../../packages/r2/src/sync.js';
import { planChatMerge } from '../src/merge-chats.js';

async function plan(here: Record<string, string>, arriving: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'stm-merge-'));
  for (const [name, text] of Object.entries(here)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text, 'utf8');
  }
  const blobs = new Map<string, Buffer>();
  const files = Object.entries(arriving).map(([name, text]) => {
    const bytes = Buffer.from(text, 'utf8');
    const hash = createHash('sha256').update(bytes).digest('hex');
    blobs.set(hash, bytes);
    return { name, sizeBytes: bytes.length, modifiedAtMs: 0, chunks: [{ hash, offset: 0, length: bytes.length }] } as unknown as HashedFile;
  });
  return await planChatMerge({
    profile: {} as Profile,
    backups: { pathOf: async (_: Profile, name: string) => join(root, name) } as unknown as BackupStore,
    r2: { readBlob: async (hash: string) => blobs.get(hash) } as unknown as R2Manager,
    files,
    label: 'PC',
  });
}

test('a group chat written on both sides becomes two chats, and the group names both', async () => {
  const { copies, keep } = await plan(
    { 'group chats/talk.jsonl': '{}\nhello\nmine\n' },
    { 'group chats/talk.jsonl': '{}\nhello\ntheirs\n', 'groups/1.json': '{"id":"1","chat_id":"talk","chats":["talk"]}', 'groups/2.json': '{"id":"2","chats":["other"]}' },
  );
  assert.equal(keep.size, 0);
  assert.equal(copies.get('group chats/talk - PC.jsonl')?.toString('utf8'), '{}\nhello\nmine\n');
  assert.deepEqual(JSON.parse(copies.get('groups/1.json')?.toString('utf8') ?? 'null'), { id: '1', chat_id: 'talk', chats: ['talk', 'talk - PC'] });
  assert.equal(copies.has('groups/2.json'), false);
});

test('a group chat that no arriving group names is left to the undo copy', async () => {
  const { copies } = await plan({ 'group chats/talk.jsonl': '{}\nmine\n' }, { 'group chats/talk.jsonl': '{}\ntheirs\n' });
  assert.equal(copies.size, 0);
});
