import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanConnectReturnUrl,
  connectErrorMessage,
  isConnectCanceled,
  planConnectReaction,
  providerLabel,
  readConnectReturn,
} from '../src/app/connect-logic.js';
import { failures, translator } from '../src/i18n.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');
const enFail = failures('en');

test('readConnectReturn parses Google and Cloudflare query outcomes and ignores signed_in', () => {
  assert.equal(readConnectReturn(''), null);
  assert.equal(readConnectReturn('?foo=bar'), null);
  assert.equal(readConnectReturn('?cloudflare=signed_in'), null);

  assert.deepEqual(readConnectReturn('?google=connected'), {
    provider: 'google',
    purpose: 'backup',
    returned: { outcome: 'connected', code: '', collected: false, app: false },
  });

  assert.deepEqual(readConnectReturn('?cloudflare=choose_account&handoff=1'), {
    provider: 'cloudflare',
    purpose: 'backup',
    returned: { outcome: 'choose_account', code: '', collected: true, app: false },
  });

  assert.deepEqual(readConnectReturn('?cloudflare=links'), {
    provider: 'cloudflare',
    purpose: 'links',
    returned: { outcome: 'links', code: '', collected: false, app: false },
  });

  assert.deepEqual(readConnectReturn('?cloudflare=error&cloudflare_error=cloudflare_r2_not_enabled'), {
    provider: 'cloudflare',
    purpose: 'backup',
    returned: { outcome: 'error', code: 'cloudflare_r2_not_enabled', collected: false, app: false },
  });

  assert.deepEqual(readConnectReturn('?google=error&google_error=google_authorization_denied'), {
    provider: 'google',
    purpose: 'backup',
    returned: { outcome: 'error', code: 'google_authorization_denied', collected: false, app: false },
  });
});

test('cleanConnectReturnUrl removes OAuth params while keeping the hash and unrelated params', () => {
  assert.equal(cleanConnectReturnUrl('/', '?google=connected', '#data'), '/#data');
  assert.equal(
    cleanConnectReturnUrl('/', '?cloudflare=error&cloudflare_error=access_denied&handoff=1&app=1', '#access'),
    '/#access',
  );
  assert.equal(
    cleanConnectReturnUrl('/panel', '?tab=1&google=connected&google_error=x', '#data'),
    '/panel?tab=1#data',
  );
});

test('isConnectCanceled treats user denial and cancellation as non-error cancellations', () => {
  for (const code of [
    'google_authorization_denied',
    'cloudflare_authorization_denied',
    'access_denied',
    'canceled',
    'cancelled',
  ]) {
    assert.equal(isConnectCanceled(code), true, code);
  }
  assert.equal(isConnectCanceled('cloudflare_r2_not_enabled'), false);
  assert.equal(isConnectCanceled('login_required'), false);
  assert.equal(isConnectCanceled(''), false);
});

test('planConnectReaction routes backup and links outcomes cleanly', () => {
  assert.deepEqual(planConnectReaction('google', 'backup', { outcome: 'connected', code: '' }), {
    kind: 'connected',
    provider: 'google',
    enableBackup: true,
  });
  assert.deepEqual(planConnectReaction('cloudflare', 'backup', { outcome: 'connected', code: '' }), {
    kind: 'connected',
    provider: 'cloudflare',
    enableBackup: true,
  });
  assert.deepEqual(planConnectReaction('cloudflare', 'backup', { outcome: 'choose_account', code: '' }), {
    kind: 'choose_account',
  });
  assert.deepEqual(
    planConnectReaction('cloudflare', 'backup', { outcome: 'error', code: 'cloudflare_r2_not_enabled' }),
    { kind: 'activate_r2' },
  );
  assert.deepEqual(
    planConnectReaction('google', 'backup', { outcome: 'error', code: 'google_authorization_denied' }),
    { kind: 'canceled' },
  );
  assert.deepEqual(
    planConnectReaction('cloudflare', 'backup', { outcome: 'error', code: 'cloudflare_authorization_denied' }),
    { kind: 'canceled' },
  );
  assert.deepEqual(
    planConnectReaction('google', 'backup', { outcome: 'error', code: 'google_broker_unavailable' }),
    { kind: 'error', provider: 'google', code: 'google_broker_unavailable' },
  );

  // Fixed-links flow
  assert.deepEqual(planConnectReaction('cloudflare', 'links', { outcome: 'links', code: '' }), {
    kind: 'links',
  });
  assert.deepEqual(
    planConnectReaction('cloudflare', 'links', { outcome: 'error', code: 'cloudflare_authorization_denied' }),
    { kind: 'canceled' },
  );
  assert.deepEqual(
    planConnectReaction('cloudflare', 'links', { outcome: 'connected', code: '' }),
    { kind: 'error', provider: 'cloudflare', code: '' },
  );
});

test('connectErrorMessage and providerLabel return short localized strings', () => {
  assert.equal(providerLabel('google', vi), 'Google Drive');
  assert.equal(providerLabel('cloudflare', en), 'Cloudflare');
  assert.equal(connectErrorMessage(vi, viFail, 'google', 'login_required'), vi('connecting.loginRequired'));
  assert.equal(connectErrorMessage(en, enFail, 'cloudflare', 'cloudflare_state_mismatch'), en('connecting.expired'));
  assert.equal(connectErrorMessage(vi, viFail, 'google', 'google_broker_busy'), vi('connecting.unavailable'));
  assert.equal(connectErrorMessage(en, enFail, 'cloudflare', 'unknown_code_xyz'), en('connecting.failed'));
});
