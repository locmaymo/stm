import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  BackupHealth, BackupManifest, ConsoleStatus, Installation, Job, LegalReview,
  ManagerUpdateStatus, OtherDevice, ProcessState, VersionOption,
} from '../../../packages/contracts/src/index.js';
import { failures, translator } from '../src/i18n.js';
import {
  MAX_HOME_NOTICES,
  countAccessWays,
  reconnectProvider,
  selectAccessRow,
  selectBackupRow,
  selectHomeNotices,
  selectProcessHero,
  selectVersionRow,
} from '../src/app/home-model.js';
import type { Resources } from '../src/app/manager.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');

function makeProcess(overrides: Partial<ProcessState> = {}): ProcessState {
  return {
    status: 'running',
    installationId: 'inst-1',
    profileId: 'prof-1',
    pid: 1234,
    startedAt: '2026-12-30T10:00:00.000Z',
    error: null,
    ...overrides,
  };
}

function makeStatus(overrides: Partial<ConsoleStatus> = {}): ConsoleStatus {
  return {
    process: makeProcess(),
    tunnel: { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null },
    managerTunnel: { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null },
    security: {
      status: 'running',
      host: '127.0.0.1',
      port: 8001,
      lan: false,
      passwordConfigured: false,
      passcode: false,
      error: null,
    },
    install: null,
    operation: null,
    ports: { port: 8002, reserved: { manager: 7860, access: 8001 } },
    devices: null,
    r2Problem: null,
    ...overrides,
  };
}

function makeInstallation(overrides: Partial<Installation> = {}): Installation {
  return {
    id: 'inst-1',
    selector: '1.13.4',
    resolvedRef: 'v1.13.4',
    channel: 'release',
    runtimePath: '/runtime',
    markerPath: '/runtime/.stm-installation.json',
    status: 'ready',
    progress: 100,
    step: 'Ready',
    error: null,
    createdAt: '2026-12-30T08:00:00.000Z',
    updatedAt: '2026-12-30T08:00:00.000Z',
    activatedAt: '2026-12-30T08:00:00.000Z',
    ...overrides,
  };
}

function makeHealth(overrides: Partial<BackupHealth> = {}): BackupHealth {
  return {
    local: { on: true, lastAt: '2026-12-30T11:48:00.000Z' },
    cloud: { on: true, lastAt: '2026-12-30T11:48:00.000Z' },
    trouble: null,
    ...overrides,
  };
}

function makeR2(overrides: { durable?: boolean; configured?: boolean; googleState?: 'disconnected' | 'connected' | 'reconnect_required'; cloudflareState?: 'disconnected' | 'connected' | 'reconnect_required'; mode?: 'google' | 'cloudflare' | 'keys' } = {}): Resources['r2'] {
  return {
    config: {
      mode: overrides.mode ?? 'google',
      google: {
        state: overrides.googleState ?? 'disconnected',
        email: null,
        name: null,
        connectedAt: null,
        lastError: null,
        storage: null,
      },
      cloudflare: overrides.cloudflareState ? {
        state: overrides.cloudflareState,
        account: null,
        bucket: null,
        accounts: [],
        dataPath: null,
        restReason: null,
        analyticsGranted: false,
        connectedAt: null,
        lastError: null,
        problem: null,
      } : null,
      enabled: overrides.configured ?? false,
      endpoint: null,
      bucket: null,
      environmentFields: [],
      configured: overrides.configured ?? false,
      lastUploadAt: null,
      transfer: null,
      accessKeyIdMasked: null,
      secretAccessKeyConfigured: false,
      schedule: { hotIntervalMinutes: 5, coldIntervalHours: 6, reconcileIntervalHours: 24 },
      retention: { keepRecent: 24, keepDaily: 30, keepWeekly: 0 },
      limits: { maxStorageBytes: 1e9, maxWriteOperations: 1000, maxReadOperations: 1000 },
      usage: { storageBytes: 0, blobCount: 0, snapshotCount: 0, writeOperations: 0, readOperations: 0, periodStartedAt: '', legacyObjectCount: 0, legacyBytes: 0, lastReconciledAt: null },
      lastFingerprint: null,
      lastRecovery: null,
    },
    storage: {
      durable: overrides.durable ?? true,
      filesystem: overrides.durable === false ? 'tmpfs' : 'ext4',
      assurance: overrides.durable === false ? 'temporary' : 'durable',
    },
  };
}

