import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import type { SetupStatus, TunnelState } from '../../../packages/contracts/src/index.js';
import type { TunnelManager } from '../../../packages/tunnel/src/index.js';
import { CloudflareConnection, GoogleConnection, R2Manager } from '../../../packages/r2/src/index.js';
import { DEFAULT_SCOPES } from '../../../packages/cloudflare/src/index.js';
import { fakeCloudflare } from '../../../packages/r2/test/cloudflare-fake.js';
import { fakeGoogle } from '../../../packages/r2/test/google-fake.js';
import { AccessGateway, ACCESS_COOKIE_NAME } from '../src/gateway.js';
import { hashPassword } from '../src/password.js';
import { RateLimiter } from '../src/rate-limit.js';
import { CLOUDFLARE_CALLBACK_PATH, GOOGLE_CALLBACK_PATH, startManagerServer, type ManagerServer } from '../src/server.js';
import { StateStore } from '../src/state.js';

interface FakeTunnel {
  getState(): TunnelState;
  start(mode: 'quick' | 'named'): Promise<TunnelState>;
  disable(): Promise<TunnelState>;
  resume(): Promise<TunnelState>;
  close(): Promise<void>;
}

function fakeTunnel(): FakeTunnel {
  let state: TunnelState = { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null };
  return {
    getState: () => state,
    start: async (mode) => { state = { ...state, mode, status: 'running', url: 'https://demo.trycloudflare.com' }; return state; },
    disable: async () => { state = { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null }; return state; },
    resume: async () => state,
    close: async () => undefined,
  };
}

function serverUrl(manager: ManagerServer): string {
  const address = manager.server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

function sessionCookieFrom(response: Response): string | null {
  return /stm_session=[^;]+/u.exec(response.headers.get('set-cookie') ?? '')?.[0] ?? null;
}

async function createAppServer(options: {
  root?: string;
  host?: string;
  env?: NodeJS.ProcessEnv;
  publicOrigin?: string | null;
  tunnel?: FakeTunnel;
  managerTunnel?: FakeTunnel;
  cloudflare?: CloudflareConnection | null;
  google?: GoogleConnection | null;
  r2?: R2Manager;
  logs?: string[];
  printed?: string[];
  prepare?: (paths: ReturnType<typeof getPlatformPaths>) => Promise<void>;
} = {}): Promise<{ manager: ManagerServer; base: string; root: string }> {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'stm-door-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const staticRoot = join(root, 'panel');
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, 'index.html'), '<!doctype html><title>Panel</title>', 'utf8');
  await options.prepare?.(paths);
  const logs = options.logs;
  const manager = await startManagerServer({
    host: options.host ?? '127.0.0.1',
    port: 0,
    paths,
    env: options.env ?? {},
    secureCookies: false,
    accessPort: 0,
    staticRoot,
    logger: (line) => { logs?.push(typeof line === 'string' ? line : `${line.code}: ${line.message}`); },
    printRecoveryCode: (line) => { options.printed?.push(line); },
    ...(options.publicOrigin !== undefined ? { publicOrigin: options.publicOrigin } : {}),
    ...(options.tunnel ? { tunnel: options.tunnel as unknown as TunnelManager } : {}),
    ...(options.managerTunnel ? { managerTunnel: options.managerTunnel as unknown as TunnelManager } : {}),
    ...(options.cloudflare !== undefined ? { cloudflare: options.cloudflare } : {}),
    ...(options.google !== undefined ? { google: options.google } : {}),
    ...(options.r2 ? { r2: options.r2 } : {}),
  });
  return { manager, base: serverUrl(manager), root };
}

