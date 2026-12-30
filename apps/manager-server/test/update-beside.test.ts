import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupStore } from '../../../packages/backup/src/index.js';
import { isLogEvent, logEvent, type Installation, type Job, type LogLine, type ProcessState, type Profile } from '../../../packages/contracts/src/index.js';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { INSTALL_CANCELED, type BeforeInstallReport, type InstallOptions, type InstallationProgress, type RuntimeManager } from '../../../packages/sillytavern-runtime/src/index.js';
import { INSTALL_BESIDE_BYTES } from '../src/headroom.js';
import { SaverMode } from '../src/saver.js';
import { startManagerServer, type ManagerServer } from '../src/server.js';
import type { Pause, ProcessSupervisor } from '../src/supervisor.js';

const PASSWORD = 'correct horse battery staple';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeInstallation(id: string, ref: string, runtimePath: string, status: Installation['status'] = 'ready'): Installation {
  const now = '2026-10-01T00:00:00.000Z';
  return {
    id,
    selector: ref,
    resolvedRef: ref,
    channel: 'release',
    runtimePath,
    markerPath: join(runtimePath, '.stm-installation.json'),
    status,
    progress: status === 'ready' ? 100 : 0,
    step: status === 'ready' ? 'Installation ready' : 'Installation failed',
    error: status === 'failed' ? 'failed' : null,
    createdAt: now,
    updatedAt: now,
    activatedAt: status === 'ready' ? now : null,
  };
}

/**
 * Stand-in supervisor that tracks `wanted` the same way ProcessSupervisor does:
 * a stopped process stays stopped across pause/resume({ evenAfterCrash: true }),
 * while a running or crashed process restarts when resumed.
 */
function createTrackingSupervisor(options: {
  initialStatus?: ProcessState['status'];
  initialWanted?: boolean;
  onStop?: (reason: string) => Promise<void> | void;
  onStart?: () => Promise<ProcessState> | ProcessState;
} = {}) {
  let wanted = options.initialWanted ?? (options.initialStatus !== 'stopped');
  let holds = 0;
  let due = false;
  let state: ProcessState = {
    status: options.initialStatus ?? 'running',
    installationId: null,
    profileId: null,
    pid: (options.initialStatus ?? 'running') === 'running' ? 42 : null,
    startedAt: (options.initialStatus ?? 'running') === 'running' ? '2026-10-01T00:00:00.000Z' : null,
    error: null,
  };
  let pauseCalls = 0;
  let resumeCalls = 0;
  let startCalls = 0;
  let stopCalls = 0;

  const start = async (): Promise<ProcessState> => {
    startCalls += 1;
    wanted = true;
    if (holds > 0) { due = true; return { ...state }; }
    state = options.onStart
      ? await options.onStart()
      : { ...state, status: 'running', pid: 42, startedAt: new Date().toISOString(), error: null };
    return { ...state };
  };

  const stop = async (reason = 'requested'): Promise<ProcessState> => {
    stopCalls += 1;
    wanted = false;
    due = false;
    await options.onStop?.(reason);
    state = { ...state, status: 'stopped', pid: null, error: null };
    return { ...state };
  };

  const supervisor = {
    getState: () => ({ ...state }),
    start,
    stop,
    restart: async () => { await stop('restart'); return start(); },
    close: async () => undefined,
    pause: async (reason: string): Promise<Pause> => {
      pauseCalls += 1;
      holds += 1;
      if (state.status === 'running' || state.status === 'starting') {
        due = true;
        await options.onStop?.(reason);
        state = { ...state, status: 'stopped', pid: null, error: null };
      }
      let held = true;
      return {
        resume: async (resumeOptions: { evenAfterCrash?: boolean; stayOff?: boolean } = {}) => {
          resumeCalls += 1;
          if (!held) return { ...state };
          held = false;
          holds -= 1;
          if (resumeOptions.evenAfterCrash && wanted) due = true;
          if (holds > 0) return { ...state };
          const shouldStart = due && wanted && !resumeOptions.stayOff;
          due = false;
          return shouldStart ? start() : { ...state };
        },
      };
    },
  } as unknown as ProcessSupervisor;

  return {
    supervisor,
    counts: () => ({ pauseCalls, resumeCalls, startCalls, stopCalls }),
    setState: (next: ProcessState) => { state = next; },
  };
}

