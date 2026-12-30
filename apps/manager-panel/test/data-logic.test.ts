import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  BackupContents,
  BackupHealth,
  BackupManifest,
  DevicesStatus,
  OtherDevice,
  R2Config,
  R2SnapshotSummary,
} from '../../../packages/contracts/src/index.js';
import {
  backupCompleteText,
  cloudPlaceName,
  formatKeptTime,
  formatPointTime,
  formatSize,
  isCloudExpired,
  isCloudLinked,
  mergeSavedPoints,
  newestCreatedBackup,
  selectCloudStatus,
  selectCloudStorageNote,
  transferPercent,
} from '../src/app/data-logic.js';
import { failures, translator } from '../src/i18n.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');

function makeContents(overrides: Partial<BackupContents> = {}): BackupContents {
  return {
    chats: 132,
    characters: 48,
    worlds: 2,
    backgrounds: 1,
    extensions: 3,
    users: 1,
    missing: { count: 0, names: [] },
    ...overrides,
  };
}

function makeConfig(overrides: Partial<R2Config> = {}): R2Config {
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
      state: 'connected',
      email: 'reader@example.invalid',
      name: 'Reader',
      connectedAt: '2026-12-30T10:00:00.000Z',
      lastError: null,
      storage: {
        usedBytes: 3_000_000_000,
        limitBytes: 15_000_000_000,
        backupBytes: 1_800_000_000,
        backupFiles: 400,
        readAt: '2026-12-30T10:00:00.000Z',
      },
    },
    enabled: true,
    endpoint: null,
    bucket: null,
    environmentFields: [],
    configured: true,
    lastUploadAt: '2026-12-30T11:48:00.000Z',
    transfer: null,
    accessKeyIdMasked: null,
    secretAccessKeyConfigured: false,
    schedule: { hotIntervalMinutes: 5, coldIntervalHours: 6, reconcileIntervalHours: 24 },
    retention: { keepRecent: 24, keepDaily: 30, keepWeekly: 0 },
    limits: { maxStorageBytes: 8_000_000_000, maxWriteOperations: 800_000, maxReadOperations: 8_000_000 },
    usage: {
      storageBytes: 1_800_000_000,
      blobCount: 200,
      snapshotCount: 10,
      writeOperations: 100,
      readOperations: 20,
      periodStartedAt: '2026-12-01T00:00:00.000Z',
      legacyObjectCount: 0,
      legacyBytes: 0,
      lastReconciledAt: null,
    },
    lastFingerprint: 'fp-1',
    lastRecovery: null,
    ...overrides,
  };
}

