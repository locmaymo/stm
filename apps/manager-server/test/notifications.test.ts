import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logEvent, type BackupHealth, type Job, type ManagerNotification, type R2Config } from '../../../packages/contracts/src/index.js';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import type { BackupStore } from '../../../packages/backup/src/index.js';
import type { ProfileStore } from '../../../packages/profiles/src/index.js';
import type { R2Manager } from '../../../packages/r2/src/index.js';
import { backupHealth } from '../src/backup-health.js';
import { BackupScheduler } from '../src/r2-scheduler.js';
import { NotificationCenter, NotificationRules, renderNotification, type NotificationRulesDeps } from '../src/notifications.js';

async function center(now: () => Date = () => new Date('2026-09-28T10:00:00.000Z')): Promise<{ center: NotificationCenter; paths: ReturnType<typeof getPlatformPaths> }> {
  const root = await mkdtemp(join(tmpdir(), 'stm-notify-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  return { center: new NotificationCenter({ paths, now }), paths };
}

function rules(bell: NotificationCenter, overrides: Partial<NotificationRulesDeps> = {}): NotificationRules {
  return new NotificationRules({
    center: bell,
    tunnelDown: () => false,
    freeBytes: async () => null,
    cloudUse: async () => null,
    sillyTavernUpdate: async () => null,
    managerUpdate: async () => null,
    tunnelGraceMs: 10,
    ...overrides,
  });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
/** Until everything the bell was told is in its file, for a second one to read. */
const saved = async (paths: { readonly state: string }, count: number) => {
  for (;;) {
    const items = await readFile(join(paths.state, 'notifications.json'), 'utf8').then((text) => (JSON.parse(text) as { items: unknown[] }).items.length, () => 0);
    if (items >= count) return;
    await settle();
  }
};

test('the bell keeps what it was told across a restart, and counts what is unread', async () => {
  const { center: bell, paths } = await center();
  await bell.emit('installFinished', 'success', { params: { ref: '1.19.0' } });
  const second = await bell.emit('sillytavernCrashed', 'error', { params: { detail: 'code 1' } });
  assert.deepEqual(bell.summary(), { unread: 2, latestId: second?.id });

  const again = new NotificationCenter({ paths });
  const list = await again.list();
  assert.deepEqual(list.items.map((item) => item.kind), ['sillytavernCrashed', 'installFinished']);
  assert.equal((await again.markRead([second!.id])).unread, 1);
  assert.equal((await again.markRead()).unread, 0);
  await again.clear();
  assert.deepEqual(again.summary(), { unread: 0, latestId: null });
});

test('the same thing is said once per window, however often it happens', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  const { center: bell } = await center(() => new Date(clock));
  assert.ok(await bell.emit('backupFailed', 'error', { dedupeKey: 'backupFailed', dedupeMs: 60_000 }));
  assert.equal(await bell.emit('backupFailed', 'error', { dedupeKey: 'backupFailed', dedupeMs: 60_000 }), null);
  clock += 61_000;
  assert.ok(await bell.emit('backupFailed', 'error', { dedupeKey: 'backupFailed', dedupeMs: 60_000 }));
  // No window at all is once for good: an update is announced once.
  assert.ok(await bell.emit('managerUpdate', 'info', { dedupeKey: 'managerUpdate:1.2.0' }));
  clock += 30 * 24 * 60 * 60 * 1000;
  assert.equal(await bell.emit('managerUpdate', 'info', { dedupeKey: 'managerUpdate:1.2.0' }), null);
});

test('a notification is put into words in the language asked for', () => {
  const failed: ManagerNotification = { id: 'n1', kind: 'operationFailed', level: 'error', createdAt: '2026-09-28T10:00:00.000Z', readAt: null, params: { job: 'r2Upload', reason: 'network down' } };
  assert.deepEqual([renderNotification(failed, 'vi').title, renderNotification(failed, 'vi').body], ['Sao lưu lên cloud không thành công', 'network down']);
  assert.equal(renderNotification(failed, 'en').title, 'The cloud backup did not finish');
  const news: ManagerNotification = { id: 'n2', kind: 'broadcast', level: 'info', createdAt: '2026-09-28T10:00:00.000Z', readAt: null, broadcast: { title: { en: 'Hello', vi: 'Xin chào' }, body: { en: 'Body', vi: '' }, url: 'https://stm.example/news' } };
  const rendered = renderNotification(news, 'vi');
  // A missing translation falls back to the English it was written in.
  assert.deepEqual([rendered.title, rendered.body, rendered.url], ['Xin chào', 'Body', 'https://stm.example/news']);
});

test('what the manager logs rings the bell, and backups working again is said once', async () => {
  const { center: bell } = await center();
  const watch = rules(bell);
  watch.onLog(logEvent('sillytavern.exited', '[sillytavern] exited on its own (code 1)', { detail: 'code 1' }));
  watch.onLog(logEvent('backup.scheduleSkipped', '[backup] scheduled backup skipped: disk full', { reason: 'disk full' }));
  watch.onLog(logEvent('backup.scheduleSkipped', '[backup] scheduled backup skipped: bucket gone', { reason: 'bucket gone' }));
  watch.onLog(logEvent('backup.scheduledSnapshot', '[backup] snapshot', { name: 'a.zip' }));
  watch.onLog(logEvent('backup.r2Synced', '[backup] synced', { tier: 'hot', chunks: 1, files: 1 }));
  watch.onLog(logEvent('backup.scheduleRecovered', '[backup] scheduled backups are working again'));
  watch.onLog('a plain line from SillyTavern itself');
  await settle();
  const kinds = (await bell.list()).items.map((item) => item.kind).reverse();
  assert.deepEqual(kinds, ['sillytavernCrashed', 'backupFailed', 'backupRecovered']);
});

test('another device taking the data over is told as a pause, not as a crash', async () => {
  const { center: bell } = await center();
  const watch = rules(bell);
  watch.onLog(logEvent('sync.handedOver', '[sync] Pixel-7 is using this data now, so SillyTavern was stopped here', { label: 'Pixel-7' }));
  // What the supervisor writes as it stops it: a stop it was asked for.
  watch.onLog(logEvent('sillytavern.stoppedUsedElsewhere', '[sillytavern] stopped: another of your devices is using this data'));
  await settle();
  const items = (await bell.list()).items;
  assert.deepEqual(items.map((item) => [item.kind, item.level]), [['sillytavernPaused', 'info']], 'one calm word, and no crash');
  const said = renderNotification(items[0] as ManagerNotification, 'vi');
  assert.equal(said.title, 'SillyTavern tạm dừng ở máy này');
  assert.ok(said.body.startsWith('Pixel-7 đang dùng dữ liệu của bạn.'), said.body);
  assert.ok(renderNotification(items[0] as ManagerNotification, 'en').body.includes('“Use it on this device”'));

  // An address the machine was named by is shortened to its two ends, as the console does.
  const { center: other } = await center();
  rules(other).onLog(logEvent('sync.handedOver', '[sync] handed over', { label: 'a-very-long-studio-name-1234567890.hosted.example' }));
  await settle();
  assert.equal((await other.list()).items[0]?.params?.device, 'a-very-long-...sted.example');
});

test('running out of memory is said as that, with the file that most likely filled it', async () => {
  const { center: bell } = await center();
  rules(bell, { largestFile: async () => ({ name: 'chats/Seraphina/long.jsonl', bytes: 180 * 1024 * 1024 }) })
    .onLog(logEvent('sillytavern.outOfMemory', '[sillytavern] ran out of the 1077 MiB of memory it may use and stopped (signal SIGABRT)', { heap: 1077, detail: 'signal SIGABRT' }));
  await settle();
  const items = (await bell.list()).items;
  assert.deepEqual(items.map((item) => [item.kind, item.level]), [['sillytavernOutOfMemory', 'error']]);
  const said = renderNotification(items[0] as ManagerNotification, 'vi');
  assert.equal(said.title, 'SillyTavern hết bộ nhớ');
  assert.ok(said.body.includes('1077 MB') && said.body.includes('chats/Seraphina/long.jsonl (180 MB)'), said.body);

  // With no file to point at, it is still a crash, said the old way.
  const { center: other } = await center();
  rules(other, { largestFile: async () => null }).onLog(logEvent('sillytavern.outOfMemory', '[sillytavern] ran out', { heap: 1077, detail: 'signal SIGABRT' }));
  await settle();
  assert.deepEqual((await other.list()).items.map((item) => [item.kind, item.params?.detail]), [['sillytavernCrashed', 'signal SIGABRT']]);
});

test('a dropped tunnel is only news once it has stayed down', async () => {
  const { center: bell } = await center();
  let down = false;
  const watch = rules(bell, { tunnelDown: () => down });
  watch.onLog(logEvent('cloudflared.exited', '[cloudflared] exited on its own', { detail: 'code 1' }));
  await settle();
  assert.equal(bell.summary().unread, 0, 'it came straight back');
  down = true;
  watch.onLog(logEvent('cloudflared.exited', '[cloudflared] exited on its own', { detail: 'code 1' }));
  await settle();
  assert.deepEqual((await bell.list()).items.map((item) => item.kind), ['tunnelDown']);
});

test('jobs somebody started say how they ended, and a stopped one says nothing', async () => {
  const { center: bell } = await center();
  const watch = rules(bell);
  const job = (kind: Job['kind'], state: Job['state']): Job => ({ id: `job-${kind}-${state}`, kind, state, progress: 100, step: '', installationId: null, createdAt: '', updatedAt: '', error: state === 'failed' ? 'no room' : null });
  watch.onJob(job('r2Upload', 'succeeded'));
  watch.onJob(job('restore', 'failed'));
  watch.onJob(job('backup', 'canceled'));
  watch.onJob(job('installation', 'succeeded'));
  await settle();
  const items = [...(await bell.list()).items].reverse();
  assert.deepEqual(items.map((item) => item.kind), ['cloudBackupDone', 'operationFailed']);
  assert.deepEqual(items[1]?.params, { job: 'restore', reason: 'no room' });
});

test('the slow clock tells of space, the cloud allowance and new releases, each once', async () => {
  const { center: bell } = await center();
  const watch = rules(bell, {
    freeBytes: async () => ({ free: 500 * 1024 ** 2, total: 64 * 1024 ** 3 }),
    cloudUse: async () => ({ storage: 0.5, writes: 0.93, reads: 0.1 }),
    sillyTavernUpdate: async () => '1.20.0',
    managerUpdate: async () => null,
    now: () => new Date('2026-09-28T10:00:00.000Z'),
  });
  await watch.look();
  await watch.look();
  const items = [...(await bell.list()).items].reverse();
  assert.deepEqual(items.map((item) => item.kind), ['diskLow', 'cloudQuota', 'sillytavernUpdate']);
  assert.deepEqual(items[1]?.params, { percent: 93, what: 'writes' });
  assert.equal(renderNotification(items[0]!, 'en').body, 'Only 500.0 MB is left where the manager keeps your data.');
});

test('cloud sign-out notifies immediately, reminds every 24h while unresolved, and stops when reconnected', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  const { center: bell, paths } = await center(() => new Date(clock));
  let health: BackupHealth = {
    local: { on: true, lastAt: null },
    cloud: { on: true, lastAt: '2026-09-28T09:00:00.000Z' },
    trouble: { code: 'reconnect_required', since: '2026-09-28T10:00:00.000Z', detail: 'Google Drive' },
  };
  let calls = 0;
  const watch = rules(bell, {
    now: () => new Date(clock),
    backupHealth: async () => { calls += 1; return health; },
  });

  // Immediate notification from the log event when sign-out is detected.
  watch.onLog(logEvent('r2.cloudSignedOut', '[r2] signed out', { provider: 'Google Drive' }));
  await settle();
  const initial = (await bell.list()).items;
  assert.deepEqual(initial.map((item) => [item.kind, item.level]), [['cloudSignedOut', 'error']]);
  assert.equal(renderNotification(initial[0]!, 'vi').body, 'Google Drive đã đăng xuất. Kết nối lại để sao lưu tiếp.');
  assert.equal(renderNotification(initial[0]!, 'en').body, 'Google Drive was signed out. Reconnect to keep backing up.');

  // Within 24h, look() does not re-emit, even across a restart.
  clock += 2 * 60 * 60 * 1000;
  await watch.look();
  assert.equal(calls, 1, 'look() reads backupHealth once');
  assert.equal((await bell.list()).items.length, 1);

  await saved(paths, 1);
  const restartedBell = new NotificationCenter({ paths, now: () => new Date(clock) });
  const restartedWatch = rules(restartedBell, {
    now: () => new Date(clock),
    backupHealth: async () => health,
  });
  await restartedWatch.look();
  assert.equal((await restartedBell.list()).items.length, 1, 'restarting within 24h does not re-emit');

  // After 24h while still signed out, look() reminds once more.
  clock += 23 * 60 * 60 * 1000;
  await restartedWatch.look();
  assert.equal((await restartedBell.list()).items.length, 2);

  // Once reconnected, reminders stop even after another 24h.
  health = { ...health, trouble: null };
  clock += 25 * 60 * 60 * 1000;
  await restartedWatch.look();
  assert.equal((await restartedBell.list()).items.length, 2);
});

test('backupFailed repeats every 24h via look(), and recovery fires only on backup.scheduleRecovered', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  const { center: bell } = await center(() => new Date(clock));
  let health: BackupHealth = {
    local: { on: true, lastAt: '2026-09-28T09:30:00.000Z' },
    cloud: { on: true, lastAt: '2026-09-28T08:00:00.000Z' },
    trouble: { code: 'failing', since: '2026-09-28T10:00:00.000Z', detail: 'storage ceiling' },
  };
  const watch = rules(bell, {
    now: () => new Date(clock),
    backupHealth: async () => health,
  });

  watch.onLog(logEvent('backup.scheduleSkipped', 'skipped', { reason: 'storage ceiling' }));
  await settle();
  // Local ZIP alone does not claim recovery.
  watch.onLog(logEvent('backup.scheduledSnapshot', 'local ok', { name: 'a.zip' }));
  await settle();
  assert.deepEqual((await bell.list()).items.map((item) => item.kind), ['backupFailed']);

  // Still failing 12h later: suppressed.
  clock += 12 * 60 * 60 * 1000;
  await watch.look();
  assert.equal((await bell.list()).items.length, 1);

  // Still failing 24h after the first notice: look() sends the reminder.
  clock += 13 * 60 * 60 * 1000;
  await watch.look();
  const items = (await bell.list()).items;
  assert.equal(items.length, 2);
  assert.equal(items[0]?.kind, 'backupFailed');
  assert.equal(items[0]?.params?.reason, 'storage ceiling');

  // Once the scheduler finishes a clean tick, backup.scheduleRecovered rings backupRecovered.
  health = { ...health, trouble: null };
  watch.onLog(logEvent('backup.scheduleRecovered', 'recovered'));
  await settle();
  assert.equal((await bell.list()).items[0]?.kind, 'backupRecovered');
});

