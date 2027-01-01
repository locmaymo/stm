import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readFile, readdir, rename, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { getPlatformPaths } from '../../platform/src/index.js';
import type { LogLine, Profile } from '../../contracts/src/index.js';
import { BackupError, BackupStore, ZipWriter } from '../src/index.js';
import {
  exchangeKeptSwap,
  hasChatsChangedSince,
  prepareSwap,
  readSwapJournal,
  settleKeptSwap,
  swapKeptDir,
  swapNextDir,
  swapSideDir,
  type SwapContext,
  type SwapFsHooks,
  type SwapJournal,
} from '../src/swap.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

interface Fixture {
  readonly root: string;
  readonly store: BackupStore;
  readonly profile: Profile;
  readonly userRoot: string;
  readonly logs: LogLine[];
  now: Date;
}

async function createProfileFixture(
  files: Record<string, string>,
  options: { readonly config?: string; readonly flat?: boolean; readonly extraData?: Record<string, string> } = {},
): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'stm-swap-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const logs: LogLine[] = [];
  let currentNow = new Date('2026-06-01T12:00:00.000Z');
  const store = new BackupStore({ paths, now: () => currentNow, logger: (line) => { logs.push(line); } });
  const profileDir = join(root, 'profiles', 'p1');
  const dataPath = join(profileDir, 'data');
  const configPath = join(profileDir, 'config.yaml');
  const userRoot = options.flat ? dataPath : join(dataPath, 'default-user');
  await mkdir(userRoot, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const full = join(userRoot, ...rel.split('/'));
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body, 'utf8');
  }
  if (options.extraData) {
    for (const [rel, body] of Object.entries(options.extraData)) {
      const full = join(dataPath, ...rel.split('/'));
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, body, 'utf8');
    }
  }
  if (options.config !== undefined) {
    await writeFile(configPath, options.config, 'utf8');
  }
  const profile: Profile = {
    id: 'profile-1',
    name: 'Main',
    installationId: 'install-1',
    runtimePath: join(root, 'runtime'),
    configPath,
    dataPath,
    layout: 'data',
    active: true,
    createdAt: currentNow.toISOString(),
    updatedAt: currentNow.toISOString(),
    activatedAt: currentNow.toISOString(),
  };
  return {
    root,
    store,
    profile,
    userRoot,
    logs,
    get now() { return currentNow; },
    set now(value: Date) { currentNow = value; },
  };
}

async function createZipFromMap(root: string, name: string, entries: Record<string, string>): Promise<string> {
  const zipPath = join(root, name);
  const staging = join(root, `src-${name}`);
  await mkdir(staging, { recursive: true });
  const writer = new ZipWriter(zipPath);
  for (const [entryName, content] of Object.entries(entries)) {
    const filePath = join(staging, ...entryName.split('/'));
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, 'utf8');
    await writer.addFile(entryName, filePath);
  }
  await writer.finish();
  return zipPath;
}

async function snapshotTree(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const walk = async (current: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      const rel = relative(root, full).replaceAll('\\', '/');
      if (entry.isSymbolicLink()) {
        result[rel] = '<symlink>';
        continue;
      }
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      result[rel] = await readFile(full, 'utf8');
    }
  };
  await walk(root);
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

test('replace swap keeps live untouched until exchange, keeps files created during preparation, and round-trips undo/redo byte-for-byte', async () => {
  const fx = await createProfileFixture(
    {
      'settings.json': '{"theme":"old"}',
      'chats/c1.jsonl': 'old chat 1',
      'characters/old.png': 'old-char',
      'old-only.txt': 'only in old',
    },
    { config: 'port: 8000\n' },
  );
  const archive = await createZipFromMap(fx.root, 'new.zip', {
    'settings.json': '{"theme":"new"}',
    'chats/c1.jsonl': 'new chat 1',
    'worlds/lore.json': '{"world":"new"}',
    'config.yaml': 'port: 8002\n',
  });

  const beforeSnapshot = await snapshotTree(fx.profile.dataPath);
  let sawUntouchedBeforeExchange = false;

  await fx.store.restore(fx.profile, archive, {
    mode: 'replace',
    swap: async (exchange) => {
      // Live profile must still be byte-for-byte identical before exchange() runs.
      assert.deepEqual(await snapshotTree(fx.profile.dataPath), beforeSnapshot);
      assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'port: 8000\n');
      sawUntouchedBeforeExchange = true;

      // Simulate SillyTavern writing a chat while the restore was preparing.
      await writeFile(join(fx.userRoot, 'chats', 'during-prep.jsonl'), 'written while preparing', 'utf8');
      await writeFile(join(fx.userRoot, 'prep-top.txt'), 'top file during prep', 'utf8');
      await exchange();
    },
  });
  await fx.store.settle();

  assert.equal(sawUntouchedBeforeExchange, true);
  assert.equal(await exists(swapNextDir(fx.profile)), false);
  assert.equal(await exists(swapKeptDir(fx.profile)), true);

  const afterRestore = await snapshotTree(fx.profile.dataPath);
  assert.deepEqual(afterRestore, {
    'default-user/chats/c1.jsonl': 'new chat 1',
    'default-user/settings.json': '{"theme":"new"}',
    'default-user/worlds/lore.json': '{"world":"new"}',
  });
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'port: 8002\n');

  // Files created during preparation must be preserved inside `.stm-kept`.
  assert.equal(
    await readFile(join(swapKeptDir(fx.profile), 'in', 'data', 'default-user', 'chats', 'during-prep.jsonl'), 'utf8'),
    'written while preparing',
  );
  assert.equal(
    await readFile(join(swapKeptDir(fx.profile), 'in', 'data', 'default-user', 'prep-top.txt'), 'utf8'),
    'top file during prep',
  );

  // `kept()` measures and caches fileCount and sizeBytes in journal.json.
  const kept = await fx.store.kept(fx.profile);
  assert.ok(kept);
  assert.equal(kept.profileId, fx.profile.id);
  assert.equal(kept.undone, false);
  assert.equal(kept.fileCount, 7); // 4 original + 2 prep + config.yaml
  assert.ok(kept.sizeBytes > 0);
  const journalAfterKept = await readSwapJournal(swapKeptDir(fx.profile), () => undefined);
  assert.equal(journalAfterKept?.fileCount, kept.fileCount);
  assert.equal(journalAfterKept?.sizeBytes, kept.sizeBytes);

  // Undo puts back every byte (including files written during preparation).
  const expectedOldWithPrep = {
    ...beforeSnapshot,
    'default-user/chats/during-prep.jsonl': 'written while preparing',
    'default-user/prep-top.txt': 'top file during prep',
  };
  const afterUndoMeta = await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(afterUndoMeta.undone, true);
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), expectedOldWithPrep);
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'port: 8000\n');

  // Undoing a second time brings back the restored data byte-for-byte.
  const afterRedoMeta = await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(afterRedoMeta.undone, false);
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), afterRestore);
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'port: 8002\n');
});

