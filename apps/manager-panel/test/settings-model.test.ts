import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  Installation, OnlineState, R2Config, SaverState, SystemSnapshot, VersionOption,
} from '../../../packages/contracts/src/index.js';
import { Refusal } from '../src/app/manager.js';
import {
  appendMetricSample, chatBackupCountOptions, extractSeries, formatMemoryCacheLabel,
  memoryCacheOptions, sampleFromSnapshot, sparklinePath, sumArchiveBytes,
} from '../src/app/settings-machine-model.js';
import {
  activeVersionLabel, cleanVersionLabel, configFileName, isPasswordRequiredError,
  isResetConfirmationReady, keepOnlineIntervals, matchesTuneQuery, proxyProblemKey,
  replyNotificationMode, saverReasonKey, shouldShowCloudflareDisconnect,
  shouldShowKeepOnline, shouldShowSaver, sillyTavernUpdate, validateSillyTavernPort,
} from '../src/app/settings-model.js';

function makeInstall(overrides: Partial<Installation> = {}): Installation {
  return {
    id: 'inst-1',
    selector: 'latest',
    resolvedRef: 'v1.13.4',
    channel: 'release',
    runtimePath: '/runtime',
    markerPath: '/runtime/.marker',
    status: 'ready',
    progress: 100,
    step: 'Ready',
    error: null,
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
    activatedAt: '2026-12-30T10:00:00.000Z',
    ...overrides,
  };
}

function makeSnapshot(overrides: {
  generatedAt?: string;
  cpu?: number | null;
  usedMem?: number;
  totalMem?: number;
  inMemory?: boolean;
  totalDisk?: number | null;
  freeDisk?: number | null;
} = {}): SystemSnapshot {
  const totalMem = overrides.totalMem ?? 8_000_000_000;
  const usedMem = overrides.usedMem ?? 2_000_000_000;
  return {
    generatedAt: overrides.generatedAt ?? '2026-12-30T12:00:00.000Z',
    cpu: { cores: 4, usagePercent: overrides.cpu === undefined ? 25 : overrides.cpu },
    memory: { totalBytes: totalMem, usedBytes: usedMem, freeBytes: totalMem - usedMem },
    storage: {
      root: '/data',
      inMemory: overrides.inMemory ?? false,
      totalBytes: overrides.totalDisk === undefined ? 100_000_000_000 : overrides.totalDisk,
      freeBytes: overrides.freeDisk === undefined ? 60_000_000_000 : overrides.freeDisk,
      managerBytes: 2_500_000_000,
      dataBytes: 400_000_000,
      dataFileCount: 120,
      measuredAt: '2026-12-30T12:00:00.000Z',
      measuring: false,
    },
  };
}

test('version label and update detection handle release tags and staging', () => {
  const inst = makeInstall({ resolvedRef: 'v1.13.4' });
  const versions: VersionOption[] = [
    { selector: 'latest', label: '1.13.5', ref: 'v1.13.5', channel: 'release', tag: '1.13.5', publishedAt: null },
    { selector: 'staging', label: 'staging', ref: 'staging', channel: 'staging', tag: null, publishedAt: null },
  ];
  assert.equal(cleanVersionLabel('v1.13.4'), '1.13.4');
  assert.equal(cleanVersionLabel('staging'), 'staging');
  assert.equal(activeVersionLabel([inst], 'inst-1', null), '1.13.4');
  assert.deepEqual(sillyTavernUpdate(versions, [inst], 'inst-1'), { ref: 'v1.13.5', label: '1.13.5' });
  assert.equal(sillyTavernUpdate(versions, [makeInstall({ selector: 'staging', resolvedRef: 'abc123' })], 'inst-1'), null);
});

