import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformPaths } from '../../platform/src/index.js';
import type { Profile } from '../../contracts/src/index.js';
import { BackupError, BackupStore } from '../src/index.js';

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), 'stm-backup-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  const configPath = join(runtimePath, 'config.yaml');
  await mkdir(join(dataPath, 'chats'), { recursive: true });
  await mkdir(join(dataPath, 'node_modules'), { recursive: true });
  await writeFile(join(dataPath, 'chats', 'こんにちは.json'), '{"message":"keep"}', 'utf8');
  await writeFile(join(dataPath, 'node_modules', 'ignored.txt'), 'ignore', 'utf8');
  await writeFile(configPath, 'listen: false\n', 'utf8');
  await writeFile(join(dataPath, 'secrets.json'), '{"api_key":"secret"}', 'utf8');
  const profile: Profile = {
    id: 'profile-1', name: 'Default', installationId: 'installation-1', runtimePath,
    configPath, dataPath, layout: 'data', active: true, createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString(),
  };
  return { root, paths, profile };
}

test('a backup carries the whole user directory, config included', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const manifest = await store.create(fixture.profile);
  assert.equal(manifest.fileCount, 4);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);
  const preview = await store.preview(archive, fixture.profile.layout);
  // Nothing is held back - not credentials, not a dependency tree an
  // extension brought with it.
  assert.deepEqual(preview.files.map((file) => file.name).sort(), ['chats/こんにちは.json', 'config.yaml', 'node_modules/ignored.txt', 'secrets.json']);
  assert.equal(preview.warnings.length, 0);
});

test('an archive that looks nothing like a profile says so in a translatable way', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-backup-odd-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  await mkdir(join(dataPath, 'holiday-photos'), { recursive: true });
  await writeFile(join(dataPath, 'holiday-photos', 'beach.txt'), 'not a chat', 'utf8');
  await writeFile(join(runtimePath, 'config.yaml'), 'listen: false\n', 'utf8');
  const profile: Profile = {
    id: 'profile-1', name: 'Default', installationId: 'installation-1', runtimePath,
    configPath: join(runtimePath, 'config.yaml'), dataPath, layout: 'data', active: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString(),
  };
  const store = new BackupStore({ paths });
  const manifest = await store.create(profile);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);
  const preview = await store.preview(archive, profile.layout);
  // The warning is a code the panel looks up, not a sentence in one language:
  // it is read at the one moment that cannot be undone, and the reader may not
  // have English.
  assert.equal(preview.warnings.length, 1);
  assert.equal(preview.warnings[0]?.code, 'backup.unknownArchive');
  assert.ok((preview.warnings[0]?.message ?? '').length > 0, 'and still says something without a catalogue');
});

test('a replace restores every file the archive holds, credentials included', async () => {
  const fixture = await createFixture();
  const sourceStore = new BackupStore({ paths: fixture.paths });
  const manifest = await sourceStore.create(fixture.profile);
  const archive = await sourceStore.getArchivePath(manifest.id);
  assert.ok(archive);
  const targetRoot = join(fixture.root, 'target-runtime');
  const targetData = join(targetRoot, 'data');
  const targetConfig = join(targetRoot, 'config.yaml');
  await mkdir(targetData, { recursive: true });
  await writeFile(join(targetData, 'old.txt'), 'old', 'utf8');
  const target: Profile = { ...fixture.profile, runtimePath: targetRoot, dataPath: targetData, configPath: targetConfig };
  await sourceStore.restore(target, archive, { mode: 'replace' });
  const targetUserData = join(targetData, 'default-user');
  assert.equal(await readFile(join(targetUserData, 'chats', 'こんにちは.json'), 'utf8'), '{"message":"keep"}');
  await assert.rejects(() => readFile(join(targetUserData, 'old.txt'), 'utf8'));
  assert.equal(await readFile(join(targetUserData, 'secrets.json'), 'utf8'), '{"api_key":"secret"}');
});

test('rejects zip-slip paths before extraction', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const archive = join(fixture.root, 'unsafe.zip');
  await writeStoredZip(archive, '../escape.txt', 'bad');
  await assert.rejects(() => store.preview(archive), (error: unknown) => error instanceof BackupError && error.code === 'unsafe_archive');
});

test('modern user-root restore preserves config when the SillyTavern archive omits it', async () => {
  const fixture = await createFixture();
  const sourceProfile: Profile = { ...fixture.profile, configPath: join(fixture.root, 'missing-config.yaml') };
  const sourceStore = new BackupStore({ paths: fixture.paths });
  const manifest = await sourceStore.create(sourceProfile);
  const archive = await sourceStore.getArchivePath(manifest.id);
  assert.ok(archive);
  const targetRoot = join(fixture.root, 'modern-target');
  const targetData = join(targetRoot, 'data');
  const targetConfig = join(targetRoot, 'config.yaml');
  await mkdir(join(targetData, 'default-user'), { recursive: true });
  await writeFile(targetConfig, 'listen: true\n', 'utf8');
  const target: Profile = { ...fixture.profile, runtimePath: targetRoot, dataPath: targetData, configPath: targetConfig };
  await sourceStore.restore(target, archive, { mode: 'replace' });
  assert.equal(await readFile(join(targetData, 'default-user', 'chats', 'こんにちは.json'), 'utf8'), '{"message":"keep"}');
  assert.equal(await readFile(targetConfig, 'utf8'), 'listen: true\n');
});

