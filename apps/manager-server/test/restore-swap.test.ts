import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupError, BackupStore, type RestoreOptions } from '../../../packages/backup/src/index.js';
import type { Installation, KeptData, LogEvent, LogLine, Profile } from '../../../packages/contracts/src/index.js';
import { isLogEvent } from '../../../packages/contracts/src/index.js';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import type { R2Manager } from '../../../packages/r2/src/index.js';
import type { R2Snapshot } from '../../../packages/r2/src/sync.js';
import type { RuntimeManager } from '../../../packages/sillytavern-runtime/src/index.js';
import { withPause } from './fake-supervisor.js';
import { restoreSnapshotInPlace } from '../src/r2-restore.js';
import { restoreWithProcess, RestoreRollbackError, startManagerServer } from '../src/server.js';

const dataProfile: Profile = {
  id: 'p1',
  name: 'Main',
  installationId: 'install-1',
  runtimePath: join(tmpdir(), 'rt'),
  configPath: join(tmpdir(), 'p1', 'config.yaml'),
  dataPath: tmpdir(),
  layout: 'data',
  active: true,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  activatedAt: '2026-09-01T00:00:00.000Z',
};

const sampleKept: KeptData = {
  profileId: 'p1',
  keptAt: '2026-09-02T00:00:00.000Z',
  fileCount: 12,
  sizeBytes: 4096,
  undone: false,
};

function makeSwapHarness(options: {
  exchangeError?: unknown;
  settleError?: Error;
  settled?: 'finished' | 'discarded';
  writeFailsBeforeSwap?: Error;
  kept?: KeptData | null;
} = {}) {
  const events: string[] = [];
  const steps: Array<{ progress: number; code: string }> = [];
  let running = true;
  let heldCount = 0;
  let reservedCount = 0;
  let safetyCreated = 0;
  const backups = {
    saving: false,
    hold: () => {
      heldCount += 1;
      events.push('hold');
      return () => { heldCount -= 1; events.push('unhold'); };
    },
    reserve: () => {
      reservedCount += 1;
      events.push('reserve');
      return () => { reservedCount -= 1; events.push('unreserve'); };
    },
    estimate: async () => ({ incomingBytes: 1024, junkBytes: 0, junkFiles: 0, freedBytes: 0 }),
    kept: async () => options.kept === undefined ? sampleKept : options.kept,
    dropKept: async () => false,
    settleKept: async () => {
      events.push('settleKept');
      if (options.settleError) throw options.settleError;
      return options.settled ?? 'discarded';
    },
    reclassifyAsScheduled: async (id: string) => { events.push(`reclassify:${id}`); },
    createSafetyCopy: async () => {
      safetyCreated += 1;
      events.push(`createSafetyCopy:running=${String(running)}`);
      return { id: 'safety-1', name: 'Main_before-restore.zip' };
    },
    restore: async (_profile: Profile, _archivePath: string, restoreOptions: RestoreOptions) => {
      events.push(`write:running=${String(running)}:hasSwap=${String(typeof restoreOptions.swap === 'function')}`);
      restoreOptions.onProgress?.({ completed: 1, total: 2 });
      if (options.writeFailsBeforeSwap) throw options.writeFailsBeforeSwap;
      assert.ok(restoreOptions.swap, 'swap callback must be passed');
      await restoreOptions.swap(async () => {
        events.push(`exchange:running=${String(running)}`);
        if (options.exchangeError) throw options.exchangeError;
      });
      return { fileCount: 2, totalBytes: 1024, recognized: true, files: [], layout: 'data' as const };
    },
  } as unknown as BackupStore;

  const supervisor = withPause({
    stop: async () => { running = false; events.push('stop'); return { status: 'stopped' }; },
    start: async () => { running = true; events.push('start'); return { status: 'running' }; },
    getState: () => ({ status: running ? 'running' : 'stopped' }),
  });

  const onProgress = (progress: number, step: LogEvent) => {
    steps.push({ progress, code: step.code });
  };

  return {
    backups,
    supervisor,
    events,
    steps,
    onProgress,
    safetyCreated: () => safetyCreated,
    heldCount: () => heldCount,
    reservedCount: () => reservedCount,
  };
}

