import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createConnection } from 'node:net';
import type { Duplex } from 'node:stream';
import { AccessGateway, ACCESS_COOKIE_NAME, clientAddress, type GatewayDown } from '../src/gateway.js';
import { NOTIFY_SCRIPT, type GatewayReplies } from '../src/gateway-notify.js';
import { runInNewContext } from 'node:vm';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../src/password.js';

const PASSWORD = 'correct horse battery staple';

interface Upstream {
  readonly port: number;
  readonly seen: IncomingMessage[];
  close(): Promise<void>;
}

/** A stand-in for SillyTavern that records what actually reached it. */
async function startUpstream(handler?: (request: IncomingMessage, response: ServerResponse) => void): Promise<Upstream> {
  const seen: IncomingMessage[] = [];
  // An upgraded socket is no longer counted by the server it came from, so it
  // has to be closed by hand or close() waits for it forever.
  const upgraded = new Set<Duplex>();
  const server: Server = createServer((request, response) => {
    seen.push(request);
    if (handler) { handler(request, response); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>SillyTavern</title>');
  });
  server.on('upgrade', (request, socket, head) => {
    seen.push(request);
    upgraded.add(socket);
    socket.on('close', () => upgraded.delete(socket));
    socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n');
    if (head.length > 0) socket.unshift(head);
    socket.on('data', (chunk: Buffer) => socket.write(`echo:${chunk.toString('utf8')}`));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  return {
    port: address && typeof address !== 'string' ? address.port : 0,
    seen,
    close: async () => {
      for (const socket of upgraded) socket.destroy();
      await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    },
  };
}

async function startGateway(upstream: Upstream, options: { password?: string | null; passcode?: boolean; brandLogo?: () => Promise<string | null>; frameAncestors?: readonly string[]; sseKeepAliveMs?: number; ownExtension?: (name: string | null) => Promise<boolean> } = {}): Promise<{ gateway: AccessGateway; base: string }> {
  const gateway = new AccessGateway({
    port: 0,
    ...(options.ownExtension ? { ownExtension: options.ownExtension } : {}),
    targetPort: upstream.port,
    logger: () => undefined,
    ...(options.brandLogo ? { brandLogo: options.brandLogo } : {}),
    ...(options.frameAncestors ? { frameAncestors: options.frameAncestors } : {}),
    ...(options.sseKeepAliveMs !== undefined ? { sseKeepAliveMs: options.sseKeepAliveMs } : {}),
  });
  const password = options.password === undefined ? PASSWORD : options.password;
  gateway.setPassword(password === null ? null : hashPassword(password), options.passcode ?? false);
  const state = await gateway.start(false);
  assert.equal(state.status, 'running');
  return { gateway, base: `http://127.0.0.1:${state.port}` };
}

/** The token and cookie a served sign-in page hands a browser to post back. */
async function loginForm(base: string): Promise<{ token: string; cookie: string }> {
  const response = await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } });
  const token = /name="token" value="([^"]+)"/u.exec(await response.text())?.[1];
  const cookie = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith('stm_login='))?.split(';', 1)[0];
  assert.ok(token, 'the page carries a form token');
  assert.ok(cookie, 'and sets the cookie that has to come back with it');
  return { token, cookie };
}

async function submitLogin(base: string, password: string, form?: { token: string; cookie: string }): Promise<Response> {
  const credentials = form ?? await loginForm(base);
  return fetch(`${base}/__stm/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: credentials.cookie },
    body: new URLSearchParams({ password, token: credentials.token }).toString(),
  });
}

async function signIn(base: string, password = PASSWORD): Promise<string> {
  const response = await submitLogin(base, password);
  assert.equal(response.status, 303, 'signing in redirects into SillyTavern');
  const cookie = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith(`${ACCESS_COOKIE_NAME}=`));
  assert.ok(cookie, 'a session cookie is issued');
  return cookie.split(';', 1)[0] as string;
}

test('the console may hold SillyTavern in a frame, and nothing else may', async (t) => {
  const upstream = await startUpstream((_request, response) => {
    // What SillyTavern actually sends, and a policy of its own to check that
    // the gateway narrows it rather than throwing it away.
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'SAMEORIGIN',
      'content-security-policy': "default-src 'self'",
    });
    response.end('<!doctype html><title>SillyTavern</title>');
  });
  const { gateway, base } = await startGateway(upstream, { frameAncestors: ['http://127.0.0.1:7860'] });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const page = await fetch(`${base}/`, { headers: { cookie, accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-frame-options'), null, 'the header that cannot name one origin is gone');
  const policy = page.headers.get('content-security-policy') ?? '';
  assert.match(policy, /default-src 'self'/u, "SillyTavern's own policy still applies");
  assert.match(policy, /frame-ancestors 'self' http:\/\/127\.0\.0\.1:7860/u, 'and only the console may frame it');

  // The sign-in page is reached from inside that frame, so it has to agree.
  const door = await fetch(`${base}/`, { headers: { accept: 'text/html' } });
  assert.match(door.headers.get('content-security-policy') ?? '', /frame-ancestors 'self' http:\/\/127\.0\.0\.1:7860/u);
});

test('a gateway told of no console lets only its own pages frame SillyTavern', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const page = await fetch(`${base}/`, { headers: { cookie, accept: 'text/html' } });
  // The tools window is one of those pages; nothing from anywhere else is.
  assert.match(page.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'(;|$)/u);
});

test('the tools window is behind the door and comes back to it after signing in', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const door = await fetch(`${base}/__stm/window`, { headers: { accept: 'text/html' } });
  assert.equal(door.status, 401);
  assert.match(await door.text(), /name="next" value="\/__stm\/window"/u, 'the sign-in goes back to the window, not to SillyTavern');
  assert.equal(upstream.seen.length, 0);

  const cookie = await signIn(base);
  const page = await fetch(`${base}/__stm/window`, { headers: { cookie, accept: 'text/html', 'accept-language': 'vi' } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<iframe[^>]+src="\/"/u, 'SillyTavern is framed from this same origin');
  // A framed page's own viewport tag is ignored: this page's decides. Without
  // SillyTavern's maximum-scale, iOS zoomed in on every tap of the chat box.
  assert.match(html, /<meta name="viewport" content="[^"]*maximum-scale=1[^"]*interactive-widget=resizes-content/u);
  assert.ok(html.includes('Sao lưu ngay'), 'in the reader\u2019s language');
  assert.ok(html.includes('src="/__stm/mark.png"'), 'floating button uses STM\u2019s own mark, not SillyTavern\u2019s logo');
  const mark = await fetch(`${base}/__stm/mark.png`);
  assert.equal(mark.status, 200);
  assert.equal(mark.headers.get('content-type'), 'image/png');
  const scriptBody = /<script nonce="[^"]+">([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(scriptBody, 'window page has its inline script');
  assert.doesNotThrow(() => new Function(scriptBody), 'the inline window script parses cleanly');
  const policy = page.headers.get('content-security-policy') ?? '';
  const nonce = /script-src 'nonce-([^']+)'/u.exec(policy)?.[1];
  assert.ok(nonce && html.includes(`nonce="${nonce}"`), 'its one script runs on a nonce');
  assert.match(policy, /frame-src 'self'/u);
  assert.equal(upstream.seen.length, 0, 'the window itself is not SillyTavern\u2019s to answer');
});

test('the window page reflects configuration: promptTools, store logo, remote sign-out, button off, and nested frame CSP', async (t) => {
  const upstream = await startUpstream();
  let buttonOn = true;
  let promptToolsOn = true;
  let store: 'google' | 'cloudflare' | 'keys' | null = 'google';
  let restarted = 0;
  const gateway = new AccessGateway({
    port: 0,
    targetPort: upstream.port,
    logger: () => undefined,
    frameAncestors: ['http://127.0.0.1:7860'],
    button: () => buttonOn,
    promptTools: () => promptToolsOn,
    tools: {
      backup: async () => ({ unchanged: true }),
      job: () => null,
      logs: () => ({ streamId: 's', nextCursor: 0, entries: [] }),
      restart: async () => { restarted += 1; return { ok: true }; },
      setButton: async (enabled) => { buttonOn = enabled; return buttonOn; },
      store: async () => store,
      localBackup: () => true,
      consolePort: () => 7860,
    },
  });
  gateway.setPassword(hashPassword(PASSWORD));
  const state = await gateway.start(false);
  const base = `http://127.0.0.1:${state.port}`;
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const cookie = await signIn(base);

  // Full config on local host: prompts tab, Drive logo, local backup row, no remote sign-out, nested frame CSP.
  const localRes = await fetch(`${base}/__stm/window`, { headers: { cookie, accept: 'text/html', 'accept-language': 'vi' } });
  const localHtml = await localRes.text();
  assert.ok(localHtml.includes('data-tab="prompts"'), 'prompts tab shown when promptTools is on');
  assert.ok(localHtml.includes('#EA4335'), 'Google Drive mark shown for google store');
  assert.ok(localHtml.includes('id="act-restart"'), 'restart action present');
  assert.ok(localHtml.includes('id="sw-fab"'), 'floating button switch present');
  assert.equal(localHtml.includes('id="row-signout"'), false, 'sign-out hidden on loopback');
  assert.match(localRes.headers.get('content-security-policy') ?? '', /frame-src 'self'/u);
  assert.match(localRes.headers.get('content-security-policy') ?? '', /frame-ancestors 'self' http:\/\/127\.0\.0\.1:7860/u);

  // Remote access with Cloudflare store and promptTools off.
  store = 'cloudflare';
  promptToolsOn = false;
  const remoteRes = await fetch(`${base}/__stm/window`, { headers: { cookie, accept: 'text/html', 'accept-language': 'vi', 'x-forwarded-host': 'chat.example' } });
  const remoteHtml = await remoteRes.text();
  assert.equal(remoteHtml.includes('data-tab="prompts"'), false, 'prompts tab omitted when promptTools is off');
  assert.ok(remoteHtml.includes('#F38020'), 'Cloudflare mark shown for cloudflare store');
  assert.ok(remoteHtml.includes('id="row-signout"'), 'sign-out shown for remote access');

  // Tools restart & button endpoints require session cookie and x-stm-tools header.
  assert.equal((await fetch(`${base}/__stm/tools/restart`, { method: 'POST', headers: { 'x-stm-tools': '1' } })).status, 401);
  assert.equal((await fetch(`${base}/__stm/tools/restart`, { method: 'POST', headers: { cookie } })).status, 403);
  assert.equal(restarted, 0);
  const okRestart = await fetch(`${base}/__stm/tools/restart`, { method: 'POST', headers: { cookie, 'x-stm-tools': '1' }, body: '{}' });
  assert.equal(okRestart.status, 200);
  assert.equal(restarted, 1);

  assert.equal((await fetch(`${base}/__stm/tools/button`, { method: 'PUT', headers: { 'x-stm-tools': '1' }, body: '{"button":false}' })).status, 401);
  assert.equal((await fetch(`${base}/__stm/tools/button`, { method: 'PUT', headers: { cookie }, body: '{"button":false}' })).status, 403);
  assert.equal((await fetch(`${base}/__stm/tools/button`, { method: 'PUT', headers: { cookie, 'x-stm-tools': '1' }, body: '{"button":"no"}' })).status, 400);
  const offRes = await fetch(`${base}/__stm/tools/button`, { method: 'PUT', headers: { cookie, 'x-stm-tools': '1' }, body: '{"button":false}' });
  assert.equal(offRes.status, 200);
  assert.deepEqual(await offRes.json(), { button: false });

  // With button turned off: no floating button, no deck, only the small Back to STM pill markup.
  const noFabHtml = await (await fetch(`${base}/__stm/window`, { headers: { cookie, accept: 'text/html', 'accept-language': 'vi' } })).text();
  assert.equal(noFabHtml.includes('id="fab"'), false);
  assert.equal(noFabHtml.includes('id="deck"'), false);
  assert.ok(noFabHtml.includes('id="leave-pill"'));
  assert.ok(noFabHtml.includes('"button":false'));
});

