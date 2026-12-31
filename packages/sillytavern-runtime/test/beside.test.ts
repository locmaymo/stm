import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { getPlatformPaths } from '../../platform/src/index.js';
import { INSTALL_CANCELED, RuntimeError, RuntimeManager, assertInstallationMarker } from '../src/index.js';
import { logLineText } from '../../contracts/src/index.js';

const exec = promisify(execFile);

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

async function multiVersionRepository(root: string): Promise<string> {
  const repository = join(root, 'source');
  await exec('git', ['init', repository]);
  await exec('git', ['-C', repository, 'config', 'user.email', 'stm@test.local']);
  await exec('git', ['-C', repository, 'config', 'user.name', 'STM Test']);
  await writeFile(join(repository, '.gitignore'), 'node_modules/\nplugins/\npublic/scripts/extensions/third-party/*\n!public/scripts/extensions/third-party/.gitkeep\n*.local\n', 'utf8');
  await writeFile(join(repository, 'package.json'), '{"name":"sillytavern","scripts":{"start":"node server.js"}}', 'utf8');
  await writeFile(join(repository, 'server.js'), 'module.exports = "v1";\n', 'utf8');
  await mkdir(join(repository, 'public', 'scripts', 'extensions', 'third-party'), { recursive: true });
  await writeFile(join(repository, 'public', 'scripts', 'extensions', 'third-party', '.gitkeep'), '', 'utf8');
  await exec('git', ['-C', repository, 'add', '.']);
  await exec('git', ['-C', repository, 'commit', '-m', 'v1']);
  await exec('git', ['-C', repository, 'tag', '1.0.0']);

  await writeFile(join(repository, 'server.js'), 'module.exports = "v2";\n', 'utf8');
  await mkdir(join(repository, 'plugins'), { recursive: true });
  await writeFile(join(repository, 'plugins', 'README.md'), 'built-in plugin docs\n', 'utf8');
  await exec('git', ['-C', repository, 'add', '-f', 'server.js', 'plugins/README.md']);
  await exec('git', ['-C', repository, 'commit', '-m', 'v2']);
  await exec('git', ['-C', repository, 'tag', '2.0.0']);

  await writeFile(join(repository, 'server.js'), 'module.exports = "v3";\n', 'utf8');
  await exec('git', ['-C', repository, 'add', 'server.js']);
  await exec('git', ['-C', repository, 'commit', '-m', 'v3']);
  await exec('git', ['-C', repository, 'tag', '3.0.0']);
  return repository;
}

