import assert from 'node:assert/strict';
import test from 'node:test';
import type { DevicesStatus, R2Config, TunnelState } from '../../../packages/contracts/src/index.js';
import {
  activeQrWays,
  isLocalTavernLink,
  mergeDevicesStatus,
  normalizeCustomDomain,
  pickQrWay,
  readHideDirectLink,
  readSavedCustomDomain,
  resolvePublicLinks,
  saveCustomDomain,
  saveHideDirectLink,
  shownHostAddress,
  storeDisplayName,
  tailscaleView,
  visiblePublicLinks,
  wifiAddress,
} from '../src/app/access-model.js';
import { translator } from '../src/i18n.js';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

const baseTunnel: TunnelState = {
  mode: 'off',
  status: 'stopped',
  url: null,
  startedAt: null,
  error: null,
};

test('wifiAddress builds the LAN gateway URL only when networkHost is present', () => {
  assert.equal(wifiAddress({ networkHost: '192.168.1.20', port: 8001 }), 'http://192.168.1.20:8001');
  assert.equal(wifiAddress({ networkHost: null, port: 8001 }), null);
  assert.equal(wifiAddress({ port: 8001 }), null);
});

test('shownHostAddress hides loopback, LAN, and malformed addresses', () => {
  assert.equal(shownHostAddress(null), null);
  assert.equal(shownHostAddress('http://127.0.0.1:7860'), null);
  assert.equal(shownHostAddress('http://192.168.1.20:7860'), null);
  assert.equal(shownHostAddress('not a url'), null);
  assert.equal(shownHostAddress('https://app.hosted.example'), 'https://app.hosted.example');
});

test('tailscaleView normalizes optional Tailscale state', () => {
  assert.deepEqual(tailscaleView(undefined), { enabled: false, ready: false, url: null });
  assert.deepEqual(tailscaleView({ enabled: true, status: 'off', url: null }), { enabled: true, ready: false, url: null });
  assert.deepEqual(
    tailscaleView({ enabled: true, status: 'ready', url: 'http://100.64.12.5:8001' }),
    { enabled: true, ready: true, url: 'http://100.64.12.5:8001' },
  );
});

test('resolvePublicLinks handles quick, worker fixed, hidden fixed, pending, named, and error states', () => {
  const opening = resolvePublicLinks({ ...baseTunnel, mode: 'quick', status: 'starting' });
  assert.equal(opening.wanted, true);
  assert.equal(opening.opening, true);
  assert.equal(opening.error, null);

  const both = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'running',
    url: 'https://quick.trycloudflare.com',
    proxyUrl: 'https://st.acme.workers.dev',
    linkPreference: { preferred: 'fixed', showFixed: true, chosen: true },
  });
  assert.equal(both.tempUrl, 'https://quick.trycloudflare.com');
  assert.equal(both.fixedUrl, 'https://st.acme.workers.dev');
  assert.equal(both.hiddenFixedUrl, null);
  assert.equal(both.fixedPreferred, true);
  assert.equal(both.opening, false);

  const hidden = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'running',
    url: 'https://quick.trycloudflare.com',
    proxyUrl: 'https://st.acme.workers.dev',
    linkPreference: { preferred: 'tunnel', showFixed: false, chosen: true },
  });
  assert.equal(hidden.fixedUrl, null);
  assert.equal(hidden.hiddenFixedUrl, 'https://st.acme.workers.dev');

  const namedStarting = resolvePublicLinks({ ...baseTunnel, mode: 'named', status: 'starting' });
  assert.equal(namedStarting.opening, true);
  assert.equal(namedStarting.running, false);

  const namedRunning = resolvePublicLinks({ ...baseTunnel, mode: 'named', status: 'running' });
  assert.equal(namedRunning.opening, false);
  assert.equal(namedRunning.running, true);

  const failed = resolvePublicLinks({ ...baseTunnel, mode: 'quick', status: 'error', error: 'cloudflared failed' });
  assert.equal(failed.opening, false);
  assert.equal(failed.error, 'cloudflared failed');

  // Links that are still starting, redeploying, or errored must not be offered as live.
  const startingWithStaleWorker = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'starting',
    url: null,
    proxyUrl: 'https://st.acme.workers.dev',
    proxyPending: false,
  });
  assert.equal(startingWithStaleWorker.opening, true);
  assert.equal(startingWithStaleWorker.tempUrl, null);
  assert.equal(startingWithStaleWorker.fixedUrl, null);

  const redeployingWorker = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'running',
    url: 'https://quick.trycloudflare.com',
    proxyUrl: 'https://st.acme.workers.dev',
    proxyPending: true,
    linkPreference: { preferred: 'tunnel', showFixed: true, chosen: false },
  });
  assert.equal(redeployingWorker.tempUrl, 'https://quick.trycloudflare.com');
  assert.equal(redeployingWorker.fixedPending, true);
  assert.equal(redeployingWorker.fixedUrl, null);

  const erroredWithStale = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'error',
    url: 'https://stale.trycloudflare.com',
    proxyUrl: 'https://st.acme.workers.dev',
    error: 'tunnel stopped',
  });
  assert.equal(erroredWithStale.tempUrl, null);
  assert.equal(erroredWithStale.fixedUrl, null);
});