test('the tools answer only the window, and only a signed-in one', async (t) => {
  const upstream = await startUpstream();
  const asked: string[] = [];
  const gateway = new AccessGateway({
    port: 0,
    targetPort: upstream.port,
    logger: () => undefined,
    tools: {
      backup: async (target) => { asked.push(target); return target === 'local' ? { unchanged: true } : { jobId: 'job-1' }; },
      job: (id) => (id === 'job-1' ? { id, kind: 'r2Upload', state: 'running', progress: 40, step: 'Sending to R2', stepCode: 'job.sendingToR2', installationId: null, createdAt: '', updatedAt: '', error: null } : null),
      logs: () => ({ streamId: 's', nextCursor: 7, entries: [{ id: 7, timestamp: new Date(0).toISOString(), source: 'backup', level: 'info', message: '[r2] the bucket already holds this usage history', code: 'r2.uploadNowMetricsSame' }] }),
    },
  });
  gateway.setPassword(hashPassword(PASSWORD));
  const state = await gateway.start(false);
  const base = `http://127.0.0.1:${state.port}`;
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const anonymous = await fetch(`${base}/__stm/tools/backup`, { method: 'POST', headers: { 'x-stm-tools': '1' }, body: '{}' });
  assert.equal(anonymous.status, 401);
  const cookie = await signIn(base);
  const forged = await fetch(`${base}/__stm/tools/backup`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{"target":"cloud"}' });
  assert.equal(forged.status, 403, 'a plain cross-site form cannot start one');
  assert.deepEqual(asked, []);

  const cloud = await fetch(`${base}/__stm/tools/backup`, { method: 'POST', headers: { cookie, 'x-stm-tools': '1' }, body: '{"target":"cloud"}' });
  assert.equal(cloud.status, 202);
  assert.deepEqual(await cloud.json(), { jobId: 'job-1' });
  const local = await fetch(`${base}/__stm/tools/backup`, { method: 'POST', headers: { cookie, 'x-stm-tools': '1' }, body: '{}' });
  assert.deepEqual(await local.json(), { unchanged: true });
  assert.deepEqual(asked, ['cloud', 'local']);

  const job = await (await fetch(`${base}/__stm/tools/job?id=job-1`, { headers: { cookie, 'x-stm-tools': '1', 'accept-language': 'vi' } })).json() as { progress: number; step: string };
  assert.equal(job.progress, 40);
  assert.notEqual(job.step, 'Sending to R2', 'the step is said in the reader\u2019s language');
  const logs = await (await fetch(`${base}/__stm/tools/logs?after=0`, { headers: { cookie, 'x-stm-tools': '1', 'accept-language': 'vi' } })).json() as { next: number; lines: Array<{ text: string }> };
  assert.equal(logs.next, 7);
  assert.equal(logs.lines.length, 1);
  assert.ok(!logs.lines[0]?.text.startsWith('[r2]'));
  assert.equal(upstream.seen.length, 0, 'none of it reaches SillyTavern');
});

test('nothing reaches SillyTavern until the gateway password is given', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const page = await fetch(`${base}/`, { headers: { accept: 'text/html' } });
  assert.equal(page.status, 401);
  const body = await page.text();
  assert.match(body, /name="password"/u, 'a browser is shown the sign-in form');
  assert.doesNotMatch(body, /<title>SillyTavern<\/title>/u);
  // An asset or a background call gets a status it can act on rather than HTML.
  const asset = await fetch(`${base}/script.js`, { headers: { accept: '*/*' } });
  assert.equal(asset.status, 401);
  assert.equal((await asset.json() as { error: { code: string } }).error.code, 'login_required');
  assert.equal(upstream.seen.length, 0, 'SillyTavern was never asked');

  const wrong = await submitLogin(base, 'not the password');
  assert.equal(wrong.status, 401);
  assert.equal((wrong.headers.getSetCookie?.() ?? []).filter((value) => value.startsWith(`${ACCESS_COOKIE_NAME}=`)).length, 0, 'a refused attempt issues no session');
  assert.equal(upstream.seen.length, 0);
});