test('beside install leaves active slot untouched until takeOver, moves user files, and reverts cleanly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-beside-revert-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = await multiVersionRepository(root);
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: join(root, 'manager') } });

  let takeOverCalled = false;
  let healthCheckedPath: string | null = null;
  let markerBefore = '';

  const runtime = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async (runtimePath) => {
      if (markerBefore) {
        assert.equal(takeOverCalled, false, 'takeOver must not run before dependencies finish');
        assert.equal(runtimePath, `${paths.runtime}-2`);
        assert.equal(await readFile(join(paths.runtime, '.stm-installation.json'), 'utf8'), markerBefore);
        assert.equal(await exists(join(paths.runtime, 'plugins', 'my-plugin', 'index.js')), true);
      }
    },
    healthCheck: async (runtimePath) => {
      if (markerBefore) {
        healthCheckedPath = runtimePath;
        assert.equal(takeOverCalled, false, 'takeOver must wait until health check finishes');
        assert.equal(await readFile(join(paths.runtime, '.stm-installation.json'), 'utf8'), markerBefore);
      }
    },
  });

  const first = await runtime.install('1.0.0');
  assert.equal(first.runtimePath, paths.runtime);
  markerBefore = await readFile(first.markerPath, 'utf8');

  // Add a server plugin, a third-party extension, and a gitignored file beside SillyTavern's code.
  await mkdir(join(first.runtimePath, 'plugins', 'my-plugin'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'my-plugin', 'index.js'), 'plugin-code\n', 'utf8');
  await mkdir(join(first.runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'my-ext'), { recursive: true });
  await writeFile(join(first.runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'my-ext', 'index.js'), 'ext-code\n', 'utf8');
  await writeFile(join(first.runtimePath, 'custom.local'), 'ignored-but-kept\n', 'utf8');

  const steps: string[] = [];
  const second = await runtime.queueInstall(
    '2.0.0',
    (progress) => { steps.push(`${progress.progress}:${progress.step.code}`); },
    async (report) => {
      assert.equal(healthCheckedPath, `${paths.runtime}-2`, 'new slot must already be health-checked before takeOver');
      assert.equal(await exists(join(first.runtimePath, 'plugins', 'my-plugin', 'index.js')), true, 'plugins stay in old slot until SillyTavern stops');
      takeOverCalled = true;
      await report(92, { code: 'install.checking', message: 'Switching to new version' });
    },
    undefined,
    { beside: async () => true },
  ).promise;

  assert.equal(takeOverCalled, true);
  assert.ok(steps.includes('92:install.checking'));
  assert.equal(second.status, 'ready');
  assert.equal(second.runtimePath, `${paths.runtime}-2`);
  assert.equal((await runtime.getActiveInstallation())?.id, second.id);
  assert.equal(await readFile(join(second.runtimePath, 'plugins', 'my-plugin', 'index.js'), 'utf8'), 'plugin-code\n');
  assert.equal((await readFile(join(second.runtimePath, 'plugins', 'README.md'), 'utf8')).replaceAll('\r\n', '\n'), 'built-in plugin docs\n');
  assert.equal(await readFile(join(second.runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'my-ext', 'index.js'), 'utf8'), 'ext-code\n');
  assert.equal(await readFile(join(second.runtimePath, 'custom.local'), 'utf8'), 'ignored-but-kept\n');
  assert.equal(await exists(first.runtimePath), true, 'previous slot stays on disk until keep or revert');
  assert.equal((await runtime.getInstallation(first.id))?.status, 'ready');

  // Revert moves user files back, restores previous as active, deletes new slot, and marks new record failed.
  const reverted = await runtime.revertInstallation();
  assert.equal(reverted?.id, first.id);
  assert.equal((await runtime.getActiveInstallation())?.id, first.id);
  assert.equal(await exists(second.runtimePath), false, 'reverted slot is removed');
  assert.equal(await readFile(join(first.runtimePath, 'plugins', 'my-plugin', 'index.js'), 'utf8'), 'plugin-code\n');
  assert.equal(await readFile(join(first.runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'my-ext', 'index.js'), 'utf8'), 'ext-code\n');
  assert.equal(await readFile(join(first.runtimePath, 'custom.local'), 'utf8'), 'ignored-but-kept\n');
  await assertInstallationMarker(reverted!);
  const failedSecond = await runtime.getInstallation(second.id);
  assert.equal(failedSecond?.status, 'failed');
  assert.ok((failedSecond?.error ?? '').length > 0);
  assert.equal(await runtime.revertInstallation(), null, 'a second revert has nothing left to undo');
});

