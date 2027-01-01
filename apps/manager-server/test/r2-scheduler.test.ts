import assert from 'node:assert/strict';
import test from 'node:test';
import fs, { mkdir, mkdtemp, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { isLogEvent, type LogLine, type Profile } from '../../../packages/contracts/src/index.js';
import { BackupStore } from '../../../packages/backup/src/index.js';
import type { ProfileStore } from '../../../packages/profiles/src/index.js';
import { R2Error, R2Manager } from '../../../packages/r2/src/index.js';
import { BackupScheduler, errorCodeOf, syncProfileToR2 } from '../src/r2-scheduler.js';

const sendNow = <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> => work(new AbortController().signal);

function scheduler(intervalMinutes: number, dataPath: string = tmpdir()) {
  const created: string[] = [];
  const backups = {
    isOperationRunning: () => false,
    send: sendNow,
    pruneCreated: async () => 0,
    fingerprint: async () => 'changed',
    getSchedule: async () => ({ intervalMinutes }),
    list: async () => [],
    create: async (_profile: unknown, options: { kind: string }) => { created.push(options.kind); return { name: options.kind }; },
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath }) } as unknown as ProfileStore;
  const r2 = { getConfig: async () => ({ enabled: false, configured: false }) } as unknown as R2Manager;
  const lines: string[] = [];
  return { created, lines, instance: new BackupScheduler({ backups, profiles, r2, logger: (line) => lines.push(typeof line === 'string' ? line : line.message) }) };
}

test('a scheduled local backup is taken when one is due', async () => {
  const { created, instance } = scheduler(60);
  await instance.tick();
  assert.deepEqual(created, ['scheduled']);
});

test('a profile whose data is not where it is recorded is not backed up as an empty one', async () => {
  const missing = join(tmpdir(), `stm-missing-${process.pid}-${Date.now()}`, 'data');
  const { created, lines, instance } = scheduler(60, missing);
  await instance.tick();
  assert.deepEqual(created, [], 'no ZIP with nothing in it');
  assert.ok(lines.some((line) => line.includes(`is not at ${missing}`)), lines.join('\n'));
});

test('a local schedule that was turned off takes nothing', async () => {
  const { created, instance } = scheduler(0);
  await instance.tick();
  assert.deepEqual(created, []);
});

/** A scheduler wired to a bucket that is on, with nothing due on any clock. */
function remoteScheduler(options: { coldDue?: boolean; now?: () => Date } = {}) {
  const metricsSyncs: string[] = [];
  const backups = {
    isOperationRunning: () => false,
    send: sendNow,
    pruneCreated: async () => 0,
    fingerprint: async () => 'unchanged',
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath: tmpdir() }) } as unknown as ProfileStore;
  const r2 = {
    // Nothing has moved since the last run, so the profile itself is not due.
    getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: 'unchanged' }),
    // A machine that has already sent something here, so it is past the
    // question of what the bucket was holding before it arrived.
    neverUploaded: async () => false,
    coldDue: async () => options.coldDue ?? false,
    syncMetricsFile: async (path: string) => { metricsSyncs.push(path); return null; },
    pruneDue: async () => false,
    reconcileDue: async () => false,
  } as unknown as R2Manager;
  const instance = new BackupScheduler({
    backups, profiles, r2, logger: () => undefined,
    saveSettings: async () => false,
    metricsFile: '/tmp/usage.jsonl',
    ...(options.now ? { now: options.now } : {}),
  });
  return { metricsSyncs, instance };
}

test('the usage log goes up on a clock of its own, not on the slow tier', async () => {
  /*
   * It used to ride the six-hour clock, so a machine wiped inside that window
   * came back reading zero - which is the state every new installation starts
   * in, on an account that is also new. Sending it costs a hash of a local
   * file and, when it has actually grown, one chunk and one small index; a
   * quarter of an hour of that is a rounding error against a free month.
   */
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const { metricsSyncs, instance } = remoteScheduler({ now: () => new Date(clock) });

  // The first tick, whatever the clock says: until it has been up once there
  // is nothing in the bucket for a wiped machine to come back to.
  await instance.tick();
  assert.deepEqual(metricsSyncs, ['/tmp/usage.jsonl']);

  // A minute later it is not due again, so the tick costs nothing.
  clock += 60_000;
  await instance.tick();
  assert.equal(metricsSyncs.length, 1);

  clock += 15 * 60_000;
  await instance.tick();
  assert.equal(metricsSyncs.length, 2);
});

