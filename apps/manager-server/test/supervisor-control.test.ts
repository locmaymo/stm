import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLogEvent, type Installation, type Profile } from '../../../packages/contracts/src/index.js';
import { ProcessSupervisor, type ProcessSupervisorOptions } from '../src/supervisor.js';

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const alive = (pid: number | null): boolean => { try { process.kill(pid ?? -1, 0); return pid !== null; } catch { return false; } };

interface Rig {
  readonly supervisor: ProcessSupervisor;
  readonly events: string[];
  readonly persisted: () => number;
  /** Let a SillyTavern that is coming up answer. */
  readonly answer: () => void;
}

async function rig(t: TestContext, options: { prepareMs?: number; slow?: boolean; server?: string; layout?: 'data' | 'public'; more?: Partial<ProcessSupervisorOptions> } = {}): Promise<Rig> {
  const runtimePath = join(await mkdtemp(join(tmpdir(), 'stm-control-')), 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), options.server ?? 'setInterval(() => {}, 1000);', 'utf8');
  const at = new Date().toISOString();
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: at, updatedAt: at, activatedAt: at };
  const profile = { id: 'profile-1', name: 'Default', installationId: 'install-1', layout: 'data', runtimePath, dataPath: runtimePath, configPath: join(runtimePath, 'config.yaml') } as unknown as Profile;
  const events: string[] = [];
  let persisted = 0;
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  const supervisor = new ProcessSupervisor({
    runtime: { getActiveInstallation: async () => installation } as never,
    profileResolver: async () => profile,
    profileLifecycle: {
      prepare: async () => { await wait(options.prepareMs ?? 0); return options.layout ?? 'data'; },
      persist: async () => { persisted += 1; },
    },
    readinessCheck: options.slow ? () => answered : async () => undefined,
    logger: (line) => { if (isLogEvent(line)) events.push(line.code); },
    ...options.more,
  });
  t.after(() => supervisor.close());
  return { supervisor, events, persisted: () => persisted, answer };
}

test('Stop while a start is still preparing: nothing is launched afterwards', async (t) => {
  const { supervisor, events } = await rig(t, { prepareMs: 200 });
  const start = supervisor.start();
  await wait(50);
  assert.equal((await supervisor.stop()).status, 'stopped');
  assert.equal((await start).status, 'stopped');
  await wait(100);
  assert.equal(supervisor.getState().status, 'stopped');
  assert.equal(supervisor.getState().pid, null);
  assert.ok(!events.includes('sillytavern.ready'));
  // Said like any other stop: a device that shares its data lets go on this line.
  assert.ok(events.includes('sillytavern.stoppedRequested'));
});

test('Stop while SillyTavern is coming up ends it, and does not turn into a failure', async (t) => {
  const { supervisor, events, answer } = await rig(t, { slow: true });
  const start = supervisor.start();
  while (supervisor.getState().pid === null) await wait(10);
  const { pid } = supervisor.getState();
  assert.equal((await supervisor.stop()).status, 'stopped');
  assert.equal(alive(pid), false);
  answer();
  assert.equal((await start).status, 'stopped');
  assert.equal(supervisor.getState().error, null);
  assert.ok(!events.includes('sillytavern.failed') && !events.includes('sillytavern.ready'));
});

test('a start that was stopped does not take down the one after it', async (t) => {
  // The first start used to run into its own time limit and stop whatever was up by then.
  const { supervisor } = await rig(t, { more: { startupTimeoutMs: 600, port: () => 1, readinessCheck: async (_child, _port, signal) => {
    calls += 1;
    if (calls > 1) return;
    await wait(500);
    assert.equal(signal.aborted, true);
    throw new Error('SillyTavern did not become ready');
  } } });
  let calls = 0;
  const first = supervisor.start();
  while (supervisor.getState().pid === null) await wait(10);
  await supervisor.stop();
  const second = await supervisor.start();
  assert.equal(second.status, 'running');
  await first;
  await wait(50);
  assert.equal(supervisor.getState().status, 'running');
  assert.equal(supervisor.getState().pid, second.pid);
  assert.equal(alive(second.pid), true);
});

test('Start pressed while SillyTavern is stopping starts it when that is over', async (t) => {
  const { supervisor } = await rig(t);
  const before = await supervisor.start();
  const stop = supervisor.stop();
  const after = await supervisor.start();
  await stop;
  assert.equal(after.status, 'running');
  assert.notEqual(after.pid, before.pid);
  assert.equal(supervisor.getState().status, 'running');
});