async function signIn(base: string): Promise<{ cookie: string; csrf: string; headers: Record<string, string> }> {
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  const cookie = /stm_session=[^;]+/.exec(login.headers.get('set-cookie') ?? '')?.[0] ?? '';
  const csrf = (await login.json() as { session: { csrfToken: string } }).session.csrfToken;
  return { cookie, csrf, headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' } };
}

async function installationById(h: { readonly base: string; readonly auth: { readonly cookie: string } }, id: string): Promise<Installation> {
  const { installations } = await (await fetch(`${h.base}/api/v1/installations`, { headers: { cookie: h.auth.cookie } })).json() as { installations: Installation[] };
  const found = installations.find((installation) => installation.id === id);
  assert.ok(found);
  return found;
}

async function waitForJob(base: string, cookie: string, jobId: string): Promise<Job> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await fetch(`${base}/api/v1/jobs/${jobId}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const job = await response.json() as Job;
    if (job.state !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`job ${jobId} did not finish`);
}

async function startHarness(t: test.TestContext, options: {
  runtime: RuntimeManager;
  supervisor?: ProcessSupervisor;
  backupStore?: BackupStore;
  saver?: SaverMode;
  diskSpace?: (path: string) => Promise<number | null>;
  env?: NodeJS.ProcessEnv;
  root?: string;
  autoStart?: boolean;
}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'stm-update-beside-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root, ...options.env } });
  const logs: LogLine[] = [];
  if (options.autoStart === false) {
    await mkdir(paths.state, { recursive: true });
    await writeFile(join(paths.state, 'manager-state.json'), JSON.stringify({
      schemaVersion: 1,
      managerVersion: '1.0.0',
      installId: 'test-install-id',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      adminPasswordHash: null,
      setupAcceptedAt: null,
      termsVersion: '2026-09-01',
      telemetryNoticeVersion: '2026-09-01',
      autoStartSillyTavern: false,
    }), 'utf8');
  }
  const manager: ManagerServer = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    env: { STM_ADMIN_PASSWORD: PASSWORD, ...options.env },
    secureCookies: false,
    accessPort: 0,
    runtime: options.runtime,
    ...(options.supervisor ? { supervisor: options.supervisor } : {}),
    ...(options.backupStore ? { backupStore: options.backupStore } : {}),
    ...(options.saver ? { saver: options.saver } : {}),
    ...(options.diskSpace ? { diskSpace: options.diskSpace } : {}),
    logger: (line) => logs.push(line),
  });
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${manager.port}`;
  const auth = await signIn(base);
  return { root, paths, manager, base, auth, logs };
}

test('beside update follows copy -> stop -> rebind -> handOver -> start -> keep, keeps job running during start, and rejects cancel after takeOver', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-beside-order-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const oldPath = paths.runtime;
  const newPath = `${paths.runtime}-2`;
  await mkdir(oldPath, { recursive: true });
  await mkdir(newPath, { recursive: true });

  const oldInstall = makeInstallation('install-1', '1.0.0', oldPath);
  const newInstall = makeInstallation('install-2', '2.0.0', newPath);
  let active: Installation = oldInstall;
  const events: string[] = [];
  const reportedSteps: Array<{ progress: number; code: string }> = [];
  const startGate = deferred<void>();
  const startingEntered = deferred<void>();
  const takeOverDone = deferred<void>();
  const finishInstall = deferred<void>();

  const tracking = createTrackingSupervisor({
    initialStatus: 'running',
    onStop: (reason) => { events.push(`stop:${reason}`); },
    onStart: async () => {
      events.push(`start:${active.id}`);
      startingEntered.resolve();
      await startGate.promise;
      return { status: 'running', installationId: active.id, profileId: null, pid: 99, startedAt: new Date().toISOString(), error: null };
    },
  });

  const backupStore = new BackupStore({ paths, logger: () => undefined });
  backupStore.createSafetyCopy = async (_profile, opts) => {
    assert.ok(opts?.signal, 'safety copy receives the install abort signal');
    assert.equal(opts.kind, 'before-switch');
    events.push(`safetyCopy:running=${String(tracking.supervisor.getState().status === 'running')}`);
    return {
      schemaVersion: 1, id: 'safety-1', name: 'Main_before-switch.zip', createdAt: new Date().toISOString(),
      profileId: _profile.id, profileName: _profile.name, layout: _profile.layout,
      sizeBytes: 10, checksumSha256: 'abc', fileCount: 1, source: 'created', kind: 'before-switch',
    };
  };

  let handOverPath: string | null = null;
  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => [oldInstall, newInstall],
    getActiveInstallation: async () => active,
    getInstallation: async (id: string) => id === oldInstall.id ? oldInstall : id === newInstall.id ? newInstall : null,
    tidyInstallations: async () => undefined,
    handOverCompiled: async (dataPath: string) => { handOverPath = dataPath; events.push('handOver'); },
    keepInstallation: async () => { events.push('keep'); },
    revertInstallation: async () => { events.push('revert'); return oldInstall; },
    queueInstall: (
      _selector: string,
      onProgress?: (progress: InstallationProgress) => void,
      takeOver?: (report: BeforeInstallReport) => Promise<void>,
      _signal?: AbortSignal,
      options?: InstallOptions,
    ) => {
      const promise = (async (): Promise<Installation> => {
        const useBeside = await options?.beside?.() ?? false;
        events.push(`beside:${String(useBeside)}`);
        onProgress?.({ status: 'downloading', progress: 40, step: logEvent('install.downloading', 'Downloading 2.0.0', { ref: '2.0.0' }) });
        await takeOver?.(async (progress, step) => {
          reportedSteps.push({ progress, code: step.code });
          onProgress?.({ status: 'queued', progress, step });
        });
        takeOverDone.resolve();
        await finishInstall.promise;
        active = newInstall;
        // Runtime reports 100/ready before beginInstallation rebinds and starts SillyTavern.
        onProgress?.({ status: 'ready', progress: 100, step: logEvent('install.ready', 'Installation ready') });
        return newInstall;
      })();
      return { id: newInstall.id, promise };
    },
  } as unknown as RuntimeManager;

  const h = await startHarness(t, {
    root,
    runtime,
    supervisor: tracking.supervisor,
    backupStore,
    diskSpace: async () => INSTALL_BESIDE_BYTES * 2,
    autoStart: false,
  });

  const origRebind = h.manager.profiles.rebind.bind(h.manager.profiles);
  h.manager.profiles.rebind = async (id, installationId, runtimePath) => {
    events.push(`rebind:${installationId}`);
    return origRebind(id, installationId, runtimePath);
  };

  const started = await fetch(`${h.base}/api/v1/installations`, {
    method: 'POST',
    headers: h.auth.headers,
    body: JSON.stringify({ version: '2.0.0' }),
  });
  assert.equal(started.status, 202);
  const { job } = await started.json() as { job: Job };

  // After takeOver finishes on the beside path, cancel is refused (409).
  await takeOverDone.promise;
  const cancelAfterTakeOver = await fetch(`${h.base}/api/v1/jobs/${job.id}/cancel`, {
    method: 'POST',
    headers: h.auth.headers,
  });
  assert.equal(cancelAfterTakeOver.status, 409);

  finishInstall.resolve();
  await startingEntered.promise;

  // While SillyTavern is starting on the new version, the job stays running
  // at 96 / job.startingSillyTavern and the polled installation is not yet ready.
  const midJob = await (await fetch(`${h.base}/api/v1/jobs/${job.id}`, { headers: { cookie: h.auth.cookie } })).json() as Job;
  assert.equal(midJob.state, 'running');
  assert.equal(midJob.progress, 96);
  assert.equal(midJob.stepCode, 'job.startingSillyTavern');
  assert.equal(midJob.stepParams, undefined);

  const midList = await (await fetch(`${h.base}/api/v1/installations`, { headers: { cookie: h.auth.cookie } })).json() as { activeJob: Job | null };
  assert.equal(midList.activeJob?.id, job.id);
  assert.equal(midList.activeJob?.state, 'running');

  const midInstall = await installationById(h, newInstall.id);
  assert.notEqual(midInstall.status, 'ready');
  assert.equal(midInstall.progress, 96);
  assert.equal(midInstall.stepCode, 'job.startingSillyTavern');

  const cancelWhileStarting = await fetch(`${h.base}/api/v1/jobs/${job.id}/cancel`, {
    method: 'POST',
    headers: h.auth.headers,
  });
  assert.equal(cancelWhileStarting.status, 409);

  startGate.resolve();
  const done = await waitForJob(h.base, h.auth.cookie, job.id);
  assert.equal(done.state, 'succeeded');
  assert.equal(done.progress, 100);
  assert.equal(done.stepCode, 'install.ready');

  const activeProfile = await h.manager.profiles.getActive();
  assert.equal(activeProfile?.installationId, newInstall.id);
  assert.equal(handOverPath, activeProfile?.dataPath);
  assert.deepEqual(reportedSteps, [{ progress: 92, code: 'install.safetyCopy' }]);
  assert.deepEqual(events, [
    'beside:true',
    'safetyCopy:running=true',
    'stop:install',
    'rebind:install-2',
    'handOver',
    'start:install-2',
    'keep',
  ]);
});

