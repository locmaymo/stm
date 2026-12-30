import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Profile } from '../../contracts/src/index.js';
import { getPlatformPaths } from '../../platform/src/index.js';
import { decodeSnapshot, encodeSnapshot, type R2Snapshot } from '../../r2/src/sync.js';
import type { R2Manager, R2SyncInput } from '../../r2/src/index.js';
import { syncProfileToR2 } from '../../../apps/manager-server/src/r2-scheduler.js';
import { describeContents, listServerPlugins } from '../src/contents.js';
import { BackupStore } from '../src/index.js';

test('a backup is described by what somebody would look for in it', () => {
  const contents = describeContents([
    'chats/Ann/1.jsonl', 'chats/Ann/2.jsonl', 'group chats/g.jsonl', 'chats/Ann/note.txt',
    'characters/Ann.png', 'characters/Ann/happy.png', 'worlds/w.json', 'backgrounds/b.jpg',
    'extensions/One/index.js', 'extensions/One/lib/a.js', 'extensions/Two/manifest.json', 'settings.json', 'config.yaml',
    '_users/bob/chats/Cat/1.jsonl', '_users/bob/extensions/One/index.js', '_users/_storage/abc',
  ], ['chats/Ann/3.jsonl']);
  assert.deepEqual(contents, {
    chats: 4, characters: 1, worlds: 1, backgrounds: 1, extensions: 3, users: 2,
    missing: { count: 1, names: ['chats/Ann/3.jsonl'] },
  });
  assert.equal('plugins' in contents, false);
});

test('missing files are all counted and only the first are named', () => {
  const { missing } = describeContents([], Array.from({ length: 50 }, (_, index) => `chats/a/${index}.jsonl`));
  assert.equal(missing.count, 50);
  assert.equal(missing.names.length, 20);
});

test('describeContents includes plugins only when non-empty and never counts them as missing', () => {
  const withPlugins = describeContents(['chats/Ann/1.jsonl'], [], ['alpha', 'beta.mjs']);
  assert.deepEqual(withPlugins.plugins, ['alpha', 'beta.mjs']);
  assert.equal(withPlugins.missing.count, 0);

  const withoutPlugins = describeContents(['chats/Ann/1.jsonl'], [], []);
  assert.equal('plugins' in withoutPlugins, false);
});

test('listServerPlugins reads plugin folders and js/mjs/cjs files while ignoring node_modules, dotfiles and package.json', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-plugins-'));
  const pluginsDir = join(root, 'plugins');
  await mkdir(join(pluginsDir, 'my-plugin'), { recursive: true });
  await mkdir(join(pluginsDir, 'node_modules'), { recursive: true });
  await mkdir(join(pluginsDir, '.hidden-dir'), { recursive: true });
  await writeFile(join(pluginsDir, 'standalone.js'), 'export default {};', 'utf8');
  await writeFile(join(pluginsDir, 'helper.mjs'), 'export default {};', 'utf8');
  await writeFile(join(pluginsDir, 'legacy.cjs'), 'module.exports = {};', 'utf8');
  await writeFile(join(pluginsDir, '.secret.js'), 'ignored', 'utf8');
  await writeFile(join(pluginsDir, 'package.json'), '{}', 'utf8');
  await writeFile(join(pluginsDir, 'README.md'), 'docs', 'utf8');

  assert.deepEqual(await listServerPlugins(root), ['helper.mjs', 'legacy.cjs', 'my-plugin', 'standalone.js']);

  // Missing plugins directory or a non-directory path yields an empty list.
  const emptyRoot = await mkdtemp(join(tmpdir(), 'stm-plugins-none-'));
  assert.deepEqual(await listServerPlugins(emptyRoot), []);
  await writeFile(join(emptyRoot, 'plugins'), 'not-a-directory', 'utf8');
  assert.deepEqual(await listServerPlugins(emptyRoot), []);
});

test('listServerPlugins treats an unreadable plugins directory as empty without throwing', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-plugins-unreadable-'));
  const pluginsDir = join(root, 'plugins');
  await mkdir(pluginsDir, { recursive: true });
  await writeFile(join(pluginsDir, 'secret.js'), 'export {};', 'utf8');
  await chmod(pluginsDir, 0o000);
  try {
    assert.deepEqual(await listServerPlugins(root), []);
  } finally {
    await chmod(pluginsDir, 0o700).catch(() => undefined);
  }
});