test('merge restore keeps untouched files and applies archive entries without a second byte copy', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const manifest = await store.create(fixture.profile);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);
  const targetRoot = join(fixture.root, 'merge-target');
  const targetData = join(targetRoot, 'data');
  const targetUserData = join(targetData, 'default-user');
  await mkdir(join(targetUserData, 'chats'), { recursive: true });
  await writeFile(join(targetUserData, 'chats', 'keep-me.json'), '{"message":"mine"}', 'utf8');
  await writeFile(join(targetUserData, 'chats', 'こんにちは.json'), '{"message":"stale"}', 'utf8');
  const target: Profile = { ...fixture.profile, runtimePath: targetRoot, dataPath: targetData, configPath: join(targetRoot, 'config.yaml') };
  await store.restore(target, archive, { mode: 'merge' });
  assert.equal(await readFile(join(targetUserData, 'chats', 'keep-me.json'), 'utf8'), '{"message":"mine"}');
  assert.equal(await readFile(join(targetUserData, 'chats', 'こんにちは.json'), 'utf8'), '{"message":"keep"}');
  await store.settle();
});

test('restores every entry of a large archive exactly once under parallel extraction', async () => {
  const fixture = await createFixture();
  const chats = join(fixture.profile.dataPath, 'chats');
  const expected = new Map<string, string>();
  for (let index = 0; index < 400; index += 1) {
    const name = `chat-${index}-Ω.jsonl`;
    const body = `{"index":${index},"filler":"${'x'.repeat(index * 7)}"}`;
    expected.set(name, body);
    await writeFile(join(chats, name), body, 'utf8');
  }
  const store = new BackupStore({ paths: fixture.paths });
  const manifest = await store.create(fixture.profile);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);
  const targetRoot = join(fixture.root, 'parallel-target');
  const targetData = join(targetRoot, 'data');
  const target: Profile = { ...fixture.profile, runtimePath: targetRoot, dataPath: targetData, configPath: join(targetRoot, 'config.yaml') };
  await store.restore(target, archive, { mode: 'replace' });
  const restoredChats = join(targetData, 'default-user', 'chats');
  for (const [name, body] of expected) assert.equal(await readFile(join(restoredChats, name), 'utf8'), body);

  // A second restore exercises the clear-and-replace path, and neither run may
  // leave staging or trash behind where SillyTavern would read it as user data.
  await store.restore(target, archive, { mode: 'replace' });
  for (const [name, body] of expected) assert.equal(await readFile(join(restoredChats, name), 'utf8'), body);
  await store.settle();
  assert.deepEqual((await readdir(targetData)).sort(), ['default-user']);
  assert.ok(!(await readdir(join(targetData, 'default-user'))).some((name) => name.startsWith('.stm-')));
});

test('replace writes in place and drops the files the backup does not hold', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const manifest = await store.create(fixture.profile);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);

  const targetRoot = join(fixture.root, 'replace-target');
  const targetData = join(targetRoot, 'data');
  const targetUserData = join(targetData, 'default-user');
  await mkdir(join(targetUserData, 'chats'), { recursive: true });
  await mkdir(join(targetUserData, 'thumbnails'), { recursive: true });
  await writeFile(join(targetUserData, 'chats', 'こんにちは.json'), '{"message":"stale"}', 'utf8');
  await writeFile(join(targetUserData, 'chats', 'gone.json'), '{"message":"not in backup"}', 'utf8');
  await writeFile(join(targetUserData, 'secrets.json'), '{"api_key":"mine"}', 'utf8');
  await writeFile(join(targetUserData, 'thumbnails', 'cached.png'), 'cache', 'utf8');
  const target: Profile = { ...fixture.profile, runtimePath: targetRoot, dataPath: targetData, configPath: join(targetRoot, 'config.yaml') };

  await store.restore(target, archive, { mode: 'replace' });
  await store.settle();

  assert.equal(await readFile(join(targetUserData, 'chats', 'こんにちは.json'), 'utf8'), '{"message":"keep"}');
  await assert.rejects(() => readFile(join(targetUserData, 'chats', 'gone.json'), 'utf8'));
  // A replace is the archive's contents, so its secrets.json wins and the
  // cache the archive never held is gone.
  assert.equal(await readFile(join(targetUserData, 'secrets.json'), 'utf8'), '{"api_key":"secret"}');
  await assert.rejects(() => readFile(join(targetUserData, 'thumbnails', 'cached.png'), 'utf8'));
  // Nothing may be staged beside the user directory any more.
  assert.deepEqual((await readdir(targetData)).sort(), ['default-user']);
});

test('a restore overwrites a read-only file instead of failing the run', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const manifest = await store.create(fixture.profile);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);

  // Git writes its loose objects read-only, and Windows will not open a
  // read-only file for writing - so every restore after the first one that
  // created such a file failed on it.
  const target = join(fixture.profile.dataPath, 'chats', 'こんにちは.json');
  await writeFile(target, '{"message":"stale"}', 'utf8');
  await chmod(target, 0o444);

  await store.restore(fixture.profile, archive, { mode: 'merge' });
  assert.equal(await readFile(target, 'utf8'), '{"message":"keep"}');
});