test('a top-level entry created after replace restore is not lost when undoing', async () => {
  const fx = await createProfileFixture({
    'settings.json': '{"v":1}',
    'chats/a.jsonl': 'v1',
  });
  const archive = await createZipFromMap(fx.root, 'v2.zip', {
    'settings.json': '{"v":2}',
    'chats/a.jsonl': 'v2',
  });

  await fx.store.restore(fx.profile, archive, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();

  // Create a brand new top-level folder and file after restore.
  await mkdir(join(fx.userRoot, 'custom-dir'), { recursive: true });
  await writeFile(join(fx.userRoot, 'custom-dir', 'note.txt'), 'created after restore', 'utf8');
  await writeFile(join(fx.userRoot, 'post-restore.txt'), 'post file', 'utf8');

  // Undo: live returns to v1, and the post-restore top-level entries are kept (not deleted).
  await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), {
    'default-user/chats/a.jsonl': 'v1',
    'default-user/settings.json': '{"v":1}',
  });
  assert.equal(
    await readFile(join(swapKeptDir(fx.profile), 'in', 'data', 'default-user', 'custom-dir', 'note.txt'), 'utf8'),
    'created after restore',
  );
  assert.equal(
    await readFile(join(swapKeptDir(fx.profile), 'in', 'data', 'default-user', 'post-restore.txt'), 'utf8'),
    'post file',
  );

  // Redo brings them right back to live.
  await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(await readFile(join(fx.userRoot, 'custom-dir', 'note.txt'), 'utf8'), 'created after restore');
  assert.equal(await readFile(join(fx.userRoot, 'post-restore.txt'), 'utf8'), 'post file');
});

test('merge swap + undo restores overwritten files, removes added files, and keeps unrelated files untouched', async () => {
  const fx = await createProfileFixture(
    {
      'settings.json': '{"theme":"old"}',
      'chats/shared.jsonl': 'old-shared',
      'chats/untouched.jsonl': 'stay-always',
    },
    { config: 'port: 8000\n' },
  );
  const archive = await createZipFromMap(fx.root, 'merge.zip', {
    'settings.json': '{"theme":"merged"}',
    'chats/shared.jsonl': 'new-shared',
    'chats/added.jsonl': 'added-by-merge',
    'worlds/added-world.json': '{"new":true}',
    'config.yaml': 'port: 8009\n',
  });

  await fx.store.restore(fx.profile, archive, {
    mode: 'merge',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();

  assert.deepEqual(await snapshotTree(fx.profile.dataPath), {
    'default-user/chats/added.jsonl': 'added-by-merge',
    'default-user/chats/shared.jsonl': 'new-shared',
    'default-user/chats/untouched.jsonl': 'stay-always',
    'default-user/settings.json': '{"theme":"merged"}',
    'default-user/worlds/added-world.json': '{"new":true}',
  });
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'port: 8009\n');

  // Undo: overwritten files return, added files are taken out, untouched files remain.
  const undone = await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(undone.undone, true);
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), {
    'default-user/chats/shared.jsonl': 'old-shared',
    'default-user/chats/untouched.jsonl': 'stay-always',
    'default-user/settings.json': '{"theme":"old"}',
  });
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'port: 8000\n');

  // Redo re-applies the merge cleanly.
  const redone = await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(redone.undone, false);
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), {
    'default-user/chats/added.jsonl': 'added-by-merge',
    'default-user/chats/shared.jsonl': 'new-shared',
    'default-user/chats/untouched.jsonl': 'stay-always',
    'default-user/settings.json': '{"theme":"merged"}',
    'default-user/worlds/added-world.json': '{"new":true}',
  });
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'port: 8009\n');
});

