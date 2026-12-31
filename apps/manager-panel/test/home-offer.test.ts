import assert from 'node:assert/strict';
import test from 'node:test';
import { selectOffer } from '../src/app/home-offer.js';

const PUSH = { mode: 'push', ready: true, repliesOn: false, showBubbles: false, bubblesOn: false } as const;
const ANDROID = { mode: 'android', ready: true, repliesOn: false, showBubbles: true, bubblesOn: false } as const;

test('notifications are offered only where STM was opened from the Home Screen and nobody has answered yet', () => {
  assert.equal(selectOffer(PUSH, true, 'default'), 'push');
  assert.equal(selectOffer(PUSH, false, 'default'), null);
  assert.equal(selectOffer(PUSH, true, 'denied'), null);
  assert.equal(selectOffer(PUSH, true, null), null);
  assert.equal(selectOffer({ ...PUSH, repliesOn: true }, true, 'default'), null);
  assert.equal(selectOffer({ ...PUSH, ready: false }, true, 'default'), null);
});

test('chat bubbles are offered in the Android app until both switches are on', () => {
  assert.equal(selectOffer(ANDROID, false, null), 'bubbles');
  assert.equal(selectOffer({ ...ANDROID, repliesOn: true }, false, null), 'bubbles');
  assert.equal(selectOffer({ ...ANDROID, repliesOn: true, bubblesOn: true }, false, null), null);
  assert.equal(selectOffer({ ...ANDROID, showBubbles: false }, false, null), null);
});
