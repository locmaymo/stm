import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccessGatewayState, ConsoleStatus, LogLine } from '../../../packages/contracts/src/index.js';
import { findTailscaleAddress, getPlatformPaths, isCgnatIpv4, isTailscaleIpv6, type NetworkInterfaceMap } from '../../../packages/platform/src/index.js';
import { AccessGateway, ACCESS_COOKIE_NAME } from '../src/gateway.js';
import { hashPassword } from '../src/password.js';
import { startManagerServer, type ManagerServer } from '../src/server.js';
import { StateStore } from '../src/state.js';

function serverUrl(manager: ManagerServer): string {
  const address = manager.server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

function cookieFrom(response: Response): string {
  const header = response.headers.get('set-cookie');
  assert.ok(header);
  const match = /stm_session=[^;]+/u.exec(header);
  assert.ok(match);
  return match[0];
}

async function signIn(base: string, password = 'correct horse battery staple'): Promise<{ cookie: string; csrfToken: string }> {
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { session: { csrfToken: string } };
  return { cookie: cookieFrom(response), csrfToken: body.session.csrfToken };
}

async function startUpstream(handler?: (request: IncomingMessage, response: ServerResponse) => void): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    if (handler) { handler(request, response); return; }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('ok-from-sillytavern');
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    port: address.port,
    close: async () => { await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }); },
  };
}

