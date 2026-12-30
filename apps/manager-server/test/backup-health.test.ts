import assert from 'node:assert/strict';
import test from 'node:test';
import { logEvent, type BackupContents, type BackupManifest, type Profile, type R2Config } from '../../../packages/contracts/src/index.js';
import { WAITING_INSTALLATION } from '../../../packages/profiles/src/index.js';
import { BackupEventHistory, backupHealth, type BackupHealthDeps, type BackupLogEvent } from '../src/backup-health.js';

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: 'profile-1',
    name: 'Default',
    installationId: 'install-1',
    runtimePath: '/runtime',
    configPath: '/runtime/config.yaml',
    dataPath: '/runtime/data',
    layout: 'data',
    active: true,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    activatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeManifest(overrides: Partial<BackupManifest> = {}): BackupManifest {
  return {
    schemaVersion: 1,
    id: 'backup-1',
    name: 'Default_auto_2026-09-28_10-00.zip',
    createdAt: '2026-09-28T10:00:00.000Z',
    profileId: 'profile-1',
    profileName: 'Default',
    layout: 'data',
    sizeBytes: 1024,
    checksumSha256: 'abc',
    fileCount: 10,
    source: 'created',
    kind: 'scheduled',
    ...overrides,
  };
}

function makeContents(missingCount: number): BackupContents {
  return {
    chats: 5,
    characters: 2,
    worlds: 1,
    backgrounds: 3,
    extensions: 1,
    users: 1,
    missing: {
      count: missingCount,
      names: Array.from({ length: missingCount }, (_, index) => `chats/missing-${index + 1}.jsonl`),
    },
  };
}

function makeR2Config(overrides: Partial<R2Config> = {}): R2Config {
  return {
    mode: 'keys',
    cloudflare: null,
    google: null,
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
    retention: { keepRecent: 24, keepDaily: 30, keepWeekly: 0 },
    limits: { maxStorageBytes: 8_000_000_000, maxWriteOperations: 800_000, maxReadOperations: 8_000_000 },
    usage: {
      storageBytes: 0,
      blobCount: 0,
      snapshotCount: 0,
      writeOperations: 0,
      readOperations: 0,
      periodStartedAt: '2026-09-01T00:00:00.000Z',
      legacyObjectCount: 0,
      legacyBytes: 0,
      lastReconciledAt: null,
    },
    lastFingerprint: null,
    lastRecovery: null,
    owner: null,
    sync: null,
    ...overrides,
  };
}

function deps(overrides: Partial<BackupHealthDeps> = {}): BackupHealthDeps {
  return {
    profile: async () => makeProfile(),
    hasData: async () => true,
    backups: async () => [],
    localSchedule: async () => ({ intervalMinutes: 30 }),
    saving: () => false,
    cloud: async () => makeR2Config(),
    events: () => [],
    ...overrides,
  };
}

test('healthy local and cloud backups report no trouble and the newest good timestamps', async () => {
  const result = await backupHealth(deps({
    backups: async () => [
      makeManifest({ id: 'old', createdAt: '2026-09-28T08:00:00.000Z', contents: makeContents(0) }),
      makeManifest({ id: 'new', createdAt: '2026-09-28T10:00:00.000Z', contents: makeContents(0) }),
      makeManifest({ id: 'uploaded', createdAt: '2026-09-28T11:00:00.000Z', source: 'uploaded', kind: 'uploaded' }),
    ],
    cloud: async () => makeR2Config({
      mode: 'google',
      enabled: true,
      configured: true,
      lastUploadAt: '2026-09-28T10:05:00.000Z',
      google: { state: 'connected', email: 'user@example.com', name: 'User', connectedAt: '2026-09-01T00:00:00.000Z', lastError: null, displacedBy: null, storage: null },
    }),
  }));

  assert.deepEqual(result, {
    local: { on: true, lastAt: '2026-09-28T10:00:00.000Z' },
    cloud: { on: true, lastAt: '2026-09-28T10:05:00.000Z' },
    trouble: null,
  });
});