test('configFileName and saver helpers map paths and reasons cleanly', () => {
  assert.equal(configFileName(undefined), 'config.yaml');
  assert.equal(configFileName('/data/profiles/main/config.yml'), 'config.yml');
  assert.equal(configFileName('C:\\stm\\config.yaml'), 'config.yaml');

  const baseSaver: SaverState = {
    enabled: false,
    source: 'machine',
    reason: null,
    storage: { inMemory: false, signal: null },
    memoryBytes: 8_000_000_000,
    diskBytes: 50_000_000_000,
    diskThresholdBytes: 2_000_000_000,
  };
  assert.equal(shouldShowSaver(null), false);
  assert.equal(shouldShowSaver(baseSaver), false);
  assert.equal(shouldShowSaver({ ...baseSaver, enabled: true }), true);
  assert.equal(saverReasonKey({ ...baseSaver, source: 'environment' }), 'machineview.saverFromEnv');
  assert.equal(saverReasonKey({ ...baseSaver, reason: 'inMemory' }), 'machineview.saverInMemory');
  assert.equal(saverReasonKey({ ...baseSaver, reason: 'lowDisk' }), 'machineview.saverLowDisk');
  assert.equal(saverReasonKey(baseSaver), null);
});

test('keep-online visibility and interval list preserve custom stored values', () => {
  const localOnline: OnlineState = {
    enabled: true,
    minutes: 15,
    address: 'http://127.0.0.1:7860',
    source: 'local',
    hostAddress: null,
    status: 'holding',
    lastAt: null,
    error: null,
  };
  assert.equal(shouldShowKeepOnline(null), false);
  assert.equal(shouldShowKeepOnline(localOnline), false);
  assert.equal(shouldShowKeepOnline({ ...localOnline, hostAddress: 'https://stm.hosted.example' }), true);
  assert.equal(shouldShowKeepOnline({ ...localOnline, source: 'seen', address: 'https://stm.hosted.example' }), true);

  assert.deepEqual(keepOnlineIntervals(15), [5, 10, 15, 30, 60]);
  assert.deepEqual(keepOnlineIntervals(20), [5, 10, 15, 20, 30, 60]);
});

test('Cloudflare disconnect shows only when connected for fixed links and not backups', () => {
  const baseR2 = {
    mode: 'google',
    configured: false,
    cloudflare: { state: 'connected' },
  } as unknown as R2Config;
  assert.equal(shouldShowCloudflareDisconnect(baseR2, { proxyUrl: null }, { proxyUrl: null }), true);
  assert.equal(
    shouldShowCloudflareDisconnect({ ...baseR2, mode: 'cloudflare', configured: true }, { proxyUrl: 'https://a.example' }, { proxyUrl: null }),
    false,
  );
  assert.equal(
    shouldShowCloudflareDisconnect({ ...baseR2, cloudflare: { ...baseR2.cloudflare!, state: 'disconnected' } }, { proxyUrl: null }, { proxyUrl: null }),
    false,
  );
});

test('notification mode, password error detection, proxy error keys, and reset words behave as expected', () => {
  assert.equal(replyNotificationMode(true, 'unsupported'), 'android');
  assert.equal(replyNotificationMode(false, 'ready'), 'push');
  assert.equal(replyNotificationMode(false, 'blocked'), 'blocked');
  assert.equal(replyNotificationMode(false, 'needs-https'), 'hidden');

  assert.equal(isPasswordRequiredError(new Refusal('msg', 'password_required', 409, null)), true);
  assert.equal(isPasswordRequiredError(new Refusal('msg', 'manager_password_required', 409, null)), true);
  assert.equal(isPasswordRequiredError(new Refusal('msg', 'invalid_password', 403, null)), false);

  assert.equal(proxyProblemKey('scheme'), 'settingsview.proxyBadScheme');
  assert.equal(proxyProblemKey('port'), 'settingsview.proxyBadPort');
  assert.equal(proxyProblemKey('host'), 'settingsview.proxyBadHost');

  assert.equal(isResetConfirmationReady('XOÁ'), true);
  assert.equal(isResetConfirmationReady('xoa het'), true);
  assert.equal(isResetConfirmationReady('erase'), true);
  assert.equal(isResetConfirmationReady('keep'), false);
});

