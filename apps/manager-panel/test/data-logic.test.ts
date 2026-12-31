import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  BackupContents,
  BackupHealth,
  BackupManifest,
  DevicesStatus,
  OtherDevice,
  R2CloudflareUsage,
  R2Config,
  R2SnapshotSummary,
} from '../../../packages/contracts/src/index.js';
import {
  backupCompleteText,
  cloudAccountLabel,
  cloudPlaceName,
  filterSavedPoints,
  formatKeptTime,
  formatPointTime,
  formatSize,
  groupPointsByDay,
  isCloudExpired,
  isCloudLinked,
  matchHistoryChoice,
  matchUploadChoice,
  mergeSavedPoints,
  newestCreatedBackup,
  selectCloudMeter,
  selectCloudStatus,
  selectUsageBars,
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

  const translatedHealth: BackupHealth = {
    local: { on: false, lastAt: null },
    cloud: { on: true, lastAt: null },
    trouble: { code: 'failing', since: '2026-12-30T11:55:00.000Z', detail: 'Storage is full', errorCode: 'store_full' },
  };
  const translatedVi = selectCloudStatus(makeConfig(), translatedHealth, [], [], { t: vi, fail: viFail, locale: 'vi', now });
  assert.equal(translatedVi.kind, 'failing');
  assert.equal(translatedVi.text, 'Sao lưu đang lỗi · Kho lưu trữ đã đầy. Xoá bớt rồi sao lưu lại.');
  const translatedEn = selectCloudStatus(makeConfig(), translatedHealth, [], [], { t: en, fail: failures('en'), locale: 'en', now });
  assert.equal(translatedEn.kind, 'failing');
  assert.equal(translatedEn.text, 'Backups are failing · Your cloud storage is full. Free up space, then back up again.');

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

test('mergeSavedPoints combines matching local and cloud copies into one row and supports day grouping and filtering', () => {
  const now = new Date(2026, 11, 30, 15, 0, 0).getTime();
  const exactIso = new Date(2026, 11, 30, 14, 0, 0).toISOString();
  const closeArchiveIso = new Date(2026, 11, 30, 12, 0, 40).toISOString();
  const closeSnapIso = new Date(2026, 11, 30, 12, 0, 0).toISOString();
  const yesterdayIso = new Date(2026, 11, 29, 21, 0, 0).toISOString();

  const points = mergeSavedPoints({
    snapshots: [
      makeSnapshot({ id: 'snap-exact', profileId: 'prof-1', createdAt: exactIso, contents: makeContents({ chats: 140 }) }),
      makeSnapshot({ id: 'snap-close', profileId: 'prof-1', createdAt: closeSnapIso, contents: makeContents({ chats: 138, characters: 48 }) }),
      makeSnapshot({ id: 'snap-cloud-only', profileId: 'prof-1', createdAt: yesterdayIso, contents: makeContents({ chats: 120 }) }),
    ],
    archives: [
      // Exact createdAt match (e.g. fetched from cloud) -> merges with snap-exact.
      makeArchive({ id: 'arc-exact', profileId: 'prof-1', createdAt: exactIso, kind: 'r2', autoNamed: true, contents: makeContents({ chats: 140 }) }),
      // Close-in-time auto backup with matching counts -> merges with snap-close.
      makeArchive({ id: 'arc-close', profileId: 'prof-1', createdAt: closeArchiveIso, kind: 'scheduled', autoNamed: true, contents: makeContents({ chats: 138, characters: 48 }) }),
      // Uploaded ZIP at the same minute must stay separate.
      makeArchive({ id: 'arc-upload', profileId: 'prof-1', createdAt: new Date(2026, 11, 30, 12, 0, 20).toISOString(), source: 'uploaded', kind: 'uploaded', name: 'old-phone.zip', contents: makeContents({ chats: 138, characters: 48 }) }),
    ],
    devices: null,
    ownProfileIds: ['prof-1'],
    place: 'Google Drive',
    locale: 'vi',
    t: vi,
    now,
  });

  // 4 rows: exact merged, close merged, uploaded separate, cloud-only yesterday.
  assert.equal(points.length, 4);
  const exact = points.find((item) => item.snapshot?.id === 'snap-exact');
  assert.equal(exact?.here, true);
  assert.equal(exact?.cloud, true);
  assert.equal(exact?.archive?.id, 'arc-exact');
  assert.equal(exact?.placesText, 'Google Drive và máy này');

  const close = points.find((item) => item.snapshot?.id === 'snap-close');
  assert.equal(close?.here, true);
  assert.equal(close?.cloud, true);
  assert.equal(close?.archive?.id, 'arc-close');

  const uploaded = points.find((item) => item.archive?.id === 'arc-upload');
  assert.equal(uploaded?.here, true);
  assert.equal(uploaded?.cloud, false);
  assert.equal(uploaded?.rowTitle, 'old-phone.zip');

  const groups = groupPointsByDay(points);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.day, 'Hôm nay');
  assert.equal(groups[0]?.items.length, 3);
  assert.equal(groups[1]?.day, 'Hôm qua');
  assert.equal(groups[1]?.items.length, 1);

  assert.equal(filterSavedPoints(points, 'here', '').length, 3);
  assert.equal(filterSavedPoints(points, 'cloud', '').length, 3);
  assert.equal(filterSavedPoints(points, 'all', 'old-phone').length, 1);
});

