import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { getPlatformPaths } from '../../platform/src/index.js';
import type { Profile } from '../../contracts/src/index.js';
import { BackupError, BackupStore, isJunk, verifyArchive, ZipWriter, type ArchiveStream } from '../src/index.js';

async function createMultiUserFixture(label = 'multi') {
  const root = await mkdtemp(join(tmpdir(), `stm-complete-${label}-`));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  const configPath = join(runtimePath, 'config.yaml');
  await mkdir(join(dataPath, 'default-user', 'chats', 'Ann'), { recursive: true });
  await mkdir(join(dataPath, 'default-user', 'characters'), { recursive: true });
  await mkdir(join(dataPath, 'default-user', 'worlds'), { recursive: true });
  await mkdir(join(dataPath, 'default-user', 'backgrounds'), { recursive: true });
  await mkdir(join(dataPath, 'default-user', 'extensions', 'CoreExt'), { recursive: true });
  await writeFile(join(dataPath, 'default-user', 'settings.json'), '{"user":"default"}', 'utf8');
  await writeFile(join(dataPath, 'default-user', 'chats', 'Ann', '1.jsonl'), '{"msg":"hi"}\n', 'utf8');
  await writeFile(join(dataPath, 'default-user', 'characters', 'Ann.png'), 'png-bytes', 'utf8');
  await writeFile(join(dataPath, 'default-user', 'worlds', 'lore.json'), '{}', 'utf8');
  await writeFile(join(dataPath, 'default-user', 'backgrounds', 'sky.jpg'), 'jpg', 'utf8');
  await writeFile(join(dataPath, 'default-user', 'extensions', 'CoreExt', 'manifest.json'), '{}', 'utf8');

  await mkdir(join(dataPath, 'alice', 'chats', 'Cat'), { recursive: true });
  await mkdir(join(dataPath, 'alice', 'extensions', 'AliceExt', '.git'), { recursive: true });
  await mkdir(join(dataPath, 'alice', 'thumbnails'), { recursive: true });
  await writeFile(join(dataPath, 'alice', 'settings.json'), '{"user":"alice"}', 'utf8');
  await writeFile(join(dataPath, 'alice', 'chats', 'Cat', '1.jsonl'), '{"msg":"meow"}\n', 'utf8');
  await writeFile(join(dataPath, 'alice', 'extensions', 'AliceExt', 'manifest.json'), '{}', 'utf8');
  await writeFile(join(dataPath, 'alice', 'extensions', 'AliceExt', '.git', 'HEAD'), 'ref: main', 'utf8');
  await writeFile(join(dataPath, 'alice', 'thumbnails', 't.png'), 'thumb', 'utf8');

  await mkdir(join(dataPath, '_storage'), { recursive: true });
  await writeFile(join(dataPath, '_storage', 'users.json'), '{"alice":{}}', 'utf8');

  // Runtime scratch that must never be collected.
  await mkdir(join(dataPath, '_cache'), { recursive: true });
  await mkdir(join(dataPath, '_uploads'), { recursive: true });
  await mkdir(join(dataPath, '_webpack'), { recursive: true });
  await mkdir(join(dataPath, '.hidden'), { recursive: true });
  await writeFile(join(dataPath, '_cache', 'c.bin'), 'cache', 'utf8');
  await writeFile(join(dataPath, '_uploads', 'u.bin'), 'upload', 'utf8');
  await writeFile(join(dataPath, '_webpack', 'w.js'), 'bundle', 'utf8');
  await writeFile(join(dataPath, '.hidden', 'dot.txt'), 'hidden', 'utf8');
  await writeFile(join(dataPath, 'cookie-secret.txt'), 'secret-cookie', 'utf8');
  await writeFile(join(dataPath, 'stray.txt'), 'not-a-user-dir', 'utf8');
  await writeFile(configPath, 'listen: false\n', 'utf8');

  const profile: Profile = {
    id: `profile-${label}`, name: 'Default', installationId: 'installation-1', runtimePath,
    configPath, dataPath, layout: 'data', active: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString(),
  };
  return { root, paths, profile, store: new BackupStore({ paths, logger: () => undefined }) };
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

function tailOf(archive: Buffer): Buffer {
  const eocd = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  return archive.subarray(archive.readUInt32LE(eocd + 16));
}

async function uploadStream(stream: ArchiveStream, archive: Buffer, chunkSize = 4096): Promise<void> {
  let index = 0;
  for (let offset = 0; offset < archive.length; offset += chunkSize) {
    const result = await stream.push(index, archive.subarray(offset, offset + chunkSize));
    index += 1;
    if (result.done) break;
  }
}

test('collects sibling users and _storage only when other users exist, never runtime scratch', async () => {
  const fixture = await createMultiUserFixture('collect');
  const inv = await fixture.store.inventory(fixture.profile);
  assert.deepEqual(inv.missing, []);
  const names = inv.sources.map((source) => source.name).sort();
  assert.deepEqual(names, [
    '_users/_storage/users.json',
    '_users/alice/chats/Cat/1.jsonl',
    '_users/alice/extensions/AliceExt/.git/HEAD',
    '_users/alice/extensions/AliceExt/manifest.json',
    '_users/alice/settings.json',
    '_users/alice/thumbnails/t.png',
    'backgrounds/sky.jpg',
    'characters/Ann.png',
    'chats/Ann/1.jsonl',
    'config.yaml',
    'extensions/CoreExt/manifest.json',
    'settings.json',
    'worlds/lore.json',
  ]);
  assert.deepEqual((await fixture.store.sources(fixture.profile)).map((s) => s.name).sort(), names);

  // Removing the only other user means _storage is no longer collected either.
  await rm(join(fixture.profile.dataPath, 'alice'), { recursive: true, force: true });
  const singleNames = (await fixture.store.inventory(fixture.profile)).sources.map((s) => s.name);
  assert.ok(!singleNames.some((name) => name.startsWith('_users/')));

  // A public layout never scans sibling folders as _users/.
  const pubProfile: Profile = { ...fixture.profile, layout: 'public', dataPath: join(fixture.profile.dataPath, 'default-user') };
  const pubNames = (await fixture.store.inventory(pubProfile)).sources.map((s) => s.name);
  assert.ok(!pubNames.some((name) => name.startsWith('_users/')));
});

test('pathOf and archive validation resolve valid _users paths and reject unsafe handles', async () => {
  const fixture = await createMultiUserFixture('pathof');
  assert.equal(await fixture.store.pathOf(fixture.profile, 'chats/Ann/1.jsonl'), resolve(fixture.profile.dataPath, 'default-user', 'chats', 'Ann', '1.jsonl'));
  assert.equal(await fixture.store.pathOf(fixture.profile, '_users/alice/chats/Cat/1.jsonl'), resolve(fixture.profile.dataPath, 'alice', 'chats', 'Cat', '1.jsonl'));
  assert.equal(await fixture.store.pathOf(fixture.profile, '_users/_storage/users.json'), resolve(fixture.profile.dataPath, '_storage', 'users.json'));
  assert.equal(await fixture.store.pathOf(fixture.profile, 'config.yaml'), resolve(fixture.profile.configPath));

  const badNames = [
    '_users/',
    '_users//a.json',
    '_users/alice',
    '_users/alice/',
    '_users/alice/.',
    '_users/..',
    '_users/../escape.txt',
    '_users/./a.json',
    '_users/.hidden/a.json',
    '_users/_cache/a.json',
    '_users/_uploads/a.json',
    '_users/_webpack/a.json',
    '_users/_other/a.json',
    '_users/alice/../../escape.txt',
  ];
  for (const bad of badNames) {
    await assert.rejects(
      () => fixture.store.pathOf(fixture.profile, bad),
      (error: unknown) => error instanceof BackupError && error.code === 'unsafe_archive',
      `pathOf must reject ${bad}`,
    );
    // Read as a file called `_users`, which lands inside default-user and harms nothing.
    if (bad === '_users/') continue;
    await assert.rejects(
      () => fixture.store.restoreFiles(fixture.profile, {
        mode: 'merge',
        files: [{ name: 'settings.json', sizeBytes: 2 }, { name: bad, sizeBytes: 2 }],
        open: async function* () { yield Buffer.from('{}'); },
      }),
      (error: unknown) => error instanceof BackupError && error.code === 'unsafe_archive',
      `restoreFiles must reject ${bad}`,
    );
  }
});

test('isJunk applies inside each user handle and never treats _storage as junk', () => {
  assert.equal(isJunk('thumbnails/a.png'), true);
  assert.equal(isJunk('_users/alice/thumbnails/a.png'), true);
  assert.equal(isJunk('_users/alice/backups/old.json'), true);
  assert.equal(isJunk('_users/alice/extensions/Ext/.git/HEAD'), true);
  assert.equal(isJunk('_users/alice/chats/Cat/1.jsonl'), false);
  assert.equal(isJunk('_users/_storage/backups/users.json'), false);
  assert.equal(isJunk('_users/_storage/users.json'), false);
});

test('replace restores other users, removes their obsolete files, and leaves unlisted users untouched across restore, restoreStream, and restoreFiles', async () => {
  const source = await createMultiUserFixture('restore-src');
  const manifest = await source.store.create(source.profile);
  const archivePath = (await source.store.getArchivePath(manifest.id))!;
  const archiveBuffer = await readFile(archivePath);

  const setupTarget = async (tag: string) => {
    const target = await createMultiUserFixture(`restore-dst-${tag}`);
    // Extra files in default-user, alice, and _storage that should be removed on replace.
    await writeFile(join(target.profile.dataPath, 'default-user', 'chats', 'Ann', 'old.jsonl'), 'old-default', 'utf8');
    await mkdir(join(target.profile.dataPath, 'alice', 'extensions', 'OldAliceExt'), { recursive: true });
    await writeFile(join(target.profile.dataPath, 'alice', 'extensions', 'OldAliceExt', 'manifest.json'), '{}', 'utf8');
    await writeFile(join(target.profile.dataPath, 'alice', 'chats', 'Cat', 'stale.jsonl'), 'old-alice', 'utf8');
    await writeFile(join(target.profile.dataPath, '_storage', 'stale.json'), 'old-storage', 'utf8');
    // Another user NOT in the backup: must stay untouched on replace.
    await mkdir(join(target.profile.dataPath, 'bob', 'chats'), { recursive: true });
    await writeFile(join(target.profile.dataPath, 'bob', 'chats', 'keep.jsonl'), 'bob-stays', 'utf8');
    // Modify alice's settings so we verify overwrite.
    await writeFile(join(target.profile.dataPath, 'alice', 'settings.json'), '{"user":"stale"}', 'utf8');
    return target;
  };

  // Check estimate and losses before restoring.
  const inspectTarget = await setupTarget('inspect');
  const estReplace = await inspectTarget.store.estimate(inspectTarget.profile, { archivePath }, 'replace');
  const estMerge = await inspectTarget.store.estimate(inspectTarget.profile, { archivePath }, 'merge');
  // alice's thumbnails/t.png (5 bytes) + .git/HEAD (9 bytes) = 2 junk files, 14 bytes.
  assert.equal(estReplace.junkFiles, 2);
  assert.equal(estReplace.junkBytes, 14);
  assert.ok(estReplace.freedBytes > estMerge.freedBytes);
  // bob's file must NOT be included in freedBytes or losses.
  const losses = await inspectTarget.store.losses(inspectTarget.profile, { archivePath });
  assert.equal(losses.files, 4); // default old.jsonl + alice stale.jsonl + alice OldAliceExt/manifest.json + _storage/stale.json
  assert.deepEqual(losses.extensions, ['OldAliceExt']);

  // 1) restore (from ZIP on disk, with trim: true)
  const dstZip = await setupTarget('zip');
  await dstZip.store.restore(dstZip.profile, archivePath, { mode: 'replace', trim: true });
  // 2) restoreStream (with trim: true)
  const dstStream = await setupTarget('stream');
  const stream = await dstStream.store.openStream(tailOf(archiveBuffer), archiveBuffer.length, 'data');
  assert.deepEqual(stream.preview.junk, { files: 2, bytes: 14 });
  const streaming = dstStream.store.restoreStream(dstStream.profile, stream, { mode: 'replace', trim: true });
  await stream.whenReady(5000);
  await uploadStream(stream, archiveBuffer);
  await streaming;
  // 3) restoreFiles (with trim: true)
  const dstFiles = await setupTarget('files');
  const sources = await source.store.sources(source.profile);
  const filePayloads = new Map<string, Buffer>();
  for (const item of sources) filePayloads.set(item.name, await readFile(item.path));
  await dstFiles.store.restoreFiles(dstFiles.profile, {
    mode: 'replace',
    trim: true,
    files: [...filePayloads.entries()].map(([name, body]) => ({ name, sizeBytes: body.length })),
    open: async function* (file) { yield filePayloads.get(file.name)!; },
  });

  for (const dst of [dstZip, dstStream, dstFiles]) {
    const dp = dst.profile.dataPath;
    assert.equal(await readFile(join(dp, 'alice', 'settings.json'), 'utf8'), '{"user":"alice"}');
    assert.equal(await readFile(join(dp, 'alice', 'chats', 'Cat', '1.jsonl'), 'utf8'), '{"msg":"meow"}\n');
    assert.equal(await readFile(join(dp, '_storage', 'users.json'), 'utf8'), '{"alice":{}}');
    // Obsolete files and empty folders in backed-up users are gone.
    assert.equal(await exists(join(dp, 'default-user', 'chats', 'Ann', 'old.jsonl')), false);
    assert.equal(await exists(join(dp, 'alice', 'chats', 'Cat', 'stale.jsonl')), false);
    assert.equal(await exists(join(dp, 'alice', 'extensions', 'OldAliceExt')), false);
    assert.equal(await exists(join(dp, '_storage', 'stale.json')), false);
    // Trimmed junk inside alice was left out.
    assert.equal(await exists(join(dp, 'alice', 'thumbnails', 't.png')), false);
    assert.equal(await exists(join(dp, 'alice', 'extensions', 'AliceExt', '.git', 'HEAD')), false);
    // Unlisted user bob and runtime scratch survived untouched.
    assert.equal(await readFile(join(dp, 'bob', 'chats', 'keep.jsonl'), 'utf8'), 'bob-stays');
    assert.equal(await readFile(join(dp, '_cache', 'c.bin'), 'utf8'), 'cache');
    assert.equal(await readFile(join(dp, 'cookie-secret.txt'), 'utf8'), 'secret-cookie');
  }
});

test('fingerprint includes other users, changes on same-size edit of older file, is order-independent, and ignores symlinks without throwing', async () => {
  const fixture = await createMultiUserFixture('fp');
  const olderPath = join(fixture.profile.dataPath, 'default-user', 'settings.json');
  const newerPath = join(fixture.profile.dataPath, 'default-user', 'chats', 'Ann', '1.jsonl');
  await utimes(olderPath, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
  await utimes(newerPath, new Date(1_700_000_900_000), new Date(1_700_000_900_000));

  const fp1 = await fixture.store.fingerprint(fixture.profile);

  // Edit the older file keeping the exact same byte length and an mtime still older than newerPath.
  await writeFile(olderPath, '{"user":"changed"}'.slice(0, '{"user":"default"}'.length), 'utf8');
  await utimes(olderPath, new Date(1_700_000_100_000), new Date(1_700_000_100_000));
  const fp2 = await fixture.store.fingerprint(fixture.profile);
  assert.notEqual(fp2, fp1, 'same-size older-file edit must change fingerprint');

  // Editing another user changes fingerprint.
  const aliceChat = join(fixture.profile.dataPath, 'alice', 'chats', 'Cat', '1.jsonl');
  await writeFile(aliceChat, '{"msg":"purr"}\n', 'utf8');
  const fp3 = await fixture.store.fingerprint(fixture.profile);
  assert.notEqual(fp3, fp2, 'other-user edit must change fingerprint');

  // Editing runtime scratch does NOT change fingerprint.
  await writeFile(join(fixture.profile.dataPath, '_cache', 'c.bin'), 'changed-cache', 'utf8');
  await writeFile(join(fixture.profile.dataPath, 'cookie-secret.txt'), 'changed-cookie', 'utf8');
  assert.equal(await fixture.store.fingerprint(fixture.profile), fp3);

  // A symlink inside the profile does not make fingerprint throw.
  const linkTarget = join(fixture.root, 'outside-dir');
  await mkdir(linkTarget, { recursive: true });
  await symlink(linkTarget, join(fixture.profile.dataPath, 'default-user', 'linked-dir'), 'junction');
  const fp4 = await fixture.store.fingerprint(fixture.profile);
  assert.equal(typeof fp4, 'string');
  assert.notEqual(fp4, fp3);

  // Order independence: two profiles with the same files written in opposite order
  // and identical mtimes produce the exact same fingerprint.
  const buildOrdered = async (tag: string, order: readonly string[]) => {
    const dir = await mkdtemp(join(tmpdir(), `stm-fp-order-${tag}-`));
    const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: dir } });
    const runtimePath = join(dir, 'runtime');
    const dataPath = join(runtimePath, 'data');
    const configPath = join(runtimePath, 'config.yaml');
    await mkdir(join(dataPath, 'default-user', 'chats'), { recursive: true });
    await mkdir(join(dataPath, 'alice', 'chats'), { recursive: true });
    const stamp = new Date(1_700_000_500_000);
    for (const rel of order) {
      const full = rel === 'config.yaml' ? configPath : join(dataPath, rel);
      await writeFile(full, `body:${rel}`, 'utf8');
      await utimes(full, stamp, stamp);
    }
    const profile: Profile = {
      id: `p-${tag}`, name: 'Default', installationId: 'i1', runtimePath, configPath, dataPath,
      layout: 'data', active: true, createdAt: stamp.toISOString(), updatedAt: stamp.toISOString(), activatedAt: stamp.toISOString(),
    };
    return await new BackupStore({ paths, logger: () => undefined }).fingerprint(profile);
  };
  const files = ['default-user/chats/a.jsonl', 'default-user/chats/b.jsonl', 'alice/chats/c.jsonl', 'config.yaml'];
  assert.equal(await buildOrdered('fwd', files), await buildOrdered('rev', [...files].reverse()));
});

