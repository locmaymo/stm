import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Installation, Job } from '../../../packages/contracts/src/index.js';
import { translator } from '../src/i18n.js';
import {
  buildHaveDataOptions,
  FailedInstallStage,
  HaveDataSheet,
  INSTALL_STOP_DELAY_MS,
  InstallStage,
  isInstallActive,
  resolveInstallPhase,
  shouldOpenChatAfterInstall,
  stopButtonDelayMs,
} from '../src/app/welcome-install.js';

const vi = translator('vi');

function makeInstallation(overrides: Partial<Installation> = {}): Installation {
  return {
    id: 'inst-1',
    selector: 'latest',
    resolvedRef: '1.14.0',
    channel: 'release',
    runtimePath: '/runtime',
    markerPath: '/runtime/.stm-installation.json',
    status: 'downloading',
    progress: 25,
    step: 'Downloading 1.14.0',
    stepCode: 'install.downloading',
    error: null,
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:05.000Z',
    activatedAt: null,
    ...overrides,
  };
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-inst-1',
    kind: 'installation',
    state: 'running',
    progress: 25,
    step: 'Downloading 1.14.0',
    stepCode: 'install.downloading',
    installationId: 'inst-1',
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:05.000Z',
    error: null,
    ...overrides,
  };
}

test('isInstallActive detects running jobs and in-flight installation records', () => {
  assert.equal(isInstallActive(undefined, null), false);
  assert.equal(isInstallActive(makeInstallation({ status: 'ready' }), null), false);
  assert.equal(isInstallActive(makeInstallation({ status: 'failed' }), null), false);
  assert.equal(isInstallActive(makeInstallation({ status: 'downloading' }), null), true);
  assert.equal(isInstallActive(makeInstallation({ status: 'installing' }), null), true);
  assert.equal(isInstallActive(makeInstallation({ status: 'health_check' }), null), true);
  assert.equal(isInstallActive(undefined, makeJob({ state: 'queued' })), true);
  assert.equal(isInstallActive(undefined, makeJob({ state: 'running' })), true);
  assert.equal(isInstallActive(undefined, makeJob({ state: 'failed' })), false);
  assert.equal(isInstallActive(undefined, makeJob({ state: 'canceled' })), false);
});

test('resolveInstallPhase maps step codes, statuses, and percentages to the three display phases', () => {
  assert.equal(resolveInstallPhase({ step: '', stepCode: 'install.downloading', progress: 20 }, 'downloading', 'stopped'), 'downloading');
  assert.equal(resolveInstallPhase({ step: '', stepCode: 'install.extracting', progress: 40 }, 'extracting', 'stopped'), 'downloading');
  assert.equal(resolveInstallPhase({ step: '', stepCode: 'install.installingDependencies', progress: 65 }, 'installing', 'stopped'), 'installing');
  assert.equal(resolveInstallPhase({ step: '', stepCode: 'job.startingSillyTavern', progress: 96 }, 'ready', 'starting'), 'starting');
  assert.equal(resolveInstallPhase(null, 'health_check', 'stopped'), 'starting');
  assert.equal(resolveInstallPhase(null, 'installing', 'stopped'), 'installing');
  assert.equal(resolveInstallPhase(null, undefined, 'starting'), 'starting');
  assert.equal(resolveInstallPhase({ step: 'Working', progress: 10 }, undefined, 'stopped'), 'downloading');
  assert.equal(resolveInstallPhase({ step: 'Working', progress: 60 }, undefined, 'stopped'), 'installing');
  assert.equal(resolveInstallPhase({ step: 'Working', progress: 95 }, undefined, 'stopped'), 'starting');
});