function makeArchive(overrides: Partial<BackupManifest> = {}): BackupManifest {
  return {
    schemaVersion: 1,
    id: 'arc-1',
    name: 'Main_auto_2026-12-30.zip',
    createdAt: '2026-12-30T12:00:00.000Z',
    profileId: 'prof-1',
    profileName: 'Main',
    layout: 'data',
    sizeBytes: 1_800_000_000,
    checksumSha256: 'abc',
    fileCount: 300,
    source: 'created',
    contents: makeContents(),
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<R2SnapshotSummary> = {}): R2SnapshotSummary {
  return {
    id: 'snap-1',
    profileId: 'prof-1',
    createdAt: '2026-12-30T13:00:00.000Z',
    indexBytes: 4096,
    fileCount: 300,
    dataBytes: 1_800_000_000,
    contents: makeContents(),
    ...overrides,
  };
}

test('formatSize formats decimal sizes with locale decimal separators', () => {
  assert.equal(formatSize(0, 'vi'), '0 B');
  assert.equal(formatSize(512, 'en'), '512 B');
  assert.equal(formatSize(1_800_000_000, 'vi'), '1,8 GB');
  assert.equal(formatSize(1_800_000_000, 'en'), '1.8 GB');
  assert.equal(formatSize(18_500_000, 'vi'), '18,5 MB');
});

test('formatPointTime and formatKeptTime format today, yesterday, and earlier dates', () => {
  const now = new Date(2026, 11, 30, 15, 0, 0).getTime();
  const todayIso = new Date(2026, 11, 30, 14, 5, 0).toISOString();
  const yesterdayIso = new Date(2026, 11, 29, 22, 10, 0).toISOString();
  const earlierIso = new Date(2026, 11, 28, 9, 0, 0).toISOString();

  assert.equal(formatPointTime(todayIso, 'vi', vi, now), 'Hôm nay, 14:05');
  assert.equal(formatPointTime(todayIso, 'en', en, now), 'Today, 14:05');
  assert.equal(formatPointTime(yesterdayIso, 'vi', vi, now), 'Hôm qua, 22:10');
  assert.equal(formatPointTime(yesterdayIso, 'en', en, now), 'Yesterday, 22:10');
  assert.ok(formatPointTime(earlierIso, 'vi', vi, now).includes('28'));
  assert.ok(formatPointTime(earlierIso, 'en', en, now).includes('28'));

  assert.equal(formatKeptTime(todayIso, 'vi', vi, now), 'hôm nay 14:05');
  assert.equal(formatKeptTime(yesterdayIso, 'en', en, now), 'yesterday 22:10');
  assert.equal(formatPointTime('not-a-date', 'en', en, now), 'not-a-date');
});

test('isCloudLinked keeps reconnect_required destinations linked so the reconnect card shows', () => {
  assert.equal(isCloudLinked(makeConfig({ configured: true })), true);
  assert.equal(
    isCloudLinked(makeConfig({
      mode: 'google',
      configured: false,
      google: { state: 'reconnect_required', email: 'a@example.invalid', name: null, connectedAt: null, lastError: null, storage: null },
    })),
    true,
  );
  assert.equal(
    isCloudExpired(makeConfig({
      mode: 'google',
      configured: false,
      google: { state: 'reconnect_required', email: 'a@example.invalid', name: null, connectedAt: null, lastError: null, storage: null },
    }), null),
    true,
  );
  assert.equal(
    isCloudLinked(makeConfig({
      mode: 'google',
      configured: false,
      google: { state: 'disconnected', email: null, name: null, connectedAt: null, lastError: null, storage: null },
    })),
    false,
  );
  assert.equal(cloudPlaceName(makeConfig({ mode: 'google' }), vi), 'Google Drive');
  assert.equal(cloudPlaceName(makeConfig({ mode: 'cloudflare' }), vi), 'Cloudflare');
  assert.equal(cloudPlaceName(makeConfig({ mode: 'keys', bucket: 'my-bucket' }), vi), 'my-bucket');
});

test('transferPercent computes percentage from transfer bytes, finishing flag, or job progress', () => {
  assert.equal(transferPercent(null, null), null);
  assert.equal(transferPercent(null, 42.6), 43);
  assert.equal(transferPercent({
    tier: 'hot',
    startedAt: '2026-12-30T12:00:00.000Z',
    completedBytes: 250,
    totalBytes: 1000,
    completedItems: 1,
    totalItems: 4,
    finishing: false,
  }, 10), 25);
  assert.equal(transferPercent({
    tier: 'hot',
    startedAt: '2026-12-30T12:00:00.000Z',
    completedBytes: 0,
    totalBytes: 0,
    completedItems: 0,
    totalItems: 0,
    finishing: false,
  }, 50), null);
  assert.equal(transferPercent({
    tier: 'hot',
    startedAt: '2026-12-30T12:00:00.000Z',
    completedBytes: 900,
    totalBytes: 1000,
    completedItems: 4,
    totalItems: 4,
    finishing: true,
  }, null), 100);
});

test('selectCloudStorageNote reports remaining space for Google Drive and Cloudflare/S3', () => {
  assert.equal(selectCloudStorageNote(makeConfig(), 'vi', vi), 'Còn 12,0 GB / 15,0 GB');
  assert.equal(selectCloudStorageNote(makeConfig(), 'en', en), '12.0 GB free of 15.0 GB');
  assert.equal(
    selectCloudStorageNote(makeConfig({ mode: 'cloudflare' }), 'vi', vi),
    'Còn 6,2 GB / 8,0 GB',
  );
});

test('selectCloudStatus picks expired, incomplete with file list, failing, off, saved, and idle states', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  const saved = selectCloudStatus(makeConfig(), null, [], [], { t: vi, fail: viFail, locale: 'vi', now });
  assert.equal(saved.kind, 'saved');
  assert.equal(saved.text, 'Đã lưu đủ, 12 phút trước');

  const expiredConfig = makeConfig({
    configured: false,
    google: { state: 'reconnect_required', email: 'a@example.invalid', name: null, connectedAt: null, lastError: null, storage: null },
  });
  const expired = selectCloudStatus(expiredConfig, null, [], [], { t: vi, fail: viFail, locale: 'vi', now });
  assert.equal(expired.kind, 'expired');
  assert.equal(expired.provider, 'google');

  const incompleteSnap = makeSnapshot({
    createdAt: '2026-12-30T11:55:00.000Z',
    contents: makeContents({ missing: { count: 2, names: ['chats/Mai.jsonl', 'characters/Lan.png'] } }),
  });
  const incomplete = selectCloudStatus(makeConfig(), null, [incompleteSnap], [], { t: vi, fail: viFail, locale: 'vi', now });
  assert.equal(incomplete.kind, 'incomplete');
  assert.equal(incomplete.text, 'Thiếu 2 tệp');
  assert.deepEqual(incomplete.missing.names, ['chats/Mai.jsonl', 'characters/Lan.png']);

  const failingHealth: BackupHealth = {
    local: { on: true, lastAt: null },
    cloud: { on: true, lastAt: null },
    trouble: { code: 'failing', since: null, detail: null },
  };
  const failing = selectCloudStatus(makeConfig(), failingHealth, [], [], { t: vi, fail: viFail, locale: 'vi', now });
  assert.equal(failing.kind, 'failing');

  const off = selectCloudStatus(makeConfig({ enabled: false }), null, [], [], { t: vi, fail: viFail, locale: 'vi', now });
  assert.equal(off.kind, 'off');

  const idle = selectCloudStatus(makeConfig({ lastUploadAt: null }), null, [], [], { t: vi, fail: viFail, locale: 'vi', now });
  assert.equal(idle.kind, 'idle');
});