test('canceling or failing before takeOver never pauses or resumes SillyTavern', async (t) => {
  for (const mode of ['cancel', 'error'] as const) {
    const root = await mkdtemp(join(tmpdir(), `stm-before-takeover-${mode}-`));
    const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
    await mkdir(paths.runtime, { recursive: true });
    const oldInstall = makeInstallation('install-1', '1.0.0', paths.runtime);
    const tracking = createTrackingSupervisor({ initialStatus: 'running' });
    const entered = deferred<void>();

    const runtime = {
      paths,
      listVersions: async () => [],
      listInstallations: async () => [oldInstall],
      getActiveInstallation: async () => oldInstall,
      getInstallation: async (id: string) => id === oldInstall.id ? oldInstall : null,
      tidyInstallations: async () => undefined,
      queueInstall: (_selector: string, _onProgress?: unknown, _takeOver?: unknown, signal?: AbortSignal, options?: InstallOptions) => {
        const promise = (async (): Promise<Installation> => {
          await options?.beside?.();
          entered.resolve();
          if (mode === 'cancel') {
            await new Promise<void>((resolve) => {
              if (signal?.aborted) { resolve(); return; }
              signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return { ...makeInstallation('install-2', '2.0.0', `${paths.runtime}-2`, 'failed'), error: null, errorCode: INSTALL_CANCELED };
          }
          return { ...makeInstallation('install-2', '2.0.0', `${paths.runtime}-2`, 'failed'), error: 'download exploded' };
        })();
        return { id: 'install-2', promise };
      },
    } as unknown as RuntimeManager;

    const h = await startHarness(t, { root, runtime, supervisor: tracking.supervisor, diskSpace: async () => INSTALL_BESIDE_BYTES * 2, autoStart: false });
    const started = await fetch(`${h.base}/api/v1/installations`, {
      method: 'POST',
      headers: h.auth.headers,
      body: JSON.stringify({ version: '2.0.0' }),
    });
    assert.equal(started.status, 202);
    const { job } = await started.json() as { job: Job };
    await entered.promise;

    if (mode === 'cancel') {
      const canceled = await fetch(`${h.base}/api/v1/jobs/${job.id}/cancel`, { method: 'POST', headers: h.auth.headers });
      assert.equal(canceled.status, 200);
    }

    const done = await waitForJob(h.base, h.auth.cookie, job.id);
    assert.equal(done.state, mode === 'cancel' ? 'canceled' : 'failed');
    if (mode === 'error') assert.equal(done.error, 'download exploded');
    assert.equal(tracking.counts().pauseCalls, 0, `${mode}: pause must not be called`);
    assert.equal(tracking.counts().resumeCalls, 0, `${mode}: resume must not be called`);
    assert.equal(tracking.supervisor.getState().status, 'running');
  }
});

test('a new version that fails to start reverts, rebinds back, restarts the old version, and reports install.wentBack', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-revert-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const oldPath = paths.runtime;
  const newPath = `${paths.runtime}-2`;
  await mkdir(oldPath, { recursive: true });
  await mkdir(newPath, { recursive: true });

  const oldInstall = makeInstallation('install-1', '1.0.0', oldPath);
  const newInstall = makeInstallation('install-2', '2.0.0', newPath);
  let active = oldInstall;
  const events: string[] = [];

  const tracking = createTrackingSupervisor({
    initialStatus: 'running',
    onStop: (reason) => { events.push(`stop:${reason}`); },
    onStart: () => {
      events.push(`start:${active.id}`);
      if (active.id === newInstall.id) {
        return { status: 'error', installationId: newInstall.id, profileId: null, pid: null, startedAt: null, error: 'new version crashed' };
      }
      return { status: 'running', installationId: active.id, profileId: null, pid: 77, startedAt: new Date().toISOString(), error: null };
    },
  });

  const backupStore = new BackupStore({ paths, logger: () => undefined });
  backupStore.createSafetyCopy = async (profile) => ({
    schemaVersion: 1, id: 'safety-1', name: 'Main_before-switch.zip', createdAt: new Date().toISOString(),
    profileId: profile.id, profileName: profile.name, layout: profile.layout,
    sizeBytes: 10, checksumSha256: 'abc', fileCount: 1, source: 'created', kind: 'before-switch',
  });

  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => [oldInstall, newInstall],
    getActiveInstallation: async () => active,
    getInstallation: async (id: string) => id === oldInstall.id ? oldInstall : id === newInstall.id ? newInstall : null,
    tidyInstallations: async () => undefined,
    handOverCompiled: async () => { events.push('handOver'); },
    keepInstallation: async () => { events.push('keep'); },
    revertInstallation: async () => { events.push('revert'); active = oldInstall; return oldInstall; },
    queueInstall: (_selector: string, _onProgress?: unknown, takeOver?: (report: BeforeInstallReport) => Promise<void>, _signal?: AbortSignal, options?: InstallOptions) => {
      const promise = (async (): Promise<Installation> => {
        await options?.beside?.();
        await takeOver?.(async () => undefined);
        active = newInstall;
        return newInstall;
      })();
      return { id: newInstall.id, promise };
    },
  } as unknown as RuntimeManager;

  const h = await startHarness(t, { root, runtime, supervisor: tracking.supervisor, backupStore, diskSpace: async () => INSTALL_BESIDE_BYTES * 2, autoStart: false });
  const started = await fetch(`${h.base}/api/v1/installations`, {
    method: 'POST',
    headers: h.auth.headers,
    body: JSON.stringify({ version: '2.0.0' }),
  });
  const { job } = await started.json() as { job: Job };
  const done = await waitForJob(h.base, h.auth.cookie, job.id);

  assert.equal(done.state, 'failed');
  assert.equal(done.stepCode, 'install.wentBack');
  assert.deepEqual(done.stepParams, { version: '2.0.0', previous: '1.0.0' });
  assert.match(done.error ?? '', /2\.0\.0.*1\.0\.0/u);

  const projected = await installationById(h, newInstall.id);
  assert.equal(projected.status, 'failed');
  assert.equal(projected.stepCode, 'install.wentBack');

  const profile = await h.manager.profiles.getActive();
  assert.equal(profile?.installationId, oldInstall.id);
  assert.equal(profile?.runtimePath, oldPath);
  assert.equal(tracking.supervisor.getState().status, 'running');
  assert.equal(events.includes('keep'), false);
  assert.deepEqual(events, ['stop:install', 'handOver', 'start:install-2', 'revert', 'start:install-1']);
});