test('a read-only file does not take the archive handle down with it', async () => {
  const fixture = await createFixture();
  const chats = join(fixture.profile.dataPath, 'chats');
  const expected = new Map<string, string>();
  for (let index = 0; index < 60; index += 1) {
    const name = `chat-${index}.jsonl`;
    // Incompressible and large enough that the read is still in flight when
    // the write fails - which is the order the descriptor is lost in.
    const body = randomBytes(96 * 1024).toString('base64');
    expected.set(name, body);
    await writeFile(join(chats, name), body, 'utf8');
  }
  const store = new BackupStore({ paths: fixture.paths });
  const manifest = await store.create(fixture.profile);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);

  // Every worker should meet an unwritable file early, so a worker that lost
  // its descriptor to the first one would fail on everything it had left.
  for (const name of [...expected.keys()].slice(0, 24)) {
    await writeFile(join(chats, name), '{"message":"stale"}', 'utf8');
    await chmod(join(chats, name), 0o444);
  }

  await store.restore(fixture.profile, archive, { mode: 'merge' });
  for (const [name, body] of expected) assert.equal(await readFile(join(chats, name), 'utf8'), body);
});

test('a file removed while the backup runs is skipped and the archive stays readable', async () => {
  const fixture = await createFixture();
  const chats = join(fixture.profile.dataPath, 'chats');
  for (let index = 0; index < 8; index += 1) await writeFile(join(chats, `chat-${index}.jsonl`), `{"index":${index}}`, 'utf8');
  const store = new BackupStore({ paths: fixture.paths });

  // A legacy runtime shutting down deletes the whole user directory, and a
  // character the operator removes goes the same way: the walk listed a file
  // that is gone by the time the archive reaches it.
  const doomed = ['chat-6.jsonl', 'chat-7.jsonl'].map((name) => join(chats, name));
  const manifest = await store.create(fixture.profile, {
    onProgress: ({ completed }) => { if (completed === 1) for (const path of doomed) rmSync(path, { force: true }); },
  });

  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);
  // A skipped file must leave no trace: the count is what the archive holds and
  // the central directory still describes every byte in it.
  const preview = await store.preview(archive, fixture.profile.layout);
  assert.equal(preview.fileCount, manifest.fileCount);
  assert.equal(preview.fileCount, 10);
  assert.ok(!preview.files.some((file) => file.name.endsWith('chat-7.jsonl')));

  // And the archive has to be restorable, which a header describing bytes that
  // never arrived would not be.
  const targetRoot = join(fixture.root, 'skip-target');
  const target: Profile = { ...fixture.profile, runtimePath: targetRoot, dataPath: join(targetRoot, 'data'), configPath: join(targetRoot, 'config.yaml') };
  await store.restore(target, archive, { mode: 'replace' });
  assert.equal(await readFile(join(targetRoot, 'data', 'default-user', 'chats', 'chat-0.jsonl'), 'utf8'), '{"index":0}');
});

test('a long backup does not accumulate error listeners on its output', async () => {
  const fixture = await createFixture();
  const chats = join(fixture.profile.dataPath, 'chats');
  // Incompressible content, so the writes actually reach backpressure - which
  // is the only path that waited on a drain.
  for (let index = 0; index < 40; index += 1) await writeFile(join(chats, `chat-${index}.jsonl`), randomBytes(128 * 1024).toString('base64'), 'utf8');
  const warnings: string[] = [];
  const record = (warning: Error): void => { warnings.push(warning.name); };
  process.on('warning', record);
  try {
    const store = new BackupStore({ paths: fixture.paths });
    await store.create(fixture.profile);
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
  } finally {
    process.removeListener('warning', record);
  }
  assert.deepEqual(warnings.filter((name) => name === 'MaxListenersExceededWarning'), []);
});

test('a safety copy reuses an unchanged profile’s newest backup instead of writing another', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const first = await store.createSafetyCopy(fixture.profile, { name: 'Default-prerestore' });
  const reused = await store.createSafetyCopy(fixture.profile, { name: 'Default-prerestore' });
  assert.equal(reused.id, first.id);
  assert.equal((await store.list(fixture.profile.id)).length, 1);

  // Changing the profile has to produce a new copy.
  await writeFile(join(fixture.profile.dataPath, 'chats', 'new.json'), '{"message":"added"}', 'utf8');
  const afterChange = await store.createSafetyCopy(fixture.profile, { name: 'Default-prerestore' });
  assert.notEqual(afterChange.id, first.id);
});

test('a backup records why it was taken, and is named for it when nobody named it', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths, now: () => new Date(2026, 8, 16, 14, 30) });
  const scheduled = await store.create(fixture.profile, { kind: 'scheduled' });
  assert.equal(scheduled.kind, 'scheduled');
  assert.equal(scheduled.name, `${fixture.profile.name}_auto_2026-09-16_14-30.zip`);
  const reopened = new BackupStore({ paths: fixture.paths });
  assert.equal((await reopened.get(scheduled.id))?.kind, 'scheduled');
  const uploaded = join(fixture.root, 'uploaded.zip');
  await writeStoredZip(uploaded, 'chats/imported.json', '{"message":"imported"}');
  assert.equal((await store.importArchive(fixture.profile, uploaded, 'from-my-laptop.zip')).manifest.kind, 'uploaded');
});

