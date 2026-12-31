import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  BackupContents,
  BackupManifest,
  DataSummary,
  Job,
  ManagerSettingsOffer,
  OtherDevice,
  R2SnapshotSummary,
  RestorePreview,
} from '../../../packages/contracts/src/index.js';
import { failures, translator } from '../src/i18n.js';
import {
  buildPreviewRequest,
  buildRestoreRequest,
  countPreviewContents,
  defaultMergeFor,
  formatPointTime,
  formatSize,
  isFreshMachine,
  missingFilesSummary,
  restoreTitle,
  selectRestoreView,
  validateZipFile,
} from '../src/app/restore-model.js';
import {
  apiErrorFromText,
  inspectStreamZip,
  StoppedError,
  streamZipChunks,
  uploadChunkWithRetry,
  uploadZipChunked,
  type FetchLike,
} from '../src/app/restore-upload.js';
import { RestoreCompareSheet, RestoreProgressSheet, TermuxGuideSheet } from '../src/app/restore-sheets.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');

function makeContents(overrides: Partial<BackupContents> = {}): BackupContents {
  return {
    chats: 129,
    characters: 48,
    worlds: 3,
    backgrounds: 2,
    extensions: 4,
    users: 1,
    missing: { count: 0, names: [] },
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<R2SnapshotSummary> = {}): R2SnapshotSummary {
  return {
    id: 'snap-1',
    profileId: 'prof-1',
    createdAt: new Date(2026, 11, 31, 8, 30, 0).toISOString(),
    indexBytes: 4096,
    fileCount: 300,
    dataBytes: 1_800_000_000,
    contents: makeContents(),
    ...overrides,
  };
}

function makeArchive(
  overrides: Omit<Partial<BackupManifest>, 'contents'> & { readonly contents?: BackupContents | undefined } = {},
): BackupManifest {
  const { contents = 'contents' in overrides ? undefined : makeContents(), ...rest } = overrides;
  return {
    schemaVersion: 1,
    id: 'arch-1',
    name: 'Main_manual_2026-12-31_08-30.zip',
    createdAt: new Date(2026, 11, 31, 8, 30, 0).toISOString(),
    profileId: 'prof-1',
    profileName: 'Main',
    layout: 'data',
    sizeBytes: 900_000_000,
    checksumSha256: 'abc',
    fileCount: 300,
    source: 'created',
    kind: 'scheduled',
    autoNamed: true,
    ...rest,
    ...(contents !== undefined ? { contents } : {}),
  };
}

function makeDevice(overrides: Partial<OtherDevice> = {}): OtherDevice {
  return {
    id: 'dev-pc',
    label: 'Máy tính',
    at: new Date(2026, 11, 31, 8, 10, 0).toISOString(),
    profileId: 'prof-pc',
    snapshotId: 'snap-pc',
    sillyTavernVersion: '1.14.0',
    fileCount: 310,
    contents: makeContents({ chats: 135 }),
    relation: 'newer',
    ...overrides,
  };
}

function makePreview(overrides: Partial<RestorePreview> = {}): RestorePreview {
  return {
    layout: 'data',
    fileCount: 300,
    totalBytes: 1_800_000_000,
    files: [
      { name: 'chats/Mai/Mai - 2026-12-21.jsonl', sizeBytes: 1000 },
      { name: 'chats/Mai/Mai - 2026-12-22.jsonl', sizeBytes: 1200 },
      { name: 'group chats/Party.jsonl', sizeBytes: 800 },
      { name: 'characters/Mai.png', sizeBytes: 50_000 },
      { name: 'characters/Lan.png', sizeBytes: 40_000 },
      { name: '_users/alice/chats/Bob/hi.jsonl', sizeBytes: 500 },
      { name: '_users/_storage/users.json', sizeBytes: 200 },
    ],
    warnings: [],
    recognized: true,
    ...overrides,
  };
}

function makeSummary(overrides: Partial<DataSummary> = {}): DataSummary {
  return { chats: 132, characters: 48, sizeBytes: 1_800_000_000, ...overrides };
}

function makeSettingsOffer(overrides: Partial<ManagerSettingsOffer> = {}): ManagerSettingsOffer {
  return {
    available: true,
    label: 'Máy tính',
    writtenAt: '2026-12-30T10:00:00.000Z',
    mine: false,
    hasAdminPassword: false,
    hasAccessPassword: true,
    ...overrides,
  };
}

/** Build a tiny valid ZIP end-of-central-directory buffer at `offset`. */
function makeMinimalZipBytes(centralOffset = 10, totalSize = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(totalSize));
  const view = new DataView(bytes.buffer);
  const eocd = totalSize - 22;
  view.setUint32(eocd, 0x06054b50, true);
  view.setUint16(eocd + 10, 1, true);
  view.setUint32(eocd + 12, eocd - centralOffset, true);
  view.setUint32(eocd + 16, centralOffset, true);
  return bytes;
}

