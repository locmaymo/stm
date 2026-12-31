import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { BackupStore } from '../../../packages/backup/src/index.js';
import { R2Manager } from '../../../packages/r2/src/index.js';
import { CHUNK_BYTES, encodeBlob, encodeSnapshot, blobKey, snapshotKey, type R2Snapshot } from '../../../packages/r2/src/sync.js';
import { REMOTE_NAME_SLUG, type OtherDevice, type Profile, type R2SnapshotSummary } from '../../../packages/contracts/src/index.js';
import { fetchSnapshotToLibrary, filterDeviceFiles, recoverProfileFromR2, restoreSnapshotInPlace } from '../src/r2-restore.js';
import { syncProfileToR2 } from '../src/r2-scheduler.js';

/** An in-memory bucket that answers the parts of S3 this manager speaks. */
function fakeBucket(existing?: Map<string, Buffer>): { fetchImpl: typeof fetch; objects: Map<string, Buffer> } {
  // A bucket handed in is one that outlived the machine that wrote to it, which
  // is the whole point of the recovery this file also covers.
  const objects = existing ?? new Map<string, Buffer>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = init?.method ?? 'GET';
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
    if (method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const contents = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort()
        .map((name) => `<Contents><Key>${name}</Key><Size>${objects.get(name)?.byteLength ?? 0}</Size><LastModified>2026-09-14T00:00:00.000Z</LastModified><ETag>"e"</ETag></Contents>`).join('');
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`, { status: 200 });
    }
    if (method === 'PUT') { objects.set(key, Buffer.from(await new Response(init?.body ?? null).arrayBuffer())); return new Response('', { status: 200 }); }
    if (method === 'GET') {
      const body = objects.get(key);
      return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response('<Error/>', { status: 404 });
    }
    if (method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
    return new Response('', { status: 200 });
  };
  return { fetchImpl, objects };
}

async function createWorld(options: { objects?: Map<string, Buffer>; profileId?: string } = {}): Promise<{ profile: Profile; backups: BackupStore; r2: R2Manager; dataRoot: string; objects: Map<string, Buffer> }> {
  const root = await mkdtemp(join(tmpdir(), 'stm-r2-restore-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataRoot = join(runtimePath, 'data', 'default-user');
  await mkdir(join(dataRoot, 'chats'), { recursive: true });
  await mkdir(join(dataRoot, 'characters'), { recursive: true });
  await mkdir(join(dataRoot, 'thumbnails'), { recursive: true });
  const profile: Profile = {
    id: options.profileId ?? 'profile-1', name: 'Default', installationId: 'install-1', runtimePath,
    configPath: join(runtimePath, 'config.yaml'), dataPath: join(runtimePath, 'data'), layout: 'data',
    active: true, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', activatedAt: null,
  };
  const bucket = fakeBucket(options.objects);
  const backups = new BackupStore({ paths, logger: () => undefined });
  const r2 = new R2Manager({ paths, env: {}, logger: () => undefined, fetchImpl: bucket.fetchImpl });
  await r2.update({
    endpoint: 'https://account.r2.cloudflarestorage.com', bucket: 'stm-test-bucket',
    accessKeyId: 'access-key-1234', secretAccessKey: 'secret-key-5678', enabled: true,
  });
  return { profile, backups, r2, dataRoot, objects: bucket.objects };
}

test('a recovery point comes back from R2 as an archive the existing restore accepts', async () => {
  const { profile, backups, r2, dataRoot } = await createWorld();
  // A profile with the shapes that matter: a chat past one chunk so the
  // reassembly has to put two of them back in the right order, a binary card
  // that must survive byte for byte, an empty file, and a cache that should
  // never have been sent at all.
  const chat = Buffer.concat([Buffer.alloc(CHUNK_BYTES, 'a'), Buffer.from('the last line\n')]);
  const card = randomBytes(4096);
  await writeFile(join(dataRoot, 'settings.json'), '{"theme":"dark"}', 'utf8');
  await writeFile(join(dataRoot, 'chats', 'long.jsonl'), chat);
  await writeFile(join(dataRoot, 'characters', 'Trợ lý.png'), card);
  await writeFile(join(dataRoot, 'chats', 'empty.jsonl'), '');
  await writeFile(join(dataRoot, 'thumbnails', 'cached.png'), 'regenerable');

  await syncProfileToR2({ profile, backups, r2, tier: 'cold' });
  const snapshots = await r2.listSnapshots(profile.id);
  assert.equal(snapshots.length, 1);

  const fetched = await fetchSnapshotToLibrary({ profile, r2, backups, snapshotId: snapshots[0]!.id });
  assert.equal(fetched.manifest.source, 'uploaded');
  // Named for where it came from, not for R2 whatever the source was.
  const mode = (await r2.getConfig()).mode;
  assert.equal(fetched.manifest.remote, mode);
  assert.match(fetched.manifest.name, new RegExp(`_${REMOTE_NAME_SLUG[mode]}_`, 'u'));
  // The preview is what the restore flow shows before it writes anything. If
  // it does not recognise this as a SillyTavern profile, nothing else matters.
  assert.equal(fetched.preview.fileCount, 4);
  assert.ok(fetched.preview.files.some((entry) => entry.name.endsWith('settings.json')));

  // Restoring it into an emptied profile has to put back exactly what was
  // there - including the multi-chunk file and the non-ASCII name.
  const archivePath = await backups.getArchivePath(fetched.manifest.id);
  assert.ok(archivePath);
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
  await backups.restore(profile, archivePath, { mode: 'replace' });

  assert.equal(await readFile(join(dataRoot, 'settings.json'), 'utf8'), '{"theme":"dark"}');
  assert.deepEqual(await readFile(join(dataRoot, 'chats', 'long.jsonl')), chat);
  assert.deepEqual(await readFile(join(dataRoot, 'characters', 'Trợ lý.png')), card);
  assert.equal(await readFile(join(dataRoot, 'chats', 'empty.jsonl'), 'utf8'), '');
  // The cache was never uploaded, so it is not restored either.
  await assert.rejects(() => readFile(join(dataRoot, 'thumbnails', 'cached.png'), 'utf8'));
});

test('a frequent backup can be restored whole, images and all', async () => {
  const { profile, backups, r2, dataRoot } = await createWorld();
  await mkdir(join(dataRoot, 'user', 'images'), { recursive: true });
  const image = randomBytes(2048);
  await writeFile(join(dataRoot, 'settings.json'), '{"a":1}', 'utf8');
  await writeFile(join(dataRoot, 'user', 'images', 'photo.png'), image);
  await syncProfileToR2({ profile, backups, r2, tier: 'cold' });

  // The five-minute run never looks at the image. The recovery point it writes
  // still has to be able to put it back, or the frequent tier is not a backup.
  await writeFile(join(dataRoot, 'chats', 'new.jsonl'), 'hello\n', 'utf8');
  await syncProfileToR2({ profile, backups, r2, tier: 'hot' });

  const snapshots = await r2.listSnapshots(profile.id);
  assert.equal(snapshots.length, 2);
  const fetched = await fetchSnapshotToLibrary({ profile, r2, backups, snapshotId: snapshots[0]!.id });
  const archivePath = await backups.getArchivePath(fetched.manifest.id);
  assert.ok(archivePath);
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
  await backups.restore(profile, archivePath, { mode: 'replace' });

  assert.deepEqual(await readFile(join(dataRoot, 'user', 'images', 'photo.png')), image);
  assert.equal(await readFile(join(dataRoot, 'chats', 'new.jsonl'), 'utf8'), 'hello\n');
});

test('a recovery point whose chunks are gone fails instead of restoring a hole', async () => {
  const { profile, backups, r2, dataRoot, objects } = await createWorld();
  await writeFile(join(dataRoot, 'settings.json'), '{"a":1}', 'utf8');
  await syncProfileToR2({ profile, backups, r2, tier: 'cold' });
  const snapshots = await r2.listSnapshots(profile.id);

  // Someone emptied the bucket by hand. Half an archive presented as a whole
  // one is worse than no archive at all.
  for (const key of [...objects.keys()]) if (key.includes('/blobs/')) objects.delete(key);
  await assert.rejects(() => fetchSnapshotToLibrary({ profile, r2, backups, snapshotId: snapshots[0]!.id }), /404|failed/u);
  assert.equal((await backups.list(profile.id)).length, 0);
});

test('a machine that came back empty puts its profile back from the bucket by itself', async () => {
  const first = await createWorld();
  const chat = Buffer.concat([Buffer.alloc(CHUNK_BYTES, 'a'), Buffer.from('yesterday\n')]);
  await writeFile(join(first.dataRoot, 'settings.json'), '{"theme":"dark"}', 'utf8');
  await writeFile(join(first.dataRoot, 'chats', 'long.jsonl'), chat);
  await syncProfileToR2({ profile: first.profile, backups: first.backups, r2: first.r2, tier: 'cold' });

  // The machine is wiped and started again: a new disk, a new backup library,
  // and a profile with an identifier that has never been in the bucket. The
  // bucket is the only thing that survived, which is what it is for.
  const second = await createWorld({ objects: first.objects, profileId: 'profile-after-reset' });
  assert.deepEqual(await r2Snapshots(second.r2, 'profile-after-reset'), [], 'the new profile has no recovery points of its own');
  await rm(second.dataRoot, { recursive: true, force: true, maxRetries: 5 });

  const restored: string[] = [];
  const manifest = await recoverProfileFromR2({
    profile: second.profile, r2: second.r2, backups: second.backups,
    restore: async (archivePath) => {
      restored.push(archivePath);
      await second.backups.restore(second.profile, archivePath, { mode: 'replace' });
    },
  });
  assert.ok(manifest, 'the newest recovery point in the bucket is brought back');
  assert.equal(restored.length, 1);
  // Which recovery point came back, so the console can say when the data it is
  // showing was taken rather than when the archive carrying it was written.
  assert.equal(manifest.point.profileId, 'profile-1');
  assert.equal(manifest.manifest?.kind, 'r2');
  assert.equal(await readFile(join(second.dataRoot, 'settings.json'), 'utf8'), '{"theme":"dark"}');
  assert.deepEqual(await readFile(join(second.dataRoot, 'chats', 'long.jsonl')), chat);
});

test('a newest recovery point that cannot be read falls back to the one before it', async () => {
  /*
   * An index and the chunks it names are written separately, so a run that was
   * interrupted - or whose uploads were refused halfway, which is what a bucket
   * two machines were arguing over leaves behind - can leave a recovery point
   * pointing at chunks that are not there. Reading it fails with a flat 404 on
   * the first one missing.
   *
   * Only the newest was ever tried, so one broken point at the top of the list
   * meant a machine with a bucket full of good ones came back with nothing and
   * started SillyTavern on an empty profile. Older is a worse answer than
   * newest and an enormously better answer than that.
   */
  const first = await createWorld();
  await writeFile(join(first.dataRoot, 'settings.json'), '{"day":"monday"}', 'utf8');
  await syncProfileToR2({ profile: first.profile, backups: first.backups, r2: first.r2, tier: 'cold' });
  const good = new Set(first.objects.keys());

  // A second, newer point whose data never finished going up.
  await writeFile(join(first.dataRoot, 'settings.json'), '{"day":"tuesday"}', 'utf8');
  await syncProfileToR2({ profile: first.profile, backups: first.backups, r2: first.r2, tier: 'cold' });
  const broken = await r2Snapshots(first.r2, first.profile.id);
  assert.equal(broken.length, 2, 'the bucket holds two recovery points');
  for (const key of first.objects.keys()) if (key.includes('/blobs/') && !good.has(key)) first.objects.delete(key);

  const second = await createWorld({ objects: first.objects, profileId: 'profile-after-reset' });
  await rm(second.dataRoot, { recursive: true, force: true, maxRetries: 5 });
  const recovered = await recoverProfileFromR2({
    profile: second.profile, r2: second.r2, backups: second.backups,
    restore: async (archivePath) => { await second.backups.restore(second.profile, archivePath, { mode: 'replace' }); },
  });

  assert.ok(recovered, 'the older point is brought back rather than nothing at all');
  assert.equal(await readFile(join(second.dataRoot, 'settings.json'), 'utf8'), '{"day":"monday"}');
});

test('recovery leaves a profile that already holds something exactly as it was', async () => {
  const first = await createWorld();
  await writeFile(join(first.dataRoot, 'settings.json'), '{"from":"the bucket"}', 'utf8');
  await syncProfileToR2({ profile: first.profile, backups: first.backups, r2: first.r2, tier: 'cold' });

  // This machine kept its disk. Whatever is in the bucket, the profile in front
  // of us is the newer one, and nothing here may write over it.
  const second = await createWorld({ objects: first.objects, profileId: 'profile-in-use' });
  await writeFile(join(second.dataRoot, 'settings.json'), '{"from":"this machine"}', 'utf8');
  const untouched = await recoverProfileFromR2({
    profile: second.profile, r2: second.r2, backups: second.backups,
    restore: () => { throw new Error('a profile with data in it must never be restored over'); },
  });
  assert.equal(untouched, null);
  assert.equal(await readFile(join(second.dataRoot, 'settings.json'), 'utf8'), '{"from":"this machine"}');
});

test('an empty profile and an empty bucket is a first run, not a failure', async () => {
  const world = await createWorld();
  await rm(world.dataRoot, { recursive: true, force: true, maxRetries: 5 });
  assert.equal(await recoverProfileFromR2({
    profile: world.profile, r2: world.r2, backups: world.backups,
    restore: () => { throw new Error('there is nothing to restore'); },
  }), null);
});

/** The recovery points the bucket holds for one profile, ids only. */
async function r2Snapshots(r2: R2Manager, profileId: string): Promise<string[]> {
  return (await r2.listSnapshots(profileId)).map((snapshot) => snapshot.id);
}

test('in saver mode a recovery point goes straight into the profile, with no archive made', async () => {
  const { profile, backups, r2, dataRoot } = await createWorld();
  const chat = Buffer.concat([Buffer.alloc(CHUNK_BYTES, 'a'), Buffer.from('the last line\n')]);
  const card = randomBytes(4096);
  await writeFile(join(dataRoot, 'settings.json'), '{"theme":"dark"}', 'utf8');
  await writeFile(join(dataRoot, 'chats', 'long.jsonl'), chat);
  await writeFile(join(dataRoot, 'characters', 'Trợ lý.png'), card);
  await writeFile(join(dataRoot, 'chats', 'empty.jsonl'), '');
  await syncProfileToR2({ profile, backups, r2, tier: 'cold' });
  const [point] = await r2.listSnapshots(profile.id);
  assert.ok(point);

  // The profile moves on after the point was taken; a replace takes it back.
  await writeFile(join(dataRoot, 'settings.json'), '{"theme":"light"}', 'utf8');
  await writeFile(join(dataRoot, 'chats', 'later.jsonl'), 'written after the point');
  backups.saving = true;
  const snapshot = await r2.readSnapshot(profile.id, point.id);
  const progress: number[] = [];
  const preview = await restoreSnapshotInPlace({ profile, r2, backups, snapshot, mode: 'replace', onProgress: (step) => progress.push(step.completedBytes) });

  assert.equal(preview.fileCount, 4);
  assert.equal(await readFile(join(dataRoot, 'settings.json'), 'utf8'), '{"theme":"dark"}');
  assert.deepEqual(await readFile(join(dataRoot, 'chats', 'long.jsonl')), chat);
  assert.deepEqual(await readFile(join(dataRoot, 'characters', 'Trợ lý.png')), card);
  assert.equal(await readFile(join(dataRoot, 'chats', 'empty.jsonl'), 'utf8'), '');
  await assert.rejects(() => readFile(join(dataRoot, 'chats', 'later.jsonl')), { code: 'ENOENT' });
  assert.equal(progress.at(-1), chat.length + card.length + '{"theme":"dark"}'.length);
  // Nothing went through the library, which is the whole point.
  assert.deepEqual(await backups.list(), []);
});

test('a restore downloads only what this machine does not already hold byte for byte', async () => {
  const { profile, r2, backups, dataRoot, objects } = await createWorld();
  await writeFile(join(dataRoot, 'settings.json'), 'same bytes');
  await writeFile(join(dataRoot, 'chats', 'talk.jsonl'), 'hello');
  await syncProfileToR2({ profile, backups, r2, tier: 'cold' });
  const [listed] = await r2.listSnapshots();
  const snapshot = await r2.readSnapshot(listed!.profileId, listed!.id);
  // Changed here since, at the same length, so only its contents can tell.
  await writeFile(join(dataRoot, 'chats', 'talk.jsonl'), 'HELLO');
  const read: string[] = [];
  const readBlob = r2.readBlob.bind(r2);
  r2.readBlob = async (hash, name) => { read.push(name ?? hash); return await readBlob(hash, name); };
  await restoreSnapshotInPlace({ profile, r2, backups, snapshot, mode: 'replace', force: true, swap: async (exchange) => { await exchange(); } });
  assert.deepEqual(read, ['chats/talk.jsonl']);
  assert.equal(await readFile(join(dataRoot, 'chats', 'talk.jsonl'), 'utf8'), 'hello');
  assert.equal(await readFile(join(dataRoot, 'settings.json'), 'utf8'), 'same bytes');
  assert.ok(objects.size > 0);
});

test('merging keeps every message: a chat that only grew here stays, one written on both sides becomes two', async () => {
  for (const swap of [true, false]) {
    const { profile, r2, backups, dataRoot } = await createWorld();
    const chat = (...lines: string[]) => ['{"chat_metadata":{}}', ...lines.map((mes) => JSON.stringify({ mes }))].join('\n');
    const at = (name: string) => join(dataRoot, 'chats', name);
    for (const name of ['grew.jsonl', 'both.jsonl', 'older.jsonl', 'same.jsonl']) await writeFile(at(name), chat('one'));
    await writeFile(at('both.jsonl'), chat('one', 'theirs'));
    await writeFile(at('older.jsonl'), chat('one', 'two'));
    await syncProfileToR2({ profile, backups, r2, tier: 'cold' });
    const [listed] = await r2.listSnapshots();
    const snapshot = await r2.readSnapshot(listed!.profileId, listed!.id);
    // The first line changes by itself, so it says nothing about who wrote.
    await writeFile(at('grew.jsonl'), chat('one', 'only here').replace('{}', '{"note":1}'));
    await writeFile(at('both.jsonl'), chat('one', 'ours'));
    await writeFile(at('older.jsonl'), chat('one'));
    await writeFile(at('mine.jsonl'), chat('just here'));
    await restoreSnapshotInPlace({ profile, r2, backups, snapshot, mode: 'merge', force: true, ...(swap ? { swap: async (exchange: () => Promise<void>) => { await exchange(); } } : {}) });
    assert.match(await readFile(at('grew.jsonl'), 'utf8'), /only here/u);
    assert.match(await readFile(at('both.jsonl'), 'utf8'), /theirs/u);
    assert.equal(await readFile(at(`both - ${r2.deviceLabel()}.jsonl`), 'utf8'), chat('one', 'ours'));
    assert.match(await readFile(at('older.jsonl'), 'utf8'), /two/u);
    assert.match(await readFile(at('mine.jsonl'), 'utf8'), /just here/u);
    assert.equal((await readdir(join(dataRoot, 'chats'))).length, 6);
  }
});

test('in saver mode an unattended recovery writes in place and falls back past a broken point', async () => {
  const first = await createWorld();
  await writeFile(join(first.dataRoot, 'settings.json'), '{"day":"monday"}', 'utf8');
  await syncProfileToR2({ profile: first.profile, backups: first.backups, r2: first.r2, tier: 'cold' });
  const good = new Set(first.objects.keys());
  // A newer point whose chat chunk never arrived, so it fails partway through
  // writing - after settings.json may already be in place.
  await writeFile(join(first.dataRoot, 'settings.json'), '{"day":"tuesday"}', 'utf8');
  await writeFile(join(first.dataRoot, 'chats', 'new.jsonl'), 'lost');
  await syncProfileToR2({ profile: first.profile, backups: first.backups, r2: first.r2, tier: 'cold' });
  for (const key of first.objects.keys()) if (key.includes('/blobs/') && !good.has(key)) first.objects.delete(key);

  const second = await createWorld({ objects: first.objects, profileId: 'profile-after-reset' });
  await rm(second.dataRoot, { recursive: true, force: true, maxRetries: 5 });
  second.backups.saving = true;
  const recovered = await recoverProfileFromR2({
    profile: second.profile, r2: second.r2, backups: second.backups, inPlace: true,
    restore: () => { throw new Error('in place never goes through an archive'); },
  });
  assert.ok(recovered);
  assert.equal(recovered.manifest, null);
  assert.equal(recovered.fileCount, 1);
  assert.equal(await readFile(join(second.dataRoot, 'settings.json'), 'utf8'), '{"day":"monday"}');
  // What the broken point had written before it failed is gone with it.
  await assert.rejects(() => readFile(join(second.dataRoot, 'chats', 'new.jsonl')), { code: 'ENOENT' });
  assert.deepEqual(await second.backups.list(), []);
});

test('a legacy snapshot without contents lists and restores cleanly', async () => {
  const { profile, backups, r2, dataRoot, objects } = await createWorld();
  const raw = Buffer.from('{"theme":"classic"}', 'utf8');
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(raw).digest('hex');
  objects.set(blobKey('sillytavern-manager/', hash), await encodeBlob(raw, true));
  const legacyId = '2026-08-01T10-00-00-000Z.f1.b19';
  const legacy: R2Snapshot = {
    schemaVersion: 1,
    id: legacyId,
    createdAt: '2026-08-01T10:00:00.000Z',
    profileId: profile.id,
    profileName: profile.name,
    layout: 'data',
    fingerprint: 'legacy',
    files: [{ name: 'settings.json', sizeBytes: raw.byteLength, mtimeMs: 1000, chunks: [{ hash, offset: 0, length: raw.byteLength }] }],
  };
  objects.set(snapshotKey('sillytavern-manager/', profile.id, legacyId), await encodeSnapshot(legacy));

  const [listed] = await r2.listSnapshots(profile.id);
  assert.equal(listed?.id, legacyId);
  assert.equal(listed?.contents, undefined);
  const fetched = await fetchSnapshotToLibrary({ profile, r2, backups, snapshotId: legacyId });
  const archivePath = await backups.getArchivePath(fetched.manifest.id);
  assert.ok(archivePath);
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
  await backups.restore(profile, archivePath, { mode: 'replace' });
  assert.equal(await readFile(join(dataRoot, 'settings.json'), 'utf8'), '{"theme":"classic"}');
});

test('filterDeviceFiles excludes config.yaml and puts Windows-forbidden and case-colliding names into unheld', () => {
  const entry = (name: string) => ({ name, sizeBytes: 10, mtimeMs: 1000, chunks: [] });
  const input = [
    entry('config.yaml'),
    entry('config.yml'),
    entry('default-user/settings.json'),
    entry('default-user/chats/con.txt'),
    entry('default-user/chats/bad:name.jsonl'),
    entry('default-user/chats/trail '),
    entry('default-user/characters/Alice.png'),
    entry('default-user/characters/alice.png'),
  ];

  const onWindows = filterDeviceFiles(input, { platform: 'win32' });
  assert.deepEqual(
    onWindows.files.map((file) => file.name),
    ['default-user/characters/Alice.png', 'default-user/settings.json'],
    'config files are dropped and Alice.png wins deterministically by code-unit order',
  );
  assert.deepEqual(
    onWindows.unheld,
    ['default-user/characters/alice.png', 'default-user/chats/bad:name.jsonl', 'default-user/chats/con.txt', 'default-user/chats/trail '],
    'unholdable names go to unheld; config.yaml does not',
  );

  const onLinux = filterDeviceFiles(input, { platform: 'linux' });
  assert.equal(onLinux.unheld.length, 0);
  assert.equal(onLinux.files.some((file) => file.name === 'config.yaml' || file.name === 'config.yml'), false);
  assert.equal(onLinux.files.length, 6);
});

test('recoverProfileFromR2 picks the recovery point from newestForRecovery(profile.id) and records tookDevice', async () => {
  const source = await createWorld({ profileId: 'other-profile' });
  await writeFile(join(source.dataRoot, 'settings.json'), '{"from":"other"}', 'utf8');
  await writeFile(join(source.profile.configPath), 'port: 9999\n', 'utf8');
  await syncProfileToR2({ profile: source.profile, backups: source.backups, r2: source.r2, tier: 'cold' });
  const [otherPoint] = await source.r2.listSnapshots('other-profile');
  assert.ok(otherPoint);

  const target = await createWorld({ objects: source.objects, profileId: 'this-profile' });
  await rm(target.dataRoot, { recursive: true, force: true, maxRetries: 5 });
  await writeFile(join(target.profile.configPath), 'port: 8000\n', 'utf8');
  const otherDevice: OtherDevice = {
    id: 'dev-other',
    label: 'Laptop',
    at: otherPoint.createdAt,
    profileId: otherPoint.profileId,
    snapshotId: otherPoint.id,
    sillyTavernVersion: '1.13.4',
    fileCount: otherPoint.fileCount ?? 0,
    relation: 'newer',
  };

  let recoveryExcept: string | undefined;
  (target.r2 as unknown as { newestForRecovery: (except?: string) => Promise<R2SnapshotSummary | null> }).newestForRecovery = async (except) => {
    recoveryExcept = except;
    return otherPoint;
  };
  target.r2.devices = async () => ({
    thisDevice: { id: 'dev-this', label: 'Desktop' },
    others: [otherDevice],
    ahead: otherDevice,
    checkedAt: otherPoint.createdAt,
  });
  const took: Array<{ deviceId: string; snapshotId: string; unheld: readonly string[] }> = [];
  target.r2.tookDevice = async (device, snapshot, unheld = []) => {
    took.push({ deviceId: device.id, snapshotId: snapshot.id, unheld });
  };

  const recovered = await recoverProfileFromR2({
    profile: target.profile, r2: target.r2, backups: target.backups, inPlace: true,
    restore: () => { throw new Error('inPlace should not call archive restore'); },
  });
  assert.ok(recovered);
  assert.equal(recoveryExcept, 'this-profile');
  assert.equal(await readFile(join(target.dataRoot, 'settings.json'), 'utf8'), '{"from":"other"}');
  assert.equal(await readFile(join(target.profile.configPath), 'utf8'), 'port: 8000\n', 'config.yaml stays local');
  assert.deepEqual(took, [{ deviceId: 'dev-other', snapshotId: otherPoint.id, unheld: [] }]);
});
