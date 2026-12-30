import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SCOPES } from '../../cloudflare/src/index.js';
import type { Profile } from '../../contracts/src/index.js';
import { getPlatformPaths } from '../../platform/src/index.js';
import { CloudflareConnection, R2Error, R2Manager } from '../src/index.js';
import { hashFile } from '../src/sync.js';
import { fakeCloudflare, type FakeCloudflareState } from './cloudflare-fake.js';

const BUCKET = 'sillytavern-manager-backup';

async function connected(overrides: Partial<FakeCloudflareState> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'stm-cloud-usage-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const cloudflare = await fakeCloudflare(overrides);
  // The Worker in these tests checks timestamps against the real clock.
  const clock = { now: Date.now() };
  const connection = new CloudflareConnection({ paths, client: { clientId: 'c', redirectUri: 'http://localhost:7860/oauth/cloudflare/callback', scopes: Object.values(DEFAULT_SCOPES) }, fetchImpl: cloudflare.fetchImpl, now: () => clock.now, sleep: async () => undefined });
  const url = new URL(connection.beginConnect('http://localhost:7860'));
  await connection.completeConnect({ state: url.searchParams.get('state') ?? '', code: 'good-code' });
  const manager = new R2Manager({ paths, env: {}, cloudflare: connection, logger: () => undefined, now: () => new Date(clock.now) });
  await manager.update({ mode: 'cloudflare', enabled: true });
  const graphqlCalls = () => cloudflare.state.calls.filter((call) => call === 'api POST /graphql').length;
  return { root, manager, cloudflare, clock, graphqlCalls };
}

function profile(): Profile {
  return { id: 'profile-1', name: 'Default', installationId: 'i', runtimePath: '/r', configPath: '/r/config.yaml', dataPath: '/r/data', layout: 'data', active: true, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', activatedAt: null };
}

test('what Cloudflare sees in the bucket counts against the ceiling, is cached for fifteen minutes, and analytics being down never stops a backup', async () => {
  const { manager, cloudflare, root, clock, graphqlCalls } = await connected();
  await manager.update({ maxStorageBytes: 5 * 1024 * 1024 });
  cloudflare.state.analytics.storage = [{ max: { objectCount: 9_000, payloadSize: 6 * 1024 * 1024, metadataSize: 0 }, dimensions: { datetime: '2026-09-16T11:50:00Z', bucketName: BUCKET } }];
  const path = join(root, 'chat.jsonl');
  await writeFile(path, 'hello');
  const file = await hashFile('chats/chat.jsonl', path);
  assert.ok(file);
  const run = () => manager.syncProfile({ profile: profile(), sources: [{ file, path }], fingerprint: String(Math.random()) });
  // This manager has written nothing, but another machine filled the bucket.
  await assert.rejects(run(), (error: unknown) => error instanceof R2Error && error.code === 'r2_storage_ceiling');
  assert.equal(graphqlCalls(), 1);

  // Within 15 minutes, the cached analytics result is reused without another GraphQL query.
  clock.now += 10 * 60 * 1000;
  await assert.rejects(run(), (error: unknown) => error instanceof R2Error && error.code === 'r2_storage_ceiling');
  assert.equal(graphqlCalls(), 1);

  const other = await connected({ analytics: { operations: [], storage: [], failing: true } });
  const otherPath = join(other.root, 'chat.jsonl');
  await writeFile(otherPath, 'hello');
  const otherFile = await hashFile('chats/chat.jsonl', otherPath);
  assert.ok(otherFile);
  const result = await other.manager.syncProfile({ profile: profile(), sources: [{ file: otherFile, path: otherPath }], fingerprint: 'x' });
  assert.equal(result.fileCount, 1);
});
