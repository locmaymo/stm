import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeState, DEFAULT_SCOPES } from '../../cloudflare/src/index.js';
import { isLogEvent, type LogLine } from '../../contracts/src/index.js';
import { getPlatformPaths } from '../../platform/src/index.js';
import { CloudflareConnection } from '../src/cloudflare-connection.js';
import { R2Manager } from '../src/index.js';
import { R2Error, type Billing } from '../src/store.js';
import { ACCOUNT_ID, fakeCloudflare, OTHER_ACCOUNT_ID, type FakeCloudflareState } from './cloudflare-fake.js';
import { MemoryBucket } from '../../cloudflare/test/worker-harness.js';

const CLIENT = { clientId: 'client-1', redirectUri: 'https://stm.example.com/oauth/cloudflare/callback', scopes: Object.values(DEFAULT_SCOPES) };

async function setup(overrides: Partial<FakeCloudflareState> = {}, options: { root?: string; clock?: { now: number }; logger?: (line: LogLine) => void } = {}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'stm-cf-connection-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const cloudflare = await fakeCloudflare(overrides);
  const clock = options.clock ?? { now: Date.now() };
  const make = () => new CloudflareConnection({ paths, client: CLIENT, fetchImpl: cloudflare.fetchImpl, now: () => clock.now, sleep: async () => undefined, ...(options.logger ? { logger: options.logger } : {}) });
  return { root, paths, cloudflare, clock, connection: make(), make };
}

async function connect(connection: CloudflareConnection): Promise<Awaited<ReturnType<CloudflareConnection['completeConnect']>>> {
  const url = new URL(connection.beginConnect('https://tunnel.example.com/panel'));
  return await connection.completeConnect({ state: url.searchParams.get('state') ?? '', code: 'good-code' });
}

