import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, utimes, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { BackupHealth, BackupManifest, Job, KeptData } from '../../../packages/contracts/src/index.js';
import { ZipWriter } from '../../../packages/backup/src/index.js';
import { getPlatformPaths } from '../../../packages/platform/src/index.js';
import { R2Manager } from '../../../packages/r2/src/index.js';
import { startManagerServer, type ManagerServer } from '../src/server.js';
import { StateStore } from '../src/state.js';
import { withPause } from './fake-supervisor.js';

interface JsonResponse {
  readonly status: number;
  readonly body: unknown;
  readonly cookie?: string;
}

async function req(
  port: number,
  method: string,
  path: string,
  options: { readonly body?: unknown; readonly cookie?: string; readonly csrf?: string } = {},
): Promise<JsonResponse> {
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  return await new Promise((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(options.csrf ? { 'x-csrf-token': options.csrf } : {}),
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const setCookie = response.headers['set-cookie']?.[0];
        const cookie = setCookie ? setCookie.split(';')[0] : undefined;
        let body: unknown = text;
        try { body = text ? JSON.parse(text) : null; } catch { /* leave as text */ }
        resolve({ status: response.statusCode ?? 0, body, ...(cookie ? { cookie } : {}) });
      });
    });
    request.on('error', reject);
    if (payload !== undefined) request.end(payload);
    else request.end();
  });
}

async function signIn(server: ManagerServer): Promise<{ readonly cookie: string; readonly csrf: string }> {
  const login = await req(server.port, 'POST', '/api/v1/auth/login', { body: { password: 'test-password-123' } });
  assert.equal(login.status, 200);
  const csrf = (login.body as { session: { csrfToken: string } }).session.csrfToken;
  assert.ok(login.cookie);
  return { cookie: login.cookie, csrf };
}

async function waitForJob(server: ManagerServer, auth: { readonly cookie: string }, jobId: string): Promise<Job> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const res = await req(server.port, 'GET', `/api/v1/jobs/${encodeURIComponent(jobId)}`, { cookie: auth.cookie });
    assert.equal(res.status, 200);
    const job = res.body as Job;
    if (job.state !== 'running' && job.state !== 'queued') return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`job ${jobId} did not finish in time`);
}

async function seedActiveProfile(server: ManagerServer, root: string): Promise<{ readonly runtimePath: string; readonly dataRoot: string }> {
  const runtimePath = join(root, 'runtime-1');
  await mkdir(join(runtimePath, 'public', 'scripts', 'extensions', 'third-party'), { recursive: true });
  await writeFile(join(runtimePath, 'config.yaml'), 'port: 8002\n', 'utf8');
  const profile = await server.profiles.create({ name: 'Main', layout: 'data', installationId: 'install-1', runtimePath });
  await server.profiles.activate(profile.id);
  const dataRoot = await server.backups.dataRoot(profile);
  await mkdir(join(dataRoot, 'chats', 'Aria'), { recursive: true });
  await writeFile(join(dataRoot, 'settings.json'), '{"theme":"dark"}', 'utf8');
  await writeFile(join(dataRoot, 'chats', 'Aria', 'one.jsonl'), '{"mes":"hi"}\n', 'utf8');
  return { runtimePath, dataRoot };
}