test('inventory reports symlinks as missing without failing, and create/createSafetyCopy behave honestly', async () => {
  const fixture = await createMultiUserFixture('symlink');
  const outside = join(fixture.root, 'outside');
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'secret.txt'), 'outside', 'utf8');

  // Junction inside default-user and junction as a sibling user directory.
  await symlink(outside, join(fixture.profile.dataPath, 'default-user', 'chats', 'linked'), 'junction');
  await symlink(outside, join(fixture.profile.dataPath, 'linked-user'), 'junction');

  const inv = await fixture.store.inventory(fixture.profile);
  assert.deepEqual([...inv.missing].sort(), ['_users/linked-user', 'chats/linked']);
  assert.ok(!inv.sources.some((s) => s.name.includes('linked')));

  // Regular backup succeeds, produces a valid ZIP, and records missing honestly in manifest.contents.
  const manifest = await fixture.store.create(fixture.profile);
  assert.ok(manifest.contents);
  assert.equal(manifest.contents.chats, 2);
  assert.equal(manifest.contents.characters, 1);
  assert.equal(manifest.contents.worlds, 1);
  assert.equal(manifest.contents.backgrounds, 1);
  assert.equal(manifest.contents.extensions, 2);
  assert.equal(manifest.contents.users, 2);
  assert.equal(manifest.contents.missing.count, 2);
  assert.deepEqual([...manifest.contents.missing.names].sort(), ['_users/linked-user', 'chats/linked']);

  // Persisted contents survive reopening the store.
  const reopened = new BackupStore({ paths: fixture.paths, logger: () => undefined });
  assert.deepEqual((await reopened.get(manifest.id))?.contents, manifest.contents);

  // A restore leaves links alone, so they do not stand in the way of the copy
  // that guards one; it is written afresh rather than reusing a short backup.
  const safety = await fixture.store.createSafetyCopy(fixture.profile, { kind: 'before-restore' });
  assert.notEqual(safety.id, manifest.id);
});

