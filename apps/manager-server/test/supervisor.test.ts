import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { isLogEvent, logLineText, type Installation, type LogLine, type Profile } from '../../../packages/contracts/src/index.js';
import { ProcessSupervisor, startupPhase, withoutPasswords } from '../src/supervisor.js';
import { TunnelManager } from '../../../packages/tunnel/src/index.js';

test('process supervisor starts the marker-verified active runtime and captures output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-supervisor-'));
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), "console.log('ready'); setInterval(() => {}, 1000);", 'utf8');
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const lines: string[] = [];
  const supervisor = new ProcessSupervisor({ runtime: { getActiveInstallation: async () => installation } as never, readinessCheck: async () => undefined, logger: (line) => lines.push(logLineText(line)) });
  const started = await supervisor.start();
  assert.equal(started.status, 'running');
  assert.equal(started.installationId, installation.id);
  const deadline = Date.now() + 2_000;
  while (!lines.some((line) => line.includes('ready')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  await supervisor.stop();
  assert.equal(supervisor.getState().status, 'stopped');
  assert.ok(lines.some((line) => line.includes('ready')));
});

test('a second start while the first is still preparing does not launch a second SillyTavern', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-supervisor-'));
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), 'setInterval(() => {}, 1000);', 'utf8');
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const profile = { id: 'profile-1', name: 'Default', installationId: 'install-1', layout: 'public', dataPath: runtimePath, configPath: join(runtimePath, 'config.yaml') } as unknown as Profile;
  let prepared = 0;
  const events: string[] = [];
  const supervisor = new ProcessSupervisor({
    runtime: { getActiveInstallation: async () => installation } as never,
    profileResolver: async () => profile,
    // As long as a device that shares its data takes to read storage.
    profileLifecycle: { prepare: async () => { prepared += 1; await new Promise((resolve) => setTimeout(resolve, 150)); return 'public'; }, persist: async () => undefined },
    readinessCheck: async () => undefined,
    logger: (line) => { if (isLogEvent(line)) events.push(line.code); },
  });
  const [first, second] = await Promise.all([supervisor.start(), supervisor.start()]);
  assert.equal(prepared, 1);
  assert.equal(events.filter((code) => code === 'sillytavern.starting').length, 1);
  assert.equal(first.status, 'running');
  assert.ok(second.status === 'running' || second.status === 'starting');
  assert.equal(second.pid, first.pid);
  await supervisor.stop();
});

test('a tunnel that cannot get cloudflared says so instead of starting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-tunnel-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  // cloudflared is downloaded when it is missing, so the only way left to be
  // without it is for that download to fail. The fetch is injected because a
  // test must never reach the network.
  const fetchImpl = (async () => { throw new Error('the host is offline'); }) as unknown as typeof globalThis.fetch;
  const tunnel = new TunnelManager({ paths, binaryPath: join(root, 'missing-cloudflared'), env: { PATH: root }, fetchImpl });
  const state = await tunnel.start('quick');
  assert.equal(state.status, 'error');
  assert.match(state.error ?? '', /the host is offline/u);
});

test('data-layout profiles are passed to SillyTavern without changing the runtime path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-supervisor-profile-'));
  const runtimePath = join(root, 'runtime');
  const dataPath = join(root, 'profile-data');
  const configPath = join(root, 'profile-config.yaml');
  await mkdir(runtimePath, { recursive: true });
  await mkdir(dataPath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), "console.log(process.argv.slice(2).join('|')); setInterval(() => {}, 1000);", 'utf8');
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const profile: Profile = { id: 'profile-1', name: 'Data', installationId: installation.id, runtimePath, configPath, dataPath, layout: 'data', active: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const lines: string[] = [];
  const supervisor = new ProcessSupervisor({ runtime: { getActiveInstallation: async () => installation } as never, profileResolver: async () => profile, readinessCheck: async () => undefined, logger: (line) => lines.push(logLineText(line)) });
  const started = await supervisor.start();
  assert.equal(started.profileId, profile.id);
  const deadline = Date.now() + 2_000;
  while (!lines.some((line) => line.includes('--dataRoot')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  await supervisor.stop();
  assert.ok(lines.some((line) => line.includes(`--dataRoot|${dataPath}|--configPath|${configPath}`)));
  assert.equal(supervisor.getState().profileId, profile.id);
});

test('large legacy profiles receive an expanded Node heap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-supervisor-legacy-heap-'));
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), "console.log(process.argv.slice(2).join('|')); setInterval(() => {}, 1000);", 'utf8');
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const profile: Profile = { id: 'profile-1', name: 'Legacy data', installationId: installation.id, runtimePath, configPath: join(root, 'profile-config.yaml'), dataPath: join(root, 'profile-data'), layout: 'data', active: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const lines: string[] = [];
  const supervisor = new ProcessSupervisor({
    runtime: { getActiveInstallation: async () => installation } as never,
    profileResolver: async () => profile,
    profileLifecycle: { prepare: async () => 'public', persist: async () => undefined, legacyHeapMb: async () => 8192 },
    readinessCheck: async () => undefined,
    logger: (line) => lines.push(logLineText(line)),
  });
  await supervisor.start();
  const deadline = Date.now() + 2_000;
  while (!lines.some((line) => line.includes('using 8192 MiB heap')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  await supervisor.stop();
  assert.ok(lines.some((line) => line.includes('using 8192 MiB heap')));
});

test('a stop the manager asked for says what asked for it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-stop-reason-'));
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), 'setInterval(() => {}, 1000);', 'utf8');
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const events: LogLine[] = [];
  const supervisor = new ProcessSupervisor({ runtime: { getActiveInstallation: async () => installation } as never, readinessCheck: async () => undefined, logger: (line) => events.push(line) });
  await supervisor.start();
  await supervisor.stop('restore');
  const stopped = events.filter(isLogEvent).find((event) => event.code.startsWith('sillytavern.stopped'));
  assert.equal(stopped?.code, 'sillytavern.stoppedRestore');
  assert.equal(supervisor.getState().error, null);
});