test('mergeSavedPoints omits sizes from list subtitles and keeps raw dataBytes distinct from local zipBytes', () => {
  const now = new Date(2026, 11, 30, 15, 0, 0).getTime();
  const tMerged = new Date(2026, 11, 30, 14, 0, 0).toISOString();
  const tCloud = new Date(2026, 11, 30, 13, 0, 0).toISOString();
  const tLocal = new Date(2026, 11, 30, 12, 0, 0).toISOString();
  const tLegacy = new Date(2026, 11, 30, 11, 0, 0).toISOString();

  const phone: OtherDevice = {
    id: 'dev-v50',
    label: 'V50 ThinQ',
    at: tCloud,
    profileId: 'prof-v50',
    snapshotId: 'snap-v50',
    sillyTavernVersion: '1.14.0',
    fileCount: 400,
    contents: makeContents({ chats: 620 }),
    relation: 'same',
  };
  const devices: DevicesStatus = {
    thisDevice: { id: 'dev-pc', label: 'PC' },
    others: [phone],
    ahead: null,
    checkedAt: tCloud,
  };

  const points = mergeSavedPoints({
    snapshots: [
      makeSnapshot({ id: 'snap-merged', profileId: 'prof-1', createdAt: tMerged, dataBytes: 1_600_000_000, contents: makeContents({ chats: 620 }) }),
      makeSnapshot({ id: 'snap-v50', profileId: 'prof-v50', createdAt: tCloud, dataBytes: 1_600_000_000, contents: makeContents({ chats: 620 }) }),
      makeSnapshot({ id: 'snap-legacy', profileId: 'prof-1', createdAt: tLegacy, dataBytes: 1_200_000_000, fileCount: 300, contents: undefined as unknown as BackupContents }),
    ],
    archives: [
      makeArchive({ id: 'arc-merged', profileId: 'prof-1', createdAt: tMerged, sizeBytes: 673_900_000, kind: 'scheduled', autoNamed: true, contents: makeContents({ chats: 620 }) }),
      makeArchive({ id: 'arc-local', profileId: 'prof-1', createdAt: tLocal, sizeBytes: 673_900_000, kind: 'scheduled', autoNamed: true, contents: makeContents({ chats: 615 }) }),
    ],
    devices,
    ownProfileIds: ['prof-1'],
    place: 'Google Drive',
    locale: 'vi',
    t: vi,
    now,
  });

  const merged = points.find((item) => item.snapshot?.id === 'snap-merged');
  assert.equal(merged?.rowSub, '620 chat');
  assert.equal(merged?.dataBytes, 1_600_000_000);
  assert.equal(merged?.zipBytes, 673_900_000);

  const v50 = points.find((item) => item.snapshot?.id === 'snap-v50');
  assert.equal(v50?.rowSub, '620 chat · V50 ThinQ');
  assert.equal(v50?.dataBytes, 1_600_000_000);
  assert.equal(v50?.zipBytes, null);

  const localOnly = points.find((item) => item.archive?.id === 'arc-local');
  assert.equal(localOnly?.rowSub, '615 chat');
  assert.equal(localOnly?.dataBytes, null);
  assert.equal(localOnly?.zipBytes, 673_900_000);

  const legacy = points.find((item) => item.snapshot?.id === 'snap-legacy');
  assert.equal(legacy?.rowSub, '300 tệp');
  assert.equal(legacy?.dataBytes, 1_200_000_000);
  assert.equal(legacy?.zipBytes, null);
});

test('selectCloudMeter, selectUsageBars, cloudAccountLabel, and schedule preset matchers handle real configs', () => {
  const drive = makeConfig();
  assert.equal(cloudAccountLabel(drive), 'reader@example.invalid');
  const driveMeter = selectCloudMeter(drive, 'vi', vi);
  assert.equal(driveMeter?.usedText, '3,0 GB');
  assert.equal(driveMeter?.limitText, '15,0 GB');
  assert.equal(driveMeter?.percent, 20);
  assert.equal(driveMeter?.warn, false);

  const s3 = makeConfig({ mode: 'keys', endpoint: 'https://s3.example/bucket' });
  assert.equal(cloudAccountLabel(s3), 's3.example');

  const cfUsage: R2CloudflareUsage = {
    fetchedAt: '2026-12-30T12:00:00.000Z',
    periodStart: '2026-12-01T00:00:00.000Z',
    periodEnd: '2026-12-30T12:00:00.000Z',
    bucket: { name: 'stm-b', storageBytes: 2_000_000_000, objectCount: 100, measuredAt: '2026-12-30T11:50:00.000Z', operations: { classA: 1000, classB: 2000, free: 0, unclassified: 0 } },
    account: { storageBytes: 8_500_000_000, objectCount: 400, measuredAt: '2026-12-30T11:50:00.000Z', operations: { classA: 50_000, classB: 100_000, free: 0, unclassified: 0 } },
    freeTier: { storageBytes: 10_000_000_000, classA: 1_000_000, classB: 10_000_000 },
    warnings: [],
  };
  const cfBars = selectUsageBars(makeConfig({ mode: 'cloudflare' }), cfUsage, 'en', en);
  assert.equal(cfBars.length, 3);
  assert.equal(cfBars[0]?.warn, true);
  assert.equal(cfBars[0]?.valueText, '8.5 GB / 10.0 GB');

  assert.equal(matchUploadChoice(5, 6), '5m');
  assert.equal(matchUploadChoice(15, 12), '15m');
  assert.equal(matchUploadChoice(60, 24), '1h');
  assert.equal(matchUploadChoice(10, 6), null);

  assert.equal(matchHistoryChoice(24, 7, 0), '7d');
  assert.equal(matchHistoryChoice(24, 30, 0), '30d');
  assert.equal(matchHistoryChoice(24, 14, 13), '3m');
  assert.equal(matchHistoryChoice(24, 14, 52), '1y');
  assert.equal(matchHistoryChoice(12, 12, 0), null);
});
