import test from 'node:test';
import assert from 'node:assert/strict';
import type { Installation, Job } from '../../../packages/contracts/src/index.js';
import { failures, logCatalog, translator } from '../src/i18n.js';
import { activeInstallProgress, isDiskSpaceError, isInstallStoppable, isInstallWentBack, resolveInstallFailure } from '../src/install-ui.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');
const enFail = failures('en');
const viCatalog = logCatalog('vi');

function makeInstallation(overrides: Partial<Installation> = {}): Installation {
  return {
    id: 'inst-1',
    selector: 'latest',
    resolvedRef: '1.14.0',
    channel: 'release',
    runtimePath: '/runtime-2',
    markerPath: '/runtime-2/.stm-installation.json',
    status: 'downloading',
    progress: 40,
    step: 'Downloading 1.14.0',
    stepCode: 'install.downloading',
    error: null,
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:10.000Z',
    activatedAt: null,
    ...overrides,
  };
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-inst-1',
    kind: 'installation',
    state: 'running',
    progress: 40,
    step: 'Downloading 1.14.0',
    stepCode: 'install.downloading',
    installationId: 'inst-1',
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:10.000Z',
    error: null,
    ...overrides,
  };
}

test('isInstallStoppable allows stopping through install.safetyCopy and hides Stop from job.startingSillyTavern onward', () => {
  assert.equal(isInstallStoppable(undefined), true);
  assert.equal(isInstallStoppable('install.waiting'), true);
  assert.equal(isInstallStoppable('install.downloading'), true);
  assert.equal(isInstallStoppable('install.checking'), true);
  assert.equal(isInstallStoppable('install.safetyCopy'), true);

  assert.equal(isInstallStoppable('job.startingSillyTavern'), false);
  assert.equal(isInstallStoppable('install.ready'), false);
  assert.equal(isInstallStoppable('install.wentBack'), false);
  assert.equal(isInstallStoppable('install.failed'), false);
  assert.equal(isInstallStoppable('install.canceled'), false);

  // Once job.startingSillyTavern has been reached, any later step stays non-stoppable.
  assert.equal(isInstallStoppable('install.checking', true), false);
});

test('activeInstallProgress follows the job past installation.ready during job.startingSillyTavern', () => {
  const readyInstall = makeInstallation({ status: 'ready', progress: 100, step: 'Installation ready', stepCode: 'install.ready', updatedAt: '2026-12-30T10:01:00.000Z' });
  const startingJob = makeJob({ progress: 95, step: 'Starting SillyTavern', stepCode: 'job.startingSillyTavern', updatedAt: '2026-12-30T10:00:59.000Z' });
  const progress = activeInstallProgress(readyInstall, startingJob);
  assert.deepEqual(progress, { step: 'Starting SillyTavern', stepCode: 'job.startingSillyTavern', progress: 95 });
});

test('resolveInstallFailure treats install.wentBack as a user-facing error from job or installation', () => {
  const catalogWithWentBack = {
    ...viCatalog,
    install: {
      ...(viCatalog.install as Record<string, unknown>),
      wentBack: 'Bản mới không chạy được với dữ liệu của bạn, đã quay về bản cũ.',
    },
  };

  // Job ended with install.wentBack while active installation is back to ready.
  const wentBackJob = makeJob({
    state: 'failed',
    step: 'New version failed to start; went back to the previous one',
    stepCode: 'install.wentBack',
    error: 'SillyTavern exited',
  });
  const oldReady = makeInstallation({ status: 'ready', stepCode: 'install.ready', error: null });
  assert.equal(isInstallWentBack(oldReady, wentBackJob), true);
  assert.equal(
    resolveInstallFailure({ active: oldReady, job: wentBackJob, process: { error: null }, installingNow: false, t: vi, fail: viFail, catalog: catalogWithWentBack }),
    'Bản mới không chạy được với dữ liệu của bạn, đã quay về bản cũ.',
  );

  // Without a locale entry yet, falls back to the step sentence.
  assert.equal(
    resolveInstallFailure({ active: oldReady, job: wentBackJob, process: { error: null }, installingNow: false, t: en, fail: enFail, catalog: {} }),
    'New version failed to start; went back to the previous one',
  );

  // Also works when install.wentBack is reported on the Installation record itself.
  const wentBackInstall = makeInstallation({ status: 'failed', stepCode: 'install.wentBack', step: 'Reverted to previous version', error: 'exited' });
  assert.equal(isInstallWentBack(wentBackInstall, null), true);
  assert.equal(
    resolveInstallFailure({ active: wentBackInstall, job: null, process: { error: null }, installingNow: false, t: vi, fail: viFail, catalog: catalogWithWentBack }),
    'Bản mới không chạy được với dữ liệu của bạn, đã quay về bản cũ.',
  );

  // While a new install is in progress, stale install failures are not shown.
  assert.equal(
    resolveInstallFailure({ active: wentBackInstall, job: null, process: { error: null }, installingNow: true, t: vi, fail: viFail, catalog: catalogWithWentBack }),
    null,
  );
});

test('isDiskSpaceError and resolveInstallFailure translate out-of-space install errors clearly', () => {
  assert.equal(isDiskSpaceError('no_space', null), true);
  assert.equal(isDiskSpaceError('restore_too_large', null), true);
  assert.equal(isDiskSpaceError(undefined, 'ENOSPC: no space left on device, write'), true);
  assert.equal(isDiskSpaceError(undefined, 'Not enough free disk space'), true);
  assert.equal(isDiskSpaceError('download_failed', 'Connection reset'), false);

  const diskFullInstall = makeInstallation({
    status: 'failed',
    error: 'npm error ENOSPC: no space left on device, mkdir',
  });
  assert.equal(
    resolveInstallFailure({ active: diskFullInstall, job: null, process: { error: null }, installingNow: false, t: vi, fail: viFail, catalog: viCatalog }),
    vi('welcome.diskFull'),
  );
  assert.equal(
    resolveInstallFailure({ active: diskFullInstall, job: null, process: { error: null }, installingNow: false, t: en, fail: enFail, catalog: {} }),
    en('welcome.diskFull'),
  );
});