test('replace swap leaves backups and vectors in place when omitted, and swaps them when carried or trimmed', async () => {
  const fx = await createProfileFixture({
    'settings.json': '{"v":1}',
    'backups/chat_old.jsonl': 'local-backup',
    'vectors/chat/index.json': 'local-vector',
  });
  const withoutBackupsOrVectors = await createZipFromMap(fx.root, 'no-bv.zip', {
    'settings.json': '{"v":2}',
    'chats/a.jsonl': 'new-chat',
  });

  await fx.store.restore(fx.profile, withoutBackupsOrVectors, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();

  assert.equal(await readFile(join(fx.userRoot, 'settings.json'), 'utf8'), '{"v":2}');
  assert.equal(await readFile(join(fx.userRoot, 'backups', 'chat_old.jsonl'), 'utf8'), 'local-backup');
  assert.equal(await readFile(join(fx.userRoot, 'vectors', 'chat', 'index.json'), 'utf8'), 'local-vector');

  // Undo also keeps backups/vectors untouched.
  await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(await readFile(join(fx.userRoot, 'backups', 'chat_old.jsonl'), 'utf8'), 'local-backup');
  assert.equal(await readFile(join(fx.userRoot, 'vectors', 'chat', 'index.json'), 'utf8'), 'local-vector');

  // Carrying backups replaces backups while still leaving vectors alone.
  const withBackups = await createZipFromMap(fx.root, 'with-b.zip', {
    'settings.json': '{"v":3}',
    'backups/chat_new.jsonl': 'carried-backup',
  });
  await fx.store.restore(fx.profile, withBackups, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();
  assert.equal(await exists(join(fx.userRoot, 'backups', 'chat_old.jsonl')), false);
  assert.equal(await readFile(join(fx.userRoot, 'backups', 'chat_new.jsonl'), 'utf8'), 'carried-backup');
  assert.equal(await readFile(join(fx.userRoot, 'vectors', 'chat', 'index.json'), 'utf8'), 'local-vector');

  // With `trim: true`, `leave` does not apply so existing vectors/backups are removed.
  await fx.store.restore(fx.profile, withoutBackupsOrVectors, {
    mode: 'replace',
    trim: true,
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();
  assert.equal(await exists(join(fx.userRoot, 'backups')), false);
  assert.equal(await exists(join(fx.userRoot, 'vectors')), false);
});

test('replace swap handles other users, config.yaml presence/absence, and leaves _storage and cookie-secret.txt untouched', async () => {
  // 1. Modern layout: default-user + alice (in backup) + bob (not in backup) + _storage + cookie-secret.txt
  const fx = await createProfileFixture(
    { 'settings.json': '{"default":1}' },
    {
      extraData: {
        'alice/settings.json': '{"alice":1}',
        'alice/old-alice.txt': 'gone',
        'alice/backups/alice-bak.jsonl': 'keep-alice-bak',
        'bob/settings.json': '{"bob":"untouched"}',
        '_storage/000000.json': '{"accounts":"keep"}',
        'cookie-secret.txt': 'secret-cookie',
      },
    },
  );
  // Backup has default-user, alice, and config.yaml (which live did NOT have initially),
  // and does NOT carry _storage.
  const archive = await createZipFromMap(fx.root, 'multi.zip', {
    'settings.json': '{"default":2}',
    '_users/alice/settings.json': '{"alice":2}',
    'config.yaml': 'listen: true\n',
  });

  await fx.store.restore(fx.profile, archive, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();

  assert.equal(await readFile(join(fx.userRoot, 'settings.json'), 'utf8'), '{"default":2}');
  assert.equal(await readFile(join(fx.profile.dataPath, 'alice', 'settings.json'), 'utf8'), '{"alice":2}');
  assert.equal(await exists(join(fx.profile.dataPath, 'alice', 'old-alice.txt')), false);
  assert.equal(await readFile(join(fx.profile.dataPath, 'alice', 'backups', 'alice-bak.jsonl'), 'utf8'), 'keep-alice-bak');
  assert.equal(await readFile(join(fx.profile.dataPath, 'bob', 'settings.json'), 'utf8'), '{"bob":"untouched"}');
  assert.equal(await readFile(join(fx.profile.dataPath, '_storage', '000000.json'), 'utf8'), '{"accounts":"keep"}');
  assert.equal(await readFile(join(fx.profile.dataPath, 'cookie-secret.txt'), 'utf8'), 'secret-cookie');
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'listen: true\n');

  // Undo removes config.yaml again since live did not originally have it.
  await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(await exists(fx.profile.configPath), false);
  assert.equal(await readFile(join(fx.profile.dataPath, 'alice', 'old-alice.txt'), 'utf8'), 'gone');
  assert.equal(await readFile(join(fx.profile.dataPath, '_storage', '000000.json'), 'utf8'), '{"accounts":"keep"}');
  assert.equal(await readFile(join(fx.profile.dataPath, 'cookie-secret.txt'), 'utf8'), 'secret-cookie');

  // Redo brings config.yaml back.
  await fx.store.exchangeKept(fx.profile);
  await fx.store.settle();
  assert.equal(await readFile(fx.profile.configPath, 'utf8'), 'listen: true\n');

  // 2. Flat data/ layout (root === ''): _storage and cookie-secret.txt sit directly in dataPath.
  const flatFx = await createProfileFixture(
    {
      'settings.json': '{"flat":1}',
      '_storage/accounts.json': '{"keep":true}',
      'cookie-secret.txt': 'flat-cookie',
    },
    { flat: true, config: 'listen: false\n' },
  );
  const flatArchive = await createZipFromMap(flatFx.root, 'flat.zip', {
    'settings.json': '{"flat":2}',
    'chats/c.jsonl': 'flat-chat',
  });
  await flatFx.store.restore(flatFx.profile, flatArchive, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await flatFx.store.settle();
  assert.equal(await readFile(join(flatFx.profile.dataPath, 'settings.json'), 'utf8'), '{"flat":2}');
  assert.equal(await readFile(join(flatFx.profile.dataPath, '_storage', 'accounts.json'), 'utf8'), '{"keep":true}');
  assert.equal(await readFile(join(flatFx.profile.dataPath, 'cookie-secret.txt'), 'utf8'), 'flat-cookie');
  // Backup had no config.yaml, so live config.yaml stays untouched.
  assert.equal(await readFile(flatFx.profile.configPath, 'utf8'), 'listen: false\n');
});

test('replace swap preserves deep symlinks/junctions when vacant and skips top-level symlinks', async () => {
  const fx = await createProfileFixture({
    'settings.json': '{"v":1}',
    'extensions/ext-a/manifest.json': '{"name":"a"}',
  });
  const externalDir = join(fx.root, 'external-target');
  await mkdir(externalDir, { recursive: true });
  await writeFile(join(externalDir, 'linked.txt'), 'from outside', 'utf8');

  const topLink = join(fx.userRoot, 'linked-top');
  const deepLink = join(fx.userRoot, 'extensions', 'ext-a', 'linked-deep');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(externalDir, topLink, linkType);
  await symlink(externalDir, deepLink, linkType);

  const archive = await createZipFromMap(fx.root, 'links.zip', {
    'settings.json': '{"v":2}',
    'extensions/ext-b/manifest.json': '{"name":"b"}',
  });

  await fx.store.restore(fx.profile, archive, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();

  // Top-level symlink was skipped and remains a symlink.
  assert.equal((await lstat(topLink)).isSymbolicLink(), true);
  // Deep symlink was moved back into live because that path was vacant.
  assert.equal((await lstat(deepLink)).isSymbolicLink(), true);
  assert.equal(await readFile(join(deepLink, 'linked.txt'), 'utf8'), 'from outside');
  assert.equal(await readFile(join(fx.userRoot, 'extensions', 'ext-b', 'manifest.json'), 'utf8'), '{"name":"b"}');
});

test('aborting during write, damaged ZIP, or swap failure before exchange leaves live untouched with no .stm-next', async () => {
  const fx = await createProfileFixture({
    'settings.json': '{"orig":true}',
    'chats/a.jsonl': 'original',
  });
  const before = await snapshotTree(fx.profile.dataPath);

  // 1. Abort during write.
  const manyEntries: Record<string, string> = { 'settings.json': '{"new":true}' };
  for (let i = 0; i < 60; i += 1) manyEntries[`chats/chat-${i}.jsonl`] = `content-${i}`;
  const bigZip = await createZipFromMap(fx.root, 'big.zip', manyEntries);
  const controller = new AbortController();
  let filesSeen = 0;
  await assert.rejects(
    () => fx.store.restore(fx.profile, bigZip, {
      mode: 'replace',
      signal: controller.signal,
      checkpoint: async () => {
        filesSeen += 1;
        if (filesSeen >= 5) controller.abort();
      },
      swap: async (exchange) => { await exchange(); },
    }),
    (error: unknown) => error instanceof BackupError && error.code === 'operation_canceled',
  );
  await fx.store.settle();
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), before);
  assert.equal(await exists(swapNextDir(fx.profile)), false);

  // 2. Damaged ZIP (corrupted payload bytes failing CRC check during extraction).
  const damagedZip = await createZipFromMap(fx.root, 'damaged.zip', {
    'settings.json': '{"damaged":true}',
    'chats/a.jsonl': 'x'.repeat(200),
  });
  const rawBytes = Buffer.from(await readFile(damagedZip));
  // Flip a byte inside the first entry's compressed data (past the 30-byte local header + filename).
  rawBytes[50] = rawBytes[50]! ^ 0xff;
  await writeFile(damagedZip, rawBytes);
  await assert.rejects(
    () => fx.store.restore(fx.profile, damagedZip, {
      mode: 'replace',
      swap: async (exchange) => { await exchange(); },
    }),
    (error: unknown) => error instanceof Error,
  );
  await fx.store.settle();
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), before);
  assert.equal(await exists(swapNextDir(fx.profile)), false);

  // 3. `swap` throws before calling `exchange`.
  const goodZip = await createZipFromMap(fx.root, 'good.zip', { 'settings.json': '{"good":true}' });
  await assert.rejects(
    () => fx.store.restore(fx.profile, goodZip, {
      mode: 'replace',
      swap: async () => { throw new Error('could not stop SillyTavern'); },
    }),
    /could not stop SillyTavern/u,
  );
  await fx.store.settle();
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), before);
  assert.equal(await exists(swapNextDir(fx.profile)), false);

  // 4. `swap` returns without calling `exchange`.
  await assert.rejects(
    () => fx.store.restore(fx.profile, goodZip, {
      mode: 'replace',
      swap: async () => undefined,
    }),
    (error: unknown) => error instanceof BackupError,
  );
  await fx.store.settle();
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), before);
  assert.equal(await exists(swapNextDir(fx.profile)), false);
});

