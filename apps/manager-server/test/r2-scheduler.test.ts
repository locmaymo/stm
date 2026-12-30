import assert from 'node:assert/strict';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLogEvent, type LogLine } from '../../../packages/contracts/src/index.js';
import type { BackupStore } from '../../../packages/backup/src/index.js';
import type { ProfileStore } from '../../../packages/profiles/src/index.js';
import type { R2Manager } from '../../../packages/r2/src/index.js';
import { BackupScheduler } from '../src/r2-scheduler.js';

function scheduler(intervalMinutes: number, dataPath: string = tmpdir()) {
  const created: string[] = [];
  const backups = {
    isOperationRunning: () => false,
    pruneCreated: async () => 0,
    fingerprint: async () => 'changed',
    getSchedule: async () => ({ intervalMinutes }),
    list: async () => [],
    create: async (_profile: unknown, options: { kind: string }) => { created.push(options.kind); return { name: options.kind }; },
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath }) } as unknown as ProfileStore;
  const r2 = { getConfig: async () => ({ enabled: false, configured: false }) } as unknown as R2Manager;
  const lines: string[] = [];
  return { created, lines, instance: new BackupScheduler({ backups, profiles, r2, logger: (line) => lines.push(typeof line === 'string' ? line : line.message) }) };
}

test('a scheduled local backup is taken when one is due', async () => {
  const { created, instance } = scheduler(60);
  await instance.tick();
  assert.deepEqual(created, ['scheduled']);
});

test('a profile whose data is not where it is recorded is not backed up as an empty one', async () => {
  const missing = join(tmpdir(), `stm-missing-${process.pid}-${Date.now()}`, 'data');
  const { created, lines, instance } = scheduler(60, missing);
  await instance.tick();
  assert.deepEqual(created, [], 'no ZIP with nothing in it');
  assert.ok(lines.some((line) => line.includes(`is not at ${missing}`)), lines.join('\n'));
});

test('a local schedule that was turned off takes nothing', async () => {
  const { created, instance } = scheduler(0);
  await instance.tick();
  assert.deepEqual(created, []);
});

/** A scheduler wired to a bucket that is on, with nothing due on any clock. */
function remoteScheduler(options: { coldDue?: boolean; now?: () => Date } = {}) {
  const metricsSyncs: string[] = [];
  const backups = {
    isOperationRunning: () => false,
    pruneCreated: async () => 0,
    fingerprint: async () => 'unchanged',
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath: tmpdir() }) } as unknown as ProfileStore;
  const r2 = {
    // Nothing has moved since the last run, so the profile itself is not due.
    getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: 'unchanged' }),
    // A machine that has already sent something here, so it is past the
    // question of what the bucket was holding before it arrived.
    neverUploaded: async () => false,
    coldDue: async () => options.coldDue ?? false,
    syncMetricsFile: async (path: string) => { metricsSyncs.push(path); return null; },
    pruneDue: async () => false,
    reconcileDue: async () => false,
  } as unknown as R2Manager;
  const instance = new BackupScheduler({
    backups, profiles, r2, logger: () => undefined,
    saveSettings: async () => false,
    metricsFile: '/tmp/usage.jsonl',
    ...(options.now ? { now: options.now } : {}),
  });
  return { metricsSyncs, instance };
}

test('the usage log goes up on a clock of its own, not on the slow tier', async () => {
  /*
   * It used to ride the six-hour clock, so a machine wiped inside that window
   * came back reading zero - which is the state every new installation starts
   * in, on an account that is also new. Sending it costs a hash of a local
   * file and, when it has actually grown, one chunk and one small index; a
   * quarter of an hour of that is a rounding error against a free month.
   */
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const { metricsSyncs, instance } = remoteScheduler({ now: () => new Date(clock) });

  // The first tick, whatever the clock says: until it has been up once there
  // is nothing in the bucket for a wiped machine to come back to.
  await instance.tick();
  assert.deepEqual(metricsSyncs, ['/tmp/usage.jsonl']);

  // A minute later it is not due again, so the tick costs nothing.
  clock += 60_000;
  await instance.tick();
  assert.equal(metricsSyncs.length, 1);

  clock += 15 * 60_000;
  await instance.tick();
  assert.equal(metricsSyncs.length, 2);
});