test('when a new version fails to start and there is no previous copy to revert to, the error stays on SillyTavern', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-no-revert-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  await mkdir(paths.runtime, { recursive: true });

  const oldInstall = makeInstallation('install-1', '1.0.0', paths.runtime);
  const newInstall = makeInstallation('install-2', '2.0.0', paths.runtime);
  let active = oldInstall;
  let keepCalls = 0;

  const tracking = createTrackingSupervisor({
    initialStatus: 'running',
    onStart: () => ({ status: 'error', installationId: active.id, profileId: null, pid: null, startedAt: null, error: 'startup failed' }),
  });

  const backupStore = new BackupStore({ paths, logger: () => undefined });
  backupStore.createSafetyCopy = async (profile) => ({
    schemaVersion: 1, id: 'safety-1', name: 'Main_before-switch.zip', createdAt: new Date().toISOString(),
    profileId: profile.id, profileName: profile.name, layout: profile.layout,
    sizeBytes: 10, checksumSha256: 'abc', fileCount: 1, source: 'created', kind: 'before-switch',
  });

  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => [newInstall],
    getActiveInstallation: async () => active,
    getInstallation: async (id: string) => id === active.id ? active : null,
    tidyInstallations: async () => undefined,
    handOverCompiled: async () => undefined,
    keepInstallation: async () => { keepCalls += 1; },
    revertInstallation: async () => null,
    queueInstall: (_selector: string, _onProgress?: unknown, takeOver?: (report: BeforeInstallReport) => Promise<void>, _signal?: AbortSignal, options?: InstallOptions) => {
      const promise = (async (): Promise<Installation> => {
        await options?.beside?.();
        await takeOver?.(async () => undefined);
        active = newInstall;
        return newInstall;
      })();
      return { id: newInstall.id, promise };
    },
  } as unknown as RuntimeManager;

  const h = await startHarness(t, { root, runtime, supervisor: tracking.supervisor, backupStore, diskSpace: async () => 100, autoStart: false });
  const started = await fetch(`${h.base}/api/v1/installations`, {
    method: 'POST',
    headers: h.auth.headers,
    body: JSON.stringify({ version: '2.0.0' }),
  });
  const { job } = await started.json() as { job: Job };
  const done = await waitForJob(h.base, h.auth.cookie, job.id);

  assert.equal(done.state, 'succeeded');
  assert.equal(tracking.supervisor.getState().status, 'error');
  assert.equal(keepCalls, 0);
});

