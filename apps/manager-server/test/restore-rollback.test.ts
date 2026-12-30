import assert from 'node:assert/strict';
import test from 'node:test';
import type { BackupStore } from '../../../packages/backup/src/index.js';
import { withPause } from './fake-supervisor.js';
import { restoreWithProcess, RestoreRollbackError } from '../src/server.js';

// A legacy public/ profile (or a data profile without room beside it) still
// uses the in-place path: stop first, write a ZIP safety copy, roll back from it.
const publicProfile = { id: 'p1', name: 'Main', layout: 'public', dataPath: '/tmp/p1/public' } as never;
const dataProfile = { id: 'p2', name: 'Main', layout: 'data', dataPath: '/tmp/p2/data' } as never;

function fakes(options: { rollbackFails?: boolean; tightDisk?: boolean } = {}) {
  const controller = new AbortController();
  const restores: Array<{ path: string; mode: string }> = [];
  const reclassified: string[] = [];
  let starts = 0;
  const backups = {
    saving: false,
    reserve: () => () => undefined,
    estimate: async () => ({
      incomingBytes: options.tightDisk ? Number.MAX_SAFE_INTEGER / 4 : 1024,
      junkBytes: 0,
      junkFiles: 0,
      freedBytes: 0,
    }),
    kept: async () => null,
    dropKept: async () => false,
    reclassifyAsScheduled: async (id: string) => { reclassified.push(id); },
    createSafetyCopy: async () => ({ id: 'safety', name: 'Main-prerestore' }),
    getArchivePath: async (id: string) => `/archives/${id}.zip`,
    restore: async (_profile: unknown, path: string, restoreOptions: { mode: string }) => {
      restores.push({ path, mode: restoreOptions.mode });
      if (path === '/archives/chosen.zip') {
        // The operator presses Stop while files are being written.
        controller.abort();
        throw new Error('The operation was stopped');
      }
      if (options.rollbackFails) throw new Error('disk full');
      return { fileCount: 1 };
    },
  } as unknown as BackupStore;
  const supervisor = withPause({
    stop: async () => ({ status: 'stopped' }),
    start: async () => { starts += 1; return { status: 'running' }; },
    getState: () => ({ status: 'stopped' }),
  });
  return { controller, restores, reclassified, backups, supervisor, starts: () => starts };
}

test('an in-place restore stopped while writing puts the safety copy back before SillyTavern starts', async () => {
  const { controller, restores, reclassified, backups, supervisor, starts } = fakes();
  await assert.rejects(() => restoreWithProcess({ profile: publicProfile, backups, supervisor, archivePath: '/archives/chosen.zip', mode: 'merge', signal: controller.signal }), /stopped/u);
  assert.deepEqual(restores, [{ path: '/archives/chosen.zip', mode: 'merge' }, { path: '/archives/safety.zip', mode: 'replace' }]);
  assert.equal(starts(), 1);
  // Put back, the safety copy is just the newest automatic backup.
  assert.deepEqual(reclassified, ['safety']);
});

test('a data profile without room beside it falls back to the in-place path and rolls back on stop', async () => {
  const { controller, restores, reclassified, backups, supervisor, starts } = fakes({ tightDisk: true });
  const logs: string[] = [];
  await assert.rejects(
    () => restoreWithProcess({
      profile: dataProfile, backups, supervisor, archivePath: '/archives/chosen.zip', mode: 'merge', signal: controller.signal,
      logger: (line) => logs.push(typeof line === 'string' ? line : line.code),
    }),
    /stopped/u,
  );
  assert.deepEqual(restores, [{ path: '/archives/chosen.zip', mode: 'merge' }, { path: '/archives/safety.zip', mode: 'replace' }]);
  assert.equal(starts(), 1);
  assert.deepEqual(reclassified, ['safety']);
  assert.ok(logs.includes('backup.swapNoRoom'));
});

test('a stopped in-place restore that cannot be put back says so', async () => {
  const { controller, reclassified, backups, supervisor, starts } = fakes({ rollbackFails: true });
  await assert.rejects(() => restoreWithProcess({ profile: publicProfile, backups, supervisor, archivePath: '/archives/chosen.zip', mode: 'replace', signal: controller.signal }), RestoreRollbackError);
  assert.equal(starts(), 1);
  // Mixed data: the safety copy is the way back and must stay one.
  assert.deepEqual(reclassified, []);
});
