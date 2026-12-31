import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SCOPES } from '../../../packages/cloudflare/src/index.js';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { logEvent, type DevicesStatus, type Installation, type Job, type OtherDevice, type Profile, type R2SnapshotSummary, type RestoreLosses, type RestorePreview } from '../../../packages/contracts/src/index.js';
import { CloudflareConnection, GoogleConnection, R2Error, R2Manager, type R2Snapshot } from '../../../packages/r2/src/index.js';
import { blobKey, encodeBlob, encodeSnapshot, snapshotKey } from '../../../packages/r2/src/sync.js';
import { fakeCloudflare } from '../../../packages/r2/test/cloudflare-fake.js';
import { fakeGoogle } from '../../../packages/r2/test/google-fake.js';
import type { RuntimeManager } from '../../../packages/sillytavern-runtime/src/index.js';
import { ProfileStore } from '../../../packages/profiles/src/index.js';
import { BackupStore } from '../../../packages/backup/src/index.js';
import { CLOUDFLARE_CALLBACK_PATH, GOOGLE_CALLBACK_PATH, startManagerServer, type ManagerServer } from '../src/server.js';
import { withPause } from './fake-supervisor.js';

const PASSWORD = 'correct horse battery staple';
const GOOGLE_CLIENT = {
  clientId: 'client-id.apps.example',
  redirectUri: 'https://relay.example/oauth/google/callback',
  brokerUrl: 'https://broker.example',
};