test('mergeSavedPoints merges cloud snapshots, other devices, and local archives newest first without duplicating devices', () => {
  const now = new Date(2026, 11, 30, 15, 0, 0).getTime();
  const t1 = new Date(2026, 11, 30, 14, 5, 0).toISOString();
  const t2 = new Date(2026, 11, 30, 13, 0, 0).toISOString();
  const t3 = new Date(2026, 11, 30, 11, 0, 0).toISOString();
  const t4 = new Date(2026, 11, 29, 22, 10, 0).toISOString();

  const laptop: OtherDevice = {
    id: 'dev-laptop',
    label: 'Laptop',
    at: t1,
    profileId: 'prof-laptop',
    snapshotId: 'snap-laptop',
    sillyTavernVersion: '1.14.0',
    fileCount: 300,
    contents: makeContents({ chats: 135 }),
    relation: 'newer',
  };
  const tablet: OtherDevice = {
    id: 'dev-tablet',
    label: 'Tablet',
    at: t3,
    profileId: 'prof-tablet',
    snapshotId: 'snap-tablet',
    sillyTavernVersion: '1.14.0',
    fileCount: 250,
    contents: makeContents({ chats: 90 }),
    relation: 'older',
  };
  const devices: DevicesStatus = {
    thisDevice: { id: 'dev-phone', label: 'Phone' },
    others: [laptop, tablet],
    ahead: laptop,
    checkedAt: t1,
  };

  const points = mergeSavedPoints({
    snapshots: [
      makeSnapshot({ id: 'snap-laptop', profileId: 'prof-laptop', createdAt: t1, contents: makeContents({ chats: 135 }) }),
      makeSnapshot({
        id: 'snap-legacy',
        profileId: 'prof-1',
        createdAt: t4,
        dataBytes: 1_200_000_000,
        contents: undefined as unknown as BackupContents,
      }),
    ],
    archives: [
      makeArchive({
        id: 'arc-local',
        createdAt: t2,
        contents: makeContents({ chats: 132, missing: { count: 2, names: ['a.jsonl', 'b.png'] } }),
      }),
    ],
    devices,
    ownProfileIds: ['prof-1'],
    place: 'Google Drive',
    locale: 'vi',
    t: vi,
    now,
  });

  // 4 distinct points: Laptop (deduped into device), local archive, Tablet (not yet in snapshots), legacy snapshot.
  assert.equal(points.length, 4);
  assert.equal(points[0]?.source.kind, 'device');
  assert.equal(points[0]?.when, 'Hôm nay, 14:05');
  assert.equal(points[0]?.meta, 'Laptop, 135 chat');
  assert.equal(points[0]?.state, 'Đủ');
  assert.equal(points[0]?.stateTone, 'ok');

  assert.equal(points[1]?.source.kind, 'archive');
  assert.equal(points[1]?.meta, 'Trên máy này, 132 chat');
  assert.equal(points[1]?.state, 'Thiếu 2 tệp');
  assert.equal(points[1]?.stateTone, 'bad');

  assert.equal(points[2]?.source.kind, 'device');
  assert.equal(points[2]?.meta, 'Tablet, 90 chat');

  // Legacy snapshot without contents falls back to size and renders no bogus status.
  assert.equal(points[3]?.source.kind, 'snapshot');
  assert.equal(points[3]?.meta, 'Google Drive, 1,2 GB');
  assert.equal(points[3]?.state, null);
});