test('mid-exchange rename failure rolls back cleanly to profile_in_use, retries transient EBUSY, handles EXDEV for files, and reports exchange_stuck if rollback fails', async () => {
  // 1. Transient EBUSY succeeds on retry, and EXDEV on config.yaml copies & deletes.
  const fx1 = await createProfileFixture(
    { 'settings.json': '{"v":1}', 'chats/a.jsonl': 'v1' },
    { config: 'port: 8000\n' },
  );
  let busyHits = 0;
  let exdevHits = 0;
  const ctx1: SwapContext = {
    profile: fx1.profile,
    now: () => fx1.now,
    logger: (line) => { fx1.logs.push(line); },
    trackCleanup: () => undefined,
    maxAgeMs: SEVEN_DAYS_MS,
    hooks: {
      retryDelaysMs: [1, 2, 4],
      rename: async (from, to) => {
        if (from.endsWith('chats') && busyHits < 2) {
          busyHits += 1;
          const err = Object.assign(new Error('busy'), { code: 'EBUSY' });
          throw err;
        }
        if ((from.endsWith('config.yaml') || to.endsWith('config.yaml')) && dirname(from) !== dirname(to)) {
          exdevHits += 1;
          const err = Object.assign(new Error('cross-device'), { code: 'EXDEV' });
          throw err;
        }
        await rename(from, to);
      },
    },
  };
  const prep1 = await prepareSwap(ctx1, { mode: 'replace', roots: ['default-user'], leave: [], initialUnits: [] });
  await mkdir(join(prep1.inDir, 'data', 'default-user', 'chats'), { recursive: true });
  await writeFile(join(prep1.inDir, 'data', 'default-user', 'chats', 'a.jsonl'), 'v2', 'utf8');
  await writeFile(join(prep1.inDir, 'data', 'default-user', 'settings.json'), '{"v":2}', 'utf8');
  await writeFile(join(prep1.inDir, 'config.yaml'), 'port: 8002\n', 'utf8');
  await prep1.markReady();
  await prep1.exchange();
  assert.equal(busyHits, 2);
  assert.ok(exdevHits >= 2);
  assert.equal(await readFile(join(fx1.userRoot, 'chats', 'a.jsonl'), 'utf8'), 'v2');
  assert.equal(await readFile(fx1.profile.configPath, 'utf8'), 'port: 8002\n');

  // 2. Permanent rename failure on second unit rolls back cleanly and throws profile_in_use.
  const fx2 = await createProfileFixture({
    'chats/a.jsonl': 'old-chat',
    'settings.json': '{"old":true}',
    'worlds/w.json': '{"old":true}',
  });
  const before2 = await snapshotTree(fx2.profile.dataPath);
  const ctx2: SwapContext = {
    profile: fx2.profile,
    now: () => fx2.now,
    logger: () => undefined,
    trackCleanup: () => undefined,
    maxAgeMs: SEVEN_DAYS_MS,
    hooks: {
      retryDelaysMs: [1, 1],
      rename: async (from, to) => {
        if (from.endsWith('settings.json') && !to.endsWith('.tmp')) {
          throw Object.assign(new Error('locked'), { code: 'EPERM' });
        }
        await rename(from, to);
      },
    },
  };
  const prep2 = await prepareSwap(ctx2, { mode: 'replace', roots: ['default-user'], leave: [], initialUnits: [] });
  await mkdir(join(prep2.inDir, 'data', 'default-user', 'chats'), { recursive: true });
  await mkdir(join(prep2.inDir, 'data', 'default-user', 'worlds'), { recursive: true });
  await writeFile(join(prep2.inDir, 'data', 'default-user', 'chats', 'a.jsonl'), 'new-chat', 'utf8');
  await writeFile(join(prep2.inDir, 'data', 'default-user', 'settings.json'), '{"new":true}', 'utf8');
  await writeFile(join(prep2.inDir, 'data', 'default-user', 'worlds', 'w.json'), '{"new":true}', 'utf8');
  await prep2.markReady();

  await assert.rejects(
    () => prep2.exchange(),
    (error: unknown) => error instanceof BackupError && error.code === 'profile_in_use' && error.message.includes('settings.json'),
  );
  assert.deepEqual(await snapshotTree(fx2.profile.dataPath), before2);
  const rolledJournal = await readSwapJournal(swapNextDir(fx2.profile), () => undefined);
  assert.equal(rolledJournal?.state, 'ready');

  // 3. When rollback also fails, journal stays `exchanging` and `exchange_stuck` is thrown.
  let failAllAfterFirst = false;
  let movedFirst = false;
  const ctx3: SwapContext = {
    ...ctx2,
    hooks: {
      retryDelaysMs: [1],
      rename: async (from, to) => {
        if (failAllAfterFirst && !to.endsWith('journal.json')) {
          throw Object.assign(new Error('still locked'), { code: 'EBUSY' });
        }
        if (from.endsWith('chats') && to.includes(`${join('out', 'data')}`)) {
          await rename(from, to);
          movedFirst = true;
          return;
        }
        if (movedFirst && from.endsWith('settings.json')) {
          failAllAfterFirst = true;
          throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        }
        await rename(from, to);
      },
    },
  };
  const prep3 = await prepareSwap(ctx3, { mode: 'replace', roots: ['default-user'], leave: [], initialUnits: [] });
  await mkdir(join(prep3.inDir, 'data', 'default-user', 'chats'), { recursive: true });
  await writeFile(join(prep3.inDir, 'data', 'default-user', 'chats', 'a.jsonl'), 'new-chat', 'utf8');
  await writeFile(join(prep3.inDir, 'data', 'default-user', 'settings.json'), '{"new":true}', 'utf8');
  await prep3.markReady();

  await assert.rejects(
    () => prep3.exchange(),
    (error: unknown) => error instanceof BackupError && error.code === 'exchange_stuck',
  );
  const stuckJournal = await readSwapJournal(swapNextDir(fx2.profile), () => undefined);
  assert.equal(stuckJournal?.state, 'exchanging');
});