test('reconnect_required is detected from connection state even when config.configured is false', async () => {
  const googleHealth = await backupHealth(deps({
    saving: () => true,
    cloud: async () => makeR2Config({
      mode: 'google',
      enabled: true,
      configured: false,
      lastUploadAt: '2026-09-28T09:00:00.000Z',
      google: { state: 'reconnect_required', email: 'user@example.com', name: 'User', connectedAt: '2026-09-01T00:00:00.000Z', lastError: 'revoked', displacedBy: null, storage: null },
    }),
    events: () => [{ code: 'r2.cloudSignedOut', timestamp: '2026-09-28T10:00:00.000Z', params: { provider: 'Google Drive' } }],
  }));
  assert.equal(googleHealth.cloud.on, true, 'cloud remains marked on while reconnect is required');
  assert.equal(googleHealth.cloud.lastAt, '2026-09-28T09:00:00.000Z');
  assert.deepEqual(googleHealth.trouble, {
    code: 'reconnect_required',
    since: '2026-09-28T10:00:00.000Z',
    detail: 'Google Drive',
  });

  const cfHealth = await backupHealth(deps({
    cloud: async () => makeR2Config({
      mode: 'cloudflare',
      enabled: true,
      configured: false,
      cloudflare: { state: 'reconnect_required', account: { id: 'a1', name: 'Personal' }, bucket: 'stm', accounts: [], dataPath: null, restReason: null, analyticsGranted: false, connectedAt: '2026-09-01T00:00:00.000Z', lastError: 'revoked', problem: null, displacedBy: null },
    }),
  }));
  assert.equal(cfHealth.cloud.on, true);
  assert.deepEqual(cfHealth.trouble, {
    code: 'reconnect_required',
    since: null,
    detail: 'Cloudflare',
  });

  // Explicitly switched off: cloud is off and reconnect_required is not raised.
  const disabledHealth = await backupHealth(deps({
    cloud: async () => makeR2Config({
      mode: 'google',
      enabled: false,
      configured: false,
      google: { state: 'reconnect_required', email: 'user@example.com', name: 'User', connectedAt: null, lastError: 'revoked', displacedBy: null, storage: null },
    }),
  }));
  assert.equal(disabledHealth.cloud.on, false);
  assert.equal(disabledHealth.trouble, null);
});

test('trouble priority is reconnect_required > waiting_for_answer > failing > nowhere > incomplete', async () => {
  const incompleteManifest = makeManifest({ createdAt: '2026-09-28T09:00:00.000Z', contents: makeContents(3) });
  const events: BackupLogEvent[] = [
    { code: 'backup.awaitingHandover', timestamp: '2026-09-28T09:10:00.000Z', params: { label: 'laptop' } },
    { code: 'backup.scheduleSkipped', timestamp: '2026-09-28T09:20:00.000Z', params: { reason: 'disk full' } },
    { code: 'r2.cloudSignedOut', timestamp: '2026-09-28T09:30:00.000Z', params: { provider: 'Google Drive' } },
  ];

  // 1. reconnect_required wins over everything else.
  const first = await backupHealth(deps({
    backups: async () => [incompleteManifest],
    cloud: async () => makeR2Config({
      mode: 'google',
      enabled: true,
      configured: false,
      google: { state: 'reconnect_required', email: 'user@example.com', name: null, connectedAt: null, lastError: null, displacedBy: null, storage: null },
    }),
    events: () => events,
  }));
  assert.equal(first.trouble?.code, 'reconnect_required');

  // 2. waiting_for_answer wins over failing and incomplete.
  const second = await backupHealth(deps({
    backups: async () => [incompleteManifest],
    cloud: async () => makeR2Config({
      mode: 'google',
      enabled: true,
      configured: true,
      lastUploadAt: null,
      google: { state: 'connected', email: 'user@example.com', name: null, connectedAt: null, lastError: null, displacedBy: null, storage: null },
    }),
    events: () => events,
  }));
  assert.deepEqual(second.trouble, { code: 'waiting_for_answer', since: '2026-09-28T09:10:00.000Z', detail: 'laptop' });

  // 3. failing wins over incomplete once handover is no longer pending.
  const third = await backupHealth(deps({
    backups: async () => [incompleteManifest],
    cloud: async () => makeR2Config({
      mode: 'google',
      enabled: true,
      configured: true,
      lastUploadAt: '2026-09-28T08:00:00.000Z',
      google: { state: 'connected', email: 'user@example.com', name: null, connectedAt: null, lastError: null, displacedBy: null, storage: null },
    }),
    events: () => events,
  }));
  assert.deepEqual(third.trouble, { code: 'failing', since: '2026-09-28T09:20:00.000Z', detail: 'disk full' });

  // 4. nowhere wins over incomplete when both local and cloud are off.
  const fourth = await backupHealth(deps({
    backups: async () => [incompleteManifest],
    saving: () => true,
    cloud: async () => makeR2Config({ enabled: false, configured: false }),
    events: () => events,
  }));
  assert.deepEqual(fourth.trouble, { code: 'nowhere', since: null, detail: null });

  // 5. incomplete is reported when nothing higher is active.
  const fifth = await backupHealth(deps({
    backups: async () => [incompleteManifest],
    events: () => [],
  }));
  assert.deepEqual(fifth.trouble, { code: 'incomplete', since: '2026-09-28T09:00:00.000Z', detail: '3' });
});