test('a process nobody asked to stop reports that it exited on its own', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-crash-'));
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), 'process.exit(3);', 'utf8');
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const events: LogLine[] = [];
  const supervisor = new ProcessSupervisor({ runtime: { getActiveInstallation: async () => installation } as never, readinessCheck: async () => undefined, logger: (line) => events.push(line) });
  await supervisor.start();
  const deadline = Date.now() + 5_000;
  while (!events.filter(isLogEvent).some((event) => event.code === 'sillytavern.exited') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  const exited = events.filter(isLogEvent).find((event) => event.code === 'sillytavern.exited');
  assert.equal(exited?.params?.detail, 'exit code 3');
  assert.match(supervisor.getState().error ?? '', /exited on its own/u);
  await supervisor.close();
});

/*
 * Reported from a phone: SillyTavern used all of Node's default heap a minute
 * after starting, and all anybody was told was "exited on its own (signal
 * SIGABRT)". This one really runs out, under the heap it was given.
 */
test('SillyTavern is given the heap asked for, and running out of it is said as that', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-heap-'));
  const runtimePath = join(root, 'runtime');
  await mkdir(runtimePath, { recursive: true });
  const markerPath = join(runtimePath, '.stm-installation.json');
  await writeFile(markerPath, JSON.stringify({ installationId: 'install-1', resolvedRef: '1.0.0' }), 'utf8');
  await writeFile(join(runtimePath, 'server.js'), [
    "const limit = Math.round(require('node:v8').getHeapStatistics().heap_size_limit / 1048576);",
    "console.log('heap limit ' + limit);",
    'const kept = []; setInterval(() => { for (let i = 0; i < 20000; i += 1) kept.push({ i, text: String(i).repeat(20) }); }, 1);',
  ].join('\n'), 'utf8');
  const installation: Installation = { id: 'install-1', selector: 'latest', resolvedRef: '1.0.0', channel: 'release', runtimePath, markerPath, status: 'ready', progress: 100, step: 'Installation ready', error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activatedAt: new Date().toISOString() };
  const lines: LogLine[] = [];
  const supervisor = new ProcessSupervisor({ runtime: { getActiveInstallation: async () => installation } as never, readinessCheck: async () => undefined, logger: (line) => lines.push(line), heapMb: () => 64 });
  await supervisor.start();
  const deadline = Date.now() + 60_000;
  const ended = (): boolean => lines.filter(isLogEvent).some((event) => event.code === 'sillytavern.outOfMemory' || event.code === 'sillytavern.exited');
  while (!ended() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  const text = lines.map(logLineText);
  const limit = Number(/heap limit (\d+)/u.exec(text.join('\n'))?.[1]);
  // Node adds room of its own for new objects: 192 MiB in 24, less before.
  assert.ok(limit > 0 && limit < 512, `the heap asked for is the one it got (${limit} MiB)`);
  assert.equal(lines.filter(isLogEvent).find((event) => event.code === 'sillytavern.heap')?.params?.heap, 64);
  const starved = lines.filter(isLogEvent).find((event) => event.code === 'sillytavern.outOfMemory');
  assert.equal(starved?.params?.heap, 64, text.slice(-6).join('\n'));
  assert.equal(lines.filter(isLogEvent).some((event) => event.code === 'sillytavern.exited'), false, 'said once, as what it was');
  const state = supervisor.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.errorCode, 'sillytavern_out_of_memory');
  assert.match(state.error ?? '', /ran out of memory \(64 MiB\)/u);
  await supervisor.close();
});

test('a start says which part of the SillyTavern startup it is in', () => {
  assert.deepEqual(startupPhase('Compiling frontend libraries...'), { code: 'process.compilingFrontend' });
  assert.deepEqual(startupPhase('webpack 5.105.4 compiled successfully in 754 ms'), { code: 'process.frontendCompiled' });
  assert.deepEqual(startupPhase('SillyTavern 1.18.0'), { code: 'process.loadingVersion', params: { version: '1.18.0' } });
  // The port comes out of the line SillyTavern prints, which is true whatever
  // the console asked for - and is what the log shows instead of a fixed 8000.
  assert.deepEqual(startupPhase('SillyTavern is listening on IPv4: 127.0.0.1:8000'), { code: 'process.listening', params: { port: '8000' } });
  assert.deepEqual(startupPhase('SillyTavern is listening on IPv4: 127.0.0.1:8003'), { code: 'process.listening', params: { port: '8003' } });
  assert.deepEqual(startupPhase('SillyTavern is listening on IPv6: [::1]:8003'), { code: 'process.listening', params: { port: '8003' } });
  assert.equal(startupPhase('Preferring IPv4 for DNS resolution'), null);
});

test('a proxy password SillyTavern prints is not kept in the log', () => {
  assert.equal(withoutPasswords('[Request Proxy] Proxy URL is used: http://user:secret@1.2.3.4:8080'), '[Request Proxy] Proxy URL is used: http://user:***@1.2.3.4:8080');
  assert.equal(withoutPasswords('socks5://u:p%40ss@proxy.example:1080 and https://example.com/a:b'), 'socks5://u:***@proxy.example:1080 and https://example.com/a:b');
  assert.equal(withoutPasswords('Go to: http://127.0.0.1:8000/ to open SillyTavern'), 'Go to: http://127.0.0.1:8000/ to open SillyTavern');
});
