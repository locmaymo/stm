import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { StateStore } from '../src/state.js';
import { hashPassword, verifyPassword } from '../src/password.js';

test('state survives a restart and keeps the identity it was created with', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const first = new StateStore({ paths });
  const created = await first.load();

  const second = new StateStore({ paths });
  const reloaded = await second.load();
  assert.equal(reloaded.installId, created.installId);
  assert.equal(reloaded.createdAt, created.createdAt);
  assert.equal(reloaded.adminPasswordHash, null);
  assert.equal(reloaded.needsReset, false);
});

test('manager password changes persist across a new state store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-password-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const first = new StateStore({ paths });
  await first.load();
  const original = hashPassword('123456');
  assert.equal(await first.saveAdminPassword(original), true);
  const changed = hashPassword('654321');
  assert.equal(await first.changeAdminPassword(changed), true);

  const second = new StateStore({ paths });
  const state = await second.load();
  assert.ok(state.adminPasswordHash);
  assert.equal(verifyPassword('654321', state.adminPasswordHash), true);
  assert.equal(verifyPassword('123456', state.adminPasswordHash), false);
});

test('a legacy state file owned by a cloud account with no password requires reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-legacy-owner-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  await mkdir(paths.state, { recursive: true });
  await writeFile(join(paths.state, 'manager-state.json'), JSON.stringify({
    schemaVersion: 1,
    managerVersion: '1.3.0',
    installId: '8f2b6d60-0d0f-4a5a-9a9c-6f4a2f1c0b11',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    adminPasswordHash: null,
    setupAcceptedAt: '2026-01-01T00:00:00.000Z',
    termsVersion: '2026-01-01',
    telemetryNoticeVersion: '2026-01-01',
    ownerAccountId: 'cf-owner-id',
    ownerAccountName: 'Personal',
  }), 'utf8');

  const store = new StateStore({ paths });
  const loaded = await store.load();
  assert.equal(loaded.adminPasswordHash, null);
  assert.equal(loaded.needsReset, true);
  assert.equal(await store.saveFirstAdminPassword(hashPassword('stranger-pass')), false);

  // Legacy owner keys are dropped when rewritten, while needsReset stays true.
  const raw = await readFile(join(paths.state, 'manager-state.json'), 'utf8');
  assert.equal(raw.includes('ownerAccountId'), false);
  const reloaded = await new StateStore({ paths }).load();
  assert.equal(reloaded.needsReset, true);
});

test('writes keep a spare copy in .bak and recover from a corrupt primary file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-bak-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const first = new StateStore({ paths });
  await first.load();
  await first.setAdminPassword(hashPassword('secret-1'));
  await first.setAutoStartSillyTavern(false);

  // Corrupt the primary file; .bak still holds the valid state with the password.
  const statePath = join(paths.state, 'manager-state.json');
  await writeFile(statePath, '{not valid json', 'utf8');

  const recovered = await new StateStore({ paths }).load();
  assert.ok(recovered.adminPasswordHash && verifyPassword('secret-1', recovered.adminPasswordHash));
  assert.equal(recovered.needsReset, false);

  const files = await readdir(paths.state);
  assert.ok(files.some((name) => name.startsWith('manager-state.json.corrupt-')), 'damaged file is moved aside');
});

test('the spare copy is never one password behind', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-bak-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const statePath = join(paths.state, 'manager-state.json');
  const store = new StateStore({ paths });
  await store.load();
  await store.setAdminPassword(hashPassword('secret-1'));
  await writeFile(statePath, '{not valid json', 'utf8');
  const claimed = await new StateStore({ paths }).load();
  assert.ok(claimed.adminPasswordHash, 'damaged right after its first password, a manager is not open to whoever comes next');

  const again = new StateStore({ paths });
  await again.load();
  await again.setAdminPassword(hashPassword('secret-2'));
  await writeFile(statePath, '{not valid json', 'utf8');
  const changed = await new StateStore({ paths }).load();
  assert.ok(changed.adminPasswordHash && verifyPassword('secret-2', changed.adminPasswordHash));
  assert.equal(verifyPassword('secret-1', changed.adminPasswordHash), false, 'nor does the password before it come back');
});

test('when both state and backup are unreadable, fresh state requires reset unless app token is set', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-both-corrupt-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  await mkdir(paths.state, { recursive: true });
  await writeFile(join(paths.state, 'manager-state.json'), '{broken', 'utf8');
  await writeFile(join(paths.state, 'manager-state.json.bak'), '{also-broken', 'utf8');

  const noApp = await new StateStore({ paths }).load({ needsResetOnCorrupt: true });
  assert.equal(noApp.adminPasswordHash, null);
  assert.equal(noApp.needsReset, true);

  const appRoot = await mkdtemp(join(tmpdir(), 'stm-state-both-corrupt-app-'));
  const appPaths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: appRoot } });
  await mkdir(appPaths.state, { recursive: true });
  await writeFile(join(appPaths.state, 'manager-state.json'), '{broken', 'utf8');
  await writeFile(join(appPaths.state, 'manager-state.json.bak'), '{also-broken', 'utf8');

  const withApp = await new StateStore({ paths: appPaths }).load({ needsResetOnCorrupt: false });
  assert.equal(withApp.adminPasswordHash, null);
  assert.equal(withApp.needsReset, false);
});

test('what STM adds to SillyTavern is on until it is turned off, and stays off', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-state-extras-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const first = new StateStore({ paths });
  assert.deepEqual((await first.load()).extras, { promptTools: true, button: true, telemetry: true });
  assert.deepEqual(await first.setExtras({ button: false }), { promptTools: true, button: false, telemetry: true });
  assert.deepEqual((await new StateStore({ paths }).load()).extras, { promptTools: true, button: false, telemetry: true });
});