test('the usage log goes up on a machine with nothing installed', async () => {
  // It is not profile data, so waiting for a profile meant a machine somebody
  // was in the middle of setting up recorded usage and sent none of it.
  const metricsSyncs: string[] = [];
  const scheduler = new BackupScheduler({
    backups: {
      isOperationRunning: () => false,
      send: sendNow,
      pruneCreated: async () => 0,
      fingerprint: async () => 'unchanged',
      getSchedule: async () => ({ intervalMinutes: 0 }),
      list: async () => [],
    } as unknown as BackupStore,
    profiles: { getActive: async () => null } as unknown as ProfileStore,
    r2: {
      getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
      neverUploaded: async () => false,
      syncMetricsFile: async (path: string) => { metricsSyncs.push(path); return null; },
    } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => false,
    metricsFile: '/tmp/usage.jsonl',
  });

  await scheduler.tick();
  assert.deepEqual(metricsSyncs, ['/tmp/usage.jsonl']);
});

/*
 * A new device uploads its own profile data and metrics immediately (every
 * device writes under its own profileId, so nobody overwrites anyone else).
 * Only STM manager settings wait until the settings-offer card is answered.
 */
test('profile data and metrics upload immediately while settings wait for an unanswered offer', async () => {
  const sent: string[] = [];
  const dataPath = await mkdtemp(join(tmpdir(), 'stm-handover-'));
  await writeFile(join(dataPath, 'chat.jsonl'), '{"mes":"hi"}\n', 'utf8');
  const scheduler = new BackupScheduler({
    backups: {
      isOperationRunning: () => false,
      send: sendNow,
      pruneCreated: async () => 0,
      fingerprint: async () => 'changed',
      getSchedule: async () => ({ intervalMinutes: 60 }),
      list: async () => [],
      inventory: async () => ({ sources: [{ name: 'chat.jsonl', path: join(dataPath, 'chat.jsonl') }], missing: [], linked: [] }),
      create: async (_profile: unknown, options: { kind: string }) => { sent.push(`local:${options.kind}`); return { name: options.kind }; },
    } as unknown as BackupStore,
    profiles: { getActive: async () => ({ id: 'p1', name: 'Main', dataPath, layout: 'public', configPath: join(dataPath, 'config.yaml'), runtimePath: dataPath }) } as unknown as ProfileStore,
    r2: {
      getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
      devices: async () => ({ thisDevice: { id: 'this', label: 'This' }, others: [], ahead: null, checkedAt: null }),
      neverUploaded: async () => true,
      listSnapshots: async () => [],
      syncMetricsFile: async (path: string) => { sent.push(`metrics:${path}`); return null; },
      syncProfile: async () => { sent.push('profile'); return { snapshot: { id: 's1', profileId: 'p1', createdAt: new Date().toISOString(), indexBytes: 1, fileCount: 1, dataBytes: 13 }, fileCount: 1, uploadedChunks: 1, uploadedBytes: 13, reusedChunks: 0, usage: { storageBytes: 13, blobCount: 1, snapshotCount: 1 }, written: true, unreadable: 0 }; },
      coldDue: async () => false,
      pruneDue: async () => false,
      reconcileDue: async () => false,
    } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => { sent.push('settings'); return true; },
    metricsFile: '/tmp/usage.jsonl',
    handoverPending: async () => 'laptop',
  });

  await scheduler.tick();
  assert.deepEqual(sent, ['metrics:/tmp/usage.jsonl', 'local:scheduled', 'profile']);
});