test('a signed-in browser reaches SillyTavern, and SillyTavern never sees the gateway cookie', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const page = await fetch(`${base}/`, { headers: { cookie: `${cookie}; st_theme=dark`, accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /SillyTavern<\/title>/u);
  const forwarded = upstream.seen.at(-1);
  assert.ok(forwarded);
  assert.equal(forwarded.headers.cookie, 'st_theme=dark', 'its own cookies pass through and the gateway cookie does not');
  assert.equal(forwarded.headers['x-forwarded-proto'], 'http', 'the scheme survives, because links and cookies are built from it');
});

test('SillyTavern is told nothing it would refuse the connection over', async (t) => {
  // With a whitelist on - its own default - SillyTavern reads the address a
  // proxy claims and refuses anything not on the list. Handing it the real one
  // met everybody who had just signed in with "Forbidden".
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  await fetch(`${base}/`, { headers: { cookie, accept: 'text/html', 'x-forwarded-for': '203.0.113.9', 'x-real-ip': '203.0.113.9', forwarded: 'for=203.0.113.9' } });
  const forwarded = upstream.seen.at(-1);
  assert.ok(forwarded);
  for (const header of ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded']) {
    assert.equal(forwarded.headers[header], undefined, `${header} never reaches SillyTavern`);
  }
});

test('a browser on a tunnel is reported as being on HTTPS', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  await fetch(`${base}/`, { headers: { cookie, accept: 'text/html', 'x-forwarded-proto': 'https' } });
  assert.equal(upstream.seen.at(-1)?.headers['x-forwarded-proto'], 'https');
});

test('a session clears its cookie on sign-out, and changing the password rotates the key', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const first = await signIn(base);
  const signedOut = await fetch(`${base}/__stm/logout`, { headers: { cookie: first, accept: 'text/html' } });
  assert.equal(signedOut.status, 200);
  const cleared = (signedOut.headers.getSetCookie?.() ?? []).find((value) => value.startsWith(`${ACCESS_COOKIE_NAME}=`));
  assert.ok(cleared && cleared.includes('Max-Age=0'), 'sign-out clears the browser cookie');

  const second = await signIn(base);
  assert.equal((await fetch(`${base}/`, { headers: { cookie: second, accept: '*/*' } })).status, 200);
  // Changing the password rotates the HMAC signing key so existing cookies stop working.
  gateway.setPassword(hashPassword('a different password'));
  assert.equal((await fetch(`${base}/`, { headers: { cookie: second, accept: '*/*' } })).status, 401);
});

test('signing every device out rotates the signing key and leaves the passcode alone', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream, { password: '417203', passcode: true });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const phone = await signIn(base, '417203');
  const laptop = await signIn(base, '417203');
  gateway.signOutEveryone();
  for (const cookie of [phone, laptop]) {
    assert.equal((await fetch(`${base}/`, { headers: { cookie, accept: '*/*' } })).status, 401);
  }
  assert.ok(await signIn(base, '417203'));
});

test('a gateway with no password yet lets nobody in at all', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream, { password: null });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const page = await fetch(`${base}/`, { headers: { accept: 'text/html' } });
  assert.equal(page.status, 401);
  const attempt = await submitLogin(base, '', { token: 'anything', cookie: 'stm_login=anything' });
  assert.equal(attempt.status, 503);
  assert.equal(upstream.seen.length, 0);
});

test('a sign-in that did not come from a page this gateway served is refused', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  // The right password, posted from somewhere that never asked for the page.
  const bare = await fetch(`${base}/__stm/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' },
    body: new URLSearchParams({ password: PASSWORD }).toString(),
  });
  assert.equal(bare.status, 403);
  assert.equal((bare.headers.getSetCookie?.() ?? []).filter((value) => value.startsWith(`${ACCESS_COOKIE_NAME}=`)).length, 0);

  // A token from one page cannot be posted with another page's cookie.
  const first = await loginForm(base);
  const second = await loginForm(base);
  const mixed = await submitLogin(base, PASSWORD, { token: first.token, cookie: second.cookie });
  assert.equal(mixed.status, 403);
  // And a refused form still hands back a working one rather than a dead end.
  assert.equal((await submitLogin(base, PASSWORD)).status, 303);
});

test('a browser that sends no origin at all can still sign in', async (t) => {
  // An embedded or sandboxed browser sends `Origin: null`. Refusing that left
  // the person holding the right password told it was wrong.
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const form = await loginForm(base);
  const response = await fetch(`${base}/__stm/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: form.cookie, origin: 'null' },
    body: new URLSearchParams({ password: PASSWORD, token: form.token }).toString(),
  });
  assert.equal(response.status, 303);
});

test('a generated response streams through as it is produced', async (t) => {
  // SillyTavern streams tokens as they arrive. Buffering the body here would
  // leave generation looking frozen until the whole reply finished.
  let release: (() => void) | undefined;
  const upstream = await startUpstream((request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    response.write('data: first\n\n');
    release = () => { response.write('data: second\n\n'); response.end(); };
  });
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const response = await fetch(`${base}/api/chat/stream`, { headers: { cookie, accept: 'text/event-stream' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  assert.equal(decoder.decode(first.value), 'data: first\n\n', 'the first chunk arrives before the response ends');
  release?.();
  const second = await reader.read();
  assert.equal(decoder.decode(second.value), 'data: second\n\n');
  await reader.cancel();
});

test('a websocket is refused before signing in and passes through afterwards', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const port = Number(new URL(base).port);

  const handshake = (cookie: string | null): Promise<string> => new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.write([
        'GET /socket.io/?EIO=4&transport=websocket HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==',
        ...(cookie ? [`Cookie: ${cookie}`] : []),
        '', '',
      ].join('\r\n'));
    });
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      received += chunk;
      if (received.includes('echo:')) { socket.destroy(); resolve(received); }
      else if (received.includes('\r\n\r\n')) socket.write('ping');
    });
    socket.on('close', () => resolve(received));
    socket.on('error', reject);
  });

  assert.equal(await handshake(null), '', 'an unauthenticated upgrade is dropped, not handed upstream');
  assert.equal(upstream.seen.length, 0);
  const accepted = await handshake(await signIn(base));
  assert.match(accepted, /101 Switching Protocols/u);
  assert.match(accepted, /echo:ping/u, 'frames travel in both directions after the handshake');
});

test('repeated guesses are throttled instead of answered forever', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const guess = async (): Promise<number> => (await submitLogin(base, 'wrong')).status;
  const codes: number[] = [];
  for (let attempt = 0; attempt < 12; attempt += 1) codes.push(await guess());
  assert.ok(codes.includes(429), 'guessing is cut off');
  // The window is held against the address, so the right password waits it out
  // too. That is the trade a public door makes: a slow lockout for whoever is
  // behind that address is better than an unlimited supply of guesses.
  assert.equal((await submitLogin(base, PASSWORD)).status, 429);
});

test('the gateway rebinds between this machine and the whole network', async (t) => {
  const upstream = await startUpstream();
  const { gateway } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  assert.equal(gateway.getState().host, '127.0.0.1');
  assert.equal((await gateway.setLan(true)).host, '0.0.0.0');
  assert.equal(gateway.getState().lan, true);
  assert.equal((await gateway.setLan(false)).host, '127.0.0.1');
});