test('a restore point keeps the note written with it, trimmed and capped', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const noted = await store.create(fixture.profile, { name: 'before the big edit', note: '  rewrote the lore book\n  ' });
  assert.equal(noted.note, 'rewrote the lore book');
  const long = await store.create(fixture.profile, { note: 'x'.repeat(2000) });
  assert.equal(long.note?.length, 500);
  // Blank is no note at all, rather than an empty one to render.
  const blank = await store.create(fixture.profile, { note: '   ' });
  assert.equal('note' in blank, false);
  const reopened = new BackupStore({ paths: fixture.paths });
  assert.equal((await reopened.get(noted.id))?.note, 'rewrote the lore book');
});

test('each kind of backup is kept by its own rule', async () => {
  const fixture = await createFixture();
  let clock = new Date(2026, 8, 1, 9, 0).getTime();
  const store = new BackupStore({ paths: fixture.paths, now: () => new Date(clock) });
  const change = async (label: string) => { clock += 60_000; await writeFile(join(fixture.profile.dataPath, 'chats', `${label}.json`), `{"message":"${label}"}`, 'utf8'); };
  const uploaded = join(fixture.root, 'uploaded.zip');
  await writeStoredZip(uploaded, 'chats/imported.json', '{"message":"imported"}');
  const kept = await store.importArchive(fixture.profile, uploaded, 'from-my-laptop.zip');

  const manual = await store.create(fixture.profile, { name: 'before the big change' });
  await change('a');
  const firstAuto = await store.create(fixture.profile, { kind: 'scheduled' });
  await change('b');
  const safety = await store.create(fixture.profile, { kind: 'before-restore' });
  await change('c');
  const secondAuto = await store.create(fixture.profile, { kind: 'scheduled' });
  await change('d');
  const newerSafety = await store.create(fixture.profile, { kind: 'before-switch' });

  // A manual backup and an upload outlive every automatic one; automatic and
  // safety copies each keep only their newest.
  const ids = async () => (await store.list(fixture.profile.id)).map((manifest) => manifest.id).sort();
  assert.deepEqual(await ids(), [kept.manifest.id, manual.id, secondAuto.id, newerSafety.id].sort());
  assert.equal(await store.getArchivePath(firstAuto.id), null);
  assert.equal(await store.getArchivePath(safety.id), null);

  // A week on, with a newer backup to fall back on, the safety copy goes too.
  await change('e');
  await store.create(fixture.profile, { kind: 'scheduled' });
  clock += 8 * 24 * 60 * 60 * 1000;
  await store.pruneCreated(fixture.profile.id);
  assert.equal((await store.list(fixture.profile.id)).some((manifest) => manifest.id === newerSafety.id), false);
  assert.ok((await store.list(fixture.profile.id)).some((manifest) => manifest.id === manual.id));
});

/*
 * The copy taken before a SillyTavern moved in from elsewhere is the way back
 * to what was there, however late somebody wants it: kept as a backup of
 * theirs, not swept with the next restore or after a week.
 */
test('a safety copy that is kept becomes a backup nobody sweeps', async () => {
  const fixture = await createFixture();
  let clock = new Date(2026, 9, 12, 9, 0).getTime();
  const store = new BackupStore({ paths: fixture.paths, now: () => new Date(clock) });
  const change = async (label: string) => { clock += 60_000; await writeFile(join(fixture.profile.dataPath, 'chats', `${label}.json`), `{"message":"${label}"}`, 'utf8'); };
  const before = await store.create(fixture.profile, { kind: 'before-restore' });
  const kept = await store.keep(before.id, 'before-termux');
  assert.equal(kept?.kind, 'manual');
  // The manager's name, which the panel says in the reader's language.
  assert.equal(kept?.purpose, 'before-termux');
  assert.equal(kept?.autoNamed, true);
  assert.match(kept?.name ?? '', /_before-termux_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.zip$/u);
  assert.equal((await store.list(fixture.profile.id)).find((manifest) => manifest.id === before.id)?.purpose, 'before-termux');

  // The next restore's safety copy, and a week and more of automatic backups.
  await change('a');
  await store.create(fixture.profile, { kind: 'before-restore' });
  await change('b');
  await store.create(fixture.profile, { kind: 'scheduled' });
  clock += 8 * 24 * 60 * 60 * 1000;
  await store.pruneCreated(fixture.profile.id);
  assert.ok(await store.getArchivePath(before.id), 'the kept copy is still there');

  // A copy that already was somebody's own backup keeps its name.
  const manual = await store.create(fixture.profile, { name: 'mine' });
  assert.equal((await store.keep(manual.id, 'before-termux'))?.name, manual.name);
});

/*
 * The archive a restore is reading outlives the sweep that restore triggers.
 *
 * Restoring the safety copy from before the last restore is the one case
 * where the archive being read is also the archive the next sweep would drop:
 * a restore writes a safety copy of the profile as it stands before it
 * overwrites anything, that copy becomes the newest one, and the sweep keeps
 * only the newest. The file went while the restore was still holding its
 * path, and the restore ended on a missing archive it had been shown a moment
 * earlier.
 */