async function signInGateway(base: string, pin: string): Promise<string> {
  const formRes = await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } });
  const html = await formRes.text();
  const token = /name="token" value="([^"]+)"/u.exec(html)?.[1];
  const loginCookie = (formRes.headers.getSetCookie?.() ?? []).find((value) => value.startsWith('stm_login='))?.split(';', 1)[0];
  assert.ok(token && loginCookie);
  const response = await fetch(`${base}/__stm/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: loginCookie },
    body: new URLSearchParams({ password: pin, token }).toString(),
  });
  assert.equal(response.status, 303);
  const cookie = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith(`${ACCESS_COOKIE_NAME}=`));
  assert.ok(cookie);
  return cookie.split(';', 1)[0]!;
}

test('Tailscale detection matches fd7a:115c:a1e0::/48 + 100.64.0.0/10 on the same interface and ignores cellular CGNAT', () => {
  assert.equal(isCgnatIpv4('100.63.255.255'), false);
  assert.equal(isCgnatIpv4('100.64.0.1'), true);
  assert.equal(isCgnatIpv4('100.127.255.254'), true);
  assert.equal(isCgnatIpv4('100.128.0.1'), false);
  assert.equal(isCgnatIpv4('192.168.1.1'), false);

  assert.equal(isTailscaleIpv6('fd7a:115c:a1e0::1'), true);
  assert.equal(isTailscaleIpv6('FD7A:115C:A1E0:ab12::3%utun4'), true);
  assert.equal(isTailscaleIpv6('fd7a:115c:a1e1::1'), false);
  assert.equal(isTailscaleIpv6('fe80::1'), false);

  // Tailscale works regardless of interface name (Windows/macOS/Linux).
  assert.equal(findTailscaleAddress({
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.20' }],
    'Ethernet 3': [
      { family: 'IPv6', internal: false, address: 'fd7a:115c:a1e0::abcd:1234' },
      { family: 'IPv4', internal: false, address: '100.88.12.34' },
    ],
  }), '100.88.12.34');

  // Cellular CGNAT using 100.64.0.0/10 must NEVER be misidentified as Tailscale.
  assert.equal(findTailscaleAddress({
    rmnet_data0: [
      { family: 'IPv4', internal: false, address: '100.64.55.10' },
      { family: 'IPv6', internal: false, address: '2001:db8::55' },
    ],
    wwan0: [{ family: 'IPv4', internal: false, address: '100.100.20.30' }],
  }), null);

  // Even if another interface has a Tailscale IPv6, a cellular 100.64 IPv4 on a
  // different interface must NOT be paired with it.
  assert.equal(findTailscaleAddress({
    rmnet_data0: [{ family: 'IPv4', internal: false, address: '100.64.55.10' }],
    other0: [{ family: 'IPv6', internal: false, address: 'fd7a:115c:a1e0::1' }],
  }), null);

  // Outside Android, interface name alone is not enough when IPv6 is missing.
  assert.equal(findTailscaleAddress({
    tailscale0: [{ family: 'IPv4', internal: false, address: '100.88.12.34' }],
    tun0: [{ family: 'IPv4', internal: false, address: '100.88.12.35' }],
  }), null);

  // Android fallback when IPv6 cannot be read: accept only tun*/tailscale*.
  assert.equal(findTailscaleAddress({
    rmnet_data0: [{ family: 'IPv4', internal: false, address: '100.64.55.10' }],
    tun0: [{ family: 'IPv4', internal: false, address: '100.88.12.35' }],
  }, { android: true }), '100.88.12.35');

  assert.equal(findTailscaleAddress({
    tailscale0: [{ family: 'IPv4', internal: false, address: '100.90.1.2' }],
  }, { android: true }), '100.90.1.2');

  // On Android, cellular CGNAT is still ignored, and a non-Tailscale VPN tun0
  // that exposes a non-Tailscale IPv6 is also ignored.
  assert.equal(findTailscaleAddress({
    rmnet_data0: [{ family: 'IPv4', internal: false, address: '100.64.55.10' }],
    tun0: [
      { family: 'IPv4', internal: false, address: '100.88.12.35' },
      { family: 'IPv6', internal: false, address: '2001:db8::1' },
    ],
  }, { android: true }), null);
});

test('AccessGateway opens a secondary listener on the Tailscale host without disturbing the primary listener', async (t) => {
  let releaseStream: (() => void) | null = null;
  const upstream = await startUpstream((request, response) => {
    if (request.url === '/stream') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      response.write('data: start\n\n');
      releaseStream = () => { response.write('data: end\n\n'); response.end(); };
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('ok-from-sillytavern');
  });
  const logs: LogLine[] = [];
  const gateway = new AccessGateway({ port: 0, targetPort: upstream.port, logger: (line) => { logs.push(line); } });
  gateway.setPassword(hashPassword('417203'), true);
  const started = await gateway.start(false);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  assert.equal(started.host, '127.0.0.1');
  const port = started.port;
  const primaryBase = `http://127.0.0.1:${port}`;
  const secondaryBase = `http://127.0.0.2:${port}`;

  // Start an active streaming connection on the primary listener before toggling Tailscale.
  const primaryCookie = await signInGateway(primaryBase, '417203');
  const streamRes = await fetch(`${primaryBase}/stream`, { headers: { cookie: primaryCookie } });
  assert.equal(streamRes.status, 200);
  const reader = (streamRes.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  assert.equal(decoder.decode((await reader.read()).value), 'data: start\n\n');

  // Enable Tailscale on 127.0.0.2 while LAN stays off (primary stays 127.0.0.1, NOT 0.0.0.0).
  await gateway.setTailscale(true, '127.0.0.2');
  assert.equal(gateway.getState().host, '127.0.0.1');
  assert.equal(gateway.getState().lan, false);
  assert.equal(gateway.getSecondaryHost(), '127.0.0.2');

  // Real HTTP over the secondary listener works (sign-in + proxy to upstream).
  const secondaryCookie = await signInGateway(secondaryBase, '417203');
  const secondaryPage = await fetch(`${secondaryBase}/`, { headers: { cookie: secondaryCookie } });
  assert.equal(secondaryPage.status, 200);
  assert.equal(await secondaryPage.text(), 'ok-from-sillytavern');

  // Rebind secondary to a different address (127.0.0.3) and then turn it off.
  await gateway.setTailscaleHost('127.0.0.3');
  assert.equal(gateway.getSecondaryHost(), '127.0.0.3');
  await assert.rejects(() => fetch(`${secondaryBase}/`));
  const movedPage = await fetch(`http://127.0.0.3:${port}/`, { headers: { cookie: secondaryCookie } });
  assert.equal(movedPage.status, 200);

  await gateway.setTailscale(false);
  assert.equal(gateway.getSecondaryHost(), null);
  await assert.rejects(() => fetch(`http://127.0.0.3:${port}/`));

  // The streaming connection opened on 127.0.0.1 BEFORE all secondary transitions is STILL alive!
  releaseStream!();
  assert.equal(decoder.decode((await reader.read()).value), 'data: end\n\n');
  await reader.cancel();

  // When LAN is on, 0.0.0.0 covers Tailscale so no secondary is opened; turning
  // LAN off again restores the secondary automatically.
  await gateway.setTailscale(true, '127.0.0.2');
  assert.equal(gateway.getSecondaryHost(), '127.0.0.2');
  const lanOn = await gateway.setLan(true);
  assert.equal(lanOn.host, '0.0.0.0');
  assert.equal(gateway.getSecondaryHost(), null);
  const lanOff = await gateway.setLan(false);
  assert.equal(lanOff.host, '127.0.0.1');
  assert.equal(gateway.getSecondaryHost(), '127.0.0.2');
  assert.ok(logs.some((line) => typeof line === 'object' && line.code === 'gateway.startedTailscale'));
});