test('client address resolves loopback, private proxy with X-Forwarded-For, and public peers', () => {
  const from = (remoteAddress: string, forwardedFor?: string, cfIp?: string, host = 'chat.example') =>
    clientAddress({
      headers: {
        host,
        ...(forwardedFor !== undefined ? { 'x-forwarded-for': forwardedFor } : {}),
        ...(cfIp !== undefined ? { 'cf-connecting-ip': cfIp } : {}),
      },
      socket: { remoteAddress },
    });

  // Loopback takes CF-Connecting-IP, else the last X-Forwarded-For entry, else peer.
  assert.equal(from('127.0.0.1', '198.51.100.1, 203.0.113.9'), '203.0.113.9');
  assert.equal(from('127.0.0.1', '198.51.100.1', '203.0.113.5'), '203.0.113.5');
  assert.equal(from('::ffff:127.0.0.1', '203.0.113.9'), '203.0.113.9');
  assert.equal(from('127.0.0.1'), '127.0.0.1');
  // Asked for by this machine's own name, nothing is in front to speak for anybody.
  assert.equal(from('127.0.0.1', '203.0.113.9', '203.0.113.5', 'localhost:8001'), '127.0.0.1');
  assert.equal(from('127.0.0.1', '203.0.113.9', undefined, '127.0.0.1:8001'), '127.0.0.1');

  // Private addresses (10/8, 172.16/12, 192.168/16, fc00::/7) with XFF key by peer|lastXff.
  assert.equal(from('10.0.0.2', '198.51.100.1, 203.0.113.9'), '10.0.0.2|203.0.113.9');
  assert.equal(from('172.16.5.1', '203.0.113.9'), '172.16.5.1|203.0.113.9');
  assert.equal(from('192.168.1.40', '203.0.113.9'), '192.168.1.40|203.0.113.9');
  assert.equal(from('fd12::1', '203.0.113.9'), 'fd12::1|203.0.113.9');
  assert.equal(from('192.168.1.40'), '192.168.1.40');

  // Public addresses ignore forwarding headers.
  assert.equal(from('198.51.100.40', '203.0.113.9'), '198.51.100.40');
});

test('a large body arrives whole, in both directions', async (t) => {
  // Importing a character card or a lorebook is a body of megabytes, and a
  // backup coming back is larger still. A proxy that mangles either corrupts
  // the thing being imported rather than failing where anyone would see it.
  const sent = Buffer.alloc(4 * 1024 * 1024);
  for (let index = 0; index < sent.length; index += 1) sent[index] = index % 251;
  let received: Buffer | null = null;
  const upstream = await startUpstream((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received = Buffer.concat(chunks);
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(sent);
    });
  });
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const response = await fetch(`${base}/api/characters/import`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/octet-stream' },
    body: sent,
  });
  assert.equal(response.status, 200);
  const returned = Buffer.from(await response.arrayBuffer());
  assert.ok(received, 'the body reached SillyTavern');
  assert.equal((received as Buffer).length, sent.length);
  assert.ok((received as Buffer).equals(sent), 'byte for byte on the way in');
  assert.equal(returned.length, sent.length);
  assert.ok(returned.equals(sent), 'and on the way back');
});

test('an extension asked for "for all users" goes to the only user there is', async (t) => {
  const bodies: string[] = [];
  const upstream = await startUpstream((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => { bodies.push(Buffer.concat(chunks).toString('utf8')); response.writeHead(200).end('{}'); });
  });
  const asked: Array<string | null> = [];
  const { gateway, base } = await startGateway(upstream, { ownExtension: async (name) => { asked.push(name); return name !== 'everybodys'; } });
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const cookie = await signIn(base);
  const send = async (path: string, body: string): Promise<string | undefined> => {
    const response = await fetch(`${base}/api/extensions/${path}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body });
    assert.equal(response.status, 200);
    return bodies.at(-1);
  };

  assert.equal(await send('install', '{"url":"https://git.example/tiện-ích","global":true,"branch":""}'), '{"url":"https://git.example/tiện-ích","global":false,"branch":""}');
  assert.equal(await send('delete', '{"extensionName":"mine","global":true}'), '{"extensionName":"mine","global":false}');
  assert.equal(await send('update', '{"extensionName":"everybodys","global":true}'), '{"extensionName":"everybodys","global":true}');
  assert.deepEqual(asked, [null, 'mine', 'everybodys']);
  // Nothing to decide about these, so they go through letter for letter.
  for (const [path, body] of [['version', '{ "extensionName": "mine", "global": false }'], ['delete', 'not json'], ['move', '{"extensionName":"mine","source":"global","destination":"local"}']] as const) assert.equal(await send(path, body), body);
  assert.equal(asked.length, 3);
});

test('a passcode door asks with a keypad and no password field at all', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream, { password: '417203', passcode: true });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const page = await (await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } })).text();
  /*
   * The whole point: no `type="password"` anywhere on the page. A browser
   * shown a password typed into a random `trycloudflare.com` subdomain warns
   * the reader in red that they may have handed it to a phishing site, and the
   * way to stop that is to stop asking for a password.
   */
  assert.equal(page.includes('type="password"'), false);
  assert.ok(page.includes('inputmode="numeric"'), 'the field asks for digits');
  assert.ok(page.includes('data-key="7"'), 'and there is a keypad to enter them with');
  // Once the keypad is drawn it is the keyboard, and the device's own stays down.
  assert.ok(page.includes(`i.setAttribute('inputmode','none')`), 'the keypad replaces the on-screen keyboard');
  // Without a script the field is still a field and the form still posts.
  assert.ok(page.includes(`action="/__stm/login"`));

  assert.equal(gateway.getState().passcode, true);
  const cookie = await signIn(base, '417203');
  assert.ok(cookie);
});

test('the passcode door waits to be touched before it opens a keyboard', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream, { password: '417203', passcode: true });
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const page = await (await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } })).text();

  // No autofocus in the markup: on a phone that is the system keypad sliding
  // up over the keypad on screen before anything has been touched. The script
  // focuses the field only where the pointer is a mouse.
  assert.equal(page.includes('autofocus'), false);
  assert.ok(page.includes("matchMedia('(pointer: fine)')"));
  // The field lies over the dots, so touching them is touching it.
  assert.ok(page.includes('class="field"'));
  assert.ok(page.includes('caret-color:transparent'));
  // Double-tapping a key is a second press, not a zoom, and a pinch does
  // nothing either - including on iOS, which ignores the meta tag and has to
  // be told through its own gesture events.
  assert.ok(page.includes('touch-action:manipulation'));
  assert.ok(page.includes('user-scalable=no'));
  assert.ok(page.includes('gesturestart'));
  /*
   * And nothing in the form may be called `submit`. A control with that id or
   * name becomes a property of the form and replaces the form's own submit()
   * with itself, so the script that sends the form on the sixth digit calls a
   * button instead and the door never opens.
   */
  assert.equal(/<(?:input|button)[^>]*(?:id|name)="submit"/u.test(page), false);
});

test("the door shows SillyTavern's own logo, read from the installation", async (t) => {
  const upstream = await startUpstream();
  const logo = join(tmpdir(), `stm-logo-${randomUUID()}.png`);
  await writeFile(logo, Buffer.from('89504e470d0a1a0a', 'hex'));
  const { gateway, base } = await startGateway(upstream, { password: '417203', passcode: true, brandLogo: async () => logo });
  t.after(async () => { await gateway.close(); await upstream.close(); await rm(logo, { force: true }); });

  const page = await (await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } })).text();
  assert.ok(page.includes('src="/__stm/logo.png"'));
  // On a plate, because the artwork is white letters drawn for a dark theme
  // and a light page swallowed them.
  assert.ok(page.includes('class="mark"'));
  // And on the tab from the first request, rather than appearing only once
  // SillyTavern itself is reachable and can serve its own.
  assert.ok(page.includes(`<link rel="icon" href="/__stm/logo.png"`));
  // The picture is part of the door, so it is served before anybody is let in.
  const served = await fetch(`${base}/__stm/logo.png`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.equal((await served.arrayBuffer()).byteLength, 8);
});

test('a door with nothing installed behind it simply has no picture', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream, { password: '417203', passcode: true });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const page = await (await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } })).text();
  assert.equal(page.includes('/__stm/logo.png'), false);
  assert.equal((await fetch(`${base}/__stm/logo.png`)).status, 404);
});

test('a door set up before passcodes existed keeps its password field', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const page = await (await fetch(`${base}/__stm/login`, { headers: { accept: 'text/html' } })).text();
  assert.ok(page.includes('type="password"'), 'nobody is locked out by the change');
  assert.equal(page.includes('data-key="7"'), false);
});

test('five wrong tries shut the door on that client only, leaving the owner free to sign in', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream, { password: '417203', passcode: true });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const submitAs = async (ip: string, password: string): Promise<Response> => {
    const form = await loginForm(base);
    return fetch(`${base}/__stm/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: form.cookie, 'x-forwarded-host': 'chat.example', 'x-forwarded-for': ip },
      body: new URLSearchParams({ password, token: form.token }).toString(),
    });
  };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await submitAs('198.51.100.7', '000000');
    assert.equal(response.status, 401, `attempt ${attempt}`);
  }
  const locked = await submitAs('198.51.100.7', '417203');
  assert.equal(locked.status, 429, 'the address that failed five times is locked out');
  assert.ok(Number(locked.headers.get('Retry-After')) > 0);

  // Another client (the owner) is NOT locked out and signs in immediately.
  const owner = await submitAs('203.0.113.5', '417203');
  assert.equal(owner.status, 303);

  // Setting the passcode again clears existing per-key lockouts.
  gateway.setPassword(hashPassword('417203'), true);
  const after = await submitAs('198.51.100.7', '417203');
  assert.equal(after.status, 303);
});