test('the manager’s own settings go up before there is anything installed', async () => {
  /*
   * The settings used to be saved after the profile check, which returns early
   * on a machine with nothing installed - and that is exactly the machine
   * whose settings are worth having somewhere else, because it is a machine
   * somebody is in the middle of setting up. Whoever set a password, moved
   * SillyTavern's port and turned the tunnel on, and was then wiped before the
   * install finished, came back to none of it: the first upload of any of it
   * was waiting on a profile that did not exist yet.
   */
  let saves = 0;
  const backups = {
    isOperationRunning: () => false,
    send: sendNow,
    pruneCreated: async () => 0,
    fingerprint: async () => 'unchanged',
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const scheduler = new BackupScheduler({
    backups,
    profiles: { getActive: async () => null } as unknown as ProfileStore,
    r2: {
      getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
    } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => { saves += 1; return true; },
  });

  await scheduler.tick();
  assert.equal(saves, 1);
});

test('a bucket that is off is not written to at all', async () => {
  // The settings moving ahead of the profile must not turn a manager with no
  // bucket into one that asks about one on every tick.
  let saves = 0;
  const scheduler = new BackupScheduler({
    backups: {
      isOperationRunning: () => false,
      send: sendNow,
      pruneCreated: async () => 0,
      fingerprint: async () => 'unchanged',
      getSchedule: async () => ({ intervalMinutes: 0 }),
      list: async () => [],
    } as unknown as BackupStore,
    profiles: { getActive: async () => null } as unknown as ProfileStore,
    r2: { getConfig: async () => ({ enabled: false, configured: false, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }) } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => { saves += 1; return true; },
  });

  await scheduler.tick();
  assert.equal(saves, 0);
});

test('failing tracks the first failure timestamp across reason changes and clears on a clean no-op tick with one recovery event', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  let failWith: string | null = 'network down';
  const events: Array<{ code: string; reason?: string }> = [];
  const backups = {
    isOperationRunning: () => false,
    send: sendNow,
    pruneCreated: async () => 0,
    fingerprint: async () => {
      if (failWith) throw new Error(failWith);
      return 'unchanged';
    },
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath: tmpdir() }) } as unknown as ProfileStore;
  const r2 = {
    getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: 'unchanged' }),
    neverUploaded: async () => false,
    coldDue: async () => false,
    syncMetricsFile: async () => null,
    pruneDue: async () => false,
    reconcileDue: async () => false,
  } as unknown as R2Manager;
  const instance = new BackupScheduler({
    backups,
    profiles,
    r2,
    now: () => new Date(clock),
    logger: (line: LogLine) => {
      if (isLogEvent(line)) events.push({ code: line.code, ...(line.params?.reason !== undefined ? { reason: String(line.params.reason) } : {}) });
    },
  });

  assert.deepEqual(instance.health(), { failing: null });

  // First failure starts the streak.
  await instance.tick();
  assert.deepEqual(instance.health().failing, { since: '2026-09-28T10:00:00.000Z', reason: 'network down' });

  // Same reason repeated: suppressed in logs, same since.
  clock += 60_000;
  await instance.tick();
  assert.deepEqual(instance.health().failing, { since: '2026-09-28T10:00:00.000Z', reason: 'network down' });

  // Reason changes mid-streak: keeps original since and updates reason.
  clock += 60_000;
  failWith = 'storage ceiling';
  await instance.tick();
  assert.deepEqual(instance.health().failing, { since: '2026-09-28T10:00:00.000Z', reason: 'storage ceiling' });

  // Next tick succeeds with nothing changed to upload: clears failing and logs recovery once.
  clock += 60_000;
  failWith = null;
  await instance.tick();
  assert.equal(instance.health().failing, null);

  // Another clean tick emits no second recovery event.
  clock += 60_000;
  await instance.tick();
  assert.equal(instance.health().failing, null);

  assert.deepEqual(events, [
    { code: 'backup.scheduleSkipped', reason: 'network down' },
    { code: 'backup.scheduleSkipped', reason: 'storage ceiling' },
    { code: 'backup.scheduleRecovered' },
  ]);
});

