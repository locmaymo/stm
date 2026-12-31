import assert from 'node:assert/strict';
import test from 'node:test';
import type { KeptData } from '../../../packages/contracts/src/index.js';
import { selectUndoConfirm } from '../src/app/restore-model.js';
import { translator } from '../src/i18n.js';

const en = translator('en');
const vi = translator('vi');

function kept(overrides: Partial<KeptData> = {}): KeptData {
  return {
    profileId: 'p1',
    keptAt: '2026-12-30T12:00:00.000Z',
    fileCount: 100,
    sizeBytes: 10_000,
    undone: false,
    ...overrides,
  };
}

test('selectUndoConfirm returns null when no chats changed since restore', () => {
  assert.equal(selectUndoConfirm(null, en), null);
  assert.equal(selectUndoConfirm(kept(), en), null);
  assert.equal(selectUndoConfirm(kept({ changedSince: false }), vi), null);
});

test('selectUndoConfirm returns localized confirmation naming the real return button when chats changed', () => {
  assert.deepEqual(selectUndoConfirm(kept({ changedSince: true, undone: false }), en), {
    title: 'Undo and set aside new chats?',
    body: 'Chats written since then are set aside. You can bring them back with “Use the new data”.',
    act: 'Undo',
  });
  assert.deepEqual(selectUndoConfirm(kept({ changedSince: true, undone: false }), vi), {
    title: 'Hoàn tác và cất chat mới?',
    body: 'Chat viết sau lúc đó sẽ được cất đi. Bấm “Dùng bản mới” để lấy lại.',
    act: 'Hoàn tác',
  });
  assert.deepEqual(selectUndoConfirm(kept({ changedSince: true, undone: true }), vi), {
    title: 'Hoàn tác và cất chat mới?',
    body: 'Chat viết sau lúc đó sẽ được cất đi. Bấm “Hoàn tác” để lấy lại.',
    act: 'Dùng bản mới',
  });
});
