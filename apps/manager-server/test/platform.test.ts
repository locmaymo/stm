import test from 'node:test';
import { posix } from 'node:path';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { packTree, unpackTree } from '../../../packages/platform/src/archive.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTreeGently } from '../../../packages/platform/src/remove.js';
import { createIoLimiter, detectPlatform, getPlatformPaths, ioConcurrency, onNetworkStorage, profileDataRoot, runPooled, runtimeRoot, storageAssurance, storageDurability, storageMedium } from '../../../packages/platform/src/index.js';

test('platform paths follow the documented durable roots', () => {
  assert.equal(detectPlatform({ platform: 'win32', env: {} }), 'windows');
  assert.equal(detectPlatform({ platform: 'linux', env: { PREFIX: '/data/data/com.termux/files/usr' } }), 'termux');
  // The Android app runs Termux's Node, which reports `android` too; the app says which it is.
  assert.equal(detectPlatform({ platform: 'android', env: {} }), 'termux');
  assert.equal(detectPlatform({ platform: 'android', env: { STM_ANDROID_APP: '1' } }), 'android');
  assert.equal(detectPlatform({ platform: 'linux', env: { STM_DATA_DIR: '/mnt/workspace/sillytavern-manager' } }), 'hosted');
  assert.equal(detectPlatform({ platform: 'linux', env: { STM_DOCKER: '1' } }), 'docker');

  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: 'D:/manager-test-data' } });
  assert.match(paths.root, /manager-test-data$/);
  assert.match(paths.state, /state$/);
});

test('io concurrency accepts an operator override and ignores nonsense', () => {
  assert.equal(ioConcurrency({}), 8);
  assert.equal(ioConcurrency({ STM_IO_CONCURRENCY: '16' }), 16);
  assert.equal(ioConcurrency({ STM_IO_CONCURRENCY: '0' }), 8);
  assert.equal(ioConcurrency({ STM_IO_CONCURRENCY: '4096' }), 8);
  assert.equal(ioConcurrency({ STM_IO_CONCURRENCY: 'many' }), 8);
});

test('the pool runs every item, keeps the ceiling, and reports the first failure', async () => {
  const items = Array.from({ length: 50 }, (_, index) => index);
  const seen: number[] = [];
  const slots = new Set<number>();
  let active = 0;
  let peak = 0;
  await runPooled(items, 4, async (item, slot) => {
    slots.add(slot);
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolvePromise) => { setTimeout(resolvePromise, 1); });
    seen.push(item);
    active -= 1;
  });
  assert.deepEqual([...seen].sort((left, right) => left - right), items);
  assert.equal(peak, 4);
  assert.deepEqual([...slots].sort(), [0, 1, 2, 3]);

  await assert.rejects(
    () => runPooled(items, 4, async (item) => { if (item === 7) throw new Error('boom'); await Promise.resolve(); }),
    (error: unknown) => error instanceof Error && error.message === 'boom',
  );
});

test('a shared limiter caps a recursive walk instead of multiplying per level', async () => {
  const limiter = createIoLimiter(3);
  let active = 0;
  let peak = 0;
  const work = async (): Promise<void> => limiter.run(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolvePromise) => { setTimeout(resolvePromise, 1); });
    active -= 1;
  });
  const descend = async (depth: number): Promise<void> => {
    await work();
    if (depth === 0) return;
    await Promise.all(Array.from({ length: 4 }, () => descend(depth - 1)));
  };
  await descend(3);
  assert.equal(peak, 3);
});