test('the last press wins: Start then Stop while it is stopping stays off', async (t) => {
  const { supervisor } = await rig(t);
  await supervisor.start();
  const presses = [supervisor.stop(), supervisor.start(), supervisor.stop()];
  await Promise.all(presses);
  await wait(50);
  assert.equal(supervisor.getState().status, 'stopped');
});

test('work that pauses SillyTavern puts it back only if it was on', async (t) => {
  const { supervisor } = await rig(t);
  await supervisor.start();
  const on = await supervisor.pause('restore');
  assert.equal(supervisor.getState().status, 'stopped');
  assert.equal((await on.resume()).status, 'running');

  await supervisor.stop();
  const off = await supervisor.pause('install');
  assert.equal((await off.resume({ evenAfterCrash: true })).status, 'stopped');
});

test('Stop pressed during the work is still stopped when the work is over', async (t) => {
  const { supervisor } = await rig(t);
  await supervisor.start();
  const pause = await supervisor.pause('restore');
  await supervisor.stop();
  assert.equal((await pause.resume({ evenAfterCrash: true })).status, 'stopped');
});

test('Start pressed during the work waits for it, and two pieces of work wait for each other', async (t) => {
  const { supervisor } = await rig(t);
  const restore = await supervisor.pause('restore');
  assert.equal((await supervisor.start()).status, 'stopped');
  const config = await supervisor.pause('configChange');
  assert.equal((await restore.resume()).status, 'stopped');
  assert.equal((await config.resume()).status, 'running');
  // Let go twice is let go once.
  await supervisor.stop();
  assert.equal((await config.resume({ evenAfterCrash: true })).status, 'stopped');
});

test('a pause waits for a start that is still writing into the profile', async (t) => {
  let writing: 'not yet' | 'now' | 'done' = 'not yet';
  const { supervisor } = await rig(t, { more: { profileLifecycle: {
    prepare: async () => { writing = 'now'; await wait(200); writing = 'done'; return 'data'; },
    persist: async () => undefined,
  } } });
  void supervisor.start();
  while ((writing as string) !== 'now') await wait(5);
  const pause = await supervisor.pause('restore');
  assert.equal(writing, 'done');
  assert.equal((await pause.resume()).status, 'running');
});

test('after a crash, a new version starts by itself and a setting does not', async (t) => {
  const { supervisor } = await rig(t, { server: 'setTimeout(() => process.exit(3), 100);' });
  await supervisor.start();
  while (supervisor.getState().status !== 'error') await wait(20);
  assert.equal(supervisor.getState().errorCode, 'sillytavern_exited');
  assert.equal((await (await supervisor.pause('configChange')).resume()).status, 'error');
  assert.equal((await (await supervisor.pause('install')).resume({ evenAfterCrash: true })).status, 'running');
});

test('Stop asks for nothing to be brought back unless the runtime keeps its own copy', async (t) => {
  const modern = await rig(t);
  await modern.supervisor.start();
  await modern.supervisor.stop();
  assert.equal(modern.persisted(), 0);
  const legacy = await rig(t, { layout: 'public' });
  await legacy.supervisor.start();
  await legacy.supervisor.stop();
  assert.equal(legacy.persisted(), 1);
});

test('a process SillyTavern left behind does not keep Stop waiting', async (t) => {
  const server = "const { spawn } = require('node:child_process'); const kid = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: ['ignore', 'inherit', 'inherit'] }); console.log('kid ' + kid.pid); setInterval(() => {}, 1000);";
  let kid: number | null = null;
  const { supervisor } = await rig(t, { server, more: { logger: (line) => { const found = typeof line === 'string' ? /kid (\d+)/u.exec(line) : null; if (found) kid = Number(found[1]); } } });
  await supervisor.start();
  while (kid === null) await wait(20);
  const asked = Date.now();
  assert.equal((await supervisor.stop()).status, 'stopped');
  assert.ok(Date.now() - asked < 4_000);
  if (process.platform === 'win32') assert.equal(alive(kid), false);
  else process.kill(kid, 'SIGKILL');
});

test('nothing starts once the manager is on its way out', async (t) => {
  const { supervisor } = await rig(t);
  await supervisor.start();
  const pause = await supervisor.pause('install');
  await supervisor.close();
  await pause.resume({ evenAfterCrash: true });
  assert.equal((await supervisor.start()).status, 'stopped');
});