test('the archive a restore is reading is not swept away by the safety copy it takes first', async () => {
  const fixture = await createFixture();
  let clock = new Date(2026, 8, 19, 17, 0).getTime();
  const store = new BackupStore({ paths: fixture.paths, now: () => new Date(clock) });
  const change = async (label: string) => { clock += 60_000; await writeFile(join(fixture.profile.dataPath, 'chats', `${label}.json`), `{"message":"${label}"}`, 'utf8'); };
  const chosen = await store.create(fixture.profile, { kind: 'before-restore' });
  await change('later');

  const release = store.hold(chosen.id);
  // What a restore does before it writes: a safety copy of the profile as it
  // stands, which sweeps the library on its way out.
  await store.createSafetyCopy(fixture.profile, { kind: 'before-restore' });
  const archive = await store.getArchivePath(chosen.id);
  assert.ok(archive, 'the archive being restored is still in the library');
  const preview = await store.restore(fixture.profile, archive, { mode: 'replace' });
  assert.ok(preview.fileCount > 0);

  // Let go, and it is an ordinary superseded safety copy again.
  release();
  await change('after');
  await store.createSafetyCopy(fixture.profile, { kind: 'before-restore' });
  assert.equal(await store.getArchivePath(chosen.id), null);
});

test('a restore whose archive has gone says so in words rather than in a path', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const manifest = await store.create(fixture.profile);
  const archive = await store.getArchivePath(manifest.id);
  assert.ok(archive);
  await store.remove(manifest.id);
  await assert.rejects(
    () => store.restore(fixture.profile, archive, { mode: 'replace' }),
    (error: unknown) => error instanceof BackupError && error.code === 'backup_archive_missing',
  );
});

test('a safety copy that guarded nothing becomes the newest automatic backup', async () => {
  const fixture = await createFixture();
  let clock = new Date(2026, 8, 16, 16, 5).getTime();
  const store = new BackupStore({ paths: fixture.paths, now: () => new Date(clock) });
  const older = await store.create(fixture.profile, { kind: 'scheduled' });
  clock = new Date(2026, 8, 16, 16, 35).getTime();
  await writeFile(join(fixture.profile.dataPath, 'chats', 'new.json'), '{"message":"added"}', 'utf8');
  const safety = await store.create(fixture.profile, { kind: 'before-restore' });
  await store.reclassifyAsScheduled(safety.id);
  const list = await store.list(fixture.profile.id);
  assert.deepEqual(list.map((manifest) => [manifest.id, manifest.kind]), [[safety.id, 'scheduled']]);
  assert.equal(list[0]?.name, `${fixture.profile.name}_auto_2026-09-16_16-35.zip`);
  assert.equal(await store.getArchivePath(older.id), null);
});

test('reserving the operation slot holds off a scheduled backup before the work starts', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  assert.equal(store.isOperationRunning(), false);
  const release = store.reserve();
  assert.equal(store.isOperationRunning(), true);
  release();
  assert.equal(store.isOperationRunning(), false);
  // Releasing twice must not let the count fall below zero and re-open the gap.
  release();
  assert.equal(store.isOperationRunning(), false);
});

test('abandoned upload parts are swept by age while a fresh one is left alone', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const stream = (value: string): AsyncIterable<Uint8Array> => (async function* () { yield Buffer.from(value, 'utf8'); })();
  await store.appendUploadChunk('abandoned-upload-1', 0, stream('half a file'));
  await store.appendUploadChunk('recent-upload-22', 0, stream('still going'));
  const abandoned = join(fixture.paths.tmp, 'upload-abandoned-upload-1.zip.part');
  const recent = join(fixture.paths.tmp, 'upload-recent-upload-22.zip.part');
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
  await utimes(abandoned, old, old);
  await utimes(join(fixture.paths.tmp, 'upload-abandoned-upload-1.json'), old, old);

  assert.equal(await store.sweepStaleUploads(24 * 60 * 60 * 1000), 2);
  await assert.rejects(() => readFile(abandoned, 'utf8'));
  assert.equal(await readFile(recent, 'utf8'), 'still going');
});

test('assembles chunked uploads in order without buffering the archive', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const uploadId = 'chunk-upload-1234';
  const stream = (value: string): AsyncIterable<Uint8Array> => (async function* () { yield Buffer.from(value, 'utf8'); })();
  await store.appendUploadChunk(uploadId, 0, stream('hello '));
  await store.appendUploadChunk(uploadId, 1, stream('world'));
  const archive = await store.finishUpload(uploadId, 11);
  assert.equal(await readFile(archive, 'utf8'), 'hello world');
  await store.removeTemporary(archive);
  await assert.rejects(() => store.finishUpload(uploadId), (error: unknown) => error instanceof BackupError && error.code === 'upload_incomplete');
});

