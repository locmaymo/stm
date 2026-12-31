import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Installation, Job, R2Config, R2SnapshotSummary, VersionOption } from '../../../packages/contracts/src/index.js';
import { translator } from '../src/i18n.js';
import { TalkHost } from '../src/app/kit.js';
import {
  DoneStage,
  FailedInstallStage,
  INSTALL_STOP_DELAY_MS,
  InstallStage,
  isInstallActive,
  resolveBackupOffer,
  resolveInstallPhase,
  resolveInstallStages,
  resolveTavernRun,
  shouldOpenChatAfterInstall,
  stopButtonDelayMs,
} from '../src/app/welcome-install.js';
import {
  buildHaveDataOptions,
  latestSnapshotSummary,
  resolveSelectedVersionLabel,
  SourceDetailView,
  SourcesView,
} from '../src/app/welcome-sources.js';

const vi = translator('vi');
const en = translator('en');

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

function makeR2Config(overrides: Partial<R2Config> = {}): R2Config {
  return {
    mode: 'google',
    cloudflare: {
      state: 'disconnected',
      account: null,
      bucket: null,
      accounts: [],
      dataPath: null,
      restReason: null,
      analyticsGranted: false,
      connectedAt: null,
      lastError: null,
      problem: null,
    },
    google: {
      state: 'disconnected',
      email: null,
      name: null,
      connectedAt: null,
      lastError: null,
      storage: null,
    },
    enabled: false,
    endpoint: null,
    bucket: null,
    environmentFields: [],
    configured: false,
    lastUploadAt: null,
    transfer: null,
    accessKeyIdMasked: null,
    secretAccessKeyConfigured: false,
    schedule: { hotIntervalMinutes: 5, coldIntervalHours: 6, reconcileIntervalHours: 24 },
    retention: { keepRecent: 12, keepDaily: 7, keepWeekly: 4 },
    limits: { maxStorageBytes: 10_000_000_000, maxWriteOperations: 100_000, maxReadOperations: 1_000_000 },
    usage: {
      storageBytes: 0,
      blobCount: 0,
      snapshotCount: 0,
      writeOperations: 0,
      readOperations: 0,
      periodStartedAt: '2026-12-01T00:00:00.000Z',
      legacyObjectCount: 0,
      legacyBytes: 0,
      lastReconciledAt: null,
    },
    lastFingerprint: null,
    lastRecovery: null,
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

test('resolveInstallStages builds the three ordered stages with exact final step name and offline pause', () => {
  const downloading = resolveInstallStages('downloading', false);
  assert.deepEqual(downloading.map((item) => item.state), ['active', 'pending', 'pending']);
  assert.equal(vi(downloading[2]!.labelKey), 'Khởi động SillyTavern');
  assert.equal(en(downloading[2]!.labelKey), 'Start SillyTavern');

  const paused = resolveInstallStages('installing', true);
  assert.deepEqual(paused.map((item) => item.state), ['done', 'paused', 'pending']);

  const done = resolveInstallStages('starting', false, true);
  assert.deepEqual(done.map((item) => item.state), ['done', 'done', 'done']);
});

test('resolveTavernRun keeps the picture honest about actual setup and process state', () => {
  assert.equal(resolveTavernRun('greet', 'downloading', 'stopped'), 'missing');
  assert.equal(resolveTavernRun('installing', 'downloading', 'stopped'), 'installing');
  assert.equal(resolveTavernRun('installing', 'starting', 'starting'), 'starting');
  assert.equal(resolveTavernRun('installing', 'starting', 'running'), 'running');
  assert.equal(resolveTavernRun('done', 'starting', 'running'), 'running');
  assert.equal(resolveTavernRun('done', 'starting', 'starting'), 'starting');
  assert.equal(resolveTavernRun('done', 'starting', 'stopped'), 'stopped');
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

test('resolveBackupOffer avoids flashing invite while loading and reflects already-connected storage', () => {
  assert.deepEqual(resolveBackupOffer(null), { kind: 'loading' });

  const unlinked = makeR2Config();
  assert.deepEqual(resolveBackupOffer(unlinked), { kind: 'invite', google: true, cloudflare: true });

  const noOAuth = makeR2Config({ google: null, cloudflare: null });
  assert.deepEqual(resolveBackupOffer(noOAuth), { kind: 'none' });

  const linkedGoogle = makeR2Config({
    mode: 'google',
    configured: true,
    google: {
      state: 'connected',
      email: 'user@example.invalid',
      name: 'User',
      connectedAt: '2026-12-30T10:00:00.000Z',
      lastError: null,
      storage: null,
    },
  });
  assert.deepEqual(resolveBackupOffer(linkedGoogle), {
    kind: 'connected',
    mode: 'google',
    account: 'user@example.invalid',
  });
});

test('buildHaveDataOptions offers Drive, ZIP, optional Termux, and another STM device', () => {
  const picked: string[] = [];
  const withoutTermux = buildHaveDataOptions({
    hasGoogle: true,
    hasTermux: false,
    onDrive: () => picked.push('drive'),
    onZip: () => picked.push('zip'),
    onTermux: () => picked.push('termux'),
    onMachine: () => picked.push('machine'),
  });
  assert.deepEqual(withoutTermux.map((item) => item.id), ['drive', 'zip', 'machine']);

  const withTermux = buildHaveDataOptions({
    hasGoogle: true,
    hasTermux: true,
    onDrive: () => picked.push('drive'),
    onZip: () => picked.push('zip'),
    onTermux: () => picked.push('termux'),
    onMachine: () => picked.push('machine'),
  });
  assert.deepEqual(withTermux.map((item) => item.id), ['drive', 'zip', 'termux', 'machine']);

  for (const item of withTermux) item.onPick();
  assert.deepEqual(picked, ['drive', 'zip', 'termux', 'machine']);

  const sourcesHtml = renderToStaticMarkup(createElement(TalkHost, {
    t: vi,
    children: createElement(SourcesView, {
      t: vi,
      items: withoutTermux,
      driveConnected: false,
      onBack: () => undefined,
    }),
  }));
  assert.ok(sourcesHtml.includes(vi('welcome.haveTitle')));
  assert.ok(sourcesHtml.includes('Google Drive'));
  assert.ok(sourcesHtml.includes(vi('welcome.haveZip')));
  assert.ok(sourcesHtml.includes(vi('welcome.haveMachine')));
  assert.ok(!sourcesHtml.includes('Termux'));
});

test('resolveSelectedVersionLabel and latestSnapshotSummary handle empty and populated lists', () => {
  assert.equal(resolveSelectedVersionLabel(null, 'latest', vi), null);
  const versions: readonly VersionOption[] = [
    { selector: 'latest', label: 'Latest', ref: '1.14.0', channel: 'release', tag: '1.14.0', publishedAt: null },
    { selector: 'staging', label: 'Staging', ref: 'staging', channel: 'staging', tag: null, publishedAt: null },
  ];
  assert.equal(resolveSelectedVersionLabel(versions, 'latest', vi), '1.14.0');
  assert.equal(resolveSelectedVersionLabel(versions, 'staging', vi), vi('version.stagingBranch'));

  const snaps: readonly R2SnapshotSummary[] = [
    { id: 's1', profileId: 'p1', createdAt: '2026-12-29T10:00:00.000Z', indexBytes: 100, fileCount: 10, dataBytes: 1000 },
    { id: 's2', profileId: 'p1', createdAt: '2026-12-30T10:00:00.000Z', indexBytes: 100, fileCount: 12, dataBytes: 1200 },
  ];
  assert.equal(latestSnapshotSummary(snaps)?.id, 's2');
  assert.equal(latestSnapshotSummary([]), null);
});

test('InstallStage, FailedInstallStage, DoneStage, and SourceDetailView render real states', () => {
  const runningHtml = renderToStaticMarkup(createElement(InstallStage, {
    t: vi,
    phase: 'installing',
    percent: 62,
    offline: false,
    canStop: false,
    stopping: false,
    onStop: () => undefined,
    onHaveData: () => undefined,
  }));
  assert.ok(runningHtml.includes(vi('welcome.settingUp')));
  assert.ok(runningHtml.includes(vi('welcome.installing')));
  assert.ok(runningHtml.includes('Khởi động SillyTavern'));
  assert.ok(!runningHtml.includes('bật đèn'));
  assert.ok(runningHtml.includes('62%'));
  assert.ok(runningHtml.includes('aria-valuenow="62"'));
  assert.ok(runningHtml.includes(vi('welcome.haveData')));
  assert.ok(/visibility:hidden[^>]*>[^<]*</u.test(runningHtml));

  const offlineHtml = renderToStaticMarkup(createElement(InstallStage, {
    t: vi,
    phase: 'downloading',
    percent: 15,
    offline: true,
    canStop: true,
    stopping: false,
    onStop: () => undefined,
    onHaveData: () => undefined,
  }));
  assert.ok(offlineHtml.includes(vi('welcome.offlineTitle')));
  assert.ok(offlineHtml.includes(`>${vi('welcome.stop')}<`));

  const failedHtml = renderToStaticMarkup(createElement(TalkHost, {
    t: vi,
    children: createElement(FailedInstallStage, {
      t: vi,
      reason: 'Download failed',
      busy: false,
      versionLabel: '1.14.0',
      onPickVersion: () => undefined,
      onRetry: () => undefined,
      onHaveData: () => undefined,
    }),
  }));
  assert.ok(failedHtml.includes(vi('welcome.failedTitle')));
  assert.ok(failedHtml.includes('Download failed'));
  assert.ok(failedHtml.includes(vi('welcome.versionLabel')));
  assert.ok(failedHtml.includes(vi('welcome.retry')));

  const doneInviteHtml = renderToStaticMarkup(createElement(DoneStage, {
    t: vi,
    locale: 'vi',
    version: '1.14.0',
    processStatus: 'running',
    summary: null,
    offer: { kind: 'invite', google: true, cloudflare: true },
    waiting: null,
    openingChat: false,
    inviteDismissed: false,
    onOpenChat: () => undefined,
    onConnect: () => undefined,
    onDismissInvite: () => undefined,
    onHome: () => undefined,
  }));
  assert.ok(doneInviteHtml.includes(vi('welcome.readyTitle')));
  assert.ok(doneInviteHtml.includes(vi('welcome.openSillyTavern')));
  assert.ok(doneInviteHtml.includes(vi('welcome.connectDrive')));
  assert.ok(doneInviteHtml.includes(vi('welcome.connectCloudflare')));
  assert.ok(doneInviteHtml.includes(vi('welcome.later')));

  const doneConnectedHtml = renderToStaticMarkup(createElement(DoneStage, {
    t: vi,
    locale: 'vi',
    version: '1.14.0',
    processStatus: 'running',
    summary: { chats: 12, characters: 4, sizeBytes: 1024 },
    offer: { kind: 'connected', mode: 'google', account: 'user@example.invalid' },
    waiting: null,
    openingChat: false,
    inviteDismissed: false,
    onOpenChat: () => undefined,
    onConnect: () => undefined,
    onDismissInvite: () => undefined,
    onHome: () => undefined,
  }));
  assert.ok(doneConnectedHtml.includes(vi('welcome.connectedDrive')));
  assert.ok(doneConnectedHtml.includes('user@example.invalid'));
  assert.ok(!doneConnectedHtml.includes(vi('welcome.connectDrive')));

  const driveDetailHtml = renderToStaticMarkup(createElement(TalkHost, {
    t: vi,
    children: createElement(SourceDetailView, {
      t: vi,
      locale: 'vi',
      source: 'drive',
      r2Config: makeR2Config(),
      snapshots: [],
      devices: null,
      waiting: null,
      busy: false,
      onBack: () => undefined,
      onConnect: () => undefined,
      onPickZip: () => undefined,
      onPickDevice: () => undefined,
      onStartInstall: () => undefined,
    }),
  }));
  assert.ok(driveDetailHtml.includes(vi('welcome.signInGoogle')));
});