test('connecting with one account sets up the bucket and keeps only the refresh token on disk', async () => {
  const { connection, cloudflare, paths } = await setup();
  const url = new URL(connection.beginConnect('https://tunnel.example.com/panel'));
  assert.equal(decodeState(url.searchParams.get('state') ?? '')?.returnOrigin, 'https://tunnel.example.com');
  const status = await connection.completeConnect({ state: url.searchParams.get('state') ?? '', code: 'good-code' });
  assert.equal(status.state, 'connected');
  assert.deepEqual(status.account, { id: ACCOUNT_ID, name: 'Personal' });
  assert.equal(status.bucket, 'sillytavern-manager-backup');
  assert.equal(status.analyticsGranted, true);
  assert.ok(cloudflare.state.buckets.has('sillytavern-manager-backup'));

  const file = join(paths.state, 'cloudflare-connection.json');
  const saved = await readFile(file, 'utf8');
  assert.match(saved, /"refreshToken": "refresh-1"/u);
  assert.doesNotMatch(saved, /access-1/u);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test('a callback for a sign-in this manager did not start, or a denied one, is refused', async () => {
  const { connection } = await setup();
  connection.beginConnect('http://localhost:7860');
  await assert.rejects(connection.completeConnect({ state: 'forged', code: 'good-code' }), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_state_mismatch');
  const url = new URL(connection.beginConnect('http://localhost:7860'));
  await assert.rejects(connection.completeConnect({ state: url.searchParams.get('state') ?? '', error: 'access_denied' }), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_authorization_denied');
  // A state is good once.
  await assert.rejects(connection.completeConnect({ state: url.searchParams.get('state') ?? '', code: 'good-code' }), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_state_mismatch');
  assert.equal((await connection.status()).state, 'disconnected');
});

/*
 * A console reachable at more than one address is usually open at more than
 * one of them. There was one slot for a sign-in in flight, so the tab that
 * pressed the button second cancelled the first, and the first came back to
 * "started somewhere else" while the second was let in.
 */
test('a sign-in started in one tab still finishes after another tab starts its own', async () => {
  const { connection } = await setup();
  const first = new URL(connection.beginConnect('http://127.0.0.1:7860', 'signIn'));
  const second = new URL(connection.beginConnect('https://stm.acme.workers.dev', 'signIn'));
  const firstState = first.searchParams.get('state') ?? '';
  const secondState = second.searchParams.get('state') ?? '';
  // Both are still ours, and each still knows what it was started for.
  assert.equal(connection.pendingPurpose(firstState), 'signIn');
  assert.equal(connection.pendingPurpose(secondState), 'signIn');
  assert.equal(connection.pendingPurpose('not-one-of-ours'), null);
  // The tab that started first comes back first, and is let in.
  assert.equal((await connection.completeConnect({ state: firstState, code: 'good-code' })).state, 'connected');
  // Spending one does not spend the other, and a state is still good only once.
  assert.equal(connection.pendingPurpose(secondState), 'signIn');
  await assert.rejects(connection.completeConnect({ state: firstState, code: 'good-code' }), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_state_mismatch');
});

test('a sign-in left unfinished stops being answerable once it has run out of time', async () => {
  const clock = { now: Date.UTC(2026, 0, 1) };
  const { connection } = await setup({}, { clock });
  const stale = new URL(connection.beginConnect('http://127.0.0.1:7860', 'signIn'));
  const state = stale.searchParams.get('state') ?? '';
  clock.now += 11 * 60 * 1000;
  assert.equal(connection.pendingPurpose(state), null);
  await assert.rejects(connection.completeConnect({ state, code: 'good-code' }), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_state_mismatch');
});

test('with several accounts the user chooses, and only an offered account can be chosen', async () => {
  const { connection, cloudflare } = await setup({ accounts: [{ id: ACCOUNT_ID, name: 'Personal' }, { id: OTHER_ACCOUNT_ID, name: 'Team' }] });
  const status = await connect(connection);
  assert.equal(status.state, 'choose_account');
  assert.deepEqual(status.accounts.map((account) => account.name), ['Personal', 'Team']);
  assert.equal(cloudflare.state.buckets.size, 0);
  await assert.rejects(connection.chooseAccount('00000000000000000000000000000000'), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_unknown_account');
  assert.equal((await connection.chooseAccount(OTHER_ACCOUNT_ID)).account?.name, 'Team');
});

test('the buckets in the account are offered, and backups follow the one chosen', async () => {
  const { connection, cloudflare } = await setup();
  await connect(connection);
  cloudflare.state.buckets.set('stm', new MemoryBucket());
  assert.deepEqual((await connection.listBuckets()).map((bucket) => bucket.name).sort(), ['sillytavern-manager-backup', 'stm']);

  await assert.rejects(connection.chooseBucket('not-here'), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_unknown_bucket');
  const status = await connection.chooseBucket('stm');
  assert.equal(status.bucket, 'stm');
  assert.equal((await connection.target())?.bucket, 'stm');

  // The Worker was bound to the bucket chosen with the account; the next
  // request has to reach the new one, which means deploying again.
  const store = connection.objectStore(() => undefined);
  await store.putObject('sillytavern-manager/blobs/a', new Uint8Array([7]), 'application/octet-stream');
  assert.equal(cloudflare.state.deployed, 'stm');
  assert.equal([...(cloudflare.state.buckets.get('stm')?.objects.keys() ?? [])].length, 1);
});

test('backups go through the Worker, which is deployed and keyed on first use', async () => {
  const { connection, cloudflare } = await setup();
  await connect(connection);
  const billed: Billing[] = [];
  const store = connection.objectStore((billing) => billed.push(billing));
  await store.putObject('sillytavern-manager/blobs/a', new Uint8Array([1, 2]), 'application/octet-stream');
  assert.deepEqual([...(await store.getObject('sillytavern-manager/blobs/a'))], [1, 2]);
  assert.equal((await store.listObjects('sillytavern-manager/', 10)).objects.length, 1);
  assert.equal(cloudflare.state.deployed, 'sillytavern-manager-backup');
  assert.ok(cloudflare.state.calls.some((call) => call.startsWith('worker PUT /v1/o/')));
  assert.ok(!cloudflare.state.calls.some((call) => call.includes('/objects/')), 'no object went over the REST API');
  assert.deepEqual(billed, ['charged', 'read', 'charged']);
  const status = await connection.status();
  assert.equal(status.dataPath, 'worker');
  assert.equal(status.restReason, null);
});

test('without the Workers scope, backups go over REST and say why', async () => {
  const { connection, cloudflare } = await setup({ grantedScopes: ['workers-r2.read', 'workers-r2.write', 'workers-r2-bucket-item.read', 'workers-r2-bucket-item.write', 'offline_access'] });
  await connect(connection);
  const store = connection.objectStore(() => undefined);
  await store.putObject('sillytavern-manager/blobs/a', new Uint8Array([3]), 'application/octet-stream');
  assert.deepEqual([...(await store.getObject('sillytavern-manager/blobs/a'))], [3]);
  assert.equal(cloudflare.state.deployed, null);
  const status = await connection.status();
  assert.equal(status.dataPath, 'rest');
  assert.equal(status.restReason, 'workers_not_granted');
  assert.equal(status.analyticsGranted, false);
});

/**
 * Moves time for the manager and the Worker together.
 *
 * The Worker running in these tests reads the real clock to check a request's
 * timestamp, so a clock only the manager could see would look like skew to it.
 */
function sharedClock(context: { mock: { timers: { enable(options: { apis: ['Date']; now: number }): void; setTime(milliseconds: number): void } } }): { readonly now: number; advance(milliseconds: number): void } {
  let current = Date.now();
  context.mock.timers.enable({ apis: ['Date'], now: current });
  return {
    get now() { return current; },
    advance(milliseconds: number) { current += milliseconds; context.mock.timers.setTime(current); },
  };
}

test('when workers.dev cannot be reached, data goes over REST until the Worker is tried again an hour later', async (context) => {
  const time = sharedClock(context);
  const { connection, cloudflare } = await setup({ workersDevBlocked: true }, { clock: time });
  await connect(connection);
  const store = connection.objectStore(() => undefined);
  await store.putObject('sillytavern-manager/blobs/a', new Uint8Array([4]), 'application/octet-stream');
  let status = await connection.status();
  assert.equal(status.dataPath, 'rest');
  assert.equal(status.restReason, 'worker_unavailable');
  assert.match(status.lastError ?? '', /slower REST API/u);

  cloudflare.state.workersDevBlocked = false;
  await store.getObject('sillytavern-manager/blobs/a');
  assert.equal((await connection.status()).dataPath, 'rest');
  time.advance(60 * 60 * 1000 + 1);
  await store.getObject('sillytavern-manager/blobs/a');
  status = await connection.status();
  assert.equal(status.dataPath, 'worker');
});

test('an expired access token is refreshed once for requests side by side, and the rotated token is saved first', async () => {
  const { connection, cloudflare, clock, paths } = await setup({ expiresIn: 120 });
  await connect(connection);
  const store = connection.objectStore(() => undefined);
  clock.now += 120_000;
  cloudflare.state.calls.length = 0;
  await Promise.all([1, 2, 3].map(async (index) => await store.putObject(`sillytavern-manager/blobs/${index}`, new Uint8Array([index]), 'application/octet-stream')));
  assert.equal(cloudflare.state.calls.filter((call) => call === 'oauth refresh_token').length, 1);
  assert.match(await readFile(join(paths.state, 'cloudflare-connection.json'), 'utf8'), new RegExp(`"refreshToken": "${cloudflare.state.refreshToken ?? ''}"`, 'u'));
});

test('a restarted manager carries on from the saved grant with a fresh Worker key', async () => {
  const first = await setup();
  await connect(first.connection);
  await first.connection.objectStore(() => undefined).putObject('sillytavern-manager/blobs/a', new Uint8Array([5]), 'application/octet-stream');
  const keyBefore = first.cloudflare.state.secrets.get([...first.cloudflare.state.secrets.keys()][0] ?? '');

  const restarted = first.make();
  assert.equal((await restarted.status()).state, 'connected');
  assert.deepEqual([...(await restarted.objectStore(() => undefined).getObject('sillytavern-manager/blobs/a'))], [5]);
  assert.equal(first.cloudflare.state.secrets.size, 1, 'the same installation keeps one key');
  assert.notEqual(first.cloudflare.state.secrets.values().next().value, keyBefore);
});

test('the Worker key is rotated after a day', async (context) => {
  const time = sharedClock(context);
  const { connection, cloudflare } = await setup({}, { clock: time });
  await connect(connection);
  const store = connection.objectStore(() => undefined);
  await store.putObject('sillytavern-manager/blobs/a', new Uint8Array([6]), 'application/octet-stream');
  const before = [...cloudflare.state.secrets.values()][0];
  time.advance(24 * 60 * 60 * 1000 + 1);
  await store.getObject('sillytavern-manager/blobs/a');
  assert.notEqual([...cloudflare.state.secrets.values()][0], before);
});

test('a revoked grant asks for a reconnect instead of failing every backup', async () => {
  const logged: LogLine[] = [];
  const { connection, cloudflare, clock } = await setup({ expiresIn: 120 }, { logger: (line) => logged.push(line) });
  await connect(connection);
  cloudflare.state.refreshToken = 'revoked-in-dashboard';
  clock.now += 120_000;
  await assert.rejects(connection.objectStore(() => undefined).putObject('sillytavern-manager/x', new Uint8Array([1]), 'application/octet-stream'), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_reconnect_required');
  const status = await connection.status();
  assert.equal(status.state, 'reconnect_required');
  assert.deepEqual(status.account, { id: ACCOUNT_ID, name: 'Personal' });
  assert.ok(logged.some((line) => isLogEvent(line) && line.code === 'r2.cloudSignedOut' && line.params?.provider === 'Cloudflare'));
  // Reconnecting to the same account keeps its bucket without asking.
  assert.equal((await connect(connection)).state, 'connected');
});

test('disconnecting removes this installation\'s Worker key and only revokes when revoke: true', async () => {
  const { connection, cloudflare, paths } = await setup();
  await connect(connection);
  await connection.objectStore(() => undefined).putObject('sillytavern-manager/blobs/a', new Uint8Array([7]), 'application/octet-stream');
  assert.equal(cloudflare.state.secrets.size, 1);
  const refresh = cloudflare.state.refreshToken;
  // Default disconnect does not revoke the grant, so another machine is unaffected.
  assert.deepEqual(await connection.disconnect(), { revoked: false, workerKeyRemoved: true, workerRemoved: true });
  assert.equal(cloudflare.state.secrets.size, 0);
  assert.equal(cloudflare.state.deployed, null, 'the backup Worker is gone from the account');
  assert.deepEqual(cloudflare.state.revoked, []);
  assert.equal((await connection.status()).state, 'disconnected');
  assert.doesNotMatch(await readFile(join(paths.state, 'cloudflare-connection.json'), 'utf8'), /refresh-/u);
  await assert.rejects(connection.objectStore(() => undefined).getObject('sillytavern-manager/blobs/a'), (error: unknown) => error instanceof R2Error && error.code === 'r2_not_configured');
  assert.ok(refresh);

  // Reconnect and disconnect with revoke: true -> grant is revoked.
  await connect(connection);
  await connection.objectStore(() => undefined).putObject('sillytavern-manager/blobs/b', new Uint8Array([8]), 'application/octet-stream');
  const nextRefresh = cloudflare.state.refreshToken;
  assert.deepEqual(await connection.disconnect({ revoke: true }), { revoked: true, workerKeyRemoved: true, workerRemoved: true });
  assert.deepEqual(cloudflare.state.revoked, [nextRefresh]);
});

test('two machines on one Cloudflare account keep each other\'s Worker keys and can disconnect independently', async () => {
  const { cloudflare, clock } = await setup();
  const makeMachine = async (label: string) => {
    const root = await mkdtemp(join(tmpdir(), `stm-cf-multi-${label}-`));
    const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
    const conn = new CloudflareConnection({ paths, client: CLIENT, fetchImpl: cloudflare.fetchImpl, now: () => clock.now, sleep: async () => undefined });
    const r2 = new R2Manager({ paths, env: {}, logger: () => undefined, fetchImpl: cloudflare.fetchImpl, cloudflare: conn, installationLabel: label, now: () => new Date(clock.now) });
    await connect(conn);
    await r2.update({ mode: 'cloudflare', enabled: true });
    return { conn, r2 };
  };
  const first = await makeMachine('desk');
  const second = await makeMachine('laptop');

  await first.conn.objectStore(() => undefined).putObject('sillytavern-manager/blobs/first', new Uint8Array([1]), 'application/octet-stream');
  await second.conn.objectStore(() => undefined).putObject('sillytavern-manager/blobs/second', new Uint8Array([2]), 'application/octet-stream');
  assert.equal(cloudflare.state.secrets.size, 2);

  // Both machines still read through the Worker.
  assert.deepEqual([...(await first.conn.objectStore(() => undefined).getObject('sillytavern-manager/blobs/second'))], [2]);
  assert.deepEqual([...(await second.conn.objectStore(() => undefined).getObject('sillytavern-manager/blobs/first'))], [1]);

  // Disconnecting the first removes only its key and leaves the Worker for the second.
  assert.deepEqual(await first.conn.disconnect(), { revoked: false, workerKeyRemoved: true, workerRemoved: false });
  assert.equal(cloudflare.state.secrets.size, 1);
  assert.equal(cloudflare.state.deployed, 'sillytavern-manager-backup');
  assert.deepEqual([...(await second.conn.objectStore(() => undefined).getObject('sillytavern-manager/blobs/first'))], [1]);
  assert.equal((await second.r2.inspect()).ok, true);
});

test('legacy displacedBy in cloudflare-connection.json is treated as reconnect_required', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-cf-legacy-'));
  await mkdir(join(root, 'state'), { recursive: true });
  await writeFile(join(root, 'state', 'cloudflare-connection.json'), JSON.stringify({
    schemaVersion: 1, installationKeyId: 'abcdef0123456789', refreshToken: null, scopes: [],
    account: { id: ACCOUNT_ID, name: 'Personal' }, bucket: { name: 'sillytavern-manager-backup', jurisdiction: 'default' },
    connectedAt: null, reconnectRequired: false, lastError: 'displaced', problem: null, displacedBy: 'studio',
  }));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const { cloudflare } = await setup({}, { root });
  const conn = new CloudflareConnection({ paths, client: CLIENT, fetchImpl: cloudflare.fetchImpl, sleep: async () => undefined });
  const status = await conn.status();
  assert.equal(status.state, 'reconnect_required');
  assert.equal(status.displacedBy, null);
});

test('an account that has never turned R2 on says so, and stays where it can be changed', async () => {
  /*
   * The sign-in worked and every permission asked for was granted. There is
   * simply no R2 on this account to put a bucket in, and Cloudflare says so
   * with a code of its own. Told apart from every other refusal because it is
   * the only one the reader fixes in a minute, on a page the panel links to.
   */
  const { connection } = await setup({ r2Enabled: false, accounts: [{ id: ACCOUNT_ID, name: 'Personal' }, { id: OTHER_ACCOUNT_ID, name: 'Team' }] });
  const offered = await connect(connection);
  assert.equal(offered.state, 'choose_account');
  await assert.rejects(connection.chooseAccount(ACCOUNT_ID), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_r2_not_enabled');

  const status = await connection.status();
  assert.equal(status.problem, 'r2_not_enabled');
  // Still on the account picker, with the account that was picked remembered
  // and the others still offered: the reader is coming back here after turning
  // R2 on, and may want to try the other account instead.
  assert.equal(status.state, 'choose_account');
  assert.equal(status.account?.name, 'Personal');
  assert.deepEqual(status.accounts.map((account) => account.name), ['Personal', 'Team']);
  assert.equal(status.bucket, null);
});

test('turning R2 on and choosing again clears the refusal', async () => {
  const { connection, cloudflare } = await setup({ r2Enabled: false });
  /*
   * One account, so signing in picks it without asking - and the refusal
   * arrives as the sign-in itself failing rather than at a picker. The grant is
   * kept either way: it was given, it works, and the only thing missing is on
   * Cloudflare's side. What the reader comes back to is an account already
   * chosen, waiting to be tried again.
   */
  await assert.rejects(connect(connection), (error: unknown) => error instanceof R2Error && error.code === 'cloudflare_r2_not_enabled');
  const refused = await connection.status();
  assert.equal(refused.problem, 'r2_not_enabled');
  assert.equal(refused.state, 'choose_account');
  assert.equal(refused.account?.id, ACCOUNT_ID);

  cloudflare.state.r2Enabled = true;
  const status = await connection.chooseAccount(ACCOUNT_ID);
  assert.equal(status.state, 'connected');
  assert.equal(status.problem, null);
  assert.equal(status.bucket, 'sillytavern-manager-backup');
});
