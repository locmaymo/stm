import test from 'node:test';
import assert from 'node:assert/strict';
import { easedPercent } from '../src/app/kit.js';

test('a quiet install keeps moving and never passes the next point it reports at', () => {
  assert.equal(easedPercent(70, 0), 70);
  assert.ok(easedPercent(70, 10_000) > 72);
  assert.ok(easedPercent(70, 30_000) > easedPercent(70, 10_000));
  assert.ok(easedPercent(70, 60 * 60_000) < 90);
  assert.ok(easedPercent(92, 60 * 60_000) < 99);
});