test('stopButtonDelayMs counts elapsed time from job start and clamps to zero', () => {
  const start = Date.parse('2026-12-30T10:00:00.000Z');
  assert.equal(stopButtonDelayMs('2026-12-30T10:00:00.000Z', start), INSTALL_STOP_DELAY_MS);
  assert.equal(stopButtonDelayMs('2026-12-30T10:00:00.000Z', start + 12_000), INSTALL_STOP_DELAY_MS - 12_000);
  assert.equal(stopButtonDelayMs('2026-12-30T10:00:00.000Z', start + INSTALL_STOP_DELAY_MS + 5000), 0);
  assert.equal(stopButtonDelayMs(null, start), INSTALL_STOP_DELAY_MS);
  assert.equal(stopButtonDelayMs('not-a-date', start), INSTALL_STOP_DELAY_MS);
});

test('shouldOpenChatAfterInstall opens chat exactly once when an observed install reaches running', () => {
  assert.equal(shouldOpenChatAfterInstall(false, false, 'running'), false);
  assert.equal(shouldOpenChatAfterInstall(true, false, 'starting'), false);
  assert.equal(shouldOpenChatAfterInstall(true, false, 'stopped'), false);
  assert.equal(shouldOpenChatAfterInstall(true, false, 'running'), true);
  assert.equal(shouldOpenChatAfterInstall(true, true, 'running'), false);
});

test('buildHaveDataOptions offers Google Drive and ZIP, adds Termux only when available, and omits local folder', () => {
  const picked: string[] = [];
  const withoutTermux = buildHaveDataOptions({
    t: vi,
    hasTermux: false,
    onDrive: () => picked.push('drive'),
    onZip: () => picked.push('zip'),
    onTermux: () => picked.push('termux'),
  });
  assert.deepEqual(withoutTermux.map((item) => item.id), ['google', 'zip']);

  const withTermux = buildHaveDataOptions({
    t: vi,
    hasTermux: true,
    onDrive: () => picked.push('drive'),
    onZip: () => picked.push('zip'),
    onTermux: () => picked.push('termux'),
  });
  assert.deepEqual(withTermux.map((item) => item.id), ['google', 'zip', 'termux']);

  for (const item of withTermux) item.onPick();
  assert.deepEqual(picked, ['drive', 'zip', 'termux']);

  const sheetHtml = renderToStaticMarkup(createElement(HaveDataSheet, {
    t: vi,
    items: withoutTermux,
    onClose: () => undefined,
  }));
  assert.ok(sheetHtml.includes(vi('welcome.haveTitle')));
  assert.ok(sheetHtml.includes('Google Drive'));
  assert.ok(sheetHtml.includes(vi('welcome.haveZip')));
  assert.ok(!sheetHtml.includes('Termux'));
});

test('InstallStage and FailedInstallStage render progress, stop control, and failure reason', () => {
  const runningHtml = renderToStaticMarkup(createElement(InstallStage, {
    t: vi,
    phase: 'installing',
    percent: 62,
    canStop: false,
    stopping: false,
    onStop: () => undefined,
    onHaveData: () => undefined,
  }));
  assert.ok(runningHtml.includes(vi('welcome.installing')));
  assert.ok(runningHtml.includes('aria-valuenow="62"'));
  assert.ok(runningHtml.includes(vi('welcome.willOpen')));
  assert.ok(runningHtml.includes(vi('welcome.haveData')));
  // Its place is held from the start, so nothing moves when it appears.
  assert.ok(/visibility:hidden[^>]*>[^<]*</u.test(runningHtml));

  const slowHtml = renderToStaticMarkup(createElement(InstallStage, {
    t: vi,
    phase: 'downloading',
    percent: 15,
    canStop: true,
    stopping: false,
    onStop: () => undefined,
    onHaveData: () => undefined,
  }));
  assert.ok(slowHtml.includes(`>${vi('welcome.stop')}<`));

  const failedHtml = renderToStaticMarkup(createElement(FailedInstallStage, {
    t: vi,
    reason: 'Download failed',
    busy: false,
    onRetry: () => undefined,
    onHaveData: () => undefined,
  }));
  assert.ok(failedHtml.includes(vi('welcome.failedTitle')));
  assert.ok(failedHtml.includes('Download failed'));
  assert.ok(failedHtml.includes(vi('welcome.retry')));
});
