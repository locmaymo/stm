import test from 'node:test';
import assert from 'node:assert/strict';
import type { KeptData } from '../../../packages/contracts/src/index.js';
import { parseKeptData, parseKeptResponse } from '../src/kept-data.js';

function makeKept(overrides: Partial<KeptData> = {}): KeptData {
  return {
    profileId: 'default',
    keptAt: '2026-12-30T14:30:00.000Z',
    fileCount: 1250,
    sizeBytes: 24_500_000,
    undone: false,
    ...overrides,
  };
}

test('parseKeptData and parseKeptResponse accept valid payloads and treat errors or malformed shapes as null', () => {
  const valid = makeKept();
  assert.deepEqual(parseKeptData(valid), valid);
  assert.deepEqual(parseKeptResponse({ kept: valid }), valid);
  assert.deepEqual(parseKeptResponse({ kept: makeKept({ undone: true }) }), makeKept({ undone: true }));
  assert.deepEqual(parseKeptResponse({ kept: makeKept({ changedSince: true }) }), makeKept({ changedSince: true }));
  assert.deepEqual(parseKeptResponse({ kept: makeKept({ changedSince: false }) }), makeKept({ changedSince: false }));

  assert.equal(parseKeptResponse({ kept: null }), null);
  assert.equal(parseKeptResponse(null), null);
  assert.equal(parseKeptResponse('<html>502</html>'), null);
  assert.equal(parseKeptResponse({}), null);
  assert.equal(parseKeptData({ ...valid, profileId: '' }), null);
  assert.equal(parseKeptData({ ...valid, keptAt: '' }), null);
  assert.equal(parseKeptData({ ...valid, fileCount: -1 }), null);
  assert.equal(parseKeptData({ ...valid, sizeBytes: Number.NaN }), null);
  assert.equal(parseKeptData({ ...valid, undone: 'false' }), null);
});