test('selectProcessHero maps all process states, allows Stop while starting, and formats error reason', () => {
  const running = selectProcessHero(makeProcess({ status: 'running' }), null, { t: vi, fail: viFail });
  assert.equal(running.markState, 'running');
  assert.equal(running.tone, 'ok');
  assert.equal(running.label, 'Đang chạy');
  assert.equal(running.canStop, true);

  const starting = selectProcessHero(makeProcess({ status: 'starting' }), null, { t: vi, fail: viFail });
  assert.equal(starting.markState, 'busy');
  assert.equal(starting.tone, 'go');
  assert.equal(starting.label, 'Đang khởi động');
  assert.equal(starting.canStop, true);

  // Optimistic start from error immediately transitions to starting and enables Stop.
  const retryStarting = selectProcessHero(makeProcess({ status: 'error', error: 'port busy' }), 'starting', { t: vi, fail: viFail });
  assert.equal(retryStarting.status, 'starting');
  assert.equal(retryStarting.canStop, true);

  // Optimistic stop while starting immediately transitions to stopping.
  const stopping = selectProcessHero(makeProcess({ status: 'starting' }), 'stopping', { t: vi, fail: viFail });
  assert.equal(stopping.status, 'stopping');
  assert.equal(stopping.markState, 'busy');
  assert.equal(stopping.canStop, false);

  const errored = selectProcessHero(makeProcess({ status: 'error', error: 'SillyTavern exited with code 1' }), null, { t: vi, fail: viFail });
  assert.equal(errored.label, 'Bị lỗi');
  assert.equal(errored.tone, 'bad');
  assert.equal(errored.error, 'SillyTavern exited with code 1');
});

test('selectAccessRow counts wifi, ready tailscale, and active tunnel link', () => {
  const off = makeStatus();
  assert.equal(countAccessWays(off), 0);
  assert.deepEqual(selectAccessRow(off, vi), { value: 'Đang tắt', tone: 'mu' });

  // Tailscale enabled but status off must not count.
  const tailNotReady = makeStatus({
    security: { ...off.security, lan: true, tailscale: { status: 'off', enabled: true, url: null } },
  });
  assert.equal(countAccessWays(tailNotReady), 1);
  assert.deepEqual(selectAccessRow(tailNotReady, vi), { value: '1 cách đang bật', tone: 'ok' });
  assert.deepEqual(selectAccessRow(tailNotReady, en), { value: '1 way on', tone: 'ok' });

  const two = makeStatus({
    security: { ...off.security, lan: true, tailscale: { status: 'ready', enabled: true, url: 'http://phone:8001' } },
  });
  assert.equal(countAccessWays(two), 2);
  assert.deepEqual(selectAccessRow(two, vi), { value: '2 cách đang bật', tone: 'ok' });

  const allThree = makeStatus({
    security: { ...off.security, lan: true, tailscale: { status: 'ready', enabled: true, url: 'http://phone:8001' } },
    tunnel: { mode: 'quick', status: 'running', url: 'https://demo.example', startedAt: null, error: null },
  });
  assert.equal(countAccessWays(allThree), 3);
  assert.deepEqual(selectAccessRow(allThree, en), { value: '3 ways on', tone: 'ok' });
});

test('selectBackupRow returns null while loading and formats ok, missing, stopped, and nowhere states', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  assert.equal(selectBackupRow(null, { t: vi, locale: 'vi', fail: viFail, now }), null);

  assert.deepEqual(
    selectBackupRow(makeHealth(), { t: vi, locale: 'vi', fail: viFail, now }),
    { value: 'Đủ, 12 phút trước', tone: 'ok' },
  );
  // A copy only on this machine is a copy, and does not pass for a safe one.
  assert.deepEqual(
    selectBackupRow(makeHealth({ cloud: { on: false, lastAt: null } }), { t: vi, locale: 'vi', fail: viFail, now }),
    { value: 'Chỉ trên máy này, 12 phút trước', tone: 'mu' },
  );
  assert.deepEqual(
    selectBackupRow(makeHealth({ trouble: { code: 'nowhere', since: null, detail: null } }), { t: vi, locale: 'vi', fail: viFail, now }),
    { value: 'Chưa có bản sao', tone: 'bad' },
  );
  assert.deepEqual(
    selectBackupRow(makeHealth({ trouble: { code: 'reconnect_required', since: null, detail: null } }), { t: vi, locale: 'vi', fail: viFail, now }),
    { value: 'Đang dừng', tone: 'bad' },
  );
  assert.deepEqual(
    selectBackupRow(makeHealth({ trouble: { code: 'incomplete', since: null, detail: '3' } }), { t: vi, locale: 'vi', fail: viFail, now }),
    { value: 'Thiếu 3 tệp', tone: 'bad' },
  );
  assert.deepEqual(
    selectBackupRow(makeHealth({ trouble: { code: 'incomplete', since: null, detail: '1' } }), { t: en, locale: 'en', fail: viFail, now }),
    { value: 'Missing 1 file', tone: 'bad' },
  );
});