test('the usage log goes up on a machine with nothing installed', async () => {
  // It is not profile data, so waiting for a profile meant a machine somebody
  // was in the middle of setting up recorded usage and sent none of it.
  const metricsSyncs: string[] = [];
  const scheduler = new BackupScheduler({
    backups: {
      isOperationRunning: () => false,
      pruneCreated: async () => 0,
      fingerprint: async () => 'unchanged',
      getSchedule: async () => ({ intervalMinutes: 0 }),
      list: async () => [],
    } as unknown as BackupStore,
    profiles: { getActive: async () => null } as unknown as ProfileStore,
    r2: {
      getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
      neverUploaded: async () => false,
      syncMetricsFile: async (path: string) => { metricsSyncs.push(path); return null; },
    } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => false,
    metricsFile: '/tmp/usage.jsonl',
  });

  await scheduler.tick();
  assert.deepEqual(metricsSyncs, ['/tmp/usage.jsonl']);
});

/*
 * The window between connecting an account and answering what it holds.
 *
 * A machine set up by hand - a password, SillyTavern installed, the empty
 * profile that comes with it - connects to an account holding a year of
 * somebody's chats. A minute later the newest recovery point in that account
 * was the empty profile, written by the ordinary schedule, while the card
 * offering to bring the library back was still on the screen. Pressing it then
 * brought back the emptiness, because newest is what it restores; left alone,
 * retention would have thinned the real points away underneath it.
 */
test('nothing goes up to an account that is still offering somebody else’s library', async () => {
  const sent: string[] = [];
  const scheduler = new BackupScheduler({
    backups: {
      isOperationRunning: () => false,
      pruneCreated: async () => 0,
      fingerprint: async () => 'changed',
      getSchedule: async () => ({ intervalMinutes: 60 }),
      list: async () => [],
      // The copy on this machine is not going anywhere near the bucket, so it
      // is taken as usual.
      create: async (_profile: unknown, options: { kind: string }) => { sent.push(`local:${options.kind}`); return { name: options.kind }; },
    } as unknown as BackupStore,
    profiles: { getActive: async () => ({ id: 'p1', name: 'Main', dataPath: tmpdir() }) } as unknown as ProfileStore,
    r2: {
      getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
      // Nothing of this machine's is in that bucket yet, which is the only
      // state the question can be asked in.
      neverUploaded: async () => true,
      syncMetricsFile: async (path: string) => { sent.push(`metrics:${path}`); return null; },
      syncProfile: async () => { sent.push('profile'); return {}; },
      coldDue: async () => true,
      pruneDue: async () => false,
      reconcileDue: async () => false,
    } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => { sent.push('settings'); return true; },
    metricsFile: '/tmp/usage.jsonl',
    handoverPending: async () => 'laptop',
  });

  await scheduler.tick();
  assert.deepEqual(sent, ['local:scheduled']);
});

test('the manager’s own settings go up before there is anything installed', async () => {
  /*
   * The settings used to be saved after the profile check, which returns early
   * on a machine with nothing installed - and that is exactly the machine
   * whose settings are worth having somewhere else, because it is a machine
   * somebody is in the middle of setting up. Whoever set a password, moved
   * SillyTavern's port and turned the tunnel on, and was then wiped before the
   * install finished, came back to none of it: the first upload of any of it
   * was waiting on a profile that did not exist yet.
   */
  let saves = 0;
  const backups = {
    isOperationRunning: () => false,
    pruneCreated: async () => 0,
    fingerprint: async () => 'unchanged',
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const scheduler = new BackupScheduler({
    backups,
    profiles: { getActive: async () => null } as unknown as ProfileStore,
    r2: {
      getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }),
    } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => { saves += 1; return true; },
  });

  await scheduler.tick();
  assert.equal(saves, 1);
});

test('a bucket that is off is not written to at all', async () => {
  // The settings moving ahead of the profile must not turn a manager with no
  // bucket into one that asks about one on every tick.
  let saves = 0;
  const scheduler = new BackupScheduler({
    backups: {
      isOperationRunning: () => false,
      pruneCreated: async () => 0,
      fingerprint: async () => 'unchanged',
      getSchedule: async () => ({ intervalMinutes: 0 }),
      list: async () => [],
    } as unknown as BackupStore,
    profiles: { getActive: async () => null } as unknown as ProfileStore,
    r2: { getConfig: async () => ({ enabled: false, configured: false, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: null }) } as unknown as R2Manager,
    logger: () => undefined,
    saveSettings: async () => { saves += 1; return true; },
  });

  await scheduler.tick();
  assert.equal(saves, 0);
});