test('backupIncomplete warns with file count at most every 24h, and backupNowhere warns every 7 days', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  const { center: bell, paths } = await center(() => new Date(clock));
  let health: BackupHealth = {
    local: { on: true, lastAt: '2026-09-28T09:00:00.000Z' },
    cloud: { on: false, lastAt: null },
    trouble: { code: 'incomplete', since: '2026-09-28T10:00:00.000Z', detail: '3' },
  };
  const watch = rules(bell, { now: () => new Date(clock), backupHealth: async () => health });

  await watch.look();
  await watch.look();
  let items = (await bell.list()).items;
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, 'backupIncomplete');
  assert.equal(items[0]?.level, 'warning');
  assert.equal(items[0]?.params?.count, '3');
  assert.ok(renderNotification(items[0]!, 'vi').body.includes('3'));
  assert.ok(renderNotification(items[0]!, 'en').body.includes('3'));

  clock += 24 * 60 * 60 * 1000;
  await watch.look();
  assert.equal((await bell.list()).items.length, 2);

  // Switch to nowhere: warns once, stays quiet across a restart for 7 days, then reminds.
  health = {
    local: { on: false, lastAt: null },
    cloud: { on: false, lastAt: null },
    trouble: { code: 'nowhere', since: null, detail: null },
  };
  await watch.look();
  items = (await bell.list()).items;
  assert.equal(items[0]?.kind, 'backupNowhere');
  assert.equal(items[0]?.level, 'warning');
  assert.ok(renderNotification(items[0]!, 'vi').title.length > 0);
  assert.ok(renderNotification(items[0]!, 'en').title.length > 0);

  clock += 6 * 24 * 60 * 60 * 1000;
  const afterRestart = new NotificationCenter({ paths, now: () => new Date(clock) });
  const restartedWatch = rules(afterRestart, { now: () => new Date(clock), backupHealth: async () => health });
  await restartedWatch.look();
  assert.equal((await afterRestart.list()).items.filter((item) => item.kind === 'backupNowhere').length, 1);

  clock += 24 * 60 * 60 * 1000;
  await restartedWatch.look();
  assert.equal((await afterRestart.list()).items.filter((item) => item.kind === 'backupNowhere').length, 2);
});