test('visiblePublicLinks allows hiding either link when both exist, but never hides the only link', () => {
  const both = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'running',
    url: 'https://quick.trycloudflare.com',
    proxyUrl: 'https://st.acme.workers.dev',
    linkPreference: { preferred: 'tunnel', showFixed: true, chosen: true },
  });
  const shownBoth = visiblePublicLinks(both, false);
  assert.equal(shownBoth.showDirect, true);
  assert.equal(shownBoth.showFixed, true);
  assert.equal(shownBoth.canHideDirect, true);
  assert.equal(shownBoth.canHideFixed, true);
  assert.equal(shownBoth.primaryUrl, 'https://quick.trycloudflare.com');

  const hidDirect = visiblePublicLinks(both, true);
  assert.equal(hidDirect.showDirect, false);
  assert.equal(hidDirect.showFixed, true);
  assert.equal(hidDirect.primaryUrl, 'https://st.acme.workers.dev');
  assert.equal(hidDirect.preferred, 'fixed');

  // If fixed is not shown, hideDirect cannot hide the only remaining direct link.
  const onlyDirect = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'running',
    url: 'https://quick.trycloudflare.com',
  });
  const cannotHideOnly = visiblePublicLinks(onlyDirect, true);
  assert.equal(cannotHideOnly.showDirect, true);
  assert.equal(cannotHideOnly.canHideDirect, false);
  assert.equal(cannotHideOnly.primaryUrl, 'https://quick.trycloudflare.com');
});

test('activeQrWays and pickQrWay order active ways and preserve selection while active', () => {
  const pub = resolvePublicLinks({
    ...baseTunnel,
    mode: 'quick',
    status: 'running',
    url: 'https://quick.trycloudflare.com',
  });
  const ways = activeQrWays({
    lan: true,
    lanUrl: 'http://192.168.1.20:8001',
    tailscale: { enabled: true, ready: true, url: 'http://100.64.12.5:8001' },
    pub,
    publicPrimaryUrl: 'https://quick.trycloudflare.com',
    customDomain: '',
  });
  assert.deepEqual(ways.map((w) => w.id), ['wifi', 'tailscale', 'tunnel']);
  assert.equal(pickQrWay(ways, 'tailscale')?.url, 'http://100.64.12.5:8001');
  assert.equal(pickQrWay(ways, null)?.id, 'wifi');

  // If the selected way turns off, pickQrWay falls back to the first active way.
  const fewer = ways.filter((w) => w.id !== 'tailscale');
  assert.equal(pickQrWay(fewer, 'tailscale')?.id, 'wifi');
  assert.equal(pickQrWay([], 'wifi'), null);

  // Named Tunnel with a saved custom domain is also offered as an Online QR way.
  const named = resolvePublicLinks({ ...baseTunnel, mode: 'named', status: 'running' });
  const namedWays = activeQrWays({
    lan: false,
    lanUrl: null,
    tailscale: { enabled: false, ready: false, url: null },
    pub: named,
    publicPrimaryUrl: null,
    customDomain: 'st.hosted.example',
  });
  assert.deepEqual(namedWays.map((w) => w.url), ['https://st.hosted.example']);

  // Opening or errored links are excluded from QR ways until live.
  assert.deepEqual(
    activeQrWays({
      lan: true,
      lanUrl: 'http://192.168.1.20:8001',
      lanError: 'bind failed',
      tailscale: { enabled: false, ready: false, url: null },
      pub: named,
      publicPrimaryUrl: null,
      customDomain: 'st.hosted.example',
      opening: true,
    }),
    [],
  );
});