test('AccessGateway logs and keeps primary alive when the secondary Tailscale listener cannot bind', async (t) => {
  const upstream = await startUpstream();
  const logs: LogLine[] = [];
  const gateway = new AccessGateway({ port: 0, targetPort: upstream.port, logger: (line) => { logs.push(line); } });
  gateway.setPassword(hashPassword('417203'), true);
  const started = await gateway.start(false);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  // Hold 127.0.0.2:<port> with another server so the secondary listener fails with EADDRINUSE.
  const blocker = createServer();
  await new Promise<void>((resolve) => { blocker.listen(started.port, '127.0.0.2', resolve); });
  t.after(async () => { await new Promise<void>((resolve) => { blocker.close(() => resolve()); }); });

  await gateway.setTailscale(true, '127.0.0.2');
  assert.equal(gateway.getState().status, 'running');
  assert.equal(gateway.getState().host, '127.0.0.1');
  assert.equal(gateway.getSecondaryHost(), null);
  assert.ok(logs.some((line) => typeof line === 'object' && line.code === 'gateway.tailscaleFailed'));

  // Primary still serves traffic normally.
  const primaryBase = `http://127.0.0.1:${started.port}`;
  const cookie = await signInGateway(primaryBase, '417203');
  const res = await fetch(`${primaryBase}/`, { headers: { cookie } });
  assert.equal(res.status, 200);
});

