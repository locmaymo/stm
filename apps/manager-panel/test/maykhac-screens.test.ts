import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  LogEntry, OnlineState, R2Config, SaverState, TunnelState,
} from '../../../packages/contracts/src/index.js';
import { resolvePublicLinks, shownHostAddress, tailscaleView, wifiAddress } from '../src/app/access-model.js';
import { Refusal } from '../src/app/manager.js';
import {
  activeVersionLabel, configFileName, isPasswordRequiredError, proxyProblemKey,
  replyNotificationMode, saverReasonKey, shouldShowCloudflareDisconnect,
  shouldShowKeepOnline, shouldShowSaver,
} from '../src/app/settings-model.js';
import {
  filterLogEntries, formatLogsForCopy, formatLogTime, isNearBottom, logSourceForTab,
} from '../src/app/logs.js';

const BASE_TUNNEL: TunnelState = {
  mode: 'off',
  status: 'stopped',
  url: null,
  startedAt: null,
  error: null,
};

const BASE_ONLINE: OnlineState = {
  enabled: false,
  minutes: 15,
  address: null,
  source: 'local',
  hostAddress: null,
  status: 'off',
  lastAt: null,
  error: null,
};

const BASE_SAVER: SaverState = {
  enabled: false,
  source: 'machine',
  reason: null,
  storage: { inMemory: false, signal: null },
  memoryBytes: 8 * 1024 ** 3,
  diskBytes: 40 * 1024 ** 3,
  diskThresholdBytes: 4 * 1024 ** 3,
};

const BASE_R2: R2Config = {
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
  schedule: { hotIntervalMinutes: 5, coldIntervalHours: 24, reconcileIntervalHours: 24 },
  retention: { keepRecent: 24, keepDaily: 30, keepWeekly: 0 },
  limits: { maxStorageBytes: 9_000_000_000, maxWriteOperations: 900_000, maxReadOperations: 9_000_000 },
  usage: {
    storageBytes: 0,
    blobCount: 0,
    snapshotCount: 0,
    writeOperations: 0,
    readOperations: 0,
    periodStartedAt: '2026-12-01T00:00:00Z',
    legacyObjectCount: 0,
    legacyBytes: 0,
    lastReconciledAt: null,
  },
  lastFingerprint: null,
  lastRecovery: null,
};

test('access wifi address formats networkHost and gateway port, or null offline', () => {
  assert.equal(wifiAddress({ networkHost: '192.168.1.20', port: 8001 }), 'http://192.168.1.20:8001');
  assert.equal(wifiAddress({ networkHost: null, port: 8001 }), null);
  assert.equal(wifiAddress({ port: 8001 }), null);
});

test('access hostAddress hides loopback and LAN hosts and keeps public server origins', () => {
  assert.equal(shownHostAddress(null), null);
  assert.equal(shownHostAddress('http://127.0.0.1:7860'), null);
  assert.equal(shownHostAddress('http://192.168.1.20:7860'), null);
  assert.equal(shownHostAddress('not a url'), null);
  assert.equal(shownHostAddress('https://app.hosted.example'), 'https://app.hosted.example');
});

test('access Tailscale view separates enabled-but-not-ready from ready with url', () => {
  assert.deepEqual(tailscaleView(undefined), { enabled: false, ready: false, url: null });
  assert.deepEqual(
    tailscaleView({ status: 'off', enabled: true, url: null }),
    { enabled: true, ready: false, url: null },
  );
  assert.deepEqual(
    tailscaleView({ status: 'ready', enabled: true, url: 'http://phone-1:8001' }),
    { enabled: true, ready: true, url: 'http://phone-1:8001' },
  );
});

