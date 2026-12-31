import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { legalBundle } from '../../../packages/legal/src/index.js';
import { failures, translator } from '../src/i18n.js';
import { LegalSheet } from '../src/app/legal-sheet.js';
import { buildAuthRequest, resolveAuthError, SignInScreen, splitTermsLine } from '../src/app/sign-in.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');
const enFail = failures('en');

function withMockWindow(hostname: string, run: () => void): void {
  const previous = (globalThis as Record<string, unknown>).window;
  const fakeWindow: Record<string, unknown> = { location: { hostname } };
  fakeWindow.self = fakeWindow;
  fakeWindow.top = fakeWindow;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  try {
    run();
  } finally {
    if (previous === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = previous;
  }
}

test('buildAuthRequest builds login and setup payloads with terms and confirmation', () => {
  assert.deepEqual(buildAuthRequest('login', 'secret-1'), {
    path: '/api/v1/auth/login',
    body: { password: 'secret-1' },
  });
  assert.deepEqual(buildAuthRequest('setup', 'secret-2'), {
    path: '/api/v1/setup/password',
    body: {
      password: 'secret-2',
      confirmPassword: 'secret-2',
      termsAccepted: true,
      telemetryAccepted: true,
    },
  });
});

test('resolveAuthError handles 429 rate limiting and server error codes in both locales', () => {
  assert.equal(resolveAuthError(429, null, vi, viFail), vi('signin.rateLimited'));
  assert.equal(resolveAuthError(429, { error: { code: 'rate_limited' } }, en, enFail), en('signin.rateLimited'));
  assert.equal(resolveAuthError(401, { error: { code: 'invalid_credentials' } }, vi, viFail), vi('signin.authError'));
  assert.equal(resolveAuthError(400, { error: { code: 'invalid_password' } }, en, enFail), en('signin.passwordRejected'));
  assert.equal(resolveAuthError(400, { error: { code: 'notice_acceptance_required' } }, vi, viFail), vi('signin.termsRequired'));
  assert.equal(resolveAuthError(409, { error: { code: 'already_configured' } }, en, enFail), en('signin.alreadyConfigured'));
  assert.equal(resolveAuthError(409, { error: { code: 'setup_required' } }, vi, viFail), vi('signin.setupNeeded'));
  assert.equal(resolveAuthError(500, { error: { code: 'other', message: 'Boom' } }, en, enFail), 'Boom');
});

test('splitTermsLine splits signin and welcome terms sentences around {terms}', () => {
  const viSignIn = splitTermsLine(vi('signin.termsLine'));
  assert.equal(`${viSignIn.before}${vi('signin.terms')}${viSignIn.after}`, 'Tiếp tục là bạn đồng ý với Điều khoản.');

  const enWelcome = splitTermsLine(en('welcome.termsLine'));
  assert.equal(`${enWelcome.before}${en('welcome.terms')}${enWelcome.after}`, 'Starting means you agree to the Terms.');
});

test('SignInScreen renders login, setup, needsReset, and app modes with expected controls', () => {
  withMockWindow('127.0.0.1', () => {
    const common = {
      t: vi,
      preferences: { locale: 'vi' as const, theme: 'dark' as const },
      onPreferencesChange: () => undefined,
      onSignedIn: () => undefined,
    };

    const loginHtml = renderToStaticMarkup(createElement(SignInScreen, { ...common, mode: 'login', signedOut: true }));
    assert.ok(loginHtml.includes(vi('signin.title')));
    assert.ok(loginHtml.includes(vi('signin.expired')));
    assert.ok(loginHtml.includes(vi('signin.enter')));
    assert.ok(loginHtml.includes(vi('signin.forgot')));
    assert.ok(loginHtml.includes('Tiếng Việt'));
    assert.ok(loginHtml.includes('English'));
    assert.ok(loginHtml.includes('/brand-mark.png'));

    const setupHtml = renderToStaticMarkup(createElement(SignInScreen, { ...common, mode: 'setup', signedOut: false }));
    assert.ok(setupHtml.includes(vi('signin.setupTitle')));
    assert.equal((setupHtml.match(/<input\b/gu) ?? []).length, 1);
    assert.ok(setupHtml.includes(vi('signin.terms')));
    assert.ok(!setupHtml.includes(vi('signin.forgot')));

    const resetHtml = renderToStaticMarkup(createElement(SignInScreen, { ...common, mode: 'needsReset', signedOut: false }));
    assert.ok(resetHtml.includes(vi('signin.getCode')));
    assert.equal((resetHtml.match(/<input\b/gu) ?? []).length, 0);

    const appHtml = renderToStaticMarkup(createElement(SignInScreen, { ...common, mode: 'app', signedOut: false }));
    assert.ok(appHtml.includes(vi('signin.appOnly')));
    assert.equal((appHtml.match(/<input\b/gu) ?? []).length, 0);
  });
});

test('LegalSheet renders all compiled legal documents in a wide sheet', () => {
  const html = renderToStaticMarkup(createElement(LegalSheet, {
    t: vi,
    locale: 'vi',
    onClose: () => undefined,
  }));
  const bundle = legalBundle('vi');
  assert.ok(html.includes('sheet-wide'));
  assert.ok(html.includes(vi('legal.title')));
  for (const doc of bundle.documents) {
    assert.ok(html.includes(doc.short), doc.id);
  }
  assert.ok(html.includes(bundle.documents[0]!.title));
  assert.ok(html.includes(`${bundle.meta.site}/vi/terms`));
});