test('transient ENOENT during backup retries and succeeds; unreadable file mid-run goes to missing; safety copy rejects it', async () => {
  const fixture = await createMultiUserFixture('retry');
  const chatsDir = join(fixture.profile.dataPath, 'default-user', 'chats', 'Ann');
  for (let i = 2; i <= 5; i += 1) {
    await writeFile(join(chatsDir, `${i}.jsonl`), `{"i":${i}}\n`, 'utf8');
  }

  // Simulate SillyTavern atomic rename: temporarily remove 4.jsonl and put it back after 30ms.
  const renamedFile = join(chatsDir, '4.jsonl');
  // Simulate a file that becomes unreadable (replaced with a directory) before zipping reaches it.
  const blockedFile = join(chatsDir, '5.jsonl');
  let triggered = false;
  const manifest = await fixture.store.create(fixture.profile, {
    onProgress: ({ completed }) => {
      if (completed === 1 && !triggered) {
        triggered = true;
        rmSync(renamedFile, { force: true });
        setTimeout(() => { void writeFile(renamedFile, '{"i":4,"renamed":true}\n', 'utf8'); }, 30);
        rmSync(blockedFile, { force: true });
        mkdirSync(blockedFile);
      }
    },
  });

  const archivePath = (await fixture.store.getArchivePath(manifest.id))!;
  const preview = await fixture.store.preview(archivePath, 'data');
  assert.ok(preview.files.some((file) => file.name === 'chats/Ann/4.jsonl'), 'transient ENOENT file must be recovered after short retry');
  assert.ok(!preview.files.some((file) => file.name === 'chats/Ann/5.jsonl'));
  assert.equal(manifest.contents?.missing.count, 1);
  assert.deepEqual(manifest.contents?.missing.names, ['chats/Ann/5.jsonl']);

  // Restore the directory back to a file, then fail safety copy if a file turns unreadable mid-run.
  await rm(blockedFile, { recursive: true, force: true });
  await writeFile(blockedFile, '{"i":5}\n', 'utf8');
  const beforeArchives = (await readdir(fixture.paths.archives)).sort();
  let safetyTriggered = false;
  await assert.rejects(
    () => fixture.store.createSafetyCopy(fixture.profile, {
      kind: 'before-restore',
      onProgress: ({ completed }) => {
        if (completed === 1 && !safetyTriggered) {
          safetyTriggered = true;
          rmSync(blockedFile, { force: true });
          mkdirSync(blockedFile);
        }
      },
    }),
    (error: unknown) => error instanceof BackupError && error.code === 'incomplete_backup',
  );
  assert.deepEqual((await readdir(fixture.paths.archives)).sort(), beforeArchives, 'failed safety copy must not leave an archive behind');
});