test('consecutive beside installs alternate slots, keepInstallation removes the old one, and in-place reuses slot 2', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-beside-alternate-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = await multiVersionRepository(root);
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: join(root, 'manager') } });
  const runtime = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => undefined,
    healthCheck: async () => undefined,
  });

  const first = await runtime.install('1.0.0');
  assert.equal(first.runtimePath, paths.runtime);
  await mkdir(join(first.runtimePath, 'plugins', 'kept'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'kept', 'index.js'), 'alive\n', 'utf8');

  const second = await runtime.queueInstall('2.0.0', undefined, async () => undefined, undefined, { beside: async () => true }).promise;
  assert.equal(second.runtimePath, `${paths.runtime}-2`);
  await runtime.keepInstallation();
  await runtime.settled();
  assert.equal(await exists(first.runtimePath), false, 'old slot removed in background after keep');
  assert.equal(await runtime.getInstallation(first.id), null, 'old record removed after keep');
  assert.equal(await readFile(join(second.runtimePath, 'plugins', 'kept', 'index.js'), 'utf8'), 'alive\n');

  const third = await runtime.queueInstall('3.0.0', undefined, async () => undefined, undefined, { beside: async () => true }).promise;
  assert.equal(third.runtimePath, paths.runtime, 'third install alternates back to slot 1');
  assert.equal(third.replacedRef, second.resolvedRef, 'the version before is remembered after its record is gone');
  await runtime.keepInstallation();
  await runtime.settled();
  assert.equal(await exists(second.runtimePath), false);
  assert.equal(await readFile(join(third.runtimePath, 'plugins', 'kept', 'index.js'), 'utf8'), 'alive\n');

  // Move to slot 2 again, then do an in-place install (beside: false): takeOver runs first and slot 2 is reused.
  const fourth = await runtime.queueInstall('2.0.0', undefined, async () => undefined, undefined, { beside: async () => true }).promise;
  await runtime.keepInstallation();
  await runtime.settled();
  assert.equal(fourth.runtimePath, `${paths.runtime}-2`);

  const order: string[] = [];
  const inPlace = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => { order.push('deps'); },
    healthCheck: async () => { order.push('health'); },
  });
  const fifth = await inPlace.queueInstall(
    '3.0.0',
    undefined,
    async () => { order.push('takeOver'); },
    undefined,
    { beside: async () => false, fresh: true },
  ).promise;
  assert.equal(fifth.status, 'ready');
  assert.equal(fifth.runtimePath, `${paths.runtime}-2`, 'in-place install reuses whichever slot is active');
  assert.deepEqual(order, ['takeOver', 'deps', 'health']);
  assert.equal(fifth.replacedRef, fourth.resolvedRef);
  const again = await inPlace.queueInstall('3.0.0', undefined, async () => undefined, undefined, { beside: async () => false }).promise;
  assert.equal(again.replacedRef, fourth.resolvedRef, 'the same version again still goes back to the one before it');
});