test('a local snapshot succeeding does not clear a cloud failure, while r2Synced does', async () => {
  const cloudConfig = makeR2Config({
    mode: 'keys',
    enabled: true,
    configured: true,
    endpoint: 'https://r2.example',
    bucket: 'stm',
    lastUploadAt: '2026-09-28T08:00:00.000Z',
  });

  // Tick 1: local ZIP succeeds, cloud fails (scheduleSkipped).
  // Tick 2: local ZIP succeeds again, cloud fails with the same reason (suppressed by lastSkip).
  const stillFailing = await backupHealth(deps({
    cloud: async () => cloudConfig,
    events: () => [
      { code: 'backup.scheduledSnapshot', timestamp: '2026-09-28T09:00:00.000Z' },
      { code: 'backup.scheduleSkipped', timestamp: '2026-09-28T09:00:05.000Z', params: { reason: 'storage ceiling' } },
      { code: 'backup.scheduledSnapshot', timestamp: '2026-09-28T09:30:00.000Z' },
    ],
  }));
  assert.deepEqual(stillFailing.trouble, {
    code: 'failing',
    since: '2026-09-28T09:00:05.000Z',
    detail: 'storage ceiling',
  });

  // Once cloud sync succeeds, failing is cleared.
  const recovered = await backupHealth(deps({
    cloud: async () => cloudConfig,
    events: () => [
      { code: 'backup.scheduleSkipped', timestamp: '2026-09-28T09:00:05.000Z', params: { reason: 'storage ceiling' } },
      { code: 'backup.scheduledSnapshot', timestamp: '2026-09-28T09:30:00.000Z' },
      { code: 'backup.r2Synced', timestamp: '2026-09-28T09:35:00.000Z' },
    ],
  }));
  assert.equal(recovered.trouble, null);

  // Without cloud backup, a local scheduledSnapshot DOES clear failing.
  const localRecovered = await backupHealth(deps({
    cloud: async () => makeR2Config({ enabled: false, configured: false }),
    events: () => [
      { code: 'backup.scheduleSkipped', timestamp: '2026-09-28T09:00:05.000Z', params: { reason: 'disk full' } },
      { code: 'backup.scheduledSnapshot', timestamp: '2026-09-28T09:30:00.000Z' },
    ],
  }));
  assert.equal(localRecovered.trouble, null);
});

test('waiting_for_answer survives local snapshots and clears on r2Synced', async () => {
  const cloudConfig = makeR2Config({
    mode: 'keys',
    enabled: true,
    configured: true,
    lastUploadAt: null,
  });

  const waiting = await backupHealth(deps({
    cloud: async () => cloudConfig,
    events: () => [
      { code: 'backup.awaitingHandover', timestamp: '2026-09-28T09:00:00.000Z', params: { label: 'desktop' } },
      { code: 'backup.scheduledSnapshot', timestamp: '2026-09-28T09:00:02.000Z' },
    ],
  }));
  assert.deepEqual(waiting.trouble, { code: 'waiting_for_answer', since: '2026-09-28T09:00:00.000Z', detail: 'desktop' });

  const resolved = await backupHealth(deps({
    cloud: async () => cloudConfig,
    events: () => [
      { code: 'backup.awaitingHandover', timestamp: '2026-09-28T09:00:00.000Z', params: { label: 'desktop' } },
      { code: 'backup.r2Synced', timestamp: '2026-09-28T09:05:00.000Z' },
    ],
  }));
  assert.equal(resolved.trouble, null);
});