test('settleKept recovers from EVERY single rename and journal write interruption without ever mixing old and new', async () => {
  class SimulatedCrash extends Error {
    public constructor(step: number) { super(`crash after step ${step}`); }
  }

  const runScenario = async (mode: 'replace' | 'merge', isUndo: boolean): Promise<void> => {
    const setupCase = async () => {
      const fx = await createProfileFixture(
        {
          'settings.json': '{"v":"old"}',
          'chats/shared.jsonl': 'old-shared',
          'chats/old-only.jsonl': 'old-only',
          'characters/old.png': 'old-char',
        },
        { config: 'port: 8000\n' },
      );
      const newFiles: Record<string, string> = {
        'settings.json': '{"v":"new"}',
        'chats/shared.jsonl': 'new-shared',
        'chats/new-only.jsonl': 'new-only',
        'worlds/new.json': '{"v":"new"}',
      };
      const newConfig = 'port: 8002\n';
      const oldData = await snapshotTree(fx.profile.dataPath);
      const oldConfig = 'port: 8000\n';

      const sortRecord = (obj: Record<string, string>): Record<string, string> =>
        Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));

      const expectedNewData = sortRecord(mode === 'replace'
        ? {
          'default-user/chats/new-only.jsonl': 'new-only',
          'default-user/chats/shared.jsonl': 'new-shared',
          'default-user/settings.json': '{"v":"new"}',
          'default-user/worlds/new.json': '{"v":"new"}',
        }
        : {
          ...oldData,
          'default-user/chats/new-only.jsonl': 'new-only',
          'default-user/chats/shared.jsonl': 'new-shared',
          'default-user/settings.json': '{"v":"new"}',
          'default-user/worlds/new.json': '{"v":"new"}',
        });

      const zip = await createZipFromMap(fx.root, 'backup.zip', { ...newFiles, 'config.yaml': newConfig });

      if (isUndo) {
        // Perform the first restore cleanly, then we will crash during `exchangeKeptSwap`.
        await fx.store.restore(fx.profile, zip, {
          mode,
          swap: async (exchange) => { await exchange(); },
        });
        await fx.store.settle();
        return { fx, beforeData: expectedNewData, beforeConfig: newConfig, afterData: oldData, afterConfig: oldConfig };
      }

      return { fx, zip, beforeData: oldData, beforeConfig: oldConfig, afterData: expectedNewData, afterConfig: newConfig };
    };

    const runWithCrashAt = async (crashAt: number): Promise<{ readonly totalSteps: number; readonly crashed: boolean; readonly fx: Fixture; readonly beforeData: Record<string, string>; readonly beforeConfig: string; readonly afterData: Record<string, string>; readonly afterConfig: string }> => {
      const state = await setupCase();
      let step = 0;
      let dead = false;
      const hooks: SwapFsHooks = {
        retryDelaysMs: [1],
        rename: async (from, to) => {
          if (dead) throw new SimulatedCrash(step);
          await rename(from, to);
          step += 1;
          if (step === crashAt) {
            dead = true;
            throw new SimulatedCrash(step);
          }
        },
        onJournalWritten: (_path, _journal: SwapJournal) => {
          if (dead) throw new SimulatedCrash(step);
          step += 1;
          if (step === crashAt) {
            dead = true;
            throw new SimulatedCrash(step);
          }
        },
      };
      const ctx: SwapContext = {
        profile: state.fx.profile,
        now: () => state.fx.now,
        logger: () => undefined,
        trackCleanup: () => undefined,
        maxAgeMs: SEVEN_DAYS_MS,
        hooks,
      };

      try {
        if (isUndo) {
          await exchangeKeptSwap(ctx);
        } else {
          const initialUnits = mode === 'merge'
            ? [
              'data/default-user/settings.json',
              'data/default-user/chats/shared.jsonl',
              'data/default-user/chats/new-only.jsonl',
              'data/default-user/worlds/new.json',
              'config.yaml',
            ]
            : [];
          const prep = await prepareSwap(ctx, { mode, roots: ['default-user'], leave: [], initialUnits });
          await mkdir(join(prep.inDir, 'data', 'default-user', 'chats'), { recursive: true });
          await mkdir(join(prep.inDir, 'data', 'default-user', 'worlds'), { recursive: true });
          await writeFile(join(prep.inDir, 'data', 'default-user', 'settings.json'), '{"v":"new"}', 'utf8');
          await writeFile(join(prep.inDir, 'data', 'default-user', 'chats', 'shared.jsonl'), 'new-shared', 'utf8');
          await writeFile(join(prep.inDir, 'data', 'default-user', 'chats', 'new-only.jsonl'), 'new-only', 'utf8');
          await writeFile(join(prep.inDir, 'data', 'default-user', 'worlds', 'new.json'), '{"v":"new"}', 'utf8');
          await writeFile(join(prep.inDir, 'config.yaml'), 'port: 8002\n', 'utf8');
          await prep.markReady();
          await prep.exchange();
        }
      } catch (error: unknown) {
        if (!dead) throw error;
      }

      return { totalSteps: step, crashed: dead, ...state };
    };

    // First discover total number of rename + journal-write steps in a full run.
    const baseline = await runWithCrashAt(Number.MAX_SAFE_INTEGER);
    assert.ok(baseline.totalSteps >= 6, `expected multiple steps for ${mode} undo=${isUndo}, got ${baseline.totalSteps}`);

    // Now simulate crashing right after EVERY step k = 1..totalSteps, then settleKept!
    for (let k = 1; k <= baseline.totalSteps; k += 1) {
      const run = await runWithCrashAt(k);
      assert.equal(run.crashed, true, `expected crash at step ${k}`);

      const settled = await run.fx.store.settleKept(run.fx.profile);
      await run.fx.store.settle();

      const liveData = await snapshotTree(run.fx.profile.dataPath);
      const liveConfig = await readIfExists(run.fx.profile.configPath);
      const isPureBefore = JSON.stringify(liveData) === JSON.stringify(run.beforeData) && liveConfig === run.beforeConfig;
      const isPureAfter = JSON.stringify(liveData) === JSON.stringify(run.afterData) && liveConfig === run.afterConfig;

      assert.ok(
        isPureBefore || isPureAfter,
        `mixed state after crash at step ${k}/${baseline.totalSteps} (${mode}, undo=${isUndo}, settled=${settled})`,
      );
      if (isPureAfter) {
        const kept = await run.fx.store.kept(run.fx.profile);
        assert.ok(kept, `expected kept data when crash at step ${k} finished (${mode}, undo=${isUndo})`);
        assert.equal(kept.undone, isUndo);
      }
      assert.equal(await exists(swapNextDir(run.fx.profile)), false);
    }
  };

  await runScenario('replace', false);
  await runScenario('merge', false);
  await runScenario('replace', true);
  await runScenario('merge', true);
});