test('formatPointTime and formatSize match Vietnamese and English conventions', () => {
  const now = new Date(2026, 11, 31, 14, 0, 0).getTime();
  const today = new Date(2026, 11, 31, 8, 30, 0).toISOString();
  const yesterday = new Date(2026, 11, 30, 22, 10, 0).toISOString();
  const older = new Date(2026, 11, 28, 10, 0, 0).toISOString();

  assert.equal(formatPointTime(today, vi, 'vi', now), 'Hôm nay, 08:30');
  assert.equal(formatPointTime(yesterday, vi, 'vi', now), 'Hôm qua, 22:10');
  assert.equal(formatPointTime(older, vi, 'vi', now), '28 tháng 12');
  assert.equal(formatPointTime(today, en, 'en', now), 'Today, 08:30');
  assert.equal(formatPointTime(yesterday, en, 'en', now), 'Yesterday, 22:10');

  assert.equal(formatSize(1_800_000_000, 'vi'), '1,8 GB');
  assert.equal(formatSize(1_800_000_000, 'en'), '1.8 GB');
  assert.equal(formatSize(0, 'vi'), '0 B');
});

test('countPreviewContents counts single chats, group chats, multi-user chats, and characters', () => {
  const counted = countPreviewContents(makePreview().files);
  assert.deepEqual(counted, { chats: 4, characters: 2 });
});

test('missingFilesSummary caps names at 5 and reports overflow count', () => {
  assert.equal(missingFilesSummary(makeContents()), null);
  const summary = missingFilesSummary(makeContents({
    missing: {
      count: 8,
      names: ['a.jsonl', 'b.jsonl', 'c.png', 'd.png', 'e.json', 'f.json', 'g.json'],
    },
  }));
  assert.deepEqual(summary, {
    count: 8,
    names: ['a.jsonl', 'b.jsonl', 'c.png', 'd.png', 'e.json'],
    overflow: 3,
  });
});

test('restoreTitle selects time, device name, or ZIP filename depending on source', () => {
  const now = new Date(2026, 11, 31, 14, 0, 0).getTime();
  assert.equal(restoreTitle({ kind: 'snapshot', snapshot: makeSnapshot() }, vi, 'vi', now), 'Hôm nay, 08:30');
  assert.equal(restoreTitle({ kind: 'device', device: makeDevice() }, vi, 'vi', now), 'Bản mới từ Máy tính');
  assert.equal(
    restoreTitle({ kind: 'archive', archive: makeArchive({ source: 'uploaded', name: 'sillytavern-cu.zip' }) }, vi, 'vi', now),
    'sillytavern-cu.zip',
  );
  assert.equal(
    restoreTitle({ kind: 'uploaded', archive: makeArchive({ source: 'uploaded', name: 'termux.zip' }), fromTermux: true }, vi, 'vi', now),
    'Từ Termux',
  );
});

test('validateZipFile checks extension and minimum ZIP size', () => {
  assert.equal(validateZipFile({ name: 'backup.zip', size: 1024 }), null);
  assert.equal(validateZipFile({ name: 'BACKUP.ZIP', size: 22 }), null);
  assert.equal(validateZipFile({ name: 'backup.zip', size: 0 }), 'empty');
  assert.equal(validateZipFile({ name: 'notes.txt', size: 500 }), 'not_zip');
  assert.equal(validateZipFile({ name: 'tiny.zip', size: 10 }), 'not_zip');
});