test('beside install handles npm failure, takeOver failure, cancel before takeOver, and ignores cancel after takeOver', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-beside-errors-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = await multiVersionRepository(root);
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: join(root, 'manager') } });

  const base = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => undefined,
    healthCheck: async () => undefined,
  });
  const first = await base.install('1.0.0');
  await mkdir(join(first.runtimePath, 'plugins', 'safe'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'safe', 'index.js'), 'safe\n', 'utf8');
  const markerBefore = await readFile(first.markerPath, 'utf8');

  // 1. npm failure: new slot removed, old slot untouched, takeOver never called.
  let takeOverCalled = false;
  const npmFail = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => { throw new RuntimeError('npm_failed', 'npm crashed'); },
    healthCheck: async () => undefined,
  });
  const failedNpm = await npmFail.queueInstall('2.0.0', undefined, async () => { takeOverCalled = true; }, undefined, { beside: async () => true }).promise;
  assert.equal(failedNpm.status, 'failed');
  assert.equal(failedNpm.errorCode, 'npm_failed');
  assert.equal(takeOverCalled, false);
  assert.equal(await exists(`${paths.runtime}-2`), false);
  assert.equal((await npmFail.getActiveInstallation())?.id, first.id);
  assert.equal(await readFile(first.markerPath, 'utf8'), markerBefore);
  assert.equal(await exists(join(first.runtimePath, 'plugins', 'safe', 'index.js')), true);

  // 2. takeOver failure: new slot removed, old slot still active and untouched.
  const takeOverFail = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => undefined,
    healthCheck: async () => undefined,
  });
  const failedTakeOver = await takeOverFail.queueInstall(
    '2.0.0',
    undefined,
    async () => { throw new Error('could not stop SillyTavern'); },
    undefined,
    { beside: async () => true },
  ).promise;
  assert.equal(failedTakeOver.status, 'failed');
  assert.equal(failedTakeOver.error, 'could not stop SillyTavern');
  assert.equal(await exists(`${paths.runtime}-2`), false);
  assert.equal((await takeOverFail.getActiveInstallation())?.id, first.id);
  assert.equal(await readFile(first.markerPath, 'utf8'), markerBefore);

  // 3. Cancel during installDependencies: new slot removed, record dropped, old slot untouched.
  const abortDeps = new AbortController();
  let takeOverOnCancel = false;
  const cancelDeps = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async (_runtimePath, _onLine, signal) => {
      abortDeps.abort();
      if (signal?.aborted) throw new RuntimeError(INSTALL_CANCELED, 'stopped');
    },
    healthCheck: async () => undefined,
  });
  const canceled = await cancelDeps.queueInstall(
    '2.0.0',
    undefined,
    async () => { takeOverOnCancel = true; },
    abortDeps.signal,
    { beside: async () => true },
  ).promise;
  assert.equal(canceled.errorCode, INSTALL_CANCELED);
  assert.equal(takeOverOnCancel, false);
  assert.equal(await exists(`${paths.runtime}-2`), false);
  assert.equal(await cancelDeps.getInstallation(canceled.id), null);
  assert.equal((await cancelDeps.getActiveInstallation())?.id, first.id);

  // 3b. Handover failure after takeOver: moved plugins roll back to slot 1, slot 2 removed, slot 1 stays active.
  const handoverFail = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => undefined,
    healthCheck: async () => undefined,
  });
  const failedHandover = await handoverFail.queueInstall(
    '2.0.0',
    undefined,
    async () => {
      // Blocking the marker path with a directory makes writeMarker fail after plugins have already moved.
      await mkdir(join(`${paths.runtime}-2`, '.stm-installation.json'), { recursive: true });
    },
    undefined,
    { beside: async () => true },
  ).promise;
  assert.equal(failedHandover.status, 'failed');
  assert.equal(await exists(`${paths.runtime}-2`), false, 'failed beside slot removed after handover rollback');
  assert.equal((await handoverFail.getActiveInstallation())?.id, first.id);
  assert.equal(await readFile(join(first.runtimePath, 'plugins', 'safe', 'index.js'), 'utf8'), 'safe\n', 'plugins moved back on handover failure');

  // 4. Cancel once takeOver returns has no effect: handover finishes cleanly.
  const abortLate = new AbortController();
  const late = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => undefined,
    healthCheck: async () => undefined,
  });
  const finished = await late.queueInstall(
    '2.0.0',
    undefined,
    async () => { abortLate.abort(); },
    abortLate.signal,
    { beside: async () => true },
  ).promise;
  assert.equal(finished.status, 'ready');
  assert.equal(finished.runtimePath, `${paths.runtime}-2`);
  assert.equal((await late.getActiveInstallation())?.id, finished.id);
});