test('the door carries what the manager remembers about the access link', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  assert.equal(gateway.getState().opened, false);
  // Signing in is not turning the link on; the manager says when that happens.
  await signIn(base);
  assert.equal(gateway.getState().opened, false);
  gateway.setOpened(true);
  assert.equal(gateway.getState().opened, true);
});

/** A gateway that does reply notifications, with what it was asked written down. */
async function startNotifyingGateway(upstream: Upstream, instance?: () => { id: string; ready: boolean } | null): Promise<{ gateway: AccessGateway; base: string; asked: string[]; subscribed: Map<string, boolean> }> {
  const asked: string[] = [];
  const subscribed = new Map<string, boolean>();
  const replies: GatewayReplies = {
    presence: (page, state) => { asked.push(`presence ${page} ${state}`); },
    reply: async (report) => { asked.push(`reply ${report.title} ${report.key}`); },
    expect: (report) => { asked.push(`expect ${report.title} ${report.chat}`); },
    publicKey: async () => 'BPUBLICKEY',
    preview: async (endpoint) => subscribed.get(endpoint) ?? null,
    setPreview: async (endpoint, preview) => { if (!subscribed.has(endpoint)) return false; subscribed.set(endpoint, preview); return true; },
    anyone: async () => subscribed.size > 0,
    subscribe: async (input) => { asked.push(`subscribe ${input.locale}`); subscribed.set(input.endpoint, true); },
    unsubscribe: async (endpoint) => { subscribed.delete(endpoint); },
    revoked: () => { asked.push('revoked'); },
  };
  const gateway = new AccessGateway({ port: 0, targetPort: upstream.port, logger: () => undefined, replies, ...(instance ? { instance } : {}) });
  gateway.setPassword(hashPassword(PASSWORD));
  const state = await gateway.start(false);
  return { gateway, base: `http://127.0.0.1:${state.port}`, asked, subscribed };
}

/*
 * A phone keeps one SillyTavern page open for days. When another device's data
 * is taken in, SillyTavern starts again on the new files, but that page still
 * holds the old settings and its next save wrote them back over the new ones.
 */