test('defaultMergeFor follows defaultTakeMode for devices and defaults off for others', () => {
  assert.equal(defaultMergeFor({ kind: 'device', device: makeDevice({ relation: 'both' }) }), true);
  assert.equal(defaultMergeFor({ kind: 'device', device: makeDevice({ relation: 'newer' }) }), false);
  assert.equal(defaultMergeFor({ kind: 'snapshot', snapshot: makeSnapshot() }), false);
  assert.equal(defaultMergeFor({ kind: 'archive', archive: makeArchive() }), false);
});

test('selectRestoreView handles null summary, fresh machine settings offer, losses, unrecognized, and capacity limits', () => {
  const now = new Date(2026, 11, 31, 14, 0, 0).getTime();

  // Null summary leaves "Now" column as ellipsis rather than guessing 0.
  const unknownHere = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot() },
    preview: makePreview(),
    summary: null,
    merge: false,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: makeSettingsOffer(),
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(unknownHere.fresh, false);
  assert.equal(unknownHere.shouldRestoreSettings, false);
  assert.deepEqual(unknownHere.compare.map((row) => row.here), ['…', '…', '…']);

  // Fresh machine (no chats, only SillyTavern's own character) hides compare/merge and includes settings restore for cloud sources.
  assert.equal(isFreshMachine(makeSummary({ chats: 0, characters: 1 })), true);
  assert.equal(isFreshMachine(makeSummary({ chats: 0, characters: 12 })), false, 'characters nobody has chatted with are still theirs');
  const freshCloud = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot() },
    preview: makePreview({ losses: { files: 5, bytes: 1000, extensions: [] } }),
    summary: makeSummary({ chats: 0, characters: 1 }),
    merge: false,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: makeSettingsOffer(),
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(freshCloud.fresh, true);
  assert.equal(freshCloud.lossLine, null);
  assert.equal(freshCloud.shouldRestoreSettings, true);
  assert.equal(freshCloud.showUndoHint, false);

  // Local archive on fresh machine does not restore cloud settings.
  const freshArchive = selectRestoreView({
    source: { kind: 'archive', archive: makeArchive() },
    preview: makePreview(),
    summary: makeSummary({ chats: 0, characters: 1 }),
    merge: false,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: makeSettingsOffer(),
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(freshArchive.shouldRestoreSettings, false);

  // Losses: one sentence on replace, hidden on merge, plus explicit chat/character loss count.
  const withLosses = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot({ contents: makeContents({ chats: 129, characters: 45 }) }) },
    preview: makePreview({ losses: { files: 12, bytes: 4_500_000, extensions: ['ext-a', 'ext-b'] } }),
    summary: makeSummary({ chats: 132, characters: 48 }),
    merge: false,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(withLosses.chatCharLossLine, 'Thay thế sẽ mất 3 chat và 3 nhân vật mới hơn bản này.');
  assert.equal(withLosses.lossLine, 'Dùng bản này sẽ bỏ đi 12 tệp (4,5 MB) và 2 tiện ích đang có.');
  const mergedLosses = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot({ contents: makeContents({ chats: 129, characters: 45 }) }) },
    preview: makePreview({ losses: { files: 12, bytes: 4_500_000, extensions: ['ext-a'] } }),
    summary: makeSummary({ chats: 132, characters: 48 }),
    merge: true,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(mergedLosses.chatCharLossLine, null);
  assert.equal(mergedLosses.lossLine, null);

  // Unrecognized ZIP locks submit until anyway is enabled.
  const unrecognizedLocked = selectRestoreView({
    source: { kind: 'archive', archive: makeArchive({ source: 'uploaded', name: 'photos.zip', contents: undefined }) },
    preview: makePreview({ recognized: false, files: [] }),
    summary: makeSummary(),
    merge: false,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(unrecognizedLocked.unrecognized, true);
  assert.equal(unrecognizedLocked.canSubmit, false);
  const unrecognizedAllowed = selectRestoreView({
    source: { kind: 'archive', archive: makeArchive({ source: 'uploaded', name: 'photos.zip', contents: undefined }) },
    preview: makePreview({ recognized: false, files: [] }),
    summary: makeSummary(),
    merge: false,
    anyway: true,
    trim: false,
    saving: false,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(unrecognizedAllowed.canSubmit, true);

  // Capacity: locks submit until trim is enabled when junk makes it fit, stays locked if even trimmed fails.
  const tightPreview = makePreview({
    totalBytes: 2_000_000_000,
    capacity: {
      replace: {
        availableBytes: 1_500_000_000,
        neededBytes: 1_900_000_000,
        trimmedNeededBytes: 1_200_000_000,
        junkBytes: 700_000_000,
        junkFiles: 40,
        fits: false,
        fitsTrimmed: true,
      },
      merge: {
        availableBytes: 1_500_000_000,
        neededBytes: 2_500_000_000,
        trimmedNeededBytes: 1_800_000_000,
        junkBytes: 700_000_000,
        junkFiles: 40,
        fits: false,
        fitsTrimmed: false,
      },
    },
  });
  const needTrim = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot() },
    preview: tightPreview,
    summary: makeSummary(),
    merge: false,
    anyway: false,
    trim: false,
    saving: true,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(needTrim.blockedBySize, true);
  assert.equal(needTrim.junkNeeded, true);
  assert.equal(needTrim.canSubmit, false);

  const afterTrim = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot() },
    preview: tightPreview,
    summary: makeSummary(),
    merge: false,
    anyway: false,
    trim: true,
    saving: true,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(afterTrim.blockedBySize, false);
  assert.equal(afterTrim.canSubmit, true);
  assert.equal(afterTrim.compare.find((row) => row.id === 'size')?.copy, '1,3 GB');

  const hopelessMerge = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot() },
    preview: tightPreview,
    summary: makeSummary(),
    merge: true,
    anyway: false,
    trim: true,
    saving: true,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(hopelessMerge.blockedBySize, true);
  assert.equal(hopelessMerge.canSubmit, false);
});