test('manual cloud backup failure reports store errorCode on job and backups/health, and subsequent success clears it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-loi-cloud-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const staticRoot = join(root, 'panel');
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, 'index.html'), '<!doctype html>', 'utf8');

  let mode: 'full' | 'ok' = 'full';
  const objects = new Map<string, Buffer>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = init?.method ?? 'GET';
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
    if (mode === 'full' && method === 'PUT') {
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><Error><Code>InsufficientStorage</Code><Message>Bucket full for AKIASECRET</Message></Error>',
        { status: 507 },
      );
    }
    if (method === 'GET' && url.searchParams.get('list-type') === '2') {
      return new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>', { status: 200 });
    }
    if (method === 'PUT') {
      objects.set(key, Buffer.from(await new Response(init?.body ?? null).arrayBuffer()));
      return new Response('', { status: 200 });
    }
    if (method === 'GET') {
      const body = objects.get(key);
      return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    }
    return new Response(null, { status: 204 });
  };

  const r2 = new R2Manager({ paths, env: {}, logger: () => undefined, fetchImpl });
  const server = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    store: new StateStore({ paths }),
    env: { STM_ADMIN_PASSWORD: 'test-password-123' },
    secureCookies: false,
    accessPort: 0,
    staticRoot,
    r2,
    logger: () => undefined,
  });

  try {
    await seedActiveProfile(server, root);
    await r2.update({
      endpoint: 'https://storage.example',
      bucket: 'test-bucket',
      accessKeyId: 'AKIASECRET',
      secretAccessKey: 'SECRETKEY',
      enabled: true,
    });
    const auth = await signIn(server);

    // 1. Failed manual cloud backup sets job.errorCode without XML, and warns in /backups/health.
    const failedStart = await req(server.port, 'POST', '/api/v1/r2/sync', { cookie: auth.cookie, csrf: auth.csrf });
    assert.equal(failedStart.status, 202);
    const failedJob = await waitForJob(server, auth, (failedStart.body as { jobId: string }).jobId);
    assert.equal(failedJob.state, 'failed');
    assert.equal(failedJob.errorCode, 'store_full');
    assert.ok(failedJob.error && !failedJob.error.includes('<Error>') && !failedJob.error.includes('AKIASECRET'));

    const healthAfterFail = await req(server.port, 'GET', '/api/v1/backups/health', { cookie: auth.cookie });
    assert.equal(healthAfterFail.status, 200);
    const health = healthAfterFail.body as BackupHealth;
    assert.equal(health.trouble?.code, 'failing');
    assert.equal(health.trouble?.errorCode, 'store_full');

    // 2. Subsequent successful manual cloud backup clears the warning.
    mode = 'ok';
    const okStart = await req(server.port, 'POST', '/api/v1/r2/sync', { cookie: auth.cookie, csrf: auth.csrf });
    assert.equal(okStart.status, 202);
    const okJob = await waitForJob(server, auth, (okStart.body as { jobId: string }).jobId);
    assert.equal(okJob.state, 'succeeded');

    const healthAfterOk = await req(server.port, 'GET', '/api/v1/backups/health', { cookie: auth.cookie });
    assert.equal(healthAfterOk.status, 200);
    assert.equal((healthAfterOk.body as BackupHealth).trouble, null);
  } finally {
    await server.close();
  }
});

test('GET /api/v1/backups/kept reports changedSince false before chatting and true after writing a chat', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-loi-kept-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const staticRoot = join(root, 'panel');
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, 'index.html'), '<!doctype html>', 'utf8');

  const server = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    store: new StateStore({ paths }),
    env: { STM_ADMIN_PASSWORD: 'test-password-123' },
    secureCookies: false,
    accessPort: 0,
    staticRoot,
    supervisor: withPause({
      getState: () => ({ status: 'stopped', installationId: null, profileId: null, pid: null, startedAt: null, error: null }),
      start: async () => ({ status: 'stopped', installationId: null, profileId: null, pid: null, startedAt: null, error: null }),
      stop: async () => ({ status: 'stopped', installationId: null, profileId: null, pid: null, startedAt: null, error: null }),
      close: async () => undefined,
    }),
    logger: () => undefined,
  });

  try {
    const { dataRoot } = await seedActiveProfile(server, root);
    const profile = (await server.profiles.getActive())!;
    const auth = await signIn(server);

    // Import an archive and restore it via swap so `.stm-kept` exists.
    const zipPath = join(root, 'incoming.zip');
    const stageDir = join(root, 'stage');
    await mkdir(join(stageDir, 'chats', 'Aria'), { recursive: true });
    await writeFile(join(stageDir, 'settings.json'), '{"theme":"light"}', 'utf8');
    await writeFile(join(stageDir, 'chats', 'Aria', 'restored.jsonl'), '{"mes":"from-zip"}\n', 'utf8');
    const writer = new ZipWriter(zipPath);
    await writer.addFile('settings.json', join(stageDir, 'settings.json'));
    await writer.addFile('chats/Aria/restored.jsonl', join(stageDir, 'chats', 'Aria', 'restored.jsonl'));
    await writer.finish();

    const imported = await server.backups.importArchive(profile, zipPath, 'incoming.zip');
    const started = await req(server.port, 'POST', `/api/v1/backups/${encodeURIComponent(imported.manifest.id)}/restore`, {
      cookie: auth.cookie,
      csrf: auth.csrf,
      body: { mode: 'replace' },
    });
    assert.equal(started.status, 202);
    const done = await waitForJob(server, auth, (started.body as { jobId: string }).jobId);
    assert.equal(done.state, 'succeeded');

    // Right after restore: changedSince is false.
    const kept1 = await req(server.port, 'GET', '/api/v1/backups/kept', { cookie: auth.cookie });
    assert.equal(kept1.status, 200);
    const initialKept = (kept1.body as { kept: KeptData | null }).kept;
    assert.ok(initialKept);
    assert.equal(initialKept.changedSince, false);

    // Editing a chat after keptAt flips changedSince to true.
    const chatPath = join(dataRoot, 'chats', 'Aria', 'after.jsonl');
    await mkdir(dirname(chatPath), { recursive: true });
    await writeFile(chatPath, '{"mes":"new chat"}\n', 'utf8');
    const future = new Date(Date.parse(initialKept.keptAt) + 5_000);
    await utimes(chatPath, future, future);

    const kept2 = await req(server.port, 'GET', '/api/v1/backups/kept', { cookie: auth.cookie });
    assert.equal(kept2.status, 200);
    assert.equal((kept2.body as { kept: KeptData | null }).kept?.changedSince, true);
  } finally {
    await server.close();
  }
});