test('mid-file read failure aborts the whole backup instead of leaving a corrupt entry', async () => {
  const fixture = await createMultiUserFixture('midfail');
  let sent = 0;
  const failingStream = new Readable({
    read() {
      if (sent < 2) {
        sent += 1;
        this.push(Buffer.alloc(64 * 1024, 0x41));
        return;
      }
      this.destroy(Object.assign(new Error('disk I/O failure'), { code: 'EIO' }));
    },
  });

  await assert.rejects(
    () => fixture.store.importFromEntries(fixture.profile, {
      entries: (async function* () {
        yield { name: 'settings.json', body: Readable.from([Buffer.from('{}')]), sizeBytes: 2 };
        yield { name: 'chats/Ann/broken.jsonl', body: failingStream, sizeBytes: 256 * 1024 };
      })(),
    }),
    /disk I\/O failure/u,
  );

  // No archive or temp file remains in the library.
  assert.deepEqual(await readdir(fixture.paths.archives), []);
  assert.deepEqual(await fixture.store.list(fixture.profile.id), []);
});

test('post-finish verification rejects mismatched or corrupt archives and importArchive records contents', async () => {
  const fixture = await createMultiUserFixture('verify');
  const zipPath = join(fixture.root, 'sample.zip');
  const writer = new ZipWriter(zipPath);
  await writer.addStream('settings.json', Readable.from([Buffer.from('{"ok":true}')]), 11);
  await writer.addStream('chats/Ann/1.jsonl', Readable.from([Buffer.from('{"a":1}\n')]), 8);
  const finished = await writer.finish();

  // Exact match passes.
  await verifyArchive(zipPath, finished.entries);

  // Wrong size, missing entry, or extra entry fails with backup_verify_failed.
  await assert.rejects(
    () => verifyArchive(zipPath, [{ name: 'settings.json', sizeBytes: 999 }, { name: 'chats/Ann/1.jsonl', sizeBytes: 8 }]),
    (error: unknown) => error instanceof BackupError && error.code === 'backup_verify_failed',
  );
  await assert.rejects(
    () => verifyArchive(zipPath, [{ name: 'settings.json', sizeBytes: 11 }]),
    (error: unknown) => error instanceof BackupError && error.code === 'backup_verify_failed',
  );
  await assert.rejects(
    () => verifyArchive(zipPath, [{ name: 'other.json', sizeBytes: 11 }, { name: 'chats/Ann/1.jsonl', sizeBytes: 8 }]),
    (error: unknown) => error instanceof BackupError && error.code === 'backup_verify_failed',
  );

  // Truncated/corrupt archive fails with backup_verify_failed.
  const corruptPath = join(fixture.root, 'corrupt.zip');
  await writeFile(corruptPath, (await readFile(zipPath)).subarray(0, 20));
  await assert.rejects(
    () => verifyArchive(corruptPath, finished.entries),
    (error: unknown) => error instanceof BackupError && error.code === 'backup_verify_failed',
  );

  // importArchive records contents without extra reads, even for wrapped archives.
  const wrappedPath = join(fixture.root, 'wrapped.zip');
  const wrappedWriter = new ZipWriter(wrappedPath);
  await wrappedWriter.addStream('data/default-user/settings.json', Readable.from([Buffer.from('{}')]), 2);
  await wrappedWriter.addStream('data/default-user/chats/Ann/1.jsonl', Readable.from([Buffer.from('{}')]), 2);
  await wrappedWriter.addStream('data/default-user/characters/Ann.png', Readable.from([Buffer.from('png')]), 3);
  await wrappedWriter.finish();
  const imported = await fixture.store.importArchive(fixture.profile, wrappedPath, 'wrapped.zip');
  assert.deepEqual(imported.manifest.contents, {
    chats: 1, characters: 1, worlds: 0, backgrounds: 0, extensions: 0, users: 1,
    missing: { count: 0, names: [] },
  });

  // An archive with an unsafe _users handle is rejected by preview, openStream, estimate, losses, and restore.
  const badZipPath = join(fixture.root, 'bad-user.zip');
  const badWriter = new ZipWriter(badZipPath);
  await badWriter.addStream('settings.json', Readable.from([Buffer.from('{}')]), 2);
  await badWriter.addStream('_users/_cache/pwn.txt', Readable.from([Buffer.from('x')]), 1);
  await badWriter.finish();
  const badBuffer = await readFile(badZipPath);
  await assert.rejects(() => fixture.store.preview(badZipPath, 'data'), (e: unknown) => e instanceof BackupError && e.code === 'unsafe_archive');
  await assert.rejects(() => fixture.store.openStream(tailOf(badBuffer), badBuffer.length, 'data'), (e: unknown) => e instanceof BackupError && e.code === 'unsafe_archive');
  await assert.rejects(() => fixture.store.estimate(fixture.profile, { archivePath: badZipPath }, 'replace'), (e: unknown) => e instanceof BackupError && e.code === 'unsafe_archive');
  await assert.rejects(() => fixture.store.losses(fixture.profile, { archivePath: badZipPath }), (e: unknown) => e instanceof BackupError && e.code === 'unsafe_archive');
  await assert.rejects(() => fixture.store.restore(fixture.profile, badZipPath, { mode: 'replace' }), (e: unknown) => e instanceof BackupError && e.code === 'unsafe_archive');
});