test('a network failure followed by a clean no-op tick clears health and emits exactly one backupRecovered', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  const { center: bell } = await center(() => new Date(clock));
  let offline = true;
  const r2Config = {
    mode: 'keys',
    cloudflare: null,
    google: null,
    enabled: true,
    endpoint: 'https://r2.example',
    bucket: 'stm',
    environmentFields: [],
    configured: true,
    lastUploadAt: '2026-09-28T09:00:00.000Z',
    transfer: null,
    accessKeyIdMasked: null,
    secretAccessKeyConfigured: true,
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
    lastFingerprint: 'unchanged',
    lastRecovery: null,
    owner: null,
    sync: null,
  } as R2Config;
  const profile = {
    id: 'p1',
    name: 'Main',
    installationId: 'install-1',
    runtimePath: '/runtime',
    configPath: '/runtime/config.yaml',
    dataPath: tmpdir(),
    layout: 'data' as const,
    active: true,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    activatedAt: '2026-09-01T00:00:00.000Z',
  };
  const backups = {
    isOperationRunning: () => false,
    pruneCreated: async () => 0,
    fingerprint: async () => 'unchanged',
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const profiles = { getActive: async () => profile } as unknown as ProfileStore;
  const r2 = {
    getConfig: async () => r2Config,
    neverUploaded: async () => false,
    coldDue: async () => {
      if (offline) throw new Error('network unreachable');
      return false;
    },
    syncMetricsFile: async () => null,
    pruneDue: async () => false,
    reconcileDue: async () => false,
  } as unknown as R2Manager;

  const watch = rules(bell, { now: () => new Date(clock) });
  const scheduler = new BackupScheduler({
    backups,
    profiles,
    r2,
    now: () => new Date(clock),
    logger: (line) => watch.onLog(line),
  });
  const readHealth = () => backupHealth({
    profile: async () => profile,
    hasData: async () => true,
    backups: async () => [],
    localSchedule: async () => ({ intervalMinutes: 0 }),
    saving: () => false,
    cloud: async () => r2Config,
    scheduler: () => scheduler.health(),
    cloudMissing: async () => 0,
  });

  // Network failure on tick 1 & tick 2.
  await scheduler.tick();
  clock += 60_000;
  await scheduler.tick();
  await settle();
  assert.deepEqual((await readHealth()).trouble, {
    code: 'failing',
    since: '2026-09-28T10:00:00.000Z',
    detail: 'network unreachable',
  });

  // Network comes back on tick 3, nothing changed so nothing is uploaded; tick 4 is also clean.
  offline = false;
  clock += 60_000;
  await scheduler.tick();
  clock += 60_000;
  await scheduler.tick();
  await settle();

  assert.equal((await readHealth()).trouble, null);
  const kinds = (await bell.list()).items.map((item) => item.kind).reverse();
  assert.deepEqual(kinds, ['backupFailed', 'backupRecovered']);
});