test('a page left open from an earlier run of SillyTavern cannot save over what the next run started on', async (t) => {
  const page = '<!doctype html><html><head><title>SillyTavern</title></head><body>chat</body></html>';
  const upstream = await startUpstream((request, response) => {
    if ((request.url ?? '').startsWith('/api/')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{}'); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page);
  });
  let run: { id: string; ready: boolean } | null = { id: 'first', ready: true };
  const { gateway, base } = await startNotifyingGateway(upstream, () => run);
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const cookie = await signIn(base);
  const save = (from: string | null): Promise<Response> => fetch(`${base}/api/settings/save`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', ...(from ? { 'x-stm-page': from } : {}) }, body: '{}' });
  const current = async (): Promise<unknown> => ((await (await fetch(`${base}/__stm/instance`, { headers: { cookie, 'x-stm-tools': '1' } })).json()) as { instance: unknown }).instance;

  const opened = await fetch(`${base}/`, { headers: { cookie, accept: 'text/html', 'sec-fetch-dest': 'document' } });
  assert.ok((await opened.text()).includes('<script src="/__stm/notify.js" data-instance="first" defer></script>'), 'the page is told which run served it');
  assert.equal((await fetch(`${base}/__stm/instance`, { headers: { cookie } })).status, 403, 'asked only by the page script');
  assert.equal(await current(), 'first');
  assert.equal((await save('first')).status, 200, 'a page from the run that is up saves as before');

  run = { id: 'second', ready: false };
  assert.equal(await current(), null, 'not named while it is still starting, so no page loads into a half-started one');
  assert.equal((await save('first')).status, 200, 'and nothing is refused until it has answered');

  run = { id: 'second', ready: true };
  const reached = upstream.seen.length;
  const refused = await save('first');
  assert.equal(refused.status, 409);
  assert.equal(refused.headers.get('x-stm-stale'), '1', 'which tells the page to load again');
  assert.equal(upstream.seen.length, reached, 'and SillyTavern never sees the old settings');
  assert.equal(await current(), 'second');
  assert.equal((await fetch(`${base}/api/ping`, { headers: { cookie, 'x-stm-page': 'first' } })).status, 200, 'reading is not refused');
  assert.equal((await save(null)).status, 200, 'a client without the script is let through as it always was');
  assert.equal((await save('second')).status, 200, 'a page loaded again saves');

  run = null;
  assert.equal(await current(), null);
  assert.equal((await save('first')).status, 200, 'with no run of the manager’s up, the answer is SillyTavern’s to give');
});

/** Just enough of an element for the cover the script puts over a page. */
interface StubElement { style: { cssText: string }; textContent: string; children: StubElement[]; parent: StubElement | null; [key: string]: unknown }
function stubElement(): StubElement {
  const element: StubElement = {
    style: { cssText: '' }, textContent: '', children: [], parent: null,
    setAttribute: () => undefined,
    appendChild: (child: StubElement) => { child.parent = element; element.children.push(child); return child; },
    remove: () => { if (element.parent) element.parent.children = element.parent.children.filter((other) => other !== element); element.parent = null; },
  };
  return element;
}
function textOf(element: StubElement): string { return [element.textContent, ...element.children.map(textOf)].filter(Boolean).join(' '); }

/** The page script run against a stand-in for a SillyTavern page served by run `first`. */
function scriptedPage(): { fetch: typeof fetch; sent: Array<{ url: string; headers: Headers }>; reloads: () => number; answer: (respond: (url: string) => Response) => void; shown: () => Promise<void>; covered: () => string | null; later: () => Promise<void> } {
  const sent: Array<{ url: string; headers: Headers }> = [];
  let respond = (_url: string): Response => new Response('{}', { status: 200 });
  let reloads = 0;
  const listeners = new Map<string, Array<() => void>>();
  const on = (type: string, listener: () => void): void => { listeners.set(type, [...(listeners.get(type) ?? []), listener]); };
  const body = stubElement();
  // Only the script's own "ask again in a few seconds" is kept; waiting for jQuery is not.
  let soon: (() => void) | null = null;
  const page: Record<string, unknown> = {
    document: { currentScript: { getAttribute: (name: string) => name === 'data-instance' ? 'first' : null }, visibilityState: 'visible', addEventListener: on, createElement: stubElement, body },
    location: { href: 'https://st.example/', origin: 'https://st.example', reload: () => { reloads += 1; } },
    // The Android app's bridge: the reply script stands aside there, and this must not.
    STMApp: {},
    URL, Headers, Response,
    setTimeout: (callback: () => void, ms: number) => { if (ms === 5000) soon = callback; return 1; },
    clearTimeout: () => { soon = null; },
    setInterval: () => 0,
    addEventListener: on,
    fetch: async (input: string | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      sent.push({ url, headers: new Headers(init?.headers) });
      return respond(url);
    },
  };
  page.window = page;
  runInNewContext(NOTIFY_SCRIPT, page);
  const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
  return {
    fetch: page.fetch as typeof fetch,
    sent,
    reloads: () => reloads,
    answer: (next) => { respond = next; },
    shown: async () => { for (const listener of listeners.get('visibilitychange') ?? []) listener(); await settle(); await settle(); },
    covered: () => body.children.length > 0 ? body.children.map(textOf).join(' ') : null,
    later: async () => { const next = soon; soon = null; next?.(); await settle(); await settle(); },
  };
}

test('the page script names its run on its own requests, and loads again when a write is refused as stale', async () => {
  const page = scriptedPage();
  await page.fetch('/api/settings/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(page.sent.at(-1)?.headers.get('x-stm-page'), 'first', 'a request to SillyTavern says which run the page came from');
  assert.equal(page.sent.at(-1)?.headers.get('content-type'), 'application/json', 'and keeps the headers it had');
  await page.fetch('https://api.example.invalid/v1/chat', { method: 'POST' });
  assert.equal(page.sent.at(-1)?.headers.get('x-stm-page'), null, 'nothing is added to a request that leaves the site');
  assert.equal(page.reloads(), 0);

  page.answer(() => new Response('{}', { status: 409 }));
  await page.fetch('/api/chats/save', { method: 'POST', body: '{}' });
  assert.equal(page.reloads(), 0, 'a conflict SillyTavern itself answered is not this');
  page.answer(() => new Response('{}', { status: 409, headers: { 'x-stm-stale': '1' } }));
  await page.fetch('/api/settings/save', { method: 'POST', body: '{}' });
  assert.equal(page.reloads(), 1, 'the door said the page is out of date, so it loads again');
  await page.fetch('/api/settings/save', { method: 'POST', body: '{}' });
  assert.equal(page.reloads(), 1, 'once on its way, it is not asked twice');
});

test('the page script loads again when it is looked at and a newer run is answering', async () => {
  const page = scriptedPage();
  const running = (instance: string | null): void => { page.answer((url) => url === '/__stm/instance' ? Response.json({ instance }) : new Response('{}')); };
  running('first');
  await page.shown();
  running(null);
  await page.shown();
  assert.equal(page.reloads(), 0, 'the same run, or none up yet, leaves the page alone');
  running('second');
  await page.shown();
  assert.equal(page.reloads(), 1, 'a newer run loads the page again');
  assert.equal(page.sent.filter((request) => request.url === '/__stm/instance').every((request) => request.headers.get('x-stm-tools') === '1'), true);
});

test('the page script covers itself while SillyTavern is down, and loads again once it runs here', async () => {
  const page = scriptedPage();
  const stopped = { title: 'Stopped', body: 'SillyTavern is stopped. Start it in SillyTavern Manager; this page will load again on its own.' };
  const answering = (instance: string | null, other: () => Response = () => new Response('{}')): void => {
    page.answer((url) => url === '/__stm/instance' ? Response.json({ instance, down: instance ? null : stopped }) : other());
  };

  answering(null, () => new Response('<p>down</p>', { status: 502, headers: { 'x-stm-down': '1' } }));
  const failed = await page.fetch('/api/chats/save', { method: 'POST', body: '{}' });
  assert.equal(failed.status, 502, 'SillyTavern’s own request still gets its answer');
  await page.later();
  assert.ok(page.covered()?.includes('Stopped'), 'a request the door answered in its place asks why at once, and the page says so');
  assert.equal(page.reloads(), 0);

  await page.later();
  assert.ok(page.covered()?.includes('Stopped'), 'asked again a few seconds on, still the one cover');
  answering('first');
  await page.later();
  assert.equal(page.covered(), null, 'the run that served the page came back: the cover goes and nothing is lost');
  assert.equal(page.reloads(), 0);

  answering(null);
  await page.shown();
  assert.ok(page.covered()?.includes('Stopped'), 'looked at again while stopped, it says so');
  answering('second');
  await page.later();
  assert.equal(page.reloads(), 1, 'started here again: the page loads on the new run');

  const plain = scriptedPage();
  plain.answer((url) => url === '/__stm/instance' ? Response.json({ instance: null }) : new Response('{}', { status: 502 }));
  await plain.fetch('/api/chats/save', { method: 'POST', body: '{}' });
  await plain.shown();
  assert.equal(plain.covered(), null, 'an answer that says nothing about why covers nothing');
});

test('while SillyTavern is not running the door says why: starting or stopped', async (t) => {
  // Nothing listens here: SillyTavern is down.
  const gone = await startUpstream();
  await gone.close();
  let down: GatewayDown | Error = { state: 'stopped' };
  const gateway = new AccessGateway({ port: 0, targetPort: gone.port, logger: () => undefined, instance: () => null, whyDown: async () => { if (down instanceof Error) throw down; return down; } });
  gateway.setPassword(hashPassword(PASSWORD));
  const base = `http://127.0.0.1:${(await gateway.start(false)).port}`;
  t.after(async () => { await gateway.close(); });
  const cookie = await signIn(base);
  const open = (language = 'en'): Promise<Response> => fetch(`${base}/`, { headers: { cookie, accept: 'text/html', 'sec-fetch-dest': 'document', 'accept-language': language } });
  const asked = async (language = 'en'): Promise<unknown> => (await (await fetch(`${base}/__stm/instance`, { headers: { cookie, 'x-stm-tools': '1', 'accept-language': language } })).json());

  const page = await open();
  assert.equal(page.status, 502);
  assert.equal(page.headers.get('x-stm-down'), '1', 'marked, so a page still open asks why');
  const html = await page.text();
  assert.ok(html.includes('SillyTavern is stopped.'), html);
  assert.ok(html.includes('<meta http-equiv="refresh" content="15">'), 'and it is shown again by itself once SillyTavern runs');
  assert.ok((await (await open('vi-VN,vi;q=0.9')).text()).includes('SillyTavern đang dừng.'));
  assert.equal(((await asked()) as { down: { title: string } }).down.title, 'Stopped');
  assert.equal(((await asked('vi')) as { down: { title: string } }).down.title, 'Đã dừng');

  down = { state: 'starting' };
  const starting = await (await open()).text();
  assert.ok(starting.includes('It may still be starting.') && starting.includes('content="5"'), 'on its way up: as before, and looked at again sooner');

  down = new Error('storage unreadable');
  assert.equal(((await asked()) as { down: { title: string } }).down.title, 'Starting', 'a reason that cannot be read is never an error page of its own');
});

test('a SillyTavern page opened through the door carries the reply script, and nothing else is touched', async (t) => {
  const page = '<!doctype html><html><head><title>SillyTavern</title></head><body>chat</body></html>';
  const upstream = await startUpstream((request, response) => {
    if (request.url === '/scripts/templates/welcome.html') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<div>{{welcome}}</div>');
      return;
    }
    // SillyTavern compresses whatever the browser says it can take.
    const zipped = (request.headers['accept-encoding'] ?? '').includes('gzip');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', etag: 'W/"abc"', 'content-length': Buffer.byteLength(page), ...(zipped ? { 'content-encoding': 'identity-but-pretend' } : {}) });
    response.end(page);
  });
  const { gateway, base } = await startNotifyingGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const cookie = await signIn(base);

  const opened = await fetch(`${base}/`, { headers: { cookie, accept: 'text/html', 'sec-fetch-dest': 'document', 'accept-encoding': 'gzip', 'if-none-match': 'W/"abc"' } });
  assert.equal(opened.status, 200);
  const html = await opened.text();
  assert.ok(html.includes('<script src="/__stm/notify.js" defer></script></head>'), 'just before the end of the head');
  assert.equal(opened.headers.get('etag'), null, 'no copy without the script is kept as if it were this one');
  assert.equal(opened.headers.get('cache-control'), 'no-cache');
  assert.equal(Number(opened.headers.get('content-length')), Buffer.byteLength(html));
  const reached = upstream.seen.at(-1)!;
  assert.equal(reached.headers['accept-encoding'], undefined, 'asked for unzipped, so there is something to add it to');
  assert.equal(reached.headers['if-none-match'], undefined);

  const framed = await fetch(`${base}/`, { headers: { cookie, accept: 'text/html', 'sec-fetch-dest': 'iframe' } });
  assert.ok((await framed.text()).includes('/__stm/notify.js'), 'the tools window and the console frame it too');

  const template = await fetch(`${base}/scripts/templates/welcome.html`, { headers: { cookie, accept: '*/*', 'sec-fetch-dest': 'empty' } });
  assert.equal(await template.text(), '<div>{{welcome}}</div>', 'a template SillyTavern fetches is not a page');
  const asset = await fetch(`${base}/`, { headers: { cookie, accept: '*/*', 'sec-fetch-dest': 'empty', 'accept-encoding': 'gzip' } });
  assert.equal(await asset.text(), page);
  assert.equal(upstream.seen.at(-1)!.headers['accept-encoding'], 'gzip', 'and is asked for exactly as the browser asked');
});

test('a door without reply notifications passes SillyTavern pages through untouched', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const cookie = await signIn(base);
  const opened = await fetch(`${base}/`, { headers: { cookie, accept: 'text/html', 'sec-fetch-dest': 'document' } });
  assert.equal(await opened.text(), '<!doctype html><title>SillyTavern</title>');
  assert.equal((await fetch(`${base}/__stm/notify.js`, { headers: { cookie } })).status, 200, 'and its own paths are SillyTavern’s to answer');
});

test('the reply script and its worker are behind the door, and the worker may look after every page', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base } = await startNotifyingGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });

  assert.equal((await fetch(`${base}/__stm/notify.js`)).status, 401);
  const cookie = await signIn(base);
  const script = await fetch(`${base}/__stm/notify.js`, { headers: { cookie } });
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /javascript/u);
  const source = await script.text();
  assert.match(source, /STMApp/u, 'it stays quiet inside the Android app');
  assert.doesNotThrow(() => new Function(source), 'it is a script a browser can run');
  assert.ok(source.includes('Nhận thông báo khi {name} trả lời?') && source.includes('Get a notification when {name} replies?'), 'it asks in either language');
  assert.match(source, /extensionsMenu/u, 'and keeps its switches in SillyTavern’s wand menu');
  const worker = await fetch(`${base}/__stm/notify-sw.js`, { headers: { cookie } });
  assert.equal(worker.headers.get('service-worker-allowed'), '/');
  assert.match(await worker.text(), /showNotification/u);
  assert.equal(upstream.seen.length, 0, 'none of it is SillyTavern’s');
});

