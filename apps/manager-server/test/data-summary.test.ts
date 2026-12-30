import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSummary, Installation, ProcessState, Profile } from '../../../packages/contracts/src/index.js';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { BackupStore } from '../../../packages/backup/src/index.js';
import type { RuntimeManager } from '../../../packages/sillytavern-runtime/src/index.js';
import { DataSummaryCache } from '../src/data-summary.js';
import { startManagerServer, type ManagerServer } from '../src/server.js';
import { StateStore } from '../src/state.js';
import { withPause } from './fake-supervisor.js';

function serverUrl(manager: ManagerServer): string {
  const address = manager.server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

function cookieFrom(response: Response): string {
  const header = response.headers.get('set-cookie');
  assert.ok(header);
  const match = /stm_session=[^;]+/u.exec(header);
  assert.ok(match);
  return match[0];
}

async function signIn(base: string, password = 'correct horse battery staple'): Promise<{ cookie: string; csrfToken: string }> {
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { session: { csrfToken: string } };
  return { cookie: cookieFrom(response), csrfToken: body.session.csrfToken };
}

function fakeProfile(id: string): Profile {
  const now = new Date().toISOString();
  return {
    id, name: id, installationId: 'install-1', runtimePath: '/tmp/rt',
    configPath: '/tmp/config.yaml', dataPath: `/tmp/${id}`, layout: 'data',
    active: true, createdAt: now, updatedAt: now, activatedAt: now,
  };
}

test('DataSummaryCache returns zeros with no profile, caches within TTL, coalesces concurrent reads, and invalidates cleanly', async () => {
  let clock = 1_000;
  const cache = new DataSummaryCache({ ttlMs: 5_000, now: () => clock });

  assert.deepEqual(await cache.get(null, async () => { throw new Error('must not read'); }), { chats: 0, characters: 0, sizeBytes: 0 });

  let reads = 0;
  let releaseFirst: ((value: DataSummary) => void) | null = null;
  const profileA = fakeProfile('profile-a');
  const readSlow = async (): Promise<DataSummary> => {
    reads += 1;
    if (reads === 1) {
      return await new Promise<DataSummary>((resolve) => { releaseFirst = resolve; });
    }
    return { chats: reads, characters: reads * 2, sizeBytes: reads * 100 };
  };

  // Three concurrent requests coalesce into one disk walk.
  const pending = Promise.all([
    cache.get(profileA, readSlow),
    cache.get(profileA, readSlow),
    cache.get(profileA, readSlow),
  ]);
  assert.equal(reads, 1);
  releaseFirst!({ chats: 10, characters: 4, sizeBytes: 4096 });
  const results = await pending;
  assert.deepEqual(results, [
    { chats: 10, characters: 4, sizeBytes: 4096 },
    { chats: 10, characters: 4, sizeBytes: 4096 },
    { chats: 10, characters: 4, sizeBytes: 4096 },
  ]);

  // Within TTL, cached result is served without walking again.
  clock += 4_000;
  assert.deepEqual(await cache.get(profileA, readSlow), { chats: 10, characters: 4, sizeBytes: 4096 });
  assert.equal(reads, 1);

  // Past TTL, walks again.
  clock += 2_000;
  assert.deepEqual(await cache.get(profileA, readSlow), { chats: 2, characters: 4, sizeBytes: 200 });
  assert.equal(reads, 2);

  // Switching profile misses cache immediately.
  const profileB = fakeProfile('profile-b');
  assert.deepEqual(await cache.get(profileB, readSlow), { chats: 3, characters: 6, sizeBytes: 300 });
  assert.equal(reads, 3);

  // Invalidation clears cache and drops an in-flight walk started before invalidate().
  let releaseStale: ((value: DataSummary) => void) | null = null;
  cache.invalidate();
  const staleWalk = cache.get(profileA, async () => await new Promise<DataSummary>((resolve) => { releaseStale = resolve; }));
  cache.invalidate();
  releaseStale!({ chats: 999, characters: 999, sizeBytes: 999 });
  await staleWalk;
  assert.deepEqual(await cache.get(profileA, readSlow), { chats: 4, characters: 8, sizeBytes: 400 });
});

test('BackupStore.summarize matches BackupContents chat and character counts exactly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-summary-match-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  const defaultUser = join(dataPath, 'default-user');
  const bobUser = join(dataPath, 'bob');
  const configPath = join(runtimePath, 'config.yaml');

  await mkdir(join(defaultUser, 'chats', 'Ann'), { recursive: true });
  await mkdir(join(defaultUser, 'group chats'), { recursive: true });
  await mkdir(join(defaultUser, 'characters', 'nested'), { recursive: true });
  await mkdir(join(bobUser, 'chats', 'Cat'), { recursive: true });
  await mkdir(join(bobUser, 'characters'), { recursive: true });
  await mkdir(join(dataPath, '_storage'), { recursive: true });

  const files: Array<[string, string]> = [
    [join(defaultUser, 'chats', 'Ann', '1.jsonl'), '{"msg":"a"}\n'],
    [join(defaultUser, 'chats', 'Ann', '2.jsonl'), '{"msg":"b"}\n'],
    [join(defaultUser, 'chats', 'Ann', 'note.txt'), 'not a chat'],
    [join(defaultUser, 'group chats', 'g.jsonl'), '{"group":true}\n'],
    [join(defaultUser, 'characters', 'Ann.png'), 'png-bytes-1'],
    [join(defaultUser, 'characters', 'nested', 'not-top-level.png'), 'ignored-as-char'],
    [join(defaultUser, 'settings.json'), '{"theme":"dark"}'],
    [join(bobUser, 'chats', 'Cat', '1.jsonl'), '{"msg":"bob"}\n'],
    [join(bobUser, 'characters', 'Cat.png'), 'png-bytes-2'],
    [join(dataPath, '_storage', 'users.json'), '["default-user","bob"]'],
    [configPath, 'listen: false\n'],
  ];
  let expectedBytes = 0;
  for (const [filePath, body] of files) {
    await writeFile(filePath, body, 'utf8');
    expectedBytes += Buffer.byteLength(body, 'utf8');
  }
  // Symlinks are skipped just as backups skip them.
  try {
    await symlink(join(defaultUser, 'settings.json'), join(defaultUser, 'characters', 'link.png'));
  } catch {
    // Windows without symlink privilege: skip only the symlink fixture.
  }

  const now = new Date().toISOString();
  const profile: Profile = {
    id: 'p1', name: 'Default', installationId: 'i1', runtimePath, configPath, dataPath,
    layout: 'data', active: true, createdAt: now, updatedAt: now, activatedAt: now,
  };
  const store = new BackupStore({ paths, logger: () => undefined });
  const [summary, manifest] = await Promise.all([store.summarize(profile), store.create(profile)]);

  assert.equal(summary.chats, manifest.contents?.chats);
  assert.equal(summary.characters, manifest.contents?.characters);
  assert.equal(summary.chats, 4);
  assert.equal(summary.characters, 2);
  assert.equal(summary.sizeBytes, expectedBytes);
});