/** In-memory S3 bucket for end-to-end scheduler and syncProfileToR2 tests. */
function fakeBucket(): { fetchImpl: typeof fetch; objects: Map<string, Buffer>; requests: { list: number; put: number; get: number; delete: number } } {
  const objects = new Map<string, Buffer>();
  const requests = { list: 0, put: 0, get: 0, delete: 0 };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = init?.method ?? 'GET';
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
    if (method === 'GET' && url.searchParams.get('list-type') === '2') {
      requests.list += 1;
      const prefix = url.searchParams.get('prefix') ?? '';
      const contents = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort()
        .map((name) => `<Contents><Key>${name}</Key><Size>${objects.get(name)?.byteLength ?? 0}</Size><LastModified>2026-09-14T00:00:00.000Z</LastModified><ETag>"e"</ETag></Contents>`).join('');
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`, { status: 200 });
    }
    if (method === 'PUT') {
      requests.put += 1;
      objects.set(key, Buffer.from(await new Response(init?.body ?? null).arrayBuffer()));
      return new Response('', { status: 200 });
    }
    if (method === 'GET') {
      requests.get += 1;
      const body = objects.get(key);
      return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response('<Error/>', { status: 404 });
    }
    if (method === 'DELETE') {
      requests.delete += 1;
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response('', { status: 200 });
  };
  return { fetchImpl, objects, requests };
}

async function createRealWorld(options: { now?: () => Date } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'stm-r2-sched-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataRoot = join(runtimePath, 'data', 'default-user');
  await mkdir(dataRoot, { recursive: true });
  const profile: Profile = {
    id: 'profile-1', name: 'Default', installationId: 'install-1', runtimePath,
    configPath: join(runtimePath, 'config.yaml'), dataPath: join(runtimePath, 'data'), layout: 'data',
    active: true, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', activatedAt: null,
  };
  const bucket = fakeBucket();
  const backups = new BackupStore({ paths, logger: () => undefined });
  await backups.setSchedule({ intervalMinutes: 0 });
  const r2 = new R2Manager({ paths, env: {}, logger: () => undefined, fetchImpl: bucket.fetchImpl, ...(options.now ? { now: options.now } : {}) });
  await r2.update({
    endpoint: 'https://account.r2.cloudflarestorage.com', bucket: 'stm-test-bucket',
    accessKeyId: 'access-key-1234', secretAccessKey: 'secret-key-5678', enabled: true,
  });
  const write = async (rel: string, body: string | Buffer): Promise<string> => {
    const target = rel.startsWith('_users/')
      ? join(runtimePath, 'data', rel.slice('_users/'.length))
      : join(dataRoot, rel);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
    return target;
  };
  return { root, runtimePath, dataRoot, profile, backups, r2, bucket, write };
}

test('a hot run whose previous snapshot is corrupt still backs up every file', async () => {
  const { profile, backups, r2, bucket, write } = await createRealWorld();
  await write('settings.json', '{"theme":"dark"}');
  await write('backgrounds/sunset.png', 'sunset-bytes');
  await write('User Avatars/me.png', 'avatar-bytes');
  await write('extensions/Helper/index.js', 'export {};');
  await syncProfileToR2({ profile, backups, r2, tier: 'hot' });

  // Corrupt the stored snapshot index so previousSnapshot() fails and returns null.
  const [first] = await r2.listSnapshots(profile.id);
  assert.ok(first);
  const snapKey = [...bucket.objects.keys()].find((key) => key.includes(first.id));
  assert.ok(snapKey);
  bucket.objects.set(snapKey, Buffer.from('not-gzip'));

  const result = await syncProfileToR2({ profile, backups, r2, tier: 'hot' });
  const latest = await r2.readSnapshot(profile.id, result.snapshot.id);
  assert.deepEqual(latest.files.map((file) => file.name).sort(), [
    'User Avatars/me.png',
    'backgrounds/sunset.png',
    'extensions/Helper/index.js',
    'settings.json',
  ]);
});

test('adding a background or avatar is sent on the very first hot run, while regenerable trees under _users are skipped', async () => {
  const { profile, backups, r2, write } = await createRealWorld();
  await write('settings.json', '{"a":1}');
  await write('backgrounds/forest.png', 'forest');
  await write('User Avatars/owner.png', 'owner');
  await write('thumbnails/skip.png', 'thumb');
  await write('_users/alice/chats/Bob/hi.jsonl', 'hi\n');
  await write('_users/alice/thumbnails/skip.png', 'alice-thumb');

  const result = await syncProfileToR2({ profile, backups, r2, tier: 'hot' });
  const latest = await r2.readSnapshot(profile.id, result.snapshot.id);
  assert.deepEqual(latest.files.map((file) => file.name).sort(), [
    'User Avatars/owner.png',
    '_users/alice/chats/Bob/hi.jsonl',
    'backgrounds/forest.png',
    'settings.json',
  ]);
  assert.equal(result.snapshot.contents?.backgrounds, 1);
  assert.equal(result.snapshot.contents?.chats, 1);
  assert.equal(result.snapshot.contents?.users, 2);
});

test('a locked file is carried from the previous snapshot, listed in missing, and does not spam duplicate snapshots', async () => {
  let clock = Date.parse('2026-09-14T00:00:00.000Z');
  const { profile, backups, r2, write } = await createRealWorld({ now: () => new Date(clock) });
  await write('settings.json', '{"v":1}');
  const lockedPath = await write('chats/Assistant/main.jsonl', 'line 1\n');

  const profiles = { getActive: async () => profile } as unknown as ProfileStore;
  const instance = new BackupScheduler({ backups, profiles, r2, logger: () => undefined, now: () => new Date(clock) });
  // Initial tick uploads both files (first cold pass).
  await instance.tick();
  assert.equal((await r2.listSnapshots(profile.id)).length, 1);
  const firstHash = (await r2.latestSnapshot(profile.id))?.files.find((f) => f.name === 'chats/Assistant/main.jsonl')?.chunks[0]?.hash;
  assert.ok(firstHash);

  // Lock the chat file (EBUSY on lstat) and edit settings.json so the fingerprint moves.
  clock += 10 * 60_000;
  await write('settings.json', '{"v":2}');
  const originalLstat = fs.lstat;
  let lstatFailures = 0;
  fs.lstat = (async (target: Parameters<typeof fs.lstat>[0], opts?: Parameters<typeof fs.lstat>[1]) => {
    if (String(target) === lockedPath) {
      lstatFailures += 1;
      const err = new Error('resource busy') as NodeJS.ErrnoException;
      err.code = 'EBUSY';
      throw err;
    }
    return await originalLstat(target, opts);
  }) as typeof fs.lstat;

  try {
    await instance.tick();
    assert.ok(lstatFailures >= 3, 'retried briefly before giving up');
    const afterLock = await r2.listSnapshots(profile.id);
    assert.equal(afterLock.length, 2);
    const snap = await r2.readSnapshot(profile.id, afterLock[0]!.id);
    // Carried from the previous snapshot so another device does not see a deletion.
    const carried = snap.files.find((file) => file.name === 'chats/Assistant/main.jsonl');
    assert.equal(carried?.chunks[0]?.hash, firstHash);
    assert.deepEqual(snap.contents?.missing, { count: 1, names: ['chats/Assistant/main.jsonl'] });
    assert.equal(await r2.newestMissing(), 1);
    // Fingerprint was NOT saved as sent because of missing files.
    assert.notEqual((await r2.getConfig()).lastFingerprint, await backups.fingerprint(profile));

    // One minute later: hot interval not elapsed, so tick does nothing.
    const failuresBefore = lstatFailures;
    clock += 60_000;
    await instance.tick();
    assert.equal(lstatFailures, failuresBefore);
    assert.equal((await r2.listSnapshots(profile.id)).length, 2);

    // Five minutes later (normal interval): retries, still locked, file list unchanged -> no duplicate snapshot written.
    clock += 5 * 60_000;
    await instance.tick();
    assert.ok(lstatFailures > failuresBefore);
    assert.equal((await r2.listSnapshots(profile.id)).length, 2);
  } finally {
    fs.lstat = originalLstat;
  }

  // Once unlocked, the next normal tick clears missing and saves the fingerprint.
  clock += 5 * 60_000;
  await instance.tick();
  const finalSnaps = await r2.listSnapshots(profile.id);
  assert.equal(finalSnaps.length, 3);
  assert.equal(finalSnaps[0]?.contents?.missing.count, 0);
  assert.equal(await r2.newestMissing(), 0);
  assert.equal((await r2.getConfig()).lastFingerprint, await backups.fingerprint(profile));
});

test('a file modified while keeping the same size and mtime is caught on a cold run', async () => {
  const { profile, backups, r2, write } = await createRealWorld();
  const target = await write('settings.json', '{"mode":"aaaa"}');
  const fixed = new Date('2026-09-14T12:00:00.000Z');
  await utimes(target, fixed, fixed);
  await syncProfileToR2({ profile, backups, r2, tier: 'hot' });

  // Rewrite with identical byte length and restore the exact previous mtime.
  await writeFile(target, '{"mode":"bbbb"}');
  await utimes(target, fixed, fixed);
  const after = await stat(target);
  assert.equal(Math.floor(after.mtimeMs), fixed.getTime());

  // Hot run trusts size+mtime and keeps the old hash.
  const hot = await syncProfileToR2({ profile, backups, r2, tier: 'hot' });
  const hotSnap = await r2.readSnapshot(profile.id, hot.snapshot.id);
  assert.equal((await r2.readBlob(hotSnap.files[0]!.chunks[0]!.hash)).toString('utf8'), '{"mode":"aaaa"}');

  // Cold run bypasses looksUnchanged, re-hashes the file, and sends the new bytes.
  const cold = await syncProfileToR2({ profile, backups, r2, tier: 'cold' });
  const coldSnap = await r2.readSnapshot(profile.id, cold.snapshot.id);
  assert.equal((await r2.readBlob(coldSnap.files[0]!.chunks[0]!.hash)).toString('utf8'), '{"mode":"bbbb"}');
});

test('when inventory fails to open the profile root, syncProfileToR2 rejects without uploading', async () => {
  const { profile, backups, r2, bucket } = await createRealWorld();
  const brokenBackups = {
    fingerprint: async () => 'fp',
    inventory: async () => { throw new Error('EACCES: cannot open profile root'); },
  } as unknown as BackupStore;
  await assert.rejects(() => syncProfileToR2({ profile, backups: brokenBackups, r2, tier: 'hot' }), /cannot open profile root/u);
  assert.equal(bucket.requests.put, 0);
});

test('a scheduled cold run reuses reconcile listing to re-upload an externally deleted chunk in one listing', async () => {
  let clock = Date.parse('2026-09-14T00:00:00.000Z');
  const { profile, backups, r2, bucket, write } = await createRealWorld({ now: () => new Date(clock) });
  await write('chats/Assistant/one.jsonl', 'keep me safe\n');
  const profiles = { getActive: async () => profile } as unknown as ProfileStore;
  const instance = new BackupScheduler({ backups, profiles, r2, logger: () => undefined, now: () => new Date(clock) });

  await instance.tick();
  const snap = await r2.latestSnapshot(profile.id);
  const hash = snap?.files[0]?.chunks[0]?.hash;
  assert.ok(hash);
  const blobObjectKey = [...bucket.objects.keys()].find((key) => key.endsWith(hash));
  assert.ok(blobObjectKey);

  // Seven days pass: both coldDue() and reconcileDue() are now true. Delete the blob externally.
  clock += 7 * 24 * 60 * 60 * 1000;
  bucket.objects.delete(blobObjectKey);
  const listsBefore = bucket.requests.list;
  await instance.tick();
  // One listing shared between reconcile and cold verification, and one for the
  // short list of device cards.
  assert.equal(bucket.requests.list - listsBefore, 2);
  assert.equal(bucket.objects.has(blobObjectKey), true);
  assert.equal((await r2.readBlob(hash)).toString('utf8'), 'keep me safe\n');
});

test('scheduler polls other devices at most every 5 minutes, fast-pushes only with other devices, and passes sillyTavernVersion', async () => {
  let clock = Date.parse('2026-10-01T00:00:00.000Z');
  const { profile, backups, r2, write } = await createRealWorld({ now: () => new Date(clock) });
  await r2.update({ hotIntervalMinutes: 30 });
  await write('chats/Assistant/one.jsonl', 'v1\n');

  const deviceChecks: Array<number | undefined> = [];
  let others: Array<{ id: string; label: string; at: string; profileId: string; snapshotId: string; sillyTavernVersion: string | null; fileCount: number; relation: 'same' }> = [];
  r2.devices = async (options = {}) => {
    deviceChecks.push(options.atMostEvery);
    return { thisDevice: { id: 'this-dev', label: 'This' }, others, ahead: null, checkedAt: new Date(clock).toISOString() };
  };

  const versionsPassed: Array<string | null | undefined> = [];
  const originalSync = r2.syncProfile.bind(r2);
  r2.syncProfile = async (input) => {
    versionsPassed.push(input.sillyTavernVersion);
    return await originalSync(input);
  };

  const profiles = { getActive: async () => profile } as unknown as ProfileStore;
  const instance = new BackupScheduler({
    backups, profiles, r2, logger: () => undefined,
    now: () => new Date(clock),
    sillyTavernVersion: async () => '1.13.4',
  });

  // First tick: polls devices with atMostEvery = 5 minutes and uploads initial snapshot with sillyTavernVersion.
  await instance.tick();
  assert.ok(deviceChecks.includes(5 * 60 * 1000), `expected 5-minute poll, got ${JSON.stringify(deviceChecks)}`);
  assert.deepEqual(versionsPassed, ['1.13.4']);

  // Alone (others.length === 0): pushNow does nothing and tick respects the 30-minute schedule.
  await write('chats/Assistant/one.jsonl', 'v2-alone\n');
  await instance.pushNow();
  assert.equal(versionsPassed.length, 1, 'pushNow must not upload when alone');
  clock += 2 * 60 * 1000;
  await instance.tick();
  assert.equal(versionsPassed.length, 1, 'alone keeps the user 30-minute schedule');

  // Another device appears: pushNow uploads immediately and passes sillyTavernVersion.
  others = [{ id: 'other-1', label: 'Phone', at: new Date(clock).toISOString(), profileId: 'p-other', snapshotId: 'snap-1', sillyTavernVersion: '1.13.4', fileCount: 1, relation: 'same' }];
  await instance.pushNow();
  assert.deepEqual(versionsPassed, ['1.13.4', '1.13.4']);

  // With another device present, a change after 1 minute uploads on tick without waiting 30 minutes.
  await write('chats/Assistant/one.jsonl', 'v3-shared\n');
  clock += 60 * 1000;
  await instance.tick();
  assert.deepEqual(versionsPassed, ['1.13.4', '1.13.4', '1.13.4']);
});

test('scheduler records store error codes on tick failure and supports manual failure/recovery updates', async () => {
  assert.equal(errorCodeOf(new R2Error('store_full', 'Storage is full')), 'store_full');
  assert.equal(errorCodeOf(Object.assign(new Error('missing'), { code: 'ENOENT' })), undefined);

  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  const backups = {
    isOperationRunning: () => false,
    send: sendNow,
    pruneCreated: async () => 0,
    fingerprint: async () => { throw new R2Error('store_refused', 'Storage refused access'); },
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath: tmpdir() }) } as unknown as ProfileStore;
  const r2 = {
    getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
  } as unknown as R2Manager;
  const instance = new BackupScheduler({ backups, profiles, r2, logger: () => undefined, now: () => new Date(clock) });

  await instance.tick();
  assert.deepEqual(instance.health().failing, {
    since: '2026-09-28T10:00:00.000Z',
    reason: 'Storage refused access',
    code: 'store_refused',
  });

  // Manual success clears the failure.
  instance.recordSuccess();
  assert.equal(instance.health().failing, null);

  // Manual failure sets failing state with its error code.
  clock += 30_000;
  instance.recordFailure('Storage is full', 'store_full');
  assert.deepEqual(instance.health().failing, {
    since: '2026-09-28T10:00:30.000Z',
    reason: 'Storage is full',
    code: 'store_full',
  });
});

test('a send stopped because other data is being put in place is no failure', async () => {
  const dataPath = await mkdtemp(join(tmpdir(), 'stm-stopped-send-'));
  const lines: string[] = [];
  const scheduler = new BackupScheduler({
    backups: {
      isOperationRunning: () => false,
      send: async () => { throw new R2Error('r2_upload_stopped', 'The upload was stopped'); },
      pruneCreated: async () => 0,
      fingerprint: async () => 'changed',
      getSchedule: async () => ({ intervalMinutes: 0 }),
      list: async () => [],
    } as unknown as BackupStore,
    profiles: { getActive: async () => ({ id: 'p1', name: 'Main', dataPath }) } as unknown as ProfileStore,
    r2: {
      getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
      coldDue: async () => false,
    } as unknown as R2Manager,
    logger: (line) => { lines.push(typeof line === 'string' ? line : line.message); },
  });
  await scheduler.tick();
  assert.equal(scheduler.health().failing, null);
  assert.deepEqual(lines, []);
});
