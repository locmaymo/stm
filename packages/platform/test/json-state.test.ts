import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isJsonStateSidecarName,
  quarantineFileName,
  readJsonState,
  removeJsonState,
  removeJsonStateSidecars,
  writeJsonState,
} from '../src/index.js';

interface SampleState {
  readonly schemaVersion: 1;
  readonly secret: string;
}

function parseSample(raw: unknown): SampleState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Expected object');
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== 1 || typeof record.secret !== 'string') throw new Error('Invalid sample');
  return { schemaVersion: 1, secret: record.secret };
}

test('readJsonState returns null for a missing file without logging warnings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-json-state-missing-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const warnings: string[] = [];
  const result = await readJsonState(join(root, 'missing.json'), parseSample, { logger: (line) => warnings.push(line) });
  assert.equal(result, null);
  assert.deepEqual(warnings, []);
});

test('writeJsonState creates a 0600 backup and readJsonState recovers from truncated, empty, or wrong-type primary', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-json-state-recover-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const filePath = join(root, 'state.json');
  const backupPath = `${filePath}.bak`;

  await writeJsonState(filePath, { schemaVersion: 1, secret: 'keep-me' }, { mode: 0o600 });
  if (process.platform !== 'win32') {
    assert.equal((await stat(filePath)).mode & 0o777, 0o600);
    assert.equal((await stat(backupPath)).mode & 0o777, 0o600);
  }

  for (const broken of ['{"schemaVersion":1,"sec', '', '[]', '{"schemaVersion":2}']) {
    await writeFile(filePath, broken, 'utf8');
    const warnings: string[] = [];
    const recovered = await readJsonState(filePath, parseSample, {
      now: () => new Date('2026-10-01T12:00:00.000Z'),
      logger: (line) => warnings.push(line),
    });
    assert.deepEqual(recovered, { schemaVersion: 1, secret: 'keep-me' });
    assert.equal(warnings.length, 1);
    // Primary is healed from `.bak` so the next read succeeds directly.
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), { schemaVersion: 1, secret: 'keep-me' });
  }

  const files = await readdir(root);
  assert.ok(files.some((name) => name.startsWith('state.json.corrupt-2026-10-01T12-00-00-000Z-')));
});

test('readJsonState quarantines corrupt files and returns null when backup is missing or also corrupt', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-json-state-both-bad-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const filePath = join(root, 'state.json');
  await writeFile(filePath, '{"schemaVersion":', 'utf8');
  await writeFile(`${filePath}.bak`, 'not json at all', 'utf8');

  const warnings: string[] = [];
  let corruptCalled = false;
  const result = await readJsonState(filePath, parseSample, {
    now: () => new Date('2026-10-02T00:00:00.000Z'),
    logger: (line) => warnings.push(line),
    onCorrupt: () => { corruptCalled = true; },
  });
  assert.equal(result, null);
  assert.equal(corruptCalled, true);
  assert.equal(warnings.length, 1);

  const files = await readdir(root);
  assert.equal(files.includes('state.json'), false);
  assert.equal(files.includes('state.json.bak'), false);
  assert.ok(files.some((name) => name.startsWith('state.json.corrupt-')));
  assert.ok(files.some((name) => name.startsWith('state.json.bak.corrupt-')));
});

test('writeJsonState never copies a corrupt primary file into .bak', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-json-state-no-corrupt-bak-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const filePath = join(root, 'state.json');
  await writeJsonState(filePath, { schemaVersion: 1, secret: 'v1' });
  // Simulate primary corruption before a new write occurs.
  await writeFile(filePath, '{"truncated', 'utf8');
  await writeJsonState(filePath, { schemaVersion: 1, secret: 'v2' });
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), { schemaVersion: 1, secret: 'v2' });
  assert.deepEqual(JSON.parse(await readFile(`${filePath}.bak`, 'utf8')), { schemaVersion: 1, secret: 'v2' });
});

test('readJsonState rethrows non-ENOENT filesystem errors', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-json-state-fserr-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  // A directory at the file path raises EISDIR on every platform.
  const dirPath = join(root, 'is-a-dir.json');
  await mkdir(dirPath);
  await assert.rejects(() => readJsonState(dirPath, parseSample), (error: unknown) => {
    const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : '';
    return code === 'EISDIR';
  });

  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const denied = join(root, 'denied.json');
    await writeFile(denied, '{"schemaVersion":1,"secret":"x"}', 'utf8');
    await chmod(denied, 0o000);
    t.after(async () => { await chmod(denied, 0o600).catch(() => undefined); });
    await assert.rejects(() => readJsonState(denied, parseSample), (error: unknown) => {
      const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : '';
      return code === 'EACCES';
    });
  }
});

test('removeJsonState and removeJsonStateSidecars erase .bak and .corrupt-* without touching siblings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-json-state-rm-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const target = join(root, 'r2-config.json');
  const sibling = join(root, 'profiles.json');
  await writeJsonState(target, { schemaVersion: 1, secret: 'top-secret' });
  await writeJsonState(sibling, { schemaVersion: 1, secret: 'keep' });
  await writeFile(`${target}.corrupt-2026-10-01T00-00-00-000Z-abc123`, 'top-secret', 'utf8');
  await writeFile(`${target}.bak.corrupt-2026-10-01T00-00-00-000Z-def456`, 'top-secret', 'utf8');

  await removeJsonStateSidecars(target, { includeBackup: false });
  let files = await readdir(root);
  assert.equal(files.includes('r2-config.json'), true);
  assert.equal(files.includes('r2-config.json.bak'), true);
  assert.equal(files.some((name) => name.includes('.corrupt-')), false);

  await writeFile(`${target}.corrupt-2026-10-01T00-00-00-000Z-xyz999`, 'top-secret', 'utf8');
  await removeJsonState(target);
  files = await readdir(root);
  assert.equal(files.some((name) => name.startsWith('r2-config.json')), false);
  assert.equal(files.includes('profiles.json'), true);
  assert.equal(files.includes('profiles.json.bak'), true);
});

test('pure helpers match sidecar names and format quarantine filenames', () => {
  assert.equal(isJsonStateSidecarName('r2-config.json', 'r2-config.json.bak', true), true);
  assert.equal(isJsonStateSidecarName('r2-config.json', 'r2-config.json.bak', false), false);
  assert.equal(isJsonStateSidecarName('r2-config.json', 'r2-config.json.corrupt-2026-01-01', false), true);
  assert.equal(isJsonStateSidecarName('r2-config.json', 'r2-config.json.bak.corrupt-2026-01-01', false), true);
  assert.equal(isJsonStateSidecarName('r2-config.json', 'other.json.corrupt-2026-01-01', true), false);
  assert.equal(
    quarantineFileName('backups.json', new Date('2026-10-01T08:30:15.123Z'), 'a1b2c3'),
    'backups.json.corrupt-2026-10-01T08-30-15-123Z-a1b2c3',
  );
});

test('a file from a version that kept no copies survives damage after one reading', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-json-state-first-copy-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const filePath = join(root, 'state.json');
  await writeFile(filePath, '{"schemaVersion":1,"secret":"old"}', 'utf8');
  await readJsonState(filePath, parseSample);
  await writeFile(filePath, '{"schemaVersion":1,"sec', 'utf8');
  assert.deepEqual(await readJsonState(filePath, parseSample), { schemaVersion: 1, secret: 'old' });
});