test('swap restore keeps SillyTavern running during write, pauses only to exchange, and returns kept data', async () => {
  const h = makeSwapHarness();
  const result = await restoreWithProcess({
    profile: dataProfile,
    backups: h.backups,
    archivePath: '/archives/a.zip',
    backupId: 'b1',
    mode: 'replace',
    supervisor: h.supervisor,
    onProgress: h.onProgress,
  });

  assert.equal(h.safetyCreated(), 0);
  assert.equal(result.safetySnapshot, null);
  assert.deepEqual(result.kept, sampleKept);
  assert.equal(h.heldCount(), 0);
  assert.equal(h.reservedCount(), 0);
  assert.deepEqual(h.events, [
    'hold',
    'reserve',
    'write:running=true:hasSwap=true',
    'stop',
    'exchange:running=false',
    'start',
    'unhold',
    'unreserve',
  ]);
  assert.deepEqual(h.steps, [
    { progress: 5, code: 'job.restoringData' },
    { progress: 45, code: 'job.restoringFiles' },
    { progress: 87, code: 'job.stoppingSillyTavern' },
    { progress: 89, code: 'job.swappingData' },
    { progress: 92, code: 'job.startingSillyTavern' },
    { progress: 100, code: 'job.restoreComplete' },
  ]);
});

test('stopping or failing before swap never pauses SillyTavern and rethrows the original error', async () => {
  const stopError = new BackupError('operation_canceled', 'The operation was stopped');
  const h = makeSwapHarness({ writeFailsBeforeSwap: stopError });
  await assert.rejects(
    () => restoreWithProcess({
      profile: dataProfile,
      backups: h.backups,
      archivePath: '/archives/a.zip',
      mode: 'replace',
      supervisor: h.supervisor,
    }),
    (error: unknown) => error === stopError,
  );
  assert.equal(h.events.includes('stop'), false);
  assert.equal(h.events.includes('start'), false);
  assert.equal(h.reservedCount(), 0);
});

test('an error during swap always resumes SillyTavern and rethrows the original error', async () => {
  const swapError = new Error('rename failed');
  const h = makeSwapHarness({ exchangeError: swapError });
  await assert.rejects(
    () => restoreWithProcess({
      profile: dataProfile,
      backups: h.backups,
      archivePath: '/archives/a.zip',
      mode: 'replace',
      supervisor: h.supervisor,
    }),
    (error: unknown) => error === swapError,
  );
  assert.deepEqual(h.events, [
    'reserve',
    'write:running=true:hasSwap=true',
    'stop',
    'exchange:running=false',
    'start',
    'unreserve',
  ]);
});

test('an exchange put back by settleKept starts SillyTavern and reports the failure', async () => {
  const stuck = new BackupError('exchange_stuck', 'directories stuck halfway');
  const h = makeSwapHarness({ exchangeError: stuck });
  await assert.rejects(
    () => restoreWithProcess({
      profile: dataProfile,
      backups: h.backups,
      archivePath: '/archives/a.zip',
      mode: 'replace',
      supervisor: h.supervisor,
    }),
    (error: unknown) => error === stuck,
  );
  assert.deepEqual(h.events, [
    'reserve',
    'write:running=true:hasSwap=true',
    'stop',
    'exchange:running=false',
    'settleKept',
    'start',
    'unreserve',
  ]);
});

test('an exchange completed by settleKept is a restore that worked', async () => {
  const h = makeSwapHarness({ exchangeError: new BackupError('exchange_stuck', 'directories stuck halfway'), settled: 'finished' });
  await restoreWithProcess({ profile: dataProfile, backups: h.backups, archivePath: '/archives/a.zip', mode: 'replace', supervisor: h.supervisor });
  assert.ok(h.events.indexOf('settleKept') < h.events.indexOf('start'));
});

test('exchange_stuck whose settleKept fails throws RestoreRollbackError and still releases pause', async () => {
  const stuck = new BackupError('exchange_stuck', 'directories stuck halfway');
  const h = makeSwapHarness({ exchangeError: stuck, settleError: new Error('EPERM') });
  await assert.rejects(
    () => restoreWithProcess({
      profile: dataProfile,
      backups: h.backups,
      archivePath: '/archives/a.zip',
      mode: 'replace',
      supervisor: h.supervisor,
    }),
    RestoreRollbackError,
  );
  assert.deepEqual(h.events, [
    'reserve',
    'write:running=true:hasSwap=true',
    'stop',
    'exchange:running=false',
    'settleKept',
    'start',
    'unreserve',
  ]);
});