function fakeBucket(): { fetchImpl: typeof fetch; objects: Map<string, Buffer> } {
  const objects = new Map<string, Buffer>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = init?.method ?? 'GET';
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
    if (method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const contents = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort()
        .map((name) => `<Contents><Key>${name}</Key><Size>${objects.get(name)?.byteLength ?? 0}</Size><LastModified>2026-10-01T00:00:00.000Z</LastModified><ETag>"e"</ETag></Contents>`).join('');
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`, { status: 200 });
    }
    if (method === 'PUT') { objects.set(key, Buffer.from(await new Response(init?.body ?? null).arrayBuffer())); return new Response('', { status: 200 }); }
    if (method === 'GET') {
      const body = objects.get(key);
      return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    }
    if (method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
    return new Response('', { status: 200 });
  };
  return { fetchImpl, objects };
}

async function putSnapshotInBucket(
  objects: Map<string, Buffer>,
  profileId: string,
  snapshotId: string,
  createdAt: string,
  entries: ReadonlyArray<{ readonly name: string; readonly content: string }>,
): Promise<R2Snapshot> {
  const files: R2Snapshot['files'][number][] = [];
  for (const entry of entries) {
    const raw = Buffer.from(entry.content, 'utf8');
    const hash = createHash('sha256').update(raw).digest('hex');
    objects.set(blobKey('sillytavern-manager/', hash), await encodeBlob(raw, true));
    files.push({
      name: entry.name,
      sizeBytes: raw.byteLength,
      mtimeMs: Date.parse(createdAt),
      chunks: [{ hash, offset: 0, length: raw.byteLength }],
    });
  }
  const snapshot: R2Snapshot = {
    schemaVersion: 1,
    id: snapshotId,
    createdAt,
    profileId,
    profileName: 'Default',
    layout: 'data',
    fingerprint: `fp-${snapshotId}`,
    files,
  };
  objects.set(snapshotKey('sillytavern-manager/', profileId, snapshotId), await encodeSnapshot(snapshot));
  return snapshot;
}

async function setupServer(options: {
  readonly connectR2?: boolean;
  readonly version?: string;
  readonly shutdownToken?: string;
  readonly supervisorEvents?: string[];
  readonly backupsRef?: { current?: BackupStore };
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'stm-devices-routes-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const staticRoot = join(root, 'panel');
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, 'index.html'), '<!doctype html><title>Manager panel</title>', 'utf8');

  const runtimePath = join(root, 'runtime');
  await mkdir(join(runtimePath, 'data', 'default-user', 'chats'), { recursive: true });
  await mkdir(join(runtimePath, 'data', 'default-user', 'characters'), { recursive: true });
  await mkdir(join(runtimePath, 'public', 'scripts', 'extensions', 'third-party'), { recursive: true });
  await writeFile(join(runtimePath, 'config.yaml'), 'port: 8000\nlisten: false\n', 'utf8');
  await writeFile(join(runtimePath, 'data', 'default-user', 'settings.json'), '{"theme":"local"}', 'utf8');
  await writeFile(join(runtimePath, 'data', 'default-user', 'chats', 'local-only.jsonl'), '{"mes":"mine"}\n', 'utf8');

  const activeInstall: Installation = {
    id: 'install-1',
    selector: 'release',
    resolvedRef: options.version ?? '1.13.5',
    channel: 'release',
    runtimePath,
    markerPath: join(runtimePath, '.stm-installed.json'),
    status: 'ready',
    progress: 100,
    step: 'Ready',
    error: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    activatedAt: '2026-10-01T00:00:00.000Z',
  };
  const runtime = {
    listInstallations: async () => [activeInstall],
    getActiveInstallation: async () => activeInstall,
    getInstallation: async (id: string) => id === activeInstall.id ? activeInstall : null,
    listVersions: async () => [],
    forget: async () => undefined,
  } as unknown as RuntimeManager;

  const profiles = new ProfileStore({ paths, logger: () => undefined });
  const profile: Profile = await profiles.ensureDefault({ installationId: activeInstall.id, runtimePath });
  // Ensure profile dataPath has our files (ProfileStore stores data-layout profiles under paths.profiles/<id>/data).
  await mkdir(join(profile.dataPath, 'default-user', 'chats'), { recursive: true });
  await mkdir(join(profile.dataPath, 'default-user', 'characters'), { recursive: true });
  await writeFile(profile.configPath, 'port: 8000\nlisten: false\n', 'utf8');
  await writeFile(join(profile.dataPath, 'default-user', 'settings.json'), '{"theme":"local"}', 'utf8');
  await writeFile(join(profile.dataPath, 'default-user', 'chats', 'local-only.jsonl'), '{"mes":"mine"}\n', 'utf8');

  const backups = new BackupStore({ paths, logger: () => undefined });
  if (options.backupsRef) options.backupsRef.current = backups;
  const bucket = fakeBucket();
  const r2 = new R2Manager({ paths, env: {}, logger: () => undefined, fetchImpl: bucket.fetchImpl });
  if (options.connectR2 !== false) {
    await r2.update({
      mode: 'keys',
      enabled: true,
      endpoint: 'https://account.r2.cloudflarestorage.com',
      bucket: 'stm-test-bucket',
      accessKeyId: 'access-key-1234',
      secretAccessKey: 'secret-key-5678',
      hotIntervalMinutes: 60,
    });
  }

  let procState: 'running' | 'stopped' = 'running';
  const events = options.supervisorEvents ?? [];
  let managerRef: ManagerServer | null = null;
  const readProcessState = (): { status: 'running' | 'stopped'; pid: number | null; runtimePath: string; installationId: string } => ({
    status: procState, pid: procState === 'running' ? 1234 : null, runtimePath, installationId: activeInstall.id,
  });
  const supervisor = withPause({
    getState: readProcessState,
    start: async () => { events.push('supervisor.start'); procState = 'running'; return readProcessState(); },
    stop: async (reason?: string) => {
      events.push(`supervisor.stop:${reason ?? 'none'}`);
      procState = 'stopped';
      if (reason === 'requested') managerRef?.logger(logEvent('sillytavern.stoppedRequested', '[sillytavern] stopped: requested'));
      return readProcessState();
    },
    restart: async () => { events.push('supervisor.restart'); procState = 'running'; return readProcessState(); },
    close: async () => undefined,
  });

  const manager = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    env: {
      STM_ADMIN_PASSWORD: PASSWORD,
      ...(options.shutdownToken ? { STM_SHUTDOWN_TOKEN: options.shutdownToken } : {}),
    },
    secureCookies: false,
    accessPort: 0,
    staticRoot,
    logger: () => undefined,
    runtime,
    profileStore: profiles,
    backupStore: backups,
    r2,
    supervisor,
    cloudflare: null,
    google: null,
  });
  managerRef = manager;
  const address = manager.server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;

  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  const cookie = /stm_session=[^;]+/u.exec(login.headers.get('set-cookie') ?? '')?.[0] ?? '';
  const csrf = (await login.json() as { session: { csrfToken: string } }).session.csrfToken;
  return { manager, base, cookie, csrf, r2, profile, backups, bucket, runtimePath, events };
}

async function waitForJob(base: string, cookie: string, jobId: string): Promise<Job> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fetch(`${base}/api/v1/jobs/${jobId}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const job = await response.json() as Job;
    if (job.state === 'succeeded' || job.state === 'failed' || job.state === 'canceled') return job;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

test('old /sync/* routes and owner/sync status fields are removed while /sync/push stays', async (t) => {
  const { manager, base, cookie, csrf } = await setupServer({ connectR2: false, shutdownToken: 'secret-token' });
  t.after(() => manager.close());

  const headers = { cookie, 'x-csrf-token': csrf, origin: base };
  assert.equal((await fetch(`${base}/api/v1/sync`, { headers })).status, 404);
  for (const route of ['/api/v1/sync/start', '/api/v1/sync/join', '/api/v1/sync/resume', '/api/v1/sync/leave', '/api/v1/sync/outcome/dismiss']) {
    assert.equal((await fetch(`${base}${route}`, { method: 'POST', headers })).status, 404, route);
  }

  // /sync/push requires the launcher shutdown token and still answers 202.
  assert.equal((await fetch(`${base}/api/v1/sync/push`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${base}/api/v1/sync/push`, { method: 'POST', headers: { 'x-stm-shutdown-token': 'secret-token' } })).status, 202);

  const status = await (await fetch(`${base}/api/v1/status`, { headers: { cookie } })).json() as Record<string, unknown>;
  assert.equal(status.devices, null);
  assert.equal('r2Owner' in status, false);
  assert.equal('sync' in status, false);
  assert.equal('syncOutcome' in status, false);
});

test('status polls r2.devices in background without awaiting, /devices respects check=1, and connecting R2 polls immediately', async (t) => {
  const { manager, base, cookie, csrf, r2 } = await setupServer({ connectR2: false });
  t.after(() => manager.close());

  const calls: Array<number | undefined> = [];
  let releaseBackground: (() => void) | null = null;
  const known: DevicesStatus = {
    thisDevice: { id: 'this', label: 'Desktop' },
    others: [{ id: 'phone-1', label: 'Pixel-7', at: '2026-10-01T12:00:00.000Z', profileId: 'p-phone', snapshotId: 'snap-1', sillyTavernVersion: '1.13.4', fileCount: 2, relation: 'newer' }],
    ahead: { id: 'phone-1', label: 'Pixel-7', at: '2026-10-01T12:00:00.000Z', profileId: 'p-phone', snapshotId: 'snap-1', sillyTavernVersion: '1.13.4', fileCount: 2, relation: 'newer' },
    checkedAt: '2026-10-01T12:00:00.000Z',
  };
  r2.devices = async (options = {}) => {
    calls.push(options.atMostEvery);
    if (options.atMostEvery === 30_000) {
      await new Promise<void>((resolve) => { releaseBackground = resolve; });
    }
    return known;
  };

  // Connecting R2 via PUT /api/v1/r2 polls immediately with atMostEvery: 0.
  const put = await fetch(`${base}/api/v1/r2`, {
    method: 'PUT',
    headers: { cookie, 'x-csrf-token': csrf, origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'keys', enabled: true, endpoint: 'https://account.r2.cloudflarestorage.com',
      bucket: 'stm-test-bucket', accessKeyId: 'access-key-1234', secretAccessKey: 'secret-key-5678',
    }),
  });
  assert.equal(put.status, 200);
  assert.deepEqual(calls, [0]);

  // GET /api/v1/status returns devices from memory and does not wait for the 30s background check.
  calls.length = 0;
  const statusRes = await fetch(`${base}/api/v1/status`, { headers: { cookie } });
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json() as { devices: DevicesStatus | null };
  assert.deepEqual(statusBody.devices, known);
  assert.deepEqual(calls, [undefined, 30_000]);
  assert.ok(releaseBackground, 'background poll is still in flight after /status already answered');
  (releaseBackground as () => void)();

  // GET /api/v1/devices reads memory; ?check=1 passes atMostEvery: 0.
  calls.length = 0;
  const mem = await (await fetch(`${base}/api/v1/devices`, { headers: { cookie } })).json() as { devices: DevicesStatus | null };
  assert.deepEqual(mem.devices, known);
  assert.deepEqual(calls, [undefined]);

  const checked = await (await fetch(`${base}/api/v1/devices?check=1`, { headers: { cookie } })).json() as { devices: DevicesStatus | null };
  assert.deepEqual(checked.devices, known);
  assert.deepEqual(calls, [undefined, 0]);
});

test('devices preview, take (skipping config.yaml and unholdable files, calling tookDevice before restart, undo, 409 busy, 404 unknown), and later', async (t) => {
  const backupsRef: { current?: BackupStore } = {};
  const events: string[] = [];
  const { manager, base, cookie, csrf, r2, profile, bucket } = await setupServer({ version: '1.13.5', supervisorEvents: events, backupsRef });
  t.after(() => manager.close());

  const badName = process.platform === 'win32'
    ? 'default-user/chats/con.txt'
    : 'default-user/chats/case-check.jsonl';
  const snapshotEntries = [
    { name: 'config.yaml', content: 'port: 9999\n' },
    { name: 'default-user/settings.json', content: '{"theme":"from-laptop"}' },
    { name: 'default-user/chats/laptop.jsonl', content: '{"mes":"from laptop"}\n' },
    ...(process.platform === 'win32'
      ? [
          { name: badName, content: 'forbidden on windows' },
          { name: 'default-user/characters/Hero.png', content: 'upper' },
          { name: 'default-user/characters/hero.png', content: 'lower' },
        ]
      : []),
  ];
  const remoteSnapshot = await putSnapshotInBucket(bucket.objects, 'p-laptop', 'snap-laptop-1', '2026-10-01T12:00:00.000Z', snapshotEntries);
  const laptop: OtherDevice = {
    id: 'dev-laptop',
    label: 'Laptop',
    at: remoteSnapshot.createdAt,
    profileId: 'p-laptop',
    snapshotId: remoteSnapshot.id,
    sillyTavernVersion: '1.13.4',
    fileCount: remoteSnapshot.files.length,
    relation: 'newer',
  };
  let putOffCalled: string | null = null;
  let devicesState: DevicesStatus = {
    thisDevice: { id: 'dev-this', label: 'Desktop' },
    others: [laptop],
    ahead: laptop,
    checkedAt: remoteSnapshot.createdAt,
  };
  r2.devices = async () => devicesState;
  r2.readDevice = async (id) => {
    if (id !== laptop.id) throw new R2Error('device_unknown', 'Unknown device');
    return { device: laptop, snapshot: remoteSnapshot };
  };
  r2.putOffDevice = async (id) => {
    putOffCalled = id;
    devicesState = { ...devicesState, ahead: null };
  };

  interface TookRecord {
    readonly device: OtherDevice;
    readonly snapshot: R2Snapshot;
    readonly unheld: readonly string[];
    readonly dataInPlace: boolean;
    readonly opRunning: boolean;
  }
  const tookBox: { current: TookRecord | null } = { current: null };
  r2.tookDevice = async (device, snapshot, unheld = []) => {
    events.push('r2.tookDevice');
    const settingsNow = await readFile(join(profile.dataPath, 'default-user', 'settings.json'), 'utf8');
    tookBox.current = {
      device,
      snapshot,
      unheld,
      dataInPlace: settingsNow === '{"theme":"from-laptop"}',
      opRunning: backupsRef.current?.isOperationRunning() ?? false,
    };
  };

  const headers = { cookie, 'x-csrf-token': csrf, origin: base, 'content-type': 'application/json' };
  const configBefore = await readFile(profile.configPath, 'utf8');

  // Unknown device returns 404 device_unknown.
  const unknown = await fetch(`${base}/api/v1/devices/no-such-device/preview`, { method: 'POST', headers, body: '{}' });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json() as { error: { code: string } }).error.code, 'device_unknown');

  // Preview includes device, hereVersion, and accurate replace losses (local-only.jsonl will be lost).
  const previewRes = await fetch(`${base}/api/v1/devices/dev-laptop/preview`, { method: 'POST', headers, body: '{}' });
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json() as RestorePreview & { losses: RestoreLosses; device: OtherDevice; hereVersion: string | null };
  assert.equal(preview.device.id, 'dev-laptop');
  assert.equal(preview.hereVersion, '1.13.5');
  assert.equal(preview.losses.files, 1, 'local-only.jsonl is reported as lost on replace');
  assert.equal(preview.files.some((file) => file.name === 'config.yaml'), false, 'config.yaml is excluded');

  // Later calls putOffDevice and returns updated devices.
  const laterRes = await fetch(`${base}/api/v1/devices/dev-laptop/later`, { method: 'POST', headers, body: '{}' });
  assert.equal(laterRes.status, 200);
  assert.equal(putOffCalled, 'dev-laptop');
  assert.equal((await laterRes.json() as { devices: DevicesStatus }).devices.ahead, null);

  // Take returns 202 with kind=restore and stepCode=device.taking, and rejects a concurrent second take with 409 backup_busy.
  events.length = 0;
  const takeRes = await fetch(`${base}/api/v1/devices/dev-laptop/take`, { method: 'POST', headers, body: JSON.stringify({ mode: 'replace' }) });
  assert.equal(takeRes.status, 202);
  const taken = await takeRes.json() as { jobId: string; job: Job };
  assert.equal(taken.job.kind, 'restore');
  assert.equal(taken.job.stepCode, 'device.taking');
  assert.deepEqual(taken.job.stepParams, { name: 'Laptop' });

  const busyRes = await fetch(`${base}/api/v1/devices/dev-laptop/take`, { method: 'POST', headers, body: JSON.stringify({ mode: 'replace' }) });
  assert.equal(busyRes.status, 409);
  assert.equal((await busyRes.json() as { error: { code: string } }).error.code, 'backup_busy');

  const finished = await waitForJob(base, cookie, taken.jobId);
  assert.equal(finished.state, 'succeeded', finished.error ?? 'take job failed');

  // Files are restored, config.yaml stayed untouched, tookDevice ran after data was in place and before restart/release.
  assert.equal(await readFile(join(profile.dataPath, 'default-user', 'settings.json'), 'utf8'), '{"theme":"from-laptop"}');
  assert.equal(await readFile(join(profile.dataPath, 'default-user', 'chats', 'laptop.jsonl'), 'utf8'), '{"mes":"from laptop"}\n');
  assert.equal(await readFile(profile.configPath, 'utf8'), configBefore, 'local config.yaml is preserved');
  assert.equal(configBefore.includes('9999'), false, 'remote port never overwrote local config.yaml');
  assert.ok(tookBox.current, 'tookDevice was called');
  const recorded = tookBox.current;
  assert.equal(recorded.device.id, 'dev-laptop');
  assert.equal(recorded.snapshot.id, 'snap-laptop-1');
  assert.equal(recorded.dataInPlace, true, 'data was already in place when tookDevice ran');
  assert.equal(recorded.opRunning, true, 'backup slot was still reserved so scheduler could not push before tookDevice');
  if (process.platform === 'win32') {
    assert.deepEqual(recorded.unheld, ['default-user/characters/hero.png', 'default-user/chats/con.txt']);
  }
  const tookIndex = events.indexOf('r2.tookDevice');
  const startIndex = events.indexOf('supervisor.start');
  assert.ok(tookIndex >= 0 && startIndex > tookIndex, `expected tookDevice before supervisor.start, got ${JSON.stringify(events)}`);

  // Undo puts this device's earlier data back.
  const undoRes = await fetch(`${base}/api/v1/backups/kept/restore`, { method: 'POST', headers, body: '{}' });
  assert.equal(undoRes.status, 202);
  const undoJob = await waitForJob(base, cookie, (await undoRes.json() as { jobId: string }).jobId);
  assert.equal(undoJob.state, 'succeeded', undoJob.error ?? 'undo job failed');
  assert.equal(await readFile(join(profile.dataPath, 'default-user', 'settings.json'), 'utf8'), '{"theme":"local"}');
  assert.equal(await readFile(join(profile.dataPath, 'default-user', 'chats', 'local-only.jsonl'), 'utf8'), '{"mes":"mine"}\n');
});

test('restoring a snapshot matching another device current snapshotId calls tookDevice; an older snapshot does not', async (t) => {
  const { manager, base, cookie, csrf, r2, bucket } = await setupServer();
  t.after(() => manager.close());

  const currentSnap = await putSnapshotInBucket(bucket.objects, 'p-phone', 'snap-current', '2026-10-01T12:00:00.000Z', [
    { name: 'default-user/settings.json', content: '{"from":"phone-current"}' },
  ]);
  const olderSnap = await putSnapshotInBucket(bucket.objects, 'p-phone', 'snap-older', '2026-10-01T10:00:00.000Z', [
    { name: 'default-user/settings.json', content: '{"from":"phone-older"}' },
  ]);
  const phone: OtherDevice = {
    id: 'dev-phone',
    label: 'Phone',
    at: currentSnap.createdAt,
    profileId: 'p-phone',
    snapshotId: currentSnap.id,
    sillyTavernVersion: '1.13.5',
    fileCount: 1,
    relation: 'newer',
  };
  r2.devices = async () => ({ thisDevice: { id: 'dev-this', label: 'Desktop' }, others: [phone], ahead: phone, checkedAt: currentSnap.createdAt });
  const tookIds: string[] = [];
  r2.tookDevice = async (_device, snapshot) => { tookIds.push(snapshot.id); };

  const headers = { cookie, 'x-csrf-token': csrf, origin: base, 'content-type': 'application/json' };

  const currentRes = await fetch(`${base}/api/v1/r2/snapshots/${currentSnap.id}/restore`, {
    method: 'POST', headers, body: JSON.stringify({ mode: 'replace', profileId: 'p-phone' }),
  });
  assert.equal(currentRes.status, 202);
  const currentJob = await waitForJob(base, cookie, (await currentRes.json() as { jobId: string }).jobId);
  assert.equal(currentJob.state, 'succeeded', currentJob.error ?? 'current snapshot restore failed');
  assert.deepEqual(tookIds, ['snap-current']);

  const olderRes = await fetch(`${base}/api/v1/r2/snapshots/${olderSnap.id}/restore`, {
    method: 'POST', headers, body: JSON.stringify({ mode: 'replace', profileId: 'p-phone' }),
  });
  assert.equal(olderRes.status, 202);
  const olderJob = await waitForJob(base, cookie, (await olderRes.json() as { jobId: string }).jobId);
  assert.equal(olderJob.state, 'succeeded', olderJob.error ?? 'older snapshot restore failed');
  assert.deepEqual(tookIds, ['snap-current'], 'older snapshot does not call tookDevice');
});

test('POST /api/v1/r2/restore uses newestForRecovery(profile.id) and calls tookDevice, and manual /r2/sync passes sillyTavernVersion', async (t) => {
  const { manager, base, cookie, csrf, r2, profile, bucket } = await setupServer({ version: '1.13.9' });
  t.after(() => manager.close());

  const remoteSnap = await putSnapshotInBucket(bucket.objects, 'p-other', 'snap-recover', '2026-10-01T12:00:00.000Z', [
    { name: 'default-user/settings.json', content: '{"from":"recovered"}' },
  ]);
  const summary: R2SnapshotSummary = {
    id: remoteSnap.id,
    profileId: remoteSnap.profileId,
    createdAt: remoteSnap.createdAt,
    indexBytes: 100,
    fileCount: 1,
    dataBytes: 20,
  };
  const otherDevice: OtherDevice = {
    id: 'dev-other',
    label: 'Workstation',
    at: remoteSnap.createdAt,
    profileId: remoteSnap.profileId,
    snapshotId: remoteSnap.id,
    sillyTavernVersion: '1.13.9',
    fileCount: 1,
    relation: 'newer',
  };

  let exceptSeen: string | undefined;
  (r2 as unknown as { newestForRecovery: (except?: string) => Promise<R2SnapshotSummary | null> }).newestForRecovery = async (except) => {
    exceptSeen = except;
    return summary;
  };
  r2.devices = async () => ({ thisDevice: { id: 'dev-this', label: 'Desktop' }, others: [otherDevice], ahead: otherDevice, checkedAt: remoteSnap.createdAt });
  const took: string[] = [];
  r2.tookDevice = async (device, snap) => { took.push(`${device.id}:${snap.id}`); };

  const headers = { cookie, 'x-csrf-token': csrf, origin: base, 'content-type': 'application/json' };
  const res = await fetch(`${base}/api/v1/r2/restore`, { method: 'POST', headers, body: '{}' });
  assert.equal(res.status, 202);
  for (let i = 0; i < 100 && took.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(exceptSeen, profile.id);
  assert.deepEqual(took, ['dev-other:snap-recover']);
  assert.equal(await readFile(join(profile.dataPath, 'default-user', 'settings.json'), 'utf8'), '{"from":"recovered"}');

  // Wait for the r2Fetch job to settle before starting manual /r2/sync.
  for (let i = 0; i < 100; i += 1) {
    const active = await (await fetch(`${base}/api/v1/jobs/active`, { headers: { cookie } })).json() as { job: Job | null };
    if (!active.job) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  let syncVersion: string | null | undefined;
  const origSync = r2.syncProfile.bind(r2);
  r2.syncProfile = async (input) => {
    syncVersion = input.sillyTavernVersion;
    return await origSync(input);
  };
  const syncRes = await fetch(`${base}/api/v1/r2/sync`, { method: 'POST', headers, body: '{}' });
  assert.equal(syncRes.status, 202);
  const syncJob = await waitForJob(base, cookie, (await syncRes.json() as { jobId: string }).jobId);
  assert.equal(syncJob.state, 'succeeded', syncJob.error ?? 'sync job failed');
  assert.equal(syncVersion, '1.13.9');
});

test('fast push on /sync/push, stop, and close adopts shared extensions and runs only when other devices exist', async (t) => {
  const { manager, base, cookie, csrf, r2, profile, runtimePath } = await setupServer({ shutdownToken: 'push-secret' });
  let closed = false;
  t.after(async () => { if (!closed) await manager.close(); });

  let others: OtherDevice[] = [];
  r2.devices = async () => ({ thisDevice: { id: 'this', label: 'Desktop' }, others, ahead: null, checkedAt: '2026-10-01T00:00:00.000Z' });
  let syncCalls = 0;
  const origSync = r2.syncProfile.bind(r2);
  r2.syncProfile = async (input) => {
    const result = await origSync(input);
    syncCalls += 1;
    return result;
  };

  // Alone: /sync/push does not push.
  assert.equal((await fetch(`${base}/api/v1/sync/push`, { method: 'POST', headers: { 'x-stm-shutdown-token': 'push-secret' } })).status, 202);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(syncCalls, 0);

  // Add another device: /sync/push uploads immediately.
  others = [{ id: 'other-1', label: 'Phone', at: '2026-10-01T00:00:00.000Z', profileId: 'p-other', snapshotId: 's1', sillyTavernVersion: '1.13.5', fileCount: 1, relation: 'same' }];
  assert.equal((await fetch(`${base}/api/v1/sync/push`, { method: 'POST', headers: { 'x-stm-shutdown-token': 'push-secret' } })).status, 202);
  for (let i = 0; i < 60 && syncCalls < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(syncCalls, 1);

  // Place a "for all users" extension in runtimePath; stopping SillyTavern adopts it before pushing.
  const settledAt = new Date(Date.now() - 30_000);
  const extDir = join(runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'my-ext');
  await mkdir(extDir, { recursive: true });
  await writeFile(join(extDir, 'manifest.json'), '{"display_name":"My Ext"}', 'utf8');
  await writeFile(join(extDir, 'index.js'), 'console.log("hi");\n', 'utf8');
  await utimes(join(extDir, 'manifest.json'), settledAt, settledAt);
  await utimes(extDir, settledAt, settledAt);
  const stopRes = await fetch(`${base}/api/v1/process/stop`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf, origin: base },
  });
  assert.equal(stopRes.status, 200);
  for (let i = 0; i < 60 && syncCalls < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(syncCalls, 2);
  assert.ok((await stat(join(profile.dataPath, 'default-user', 'extensions', 'my-ext', 'index.js'))).isFile());

  // Closing the manager also adopts shared extensions and pushes final changes.
  const closeExt = join(runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'close-ext');
  await mkdir(closeExt, { recursive: true });
  await writeFile(join(closeExt, 'manifest.json'), '{"display_name":"Close Ext"}', 'utf8');
  await writeFile(join(closeExt, 'index.js'), 'console.log("bye");\n', 'utf8');
  await utimes(join(closeExt, 'manifest.json'), settledAt, settledAt);
  await utimes(closeExt, settledAt, settledAt);
  closed = true;
  await manager.close();
  assert.equal(syncCalls, 3);
  assert.ok((await stat(join(profile.dataPath, 'default-user', 'extensions', 'close-ext', 'index.js'))).isFile());
});

test('Google disconnect keeps the grant other devices use, revokes only with the backups deleted, and refuses deleteBackups with 409 other_devices when others exist', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-google-disc-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const staticRoot = join(root, 'panel');
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, 'index.html'), '<!doctype html><title>Manager panel</title>', 'utf8');
  const fake = fakeGoogle({ email: 'owner@example.com' });
  const google = new GoogleConnection({ paths, client: GOOGLE_CLIENT, fetchImpl: fake.fetchImpl, sleep: async () => undefined });
  const manager = await startManagerServer({
    host: '127.0.0.1', port: 0, paths, env: { STM_ADMIN_PASSWORD: PASSWORD }, secureCookies: false, accessPort: 0, staticRoot,
    logger: () => undefined, cloudflare: null, google,
  });
  t.after(() => manager.close());
  const address = manager.server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;

  const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = /stm_session=[^;]+/u.exec(login.headers.get('set-cookie') ?? '')?.[0] ?? '';
  const csrf = (await login.json() as { session: { csrfToken: string } }).session.csrfToken;
  const headers = { cookie, 'x-csrf-token': csrf, origin: base, 'content-type': 'application/json' };

  const connectDrive = async (): Promise<void> => {
    const start = await fetch(`${base}/api/v1/r2/google/connect`, { method: 'POST', headers });
    const url = new URL((await start.json() as { url: string }).url);
    const code = fake.issueCode(url.searchParams.get('code_challenge') ?? '', 'owner@example.com');
    const cb = await fetch(`${base}${GOOGLE_CALLBACK_PATH}?${new URLSearchParams({ state: url.searchParams.get('state') ?? '', code }).toString()}`, { redirect: 'manual', headers: { cookie } });
    assert.equal(cb.headers.get('location'), '/?google=connected#data');
  };

  await connectDrive();

  // Delete backups refused with 409 other_devices when other devices exist.
  manager.r2.devices = async () => ({
    thisDevice: { id: 'this', label: 'This' },
    others: [
      { id: 'd1', label: 'Laptop', at: '2026-10-01T00:00:00.000Z', profileId: 'p1', snapshotId: 's1', sillyTavernVersion: null, fileCount: 1, relation: 'same' },
      { id: 'd2', label: 'Phone', at: '2026-10-01T00:00:00.000Z', profileId: 'p2', snapshotId: 's2', sillyTavernVersion: null, fileCount: 1, relation: 'same' },
    ],
    ahead: null,
    checkedAt: '2026-10-01T00:00:00.000Z',
  });
  const refused = await fetch(`${base}/api/v1/r2/google/disconnect`, { method: 'POST', headers, body: JSON.stringify({ deleteBackups: true }) });
  assert.equal(refused.status, 409);
  const refusedBody = await refused.json() as { error: { code: string; message: string; details?: { devices?: string[] } } };
  assert.equal(refusedBody.error.code, 'other_devices');
  assert.match(refusedBody.error.message, /Laptop/u);
  assert.match(refusedBody.error.message, /Phone/u);
  assert.deepEqual(refusedBody.error.details?.devices, ['Laptop', 'Phone']);

  // Disconnect while other devices remain -> forgetThisDevice returns false -> revoke is false (0 revokes).
  manager.r2.forgetThisDevice = async () => false;
  const keepGrant = await fetch(`${base}/api/v1/r2/google/disconnect`, { method: 'POST', headers, body: '{}' });
  assert.equal(keepGrant.status, 200);
  assert.equal(fake.calls.revoke, 0);

  // Alone as far as storage says, but a device that has just signed in has no
  // card there yet, so the grant is still kept.
  await connectDrive();
  manager.r2.forgetThisDevice = async () => true;
  const revokeGrant = await fetch(`${base}/api/v1/r2/google/disconnect`, { method: 'POST', headers, body: '{}' });
  assert.equal(revokeGrant.status, 200);
  assert.equal(fake.calls.revoke, 0);
});

test('Cloudflare disconnect passes revoke: alone from forgetThisDevice', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-cf-disc-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const staticRoot = join(root, 'panel');
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, 'index.html'), '<!doctype html><title>Manager panel</title>', 'utf8');
  const fake = await fakeCloudflare({});
  const cloudflare = new CloudflareConnection({
    paths,
    client: { clientId: 'client-1', redirectUri: 'http://localhost:7860/oauth/cloudflare/callback', scopes: Object.values(DEFAULT_SCOPES) },
    fetchImpl: fake.fetchImpl,
    sleep: async () => undefined,
  });
  const revokeArgs: Array<boolean | undefined> = [];
  const origDisconnect = cloudflare.disconnect.bind(cloudflare) as (options?: { readonly revoke?: boolean }) => Promise<{ revoked: boolean; workerKeyRemoved: boolean; workerRemoved: boolean }>;
  (cloudflare as unknown as { disconnect: (options?: { readonly revoke?: boolean }) => Promise<{ revoked: boolean; workerKeyRemoved: boolean; workerRemoved: boolean }> }).disconnect = async (options) => {
    revokeArgs.push(options?.revoke);
    return await origDisconnect(options);
  };

  const manager = await startManagerServer({
    host: '127.0.0.1', port: 0, paths, env: { STM_ADMIN_PASSWORD: PASSWORD }, secureCookies: false, accessPort: 0, staticRoot,
    logger: () => undefined, cloudflare, google: null,
  });
  t.after(() => manager.close());
  const address = manager.server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;

  const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = /stm_session=[^;]+/u.exec(login.headers.get('set-cookie') ?? '')?.[0] ?? '';
  const csrf = (await login.json() as { session: { csrfToken: string } }).session.csrfToken;
  const headers = { cookie, 'x-csrf-token': csrf, origin: base };

  const connectCf = async (): Promise<void> => {
    const start = await fetch(`${base}/api/v1/r2/cloudflare/connect`, { method: 'POST', headers });
    const state = new URL((await start.json() as { url: string }).url).searchParams.get('state') ?? '';
    const cb = await fetch(`${base}${CLOUDFLARE_CALLBACK_PATH}?${new URLSearchParams({ state, code: 'good-code' }).toString()}`, { redirect: 'manual', headers: { cookie } });
    assert.equal(cb.headers.get('location'), '/?cloudflare=connected#data');
  };

  await connectCf();
  manager.r2.forgetThisDevice = async () => false;
  assert.equal((await fetch(`${base}/api/v1/r2/cloudflare/disconnect`, { method: 'POST', headers })).status, 200);

  await connectCf();
  manager.r2.forgetThisDevice = async () => true;
  assert.equal((await fetch(`${base}/api/v1/r2/cloudflare/disconnect`, { method: 'POST', headers })).status, 200);

  assert.deepEqual(revokeArgs, [false, true]);
});