test('older persisted manifests without contents still load and work with createSafetyCopy', async () => {
  const fixture = await createMultiUserFixture('legacy-manifest');
  const created = await fixture.store.create(fixture.profile);
  const statePath = join(fixture.paths.state, 'backups.json');
  const raw = JSON.parse(await readFile(statePath, 'utf8')) as { schemaVersion: 1; backups: Array<Record<string, unknown>> };
  delete raw.backups[0]!.contents;
  await writeFile(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');

  const reopened = new BackupStore({ paths: fixture.paths, logger: () => undefined });
  const loaded = await reopened.get(created.id);
  assert.ok(loaded);
  assert.equal(loaded.contents, undefined);
  const reused = await reopened.createSafetyCopy(fixture.profile, { kind: 'before-restore' });
  assert.equal(reused.id, created.id);
});

test('POSIX unreadable file goes to missing without failing create', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const fixture = await createMultiUserFixture('chmod');
  const locked = join(fixture.profile.dataPath, 'default-user', 'chats', 'Ann', 'locked.jsonl');
  await writeFile(locked, '{"locked":true}\n', 'utf8');
  await chmod(locked, 0o000);
  try {
    const manifest = await fixture.store.create(fixture.profile);
    assert.equal(manifest.contents?.missing.count, 1);
    assert.deepEqual(manifest.contents?.missing.names, ['chats/Ann/locked.jsonl']);
  } finally {
    await chmod(locked, 0o600).catch(() => undefined);
  }
});