test('safetyCopy option writes a safety ZIP while SillyTavern stays running and returns it', async () => {
  const h = makeSwapHarness();
  const result = await restoreWithProcess({
    profile: dataProfile,
    backups: h.backups,
    archivePath: '/archives/a.zip',
    mode: 'replace',
    safetyCopy: true,
    supervisor: h.supervisor,
  });
  assert.equal(result.safetySnapshot?.id, 'safety-1');
  assert.deepEqual(result.kept, sampleKept);
  assert.deepEqual(h.events, [
    'reserve',
    'createSafetyCopy:running=true',
    'write:running=true:hasSwap=true',
    'stop',
    'exchange:running=false',
    'start',
    'unreserve',
  ]);
});

test('restoreSnapshotInPlace forwards swap alongside checkpoint, recheck and onStatus', async () => {
  const seen: RestoreOptions[] = [];
  const swap: NonNullable<RestoreOptions['swap']> = async (exchange) => { await exchange(); };
  const checkpoint = async () => undefined;
  const recheck = async () => undefined;
  const onStatus = () => undefined;
  const backups = {
    restoreFiles: async (_profile: Profile, options: RestoreOptions) => {
      seen.push(options);
      return { fileCount: 0, totalBytes: 0, recognized: true, files: [], layout: 'data' as const };
    },
  } as unknown as BackupStore;
  const r2 = { readBlob: async () => Buffer.alloc(0) } as unknown as R2Manager;
  const snapshot: R2Snapshot = {
    schemaVersion: 1, id: 's1', createdAt: '2026-09-01T00:00:00.000Z',
    profileId: 'p1', profileName: 'Main', layout: 'data', fingerprint: 'fp', files: [],
  };
  await restoreSnapshotInPlace({ profile: dataProfile, r2, backups, snapshot, mode: 'replace', swap, checkpoint, recheck, onStatus });
  const seenOptions = seen[0];
  assert.ok(seenOptions);
  assert.equal(seenOptions.swap, swap);
  assert.equal(seenOptions.checkpoint, checkpoint);
  assert.equal(seenOptions.recheck, recheck);
  assert.equal(seenOptions.onStatus, onStatus);
});