test('settleKept discards preparing/ready .stm-next, rolls back stuck exchanging when forward fails, expires kept older than 7 days, sweeps trash, and leaves corrupt .stm-kept intact', async () => {
  const fx = await createProfileFixture({ 'settings.json': '{"v":1}' });
  const zip = await createZipFromMap(fx.root, 'v2.zip', { 'settings.json': '{"v":2}' });

  // 1. Fresh swap, then expire after > 7 days.
  await fx.store.restore(fx.profile, zip, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();
  assert.ok(await fx.store.kept(fx.profile));

  // Stray trash dir beside profile.
  const strayTrash = join(swapSideDir(fx.profile), '.stm-trash-leftover');
  await mkdir(strayTrash, { recursive: true });
  await writeFile(join(strayTrash, 'junk.txt'), 'remove me', 'utf8');

  // Within 7 days: kept survives, trash is swept.
  fx.now = new Date(fx.now.getTime() + SEVEN_DAYS_MS - 1000);
  assert.equal(await fx.store.settleKept(fx.profile), 'nothing');
  await fx.store.settle();
  assert.equal(await exists(strayTrash), false);
  assert.ok(await fx.store.kept(fx.profile));

  // Past 7 days: kept is moved to trash and cleaned up.
  fx.now = new Date(fx.now.getTime() + 5000);
  assert.equal(await fx.store.settleKept(fx.profile), 'nothing');
  await fx.store.settle();
  assert.equal(await fx.store.kept(fx.profile), null);
  assert.equal(await exists(swapKeptDir(fx.profile)), false);

  // 2. Corrupt `.stm-kept/journal.json` (or path traversal `..`) is logged and ignored WITHOUT deleting `.stm-kept`.
  const keptDir = swapKeptDir(fx.profile);
  await mkdir(join(keptDir, 'in'), { recursive: true });
  await writeFile(join(keptDir, 'in', 'precious.txt'), 'do not delete', 'utf8');
  await writeFile(join(keptDir, 'journal.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'replace',
    state: 'kept',
    roots: ['../escape'],
    leave: [],
    links: [],
    units: [],
    keptAt: fx.now.toISOString(),
    undone: false,
  }), 'utf8');

  assert.equal(await fx.store.kept(fx.profile), null);
  assert.equal(await fx.store.settleKept(fx.profile), 'nothing');
  await fx.store.settle();
  assert.equal(await readFile(join(keptDir, 'in', 'precious.txt'), 'utf8'), 'do not delete');
  assert.ok(fx.logs.some((line) => typeof line !== 'string' && line.code === 'backup.swapJournalInvalid'));

  // 3. `settleKept` rolls back `.stm-next` in `exchanging` when forward fails, returning `'discarded'`.
  const fx3 = await createProfileFixture({ 'settings.json': '{"old":1}', 'chats/a.jsonl': 'old' });
  const before3 = await snapshotTree(fx3.profile.dataPath);
  const baseCtx: SwapContext = {
    profile: fx3.profile,
    now: () => fx3.now,
    logger: () => undefined,
    trackCleanup: () => undefined,
    maxAgeMs: SEVEN_DAYS_MS,
  };
  const prep3 = await prepareSwap(baseCtx, { mode: 'replace', roots: ['default-user'], leave: [], initialUnits: [] });
  await mkdir(join(prep3.inDir, 'data', 'default-user', 'chats'), { recursive: true });
  await writeFile(join(prep3.inDir, 'data', 'default-user', 'chats', 'a.jsonl'), 'new', 'utf8');
  await writeFile(join(prep3.inDir, 'data', 'default-user', 'settings.json'), '{"new":2}', 'utf8');
  await prep3.markReady();
  // Simulate partial exchange: chats moved, journal says exchanging, settings still live.
  await writeFile(join(swapNextDir(fx3.profile), 'journal.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'replace',
    state: 'exchanging',
    roots: ['default-user'],
    leave: [],
    links: [],
    units: [
      { path: 'data/default-user/chats', hasIn: true, hasLive: true },
      { path: 'data/default-user/settings.json', hasIn: true, hasLive: true },
    ],
    keptAt: '',
    undone: false,
  }), 'utf8');
  await mkdir(join(swapNextDir(fx3.profile), 'out', 'data', 'default-user'), { recursive: true });
  await rename(join(fx3.userRoot, 'chats'), join(swapNextDir(fx3.profile), 'out', 'data', 'default-user', 'chats'));
  await rename(join(prep3.inDir, 'data', 'default-user', 'chats'), join(fx3.userRoot, 'chats'));

  const discardResult = await settleKeptSwap({
    ...baseCtx,
    hooks: {
      retryDelaysMs: [1],
      rename: async (from, to) => {
        if (from.endsWith('settings.json') && to.includes(join('out', 'data'))) {
          throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        }
        await rename(from, to);
      },
    },
  });
  assert.equal(discardResult, 'discarded');
  assert.deepEqual(await snapshotTree(fx3.profile.dataPath), before3);
  assert.equal(await exists(swapNextDir(fx3.profile)), false);
});

test('data in place is a restore that worked, even when the earlier data cannot be put aside yet', async () => {
  const fx = await createProfileFixture({ 'settings.json': 'old' });
  const before = await snapshotTree(fx.profile.dataPath);
  const locked = Object.assign(new Error('locked'), { code: 'EBUSY' });
  const prep = await prepareSwap({
    profile: fx.profile, now: () => fx.now, logger: () => undefined, trackCleanup: () => undefined, maxAgeMs: SEVEN_DAYS_MS,
    hooks: { retryDelaysMs: [1], rename: async (from, to) => { if (to.endsWith('.stm-kept')) throw locked; await rename(from, to); } },
  }, { mode: 'replace', roots: ['default-user'], leave: [], initialUnits: [] });
  await mkdir(join(prep.inDir, 'data', 'default-user'), { recursive: true });
  await writeFile(join(prep.inDir, 'data', 'default-user', 'settings.json'), 'new', 'utf8');
  await prep.markReady();
  await prep.exchange();
  assert.equal(await readFile(join(fx.userRoot, 'settings.json'), 'utf8'), 'new');
  assert.equal(await fx.store.settleKept(fx.profile, { inUse: true }), 'finished');
  await fx.store.exchangeKept(fx.profile);
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), before);
});