test('a stopped SillyTavern stays stopped across a beside update and still keeps the new installation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-stays-off-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  await mkdir(paths.runtime, { recursive: true });
  await mkdir(`${paths.runtime}-2`, { recursive: true });

  const oldInstall = makeInstallation('install-1', '1.0.0', paths.runtime);
  const newInstall = makeInstallation('install-2', '2.0.0', `${paths.runtime}-2`);
  let active = oldInstall;
  let keepCalls = 0;

  const tracking = createTrackingSupervisor({ initialStatus: 'stopped', initialWanted: false });
  const backupStore = new BackupStore({ paths, logger: () => undefined });
  backupStore.createSafetyCopy = async (profile) => ({
    schemaVersion: 1, id: 'safety-1', name: 'Main_before-switch.zip', createdAt: new Date().toISOString(),
    profileId: profile.id, profileName: profile.name, layout: profile.layout,
    sizeBytes: 10, checksumSha256: 'abc', fileCount: 1, source: 'created', kind: 'before-switch',
  });

  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => [oldInstall, newInstall],
    getActiveInstallation: async () => active,
    getInstallation: async (id: string) => id === oldInstall.id ? oldInstall : id === newInstall.id ? newInstall : null,
    tidyInstallations: async () => undefined,
    handOverCompiled: async () => undefined,
    keepInstallation: async () => { keepCalls += 1; },
    revertInstallation: async () => oldInstall,
    queueInstall: (_selector: string, _onProgress?: unknown, takeOver?: (report: BeforeInstallReport) => Promise<void>, _signal?: AbortSignal, options?: InstallOptions) => {
      const promise = (async (): Promise<Installation> => {
        assert.equal(await options?.beside?.(), true);
        await takeOver?.(async () => undefined);
        active = newInstall;
        return newInstall;
      })();
      return { id: newInstall.id, promise };
    },
  } as unknown as RuntimeManager;

  const h = await startHarness(t, { root, runtime, supervisor: tracking.supervisor, backupStore, diskSpace: async () => INSTALL_BESIDE_BYTES * 2, autoStart: false });
  const started = await fetch(`${h.base}/api/v1/installations`, {
    method: 'POST',
    headers: h.auth.headers,
    body: JSON.stringify({ version: '2.0.0' }),
  });
  const { job } = await started.json() as { job: Job };
  const done = await waitForJob(h.base, h.auth.cookie, job.id);

  assert.equal(done.state, 'succeeded');
  assert.equal(tracking.counts().startCalls, 0);
  assert.equal(tracking.supervisor.getState().status, 'stopped');
  assert.equal(keepCalls, 1);
});