test('backupCompleteText reports unchanged vs counts and newestCreatedBackup skips uploads', () => {
  assert.equal(
    backupCompleteText({
      beforeUploadAt: '2026-12-30T11:00:00.000Z',
      afterUploadAt: '2026-12-30T11:00:00.000Z',
      summary: { chats: 132, characters: 48, sizeBytes: 1_800_000_000 },
      snapshots: [],
      locale: 'vi',
      t: vi,
    }),
    'Không có gì mới',
  );

  assert.equal(
    backupCompleteText({
      beforeUploadAt: '2026-12-30T11:00:00.000Z',
      afterUploadAt: '2026-12-30T12:00:00.000Z',
      summary: { chats: 132, characters: 48, sizeBytes: 1_800_000_000 },
      snapshots: [],
      locale: 'vi',
      t: vi,
    }),
    'Đã lưu đủ 132 chat, 48 nhân vật',
  );

  assert.equal(
    backupCompleteText({
      beforeUploadAt: null,
      afterUploadAt: '2026-12-30T12:00:00.000Z',
      summary: null,
      snapshots: [],
      locale: 'en',
      t: en,
    }),
    'Backed up',
  );

  const createdOld = makeArchive({ id: 'old', source: 'created', createdAt: '2026-12-29T10:00:00.000Z' });
  const createdNew = makeArchive({ id: 'new', source: 'created', createdAt: '2026-12-30T10:00:00.000Z' });
  const uploadedNewer = makeArchive({ id: 'up', source: 'uploaded', createdAt: '2026-12-30T12:00:00.000Z' });
  assert.equal(newestCreatedBackup([createdOld, uploadedNewer, createdNew])?.id, 'new');
  assert.equal(newestCreatedBackup([uploadedNewer]), null);
});