test('local backups record server plugins in contents without archiving them, and manifests round-trip with or without plugins', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-backup-plugins-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  const configPath = join(runtimePath, 'config.yaml');
  await mkdir(join(dataPath, 'default-user', 'chats', 'Ann'), { recursive: true });
  await writeFile(join(dataPath, 'default-user', 'chats', 'Ann', '1.jsonl'), '{"msg":"hi"}\n', 'utf8');
  await writeFile(configPath, 'listen: false\n', 'utf8');
  await mkdir(join(runtimePath, 'plugins', 'web-search'), { recursive: true });
  await mkdir(join(runtimePath, 'plugins', 'node_modules'), { recursive: true });
  await writeFile(join(runtimePath, 'plugins', 'web-search', 'index.js'), 'console.log("plugin");', 'utf8');
  await writeFile(join(runtimePath, 'plugins', 'proxy.mjs'), 'export default {};', 'utf8');
  await writeFile(join(runtimePath, 'plugins', 'package.json'), '{}', 'utf8');
  await writeFile(join(runtimePath, 'plugins', '.env.js'), 'ignored', 'utf8');

  const profile: Profile = {
    id: 'profile-1', name: 'Default', installationId: 'inst-1', runtimePath,
    configPath, dataPath, layout: 'data', active: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString(),
  };

  const store = new BackupStore({ paths, logger: () => undefined });
  const manifest = await store.create(profile);
  assert.deepEqual(manifest.contents?.plugins, ['proxy.mjs', 'web-search']);
  assert.equal(manifest.contents?.missing.count, 0);

  // Plugin code must not be packed into the backup archive.
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);
  const preview = await store.preview(archive, 'data');
  assert.ok(!preview.files.some((file) => file.name.includes('web-search') || file.name.includes('proxy.mjs')));

  // Reloading from backups.json preserves plugins.
  const reopened = new BackupStore({ paths, logger: () => undefined });
  const reloaded = await reopened.get(manifest.id);
  assert.deepEqual(reloaded?.contents?.plugins, ['proxy.mjs', 'web-search']);

  // An older manifest without plugins still loads normally without adding the field.
  const statePath = join(paths.state, 'backups.json');
  const raw = JSON.parse(await readFile(statePath, 'utf8')) as { schemaVersion: 1; backups: Array<{ contents?: Record<string, unknown> }> };
  delete raw.backups[0]!.contents!.plugins;
  await writeFile(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  const legacyStore = new BackupStore({ paths, logger: () => undefined });
  const legacy = await legacyStore.get(manifest.id);
  assert.ok(legacy?.contents);
  assert.equal('plugins' in legacy.contents, false);
});

test('cloud snapshots round-trip BackupContents.plugins and legacy snapshots without plugins still decode', async () => {
  const base: R2Snapshot = {
    schemaVersion: 1,
    id: '2026-12-30T12-00-00-000Z',
    createdAt: '2026-12-30T12:00:00.000Z',
    profileId: 'profile-1',
    profileName: 'Default',
    layout: 'data',
    fingerprint: 'fp-1',
    files: [{ name: 'chats/Ann/1.jsonl', sizeBytes: 12, mtimeMs: 1_700_000_000_000, chunks: [{ hash: 'a'.repeat(64), offset: 0, length: 12 }] }],
    contents: {
      plugins: ['alpha', 'beta.cjs'],
      chats: 1, characters: 0, worlds: 0, backgrounds: 0, extensions: 0, users: 1,
      missing: { count: 0, names: [] },
    },
  };
  const decoded = await decodeSnapshot(await encodeSnapshot(base));
  assert.deepEqual(decoded.contents?.plugins, ['alpha', 'beta.cjs']);

  const legacy: R2Snapshot = {
    ...base,
    contents: { chats: 1, characters: 0, worlds: 0, backgrounds: 0, extensions: 0, users: 1, missing: { count: 0, names: [] } },
  };
  const decodedLegacy = await decodeSnapshot(await encodeSnapshot(legacy));
  assert.ok(decodedLegacy.contents);
  assert.equal('plugins' in decodedLegacy.contents, false);
});

test('syncProfileToR2 forwards detected server plugins to R2 sync input and omits them when absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-r2-plugins-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  const configPath = join(runtimePath, 'config.yaml');
  await mkdir(join(dataPath, 'default-user', 'chats', 'Ann'), { recursive: true });
  await writeFile(join(dataPath, 'default-user', 'chats', 'Ann', '1.jsonl'), '{"msg":"hi"}\n', 'utf8');
  await writeFile(configPath, 'listen: false\n', 'utf8');

  const profile: Profile = {
    id: 'profile-1', name: 'Default', installationId: 'inst-1', runtimePath,
    configPath, dataPath, layout: 'data', active: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString(),
  };

  const store = new BackupStore({ paths, logger: () => undefined });
  const received: R2SyncInput[] = [];
  const fakeR2 = {
    syncPlace: async () => null,
    latestSnapshot: async () => null,
    syncProfile: async (input: R2SyncInput) => {
      received.push(input);
      return {
        snapshot: { id: 'snap-1', profileId: profile.id, createdAt: profile.createdAt, indexBytes: 0, fileCount: 0, dataBytes: 0 },
        fileCount: 0, uploadedChunks: 0, uploadedBytes: 0, reusedChunks: 0,
        usage: { storageBytes: 0, blobCount: 0, snapshotCount: 0, writeOperations: 0, readOperations: 0, periodStartedAt: profile.createdAt, legacyObjectCount: 0, legacyBytes: 0, lastReconciledAt: null, sharedRecord: false },
        unreadable: 0,
      };
    },
  } as unknown as R2Manager;

  await syncProfileToR2({ profile, backups: store, r2: fakeR2, tier: 'hot' });
  assert.equal('plugins' in received[0]!, false);

  await mkdir(join(runtimePath, 'plugins', 'auth-bridge'), { recursive: true });
  await writeFile(join(runtimePath, 'plugins', 'tool.js'), 'export {};', 'utf8');
  await syncProfileToR2({ profile, backups: store, r2: fakeR2, tier: 'hot' });
  assert.deepEqual(received[1]?.plugins, ['auth-bridge', 'tool.js']);
});