test('beside returns false for low disk, saver mode, or public-layout profiles, and true when disk space is unknown', async (t) => {
  const runCase = async (label: string, config: {
    diskBytes: number | null;
    saving?: boolean;
    addPublicProfile?: boolean;
  }) => {
    const root = await mkdtemp(join(tmpdir(), `stm-beside-cond-${label}-`));
    const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
    await mkdir(paths.runtime, { recursive: true });
    const oldInstall = makeInstallation('install-1', '1.0.0', paths.runtime);
    const newInstall = makeInstallation('install-2', '2.0.0', paths.runtime);
    let active = oldInstall;
    let besideResult: boolean | null = null;
    let safetyProgress: number | null = null;
    let safetyCalls = 0;

    const tracking = createTrackingSupervisor({ initialStatus: 'stopped', initialWanted: false });
    const backupStore = new BackupStore({ paths, logger: () => undefined });
    backupStore.createSafetyCopy = async (profile) => {
      safetyCalls += 1;
      return {
        schemaVersion: 1, id: 'safety-1', name: 'Main_before-switch.zip', createdAt: new Date().toISOString(),
        profileId: profile.id, profileName: profile.name, layout: profile.layout,
        sizeBytes: 10, checksumSha256: 'abc', fileCount: 1, source: 'created', kind: 'before-switch',
      };
    };

    const runtime = {
      paths,
      listVersions: async () => [],
      listInstallations: async () => [oldInstall, newInstall],
      getActiveInstallation: async () => active,
      getInstallation: async (id: string) => id === oldInstall.id ? oldInstall : id === newInstall.id ? newInstall : null,
      tidyInstallations: async () => undefined,
      handOverCompiled: async () => undefined,
      keepInstallation: async () => undefined,
      queueInstall: (_selector: string, _onProgress?: unknown, takeOver?: (report: BeforeInstallReport) => Promise<void>, _signal?: AbortSignal, options?: InstallOptions) => {
        const promise = (async (): Promise<Installation> => {
          besideResult = await options?.beside?.() ?? null;
          await takeOver?.(async (progress) => { safetyProgress = progress; });
          active = newInstall;
          return newInstall;
        })();
        return { id: newInstall.id, promise };
      },
    } as unknown as RuntimeManager;

    const saver = new SaverMode({
      env: config.saving ? { STM_SAVER: '1' } : { STM_SAVER: '0' },
      choice: null,
      storage: { inMemory: false, signal: null },
      diskBytes: null,
    });

    const h = await startHarness(t, {
      root,
      runtime,
      supervisor: tracking.supervisor,
      backupStore,
      saver,
      diskSpace: async () => config.diskBytes,
      autoStart: false,
    });

    if (config.addPublicProfile) {
      await h.manager.profiles.create({ name: 'LegacyPublic', installationId: oldInstall.id, runtimePath: oldInstall.runtimePath, layout: 'public' }, false);
    }

    const started = await fetch(`${h.base}/api/v1/installations`, {
      method: 'POST',
      headers: h.auth.headers,
      body: JSON.stringify({ version: '2.0.0' }),
    });
    const { job } = await started.json() as { job: Job };
    const done = await waitForJob(h.base, h.auth.cookie, job.id);
    assert.equal(done.state, 'succeeded');
    return { besideResult, safetyProgress, safetyCalls, logs: h.logs };
  };

  const lowDisk = await runCase('low-disk', { diskBytes: INSTALL_BESIDE_BYTES - 1 });
  assert.equal(lowDisk.besideResult, false);
  assert.equal(lowDisk.safetyProgress, 4);
  assert.equal(lowDisk.safetyCalls, 1);
  assert.equal(lowDisk.logs.some((line) => isLogEvent(line) && line.code === 'installer.besideNoRoom'), true);

  const unknownDisk = await runCase('unknown-disk', { diskBytes: null });
  assert.equal(unknownDisk.besideResult, true);
  assert.equal(unknownDisk.safetyProgress, 92);

  const saverOn = await runCase('saver', { diskBytes: INSTALL_BESIDE_BYTES * 4, saving: true });
  assert.equal(saverOn.besideResult, false);
  assert.equal(saverOn.safetyCalls, 0);

  const withPublic = await runCase('public', { diskBytes: INSTALL_BESIDE_BYTES * 4, addPublicProfile: true });
  assert.equal(withPublic.besideResult, false);
  assert.equal(withPublic.safetyProgress, 4);
});

test('switching to a data profile keeps the active SillyTavern version, rebinds stale profiles, and returns 409 only with no ready installation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-profile-switch-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const currentPath = `${paths.runtime}-2`;
  const publicRuntimePath = join(root, 'legacy-public-runtime');
  await mkdir(currentPath, { recursive: true });
  await mkdir(publicRuntimePath, { recursive: true });

  const currentInstall = makeInstallation('install-current', '2.0.0', currentPath);
  const publicInstall = makeInstallation('install-public', '1.9.0', publicRuntimePath);
  let activeInstall: Installation | null = currentInstall;
  const activatedInstallations: string[] = [];

  const tracking = createTrackingSupervisor({ initialStatus: 'running' });
  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => activeInstall ? [currentInstall, publicInstall] : [],
    getActiveInstallation: async () => activeInstall,
    getInstallation: async (id: string) => id === currentInstall.id ? currentInstall : id === publicInstall.id ? publicInstall : null,
    activateInstallation: async (id: string) => {
      activatedInstallations.push(id);
      if (id === publicInstall.id) { activeInstall = publicInstall; return publicInstall; }
      throw new Error(`unexpected activateInstallation(${id})`);
    },
    tidyInstallations: async () => undefined,
  } as unknown as RuntimeManager;

  const h = await startHarness(t, { root, runtime, supervisor: tracking.supervisor, autoStart: false });

  // Create an inactive data profile pointing to a long-gone installation id.
  const staleProfile = await h.manager.profiles.create({
    name: 'OldData',
    installationId: 'install-deleted-long-ago',
    runtimePath: join(root, 'deleted-runtime'),
    layout: 'data',
  }, false);

  const switched = await fetch(`${h.base}/api/v1/profiles/${staleProfile.id}/activate`, {
    method: 'POST',
    headers: h.auth.headers,
  });
  assert.equal(switched.status, 200);
  const body = await switched.json() as { profile: Profile };
  assert.equal(body.profile.id, staleProfile.id);
  assert.equal(body.profile.active, true);
  assert.equal(body.profile.installationId, currentInstall.id);
  assert.equal(body.profile.runtimePath, currentPath);
  assert.deepEqual(activatedInstallations, [], 'switching data profiles must not call activateInstallation');

  // Public-layout profile keeps the old behavior (activates its own installation).
  const legacyPublic = await h.manager.profiles.create({
    name: 'OldPublic',
    installationId: publicInstall.id,
    runtimePath: publicRuntimePath,
    layout: 'public',
  }, false);
  const switchedPublic = await fetch(`${h.base}/api/v1/profiles/${legacyPublic.id}/activate`, {
    method: 'POST',
    headers: h.auth.headers,
  });
  assert.equal(switchedPublic.status, 200);
  assert.deepEqual(activatedInstallations, [publicInstall.id]);

  // 409 when there is no ready installation.
  activeInstall = null;
  const noReady = await fetch(`${h.base}/api/v1/profiles/${staleProfile.id}/activate`, {
    method: 'POST',
    headers: h.auth.headers,
  });
  assert.equal(noReady.status, 409);
  assert.equal((await noReady.json() as { error: { code: string } }).error.code, 'installation_required');
});

