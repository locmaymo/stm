import test from 'node:test';
import assert from 'node:assert/strict';
import { bubblesBlocked, bubblesVisible, pushHintKey, replyPushMode } from '../src/app/extras-push.js';
import type { BubbleState } from '../src/app-bridge.js';

test('replyPushMode maps app channel and browser support to the four device modes', () => {
  assert.equal(replyPushMode(true, 'app'), 'android');
  assert.equal(replyPushMode(true, 'unsupported'), 'android');
  assert.equal(replyPushMode(false, 'ready'), 'push');
  assert.equal(replyPushMode(false, 'blocked'), 'blocked');
  assert.equal(replyPushMode(false, 'needs-home-screen'), 'hidden');
  assert.equal(replyPushMode(false, 'needs-https'), 'hidden');
  assert.equal(replyPushMode(false, 'app'), 'hidden');
  assert.equal(replyPushMode(false, 'unsupported'), 'hidden');
});

test('pushHintKey explains what hidden-mode devices need, including iPhone Home Screen', () => {
  assert.equal(pushHintKey('needs-home-screen'), 'extrasview.pushNeedsHomeScreen');
  assert.equal(pushHintKey('needs-https'), 'extrasview.pushNeedsHttps');
  assert.equal(pushHintKey('app'), 'extrasview.pushInApp');
  assert.equal(pushHintKey('unsupported'), 'extrasview.pushUnsupported');
  assert.equal(pushHintKey('ready'), null);
  assert.equal(pushHintKey('blocked'), null);
});

test('bubblesVisible shows the bubbles card only inside the Android app on Android 11+', () => {
  const supported: BubbleState = { replies: true, enabled: false, bubbles: true, allowed: true };
  const oldAndroid: BubbleState = { replies: true, enabled: false, bubbles: false, allowed: false };
  assert.equal(bubblesVisible('android', supported), true);
  assert.equal(bubblesVisible('android', oldAndroid), false);
  assert.equal(bubblesVisible('android', null), false);
  assert.equal(bubblesVisible('push', supported), false);
  assert.equal(bubblesVisible('hidden', supported), false);
  assert.equal(bubblesVisible('blocked', supported), false);
});

test('bubblesBlocked flags only when bubbles are turned on in STM but disallowed by Android', () => {
  assert.equal(bubblesBlocked(null), false);
  assert.equal(bubblesBlocked({ replies: true, enabled: false, bubbles: true, allowed: false }), false);
  assert.equal(bubblesBlocked({ replies: true, enabled: true, bubbles: true, allowed: true }), false);
  assert.equal(bubblesBlocked({ replies: true, enabled: true, bubbles: false, allowed: false }), false);
  assert.equal(bubblesBlocked({ replies: true, enabled: true, bubbles: true, allowed: false }), true);
});