test('whether the data survives a restart is asked of the filesystem, not the platform', () => {
  // A container's own writable layer, which is made with the container and
  // thrown away with it. Nothing in the environment says so; this does.
  const container = [
    'overlay / overlay rw,relatime,lowerdir=/x,upperdir=/y 0 0',
    'tmpfs /dev tmpfs rw,nosuid 0 0',
    'proc /proc proc rw,relatime 0 0',
  ].join('\n');
  assert.deepEqual(storageDurability('/data/sillytavern-manager', container), { durable: false, filesystem: 'overlay' });

  // The same image with a volume mounted at the data directory keeps its data,
  // and the deepest mount covering the directory is the one that decides.
  const withVolume = `${container}\n/dev/sdb /data ext4 rw,relatime 0 0`;
  assert.deepEqual(storageDurability('/data/sillytavern-manager', withVolume), { durable: true, filesystem: 'ext4' });
  // But only for what is under it: a sibling directory is still on the layer.
  assert.equal(storageDurability('/datastore/manager', withVolume).durable, false, 'a prefix of the name is not a prefix of the path');

  // Memory with a directory tree drawn on it is the other way to lose data.
  assert.equal(storageDurability('/tmp/manager', 'tmpfs /tmp tmpfs rw 0 0').durable, false);

  // An ordinary machine, and a mount point with a space in its name, which
  // /proc/mounts writes in octal.
  assert.deepEqual(storageDurability('/home/someone/.local/share/sillytavern-manager', '/dev/sda1 / ext4 rw 0 0'), { durable: true, filesystem: 'ext4' });
  assert.deepEqual(storageDurability('/mnt/my disk/manager', '/dev/sdc /mnt/my\\040disk xfs rw 0 0'), { durable: true, filesystem: 'xfs' });

  // A machine with no mount table to read is taken at its word. Telling
  // somebody their own disk might be wiped is worse than saying nothing.
  assert.deepEqual(storageDurability('C:/Users/someone/AppData/Local/SillyTavernManager', ''), { durable: true, filesystem: null });

  // The answer may not depend on which machine asked the question. A mount
  // table is a POSIX idea and its paths are POSIX paths, so an absolute one is
  // compared as written rather than run through the platform's own resolver -
  // which on Windows turns /data into \\data and matches nothing. This test
  // ran green on Linux and red on Windows CI until it did.
  assert.equal(posix.normalize('/data/sillytavern-manager'), '/data/sillytavern-manager');
  for (const root of ['/data/sillytavern-manager', '/data/./sillytavern-manager', '/data/nested/../sillytavern-manager']) {
    assert.deepEqual(storageDurability(root, container), { durable: false, filesystem: 'overlay' }, root);
  }
});

test('whether files take memory is asked of the host, never of how much memory there is', () => {
  // A container with no disk of its own: the root is an overlay, which on
  // most hosts is disk while it lasts, so the mount table alone says nothing.
  const container = [
    'none / overlay rw,mode=755 0 0',
    'none /dev/shm tmpfs rw,mode=1777 0 0',
    'none /proc proc rw 0 0',
  ].join('\n');
  assert.deepEqual(storageMedium('/root/.local/share/sillytavern-manager', {}, container), { inMemory: false, signal: null });
  // A serverless host following the Knative contract names the service,
  // and gives the container no disk.
  assert.deepEqual(storageMedium('/root/.local/share/sillytavern-manager', { K_SERVICE: 'my-app' }, container), { inMemory: true, signal: 'serverless' });
  assert.deepEqual(storageMedium('/root/data', { K_SERVICE: '  ' }, container).inMemory, false, 'an empty name is not a service');

  // tmpfs and ramfs are memory on any host; a volume over them is not.
  assert.deepEqual(storageMedium('/tmp/manager', {}, 'tmpfs /tmp tmpfs rw 0 0'), { inMemory: true, signal: 'memoryFilesystem' });
  assert.equal(storageMedium('/data/manager', {}, 'ramfs /data ramfs rw 0 0').inMemory, true);
  assert.equal(storageMedium('/data/manager', {}, 'ramfs /data ramfs rw 0 0\n/dev/sdb /data/manager ext4 rw 0 0').inMemory, false);

  // An ordinary machine, a phone, and a machine with no mount table at all.
  assert.equal(storageMedium('/home/someone/.local/share/sillytavern-manager', {}, '/dev/sda1 / ext4 rw 0 0').inMemory, false);
  assert.equal(storageMedium('/data/data/com.termux/files/usr/var/sillytavern-manager', {}, '/dev/block/dm-5 /data f2fs rw 0 0').inMemory, false);
  assert.equal(storageMedium('C:/Users/someone/AppData/Local/SillyTavernManager', {}, null).inMemory, false);

  // STM_STORAGE_IN_MEMORY settles it either way, over everything else.
  assert.deepEqual(storageMedium('/home/someone/manager', { STM_STORAGE_IN_MEMORY: 'on' }, null), { inMemory: true, signal: 'environment' });
  assert.deepEqual(storageMedium('/tmp/manager', { STM_STORAGE_IN_MEMORY: '0', K_SERVICE: 'my-app' }, 'tmpfs /tmp tmpfs rw 0 0'), { inMemory: false, signal: 'environment' });
  assert.equal(storageMedium('/tmp/manager', { STM_STORAGE_IN_MEMORY: 'maybe' }, 'tmpfs /tmp tmpfs rw 0 0').signal, 'memoryFilesystem');
});