test('startup runs tidyInstallations before migrateLegacyInstallation and auto-start, and logs tidy errors without aborting', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-startup-tidy-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  await mkdir(paths.runtime, { recursive: true });
  const install = makeInstallation('install-1', '1.0.0', paths.runtime);
  const order: string[] = [];
  const started = deferred<void>();

  const tracking = createTrackingSupervisor({
    initialStatus: 'stopped',
    initialWanted: false,
    onStart: () => {
      order.push('autoStart');
      started.resolve();
      return { status: 'running', installationId: install.id, profileId: null, pid: 55, startedAt: new Date().toISOString(), error: null };
    },
  });

  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => [install],
    getActiveInstallation: async () => install,
    getInstallation: async () => install,
    tidyInstallations: async () => { order.push('tidy'); },
    migrateLegacyInstallation: async (current: Installation) => { order.push('migrate'); return current; },
  } as unknown as RuntimeManager;

  await startHarness(t, { root, runtime, supervisor: tracking.supervisor, autoStart: true });
  await started.promise;
  assert.deepEqual(order, ['tidy', 'migrate', 'autoStart']);

  // Failing tidyInstallations only logs and does not stop startup or auto-start.
  const root2 = await mkdtemp(join(tmpdir(), 'stm-startup-tidy-fail-'));
  const paths2 = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root2 } });
  await mkdir(paths2.runtime, { recursive: true });
  const install2 = makeInstallation('install-1', '1.0.0', paths2.runtime);
  const started2 = deferred<void>();
  const tracking2 = createTrackingSupervisor({
    initialStatus: 'stopped',
    initialWanted: false,
    onStart: () => {
      started2.resolve();
      return { status: 'running', installationId: install2.id, profileId: null, pid: 56, startedAt: new Date().toISOString(), error: null };
    },
  });
  const runtime2 = {
    paths: paths2,
    listVersions: async () => [],
    listInstallations: async () => [install2],
    getActiveInstallation: async () => install2,
    getInstallation: async () => install2,
    tidyInstallations: async () => { throw new Error('permission denied'); },
    migrateLegacyInstallation: async (current: Installation) => current,
  } as unknown as RuntimeManager;

  const h2 = await startHarness(t, { root: root2, runtime: runtime2, supervisor: tracking2.supervisor, autoStart: true });
  await started2.promise;
  assert.equal(h2.logs.some((line) => isLogEvent(line) && line.code === 'installer.tidyFailed'), true);
});

test('takeOver waits for a held backup lock and releases it before starting SillyTavern', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-backup-lock-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  await mkdir(paths.runtime, { recursive: true });
  await mkdir(`${paths.runtime}-2`, { recursive: true });

  const oldInstall = makeInstallation('install-1', '1.0.0', paths.runtime);
  const newInstall = makeInstallation('install-2', '2.0.0', `${paths.runtime}-2`);
  let active = oldInstall;
  const events: string[] = [];
  const lockGate = deferred<void>();
  const lockAcquired = deferred<void>();

  const backupStore = new BackupStore({ paths, logger: () => undefined });

  const tracking = createTrackingSupervisor({
    initialStatus: 'running',
    onStop: () => { events.push('stop'); },
    onStart: async () => {
      // Mirrors ProcessSupervisor's profileLifecycle.prepare, which takes the
      // backup store lock. If takeOver still held it, this would deadlock.
      await backupStore.runExclusive(async () => { events.push('prepare-exclusive'); });
      return { status: 'running', installationId: active.id, profileId: null, pid: 88, startedAt: new Date().toISOString(), error: null };
    },
  });

  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => [oldInstall, newInstall],
    getActiveInstallation: async () => active,
    getInstallation: async (id: string) => id === oldInstall.id ? oldInstall : id === newInstall.id ? newInstall : null,
    tidyInstallations: async () => undefined,
    handOverCompiled: async () => undefined,
    keepInstallation: async () => undefined,
    queueInstall: (_selector: string, _onProgress?: unknown, takeOver?: (report: BeforeInstallReport) => Promise<void>, _signal?: AbortSignal, options?: InstallOptions) => {
      const promise = (async (): Promise<Installation> => {
        await options?.beside?.();
        await takeOver?.(async () => undefined);
        events.push('takeOver-done');
        active = newInstall;
        return newInstall;
      })();
      return { id: newInstall.id, promise };
    },
  } as unknown as RuntimeManager;

  const h = await startHarness(t, {
    root,
    runtime,
    supervisor: tracking.supervisor,
    backupStore,
    diskSpace: async () => INSTALL_BESIDE_BYTES * 2,
    autoStart: false,
  });

  const profile = await h.manager.profiles.getActive();
  assert.ok(profile);
  await mkdir(join(profile.dataPath, 'default-user'), { recursive: true });
  await writeFile(join(profile.dataPath, 'default-user', 'settings.json'), '{"ok":true}', 'utf8');

  // Hold the backup store lock as a scheduled backup or restore would.
  const background = backupStore.runExclusive(async () => {
    events.push('bg-start');
    lockAcquired.resolve();
    await lockGate.promise;
    events.push('bg-end');
  });
  await lockAcquired.promise;

  const started = await fetch(`${h.base}/api/v1/installations`, {
    method: 'POST',
    headers: h.auth.headers,
    body: JSON.stringify({ version: '2.0.0' }),
  });
  const { job } = await started.json() as { job: Job };

  // Give takeOver a moment to queue on createSafetyCopy, then verify it has not
  // paused SillyTavern while the background backup still holds the lock.
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(events.includes('stop'), false);

  lockGate.resolve();
  await background;

  const done = await waitForJob(h.base, h.auth.cookie, job.id);
  assert.equal(done.state, 'succeeded');
  assert.deepEqual(events, ['bg-start', 'bg-end', 'stop', 'takeOver-done', 'prepare-exclusive']);
});