test('BackupStore.summarize counts 3000 files quickly using only readdir and stat', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-summary-3000-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  const defaultUser = join(dataPath, 'default-user');
  const chatDir = join(defaultUser, 'chats', 'Hero');
  const charDir = join(defaultUser, 'characters');
  const miscDir = join(defaultUser, 'backgrounds');
  await mkdir(chatDir, { recursive: true });
  await mkdir(charDir, { recursive: true });
  await mkdir(miscDir, { recursive: true });

  const payload = '1234567890';
  const writes: Promise<void>[] = [];
  for (let i = 0; i < 1000; i += 1) {
    writes.push(writeFile(join(chatDir, `c-${i}.jsonl`), payload, 'utf8'));
    writes.push(writeFile(join(charDir, `ch-${i}.png`), payload, 'utf8'));
    writes.push(writeFile(join(miscDir, `bg-${i}.jpg`), payload, 'utf8'));
  }
  await Promise.all(writes);

  const now = new Date().toISOString();
  const profile: Profile = {
    id: 'p-3000', name: 'Big', installationId: 'i1', runtimePath,
    configPath: join(runtimePath, 'config.yaml'), dataPath, layout: 'data',
    active: true, createdAt: now, updatedAt: now, activatedAt: now,
  };
  const store = new BackupStore({ paths, logger: () => undefined });
  const summary = await store.summarize(profile);
  assert.deepEqual(summary, { chats: 1000, characters: 1000, sizeBytes: 3000 * payload.length });
});