test('canceling during health check or shell-spawned npm kills the child process tree immediately', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-cancel-tree-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = join(root, 'source');
  const healthPidFile = join(root, 'health.pid');
  await exec('git', ['init', repository]);
  await exec('git', ['-C', repository, 'config', 'user.email', 'stm@test.local']);
  await exec('git', ['-C', repository, 'config', 'user.name', 'STM Test']);
  await writeFile(join(repository, 'package.json'), '{"name":"sillytavern","scripts":{"start":"node server.js"}}', 'utf8');
  await writeFile(
    join(repository, 'server.js'),
    [
      "const fs = require('node:fs');",
      `fs.writeFileSync(${JSON.stringify(healthPidFile)}, String(process.pid));`,
      '// dataRoot marker for probeRuntime',
      'setInterval(() => {}, 10_000);',
    ].join('\n'),
    'utf8',
  );
  await exec('git', ['-C', repository, 'add', '.']);
  await exec('git', ['-C', repository, 'commit', '-m', 'hang']);
  await exec('git', ['-C', repository, 'tag', '1.0.0']);

  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: join(root, 'manager') } });

  // 1. Cancel during real probeRuntime.
  const healthAbort = new AbortController();
  const healthRuntime = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    healthCheckTimeoutMs: 30_000,
    installDependencies: async () => undefined,
  });
  const healthJob = healthRuntime.queueInstall('1.0.0', undefined, undefined, healthAbort.signal);
  while (!await exists(healthPidFile)) await new Promise((done) => setTimeout(done, 50));
  const healthPid = Number((await readFile(healthPidFile, 'utf8')).trim());
  healthAbort.abort();
  const healthResult = await healthJob.promise;
  assert.equal(healthResult.errorCode, INSTALL_CANCELED);
  assert.throws(() => process.kill(healthPid, 0), 'health check process must be dead after cancel');

  // 2. Cancel during shell-spawned npm command that starts a grandchild node process.
  const grandchildPidFile = join(root, 'grandchild.pid');
  const childScript = join(root, 'sleeper.cjs');
  await writeFile(
    childScript,
    `require('node:fs').writeFileSync(${JSON.stringify(grandchildPidFile)}, String(process.pid)); setInterval(() => {}, 10_000);\n`,
    'utf8',
  );
  const fakeNpm = process.platform === 'win32' ? join(root, 'fake-npm.cmd') : join(root, 'fake-npm.sh');
  if (process.platform === 'win32') {
    await writeFile(fakeNpm, `@echo off\r\n"${process.execPath}" "${childScript}"\r\n`, 'utf8');
  } else {
    await writeFile(fakeNpm, `#!/bin/sh\nexec "${process.execPath}" "${childScript}"\n`, 'utf8');
    await chmod(fakeNpm, 0o755);
  }
  const npmAbort = new AbortController();
  const npmRuntime = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    npmCommand: fakeNpm,
    healthCheck: async () => undefined,
  });
  const npmJob = npmRuntime.queueInstall('1.0.0', undefined, undefined, npmAbort.signal);
  while (!await exists(grandchildPidFile)) await new Promise((done) => setTimeout(done, 50));
  const grandchildPid = Number((await readFile(grandchildPidFile, 'utf8')).trim());
  npmAbort.abort();
  const npmResult = await npmJob.promise;
  assert.equal(npmResult.errorCode, INSTALL_CANCELED);
  // Allow a brief moment for OS process teardown after taskkill/SIGTERM.
  let alive = true;
  for (let check = 0; check < 20; check += 1) {
    try { process.kill(grandchildPid, 0); await new Promise((done) => setTimeout(done, 50)); }
    catch { alive = false; break; }
  }
  assert.equal(alive, false, 'npm grandchild process must be dead after cancel');
});

