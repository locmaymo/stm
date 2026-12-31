import test from 'node:test';
import assert from 'node:assert/strict';
import { isWindowLeaveEvent } from '../src/embed-handle.js';

test('isWindowLeaveEvent accepts leave messages only from the owned iframe window', () => {
  const ownFrame = {} as MessageEventSource;
  const otherFrame = {} as MessageEventSource;

  assert.equal(isWindowLeaveEvent({ source: ownFrame, data: { stm: 'leave' } }, ownFrame), true);
  assert.equal(isWindowLeaveEvent({ source: otherFrame, data: { stm: 'leave' } }, ownFrame), false);
  assert.equal(isWindowLeaveEvent({ source: ownFrame, data: { stm: 'leave' } }, null), false);
  assert.equal(isWindowLeaveEvent({ source: ownFrame, data: { stm: 'other' } }, ownFrame), false);
  assert.equal(isWindowLeaveEvent({ source: ownFrame, data: 'leave' }, ownFrame), false);
  assert.equal(isWindowLeaveEvent({ source: ownFrame, data: null }, ownFrame), false);
});
