import test from 'node:test';
import assert from 'node:assert/strict';
import type { BackupHealth } from '../../../packages/contracts/src/index.js';
import { latestBackupAt } from '../src/backup-health.js';

function makeHealth(overrides: Partial<BackupHealth> = {}): BackupHealth {
  return {
    local: { on: true, lastAt: '2026-12-30T12:00:00.000Z' },
    cloud: { on: false, lastAt: null },
    trouble: null,
    ...overrides,
  };
}

test('latestBackupAt picks the newer of local and cloud timestamps', () => {
  assert.equal(latestBackupAt(makeHealth({ local: { on: true, lastAt: null }, cloud: { on: false, lastAt: null } })), null);
  assert.equal(
    latestBackupAt(makeHealth({ local: { on: true, lastAt: '2026-12-30T11:00:00.000Z' }, cloud: { on: true, lastAt: '2026-12-30T11:55:00.000Z' } })),
    '2026-12-30T11:55:00.000Z',
  );
  assert.equal(
    latestBackupAt(makeHealth({ local: { on: true, lastAt: '2026-12-30T11:58:00.000Z' }, cloud: { on: true, lastAt: '2026-12-30T11:55:00.000Z' } })),
    '2026-12-30T11:58:00.000Z',
  );
  assert.equal(
    latestBackupAt(makeHealth({ local: { on: false, lastAt: 'not-a-date' }, cloud: { on: true, lastAt: '2026-12-30T11:55:00.000Z' } })),
    '2026-12-30T11:55:00.000Z',
  );
});