test('a merge moves only what differs, and what SillyTavern wrote after it was compared', async () => {
  const fx = await createProfileFixture({ 'settings.json': 'same', 'chats/a.jsonl': 'same', 'chats/b.jsonl': 'mine' });
  const before = await snapshotTree(fx.profile.dataPath);
  const zip = await createZipFromMap(fx.root, 'merge.zip', { 'settings.json': 'same', 'chats/a.jsonl': 'same', 'chats/b.jsonl': 'your' });
  await fx.store.restore(fx.profile, zip, {
    mode: 'merge',
    swap: async (exchange) => {
      await writeFile(join(fx.userRoot, 'chats', 'a.jsonl'), 'written while preparing', 'utf8');
      await exchange();
    },
  });
  await fx.store.settle();
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), { ...before, 'default-user/chats/b.jsonl': 'your' });
  assert.equal((await fx.store.kept(fx.profile))?.fileCount, 2);
  await fx.store.exchangeKept(fx.profile);
  assert.deepEqual(await snapshotTree(fx.profile.dataPath), { ...before, 'default-user/chats/a.jsonl': 'written while preparing' });
});

test('an exchange left halfway is not touched while SillyTavern may be running', async () => {
  const fx = await createProfileFixture({ 'settings.json': 'old' });
  const next = swapNextDir(fx.profile);
  await mkdir(join(next, 'in', 'data', 'default-user'), { recursive: true });
  await writeFile(join(next, 'in', 'data', 'default-user', 'settings.json'), 'new', 'utf8');
  await writeFile(join(next, 'journal.json'), JSON.stringify({ schemaVersion: 1, mode: 'replace', state: 'exchanging', roots: ['default-user'], leave: [], links: [], units: [{ path: 'data/default-user/settings.json', hasIn: true, hasLive: true }], keptAt: '', undone: false }), 'utf8');
  assert.equal(await fx.store.settleKept(fx.profile, { inUse: true }), 'nothing');
  assert.equal(await readFile(join(fx.userRoot, 'settings.json'), 'utf8'), 'old');
  assert.equal(await fx.store.settleKept(fx.profile), 'finished');
  assert.equal(await readFile(join(fx.userRoot, 'settings.json'), 'utf8'), 'new');
});

test('restoreFiles and restoreStream both work through the swap path, and dropKept removes kept data', async () => {
  // 1. restoreFiles with swap.
  const fxFiles = await createProfileFixture({ 'settings.json': '{"v":1}', 'chats/old.jsonl': 'old' });
  const incoming: Record<string, Buffer> = {
    'settings.json': Buffer.from('{"v":2}', 'utf8'),
    'chats/from-cloud.jsonl': Buffer.from('from-files', 'utf8'),
  };
  let untouchedDuringFilesWrite = false;
  await fxFiles.store.restoreFiles(fxFiles.profile, {
    mode: 'replace',
    files: Object.entries(incoming).map(([name, buf]) => ({ name, sizeBytes: buf.length })),
    open: async function* (file) { yield incoming[file.name]!; },
    swap: async (exchange) => {
      assert.equal(await readFile(join(fxFiles.userRoot, 'settings.json'), 'utf8'), '{"v":1}');
      untouchedDuringFilesWrite = true;
      await exchange();
    },
  });
  await fxFiles.store.settle();
  assert.equal(untouchedDuringFilesWrite, true);
  assert.equal(await readFile(join(fxFiles.userRoot, 'settings.json'), 'utf8'), '{"v":2}');
  assert.equal(await readFile(join(fxFiles.userRoot, 'chats', 'from-cloud.jsonl'), 'utf8'), 'from-files');
  assert.equal(await exists(join(fxFiles.userRoot, 'chats', 'old.jsonl')), false);
  assert.ok(await fxFiles.store.kept(fxFiles.profile));

  // dropKept removes kept data in background.
  assert.equal(await fxFiles.store.dropKept(fxFiles.profile), true);
  await fxFiles.store.settle();
  assert.equal(await fxFiles.store.kept(fxFiles.profile), null);
  assert.equal(await fxFiles.store.dropKept(fxFiles.profile), false);
  await assert.rejects(
    () => fxFiles.store.exchangeKept(fxFiles.profile),
    (error: unknown) => error instanceof BackupError && error.code === 'nothing_kept',
  );

  // 2. restoreStream with swap.
  const fxStream = await createProfileFixture({ 'settings.json': '{"stream":"old"}', 'chats/old.jsonl': 'old' });
  const zipPath = await createZipFromMap(fxStream.root, 'stream.zip', {
    'settings.json': '{"stream":"new"}',
    'chats/streamed.jsonl': 'hello from stream',
  });
  const zipBytes = await readFile(zipPath);
  const eocdOffset = zipBytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const centralOffset = zipBytes.readUInt32LE(eocdOffset + 16);
  const stream = await fxStream.store.openStream(zipBytes.subarray(centralOffset), zipBytes.length, fxStream.profile.layout);

  let untouchedBeforeStreamSwap = false;
  const restorePromise = fxStream.store.restoreStream(fxStream.profile, stream, {
    mode: 'replace',
    swap: async (exchange) => {
      assert.equal(await readFile(join(fxStream.userRoot, 'settings.json'), 'utf8'), '{"stream":"old"}');
      untouchedBeforeStreamSwap = true;
      await exchange();
    },
  });

  assert.equal(await stream.whenReady(5000), true);
  const chunkSize = 64;
  for (let offset = 0, index = 0; offset < zipBytes.length; offset += chunkSize, index += 1) {
    await stream.push(index, zipBytes.subarray(offset, Math.min(zipBytes.length, offset + chunkSize)));
  }

  await restorePromise;
  await fxStream.store.settle();
  assert.equal(untouchedBeforeStreamSwap, true);
  assert.equal(await readFile(join(fxStream.userRoot, 'settings.json'), 'utf8'), '{"stream":"new"}');
  assert.equal(await readFile(join(fxStream.userRoot, 'chats', 'streamed.jsonl'), 'utf8'), 'hello from stream');
  assert.equal(await exists(join(fxStream.userRoot, 'chats', 'old.jsonl')), false);
  assert.ok(await fxStream.store.kept(fxStream.profile));

  // Undo restores pre-stream data cleanly.
  await fxStream.store.exchangeKept(fxStream.profile);
  await fxStream.store.settle();
  assert.equal(await readFile(join(fxStream.userRoot, 'settings.json'), 'utf8'), '{"stream":"old"}');
  assert.equal(await readFile(join(fxStream.userRoot, 'chats', 'old.jsonl'), 'utf8'), 'old');
});