test('access public links resolves opening, error, temporary, fixed, and hidden fixed states', () => {
  const opening = resolvePublicLinks({ ...BASE_TUNNEL, mode: 'quick', status: 'starting' });
  assert.equal(opening.wanted, true);
  assert.equal(opening.opening, true);
  assert.equal(opening.tempUrl, null);
  assert.equal(opening.error, null);

  const failed = resolvePublicLinks({ ...BASE_TUNNEL, mode: 'quick', status: 'error', error: 'timeout' });
  assert.equal(failed.opening, false);
  assert.equal(failed.error, 'timeout');

  const withFixed = resolvePublicLinks({
    ...BASE_TUNNEL,
    mode: 'quick',
    status: 'running',
    url: 'https://temp.example',
    proxyUrl: 'https://fixed.example',
    linkPreference: { preferred: 'fixed', showFixed: true, chosen: true },
  });
  assert.equal(withFixed.tempUrl, 'https://temp.example');
  assert.equal(withFixed.fixedUrl, 'https://fixed.example');
  assert.equal(withFixed.fixedPreferred, true);
  assert.equal(withFixed.hiddenFixedUrl, null);

  const hiddenFixed = resolvePublicLinks({
    ...BASE_TUNNEL,
    mode: 'quick',
    status: 'running',
    url: 'https://temp.example',
    proxyUrl: 'https://fixed.example',
    linkPreference: { preferred: 'tunnel', showFixed: false, chosen: true },
  });
  assert.equal(hiddenFixed.fixedUrl, null);
  assert.equal(hiddenFixed.hiddenFixedUrl, 'https://fixed.example');
});

test('settings saver visibility only triggers when enabled or reasoned', () => {
  assert.equal(shouldShowSaver(null), false);
  assert.equal(shouldShowSaver(BASE_SAVER), false);
  assert.equal(shouldShowSaver({ ...BASE_SAVER, enabled: true }), true);
  assert.equal(shouldShowSaver({ ...BASE_SAVER, reason: 'inMemory' }), true);
  assert.equal(shouldShowSaver({ ...BASE_SAVER, reason: 'lowDisk' }), true);

  assert.equal(saverReasonKey({ ...BASE_SAVER, source: 'environment' }), 'machineview.saverFromEnv');
  assert.equal(saverReasonKey({ ...BASE_SAVER, reason: 'inMemory' }), 'machineview.saverInMemory');
  assert.equal(saverReasonKey({ ...BASE_SAVER, reason: 'lowDisk' }), 'machineview.saverLowDisk');
  assert.equal(saverReasonKey(BASE_SAVER), null);
});

test('settings keep-online visibility requires a non-local server address', () => {
  assert.equal(shouldShowKeepOnline(null), false);
  assert.equal(shouldShowKeepOnline(BASE_ONLINE), false);
  assert.equal(shouldShowKeepOnline({ ...BASE_ONLINE, address: 'http://127.0.0.1:7860', source: 'local' }), false);
  assert.equal(shouldShowKeepOnline({ ...BASE_ONLINE, hostAddress: 'http://192.168.1.10:7860' }), false);
  assert.equal(shouldShowKeepOnline({ ...BASE_ONLINE, hostAddress: 'https://stm.hosted.example' }), true);
  assert.equal(shouldShowKeepOnline({ ...BASE_ONLINE, address: 'https://stm.hosted.example', source: 'seen' }), true);
});

test('settings Cloudflare disconnect appears only when connected for fixed links', () => {
  assert.equal(shouldShowCloudflareDisconnect(null, { proxyUrl: 'https://fixed.example' }, BASE_TUNNEL), false);
  assert.equal(shouldShowCloudflareDisconnect(BASE_R2, BASE_TUNNEL, BASE_TUNNEL), false);
  const forLinks: R2Config = {
    ...BASE_R2,
    mode: 'google',
    cloudflare: { ...BASE_R2.cloudflare!, state: 'connected' },
  };
  assert.equal(shouldShowCloudflareDisconnect(forLinks, BASE_TUNNEL, BASE_TUNNEL), true);
  const forBackups: R2Config = {
    ...BASE_R2,
    mode: 'cloudflare',
    configured: true,
    cloudflare: { ...BASE_R2.cloudflare!, state: 'connected' },
  };
  assert.equal(shouldShowCloudflareDisconnect(forBackups, BASE_TUNNEL, BASE_TUNNEL), false);
  assert.equal(
    shouldShowCloudflareDisconnect(BASE_R2, { proxyUrl: 'https://fixed.example' }, BASE_TUNNEL),
    true,
  );
});