test('a page says where it is and what it saw, and subscribes, only with the header and a session', async (t) => {
  const upstream = await startUpstream();
  const { gateway, base, asked, subscribed } = await startNotifyingGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const send = (path: string, cookie: string | null, body: unknown, method = 'POST', header = true) => fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(header ? { 'x-stm-tools': '1' } : {}), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  assert.equal((await send('/__stm/notify/presence', null, { page: 'p1', state: 'hidden' })).status, 401);
  const cookie = await signIn(base);
  assert.equal((await send('/__stm/notify/presence', cookie, { page: 'p1', state: 'hidden' }, 'POST', false)).status, 403, 'a cross-site form cannot');
  assert.equal((await send('/__stm/notify/presence', cookie, { page: 'p1', state: 'asleep' })).status, 400);
  const presence = await send('/__stm/notify/presence', cookie, { page: 'p1', state: 'hidden' });
  assert.deepEqual(await presence.json(), { anyone: false }, 'nobody subscribed yet, so no heartbeat is needed');

  const phone = { endpoint: 'https://push.example/phone', keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') } };
  assert.equal((await send('/__stm/notify/push', cookie, { subscription: { ...phone, endpoint: 'http://push.example/x' } })).status, 400);
  assert.equal((await send('/__stm/notify/push', cookie, { subscription: phone, locale: 'vi' })).status, 201);
  assert.ok(subscribed.has(phone.endpoint));
  const status = await fetch(`${base}/__stm/notify/push?endpoint=${encodeURIComponent(phone.endpoint)}`, { headers: { cookie, 'x-stm-tools': '1' } });
  assert.deepEqual(await status.json(), { publicKey: 'BPUBLICKEY', subscribed: true, preview: true });
  assert.equal((await send('/__stm/notify/push', cookie, { endpoint: 'https://push.example/other', preview: false }, 'PUT')).status, 404);
  assert.equal((await send('/__stm/notify/push', cookie, { endpoint: phone.endpoint, preview: 'no' }, 'PUT')).status, 400);
  assert.equal((await send('/__stm/notify/push', cookie, { endpoint: phone.endpoint, preview: false }, 'PUT')).status, 200);
  assert.equal(subscribed.get(phone.endpoint), false, 'this phone is told who replied, not what they said');
  assert.deepEqual(await (await send('/__stm/notify/presence', cookie, { page: 'p1', state: 'visible' })).json(), { anyone: true });

  assert.equal((await send('/__stm/notify/expect', cookie, { page: 'p1', title: 'Seraphina', key: 'nonsense' })).status, 400);
  assert.equal((await send('/__stm/notify/expect', cookie, { page: 'p1', title: 'Seraphina', name: 'Seraphina', avatar: 'Seraphina.png', key: 'c:Seraphina.png', chat: 'c1' })).status, 202);
  assert.equal((await send('/__stm/notify/reply', cookie, { page: 'p1', title: 'Seraphina', key: 'nonsense' })).status, 400);
  assert.equal((await send('/__stm/notify/reply', cookie, { page: 'p1', title: 'Seraphina', name: 'Seraphina', text: 'Hi', avatar: 'Seraphina.png', key: 'c:Seraphina.png', chat: 'c1' })).status, 202);
  assert.equal((await send('/__stm/notify/push', cookie, { endpoint: phone.endpoint }, 'DELETE')).status, 200);
  assert.equal(subscribed.size, 0);
  assert.deepEqual(asked, ['presence p1 hidden', 'subscribe vi', 'presence p1 visible', 'expect Seraphina c1', 'reply Seraphina c:Seraphina.png']);
  assert.equal(upstream.seen.length, 0);
});

test('every device put out of the door stops hearing replies; the PIN read at start does not', async (t) => {
  const upstream = await startUpstream();
  const { gateway, asked } = await startNotifyingGateway(upstream);
  t.after(async () => { await gateway.close(); await upstream.close(); });
  assert.deepEqual(asked, [], 'setting the PIN a manager starts with is not a change');
  const current = hashPassword('417203');
  gateway.setPassword(current, true);
  assert.deepEqual(asked, ['revoked'], 'a new PIN is');
  gateway.setPassword(current, true);
  assert.deepEqual(asked, ['revoked'], 'the same one restored is not');
  gateway.signOutEveryone();
  assert.deepEqual(asked, ['revoked', 'revoked']);
});

test('an idle text/event-stream reply gets SSE keep-alive comments without altering events', async (t) => {
  const upstream = await startUpstream((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    response.flushHeaders();
    setTimeout(() => {
      response.write('data: {"text":"hello"}\n\n');
      setTimeout(() => {
        response.end('data: [DONE]\n\n');
      }, 110);
    }, 110);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const res = await fetch(`${base}/api/backends/chat-completions/generate`, { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-accel-buffering'), 'no');
  const body = await res.text();
  assert.ok(body.includes(':\n\n'), 'keep-alive comment frames were emitted while upstream was quiet');
  const dataEvents = body
    .split(/\r\n\r\n|\r\r|\n\n/u)
    .filter((block) => block.startsWith('data:'));
  assert.deepEqual(dataEvents, ['data: {"text":"hello"}', 'data: [DONE]']);
});

test('a chunked SSE reply with no Content-Type (as piped by SillyTavern) still gets keep-alive comments', async (t) => {
  const upstream = await startUpstream((_request, response) => {
    // Matches SillyTavern's forwardFetchResponse: status 200, chunked, no Content-Type header.
    response.statusCode = 200;
    response.write('data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n');
    setTimeout(() => {
      response.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      response.end('data: [DONE]\n\n');
    }, 120);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const res = await fetch(`${base}/api/backends/chat-completions/generate`, { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(body.includes(':\n\n'), 'sniffed SSE stream emitted keep-alive comments');
  const dataEvents = body
    .split(/\r\n\r\n|\r\r|\n\n/u)
    .filter((block) => block.startsWith('data:'));
  assert.deepEqual(dataEvents, [
    'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}',
    'data: {"choices":[{"delta":{"content":"hi"}}]}',
    'data: [DONE]',
  ]);
});

test('keep-alive comments are never injected inside a split SSE event', async (t) => {
  const upstream = await startUpstream((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: {"part":');
    setTimeout(() => {
      response.write('"complete"}\n\n');
      setTimeout(() => {
        response.end('data: [DONE]\n\n');
      }, 110);
    }, 110);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const res = await fetch(`${base}/api/backends/chat-completions/generate`, { method: 'POST', headers: { cookie } });
  const body = await res.text();
  assert.ok(body.includes('data: {"part":"complete"}\n\n'), 'the split JSON event stayed intact');
  assert.ok(body.includes(':\n\n'), 'keep-alive resumed after the event boundary');
});

test('non-SSE chunked responses are never altered by SSE keep-alive', async (t) => {
  const upstream = await startUpstream((_request, response) => {
    response.statusCode = 200;
    response.write('{"slow":');
    setTimeout(() => {
      response.end('true}');
    }, 110);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const cookie = await signIn(base);
  const res = await fetch(`${base}/api/backends/chat-completions/generate`, { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '{"slow":true}');
});

const GENERATE = '/api/backends/chat-completions/generate';

/** Asks for a reply the way SillyTavern's page does. */
async function generate(base: string, body: Record<string, unknown>, init: { gzip?: boolean; path?: string } = {}): Promise<Response> {
  const cookie = await signIn(base);
  const text = JSON.stringify({ messages: [{ role: 'user', content: 'say "stream":true please' }], ...body });
  return await fetch(`${base}${init.path ?? GENERATE}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', ...(init.gzip ? { 'content-encoding': 'gzip' } : {}) },
    body: init.gzip ? gzipSync(text) : text,
  });
}

test('a streamed reply is kept alive while SillyTavern has not answered at all', async (t) => {
  let spoke = false;
  const upstream = await startUpstream((request, response) => {
    request.resume();
    spoke = false;
    setTimeout(() => {
      spoke = true;
      response.statusCode = 200;
      response.write('data: {"n":1}\n\n');
      setTimeout(() => response.end('data: [DONE]\n\n'), 110);
    }, 600);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  for (const gzip of [false, true]) {
    const res = await generate(base, { stream: true }, { gzip });
    assert.equal(spoke, false, 'the answer was started before SillyTavern said anything');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/u);
    const body = await res.text();
    assert.ok(body.startsWith(':\n\n'));
    assert.ok(body.indexOf(':\n\n', body.indexOf('data: {"n":1}')) > 0, 'a quiet spell later in the reply is covered too');
    assert.deepEqual(body.split('\n\n').filter((block) => block.startsWith('data:')), ['data: {"n":1}', 'data: [DONE]']);
  }
});

test('a whole reply is kept alive with white space its reader skips', async (t) => {
  const upstream = await startUpstream((request, response) => {
    request.resume();
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"choices":[{"message":{"content":"hi"}}]}');
    }, 130);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const res = await generate(base, { stream: false });
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/u);
  const text = await res.text();
  assert.match(text, /^\n+\{/u);
  assert.deepEqual(JSON.parse(text), { choices: [{ message: { content: 'hi' } }] });
  assert.equal(upstream.seen.at(-1)?.headers['accept-encoding'], undefined, 'a reply that may already have started is asked for unzipped');
});

test('an error that comes after the wait is told inside the answer', async (t) => {
  const answers: Record<string, [number, string, string]> = {
    '/api/backends/chat-completions/generate': [502, 'application/json', '{"error":{"message":"no credit"}}'],
    '/api/backends/text-completions/generate': [500, 'text/plain', 'Bad Gateway'],
  };
  const upstream = await startUpstream((request, response) => {
    request.resume();
    const [status, type, body] = answers[request.url ?? ''] ?? [404, 'text/plain', ''];
    setTimeout(() => { response.writeHead(status, { 'content-type': type }); response.end(body); }, 90);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });

  const streamed = await (await generate(base, { stream: true })).text();
  const event = streamed.split('\n\n').find((block) => block.startsWith('data: ')) ?? '';
  assert.deepEqual(JSON.parse(event.slice(6)), { error: { message: 'no credit' } });
  assert.deepEqual(await (await generate(base, { stream: false })).json(), { error: { message: 'no credit' } });
  assert.deepEqual(await (await generate(base, {}, { path: '/api/backends/text-completions/generate' })).json(), { error: { message: 'Bad Gateway', code: 500 } });
});

test('a reply that SillyTavern drops while it is waited for ends in words', async (t) => {
  const upstream = await startUpstream((request) => { request.resume(); setTimeout(() => request.socket.destroy(), 90); });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const body = await (await generate(base, { stream: false })).json() as { error: { message: string } };
  assert.match(body.error.message, /SillyTavern/u);
});

test('a prompt answer, and any other request, goes through as it came', async (t) => {
  const upstream = await startUpstream((request, response) => {
    request.resume();
    if (request.url === GENERATE) { response.writeHead(401, { 'content-type': 'application/json' }); response.end('{"error":true}'); return; }
    setTimeout(() => { response.writeHead(503, { 'content-type': 'text/plain' }); response.end('busy'); }, 90);
  });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const prompt = await generate(base, { stream: true });
  assert.equal(prompt.status, 401);
  assert.equal(await prompt.text(), '{"error":true}');
  const other = await generate(base, {}, { path: '/api/chats/save' });
  assert.equal(other.status, 503);
  assert.equal(await other.text(), 'busy');
});

test('the request to SillyTavern is dropped when the reader goes away mid-wait', async (t) => {
  let dropped: () => void = () => undefined;
  const gone = new Promise<void>((resolve) => { dropped = resolve; });
  const upstream = await startUpstream((request, response) => { request.resume(); response.once('close', () => dropped()); });
  const { gateway, base } = await startGateway(upstream, { sseKeepAliveMs: 35 });
  t.after(async () => { await gateway.close(); await upstream.close(); });
  const res = await generate(base, { stream: true });
  await res.body?.cancel();
  await gone;
});