test('item 1: STM_APP_TOKEN opens a passwordless app session, blocks forwarding headers, and gates setup/password', async (t) => {
  // Without STM_APP_TOKEN, /api/v1/auth/app returns 404.
  const plain = await createAppServer();
  t.after(() => plain.manager.close());
  assert.equal((await fetch(`${plain.base}/api/v1/auth/app`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'anything' }),
  })).status, 404);

  const managerTunnel = fakeTunnel();
  const { manager, base, root } = await createAppServer({ env: { STM_APP_TOKEN: 'secret-app-token-123' }, managerTunnel });
  t.after(() => manager.close());

  // Setup status advertises app: true.
  const status = await (await fetch(`${base}/api/v1/setup/status`)).json() as SetupStatus;
  assert.equal(status.app, true);

  // Unauthenticated /setup/password is blocked with 403 open_the_app.
  const blockedSetup = await fetch(`${base}/api/v1/setup/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'stranger-password', termsAccepted: true, telemetryAccepted: true }),
  });
  assert.equal(blockedSetup.status, 403);
  assert.equal((await blockedSetup.json() as { error: { code: string } }).error.code, 'open_the_app');

  // Any forwarding header rejects /api/v1/auth/app even with the right token.
  for (const [header, value] of [
    ['cf-connecting-ip', '203.0.113.5'],
    ['x-forwarded-for', '203.0.113.5'],
    ['x-forwarded-host', 'stm.example'],
    ['forwarded', 'for=203.0.113.5'],
  ] as const) {
    const proxied = await fetch(`${base}/api/v1/auth/app`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [header]: value },
      body: JSON.stringify({ token: 'secret-app-token-123' }),
    });
    assert.equal(proxied.status, 403, `forwarding header ${header} must be rejected`);
  }

  // Wrong token returns 401 and counts toward RateLimiter.
  const bad = await fetch(`${base}/api/v1/auth/app`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'wrong-token' }),
  });
  assert.equal(bad.status, 401);

  // Direct loopback with valid token succeeds without any password set.
  const ok = await fetch(`${base}/api/v1/auth/app`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'secret-app-token-123' }),
  });
  assert.equal(ok.status, 200);
  const appCookie = sessionCookieFrom(ok);
  assert.ok(appCookie);
  const appBody = await ok.json() as { ok: boolean; token: string; session: { csrfToken: string; fromApp: boolean } };
  assert.equal(appBody.ok, true);
  assert.ok(appBody.token);
  assert.equal(appBody.session.fromApp, true);

  // /auth/session confirms fromApp: true and managerPassword: false.
  const probed = await (await fetch(`${base}/api/v1/auth/session`, { headers: { cookie: appCookie } })).json() as { session: { fromApp: boolean }; managerPassword: boolean };
  assert.equal(probed.session.fromApp, true);
  assert.equal(probed.managerPassword, false);

  // App session can set and later change STM password without currentPassword.
  const setPw = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: appCookie, 'x-csrf-token': appBody.session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'first-password', confirmPassword: 'first-password' }),
  });
  assert.equal(setPw.status, 200);
  const changePwFromApp = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: appCookie, 'x-csrf-token': appBody.session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'second-password', confirmPassword: 'second-password' }),
  });
  assert.equal(changePwFromApp.status, 200);

  // Regular password session has fromApp: false, requires currentPassword to change, and cannot remove password.
  const regularLogin = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'second-password' }),
  });
  assert.equal(regularLogin.status, 200);
  const regCookie = sessionCookieFrom(regularLogin)!;
  const regBody = await regularLogin.json() as { session: { csrfToken: string; fromApp: boolean } };
  assert.equal(regBody.session.fromApp, false);

  const missingOld = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: regCookie, 'x-csrf-token': regBody.session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'third-password', confirmPassword: 'third-password' }),
  });
  assert.equal(missingOld.status, 403);

  const wrongOld = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: regCookie, 'x-csrf-token': regBody.session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'wrong-password', password: 'third-password', confirmPassword: 'third-password' }),
  });
  assert.equal(wrongOld.status, 403);

  const regRemove = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: regCookie, 'x-csrf-token': regBody.session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ password: null }),
  });
  assert.equal(regRemove.status, 403);

  const withOld = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: regCookie, 'x-csrf-token': regBody.session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'second-password', password: 'third-password', confirmPassword: 'third-password' }),
  });
  assert.equal(withOld.status, 200);

  // Re-sign in via app (regular change revoked other sessions).
  const app2 = await fetch(`${base}/api/v1/auth/app`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'secret-app-token-123' }),
  });
  const appCookie2 = sessionCookieFrom(app2)!;
  const appCsrf2 = (await app2.json() as { session: { csrfToken: string } }).session.csrfToken;

  // Open manager tunnel -> removing password from app session must be refused with 409 password_required.
  assert.equal((await fetch(`${base}/api/v1/manager-tunnel`, {
    method: 'PUT',
    headers: { cookie: appCookie2, 'x-csrf-token': appCsrf2, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'quick' }),
  })).status, 200);

  const blockedRemove = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: appCookie2, 'x-csrf-token': appCsrf2, 'content-type': 'application/json' },
    body: JSON.stringify({ password: null }),
  });
  assert.equal(blockedRemove.status, 409);
  assert.equal((await blockedRemove.json() as { error: { code: string } }).error.code, 'password_required');

  // Close manager tunnel -> app session can remove password.
  assert.equal((await fetch(`${base}/api/v1/manager-tunnel`, {
    method: 'PUT',
    headers: { cookie: appCookie2, 'x-csrf-token': appCsrf2, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'off' }),
  })).status, 200);

  const removed = await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: appCookie2, 'x-csrf-token': appCsrf2, 'content-type': 'application/json' },
    body: JSON.stringify({ password: null }),
  });
  assert.equal(removed.status, 200);
  const afterRemove = await (await fetch(`${base}/api/v1/auth/session`, { headers: { cookie: appCookie2 } })).json() as { managerPassword: boolean };
  assert.equal(afterRemove.managerPassword, false);

  // Rate limit triggers 429 on repeated wrong STM_APP_TOKEN attempts.
  const limited = await createAppServer({ root, env: { STM_APP_TOKEN: 'other-token' } });
  t.after(() => limited.manager.close());
  const statuses: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    statuses.push((await fetch(`${limited.base}/api/v1/auth/app`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'wrong' }),
    })).status);
  }
  assert.ok(statuses.includes(429));
});

test('item 2: opening STM itself to the network requires STM password (409 password_required), while SillyTavern uses PIN', async (t) => {
  const { manager, base } = await createAppServer({
    env: { STM_APP_TOKEN: 'app-tok' },
    tunnel: fakeTunnel(),
    managerTunnel: fakeTunnel(),
  });
  t.after(() => manager.close());

  const appRes = await fetch(`${base}/api/v1/auth/app`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'app-tok' }),
  });
  const cookie = sessionCookieFrom(appRes)!;
  const csrf = (await appRes.json() as { session: { csrfToken: string } }).session.csrfToken;
  const headers = { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' };

  // Opening STM manager tunnel without STM password -> 409 password_required.
  const mt = await fetch(`${base}/api/v1/manager-tunnel`, { method: 'PUT', headers, body: JSON.stringify({ mode: 'quick' }) });
  assert.equal(mt.status, 409);
  assert.equal((await mt.json() as { error: { code: string } }).error.code, 'password_required');

  // Enabling STM fixed link without STM password -> 409 password_required.
  const fixedLink = await fetch(`${base}/api/v1/access/links`, { method: 'PUT', headers, body: JSON.stringify({ target: 'manager', preferred: 'fixed' }) });
  assert.equal(fixedLink.status, 409);
  assert.equal((await fixedLink.json() as { error: { code: string } }).error.code, 'password_required');

  // SillyTavern's door still follows its own PIN (independent of STM password).
  const stNoPin = await fetch(`${base}/api/v1/tunnel`, { method: 'PUT', headers, body: JSON.stringify({ mode: 'quick' }) });
  assert.equal(stNoPin.status, 409);
  assert.equal((await stNoPin.json() as { error: { code: string } }).error.code, 'public_access_password_required');

  assert.equal((await fetch(`${base}/api/v1/access/password`, { method: 'POST', headers, body: JSON.stringify({ password: '417203', confirmPassword: '417203' }) })).status, 200);
  const stWithPin = await fetch(`${base}/api/v1/tunnel`, { method: 'PUT', headers, body: JSON.stringify({ mode: 'quick' }) });
  assert.equal(stWithPin.status, 200);

  // Once STM password is set, manager tunnel and fixed link work.
  assert.equal((await fetch(`${base}/api/v1/auth/password`, { method: 'POST', headers, body: JSON.stringify({ password: 'stm-password', confirmPassword: 'stm-password' }) })).status, 200);
  assert.equal((await fetch(`${base}/api/v1/manager-tunnel`, { method: 'PUT', headers, body: JSON.stringify({ mode: 'quick' }) })).status, 200);
  assert.equal((await fetch(`${base}/api/v1/access/links`, { method: 'PUT', headers, body: JSON.stringify({ target: 'manager', preferred: 'fixed' }) })).status, 200);
});

test('item 3: OAuth login routes are gone, connect handoff supports STMDesktop/ without issuing sessions, legacy owner sets needsReset', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-oauth-connect-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const cfFake = await fakeCloudflare({});
  const gdFake = fakeGoogle({ email: 'owner@example.com' });
  const cloudflare = new CloudflareConnection({
    paths,
    client: { clientId: 'client-1', redirectUri: 'http://localhost:7860/oauth/cloudflare/callback', scopes: Object.values(DEFAULT_SCOPES) },
    fetchImpl: cfFake.fetchImpl,
    sleep: async () => undefined,
  });
  const google = new GoogleConnection({
    paths,
    client: { clientId: 'client-id.apps.example', redirectUri: 'https://relay.example/oauth/google/callback', brokerUrl: 'https://broker.example' },
    fetchImpl: gdFake.fetchImpl,
    sleep: async () => undefined,
  });
  const { manager, base } = await createAppServer({ root, env: { STM_ADMIN_PASSWORD: 'admin-password' }, cloudflare, google });
  t.after(() => manager.close());

  // Old OAuth login endpoints are removed (404).
  assert.equal((await fetch(`${base}/api/v1/auth/cloudflare`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${base}/api/v1/auth/google`, { method: 'POST' })).status, 404);

  // Authenticated connect with handoff=1 and STMDesktop/ user-agent.
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'admin-password' }),
  });
  const cookie = sessionCookieFrom(login)!;
  const csrf = (await login.json() as { session: { csrfToken: string } }).session.csrfToken;

  const cfConnect = await fetch(`${base}/api/v1/r2/cloudflare/connect?handoff=1`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf, origin: base, 'user-agent': 'STMDesktop/1.4.0' },
  });
  assert.equal(cfConnect.status, 200);
  const { url: cfUrl, handoff: cfHandoff } = await cfConnect.json() as { url: string; handoff: string };
  const cfState = new URL(cfUrl).searchParams.get('state') ?? '';
  const cfCb = await fetch(`${base}${CLOUDFLARE_CALLBACK_PATH}?state=${encodeURIComponent(cfState)}&code=good-code`, { redirect: 'manual' });
  assert.equal(cfCb.status, 303);
  const cfLocation = new URL(cfCb.headers.get('location') ?? '', base);
  assert.equal(cfLocation.searchParams.get('cloudflare'), 'connected');
  assert.equal(cfLocation.searchParams.get('handoff'), '1');
  assert.equal(cfLocation.searchParams.get('app'), '1', 'STMDesktop/ gets app=1 on return page');
  assert.equal(sessionCookieFrom(cfCb), null, 'callback never issues a login session');

  const cfClaim = await fetch(`${base}/api/v1/cloudflare/handoff`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handoff: cfHandoff }),
  });
  assert.equal(cfClaim.status, 200);
  assert.equal(sessionCookieFrom(cfClaim), null, 'handoff never sets a session cookie');
  const cfClaimBody = await cfClaim.json() as Record<string, unknown>;
  assert.deepEqual(cfClaimBody, { ready: true, outcome: 'connected', code: '' });

  // Same for Google Drive connect with STMDesktop/.
  const gdConnect = await fetch(`${base}/api/v1/r2/google/connect?handoff=1`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf, origin: base, 'user-agent': 'STMDesktop/1.4.0' },
  });
  const { url: gdUrl, handoff: gdHandoff } = await gdConnect.json() as { url: string; handoff: string };
  const gdParsed = new URL(gdUrl);
  const gdCode = gdFake.issueCode(gdParsed.searchParams.get('code_challenge') ?? '', 'owner@example.com');
  const gdCb = await fetch(`${base}${GOOGLE_CALLBACK_PATH}?state=${encodeURIComponent(gdParsed.searchParams.get('state') ?? '')}&code=${encodeURIComponent(gdCode)}`, { redirect: 'manual' });
  assert.equal(gdCb.status, 303);
  const gdLocation = new URL(gdCb.headers.get('location') ?? '', base);
  assert.equal(gdLocation.searchParams.get('google'), 'connected');
  assert.equal(gdLocation.searchParams.get('app'), '1');
  assert.equal(sessionCookieFrom(gdCb), null);
  const gdClaim = await fetch(`${base}/api/v1/cloudflare/handoff`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handoff: gdHandoff }),
  });
  assert.deepEqual(await gdClaim.json(), { ready: true, outcome: 'connected', code: '' });

  // Legacy state file with cloud owner and no password -> needsReset: true, /setup/password refused.
  const legacy = await createAppServer({
    prepare: async (p) => {
      await mkdir(p.state, { recursive: true });
      await writeFile(join(p.state, 'manager-state.json'), JSON.stringify({
        schemaVersion: 1,
        managerVersion: '1.3.0',
        installId: '11111111-1111-4111-8111-111111111111',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        adminPasswordHash: null,
        setupAcceptedAt: '2026-01-01T00:00:00.000Z',
        termsVersion: '2026-01-01',
        telemetryNoticeVersion: '2026-01-01',
        googleOwnerId: 'perm-123',
        googleOwnerEmail: 'owner@example.com',
      }), 'utf8');
    },
  });
  t.after(() => legacy.manager.close());
  const legacyStatus = await (await fetch(`${legacy.base}/api/v1/setup/status`)).json() as SetupStatus;
  assert.equal(legacyStatus.setupRequired, false);
  assert.equal(legacyStatus.needsReset, true);
  const hijack = await fetch(`${legacy.base}/api/v1/setup/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'stranger-pass', termsAccepted: true, telemetryAccepted: true }),
  });
  assert.equal(hijack.status, 409);
});

test('item 4: STM_RESET_PASSWORD applies once per value, state/reset-password.txt deletes after applying, invalid values are ignored', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-reset-rescue-'));
  const first = await createAppServer({ root, env: { STM_ADMIN_PASSWORD: 'original-pass' } });
  const origLogin = await fetch(`${first.base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'original-pass' }),
  });
  const origCookie = sessionCookieFrom(origLogin)!;
  await first.manager.close();

  // Invalid STM_RESET_PASSWORD logs reason, does not crash, keeps original password and session.
  const invalidLogs: string[] = [];
  const invalidRun = await createAppServer({ root, env: { STM_RESET_PASSWORD: '123' }, logs: invalidLogs });
  assert.ok(invalidLogs.some((line) => line.includes('setup.resetPasswordInvalid')));
  assert.equal((await fetch(`${invalidRun.base}/api/v1/auth/session`, { headers: { cookie: origCookie } })).status, 200);
  await invalidRun.manager.close();

  // Valid STM_RESET_PASSWORD resets password and revokes existing sessions.
  const resetLogs: string[] = [];
  const second = await createAppServer({ root, env: { STM_RESET_PASSWORD: 'rescue-pass-1' }, logs: resetLogs });
  assert.ok(resetLogs.some((line) => line.includes('setup.passwordReset')));
  assert.equal((await fetch(`${second.base}/api/v1/auth/session`, { headers: { cookie: origCookie } })).status, 401, 'old session revoked');

  const rescueLogin = await fetch(`${second.base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'rescue-pass-1' }),
  });
  assert.equal(rescueLogin.status, 200);
  const rescueCookie = sessionCookieFrom(rescueLogin)!;
  const rescueCsrf = (await rescueLogin.json() as { session: { csrfToken: string } }).session.csrfToken;

  // User changes password to their chosen one.
  assert.equal((await fetch(`${second.base}/api/v1/auth/password`, {
    method: 'POST',
    headers: { cookie: rescueCookie, 'x-csrf-token': rescueCsrf, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'rescue-pass-1', password: 'user-chosen-pass', confirmPassword: 'user-chosen-pass' }),
  })).status, 200);
  await second.manager.close();

  // Restart with the SAME STM_RESET_PASSWORD still in env -> must NOT overwrite user-chosen-pass or revoke sessions!
  const third = await createAppServer({ root, env: { STM_RESET_PASSWORD: 'rescue-pass-1' } });
  assert.equal((await fetch(`${third.base}/api/v1/auth/session`, { headers: { cookie: rescueCookie } })).status, 200);
  assert.equal((await fetch(`${third.base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'user-chosen-pass' }),
  })).status, 200);
  assert.equal((await fetch(`${third.base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'rescue-pass-1' }),
  })).status, 401);
  await third.manager.close();

  // state/reset-password.txt resets password, revokes sessions, and deletes itself.
  const resetFile = join(root, 'state', 'reset-password.txt');
  await writeFile(resetFile, 'file-rescue-pass\r\n', 'utf8');
  const fourth = await createAppServer({ root });
  t.after(() => fourth.manager.close());
  assert.equal((await fetch(`${fourth.base}/api/v1/auth/session`, { headers: { cookie: rescueCookie } })).status, 401);
  assert.equal((await fetch(`${fourth.base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'file-rescue-pass' }),
  })).status, 200);
  const stateFiles = await readdir(join(root, 'state'));
  assert.equal(stateFiles.includes('reset-password.txt'), false, 'reset-password.txt deleted after applying');
});