test('settings notification mode, password-required detection, and helpers', () => {
  assert.equal(replyNotificationMode(true, 'app'), 'android');
  assert.equal(replyNotificationMode(false, 'app'), 'hidden');
  assert.equal(replyNotificationMode(false, 'unsupported'), 'hidden');
  assert.equal(replyNotificationMode(false, 'needs-https'), 'hidden');
  assert.equal(replyNotificationMode(false, 'needs-home-screen'), 'hidden');
  assert.equal(replyNotificationMode(false, 'blocked'), 'blocked');
  assert.equal(replyNotificationMode(false, 'ready'), 'push');

  assert.equal(isPasswordRequiredError(new Refusal('Need password', 'password_required', 409, null)), true);
  assert.equal(isPasswordRequiredError(new Refusal('Need password', 'manager_password_required', 409, null)), true);
  assert.equal(isPasswordRequiredError(new Refusal('Other', 'other', 409, null)), false);
  assert.equal(isPasswordRequiredError(new Refusal('Need password', 'password_required', 500, null)), false);

  assert.equal(proxyProblemKey('scheme'), 'settingsview.proxyBadScheme');
  assert.equal(proxyProblemKey('port'), 'settingsview.proxyBadPort');
  assert.equal(proxyProblemKey('host'), 'settingsview.proxyBadHost');
  assert.equal(configFileName('/data/profile/config.yml'), 'config.yml');
  assert.equal(configFileName('C:\\stm\\config.yaml'), 'config.yaml');
  assert.equal(configFileName(null), 'config.yaml');
  assert.equal(activeVersionLabel(undefined, null, null), '');
});

test('logs tab filtering, source mapping, time formatting, copy output, and scroll check', () => {
  assert.equal(logSourceForTab('all'), 'all');
  assert.equal(logSourceForTab('error'), 'all');
  assert.equal(logSourceForTab('sillytavern'), 'sillytavern');
  assert.equal(logSourceForTab('stm'), 'all');

  const entries: LogEntry[] = [
    { id: 1, timestamp: '2026-12-30T07:05:00.000Z', source: 'manager', level: 'info', message: '[manager] Started' },
    { id: 2, timestamp: '2026-12-30T07:06:00.000Z', source: 'sillytavern', level: 'info', message: 'Ready' },
    { id: 3, timestamp: '2026-12-30T07:07:00.000Z', source: 'backup', level: 'error', message: '[backup] Failed', code: 'backup.failed' },
  ];

  assert.deepEqual(filterLogEntries(entries, 'all').map((e) => e.id), [1, 2, 3]);
  assert.deepEqual(filterLogEntries(entries, 'error').map((e) => e.id), [3]);
  assert.deepEqual(filterLogEntries(entries, 'sillytavern').map((e) => e.id), [2]);
  assert.deepEqual(filterLogEntries(entries, 'stm').map((e) => e.id), [1, 3]);

  assert.match(formatLogTime('2026-12-30T07:05:00.000Z'), /^\d{2}:\d{2}:\d{2}$/u);
  assert.equal(formatLogTime('invalid-date'), '');

  const copied = formatLogsForCopy(entries, { backup: { failed: 'Sao lưu hỏng' } });
  const lines = copied.split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[0]?.endsWith('Started'));
  assert.ok(lines[1]?.endsWith('Ready'));
  assert.ok(lines[2]?.endsWith('Sao lưu hỏng'));

  assert.equal(isNearBottom(500, 400, 920), true);
  assert.equal(isNearBottom(400, 400, 920), false);
});