test('tidyInstallations recovers from crashes at every milestone and ignores empty state', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-tidy-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = await multiVersionRepository(root);
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: join(root, 'manager') } });

  // Milestone 0: no active installation -> do not touch anything.
  await mkdir(paths.runtime, { recursive: true });
  await writeFile(join(paths.runtime, 'keep.txt'), 'untouched\n', 'utf8');
  const emptyManager = new RuntimeManager({ paths, useGit: true, repositoryUrl: repository, installDependencies: async () => undefined, healthCheck: async () => undefined });
  await emptyManager.tidyInstallations();
  await emptyManager.settled();
  assert.equal(await readFile(join(paths.runtime, 'keep.txt'), 'utf8'), 'untouched\n');
  await rm(paths.runtime, { recursive: true, force: true });

  // Install 1.0.0 into slot 1 with two plugins.
  const runtime = new RuntimeManager({ paths, useGit: true, repositoryUrl: repository, installDependencies: async () => undefined, healthCheck: async () => undefined });
  const first = await runtime.install('1.0.0');
  await mkdir(join(first.runtimePath, 'plugins', 'p1'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'p1', 'index.js'), 'one\n', 'utf8');
  await mkdir(join(first.runtimePath, 'plugins', 'p2'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'p2', 'index.js'), 'two\n', 'utf8');

  // Milestone 1: crashed before git init in slot 2 (non-git junk directory).
  const slot2 = `${paths.runtime}-2`;
  await mkdir(slot2, { recursive: true });
  await writeFile(join(slot2, 'partial.tmp'), 'junk\n', 'utf8');
  await runtime.tidyInstallations();
  await runtime.settled();
  assert.equal(await exists(slot2), false);
  assert.equal(await exists(join(first.runtimePath, 'plugins', 'p1', 'index.js')), true);
  assert.equal(await exists(join(first.runtimePath, 'plugins', 'p2', 'index.js')), true);

  // Milestone 1b: crashed while Git was writing the new version's code. None of it is the user's.
  await exec('git', ['init', slot2]);
  await mkdir(join(slot2, 'public'), { recursive: true });
  await writeFile(join(slot2, 'public', 'only-in-new.js'), 'new code\n', 'utf8');
  await runtime.tidyInstallations();
  await runtime.settled();
  assert.equal(await exists(slot2), false);
  assert.equal(await exists(join(first.runtimePath, 'public', 'only-in-new.js')), false);

  // Milestone 2: crashed midway through moving plugins from slot 1 to slot 2 (before writeActiveInstallation).
  await exec('git', ['clone', '-q', repository, slot2]);
  await mkdir(join(slot2, 'plugins', 'p2'), { recursive: true });
  await writeFile(join(slot2, 'plugins', 'p2', 'index.js'), 'two\n', 'utf8');
  await rm(join(first.runtimePath, 'plugins', 'p2'), { recursive: true, force: true });
  await runtime.tidyInstallations();
  await runtime.settled();
  assert.equal(await exists(slot2), false);
  assert.equal(await readFile(join(first.runtimePath, 'plugins', 'p1', 'index.js'), 'utf8'), 'one\n');
  assert.equal(await readFile(join(first.runtimePath, 'plugins', 'p2', 'index.js'), 'utf8'), 'two\n');

  // Milestone 3: crashed after switching active to slot 2, before keepInstallation ran.
  const second = await runtime.queueInstall('2.0.0', undefined, async () => undefined, undefined, { beside: async () => true }).promise;
  assert.equal(second.runtimePath, slot2);
  // Put an extra user plugin in old slot 1 to confirm tidy brings any missing ones over.
  await mkdir(join(first.runtimePath, 'plugins', 'p3'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'p3', 'index.js'), 'three\n', 'utf8');

  const restarted = new RuntimeManager({ paths, useGit: true, repositoryUrl: repository, installDependencies: async () => undefined, healthCheck: async () => undefined });
  await restarted.tidyInstallations();
  await restarted.settled();
  assert.equal(await exists(first.runtimePath), false, 'old slot removed by tidy');
  assert.equal((await restarted.getActiveInstallation())?.id, second.id);
  assert.deepEqual((await restarted.listInstallations()).map((item) => item.id), [second.id]);
  assert.equal(await readFile(join(slot2, 'plugins', 'p1', 'index.js'), 'utf8'), 'one\n');
  assert.equal(await readFile(join(slot2, 'plugins', 'p2', 'index.js'), 'utf8'), 'two\n');
  assert.equal(await readFile(join(slot2, 'plugins', 'p3', 'index.js'), 'utf8'), 'three\n');
});

