import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConsoleStatus } from '../../../packages/contracts/src/index.js';
import { translator } from '../src/i18n.js';
import { bestOpenUrl, canEmbedInFrame, gatewayEmbedUrl, openSillyTavern } from '../src/app/chat-open.js';
import { Refusal, type Manager } from '../src/app/manager.js';

const vi = translator('vi');

function makeStatus(overrides: Partial<ConsoleStatus> = {}): ConsoleStatus {
  return {
    process: {
      status: 'running',
      installationId: 'inst-1',
      profileId: 'prof-1',
      pid: 42,
      startedAt: '2026-12-30T10:00:00.000Z',
      error: null,
    },
    tunnel: { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null },
    managerTunnel: { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null },
    security: {
      status: 'running',
      host: '127.0.0.1',
      port: 8001,
      lan: false,
      networkHost: '192.168.1.20',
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

test('canEmbedInFrame allows local http only and rejects https mixed content, remote hosts, and outer frames', () => {
  assert.equal(canEmbedInFrame({ hostname: '127.0.0.1', protocol: 'http:' }, false), true);
  assert.equal(canEmbedInFrame({ hostname: 'localhost', protocol: 'http:' }, false), true);
  // Mixed content: https console cannot embed http gateway.
  assert.equal(canEmbedInFrame({ hostname: '127.0.0.1', protocol: 'https:' }, false), false);
  // Remote device or public domain cannot share gateway cookie in frame.
  assert.equal(canEmbedInFrame({ hostname: '192.168.1.20', protocol: 'http:' }, false), false);
  assert.equal(canEmbedInFrame({ hostname: 'stm.hosted.example', protocol: 'https:' }, false), false);
  // Nested inside another site's frame: third-party cookie partitioned.
  assert.equal(canEmbedInFrame({ hostname: '127.0.0.1', protocol: 'http:' }, true), false);
});

test('bestOpenUrl appends /__stm/window and prefers tunnel, tailscale, lan, then local gateway', () => {
  const localOnly = makeStatus();
  assert.equal(bestOpenUrl(localOnly, { hostname: '127.0.0.1' }), 'http://127.0.0.1:8001/__stm/window');
  assert.equal(bestOpenUrl(localOnly, { hostname: 'stm.hosted.example' }), null);

  const withLan = makeStatus({ security: { ...localOnly.security, lan: true } });
  assert.equal(bestOpenUrl(withLan, { hostname: '192.168.1.50' }), 'http://192.168.1.20:8001/__stm/window');

  const withTailscale = makeStatus({
    security: {
      ...localOnly.security,
      lan: true,
      tailscale: { status: 'ready', enabled: true, url: 'http://phone-ts:8001' },
    },
  });
  assert.equal(bestOpenUrl(withTailscale, { hostname: '192.168.1.50' }), 'http://phone-ts:8001/__stm/window');

  const withTunnel = makeStatus({
    security: withTailscale.security,
    tunnel: { mode: 'quick', status: 'running', url: 'https://demo.example', startedAt: null, error: null },
  });
  assert.equal(bestOpenUrl(withTunnel, { hostname: 'stm.hosted.example' }), 'https://demo.example/__stm/window');
});

test('gatewayEmbedUrl targets /__stm/window for ipv4, localhost, and ipv6 hosts', () => {
  assert.equal(gatewayEmbedUrl('127.0.0.1', 8001), 'http://127.0.0.1:8001/__stm/window');
  assert.equal(gatewayEmbedUrl('::1', 8001), 'http://[::1]:8001/__stm/window');
});

test('openSillyTavern uses embed-session and openInApp inside the Android app, and navigates to chat elsewhere', async () => {
  const calls: string[] = [];
  const openedInApp: string[] = [];
  const call: Manager['call'] = async (method, path) => {
    calls.push(`${method} ${path}`);
    return {} as never;
  };

  // Android app with running SillyTavern -> embed-session + openInApp, does not navigate to #chat.
  const appPlaces: string[] = [];
  const appSaid: string[] = [];
  const openedOverThePanel = await openSillyTavern({
    status: makeStatus(),
    call,
    go: (place) => appPlaces.push(place),
    say: (text) => appSaid.push(text),
    t: vi,
    locale: 'vi',
    location: { hostname: '127.0.0.1', protocol: 'http:' },
    hasApp: () => true,
    openApp: (url) => { openedInApp.push(url); return true; },
  });
  assert.deepEqual(calls, ['POST /api/v1/access/embed-session']);
  assert.deepEqual(openedInApp, ['http://127.0.0.1:8001/__stm/window?lang=vi']);
  assert.deepEqual(appPlaces, []);
  assert.equal(openedOverThePanel, true, 'the welcome screen leaves for Home behind it');
  assert.deepEqual(appSaid, []);

  // Android app when embed-session fails -> reports error via say and does not open.
  const failPlaces: string[] = [];
  const failSaid: string[] = [];
  const failingCall: Manager['call'] = async () => {
    throw new Refusal('Gateway failed', 'gateway_error', 500, null);
  };
  const openedAfterFailure = await openSillyTavern({
    status: makeStatus(),
    call: failingCall,
    go: (place) => failPlaces.push(place),
    say: (text) => failSaid.push(text),
    t: vi,
    locale: 'vi',
    location: { hostname: '127.0.0.1', protocol: 'http:' },
    hasApp: () => true,
    openApp: (url) => { openedInApp.push(url); return true; },
  });
  assert.deepEqual(failSaid, ['Gateway failed']);
  assert.deepEqual(failPlaces, []);
  assert.equal(openedAfterFailure, false);

  // Regular browser -> navigates straight to ChatScreen.
  const browserPlaces: string[] = [];
  const browserSaid: string[] = [];
  await openSillyTavern({
    status: makeStatus(),
    call,
    go: (place) => browserPlaces.push(place),
    say: (text) => browserSaid.push(text),
    t: vi,
    locale: 'vi',
    location: { hostname: '127.0.0.1', protocol: 'http:' },
    hasApp: () => false,
    inFrame: () => false,
    openApp: () => false,
  });
  assert.deepEqual(browserPlaces, ['chat']);
  assert.deepEqual(browserSaid, []);
});