test('selectVersionRow avoids flashing up-to-date before versions load and highlights newer releases', () => {
  const installed: Resources['installations'] = { installations: [makeInstallation()], activeInstallationId: 'inst-1' };
  const versions: VersionOption[] = [
    { selector: 'latest', label: '1.14.0', ref: 'v1.14.0', channel: 'release', tag: '1.14.0', publishedAt: null },
    { selector: '1.13.4', label: '1.13.4', ref: 'v1.13.4', channel: 'release', tag: '1.13.4', publishedAt: null },
  ];

  // Before versions arrive, show only the installed version without claiming up to date.
  assert.deepEqual(selectVersionRow(installed, null, vi), { value: '1.13.4', tone: 'mu' });
  assert.deepEqual(selectVersionRow(installed, versions, vi), { value: '1.13.4, có bản mới', tone: 'go' });

  const upToDate: Resources['installations'] = {
    installations: [makeInstallation({ selector: 'latest', resolvedRef: 'v1.14.0' })],
    activeInstallationId: 'inst-1',
  };
  assert.deepEqual(selectVersionRow(upToDate, versions, vi), { value: '1.14.0, mới nhất', tone: 'mu' });
});

test('selectHomeNotices enforces priority order (a)-(f) and caps at 2 cards', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  const ahead: OtherDevice = {
    id: 'dev-pc',
    label: 'Máy tính',
    at: '2026-12-30T11:40:00.000Z',
    profileId: 'prof-pc',
    snapshotId: 'snap-1',
    sillyTavernVersion: '1.13.4',
    fileCount: 20,
    contents: { chats: 135, characters: 48, worlds: 0, backgrounds: 0, extensions: 0, users: 1, missing: { count: 0, names: [] } },
    relation: 'newer',
  };
  const archives: BackupManifest[] = [{
    schemaVersion: 1,
    id: 'b-1',
    name: 'local.zip',
    createdAt: '2026-12-30T11:00:00.000Z',
    profileId: 'prof-1',
    profileName: 'Main',
    layout: 'data',
    sizeBytes: 1000,
    checksumSha256: 'abc',
    fileCount: 10,
    source: 'created',
    contents: { chats: 132, characters: 48, worlds: 0, backgrounds: 0, extensions: 0, users: 1, missing: { count: 0, names: [] } },
  }];
  const installJob: Job = {
    id: 'job-inst',
    kind: 'installation',
    state: 'running',
    progress: 55,
    step: 'Downloading 1.14.0',
    stepCode: 'install.downloading',
    stepParams: { ref: '1.14.0' },
    installationId: 'inst-2',
    createdAt: '2026-12-30T11:58:00.000Z',
    updatedAt: '2026-12-30T11:59:00.000Z',
    error: null,
  };
  const legal: LegalReview = { required: true, revision: '2026.12', effective: '2026-12-01', accepted: '2026-09-01', acknowledgedAt: null };
  const update: ManagerUpdateStatus = {
    version: '1.3.0',
    checkedAt: '2026-12-30T11:00:00.000Z',
    update: { version: '1.4.0', name: null, notes: 'Fixes', url: 'https://releases.example/v1.4.0', publishedAt: null },
  };

  // All 6 eligible at once -> only (a) reconnect and (b) install survive.
  const topTwo = selectHomeNotices({
    status: makeStatus({ install: installJob, devices: { thisDevice: { id: 'this', label: 'Phone' }, others: [ahead], ahead, checkedAt: null } }),
    installations: { installations: [makeInstallation()], activeInstallationId: 'inst-1' },
    health: makeHealth({ trouble: { code: 'reconnect_required', since: null, detail: null } }),
    r2: makeR2({ durable: false, configured: false, googleState: 'reconnect_required', mode: 'google' }),
    legal,
    update,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    reachedStartJobId: null,
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(topTwo.length, MAX_HOME_NOTICES);
  assert.equal(topTwo[0]?.kind, 'reconnect');
  if (topTwo[0]?.kind === 'reconnect') assert.equal(topTwo[0].provider, 'google');
  assert.equal(topTwo[1]?.kind, 'install');
  if (topTwo[1]?.kind === 'install') {
    assert.equal(topTwo[1].stoppable, true);
    assert.equal(topTwo[1].target, '1.14.0');
  }

  // Once install reaches job.startingSillyTavern, Stop is hidden even if stepCode changes later.
  const nonStoppable = selectHomeNotices({
    status: makeStatus({ install: { ...installJob, stepCode: 'job.startingSillyTavern' } }),
    installations: { installations: [makeInstallation()], activeInstallationId: 'inst-1' },
    health: makeHealth(),
    r2: makeR2({ durable: true, configured: true }),
    legal: null,
    update: null,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    reachedStartJobId: installJob.id,
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(nonStoppable.length, 1);
  assert.equal(nonStoppable[0]?.kind, 'install');
  if (nonStoppable[0]?.kind === 'install') assert.equal(nonStoppable[0].stoppable, false);

  // Without (a) and (b), (c) device ahead + (d) ephemeral appear, with "+3 chat" subtitle.
  const cd = selectHomeNotices({
    status: makeStatus({ devices: { thisDevice: { id: 'this', label: 'Phone' }, others: [ahead], ahead, checkedAt: null } }),
    installations: { installations: [makeInstallation()], activeInstallationId: 'inst-1' },
    health: makeHealth(),
    r2: makeR2({ durable: false, configured: false }),
    legal,
    update,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    reachedStartJobId: null,
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(cd.map((item) => item.kind), ['device', 'ephemeral']);
  if (cd[0]?.kind === 'device') {
    assert.equal(cd[0].name, 'Máy tính');
    assert.equal(cd[0].subtitle, '20 phút trước, thêm 3 chat');
  }

  // Without (a)-(d), (e) legal + (f) stmUpdate appear; dismissing STM release hides (f).
  const ef = selectHomeNotices({
    status: makeStatus(),
    installations: { installations: [makeInstallation()], activeInstallationId: 'inst-1' },
    health: makeHealth(),
    r2: makeR2({ durable: true, configured: true }),
    legal,
    update,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    reachedStartJobId: null,
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(ef.map((item) => item.kind), ['legal', 'stmUpdate']);

  const efDismissed = selectHomeNotices({
    status: makeStatus(),
    installations: { installations: [makeInstallation()], activeInstallationId: 'inst-1' },
    health: makeHealth(),
    r2: makeR2({ durable: true, configured: true }),
    legal,
    update,
    dismissedManagerRelease: '1.4.0',
    archives,
    activeProfileId: 'prof-1',
    reachedStartJobId: null,
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(efDismissed.map((item) => item.kind), ['legal']);

  // Went-back notice appears in slot (b) when install finished by reverting.
  const reverted = selectHomeNotices({
    status: makeStatus(),
    installations: { installations: [makeInstallation()], activeInstallationId: 'inst-1' },
    health: makeHealth(),
    r2: makeR2({ durable: true, configured: true }),
    legal: null,
    update: null,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    reachedStartJobId: null,
    wentBackNotice: { id: 'job-inst', message: '1.14.0 không mở được, đã quay về 1.13.4' },
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(reverted.map((item) => item.kind), ['wentBack']);
});

test('reconnectProvider selects Cloudflare when Cloudflare is the expired connection', () => {
  assert.equal(reconnectProvider(makeR2({ mode: 'cloudflare', cloudflareState: 'reconnect_required', googleState: 'disconnected' })), 'cloudflare');
  assert.equal(reconnectProvider(makeR2({ mode: 'keys', googleState: 'disconnected' })), null);
});