test('validateSillyTavernPort checks numeric bounds and reserved manager/access ports', () => {
  const reserved = { manager: 7860, access: 8001 };
  assert.equal(validateSillyTavernPort('8002', reserved), null);
  assert.equal(validateSillyTavernPort('80', reserved)?.key, 'advancedview.portInvalid');
  assert.equal(validateSillyTavernPort('70000', reserved)?.key, 'advancedview.portInvalid');
  assert.equal(validateSillyTavernPort('abc', reserved)?.key, 'advancedview.portInvalid');
  assert.equal(validateSillyTavernPort('7860', reserved)?.key, 'advancedview.portTakenByManager');
  assert.equal(validateSillyTavernPort('8001', reserved)?.key, 'advancedview.portTakenByAccess');
});

test('matchesTuneQuery matches with or without Vietnamese diacritics', () => {
  assert.equal(matchesTuneQuery('', 'anything'), true);
  assert.equal(matchesTuneQuery('tien ich', 'Bật tiện ích extensions'), true);
  assert.equal(matchesTuneQuery('Proxy', 'requestProxy địa chỉ'), true);
  assert.equal(matchesTuneQuery('nonexistent', 'useDiskCache cache'), false);
});

test('machine metric sampling deduplicates timestamps, bounds history, and never invents sparklines', () => {
  const s1 = makeSnapshot({ generatedAt: '2026-12-30T12:00:00.000Z', cpu: null, usedMem: 2_000_000_000, totalMem: 8_000_000_000 });
  const s2 = makeSnapshot({ generatedAt: '2026-12-30T12:00:05.000Z', cpu: 20, usedMem: 4_000_000_000, totalMem: 8_000_000_000 });
  const s3 = makeSnapshot({ generatedAt: '2026-12-30T12:00:10.000Z', cpu: 45, inMemory: true, totalDisk: null, freeDisk: null });

  assert.deepEqual(sampleFromSnapshot(s1), {
    generatedAt: s1.generatedAt,
    cpu: null,
    ramPercent: 25,
    diskPercent: 40,
  });

  let history = appendMetricSample([], s1, 2);
  history = appendMetricSample(history, s1, 2); // duplicate ignored
  assert.equal(history.length, 1);
  assert.equal(sparklinePath(extractSeries(history, (item) => item.ramPercent)), '');

  history = appendMetricSample(history, s2, 2);
  assert.equal(history.length, 2);
  assert.deepEqual(extractSeries(history, (item) => item.cpu), [20]);
  assert.equal(sparklinePath(extractSeries(history, (item) => item.cpu)), '');
  assert.match(sparklinePath(extractSeries(history, (item) => item.ramPercent)), /^M0\.0 /u);

  history = appendMetricSample(history, s3, 2); // bounded to 2
  assert.equal(history.length, 2);
  assert.deepEqual(extractSeries(history, (item) => item.cpu), [20, 45]);
  assert.deepEqual(extractSeries(history, (item) => item.diskPercent), [40]);
});

test('machine cache, chat backup, and archive helpers handle presets and custom values', () => {
  assert.deepEqual(memoryCacheOptions('100mb'), ['0', '50mb', '100mb', '250mb', '500mb']);
  assert.deepEqual(memoryCacheOptions('1gb'), ['0', '50mb', '100mb', '250mb', '500mb', '1gb']);
  assert.equal(formatMemoryCacheLabel('0', 'Tắt'), 'Tắt');
  assert.equal(formatMemoryCacheLabel('100mb', 'Off'), '100 MB');
  assert.equal(formatMemoryCacheLabel('1gb', 'Off'), '1 GB');

  assert.deepEqual(chatBackupCountOptions(50), [5, 20, 50, 100, 200]);
  assert.deepEqual(chatBackupCountOptions(75), [5, 20, 50, 75, 100, 200]);
  assert.equal(sumArchiveBytes([{ sizeBytes: 1000 }, { sizeBytes: 2500 }]), 3500);
});