test('locale files define incomplete_backup and backup_verify_failed errors', async () => {
  const en = JSON.parse(await readFile(resolve('packages/ui/locales/en.json'), 'utf8')) as { errors: Record<string, string> };
  const vi = JSON.parse(await readFile(resolve('packages/ui/locales/vi.json'), 'utf8')) as { errors: Record<string, string> };
  for (const key of ['incomplete_backup', 'backup_verify_failed']) {
    assert.equal(typeof en.errors[key], 'string');
    assert.ok(en.errors[key]!.length > 0);
    assert.equal(typeof vi.errors[key], 'string');
    assert.ok(vi.errors[key]!.length > 0);
  }
});

test('a short scheduled backup does not push out the last whole one, and is tried again', async () => {
  const fixture = await createMultiUserFixture('retention');
  const chat = join(fixture.profile.dataPath, 'default-user', 'chats', 'Ann', '1.jsonl');
  const whole = await fixture.store.create(fixture.profile, { kind: 'scheduled' });
  const short = async () => {
    let done = false;
    const manifest = await fixture.store.create(fixture.profile, {
      kind: 'scheduled',
      onProgress: () => { if (!done) { done = true; rmSync(chat, { force: true, recursive: true }); mkdirSync(chat); } },
    });
    await rm(chat, { recursive: true, force: true });
    await writeFile(chat, 'back', 'utf8');
    return manifest;
  };
  const first = await short();
  assert.equal(first.contents?.missing.count, 1);
  assert.equal(first.fingerprint, undefined);
  const second = await short();
  assert.deepEqual((await fixture.store.list(fixture.profile.id)).map((item) => item.id).sort(), [whole.id, second.id].sort());
  const healed = await fixture.store.create(fixture.profile, { kind: 'scheduled' });
  assert.deepEqual((await fixture.store.list(fixture.profile.id)).map((item) => item.id), [healed.id]);
});