test('manual ZIP backup (both manual and scheduled kinds) adopts settled For all users extensions before copying', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-loi-ext-'));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const staticRoot = join(root, 'panel');
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, 'index.html'), '<!doctype html>', 'utf8');

  const server = await startManagerServer({
    host: '127.0.0.1',
    port: 0,
    paths,
    store: new StateStore({ paths }),
    env: { STM_ADMIN_PASSWORD: 'test-password-123' },
    secureCookies: false,
    accessPort: 0,
    staticRoot,
    logger: () => undefined,
  });

  try {
    const { runtimePath } = await seedActiveProfile(server, root);
    const auth = await signIn(server);
    const settled = new Date(Date.now() - 60_000);

    // 1. Manual kind backup adopts a settled shared extension before zipping.
    const extOne = join(runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'shared-one');
    await mkdir(extOne, { recursive: true });
    await writeFile(join(extOne, 'manifest.json'), '{"display_name":"Shared One"}', 'utf8');
    await writeFile(join(extOne, 'index.js'), 'export const ok = true;\n', 'utf8');
    await utimes(join(extOne, 'manifest.json'), settled, settled);
    await utimes(extOne, settled, settled);

    const manualStart = await req(server.port, 'POST', '/api/v1/backups', {
      cookie: auth.cookie,
      csrf: auth.csrf,
      body: { kind: 'manual', name: 'with-ext' },
    });
    assert.equal(manualStart.status, 202);
    const manualJob = await waitForJob(server, auth, (manualStart.body as { jobId: string }).jobId);
    assert.equal(manualJob.state, 'succeeded');

    const list1 = (await req(server.port, 'GET', '/api/v1/backups', { cookie: auth.cookie })).body as { backups: BackupManifest[] };
    const manualZip = list1.backups.find((item) => item.name.includes('with-ext'));
    assert.ok(manualZip);
    const manualArchivePath = await server.backups.getArchivePath(manualZip.id);
    assert.ok(manualArchivePath);
    const manualPreview = await server.backups.preview(manualArchivePath, 'data');
    assert.ok(
      manualPreview.files.some((file) => file.name === 'extensions/shared-one/manifest.json'),
      `expected shared-one in manual ZIP, got: ${manualPreview.files.map((f) => f.name).join(', ')}`,
    );

    // 2. Scheduled-kind export (used when export name is blank) adopts a newly settled shared extension BEFORE fingerprinting.
    const extTwo = join(runtimePath, 'public', 'scripts', 'extensions', 'third-party', 'shared-two');
    await mkdir(extTwo, { recursive: true });
    await writeFile(join(extTwo, 'manifest.json'), '{"display_name":"Shared Two"}', 'utf8');
    await utimes(join(extTwo, 'manifest.json'), settled, settled);
    await utimes(extTwo, settled, settled);

    const scheduledStart = await req(server.port, 'POST', '/api/v1/backups', {
      cookie: auth.cookie,
      csrf: auth.csrf,
      body: { kind: 'scheduled' },
    });
    assert.equal(scheduledStart.status, 202, 'newly adopted shared extension must change fingerprint and start a backup');
    const scheduledJob = await waitForJob(server, auth, (scheduledStart.body as { jobId: string }).jobId);
    assert.equal(scheduledJob.state, 'succeeded');

    const list2 = (await req(server.port, 'GET', '/api/v1/backups', { cookie: auth.cookie })).body as { backups: BackupManifest[] };
    const newest = list2.backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!;
    const newestPath = await server.backups.getArchivePath(newest.id);
    assert.ok(newestPath);
    const scheduledPreview = await server.backups.preview(newestPath, 'data');
    assert.ok(
      scheduledPreview.files.some((file) => file.name === 'extensions/shared-two/manifest.json'),
      `expected shared-two in scheduled ZIP, got: ${scheduledPreview.files.map((f) => f.name).join(', ')}`,
    );
  } finally {
    await server.close();
  }
});