test('a machine is only vouched for when it is the reader’s own', () => {
  // A filesystem that is thrown away with the machine, wherever it is.
  assert.equal(storageAssurance('linux', { durable: false, filesystem: 'overlay' }), 'temporary');
  assert.equal(storageAssurance('hosted', { durable: false, filesystem: 'tmpfs' }), 'temporary');

  // An installation on somebody's own computer, on a filesystem that is
  // plainly a disk. The only case worth staying quiet about.
  assert.equal(storageAssurance('windows', { durable: true, filesystem: null }), 'durable');
  assert.equal(storageAssurance('linux', { durable: true, filesystem: 'ext4' }), 'durable');
  assert.equal(storageAssurance('termux', { durable: true, filesystem: 'f2fs' }), 'durable');

  /*
   * A container or a hosted workspace, on a volume that looks entirely real.
   *
   * This is the case the filesystem answer gets wrong: the mount says ext4
   * and the machine is still rebuilt from a checkout the next time somebody
   * opens it. No hosting platform is recognised by name here, so there is
   * nothing to check it against and the honest answer is that it is unknown.
   */
  assert.equal(storageAssurance('hosted', { durable: true, filesystem: 'ext4' }), 'unverified');
  assert.equal(storageAssurance('docker', { durable: true, filesystem: 'ext4' }), 'unverified');
  assert.equal(storageAssurance('unknown', { durable: true, filesystem: null }), 'unverified');
});

/*
 * SillyTavern is twenty thousand small files. On a data directory that is an
 * object store drawn as a folder, each one Node opens as it starts is a round
 * trip, and starting took minutes. The runtime goes on the machine's own disk
 * there, and nowhere else.
 */