test('saver mode and public layout bypass swap, and abort signal takes effect only before exchange', async () => {
  // 1. Saver mode writes straight into the profile and keeps no `.stm-kept`.
  const fxSaver = await createProfileFixture({ 'settings.json': '{"v":1}' });
  fxSaver.store.saving = true;
  const zip = await createZipFromMap(fxSaver.root, 'v2.zip', { 'settings.json': '{"v":2}' });
  let swapCalled = false;
  await fxSaver.store.restore(fxSaver.profile, zip, {
    mode: 'replace',
    swap: async (exchange) => { swapCalled = true; await exchange(); },
  });
  await fxSaver.store.settle();
  assert.equal(swapCalled, false);
  assert.equal(await readFile(join(fxSaver.userRoot, 'settings.json'), 'utf8'), '{"v":2}');
  assert.equal(await fxSaver.store.kept(fxSaver.profile), null);

  // 2. `public` layout is ignored by kept/dropKept/settleKept/exchangeKept.
  const publicProfile: Profile = { ...fxSaver.profile, layout: 'public' };
  assert.equal(await fxSaver.store.kept(publicProfile), null);
  assert.equal(await fxSaver.store.dropKept(publicProfile), false);
  assert.equal(await fxSaver.store.settleKept(publicProfile), 'nothing');
  await assert.rejects(
    () => fxSaver.store.exchangeKept(publicProfile),
    (error: unknown) => error instanceof BackupError && error.code === 'nothing_kept',
  );

  // 3. Abort inside `swap` BEFORE calling `exchange` aborts cleanly; live stays untouched.
  const fxAbort = await createProfileFixture({ 'settings.json': '{"v":1}' });
  const zipAbort = await createZipFromMap(fxAbort.root, 'abort.zip', { 'settings.json': '{"v":2}' });
  const controller = new AbortController();
  await assert.rejects(
    () => fxAbort.store.restore(fxAbort.profile, zipAbort, {
      mode: 'replace',
      signal: controller.signal,
      swap: async (exchange) => {
        controller.abort();
        await exchange();
      },
    }),
    (error: unknown) => error instanceof BackupError && error.code === 'operation_canceled',
  );
  await fxAbort.store.settle();
  assert.equal(await readFile(join(fxAbort.userRoot, 'settings.json'), 'utf8'), '{"v":1}');
  assert.equal(await exists(swapNextDir(fxAbort.profile)), false);
});

test('readKeptData reports changedSince only when a chat or group chat file was written after keptAt', async () => {
  const fx = await createProfileFixture({
    'settings.json': '{"v":1}',
    'chats/Aria/old.jsonl': '{"mes":"old"}\n',
  });
  const archive = await createZipFromMap(fx.root, 'restored.zip', {
    'settings.json': '{"v":2}',
    'chats/Aria/restored.jsonl': '{"mes":"restored"}\n',
    'group chats/tavern.jsonl': '{"mes":"group"}\n',
  });

  // Set clock well after the archive files will be written so initial mtimes precede keptAt.
  const beforeTime = new Date('2026-06-01T11:00:00.000Z');
  const restoreTime = new Date('2026-06-01T12:00:00.000Z');
  const afterTime = new Date('2026-06-01T12:05:00.000Z');
  fx.now = restoreTime;

  await fx.store.restore(fx.profile, archive, {
    mode: 'replace',
    swap: async (exchange) => { await exchange(); },
  });
  await fx.store.settle();

  // Backdate restored chat files to before keptAt so they represent untouched restored data.
  await utimes(join(fx.userRoot, 'chats', 'Aria', 'restored.jsonl'), beforeTime, beforeTime);
  await utimes(join(fx.userRoot, 'group chats', 'tavern.jsonl'), beforeTime, beforeTime);

  assert.equal((await fx.store.kept(fx.profile))?.changedSince, false);

  // Editing non-chat files does not flip changedSince.
  await writeFile(join(fx.userRoot, 'settings.json'), '{"v":3}', 'utf8');
  await utimes(join(fx.userRoot, 'settings.json'), afterTime, afterTime);
  assert.equal((await fx.store.kept(fx.profile))?.changedSince, false);

  // Writing a chat file after keptAt flips changedSince to true.
  const newChat = join(fx.userRoot, 'chats', 'Aria', 'new.jsonl');
  await writeFile(newChat, '{"mes":"hello"}\n', 'utf8');
  await utimes(newChat, afterTime, afterTime);
  assert.equal((await fx.store.kept(fx.profile))?.changedSince, true);

  // Reset chat mtime and verify group chats trigger changedSince too.
  await utimes(newChat, beforeTime, beforeTime);
  assert.equal((await fx.store.kept(fx.profile))?.changedSince, false);
  await utimes(join(fx.userRoot, 'group chats', 'tavern.jsonl'), afterTime, afterTime);
  assert.equal((await fx.store.kept(fx.profile))?.changedSince, true);

  // Multi-user chats under another user folder also trigger hasChatsChangedSince.
  await utimes(join(fx.userRoot, 'group chats', 'tavern.jsonl'), beforeTime, beforeTime);
  const aliceChat = join(fx.profile.dataPath, 'alice', 'chats', 'Bob', 'hi.jsonl');
  await mkdir(dirname(aliceChat), { recursive: true });
  await writeFile(aliceChat, '{"mes":"alice"}\n', 'utf8');
  await utimes(aliceChat, afterTime, afterTime);
  assert.equal(await hasChatsChangedSince(fx.profile.dataPath, restoreTime.getTime()), true);
});

test('an undo or a restore stops what is being sent and waits for it before data changes places', async () => {
  const fx = await createProfileFixture({ 'chats/a.jsonl': 'v1' });
  const archive = await createZipFromMap(fx.root, 'v2.zip', { 'chats/a.jsonl': 'v2' });
  const chat = join(fx.userRoot, 'chats', 'a.jsonl');
  const seen: string[] = [];
  const send = () => fx.store.send(async (signal) => {
    await new Promise<void>((done) => { signal.addEventListener('abort', () => { setTimeout(done, 60); }, { once: true }); });
    seen.push(await readFile(chat, 'utf8'));
  });

  const first = send();
  await fx.store.restore(fx.profile, archive, { mode: 'replace', swap: async (exchange) => { await exchange(); } });
  await first;
  const second = send();
  await fx.store.exchangeKept(fx.profile);
  await second;
  await fx.store.settle();
  assert.deepEqual(seen, ['v1', 'v2'], 'each send only ever read the data it began with');
  assert.equal(await readFile(chat, 'utf8'), 'v1');
});