test('item 5: corrupt state recovers from .bak over HTTP, and double corruption sets needsReset without app token', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-corrupt-http-'));
  const first = await createAppServer({ root, env: { STM_ADMIN_PASSWORD: 'good-password' } });
  // Trigger a second write so .bak holds the state with adminPasswordHash.
  await first.manager.store.setAutoStartSillyTavern(false);
  await first.manager.close();

  // Corrupt primary file only -> recovers password from .bak.
  await writeFile(join(root, 'state', 'manager-state.json'), '<<<corrupt>>>', 'utf8');
  const second = await createAppServer({ root });
  assert.equal((await fetch(`${second.base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'good-password' }),
  })).status, 200);
  await second.manager.close();

  // Corrupt BOTH primary and .bak without STM_APP_TOKEN -> starts with needsReset: true.
  await writeFile(join(root, 'state', 'manager-state.json'), '<<<corrupt>>>', 'utf8');
  await writeFile(join(root, 'state', 'manager-state.json.bak'), '<<<corrupt-bak>>>', 'utf8');
  const third = await createAppServer({ root });
  const thirdStatus = await (await fetch(`${third.base}/api/v1/setup/status`)).json() as SetupStatus;
  assert.equal(thirdStatus.setupRequired, false);
  assert.equal(thirdStatus.needsReset, true);
  assert.equal((await fetch(`${third.base}/api/v1/setup/password`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'hijack-pass', termsAccepted: true, telemetryAccepted: true }),
  })).status, 409);
  await third.manager.close();

  // Corrupt BOTH with STM_APP_TOKEN -> starts cleanly with app: true and no needsReset.
  await writeFile(join(root, 'state', 'manager-state.json'), '<<<corrupt>>>', 'utf8');
  await writeFile(join(root, 'state', 'manager-state.json.bak'), '<<<corrupt-bak>>>', 'utf8');
  const fourth = await createAppServer({ root, env: { STM_APP_TOKEN: 'app-recovery-token' } });
  t.after(() => fourth.manager.close());
  const fourthStatus = await (await fetch(`${fourth.base}/api/v1/setup/status`)).json() as SetupStatus;
  assert.equal(fourthStatus.app, true);
  assert.equal(fourthStatus.needsReset, undefined);
  assert.equal((await fetch(`${fourth.base}/api/v1/auth/app`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'app-recovery-token' }),
  })).status, 200);
});

test('item 6: restoring cloud settings over HTTP keeps running STM password (and keeps app passwordless) while restoring PIN', async (t) => {
  const objects = new Map<string, Buffer>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = init?.method ?? 'GET';
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
    if (method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const contents = [...objects].filter(([name]) => name.startsWith(prefix))
        .map(([name, body]) => `<Contents><Key>${name}</Key><Size>${body.length}</Size><LastModified>2026-09-24T09:00:00.000Z</LastModified></Contents>`).join('');
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`, { status: 200 });
    }
    if (method === 'PUT') { objects.set(key, Buffer.from(await new Response(init?.body ?? null).arrayBuffer())); return new Response('', { status: 200 }); }
    if (method === 'GET') { const body = objects.get(key); return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }); }
    if (method === 'DELETE') { objects.delete(key); return new Response('', { status: 204 }); }
    return new Response('', { status: 200 });
  };
  const creds = { endpoint: 'https://account.r2.cloudflarestorage.com', bucket: 'stm-b', accessKeyId: 'ak-1234', secretAccessKey: 'sk-5678', enabled: true };

  // Seed bucket with another machine's settings carrying an STM password and a PIN.
  const seed = async (): Promise<void> => {
    objects.clear();
    const seedRoot = await mkdtemp(join(tmpdir(), 'stm-seed-'));
    const seedPaths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: seedRoot } });
    const seedR2 = new R2Manager({ paths: seedPaths, env: { STM_DATA_DIR: seedRoot }, logger: () => undefined, fetchImpl, installationLabel: 'old-box' });
    await seedR2.update(creds);
    await seedR2.saveManagerSettings({
      schemaVersion: 1,
      installId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      adminPasswordHash: hashPassword('cloud-stm-password'),
      accessPasswordHash: hashPassword('654321'),
      accessPasscode: true,
      accessLanEnabled: false,
      tunnelQuick: false,
      managerTunnelQuick: false,
      autoStartSillyTavern: true,
      keepOnline: true,
      keepOnlineMinutes: 15,
      sillyTavernPort: 8002,
      localIntervalMinutes: 30,
      r2: { hotIntervalMinutes: 5, coldIntervalHours: 6, reconcileIntervalHours: 24, keepRecent: 24, keepDaily: 30, keepWeekly: 0, maxStorageBytes: 8_000_000_000, maxWriteOperations: 800_000, maxReadOperations: 8_000_000 },
      versionSelector: null,
      versionRef: null,
    }, { force: true });
  };
  await seed();

  // Case A: running server with its own STM password -> keeps its password, takes PIN.
  const rootA = await mkdtemp(join(tmpdir(), 'stm-restore-a-'));
  const pathsA = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: rootA } });
  const r2A = new R2Manager({ paths: pathsA, env: { STM_DATA_DIR: rootA }, logger: () => undefined, fetchImpl, installationLabel: 'box-a' });
  await r2A.update(creds);
  const srvA = await createAppServer({ root: rootA, env: { STM_ADMIN_PASSWORD: 'local-stm-password' }, r2: r2A });
  t.after(() => srvA.manager.close());
  const loginA = await fetch(`${srvA.base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'local-stm-password' }) });
  const cookieA = sessionCookieFrom(loginA)!;
  const csrfA = (await loginA.json() as { session: { csrfToken: string } }).session.csrfToken;

  const restoreA = await fetch(`${srvA.base}/api/v1/r2/settings/restore`, {
    method: 'POST', headers: { cookie: cookieA, 'x-csrf-token': csrfA, 'content-type': 'application/json' }, body: JSON.stringify({ passwords: true, schedules: true }),
  });
  assert.equal(restoreA.status, 200);
  const bodyA = await restoreA.json() as { applied: string[]; skipped: string[] };
  assert.ok(bodyA.skipped.includes('managerPassword'));
  assert.ok(bodyA.applied.includes('accessPassword'));
  assert.equal((await fetch(`${srvA.base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'local-stm-password' }) })).status, 200);
  assert.equal((await fetch(`${srvA.base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'cloud-stm-password' }) })).status, 401);

  // Case B: app install with no STM password -> stays passwordless, takes PIN.
  await seed();
  const rootB = await mkdtemp(join(tmpdir(), 'stm-restore-b-'));
  const pathsB = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: rootB } });
  const r2B = new R2Manager({ paths: pathsB, env: { STM_DATA_DIR: rootB }, logger: () => undefined, fetchImpl, installationLabel: 'box-b' });
  await r2B.update(creds);
  const srvB = await createAppServer({ root: rootB, env: { STM_APP_TOKEN: 'app-secret' }, r2: r2B });
  t.after(() => srvB.manager.close());
  const appB = await fetch(`${srvB.base}/api/v1/auth/app`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'app-secret' }) });
  const cookieB = sessionCookieFrom(appB)!;
  const csrfB = (await appB.json() as { session: { csrfToken: string } }).session.csrfToken;
  const restoreB = await fetch(`${srvB.base}/api/v1/r2/settings/restore`, {
    method: 'POST', headers: { cookie: cookieB, 'x-csrf-token': csrfB, 'content-type': 'application/json' }, body: JSON.stringify({ passwords: true, schedules: true }),
  });
  assert.equal(restoreB.status, 200);
  assert.equal((await srvB.manager.store.getPersisted()).adminPasswordHash, null);
  assert.equal(srvB.manager.gateway.getState().passwordConfigured, true);
});

test('item 7a: isTrustedOrigin trusts sec-fetch-site: same-origin even when proxy rewrites Host or Origin is null', async (t) => {
  const { manager, base } = await createAppServer({ env: { STM_ADMIN_PASSWORD: 'admin-password' } });
  t.after(() => manager.close());

  // Proxy rewrote Host without setting X-Forwarded-Host -> Sec-Fetch-Site: same-origin allows it.
  const rewrittenHost = await fetch(`${base}/api/v1/health`, {
    headers: { origin: 'https://proxy-changed-host.example', 'sec-fetch-site': 'same-origin' },
  });
  assert.equal(rewrittenHost.status, 200);

  // Origin: null with Sec-Fetch-Site: same-origin -> allowed.
  const nullOrigin = await fetch(`${base}/api/v1/health`, {
    headers: { origin: 'null', 'sec-fetch-site': 'same-origin' },
  });
  assert.equal(nullOrigin.status, 200);

  // Cross-site or missing Sec-Fetch-Site still follows existing origin rules and rejects.
  assert.equal((await fetch(`${base}/api/v1/health`, {
    headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  })).status, 403);
  assert.equal((await fetch(`${base}/api/v1/health`, {
    headers: { origin: 'https://proxy-changed-host.example' },
  })).status, 403);
});

test('item 7b: private proxy rate limit isolates clients and enforces 100/15m broad limit on remoteAddress', async (t) => {
  let now = 0;
  const limiter = new RateLimiter({ limit: 3, windowMs: 15 * 60 * 1000, now: () => now });
  const req = (remoteAddress: string, xff?: string) => ({
    socket: { remoteAddress },
    headers: xff ? { 'x-forwarded-for': xff } : {},
  });

  // Stranger behind 10.0.0.2 gets blocked after 3 tries; owner behind 10.0.0.2 is unaffected.
  for (let i = 0; i < 3; i += 1) assert.equal(limiter.checkRequest(req('10.0.0.2', '198.51.100.9')).allowed, true);
  assert.equal(limiter.checkRequest(req('10.0.0.2', '198.51.100.9')).allowed, false);
  assert.equal(limiter.checkRequest(req('10.0.0.2', '203.0.113.5')).allowed, true);

  // Spoofing 100 distinct XFF headers from a private LAN host hits the 100/15m broad ceiling.
  const spoofing = new RateLimiter({ limit: 10, windowMs: 15 * 60 * 1000, now: () => now });
  for (let i = 0; i < 100; i += 1) {
    assert.equal(spoofing.checkRequest(req('192.168.1.50', `198.51.100.${i}`)).allowed, true, `attempt ${i}`);
  }
  const broadBlocked = spoofing.checkRequest(req('192.168.1.50', '203.0.113.99'));
  assert.equal(broadBlocked.allowed, false);
  assert.ok(broadBlocked.retryAfterSeconds > 0);
  now += 15 * 60 * 1000 + 1;
  assert.equal(spoofing.checkRequest(req('192.168.1.50', '203.0.113.99')).allowed, true);

  // End-to-end HTTP on manager server: attacker locked out, owner still logs in.
  const { manager, base } = await createAppServer({ env: { STM_ADMIN_PASSWORD: 'owner-password' } });
  t.after(() => manager.close());
  for (let i = 0; i < 11; i += 1) {
    await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-host': 'console.example', 'x-forwarded-for': '198.51.100.77' },
      body: JSON.stringify({ password: 'wrong' }),
    });
  }
  const attacker = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-host': 'console.example', 'x-forwarded-for': '198.51.100.77' },
    body: JSON.stringify({ password: 'owner-password' }),
  });
  assert.equal(attacker.status, 429);
  const owner = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-host': 'console.example', 'x-forwarded-for': '203.0.113.10' },
    body: JSON.stringify({ password: 'owner-password' }),
  });
  assert.equal(owner.status, 200);
});

test('item 7c & 7d: gateway persists HMAC sessions across restart, slides 30d expiry, rotates on PIN change, and enforces 200/h global ceiling', async (t) => {
  const upstream = createServer((_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('sillytavern-ok');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamAddr = upstream.address();
  assert.ok(upstreamAddr && typeof upstreamAddr !== 'string');
  t.after(() => new Promise<void>((resolve) => { upstream.close(() => resolve()); upstream.closeAllConnections(); }));

  const dir = await mkdtemp(join(tmpdir(), 'stm-gw-hmac-'));
  const keyFile = join(dir, 'state', 'gateway-session.key');
  const pinHash = hashPassword('417203');
  let now = 1_700_000_000_000;

  const startGw = async (): Promise<{ gateway: AccessGateway; base: string }> => {
    const gateway = new AccessGateway({
      port: 0,
      targetPort: upstreamAddr.port,
      keyFile,
      now: () => now,
      logger: () => undefined,
    });
    gateway.setPassword(pinHash, true);
    const state = await gateway.start(false);
    return { gateway, base: `http://127.0.0.1:${state.port}` };
  };

  const loginAs = async (base: string, pin: string, ip?: string): Promise<Response> => {
    const page = await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } });
    const token = /name="token" value="([^"]+)"/u.exec(await page.text())?.[1] ?? '';
    const loginCookie = (page.headers.getSetCookie?.() ?? []).find((c) => c.startsWith('stm_login='))?.split(';', 1)[0] ?? '';
    return fetch(`${base}/__stm/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: loginCookie,
        ...(ip ? { 'x-forwarded-host': 'chat.example', 'x-forwarded-for': ip } : {}),
      },
      body: new URLSearchParams({ password: pin, token }).toString(),
    });
  };

  // Sign in on first gateway instance.
  const first = await startGw();
  const signedIn = await loginAs(first.base, '417203', '203.0.113.10');
  assert.equal(signedIn.status, 303);
  const accessCookie = (signedIn.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`))?.split(';', 1)[0];
  assert.ok(accessCookie);
  if (process.platform !== 'win32') {
    assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
  }
  const keyBefore = await readFile(keyFile, 'utf8');
  await first.gateway.close();

  // Restart gateway with same keyFile -> old cookie enters SillyTavern without asking for PIN!
  const second = await startGw();
  t.after(() => second.gateway.close());
  const afterRestart = await fetch(`${second.base}/`, { headers: { cookie: accessCookie } });
  assert.equal(afterRestart.status, 200);
  assert.equal(await afterRestart.text(), 'sillytavern-ok');

  // Sliding 30-day expiry: advance 20 days -> valid and refreshes cookie.
  const day = 24 * 60 * 60 * 1000;
  now += 20 * day;
  const slid = await fetch(`${second.base}/`, { headers: { cookie: accessCookie } });
  assert.equal(slid.status, 200);
  const renewedCookie = (slid.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`))?.split(';', 1)[0];
  assert.ok(renewedCookie && renewedCookie !== accessCookie, 'sliding window re-signs cookie');

  // Advance another 15 days (day 35): original cookie expired, renewed cookie still valid.
  now += 15 * day;
  assert.equal((await fetch(`${second.base}/`, { headers: { cookie: accessCookie } })).status, 401);
  assert.equal((await fetch(`${second.base}/`, { headers: { cookie: renewedCookie } })).status, 200);

  // Changing PIN rotates the key file and invalidates existing cookies.
  second.gateway.setPassword(hashPassword('998877'), true);
  assert.notEqual(await readFile(keyFile, 'utf8'), keyBefore);
  assert.equal((await fetch(`${second.base}/`, { headers: { cookie: renewedCookie } })).status, 401);

  // Global 200/hour ceiling across many distinct addresses triggers a 60s pause.
  const batchSize = 10;
  for (let i = 0; i < 200; i += batchSize) {
    await Promise.all(
      Array.from({ length: batchSize }, (_, offset) => {
        const idx = i + offset;
        const ip = `198.51.${Math.floor(idx / 250)}.${(idx % 250) + 1}`;
        return loginAs(second.base, '000000', ip);
      }),
    );
  }
  const paused = await loginAs(second.base, '998877', '203.0.113.200');
  assert.equal(paused.status, 429);
  assert.equal(Number(paused.headers.get('Retry-After')), 60);

  // After 60 seconds, owner with right PIN enters cleanly.
  now += 61_000;
  const recovered = await loginAs(second.base, '998877', '203.0.113.200');
  assert.equal(recovered.status, 303);
});

test('the app with no manager password can erase everything; once there is one, it has to be given', async (t) => {
  const { manager, base } = await createAppServer({ env: { STM_APP_TOKEN: 'secret-app-token-123' } });
  t.after(() => manager.close());
  const open = async () => {
    const answer = await fetch(`${base}/api/v1/auth/app`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'secret-app-token-123' }),
    });
    assert.equal(answer.status, 200);
    const { session } = await answer.json() as { session: { csrfToken: string } };
    return { cookie: sessionCookieFrom(answer)!, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' };
  };
  const reset = (headers: Record<string, string>, password: string) =>
    fetch(`${base}/api/v1/reset`, { method: 'POST', headers, body: JSON.stringify({ password }) });

  let headers = await open();
  assert.equal((await fetch(`${base}/api/v1/auth/password`, {
    method: 'POST', headers, body: JSON.stringify({ password: 'first-password', confirmPassword: 'first-password' }),
  })).status, 200);
  assert.equal((await reset(headers, '')).status, 403);
  assert.equal((await reset(headers, 'first-password')).status, 200);

  headers = await open();
  assert.equal((await reset(headers, '')).status, 200);
});

test('a forgotten password is reset with the code from the host log, which the console log never holds', async (t) => {
  const logs: string[] = [];
  const printed: string[] = [];
  const { manager, base } = await createAppServer({
    logs,
    printed,
    prepare: async (paths) => { await new StateStore({ paths }).setAdminPassword(hashPassword('old-password')); },
  });
  t.after(async () => { await manager.close(); });
  const send = (method: string, path: string, body: unknown, cookie = '') => fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

  const old = sessionCookieFrom(await send('POST', '/api/v1/auth/login', { password: 'old-password' }));
  assert.ok(old);
  // Locked out by wrong tries, the way somebody who forgot it would be.
  for (let i = 0; i < 11; i += 1) await send('POST', '/api/v1/auth/login', { password: 'wrong' });
  assert.equal((await send('POST', '/api/v1/auth/login', { password: 'old-password' })).status, 429);

  assert.equal((await send('PUT', '/api/v1/auth/recovery', { code: '', password: 'new-password' })).status, 403);
  const asked = await send('POST', '/api/v1/auth/recovery', {});
  assert.deepEqual(await asked.json(), { ok: true });
  const code = /reset code: ([0-9A-Z-]+)/u.exec(printed[0] ?? '')?.[1];
  assert.ok(code);
  assert.equal(logs.some((line) => line.includes(code)), false);

  assert.equal((await send('PUT', '/api/v1/auth/recovery', { code: 'AAAA-AAAA-AAAA', password: 'new-password' })).status, 403);
  assert.equal((await send('PUT', '/api/v1/auth/recovery', { code, password: 'abc' })).status, 400);
  const done = await send('PUT', '/api/v1/auth/recovery', { code, password: 'new-password' });
  assert.equal(done.status, 200);
  assert.ok(sessionCookieFrom(done));
  assert.equal((await send('PUT', '/api/v1/auth/recovery', { code, password: 'other-password' })).status, 403);

  const stale = await fetch(`${base}/api/v1/auth/session`, { headers: { cookie: old } });
  assert.equal(stale.status, 401);
  assert.equal((await send('POST', '/api/v1/auth/login', { password: 'old-password' })).status, 401);
  assert.equal((await send('POST', '/api/v1/auth/login', { password: 'new-password' })).status, 200);
});

test('there is nothing to reset on a manager without a password', async (t) => {
  const printed: string[] = [];
  const { manager, base } = await createAppServer({ printed });
  t.after(async () => { await manager.close(); });
  const answer = await fetch(`${base}/api/v1/auth/recovery`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: '{}' });
  assert.equal(answer.status, 409);
  assert.equal(printed.length, 0);
});