test('SillyTavern is kept off a data directory on network storage', () => {
  const objectStore = 'overlay / overlay rw 0 0\nbucket /mnt/workspace fuse.remotefs rw,nosuid,nodev 0 0';
  assert.equal(onNetworkStorage('/mnt/workspace/sillytavern-manager', objectStore), true);
  assert.equal(runtimeRoot('/mnt/workspace/sillytavern-manager', {}, objectStore), join(tmpdir(), 'sillytavern-manager-runtime'));
  assert.equal(onNetworkStorage('/srv/manager', 'server:/export /srv nfs4 rw 0 0'), true);
  assert.equal(onNetworkStorage('/srv/manager', '//server/share /srv cifs rw 0 0'), true);

  // A local disk, a rootless container's overlay and a machine with no mount
  // table keep the runtime beside the profiles, as they always have.
  assert.equal(runtimeRoot('/data/sillytavern-manager', {}, '/dev/sda1 /data ext4 rw 0 0'), join('/data/sillytavern-manager', 'profiles', 'runtime'));
  assert.equal(onNetworkStorage('/home/someone/manager', 'fuse-overlayfs / fuse.fuse-overlayfs rw 0 0'), false);
  assert.equal(onNetworkStorage('C:/Users/someone/AppData/Local/SillyTavernManager', null), false);
  // The network share is somewhere else; the data directory is not on it.
  assert.equal(onNetworkStorage('/data/manager', '/dev/sda1 / ext4 rw 0 0\nserver:/export /mnt/share nfs rw 0 0'), false);

  // The profiles' data follows the same rule, with its own override.
  assert.equal(profileDataRoot('/mnt/workspace/sillytavern-manager', {}, objectStore), join(tmpdir(), 'sillytavern-manager-profiles'));
  assert.equal(profileDataRoot('/data/sillytavern-manager', {}, '/dev/sda1 /data ext4 rw 0 0'), join('/data/sillytavern-manager', 'profiles', '.profile-data'));
  assert.equal(profileDataRoot('/data/manager', { STM_PROFILE_DATA_DIR: '/srv/profiles' }, null), resolve('/srv/profiles'));

  // A temporary directory kept in memory would hold the whole profile in RAM.
  const memoryTmp = `${objectStore}\ntmpfs /tmp tmpfs rw 0 0`;
  assert.equal(profileDataRoot('/mnt/workspace/sillytavern-manager', {}, memoryTmp, '/tmp'), join('/mnt/workspace/sillytavern-manager', 'profiles', '.profile-data'));
  assert.equal(profileDataRoot('/mnt/workspace/sillytavern-manager', {}, `${objectStore}\n/dev/sda1 /tmp ext4 rw 0 0`, '/tmp'), join('/tmp', 'sillytavern-manager-profiles'));

  // STM_RUNTIME_DIR names the place outright, either way.
  assert.equal(runtimeRoot('/mnt/workspace/sillytavern-manager', { STM_RUNTIME_DIR: '/srv/runtime' }, objectStore), resolve('/srv/runtime'));
  assert.equal(runtimeRoot('/data/manager', { STM_RUNTIME_DIR: '/srv/runtime' }, null), resolve('/srv/runtime'));

  // A data directory given as a POSIX path stays one only where paths are
  // POSIX; on Windows it resolves onto a drive no mount table names.
  if (process.platform !== 'win32') {
    const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: '/mnt/workspace/sillytavern-manager' }, mountTable: objectStore });
    assert.equal(paths.runtime, join(tmpdir(), 'sillytavern-manager-runtime'));
  }
  assert.equal(getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: '/data/manager' }, mountTable: null }).runtime, join(resolve('/data/manager'), 'profiles', 'runtime'));
});

test('a tree is removed whole, a few files at a time', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-remove-'));
  for (let index = 0; index < 30; index += 1) {
    await mkdir(join(root, 'tree', `folder-${index % 4}`, 'deeper'), { recursive: true });
    await writeFile(join(root, 'tree', `folder-${index % 4}`, 'deeper', `file-${index}.txt`), 'x', 'utf8');
  }
  await removeTreeGently(join(root, 'tree'));
  assert.deepEqual(await readdir(root), []);
  // Nothing there is nothing to do.
  await removeTreeGently(join(root, 'tree'));
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

test('a pack with padding after the end of the archive still unpacks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-archive-'));
  await mkdir(join(root, 'tree', 'nested'), { recursive: true });
  await writeFile(join(root, 'tree', 'nested', 'chat.jsonl'), 'a chat', 'utf8');
  const packed = join(root, 'pack.tar.gz');
  await packTree(join(root, 'tree'), packed, 'gz');
  // tar stops reading at the end marker; whatever follows it is never read,
  // and a writer still pushing it in meets a closed pipe.
  const padded = join(root, 'padded.tar.gz');
  await writeFile(padded, gzipSync(Buffer.concat([gunzipSync(await readFile(packed)), Buffer.alloc(9 * 1024 * 1024)])));
  await mkdir(join(root, 'out'));
  await unpackTree(padded, 'gz', join(root, 'out'));
  assert.equal(await readFile(join(root, 'out', 'nested', 'chat.jsonl'), 'utf8'), 'a chat');
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

