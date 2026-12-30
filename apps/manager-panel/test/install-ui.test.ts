import test from 'node:test';
import assert from 'node:assert/strict';
import type { Installation, Job } from '../../../packages/contracts/src/index.js';
import { failures, logCatalog, translator } from '../src/i18n.js';
import {
  activeInstallProgress,
  installConfirmBody,
  isInstallStoppable,
  isInstallWentBack,
  resolveInstallFailure,
  runtimeStatusView,
} from '../src/install-ui.js';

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

test('installConfirmBody distinguishes normal updates, saver mode and first installs in both locales', () => {
  const normalInstallVi = installConfirmBody(vi, { kind: 'install', saving: false, installed: true });
  assert.ok(normalInstallVi.includes('Bạn vẫn dùng SillyTavern được'));
  assert.ok(normalInstallVi.includes('khởi động lại'));
  assert.ok(normalInstallVi.includes('Chat và dữ liệu giữ nguyên'));

  const normalReinstallVi = installConfirmBody(vi, { kind: 'reinstall', saving: false, installed: true });
  assert.ok(normalReinstallVi.includes('Bạn vẫn dùng SillyTavern được'));
  assert.ok(normalReinstallVi.includes('khởi động lại'));

  const normalInstallEn = installConfirmBody(en, { kind: 'install', saving: false, installed: true });
  assert.ok(normalInstallEn.includes('keep using SillyTavern'));
  assert.ok(normalInstallEn.includes('restarts'));

  const normalReinstallEn = installConfirmBody(en, { kind: 'reinstall', saving: false, installed: true });
  assert.ok(normalReinstallEn.includes('keep using SillyTavern'));

  // Saver mode warns that SillyTavern stops during install instead of promising live use.
  const savingInstallVi = installConfirmBody(vi, { kind: 'install', saving: true, installed: true });
  assert.ok(savingInstallVi.includes('SillyTavern sẽ tắt trong lúc cài'));
  assert.ok(!savingInstallVi.includes('vẫn dùng'));

  const savingReinstallVi = installConfirmBody(vi, { kind: 'reinstall', saving: true, installed: true });
  assert.ok(savingReinstallVi.includes('SillyTavern sẽ tắt trong lúc cài'));
  assert.ok(!savingReinstallVi.includes('vẫn dùng'));

  const savingInstallEn = installConfirmBody(en, { kind: 'install', saving: true, installed: true });
  assert.ok(savingInstallEn.includes('stops during the install'));
  assert.ok(!savingInstallEn.includes('keep using'));

  // First install does not promise a running copy keeps working.
  const firstVi = installConfirmBody(vi, { kind: 'install', saving: false, installed: false });
  assert.ok(!firstVi.includes('vẫn dùng'));
  const firstEn = installConfirmBody(en, { kind: 'install', saving: false, installed: false });
  assert.ok(!firstEn.includes('keep using'));
});

test('runtimeStatusView keeps Running status while updating beside a running SillyTavern', () => {
  assert.deepEqual(
    runtimeStatusView({ process: { status: 'running' }, installed: true, installingNow: true, installFailed: false, paused: false }),
    { tone: 'online', stateKey: 'console.stateRunning' },
  );
  // After an update fails/reverts and the previous version is running, status stays Running.
  assert.deepEqual(
    runtimeStatusView({ process: { status: 'running' }, installed: true, installingNow: false, installFailed: true, paused: false }),
    { tone: 'online', stateKey: 'console.stateRunning' },
  );
  // When SillyTavern is stopped during install (first install, saver mode, or takeover), show Installing.
  assert.deepEqual(
    runtimeStatusView({ process: { status: 'stopped' }, installed: true, installingNow: true, installFailed: false, paused: false }),
    { tone: 'working', stateKey: 'console.stateInstalling' },
  );
  assert.deepEqual(
    runtimeStatusView({ process: { status: 'stopped' }, installed: false, installingNow: false, installFailed: true, paused: false }),
    { tone: 'attention', stateKey: 'console.stateInstallFailed' },
  );
});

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