test('slot 2 is accepted by migrateLegacyInstallation, moved when paths.runtime changes disk, and works with packs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-slot2-pack-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = await multiVersionRepository(root);
  const dataEnv = { STM_DATA_DIR: join(root, 'manager') };
  const inData = getPlatformPaths({ platform: 'linux', env: dataEnv, mountTable: null });

  const initial = new RuntimeManager({ paths: inData, useGit: true, repositoryUrl: repository, installDependencies: async () => undefined, healthCheck: async () => undefined });
  await initial.install('1.0.0');
  const inSlot2 = await initial.queueInstall('2.0.0', undefined, async () => undefined, undefined, { beside: async () => true }).promise;
  await initial.keepInstallation();
  await initial.settled();
  assert.equal(inSlot2.runtimePath, `${inData.runtime}-2`);

  // 1. On the same paths, slot 2 is normal and migrateLegacyInstallation must NOT reinstall it.
  const samePaths = new RuntimeManager({
    paths: inData,
    useGit: true,
    repositoryUrl: join(root, 'nowhere'),
    installDependencies: async () => { throw new Error('must not reinstall slot 2'); },
    healthCheck: async () => { throw new Error('must not re-check slot 2'); },
  });
  const kept = await samePaths.migrateLegacyInstallation(inSlot2);
  assert.deepEqual(kept, inSlot2);

  // 2. When paths.runtime moves to a separate local disk, <profiles>/runtime-2 IS migrated and packed.
  const onLocal = getPlatformPaths({ platform: 'linux', env: { ...dataEnv, STM_RUNTIME_DIR: join(root, 'local-disk', 'runtime') }, mountTable: null });
  const mover = new RuntimeManager({ paths: onLocal, useGit: true, repositoryUrl: repository, installDependencies: async () => undefined, healthCheck: async () => undefined });
  const moved = await mover.migrateLegacyInstallation(inSlot2);
  await mover.settled();
  assert.equal(moved.runtimePath, onLocal.runtime);
  assert.equal(await exists(`${inData.profiles}/runtime-2`), false, 'old runtime-2 in data dir removed');

  // 3. Install 3.0.0 beside onto local-disk/runtime-2, let savePack run, wipe slot 2, and restore from pack.
  const localSlot2 = await mover.queueInstall('3.0.0', undefined, async () => undefined, undefined, { beside: async () => true }).promise;
  await mover.keepInstallation();
  await mover.settled();
  assert.equal(localSlot2.runtimePath, `${onLocal.runtime}-2`);
  await rm(localSlot2.runtimePath, { recursive: true, force: true });

  const restoredManager = new RuntimeManager({
    paths: onLocal,
    useGit: true,
    repositoryUrl: join(root, 'nowhere'),
    installDependencies: async () => { throw new Error('pack restore must not run npm'); },
    healthCheck: async () => undefined,
  });
  const restored = await restoredManager.migrateLegacyInstallation(localSlot2);
  assert.deepEqual(restored, localSlot2);
  assert.equal((await readFile(join(localSlot2.runtimePath, 'server.js'), 'utf8')).replaceAll('\r\n', '\n'), 'module.exports = "v3";\n');
});

test('handOverCompiled keeps _webpack from health check, moves missing version folders atomically, and logs errors', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-webpack-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = join(root, 'source');
  await exec('git', ['init', repository]);
  await exec('git', ['-C', repository, 'config', 'user.email', 'stm@test.local']);
  await exec('git', ['-C', repository, 'config', 'user.name', 'STM Test']);
  await writeFile(join(repository, 'package.json'), '{"name":"sillytavern","scripts":{"start":"node server.js"}}', 'utf8');
  await writeFile(
    join(repository, 'server.js'),
    [
      "const http = require('node:http');",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const args = process.argv;",
      "const dataRoot = args[args.indexOf('--dataRoot') + 1];",
      "const port = Number(args[args.indexOf('--port') + 1]);",
      "fs.mkdirSync(path.join(dataRoot, '_webpack', 'ver-new'), { recursive: true });",
      "fs.writeFileSync(path.join(dataRoot, '_webpack', 'ver-new', 'bundle.js'), 'compiled-new');",
      "fs.mkdirSync(path.join(dataRoot, '_webpack', 'ver-existing'), { recursive: true });",
      "fs.writeFileSync(path.join(dataRoot, '_webpack', 'ver-existing', 'bundle.js'), 'from-check');",
      "http.createServer((_req, res) => res.end('ok')).listen(port, '127.0.0.1');",
    ].join('\n'),
    'utf8',
  );
  await exec('git', ['-C', repository, 'add', '.']);
  await exec('git', ['-C', repository, 'commit', '-m', 'webpack']);
  await exec('git', ['-C', repository, 'tag', '1.0.0']);

  // Hold a port on loopback to verify probeRuntime picks its own free port independently.
  const blocker = createNetServer();
  await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => { blocker.close(); });

  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: join(root, 'manager') } });
  const lines: string[] = [];
  const runtime = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    healthCheckTimeoutMs: 10_000,
    installDependencies: async () => undefined,
    logger: (line) => lines.push(logLineText(line)),
  });

  const installed = await runtime.install('1.0.0');
  assert.equal(installed.status, 'ready');
  const stored = join(installed.runtimePath, 'node_modules', '.stm-webpack');
  assert.equal(await readFile(join(stored, 'ver-new', 'bundle.js'), 'utf8'), 'compiled-new');

  const dataPath = join(root, 'profile-data');
  await mkdir(join(dataPath, '_webpack', 'ver-existing'), { recursive: true });
  await writeFile(join(dataPath, '_webpack', 'ver-existing', 'bundle.js'), 'keep-existing', 'utf8');

  await runtime.handOverCompiled(dataPath);
  assert.equal(await readFile(join(dataPath, '_webpack', 'ver-new', 'bundle.js'), 'utf8'), 'compiled-new');
  assert.equal(await readFile(join(dataPath, '_webpack', 'ver-existing', 'bundle.js'), 'utf8'), 'keep-existing');
  assert.equal((await readdir(join(dataPath, '_webpack'))).some((name) => name.includes('.tmp-')), false);
  assert.equal(await exists(stored), false, 'stored .stm-webpack is deleted after handover');

  // Errors are logged and never thrown.
  await mkdir(join(stored, 'ver-err'), { recursive: true });
  await writeFile(join(stored, 'ver-err', 'bundle.js'), 'err', 'utf8');
  const notADir = join(root, 'file-not-dir');
  await writeFile(notADir, 'block', 'utf8');
  await runtime.handOverCompiled(notADir);
  assert.ok(lines.some((line) => line.includes('could not hand over compiled frontend')));
});

