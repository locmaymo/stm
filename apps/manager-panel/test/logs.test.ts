import assert from 'node:assert/strict';
import test from 'node:test';
import type { LogEntry } from '../../../packages/contracts/src/index.js';
import {
  explainLatestError,
  filterLogEntries,
  formatLogsForCopy,
  formatLogTime,
  isNearBottom,
  logsDownloadFilename,
  logSourceForTab,
} from '../src/app/logs-model.js';

const sampleEntries: readonly LogEntry[] = [
  { id: 1, timestamp: '2026-09-16T03:12:04.000Z', source: 'manager', level: 'info', message: 'Starting STM' },
  { id: 2, timestamp: '2026-09-16T03:12:08.000Z', source: 'sillytavern', level: 'info', message: 'Loaded 24 character cards' },
  { id: 3, timestamp: '2026-09-16T03:14:09.000Z', source: 'sillytavern', level: 'error', message: '[ERROR] 401 Unauthorized: invalid x-api-key' },
  { id: 4, timestamp: '2026-09-16T03:15:10.000Z', source: 'backup', level: 'info', message: 'Đã sao lưu lên Google Drive' },
  { id: 5, timestamp: '2026-09-16T03:16:11.000Z', source: 'cloudflared', level: 'error', message: 'ECONNREFUSED upstream' },
];

test('logSourceForTab narrows server polling only for the SillyTavern tab', () => {
  assert.equal(logSourceForTab('all'), 'all');
  assert.equal(logSourceForTab('error'), 'all');
  assert.equal(logSourceForTab('stm'), 'all');
  assert.equal(logSourceForTab('sillytavern'), 'sillytavern');
});

test('filterLogEntries filters by tab and accent-insensitive search query', () => {
  assert.deepEqual(filterLogEntries(sampleEntries, 'all').map((e) => e.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(filterLogEntries(sampleEntries, 'error').map((e) => e.id), [3, 5]);
  assert.deepEqual(filterLogEntries(sampleEntries, 'sillytavern').map((e) => e.id), [2, 3]);
  assert.deepEqual(filterLogEntries(sampleEntries, 'stm').map((e) => e.id), [1, 4, 5]);

  // Accent-insensitive Vietnamese search matches "Đã sao lưu" when typing "sao luu".
  assert.deepEqual(filterLogEntries(sampleEntries, 'all', 'sao luu').map((e) => e.id), [4]);
  assert.deepEqual(filterLogEntries(sampleEntries, 'sillytavern', '401').map((e) => e.id), [3]);
  assert.deepEqual(filterLogEntries(sampleEntries, 'error', 'character').map((e) => e.id), []);
});

test('formatLogTime returns HH:MM:SS for valid timestamps and empty string otherwise', () => {
  assert.match(formatLogTime('2026-09-16T03:12:04.000Z'), /^\d{2}:\d{2}:\d{2}$/u);
  assert.equal(formatLogTime('invalid-date'), '');
});

test('formatLogsForCopy formats each line with time, program tag, and message', () => {
  const output = formatLogsForCopy([sampleEntries[0]!, sampleEntries[1]!], {});
  const lines = output.split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^\d{2}:\d{2}:\d{2} \[STM\] Starting STM$/u);
  assert.match(lines[1]!, /^\d{2}:\d{2}:\d{2} \[SillyTavern\] Loaded 24 character cards$/u);
});

test('logsDownloadFilename produces a safe timestamped .txt filename', () => {
  const name = logsDownloadFilename(new Date(2026, 8, 16, 9, 5));
  assert.equal(name, 'stm-logs-2026-09-16-09-05.txt');
});

test('isNearBottom checks scroll proximity within slack', () => {
  assert.equal(isNearBottom(500, 400, 920), true);
  assert.equal(isNearBottom(500, 400, 948), true);
  assert.equal(isNearBottom(500, 400, 949), false);
});

test('explainLatestError matches the newest known error pattern', () => {
  assert.equal(explainLatestError([sampleEntries[0]!, sampleEntries[1]!]), null);
  assert.equal(explainLatestError(sampleEntries.slice(0, 4))?.titleKey, 'logview.adviceAuthTitle');
  assert.equal(explainLatestError(sampleEntries)?.titleKey, 'logview.adviceNetTitle');
  assert.equal(
    explainLatestError([
      { id: 9, timestamp: '2026-09-16T03:20:00.000Z', source: 'sillytavern', level: 'error', message: '429 rate_limit_exceeded' },
    ])?.titleKey,
    'logview.adviceRateTitle',
  );
});