test('PUT /api/v1/access/tailscale enforces auth/CSRF/origin/PIN, persists across restarts, follows live changes, and clears on reset', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-tailscale-server-'));
  let fakeInterfaces: NetworkInterfaceMap = {
    eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.25' }],
    rmnet0: [{ family: 'IPv4', internal: false, address: '100.64.99.99' }],
  };

  const boot = async (): Promise<ManagerServer> => {
    const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
    return startManagerServer({
      host: '127.0.0.1',
      port: 0,
      paths,
      store: new StateStore({ paths }),
      env: { STM_ADMIN_PASSWORD: 'correct horse battery staple' },
      secureCookies: false,
      accessPort: 0,
      networkInterfaces: () => fakeInterfaces,
      tailscaleRefreshMs: 50,
      logger: () => undefined,
    });
  };

  const first = await boot();
  let firstClosed = false;
  t.after(async () => { if (!firstClosed) await first.close(); });
  const base = serverUrl(first);
  const auth = await signIn(base);
  const headers = { cookie: auth.cookie, 'x-csrf-token': auth.csrfToken, 'content-type': 'application/json' };

  // Auth, CSRF, origin, and input validation checks match /access/network.
  assert.equal((await fetch(`${base}/api/v1/access/tailscale`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"enabled":true}' })).status, 401);
  assert.equal((await fetch(`${base}/api/v1/access/tailscale`, { method: 'PUT', headers: { cookie: auth.cookie, 'content-type': 'application/json' }, body: '{"enabled":true}' })).status, 403);
  assert.equal((await fetch(`${base}/api/v1/access/tailscale`, { method: 'PUT', headers: { ...headers, origin: 'https://evil.example' }, body: '{"enabled":true}' })).status, 403);
  assert.equal((await fetch(`${base}/api/v1/access/tailscale`, { method: 'PUT', headers, body: '{"enabled":"yes"}' })).status, 400);

  // Cellular 100.64/10 is NOT treated as Tailscale.
  const statusBefore = await (await fetch(`${base}/api/v1/status`, { headers: { cookie: auth.cookie } })).json() as ConsoleStatus;
  assert.deepEqual(statusBefore.security.tailscale, { status: 'off', enabled: false, url: null });

  // Enabling Tailscale without a SillyTavern PIN fails with the exact same error code as LAN.
  const noPin = await fetch(`${base}/api/v1/access/tailscale`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true }) });
  assert.equal(noPin.status, 409);
  assert.equal((await noPin.json() as { error: { code: string } }).error.code, 'public_access_password_required');

  // Set PIN and bring Tailscale interface up.
  assert.equal((await fetch(`${base}/api/v1/access/password`, { method: 'POST', headers, body: JSON.stringify({ password: '417203', confirmPassword: '417203' }) })).status, 200);
  fakeInterfaces = {
    eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.25' }],
    tailscale0: [
      { family: 'IPv6', internal: false, address: 'fd7a:115c:a1e0::42' },
      { family: 'IPv4', internal: false, address: '100.88.1.2' },
    ],
  };

  const enabledRes = await fetch(`${base}/api/v1/access/tailscale`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true }) });
  assert.equal(enabledRes.status, 200);
  const enabledState = await enabledRes.json() as AccessGatewayState;
  assert.equal(enabledState.lan, false);
  assert.equal(enabledState.networkHost, '192.168.1.25');
  assert.deepEqual(enabledState.tailscale, {
    status: 'ready',
    enabled: true,
    url: `http://100.88.1.2:${enabledState.port}`,
  });

  // Live IP change is picked up automatically by the lightweight refresh timer.
  fakeInterfaces = {
    eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.25' }],
    tailscale0: [
      { family: 'IPv6', internal: false, address: 'fd7a:115c:a1e0::42' },
      { family: 'IPv4', internal: false, address: '100.88.2.3' },
    ],
  };
  await new Promise((resolve) => setTimeout(resolve, 90));
  const afterChange = await (await fetch(`${base}/api/v1/status`, { headers: { cookie: auth.cookie } })).json() as ConsoleStatus;
  assert.deepEqual(afterChange.security.tailscale, {
    status: 'ready',
    enabled: true,
    url: `http://100.88.2.3:${afterChange.security.port}`,
  });

  // Persisted in manager-state.json and survives restart.
  const stored = JSON.parse(await readFile(join(first.store.paths.state, 'manager-state.json'), 'utf8')) as { accessTailscaleEnabled: boolean };
  assert.equal(stored.accessTailscaleEnabled, true);

  await first.close();
  firstClosed = true;

  const second = await boot();
  t.after(() => second.close());
  const base2 = serverUrl(second);
  const auth2 = await signIn(base2);
  const { security: reloaded } = await (await fetch(`${base2}/api/v1/status`, { headers: { cookie: auth2.cookie } })).json() as { security: AccessGatewayState };
  assert.deepEqual(reloaded.tailscale, {
    status: 'ready',
    enabled: true,
    url: `http://100.88.2.3:${reloaded.port}`,
  });

  // Reset ("Start over") clears accessTailscaleEnabled in both gateway and state.
  const reset = await fetch(`${base2}/api/v1/reset`, {
    method: 'POST',
    headers: { cookie: auth2.cookie, 'x-csrf-token': auth2.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'correct horse battery staple' }),
  });
  assert.equal(reset.status, 200);
  assert.equal(second.gateway.getTailscale().enabled, false);
  assert.equal((await second.store.getPersisted()).accessTailscaleEnabled, false);
});

test('StateStore defaults accessTailscaleEnabled to false when reading an older state file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-old-ts-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  await mkdir(paths.state, { recursive: true });
  await writeFile(join(paths.state, 'manager-state.json'), JSON.stringify({
    schemaVersion: 1,
    managerVersion: '1.3.5',
    installId: '8f2b6d60-0d0f-4a5a-9a9c-6f4a2f1c0b11',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    adminPasswordHash: null,
    setupAcceptedAt: null,
    termsVersion: '2026-01-01',
    telemetryNoticeVersion: '2026-01-01',
    accessLanEnabled: false,
  }), 'utf8');

  const loaded = await new StateStore({ paths }).load();
  assert.equal(loaded.accessTailscaleEnabled, false);
});