test('a ZIP of a whole SillyTavern with two users brings both back', async () => {
  const fixture = await createMultiUserFixture('whole');
  const zip = join(fixture.root, 'whole.zip');
  const writer = new ZipWriter(zip);
  for (const [name, text] of [['data/default-user/settings.json', 'new'], ['data/default-user/chats/Zed/1.jsonl', 'z'], ['data/bob/chats/Bo/1.jsonl', 'b'], ['data/_storage/k', 'acc'], ['config.yaml', 'listen: false'], ['public/index.html', 'x']] as const) {
    await writer.addStream(`SillyTavern/${name}`, Readable.from([Buffer.from(text)]));
  }
  await writer.finish();
  await fixture.store.restore(fixture.profile, zip, { mode: 'replace' });
  const at = (...parts: string[]) => readFile(join(fixture.profile.dataPath, ...parts), 'utf8');
  assert.equal(await at('default-user', 'chats', 'Zed', '1.jsonl'), 'z');
  assert.equal(await at('bob', 'chats', 'Bo', '1.jsonl'), 'b');
  assert.equal(await at('_storage', 'k'), 'acc');
  assert.equal(await at('alice', 'settings.json'), '{"user":"alice"}', 'a user the ZIP does not hold is left alone');
  assert.equal(await readFile(fixture.profile.configPath, 'utf8'), 'listen: false');
});
