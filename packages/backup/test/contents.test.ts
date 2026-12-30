import assert from 'node:assert/strict';
import test from 'node:test';
import { describeContents } from '../src/contents.js';

test('a backup is described by what somebody would look for in it', () => {
  const contents = describeContents([
    'chats/Ann/1.jsonl', 'chats/Ann/2.jsonl', 'group chats/g.jsonl', 'chats/Ann/note.txt',
    'characters/Ann.png', 'characters/Ann/happy.png', 'worlds/w.json', 'backgrounds/b.jpg',
    'extensions/One/index.js', 'extensions/One/lib/a.js', 'extensions/Two/manifest.json', 'settings.json', 'config.yaml',
    '_users/bob/chats/Cat/1.jsonl', '_users/bob/extensions/One/index.js', '_users/_storage/abc',
  ], ['chats/Ann/3.jsonl']);
  assert.deepEqual(contents, {
    chats: 4, characters: 1, worlds: 1, backgrounds: 1, extensions: 3, users: 2,
    missing: { count: 1, names: ['chats/Ann/3.jsonl'] },
  });
});

test('missing files are all counted and only the first are named', () => {
  const { missing } = describeContents([], Array.from({ length: 50 }, (_, index) => `chats/a/${index}.jsonl`));
  assert.equal(missing.count, 50);
  assert.equal(missing.names.length, 20);
});