test('failing tracks the first failure timestamp across reason changes and clears on a clean no-op tick with one recovery event', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  let failWith: string | null = 'network down';
  const events: Array<{ code: string; reason?: string }> = [];
  const backups = {
    isOperationRunning: () => false,
    pruneCreated: async () => 0,
    fingerprint: async () => {
      if (failWith) throw new Error(failWith);
      return 'unchanged';
    },
    getSchedule: async () => ({ intervalMinutes: 0 }),
    list: async () => [],
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath: tmpdir() }) } as unknown as ProfileStore;
  const r2 = {
    getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: 'unchanged' }),
    neverUploaded: async () => false,
    coldDue: async () => false,
    syncMetricsFile: async () => null,
    pruneDue: async () => false,
    reconcileDue: async () => false,
  } as unknown as R2Manager;
  const instance = new BackupScheduler({
    backups,
    profiles,
    r2,
    now: () => new Date(clock),
    logger: (line: LogLine) => {
      if (isLogEvent(line)) events.push({ code: line.code, ...(line.params?.reason !== undefined ? { reason: String(line.params.reason) } : {}) });
    },
  });

  assert.deepEqual(instance.health(), { failing: null, waiting: null, missing: 0 });

  // First failure starts the streak.
  await instance.tick();
  assert.deepEqual(instance.health().failing, { since: '2026-09-28T10:00:00.000Z', reason: 'network down' });

  // Same reason repeated: suppressed in logs, same since.
  clock += 60_000;
  await instance.tick();
  assert.deepEqual(instance.health().failing, { since: '2026-09-28T10:00:00.000Z', reason: 'network down' });

  // Reason changes mid-streak: keeps original since and updates reason.
  clock += 60_000;
  failWith = 'storage ceiling';
  await instance.tick();
  assert.deepEqual(instance.health().failing, { since: '2026-09-28T10:00:00.000Z', reason: 'storage ceiling' });

  // Next tick succeeds with nothing changed to upload: clears failing and logs recovery once.
  clock += 60_000;
  failWith = null;
  await instance.tick();
  assert.equal(instance.health().failing, null);

  // Another clean tick emits no second recovery event.
  clock += 60_000;
  await instance.tick();
  assert.equal(instance.health().failing, null);

  assert.deepEqual(events, [
    { code: 'backup.scheduleSkipped', reason: 'network down' },
    { code: 'backup.scheduleSkipped', reason: 'storage ceiling' },
    { code: 'backup.scheduleRecovered' },
  ]);
});

test('handover wait is tracked separately from failures and clears once answered', async () => {
  let clock = Date.parse('2026-09-28T10:00:00.000Z');
  let pending: string | null = 'laptop';
  let localFails = false;
  const codes: string[] = [];
  const backups = {
    isOperationRunning: () => false,
    pruneCreated: async () => 0,
    fingerprint: async () => 'changed',
    getSchedule: async () => ({ intervalMinutes: 60 }),
    list: async () => [],
    create: async () => {
      if (localFails) throw new Error('disk full');
      return { name: 'auto.zip' };
    },
  } as unknown as BackupStore;
  const profiles = { getActive: async () => ({ id: 'p1', name: 'Main', dataPath: tmpdir() }) } as unknown as ProfileStore;
  const r2 = {
    getConfig: async () => ({ enabled: true, configured: true, schedule: { hotIntervalMinutes: 5 }, lastFingerprint: 'changed' }),
    neverUploaded: async () => true,
    coldDue: async () => false,
    syncMetricsFile: async () => null,
    pruneDue: async () => false,
    reconcileDue: async () => false,
  } as unknown as R2Manager;
  const instance = new BackupScheduler({
    backups,
    profiles,
    r2,
    now: () => new Date(clock),
    handoverPending: async () => pending,
    logger: (line: LogLine) => { if (isLogEvent(line)) codes.push(line.code); },
  });

  await instance.tick();
  assert.deepEqual(instance.health().waiting, { since: '2026-09-28T10:00:00.000Z', label: 'laptop' });
  assert.equal(instance.health().failing, null);

  // Local backup failing does not overwrite waiting or re-log awaitingHandover.
  clock += 60_000;
  localFails = true;
  await instance.tick();
  assert.deepEqual(instance.health().waiting, { since: '2026-09-28T10:00:00.000Z', label: 'laptop' });
  assert.deepEqual(instance.health().failing, { since: '2026-09-28T10:01:00.000Z', reason: 'disk full' });

  // Once handover recheck runs and returns null, waiting clears and recovery logs when local succeeds.
  clock += 3 * 60_000;
  pending = null;
  localFails = false;
  await instance.tick();
  assert.equal(instance.health().waiting, null);
  assert.equal(instance.health().failing, null);
  assert.equal(codes.filter((code) => code === 'backup.awaitingHandover').length, 1);
  assert.equal(codes.filter((code) => code === 'backup.scheduleRecovered').length, 1);
});