test('GET /api/v1/data/summary requires auth, summarizes active profile, and invalidates on profile switch and restore', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-summary-http-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const now = new Date().toISOString();
  const installation: Installation = {
    id: 'install-1', selector: 'latest', resolvedRef: '1.13.4', channel: 'release',
    runtimePath, markerPath: join(runtimePath, '.stm-installation.json'),
    status: 'ready', progress: 100, step: 'Installation ready', error: null,
    createdAt: now, updatedAt: now, activatedAt: now,
  };
  const fakeRuntime = {
    listVersions: async () => [],
    listInstallations: async () => [installation],
    getActiveInstallation: async () => installation,
    getInstallation: async (id: string) => id === installation.id ? installation : null,
  } as unknown as RuntimeManager;
  const processState: ProcessState = { status: 'stopped', installationId: null, profileId: null, pid: null, startedAt: null, error: null };
  const fakeSupervisor = withPause({
    getState: () => processState,
    start: async () => processState,
    stop: async () => processState,
    restart: async () => processState,
    close: async () => undefined,
  });
  const manager = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    store: new StateStore({ paths }),
    env: { STM_ADMIN_PASSWORD: 'correct horse battery staple' },
    secureCookies: false,
    accessPort: 0,
    runtime: fakeRuntime,
    supervisor: fakeSupervisor,
    // Long TTL so only explicit invalidation can refresh within the test.
    dataSummaryTtlMs: 60_000,
    logger: () => undefined,
  });
  t.after(() => manager.close());
  const base = serverUrl(manager);

  assert.equal((await fetch(`${base}/api/v1/data/summary`)).status, 401);

  const auth = await signIn(base);
  const headers = { cookie: auth.cookie, 'x-csrf-token': auth.csrfToken, 'content-type': 'application/json' };
  const readSummary = async (): Promise<DataSummary> => {
    const res = await fetch(`${base}/api/v1/data/summary`, { headers: { cookie: auth.cookie } });
    assert.equal(res.status, 200);
    return (await res.json() as { summary: DataSummary }).summary;
  };

  // Empty active profile returns zeros.
  assert.deepEqual(await readSummary(), { chats: 0, characters: 0, sizeBytes: 0 });

  // Populate active profile, create a second profile and switch to verify invalidation.
  const firstProfile = await manager.profiles.getActive();
  assert.ok(firstProfile);
  await mkdir(join(firstProfile.dataPath, 'default-user', 'chats', 'Alice'), { recursive: true });
  await mkdir(join(firstProfile.dataPath, 'default-user', 'characters'), { recursive: true });
  await writeFile(join(firstProfile.dataPath, 'default-user', 'chats', 'Alice', '1.jsonl'), '{"hi":1}\n', 'utf8');
  await writeFile(join(firstProfile.dataPath, 'default-user', 'characters', 'Alice.png'), 'avatar', 'utf8');

  // Create a backup of firstProfile (1 chat, 1 character) before mutating it.
  const backup = await manager.backups.create(firstProfile);

  // Create a second profile with 2 chats and switch to it -> invalidates cache immediately.
  const secondProfile = await manager.profiles.create({ name: 'Second', installationId: installation.id, runtimePath });
  await mkdir(join(secondProfile.dataPath, 'default-user', 'chats', 'Bob'), { recursive: true });
  await writeFile(join(secondProfile.dataPath, 'default-user', 'chats', 'Bob', '1.jsonl'), '{"hi":1}\n', 'utf8');
  await writeFile(join(secondProfile.dataPath, 'default-user', 'chats', 'Bob', '2.jsonl'), '{"hi":2}\n', 'utf8');

  const switched = await fetch(`${base}/api/v1/profiles/${secondProfile.id}/activate`, { method: 'POST', headers });
  assert.equal(switched.status, 200);
  const secondSummary = await readSummary();
  assert.equal(secondSummary.chats, 2);
  assert.equal(secondSummary.characters, 0);

  // Switch back to firstProfile, add another chat, read (cached as 2 chats), then restore backup (1 chat).
  assert.equal((await fetch(`${base}/api/v1/profiles/${firstProfile.id}/activate`, { method: 'POST', headers })).status, 200);
  await writeFile(join(firstProfile.dataPath, 'default-user', 'chats', 'Alice', '2.jsonl'), '{"hi":2}\n', 'utf8');
  const beforeRestore = await readSummary();
  assert.equal(beforeRestore.chats, 2);
  assert.equal(beforeRestore.characters, 1);

  const restoreRes = await fetch(`${base}/api/v1/backups/${backup.id}/restore`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ mode: 'replace' }),
  });
  assert.equal(restoreRes.status, 202);
  const { jobId } = await restoreRes.json() as { jobId: string };
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const job = await (await fetch(`${base}/api/v1/jobs/${jobId}`, { headers: { cookie: auth.cookie } })).json() as { state: string; error?: string };
    if (job.state === 'succeeded') break;
    if (job.state === 'failed') throw new Error(job.error ?? 'restore failed');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  // Even with a 60s TTL, restore invalidated the summary cache so 1 chat is returned immediately.
  const afterRestore = await readSummary();
  assert.equal(afterRestore.chats, 1);
  assert.equal(afterRestore.characters, 1);
});

test('GET /api/v1/data/summary returns zeros when no profile exists', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-summary-none-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const manager = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    store: new StateStore({ paths }),
    env: { STM_ADMIN_PASSWORD: 'correct horse battery staple' },
    secureCookies: false,
    accessPort: 0,
    profileStore: {
      filling: false,
      getActive: async () => null,
      ensureWaiting: async () => null,
      list: async () => [],
      peek: async () => [],
      removeLegacySnapshots: async () => undefined,
      settle: async () => undefined,
      close: async () => undefined,
    } as unknown as ManagerServer['profiles'],
    logger: () => undefined,
  });
  t.after(() => manager.close());
  const base = serverUrl(manager);
  const auth = await signIn(base);

  const res = await fetch(`${base}/api/v1/data/summary`, { headers: { cookie: auth.cookie } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { summary: { chats: 0, characters: 0, sizeBytes: 0 } });
});