test('reset removes installations when the runtime folder lives outside profiles', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-reset-outside-'));
  const externalRuntime = await mkdtemp(join(tmpdir(), 'stm-ext-rt-'));
  t.after(() => rm(externalRuntime, { recursive: true, force: true }));
  let removed = 0;

  const runtime = {
    paths: getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root, STM_RUNTIME_DIR: externalRuntime } }),
    listVersions: async () => [],
    listInstallations: async () => [],
    getActiveInstallation: async () => null,
    getInstallation: async () => null,
    tidyInstallations: async () => undefined,
    removeInstallations: async () => { removed += 1; },
    forget: async () => undefined,
  } as unknown as RuntimeManager;

  const h = await startHarness(t, {
    root,
    runtime,
    env: { STM_RUNTIME_DIR: externalRuntime },
    autoStart: false,
  });

  const reset = await fetch(`${h.base}/api/v1/reset`, {
    method: 'POST',
    headers: h.auth.headers,
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(reset.status, 200);
  assert.equal(removed, 1);
});

test('switching profile while the new version is being built copies and rebinds the profile in use at the end', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-beside-switch-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const newPath = `${paths.runtime}-2`;
  await mkdir(paths.runtime, { recursive: true });
  await mkdir(newPath, { recursive: true });
  const oldInstall = makeInstallation('install-1', '1.0.0', paths.runtime);
  const newInstall = makeInstallation('install-2', '2.0.0', newPath);
  let active: Installation = oldInstall;
  const built = deferred<void>();

  const copied: string[] = [];
  const backupStore = new BackupStore({ paths, logger: () => undefined });
  const createSafetyCopy = backupStore.createSafetyCopy.bind(backupStore);
  backupStore.createSafetyCopy = async (profile, options) => { copied.push(profile.id); return createSafetyCopy(profile, options); };

  const runtime = {
    paths,
    listVersions: async () => [],
    listInstallations: async () => [oldInstall, newInstall],
    getActiveInstallation: async () => active,
    getInstallation: async (id: string) => id === newInstall.id ? newInstall : oldInstall,
    tidyInstallations: async () => undefined,
    keepInstallation: async () => undefined,
    handOverCompiled: async () => undefined,
    queueInstall: (_selector: string, onProgress?: (progress: InstallationProgress) => void, takeOver?: (report: BeforeInstallReport) => Promise<void>, _signal?: AbortSignal, options?: InstallOptions) => ({
      id: newInstall.id,
      promise: (async (): Promise<Installation> => {
        await options?.beside?.();
        await built.promise;
        await takeOver?.(async (progress, step) => { onProgress?.({ status: 'queued', progress, step }); });
        active = newInstall;
        return newInstall;
      })(),
    }),
  } as unknown as RuntimeManager;

  const h = await startHarness(t, { root, runtime, supervisor: createTrackingSupervisor({ initialStatus: 'running' }).supervisor, backupStore, diskSpace: async () => INSTALL_BESIDE_BYTES * 2, autoStart: false });
  const before = await h.manager.profiles.getActive();
  const other = await h.manager.profiles.create({ name: 'Other', installationId: oldInstall.id, runtimePath: oldInstall.runtimePath, layout: 'data' }, false);

  const started = await fetch(`${h.base}/api/v1/installations`, { method: 'POST', headers: h.auth.headers, body: JSON.stringify({ version: '2.0.0' }) });
  const { job } = await started.json() as { job: Job };
  assert.equal((await fetch(`${h.base}/api/v1/profiles/${other.id}/activate`, { method: 'POST', headers: h.auth.headers })).status, 200);
  built.resolve();
  assert.equal((await waitForJob(h.base, h.auth.cookie, job.id)).state, 'succeeded');

  assert.notEqual(before?.id, other.id);
  assert.deepEqual(copied, [other.id]);
  const after = await h.manager.profiles.getActive();
  assert.equal(after?.id, other.id);
  assert.equal(after?.installationId, newInstall.id);
  assert.equal(after?.runtimePath, newPath);
});