test('a chunk that breaks off is rolled back, and the upload carries on from there', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const uploadId = 'resumed-upload-1234';
  const stream = (value: string): AsyncIterable<Uint8Array> => (async function* () { yield Buffer.from(value, 'utf8'); })();
  const broken = (value: string): AsyncIterable<Uint8Array> => (async function* () { yield Buffer.from(value, 'utf8'); throw new Error('connection reset'); })();

  // A first chunk that breaks off leaves nothing to carry on from.
  await assert.rejects(() => store.appendUploadChunk(uploadId, 0, broken('hel')), /connection reset/u);
  assert.equal(await store.uploadProgress(uploadId), null);

  await store.appendUploadChunk(uploadId, 0, stream('hello '));
  await assert.rejects(() => store.appendUploadChunk(uploadId, 1, broken('wor')), /connection reset/u);
  assert.deepEqual(await store.uploadProgress(uploadId), { nextIndex: 1, bytes: 6 });
  await store.appendUploadChunk(uploadId, 1, stream('world'));
  assert.deepEqual(await store.uploadProgress(uploadId), { nextIndex: 2, bytes: 11 });

  // A write cut off by the manager stopping leaves bytes past the last chunk.
  await writeFile(join(fixture.paths.tmp, `upload-${uploadId}.zip.part`), 'hello worldGARBAGE');
  await store.appendUploadChunk(uploadId, 2, stream('!'));
  const archive = await store.finishUpload(uploadId, 12);
  assert.equal(await readFile(archive, 'utf8'), 'hello world!');
  await store.removeTemporary(archive);
  assert.equal(await store.uploadProgress(uploadId), null);
});

test('a try at a chunk whose connection never closes is replaced, not waited for', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const uploadId = 'overlapping-upload-1';
  const stream = (value: string): AsyncIterable<Uint8Array> => (async function* () { yield Buffer.from(value, 'utf8'); })();
  const settle = () => new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  await store.appendUploadChunk(uploadId, 0, stream('hello '));

  // Asking where to carry on from stops the try that hangs.
  const hung = new PassThrough();
  hung.write('wor');
  const first = assert.rejects(store.appendUploadChunk(uploadId, 1, hung));
  await settle();
  assert.deepEqual(await store.uploadProgress(uploadId), { nextIndex: 1, bytes: 6 });
  await first;

  // So does sending the same chunk again.
  const hungAgain = new PassThrough();
  hungAgain.write('wor');
  const second = assert.rejects(store.appendUploadChunk(uploadId, 1, hungAgain));
  await settle();
  await store.appendUploadChunk(uploadId, 1, stream('world'));
  await second;
  const archive = await store.finishUpload(uploadId, 11);
  assert.equal(await readFile(archive, 'utf8'), 'hello world');
  await store.removeTemporary(archive);
});

/** Whether a restore put something where it was expected. */
async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

/*
 * The shapes a zip actually arrives in.
 *
 * People hand the manager the folder they had rather than its contents: the
 * `data` directory, the whole SillyTavern directory, a `public/` tree from
 * before the data directory existed. Every one of those used to restore as
 * though its wrapper were part of the profile - `default-user/default-user`,
 * a `public` directory inside the user directory - and a replace deleted the
 * real files on the way, because the archive did not "mention" them.
 */
async function archiveOf(store: BackupStore, profile: Profile, names: readonly string[]): Promise<string> {
  const { manifest } = await store.importFromEntries(profile, {
    entries: (async function* entries() {
      for (const name of names) yield { name, body: Readable.from([Buffer.from(`content of ${name}`, 'utf8')]) };
    })(),
  });
  const path = await store.getArchivePath(manifest.id);
  assert.ok(path);
  return path;
}

/** A profile in the modern layout, with nothing in it yet. */
async function modernProfile(fixture: Awaited<ReturnType<typeof createFixture>>, name: string): Promise<Profile> {
  const runtimePath = join(fixture.root, name);
  const dataPath = join(runtimePath, 'data');
  await mkdir(join(dataPath, 'default-user'), { recursive: true });
  await writeFile(join(runtimePath, 'config.yaml'), 'listen: true\n', 'utf8');
  return { ...fixture.profile, runtimePath, dataPath, configPath: join(runtimePath, 'config.yaml') };
}

/** A profile holding two extensions and a chat, one extension of which a backup is about to lack. */
async function profileWithExtensions(fixture: Awaited<ReturnType<typeof createFixture>>): Promise<{ profile: Profile; user: string }> {
  const profile = await modernProfile(fixture, 'with-extensions');
  const user = join(profile.dataPath, 'default-user');
  for (const [name, body] of [['extensions/Kept/manifest.json', '{}'], ['extensions/Gone/manifest.json', '{}'], ['extensions/Gone/index.js', 'x'.repeat(10)], ['extensions/Gone/.git/HEAD', 'ref'], ['chats/old.json', '{}']] as const) {
    await mkdir(join(user, name, '..'), { recursive: true });
    await writeFile(join(user, name), body, 'utf8');
  }
  await mkdir(join(user, 'extensions', 'Empty'), { recursive: true });
  await mkdir(join(user, 'worlds'), { recursive: true });
  return { profile, user };
}

test('a replace says beforehand which files and extensions it takes away, junk not counted', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const { profile } = await profileWithExtensions(fixture);
  const archive = await archiveOf(store, profile, ['chats/a.json', 'extensions/Kept/manifest.json', 'settings.json']);

  const losses = await store.losses(profile, { archivePath: archive });
  // Gone's manifest and script, and the old chat; not Gone's git history.
  assert.equal(losses.files, 3);
  assert.equal(losses.bytes, 2 + 10 + 2);
  assert.deepEqual(losses.extensions, ['Gone']);
});