test('isLocalTavernLink matches only loopback SillyTavern and gateway URLs', () => {
  assert.equal(isLocalTavernLink('http://127.0.0.1:8002/', 8002, 8001), true);
  assert.equal(isLocalTavernLink('http://localhost:8001', 8002, 8001), true);
  assert.equal(isLocalTavernLink('http://127.0.0.1:7860', 8002, 8001), false);
  assert.equal(isLocalTavernLink('http://192.168.1.20:8001', 8002, 8001), false);
  assert.equal(isLocalTavernLink('https://quick.trycloudflare.com', 8002, 8001), false);
  assert.equal(isLocalTavernLink('https://st.hosted.example', 8002, 8001), false);
  assert.equal(isLocalTavernLink('not-a-url', 8002, 8001), false);
});

test('normalizeCustomDomain and storage helpers validate and persist custom domains', () => {
  assert.deepEqual(normalizeCustomDomain(''), { ok: true, domain: '' });
  assert.deepEqual(normalizeCustomDomain('https://ST.Hosted.Example/chat'), { ok: true, domain: 'st.hosted.example' });
  assert.deepEqual(normalizeCustomDomain('not a domain'), { ok: false });
  assert.deepEqual(normalizeCustomDomain('localhost'), { ok: false });

  const storage = memoryStorage();
  saveCustomDomain('st.hosted.example', storage);
  assert.equal(readSavedCustomDomain(storage), 'st.hosted.example');
  saveCustomDomain('', storage);
  assert.equal(readSavedCustomDomain(storage), '');

  assert.equal(readHideDirectLink(storage), false);
  saveHideDirectLink(true, storage);
  assert.equal(readHideDirectLink(storage), true);
  saveHideDirectLink(false, storage);
  assert.equal(readHideDirectLink(storage), false);
});

test('mergeDevicesStatus keeps the fresher check and storeDisplayName formats cloud mode', () => {
  const older: DevicesStatus = {
    thisDevice: { id: 'a', label: 'laptop' },
    others: [],
    ahead: null,
    checkedAt: '2026-01-01T10:00:00.000Z',
  };
  const newer: DevicesStatus = {
    thisDevice: { id: 'a', label: 'laptop' },
    others: [],
    ahead: null,
    checkedAt: '2026-01-01T10:05:00.000Z',
  };
  assert.equal(mergeDevicesStatus(older, newer), newer);
  assert.equal(mergeDevicesStatus(newer, older), newer);
  assert.equal(mergeDevicesStatus(null, null), null);

  const t = translator('en');
  assert.equal(storeDisplayName(null, t), null);
  assert.equal(storeDisplayName({ mode: 'google', configured: true, enabled: true } as R2Config, t), 'Google Drive');
  assert.equal(storeDisplayName({ mode: 'cloudflare', configured: true, enabled: true } as R2Config, t), 'Cloudflare R2');
  assert.equal(storeDisplayName({ mode: 'keys', configured: true, enabled: true } as R2Config, t), 'S3 storage');
  assert.equal(storeDisplayName({ mode: 'google', configured: true, enabled: false } as R2Config, t), null);
});