test('buildPreviewRequest and buildRestoreRequest preserve legacy endpoints and parameters', () => {
  const snapshot = makeSnapshot({ id: 'snap/1', profileId: 'prof-9' });
  assert.deepEqual(buildPreviewRequest({ kind: 'snapshot', snapshot }), {
    path: '/api/v1/r2/snapshots/snap%2F1/preview',
    body: { profileId: 'prof-9' },
  });
  assert.deepEqual(
    buildRestoreRequest({ kind: 'snapshot', snapshot }, { mode: 'merge', force: true, trim: true }),
    {
      path: '/api/v1/r2/snapshots/snap%2F1/restore',
      body: { profileId: 'prof-9', mode: 'merge', force: true, trim: true },
    },
  );

  const device = makeDevice({ id: 'dev-1' });
  assert.deepEqual(buildPreviewRequest({ kind: 'device', device }), {
    path: '/api/v1/devices/dev-1/preview',
  });
  assert.deepEqual(
    buildRestoreRequest({ kind: 'device', device }, { mode: 'replace', force: false, trim: false }),
    {
      path: '/api/v1/devices/dev-1/take',
      body: { mode: 'replace' },
    },
  );

  const archive = makeArchive({ id: 'arch-7' });
  assert.deepEqual(buildPreviewRequest({ kind: 'archive', archive }), {
    path: '/api/v1/backups/arch-7/preview',
  });
  assert.deepEqual(
    buildRestoreRequest({ kind: 'archive', archive }, { mode: 'replace', force: false, trim: true }),
    {
      path: '/api/v1/backups/arch-7/restore',
      body: { mode: 'replace', trim: true },
    },
  );
  assert.deepEqual(
    buildRestoreRequest({ kind: 'uploaded', archive, fromTermux: true }, { mode: 'replace', force: false, trim: false }),
    {
      path: '/api/v1/backups/arch-7/restore',
      body: { mode: 'replace', discard: true, keepSafetyFor: 'before-termux' },
    },
  );
  assert.deepEqual(
    buildRestoreRequest(
      { kind: 'stream', file: new Blob([]) as File, uploadId: 'u-123' },
      { mode: 'merge', force: true, trim: true },
    ),
    {
      path: '/api/v1/backups/stream/restore',
      body: { uploadId: 'u-123', mode: 'merge', force: true, trim: true },
    },
  );
});