async function startTestServer(t: test.TestContext, options: {
  withInstallation?: boolean;
  kept?: KeptData | null;
  exchangeError?: unknown;
  settleResult?: 'nothing' | 'finished' | 'discarded';
  settleError?: Error;
  busy?: boolean;
  onCreateSafetyCopy?: () => void;
  onKeep?: (id: string, purpose: string) => void;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'stm-swap-api-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const now = new Date().toISOString();
  const installation: Installation = {
    id: 'install-1', selector: 'latest', resolvedRef: '1.2.3', channel: 'release',
    runtimePath, markerPath: join(runtimePath, '.stm-installation.json'),
    status: 'ready', progress: 100, step: 'Installation ready', error: null,
    createdAt: now, updatedAt: now, activatedAt: now,
  };
  const fakeRuntime = {
    listVersions: async () => [],
    listInstallations: async () => options.withInstallation === false ? [] : [installation],
    getActiveInstallation: async () => options.withInstallation === false ? null : installation,
    getInstallation: async (id: string) => options.withInstallation !== false && id === installation.id ? installation : null,
    activateInstallation: async () => installation,
  } as unknown as RuntimeManager;

  const logs: LogLine[] = [];
  const store = new BackupStore({ paths, logger: (line) => logs.push(line) });
  let currentKept: KeptData | null = options.kept ?? null;
  let forceBusy = options.busy ?? false;
  let exchangeCalls = 0;
  let settleCalls = 0;
  let dropCalls = 0;

  const origIsRunning = store.isOperationRunning.bind(store);
  const origCreateSafety = store.createSafetyCopy.bind(store);
  const origKeep = store.keep.bind(store);

  store.isOperationRunning = () => forceBusy || origIsRunning();
  store.kept = async () => currentKept;
  store.dropKept = async () => {
    dropCalls += 1;
    if (!currentKept) return false;
    currentKept = null;
    return true;
  };
  store.exchangeKept = async () => {
    exchangeCalls += 1;
    if (options.exchangeError) throw options.exchangeError;
    if (!currentKept) throw new BackupError('nothing_kept', 'There is no earlier data to put back');
    currentKept = { ...currentKept, undone: !currentKept.undone };
    return currentKept;
  };
  store.settleKept = async () => {
    settleCalls += 1;
    if (options.settleError) throw options.settleError;
    return options.settleResult ?? 'nothing';
  };
  store.createSafetyCopy = async (profile, opts) => {
    options.onCreateSafetyCopy?.();
    return origCreateSafety(profile, opts);
  };
  store.keep = async (id, purpose) => {
    options.onKeep?.(id, purpose);
    return origKeep(id, purpose);
  };

  let starts = 0;
  let stops = 0;
  const supervisor = withPause({
    stop: async () => { stops += 1; return { status: 'stopped' }; },
    start: async () => { starts += 1; return { status: 'running' }; },
    getState: () => ({ status: 'running' }),
  });
  // `close` is awaited when the server shuts down.
  (supervisor as unknown as { close: () => Promise<void> }).close = async () => undefined;

  const manager = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    env: { STM_ADMIN_PASSWORD: 'correct horse battery staple' },
    secureCookies: false,
    accessPort: 0,
    runtime: fakeRuntime,
    backupStore: store,
    supervisor,
    logger: (line) => logs.push(line),
  });
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${manager.port}`;
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'correct horse battery staple' }),
  });
  const cookie = /stm_session=[^;]+/.exec(login.headers.get('set-cookie') ?? '')?.[0] ?? '';
  const csrf = (await login.json() as { session: { csrfToken: string } }).session.csrfToken;
  const headers = { cookie, 'x-csrf-token': csrf };

  return {
    base,
    headers,
    manager,
    store,
    logs,
    setBusy: (value: boolean) => { forceBusy = value; },
    setKept: (value: KeptData | null) => { currentKept = value; },
    counts: () => ({ exchangeCalls, settleCalls, dropCalls, starts, stops }),
  };
}

async function waitForJob(base: string, cookie: string, jobId: string): Promise<{ state: string; stepCode?: string; error: string | null }> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const job = await (await fetch(`${base}/api/v1/jobs/${jobId}`, { headers: { cookie } })).json() as { state: string; stepCode?: string; error: string | null };
    if (job.state !== 'running') return job;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 15));
  }
  throw new Error('job did not finish');
}

test('kept API supports GET, POST restore (202, 404, 409), and DELETE (200, 409)', async (t) => {
  const env = await startTestServer(t, { kept: null });

  // GET when nothing kept.
  const empty = await fetch(`${env.base}/api/v1/backups/kept`, { headers: { cookie: env.headers.cookie } });
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { kept: null });

  // POST restore when nothing kept -> 404 nothing_kept.
  const missing = await fetch(`${env.base}/api/v1/backups/kept/restore`, { method: 'POST', headers: env.headers });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json() as { error: { code: string } }).error.code, 'nothing_kept');

  // Populate kept data -> GET returns it.
  env.setKept(sampleKept);
  const present = await fetch(`${env.base}/api/v1/backups/kept`, { headers: { cookie: env.headers.cookie } });
  assert.equal(present.status, 200);
  assert.deepEqual(await present.json(), { kept: sampleKept });

  // Busy -> POST and DELETE both return 409.
  env.setBusy(true);
  assert.equal((await fetch(`${env.base}/api/v1/backups/kept/restore`, { method: 'POST', headers: env.headers })).status, 409);
  assert.equal((await fetch(`${env.base}/api/v1/backups/kept`, { method: 'DELETE', headers: env.headers })).status, 409);
  env.setBusy(false);

  // POST restore -> 202 and completes exchange with pause/resume.
  const before = env.counts();
  const undone = await fetch(`${env.base}/api/v1/backups/kept/restore`, { method: 'POST', headers: env.headers });
  assert.equal(undone.status, 202);
  const { jobId, job } = await undone.json() as { jobId: string; job: { stepCode: string } };
  assert.equal(job.stepCode, 'job.undoing');
  const finished = await waitForJob(env.base, env.headers.cookie, jobId);
  assert.equal(finished.state, 'succeeded');
  assert.equal(env.counts().exchangeCalls, before.exchangeCalls + 1);
  assert.equal(env.counts().stops, before.stops + 1);
  assert.equal(env.counts().starts, before.starts + 1);

  // DELETE removes kept data.
  const removed = await fetch(`${env.base}/api/v1/backups/kept`, { method: 'DELETE', headers: env.headers });
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { removed: true });
  const removedAgain = await fetch(`${env.base}/api/v1/backups/kept`, { method: 'DELETE', headers: env.headers });
  assert.equal(removedAgain.status, 200);
  assert.deepEqual(await removedAgain.json(), { removed: false });
});

test('POST /api/v1/backups/kept/restore refuses a waiting profile with 409 installation_required', async (t) => {
  const env = await startTestServer(t, { withInstallation: false, kept: sampleKept });
  const response = await fetch(`${env.base}/api/v1/backups/kept/restore`, { method: 'POST', headers: env.headers });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { error: { code: string } }).error.code, 'installation_required');
});

test('POST /api/v1/backups/kept/restore handles exchange_stuck when settleKept fails', async (t) => {
  const env = await startTestServer(t, {
    kept: sampleKept,
    exchangeError: new BackupError('exchange_stuck', 'stuck'),
    settleError: new Error('cannot rename'),
  });
  const response = await fetch(`${env.base}/api/v1/backups/kept/restore`, { method: 'POST', headers: env.headers });
  assert.equal(response.status, 202);
  const { jobId } = await response.json() as { jobId: string };
  const finished = await waitForJob(env.base, env.headers.cookie, jobId);
  assert.equal(finished.state, 'failed');
  assert.equal(finished.stepCode, 'job.rollbackFailed');
});

test('keepSafetyFor creates a safety ZIP and keeps it for the requested purpose on a swap restore', async (t) => {
  let safetyCalls = 0;
  const keptPurposes: Array<{ id: string; purpose: string }> = [];
  const env = await startTestServer(t, {
    kept: sampleKept,
    onCreateSafetyCopy: () => { safetyCalls += 1; },
    onKeep: (id, purpose) => { keptPurposes.push({ id, purpose }); },
  });
  const active = await env.manager.profiles.getActive();
  assert.ok(active);
  const userDir = join(active.dataPath, 'default-user');
  await mkdir(join(userDir, 'chats'), { recursive: true });
  await writeFile(join(userDir, 'settings.json'), '{"v":1}', 'utf8');
  const uploaded = await env.store.create(active, { name: 'from-termux.zip' });
  await writeFile(join(userDir, 'settings.json'), '{"v":2}', 'utf8');

  const response = await fetch(`${env.base}/api/v1/backups/${uploaded.id}/restore`, {
    method: 'POST',
    headers: { ...env.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'replace', keepSafetyFor: 'before-termux' }),
  });
  assert.equal(response.status, 202);
  const { jobId } = await response.json() as { jobId: string };
  const finished = await waitForJob(env.base, env.headers.cookie, jobId);
  assert.equal(finished.state, 'succeeded');
  assert.equal(safetyCalls, 1);
  assert.equal(keptPurposes.length, 1);
  assert.equal(keptPurposes[0]?.purpose, 'before-termux');
});

test('switching profiles does not create a safety copy and returns safetySnapshot: null', async (t) => {
  let safetyCalls = 0;
  const env = await startTestServer(t, { onCreateSafetyCopy: () => { safetyCalls += 1; } });
  const created = await fetch(`${env.base}/api/v1/profiles`, {
    method: 'POST',
    headers: { ...env.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Second' }),
  });
  assert.equal(created.status, 201);
  const second = await created.json() as { id: string };

  const switched = await fetch(`${env.base}/api/v1/profiles/${second.id}/activate`, {
    method: 'POST',
    headers: env.headers,
  });
  assert.equal(switched.status, 200);
  const body = await switched.json() as { profile: { id: string }; safetySnapshot: unknown };
  assert.equal(body.profile.id, second.id);
  assert.equal(body.safetySnapshot, null);
  assert.equal(safetyCalls, 0);
});

test('startup runs settleKept for data profiles, logs outcomes, and survives errors', async (t) => {
  const finishedEnv = await startTestServer(t, { settleResult: 'finished' });
  assert.ok(finishedEnv.counts().settleCalls >= 1);
  assert.ok(finishedEnv.logs.some((line) => isLogEvent(line) && line.code === 'backup.settledFinished'));

  const discardedEnv = await startTestServer(t, { settleResult: 'discarded' });
  assert.ok(discardedEnv.logs.some((line) => isLogEvent(line) && line.code === 'backup.settledDiscarded'));

  const failingEnv = await startTestServer(t, { settleError: new Error('disk hiccup') });
  assert.ok(failingEnv.logs.some((line) => isLogEvent(line) && line.code === 'backup.settleKeptFailed'));
});