test('a replace leaves no empty folder behind, but keeps the user directory’s own', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const { profile, user } = await profileWithExtensions(fixture);
  const archive = await archiveOf(store, profile, ['chats/a.json', 'extensions/Kept/manifest.json', 'settings.json']);

  await store.restore(profile, archive, { mode: 'replace' });
  await store.settle();

  // SillyTavern named each of these in its log as an extension with no
  // manifest, on every start.
  assert.deepEqual((await readdir(join(user, 'extensions'))).sort(), ['Kept']);
  assert.equal(await exists(join(user, 'worlds')), true);
});

test('a zip of the data directory restores the user directory inside it, not the wrapper', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const target = await modernProfile(fixture, 'data-wrapper-target');
  const archive = await archiveOf(store, fixture.profile, [
    'data/default-user/settings.json',
    'data/default-user/chats/session.jsonl',
    // SillyTavern's own state sits beside the user directory. It belongs to
    // the running instance, not to the profile being restored.
    'data/_storage/000000.json',
  ]);
  const preview = await store.preview(archive, target.layout);
  assert.equal(preview.recognized, true);
  assert.equal(preview.root, 'data/default-user/');
  await store.restore(target, archive, { mode: 'replace' });
  const userRoot = join(target.dataPath, 'default-user');
  assert.equal(await readFile(join(userRoot, 'chats', 'session.jsonl'), 'utf8'), 'content of data/default-user/chats/session.jsonl');
  assert.equal(await exists(join(userRoot, 'default-user')), false, 'the wrapper is not restored as a directory of its own');
  assert.equal(await exists(join(userRoot, '_storage')), false, 'and neither is SillyTavern’s running state');
  await store.settle();
});

test('a public/ tree from before the data directory restores as the user directory', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const target = await modernProfile(fixture, 'legacy-public-target');
  const archive = await archiveOf(store, fixture.profile, ['public/settings.json', 'public/characters/Aqua.png']);
  assert.equal((await store.preview(archive, target.layout)).root, 'public/');
  await store.restore(target, archive, { mode: 'replace' });
  assert.equal(await readFile(join(target.dataPath, 'default-user', 'characters', 'Aqua.png'), 'utf8'), 'content of public/characters/Aqua.png');
  await store.settle();
});

test('the manager’s config is the manager’s, however deep the profile sits', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const target = await modernProfile(fixture, 'nested-target');
  const archive = await archiveOf(store, fixture.profile, [
    'config.yaml',
    'SillyTavern/data/default-user/settings.json',
    'SillyTavern/data/default-user/worlds/lore.json',
  ]);
  await store.restore(target, archive, { mode: 'replace' });
  assert.equal(await readFile(target.configPath, 'utf8'), 'content of config.yaml');
  assert.equal(await readFile(join(target.dataPath, 'default-user', 'worlds', 'lore.json'), 'utf8'), 'content of SillyTavern/data/default-user/worlds/lore.json');
  await store.settle();
});

/*
 * The wrong file does not restore a profile - it empties one.
 *
 * A replace deletes everything the archive does not mention, so a zip of
 * holiday photos leaves a profile holding holiday photos. It used to restore
 * with a line of small print in the dialog and a ready button beside it.
 */
test('an archive that is not a profile is refused, and restores only when insisted on', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const target = await modernProfile(fixture, 'not-a-profile-target');
  const archive = await archiveOf(store, fixture.profile, ['holiday/beach.txt', 'holiday/sunset.txt']);
  const preview = await store.preview(archive, target.layout);
  assert.equal(preview.recognized, false);
  assert.equal(preview.warnings[0]?.code, 'backup.unknownArchive');
  await assert.rejects(
    () => store.restore(target, archive, { mode: 'replace' }),
    (error: unknown) => error instanceof BackupError && error.code === 'unrecognized_archive',
  );
  // Said out loud, it goes in as it lies.
  await store.restore(target, archive, { mode: 'replace', force: true });
  assert.equal(await exists(join(target.dataPath, 'default-user', 'holiday', 'beach.txt')), true);
  await store.settle();
});

async function writeStoredZip(path: string, name: string, content: string): Promise<void> {
  const nameBuffer = Buffer.from(name, 'utf8');
  const data = Buffer.from(content, 'utf8');
  const local = Buffer.alloc(30 + nameBuffer.length);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(0, 8);
  local.writeUInt32LE(0, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuffer.length, 26); nameBuffer.copy(local, 30);
  const central = Buffer.alloc(46 + nameBuffer.length);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(0, 10);
  central.writeUInt32LE(0, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuffer.length, 28); nameBuffer.copy(central, 46);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(local.length + data.length, 16);
  await writeFile(path, Buffer.concat([local, data, central, end]));
}

test('archives nothing points at are reclaimed, and the ones in the library are kept', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const kept = await store.create(fixture.profile);

  // A backup killed mid-write leaves its partial, and an import killed between
  // moving the upload in and recording it leaves the whole archive.
  await writeFile(join(fixture.paths.archives, '.aborted-backup.zip.tmp'), 'partial', 'utf8');
  await writeFile(join(fixture.paths.archives, 'f1757ca2-56b3-4c62-998b-1a1d2693d7c5.zip'), 'unreferenced', 'utf8');

  assert.equal(await store.sweepOrphanArchives(), 2);
  assert.deepEqual(await readdir(fixture.paths.archives), [`${kept.id}.zip`]);
  assert.ok(await store.getArchivePath(kept.id));
  // Nothing left to reclaim on the next start.
  assert.equal(await store.sweepOrphanArchives(), 0);
});