test('uploadChunkWithRetry retries transient errors with backoff, stops on 4xx, and aborts cleanly', async () => {
  const delays: number[] = [];
  let calls = 0;
  const fetchFlaky: FetchLike = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('network down');
    if (calls === 2) return new Response('<html>502 Bad Gateway</html>', { status: 502 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const messages = { fail: viFail, failed: 'Upload failed', proxyPage: 'Proxy page' };
  const result = await uploadChunkWithRetry('/chunk', new Blob(['abc']), {}, messages, {
    fetchImpl: fetchFlaky,
    sleep: async (ms) => { delays.push(ms); },
    firstDelayMs: 100,
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(delays, [100, 200]);

  // 400 error is not retried.
  let badCalls = 0;
  await assert.rejects(
    () => uploadChunkWithRetry('/chunk', new Blob(['abc']), {}, messages, {
      fetchImpl: async () => {
        badCalls += 1;
        return new Response(JSON.stringify({ error: { code: 'invalid_upload_chunk', message: 'bad' } }), { status: 400 });
      },
      sleep: async () => undefined,
    }),
    /bị từ chối/u,
  );
  assert.equal(badCalls, 1);

  // Abort throws StoppedError without retrying.
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => uploadChunkWithRetry('/chunk', new Blob(['abc']), {}, messages, {
      signal: controller.signal,
      fetchImpl: async () => { throw new Error('should not be called'); },
    }),
    StoppedError,
  );

  // HTML proxy pages map to proxyPage.
  assert.equal(apiErrorFromText('<!DOCTYPE html><html>502</html>', 502, 'Failed', viFail, 'Proxy page'), 'Proxy page');
});

test('inspectStreamZip catches non-ZIP locally, sends only central directory slice, and detects unsupported route', async () => {
  const messages = { fail: viFail, failed: 'Failed', proxyPage: 'Proxy' };
  let fetched = false;
  const notZip = await inspectStreamZip(new Blob([new Uint8Array(64)]), 'csrf', messages, {
    fetchImpl: async () => { fetched = true; return new Response('{}', { status: 200 }); },
  });
  assert.deepEqual(notZip, { kind: 'invalid_zip' });
  assert.equal(fetched, false);

  const zipBlob = new Blob([makeMinimalZipBytes(12, 80)]);
  let sentSize = 0;
  let archiveHeader = '';
  const ok = await inspectStreamZip(zipBlob, 'csrf-1', messages, {
    fetchImpl: async (_url, init) => {
      sentSize = (init?.body as Blob).size;
      archiveHeader = (init?.headers as Record<string, string>)['x-archive-size'] ?? '';
      return new Response(JSON.stringify({ ...makePreview(), uploadId: 'stream-9' }), { status: 200 });
    },
  });
  assert.equal(ok.kind, 'ready');
  assert.equal(archiveHeader, '80');
  assert.equal(sentSize, 80 - 12);

  const unsupported = await inspectStreamZip(zipBlob, 'csrf-1', messages, {
    fetchImpl: async () => new Response('Not Found', { status: 404 }),
  });
  assert.deepEqual(unsupported, { kind: 'unsupported' });
});

test('streamZipChunks waits on ready=false and advances through chunks until done', async () => {
  const messages = { fail: viFail, failed: 'Failed', proxyPage: 'Proxy' };
  const file = new Blob([new Uint8Array(10)]);
  const postedIndexes: number[] = [];
  const waitSteps: string[] = [];
  const reportedBytes: number[] = [];
  let first = true;
  const fetchImpl: FetchLike = async (url) => {
    if (url.startsWith('/api/v1/jobs/')) {
      const job: Job = {
        id: 'job-1', kind: 'restore', state: 'running', progress: 15, step: 'Stopping',
        stepCode: 'job.stoppingSillyTavern', installationId: null, createdAt: '', updatedAt: '', error: null,
      };
      return new Response(JSON.stringify(job), { status: 200 });
    }
    const index = Number(new URL(url, 'http://localhost').searchParams.get('index'));
    postedIndexes.push(index);
    if (first) {
      first = false;
      return new Response(JSON.stringify({ ready: false }), { status: 202 });
    }
    return new Response(JSON.stringify({ ready: true, done: index === 1 }), { status: 200 });
  };

  await streamZipChunks({
    file,
    uploadId: 'u-1',
    jobId: 'job-1',
    csrfToken: 'csrf',
    messages,
    chunkBytes: 6,
    fetchImpl,
    sleep: async () => undefined,
    onBytes: (sent) => reportedBytes.push(sent),
    onWaitJob: (job) => waitSteps.push(job.step),
  });

  assert.deepEqual(postedIndexes, [0, 0, 1]);
  assert.deepEqual(waitSteps, ['Stopping']);
  assert.deepEqual(reportedBytes, [6, 10]);
});

test('uploadZipChunked resumes from server progress after drop and deletes server part on cancel', async () => {
  const messages = { fail: viFail, failed: 'Failed', proxyPage: 'Proxy' };
  const resumeStore = new Map<string, string>();
  const fakeFile = Object.assign(new Blob([new Uint8Array(12)]), { name: 'big.zip', lastModified: 12345 });

  // Attempt 1: chunk 0 commits, chunk 1 fails permanently (network dropped).
  let serverNextIndex = 0;
  let serverBytes = 0;
  const postedAttempt1: number[] = [];
  const fetchDrop: FetchLike = async (url, init) => {
    const parsed = new URL(url, 'http://localhost');
    if (parsed.pathname === '/api/v1/backups/import/chunk' && (init?.method ?? 'GET') === 'POST') {
      const idx = Number(parsed.searchParams.get('index'));
      postedAttempt1.push(idx);
      if (idx === 0) {
        serverNextIndex = 1;
        serverBytes = 6;
        return new Response(JSON.stringify({ ok: true, index: 0, bytes: 6, totalBytes: 6 }), { status: 200 });
      }
      throw new TypeError('offline');
    }
    return new Response('unexpected', { status: 500 });
  };

  await assert.rejects(
    () => uploadZipChunked({
      file: fakeFile,
      csrfToken: 'csrf',
      messages,
      resumeStore,
      chunkBytes: 6,
      fetchImpl: fetchDrop,
      sleep: async () => undefined,
      onBytes: () => undefined,
    }),
    /offline/u,
  );
  assert.equal(postedAttempt1[0], 0);
  assert.equal(resumeStore.size, 1);

  // Attempt 2: probes GET /import/chunk, skips chunk 0, sends chunk 1, and finishes!
  const postedAttempt2: number[] = [];
  let finishedCalled = false;
  const fetchResume: FetchLike = async (url, init) => {
    const parsed = new URL(url, 'http://localhost');
    if (parsed.pathname === '/api/v1/backups/import/chunk' && (init?.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ nextIndex: serverNextIndex, bytes: serverBytes }), { status: 200 });
    }
    if (parsed.pathname === '/api/v1/backups/import/chunk' && init?.method === 'POST') {
      const idx = Number(parsed.searchParams.get('index'));
      postedAttempt2.push(idx);
      return new Response(JSON.stringify({ ok: true, index: idx, bytes: 6, totalBytes: 12 }), { status: 200 });
    }
    if (parsed.pathname === '/api/v1/backups/import/finish' && init?.method === 'POST') {
      finishedCalled = true;
      return new Response(JSON.stringify({ ...makePreview(), backup: makeArchive({ source: 'uploaded', name: 'big.zip' }) }), { status: 200 });
    }
    return new Response('unexpected', { status: 500 });
  };

  const resumed = await uploadZipChunked({
    file: fakeFile,
    csrfToken: 'csrf',
    messages,
    resumeStore,
    chunkBytes: 6,
    fetchImpl: fetchResume,
    sleep: async () => undefined,
    onBytes: () => undefined,
  });
  assert.deepEqual(postedAttempt2, [1]);
  assert.equal(finishedCalled, true);
  assert.equal(resumed.backup.name, 'big.zip');
  assert.equal(resumeStore.size, 0);

  // Explicit cancel issues DELETE /api/v1/backups/import/chunk?uploadId=...
  const controller = new AbortController();
  const deletedIds: string[] = [];
  const fetchCancel: FetchLike = async (url, init) => {
    const parsed = new URL(url, 'http://localhost');
    if (init?.method === 'DELETE') {
      const id = parsed.searchParams.get('uploadId');
      if (id) deletedIds.push(id);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    controller.abort();
    throw new DOMException('Aborted', 'AbortError');
  };
  await assert.rejects(
    () => uploadZipChunked({
      file: fakeFile,
      csrfToken: 'csrf',
      messages,
      resumeStore,
      chunkBytes: 6,
      signal: controller.signal,
      fetchImpl: fetchCancel,
      sleep: async () => undefined,
      onBytes: () => undefined,
    }),
    StoppedError,
  );
  assert.equal(deletedIds.length, 1);
  assert.equal(resumeStore.size, 0);
});

test('RestoreCompareSheet, RestoreProgressSheet, and TermuxGuideSheet render expected controls', () => {
  const now = new Date(2026, 11, 31, 14, 0, 0).getTime();
  const missingView = selectRestoreView({
    source: {
      kind: 'snapshot',
      snapshot: makeSnapshot({
        contents: makeContents({
          missing: { count: 7, names: ['1.jsonl', '2.jsonl', '3.png', '4.png', '5.json', '6.json'] },
        }),
      }),
    },
    preview: makePreview(),
    summary: makeSummary(),
    merge: false,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: null,
    t: vi,
    locale: 'vi',
    now,
  });

  const compareHtml = renderToStaticMarkup(createElement(RestoreCompareSheet, {
    t: vi,
    locale: 'vi',
    view: missingView,
    merge: false,
    onMergeChange: () => undefined,
    anyway: false,
    onAnywayChange: () => undefined,
    trim: false,
    onTrimChange: () => undefined,
    submitting: false,
    onClose: () => undefined,
    onConfirm: () => undefined,
  }));
  assert.ok(compareHtml.includes('Hôm nay, 08:30'));
  assert.ok(compareHtml.includes('Đang có'));
  assert.ok(compareHtml.includes('Bản này'));
  assert.ok(compareHtml.includes('Bản này thiếu 7 tệp'));
  assert.ok(compareHtml.includes('5.json'));
  assert.ok(!compareHtml.includes('6.json'));
  assert.ok(compareHtml.includes('và 2 tệp nữa'));
  assert.ok(compareHtml.includes('Giữ thêm chat đang có'));
  assert.ok(compareHtml.includes('Dùng bản này'));
  assert.ok(compareHtml.includes('Đổi ý thì bấm Hoàn tác'));

  // Fresh machine hides compare table and merge switch.
  const freshView = selectRestoreView({
    source: { kind: 'snapshot', snapshot: makeSnapshot() },
    preview: makePreview(),
    summary: makeSummary({ chats: 0, characters: 1 }),
    merge: false,
    anyway: false,
    trim: false,
    saving: false,
    settingsOffer: makeSettingsOffer(),
    t: vi,
    locale: 'vi',
    now,
  });
  const freshHtml = renderToStaticMarkup(createElement(RestoreCompareSheet, {
    t: vi,
    locale: 'vi',
    view: freshView,
    merge: false,
    onMergeChange: () => undefined,
    anyway: false,
    onAnywayChange: () => undefined,
    trim: false,
    onTrimChange: () => undefined,
    submitting: false,
    onClose: () => undefined,
    onConfirm: () => undefined,
  }));
  assert.ok(!freshHtml.includes('Đang có'));
  assert.ok(!freshHtml.includes('Giữ thêm chat đang có'));
  assert.ok(freshHtml.includes('Dùng bản này'));

  // Progress sheet shows bar, step text, slow note, and cancel button.
  const progressHtml = renderToStaticMarkup(createElement(RestoreProgressSheet, {
    t: vi,
    progress: {
      title: 'Hôm nay, 08:30',
      percent: 45,
      step: 'Đang khôi phục tệp (45/100)',
      slowNote: vi('restoring.openSlow'),
      canCancel: true,
      canceling: false,
    },
    onClose: () => undefined,
    onCancel: () => undefined,
  }));
  assert.ok(progressHtml.includes('aria-valuenow="45"'));
  assert.ok(progressHtml.includes('Đang khôi phục tệp (45/100)'));
  assert.ok(progressHtml.includes('Huỷ, giữ như cũ'));
  assert.ok(progressHtml.includes('ổ đám mây'));

  // Termux 1-step sheet shows guide image and Start button.
  const termuxHtml = renderToStaticMarkup(createElement(TermuxGuideSheet, {
    t: vi,
    guideSrc: '/assets/termux-guide-vi.webp',
    onClose: () => undefined,
    onStart: () => undefined,
  }));
  assert.ok(termuxHtml.includes('Chuyển từ Termux'));
  assert.ok(termuxHtml.includes('/assets/termux-guide-vi.webp'));
  assert.ok(termuxHtml.includes('Bắt đầu'));
});