test('nowhere fires when saver mode or interval 0 turns local off without cloud, but not before data exists', async () => {
  const bySaver = await backupHealth(deps({ saving: () => true }));
  assert.equal(bySaver.local.on, false);
  assert.equal(bySaver.cloud.on, false);
  assert.deepEqual(bySaver.trouble, { code: 'nowhere', since: null, detail: null });

  const bySchedule = await backupHealth(deps({ localSchedule: async () => ({ intervalMinutes: 0 }) }));
  assert.equal(bySchedule.local.on, false);
  assert.deepEqual(bySchedule.trouble, { code: 'nowhere', since: null, detail: null });

  const notInstalled = await backupHealth(deps({ profile: async () => null, saving: () => true }));
  assert.equal(notInstalled.trouble, null);

  const waitingInstall = await backupHealth(deps({ profile: async () => makeProfile({ installationId: WAITING_INSTALLATION }), saving: () => true }));
  assert.equal(waitingInstall.trouble, null);

  const emptyProfile = await backupHealth(deps({ hasData: async () => false, saving: () => true }));
  assert.equal(emptyProfile.trouble, null);
});

test('incomplete reports the newest missing count while lastAt points to the newest good backup', async () => {
  const result = await backupHealth(deps({
    backups: async () => [
      makeManifest({ id: 'old-good', createdAt: '2026-09-28T08:00:00.000Z' }),
      makeManifest({ id: 'newer-incomplete', createdAt: '2026-09-28T10:00:00.000Z', contents: makeContents(4) }),
    ],
  }));
  assert.equal(result.local.lastAt, '2026-09-28T08:00:00.000Z');
  assert.deepEqual(result.trouble, { code: 'incomplete', since: '2026-09-28T10:00:00.000Z', detail: '4' });

  const noneGood = await backupHealth(deps({
    backups: async () => [
      makeManifest({ id: 'only-incomplete', createdAt: '2026-09-28T10:00:00.000Z', contents: makeContents(2) }),
    ],
  }));
  assert.equal(noneGood.local.lastAt, null);
  assert.deepEqual(noneGood.trouble, { code: 'incomplete', since: '2026-09-28T10:00:00.000Z', detail: '2' });

  const fixed = await backupHealth(deps({
    backups: async () => [
      makeManifest({ id: 'older-incomplete', createdAt: '2026-09-28T09:00:00.000Z', contents: makeContents(2) }),
      makeManifest({ id: 'newest-good', createdAt: '2026-09-28T10:00:00.000Z', contents: makeContents(0) }),
    ],
  }));
  assert.equal(fixed.local.lastAt, '2026-09-28T10:00:00.000Z');
  assert.equal(fixed.trouble, null);
});

test('BackupEventHistory preserves the start of a failure streak across repeated local snapshots and resets on r2Synced', () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  const history = new BackupEventHistory(() => new Date(clock));
  history.onLog(logEvent('backup.scheduleSkipped', 'skipped', { reason: 'first' }));
  clock += 60_000;
  history.onLog(logEvent('backup.scheduleSkipped', 'skipped', { reason: 'second' }));
  clock += 60_000;
  history.onLog(logEvent('backup.scheduleSkipped', 'skipped', { reason: 'third' }));
  for (let count = 0; count < 50; count += 1) {
    clock += 60_000;
    history.onLog(logEvent('backup.scheduledSnapshot', 'local ok', { name: `snap-${count}.zip` }));
  }
  assert.equal(history.events().length, 3);
  assert.equal(history.events()[0]?.timestamp, '2026-09-28T10:00:00.000Z');
  assert.equal(history.events()[1]?.params?.reason, 'third');
  assert.equal(history.events()[2]?.code, 'backup.scheduledSnapshot');

  clock += 60_000;
  history.onLog(logEvent('backup.r2Synced', 'synced', { tier: 'hot', chunks: 1, files: 1 }));
  assert.equal(history.events().length, 1);
  assert.equal(history.events()[0]?.code, 'backup.r2Synced');
});