test('removeInstallations clears both slots, keeps user plugins, and restores them on the next install', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-kept-plugins-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repository = await multiVersionRepository(root);
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: join(root, 'manager') } });
  const runtime = new RuntimeManager({
    paths,
    useGit: true,
    repositoryUrl: repository,
    installDependencies: async () => undefined,
    healthCheck: async () => undefined,
  });

  const first = await runtime.install('1.0.0');
  await mkdir(join(first.runtimePath, 'plugins', 'alpha'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'alpha', 'index.js'), 'alpha\n', 'utf8');
  const second = await runtime.queueInstall('2.0.0', undefined, async () => undefined, undefined, { beside: async () => true }).promise;
  // Leave a second plugin in old slot 1 while both slots exist.
  await mkdir(join(first.runtimePath, 'plugins', 'beta'), { recursive: true });
  await writeFile(join(first.runtimePath, 'plugins', 'beta', 'index.js'), 'beta\n', 'utf8');

  await runtime.removeInstallations();
  assert.equal(await exists(first.runtimePath), false, 'slot 1 removed');
  assert.equal(await exists(second.runtimePath), false, 'slot 2 removed');
  const keptDir = join(paths.profiles, '.kept-plugins');
  assert.equal(await readFile(join(keptDir, 'alpha', 'index.js'), 'utf8'), 'alpha\n');
  assert.equal(await readFile(join(keptDir, 'beta', 'index.js'), 'utf8'), 'beta\n');
  // Tracked plugins/README.md must not have been saved as a user plugin.
  assert.equal(await exists(join(keptDir, 'README.md')), false);

  // Next install restores kept plugins without overwriting tracked files.
  const reinstalled = await runtime.install('2.0.0');
  assert.equal(reinstalled.status, 'ready');
  assert.equal(await readFile(join(reinstalled.runtimePath, 'plugins', 'alpha', 'index.js'), 'utf8'), 'alpha\n');
  assert.equal(await readFile(join(reinstalled.runtimePath, 'plugins', 'beta', 'index.js'), 'utf8'), 'beta\n');
  assert.equal((await readFile(join(reinstalled.runtimePath, 'plugins', 'README.md'), 'utf8')).replaceAll('\r\n', '\n'), 'built-in plugin docs\n');
  assert.equal(await exists(keptDir), false, '.kept-plugins removed once empty');
});