test('the local backup schedule is kept with the library and survives a restart', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  assert.equal((await store.getSchedule()).intervalMinutes, 30);
  const created = await store.create(fixture.profile);
  await store.setSchedule({ intervalMinutes: 360 });
  await assert.rejects(() => store.setSchedule({ intervalMinutes: -1 }), (error: unknown) => error instanceof BackupError && error.code === 'invalid_backup_schedule');

  const reopened = new BackupStore({ paths: fixture.paths });
  assert.equal((await reopened.getSchedule()).intervalMinutes, 360);
  // Saving the schedule wrote the library as it was then, backup included.
  assert.deepEqual((await reopened.list()).map((backup) => backup.id), [created.id]);
  // An interval handed over from the old R2 settings never overrides a choice made here.
  await reopened.adoptLegacySchedule(30);
  assert.equal((await reopened.getSchedule()).intervalMinutes, 360);
});

test('an interval from the old R2 settings is taken when none was chosen here', async () => {
  const fixture = await createFixture();
  await new BackupStore({ paths: fixture.paths }).adoptLegacySchedule(30);
  assert.equal((await new BackupStore({ paths: fixture.paths }).getSchedule()).intervalMinutes, 30);
  // One that was out of range is dropped, leaving the default.
  const other = await createFixture();
  await new BackupStore({ paths: other.paths }).adoptLegacySchedule(0);
  assert.equal((await new BackupStore({ paths: other.paths }).getSchedule()).intervalMinutes, 30);
});

test('the local backup schedule can be turned off, and stays off', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  assert.deepEqual(await store.setSchedule({ intervalMinutes: 0 }), { intervalMinutes: 0 });
  const reopened = new BackupStore({ paths: fixture.paths });
  assert.equal((await reopened.getSchedule()).intervalMinutes, 0);
  await reopened.adoptLegacySchedule(30);
  assert.equal((await reopened.getSchedule()).intervalMinutes, 0);
});

test('a replace leaves SillyTavern’s own copies and vector index alone when the backup has none, and replaces them when it has', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const without = await store.getArchivePath((await store.create(fixture.profile)).id);
  assert.ok(without);
  const copies = join(fixture.profile.dataPath, 'backups');
  await mkdir(copies, { recursive: true });
  await mkdir(join(fixture.profile.dataPath, 'vectors', 'chat'), { recursive: true });
  await writeFile(join(copies, 'chat_ann.jsonl'), 'old', 'utf8');
  await writeFile(join(fixture.profile.dataPath, 'vectors', 'chat', 'index.json'), '{}', 'utf8');

  await store.restore(fixture.profile, without, { mode: 'replace' });
  assert.equal(await readFile(join(copies, 'chat_ann.jsonl'), 'utf8'), 'old');
  assert.equal(await readFile(join(fixture.profile.dataPath, 'vectors', 'chat', 'index.json'), 'utf8'), '{}');

  const having = await store.getArchivePath((await store.create(fixture.profile)).id);
  assert.ok(having);
  await writeFile(join(copies, 'chat_later.jsonl'), 'later', 'utf8');
  await store.restore(fixture.profile, having, { mode: 'replace' });
  assert.deepEqual(await readdir(copies), ['chat_ann.jsonl']);
});

test('a truncated backups.json recovers from 0600 .bak without throwing', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const created = await store.create(fixture.profile, { name: 'important-backup' });

  const stateFile = join(fixture.paths.state, 'backups.json');
  const backupFile = `${stateFile}.bak`;
  const raw = await readFile(stateFile, 'utf8');
  if (process.platform !== 'win32') {
    assert.equal((await stat(backupFile)).mode & 0o777, 0o600);
  }
  await writeFile(stateFile, raw.slice(0, Math.floor(raw.length / 2)), 'utf8');

  const warnings: string[] = [];
  const reopened = new BackupStore({ paths: fixture.paths, logger: (line) => warnings.push(typeof line === 'string' ? line : line.message) });
  const list = await reopened.list(fixture.profile.id);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.id, created.id);
  assert.ok(await reopened.getArchivePath(created.id));
  assert.ok(warnings.some((line) => line.includes('backups.json')));
});

test('when both backups.json and .bak are corrupt, list returns empty safely and orphan sweep spares intact ZIPs', async () => {
  const fixture = await createFixture();
  const store = new BackupStore({ paths: fixture.paths });
  const created = await store.create(fixture.profile);
  await writeFile(join(fixture.paths.archives, '.half-written.zip.tmp'), 'partial', 'utf8');

  const stateFile = join(fixture.paths.state, 'backups.json');
  await writeFile(stateFile, '{"schemaVersion":1,"backups":[', 'utf8');
  await writeFile(`${stateFile}.bak`, '', 'utf8');

  const reopened = new BackupStore({ paths: fixture.paths, logger: () => undefined });
  assert.deepEqual(await reopened.list(), []);
  // Only the partial .zip.tmp is swept; the intact ZIP archive stays on disk.
  assert.equal(await reopened.sweepOrphanArchives(), 1);
  assert.deepEqual(await readdir(fixture.paths.archives), [`${created.id}.zip`]);
  const stateFiles = await readdir(fixture.paths.state);
  assert.ok(stateFiles.some((name) => name.startsWith('backups.json.corrupt-')));
});