test('profiles already in the vault come back to the temporary directory even when it is in memory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-vault-root-'));
  try {
    const table = `remote ${root.replace(/\\/gu, '/')} fuse.remotefs rw 0 0\ntmpfs /tmp tmpfs rw 0 0`;
    assert.equal(profileDataRoot(root, {}, table, '/tmp'), join(root, 'profiles', '.profile-data'));
    await mkdir(join(root, 'profiles', '.profile-store'), { recursive: true });
    await writeFile(join(root, 'profiles', '.profile-store', 'head.json'), '{}', 'utf8');
    // The packs are the only copy now; the data directory has no tree to fall back on.
    assert.equal(profileDataRoot(root, {}, table, '/tmp'), join('/tmp', 'sillytavern-manager-profiles'));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a data directory worked on from local disk before stays that way when the mount table misses its network mount', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-sticky-'));
  try {
    // The network mount is not attached yet: the table shows only the local disk under it.
    const early = 'overlay / overlay rw 0 0';
    assert.equal(runtimeRoot(root, {}, early), join(root, 'profiles', 'runtime'));
    assert.equal(profileDataRoot(root, {}, early), join(root, 'profiles', '.profile-data'));

    await mkdir(join(root, 'profiles', '.runtime-pack'), { recursive: true });
    await writeFile(join(root, 'profiles', '.runtime-pack', 'runtime-pack.json'), '{}', 'utf8');
    assert.equal(runtimeRoot(root, {}, early), join(tmpdir(), 'sillytavern-manager-runtime'), 'SillyTavern is put back from its pack, not fetched again into the data directory');
    assert.equal(profileDataRoot(root, {}, early), join(root, 'profiles', '.profile-data'), 'a runtime pack alone says nothing about the profiles');

    await mkdir(join(root, 'profiles', '.profile-store'), { recursive: true });
    await writeFile(join(root, 'profiles', '.profile-store', 'head.json'), '{}', 'utf8');
    assert.equal(profileDataRoot(root, {}, early, '/tmp'), join('/tmp', 'sillytavern-manager-profiles'), 'the profiles come back from the vault, not from an empty tree');

    // The overrides still win.
    assert.equal(runtimeRoot(root, { STM_RUNTIME_DIR: '/srv/runtime' }, early), resolve('/srv/runtime'));
    assert.equal(profileDataRoot(root, { STM_PROFILE_DATA_DIR: '/srv/profiles' }, early), resolve('/srv/profiles'));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a data directory reached through a link is on whatever the link points at', { skip: process.platform === 'win32' ? 'no mount table on Windows' : false }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-link-'));
  try {
    const { realpath, symlink } = await import('node:fs/promises');
    const mounted = await realpath(await mkdtemp(join(root, 'remote-')));
    // The host's workspace is a link to the network mount, not the mount itself.
    const workspace = join(root, 'workspace');
    await symlink(mounted, workspace);
    const table = `/dev/vda1 / ext4 rw 0 0\nbucket ${mounted} fuse.remotefs rw 0 0`;
    const dataRoot = join(workspace, 'sillytavern-manager');
    assert.equal(onNetworkStorage(dataRoot, table), true, 'the part that does not exist yet is kept as written');
    await mkdir(dataRoot, { recursive: true });
    assert.equal(onNetworkStorage(dataRoot, table), true);
    assert.equal(runtimeRoot(dataRoot, {}, table), join(tmpdir(), 'sillytavern-manager-runtime'));
    assert.deepEqual(storageDurability(dataRoot, table), { durable: true, filesystem: 'fuse.remotefs' });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
