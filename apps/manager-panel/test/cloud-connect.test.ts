import assert from 'node:assert/strict';
import test from 'node:test';
import {
  connectEndpoint,
  resolveDataConnect,
  resolveFirstRunConnect,
  resolveLinksConnect,
  resumeCloudConnects,
  startCloudConnect,
} from '../src/cloud-connect.js';
import type { CollectedResult, WaitingSignIn } from '../src/oauth.js';

function okJson(body: unknown) {
  return async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('connectEndpoint builds backup and fixed-links routes with optional handoff', () => {
  assert.equal(connectEndpoint('google', 'backup', false), '/api/v1/r2/google/connect');
  assert.equal(connectEndpoint('google', 'backup', true), '/api/v1/r2/google/connect?handoff=1');
  assert.equal(connectEndpoint('cloudflare', 'backup', true), '/api/v1/r2/cloudflare/connect?handoff=1');
  assert.equal(connectEndpoint('cloudflare', 'links', false), '/api/v1/r2/cloudflare/connect?for=links');
  assert.equal(connectEndpoint('cloudflare', 'links', true), '/api/v1/r2/cloudflare/connect?for=links&handoff=1');
});

test('startCloudConnect in app always remembers the handoff and collects the result (FirstRun, Data, links)', async () => {
  for (const scenario of [
    { provider: 'google' as const, purpose: 'backup' as const, setup: true, expectedUrl: '/api/v1/r2/google/connect?handoff=1' },
    { provider: 'cloudflare' as const, purpose: 'backup' as const, setup: false, expectedUrl: '/api/v1/r2/cloudflare/connect?handoff=1' },
    { provider: 'cloudflare' as const, purpose: 'links' as const, setup: false, expectedUrl: '/api/v1/r2/cloudflare/connect?for=links&handoff=1' },
  ]) {
    const requested: string[] = [];
    const remembered: WaitingSignIn[] = [];
    const forgotten: Array<string | undefined> = [];
    const assigned: string[] = [];
    const results: CollectedResult[] = [];
    let settleCollected: ((result: CollectedResult) => void) | null = null;

    const stop = await startCloudConnect({
      provider: scenario.provider,
      purpose: scenario.purpose,
      setup: scenario.setup,
      csrfToken: 'csrf-token',
      onResult: (result) => results.push(result),
      onError: () => assert.fail('unexpected error'),
      deps: {
        inFrame: false,
        inApp: true,
        now: () => 1000,
        fetchImpl: async (input) => {
          requested.push(input);
          return new Response(
            JSON.stringify({ url: 'https://oauth.example/start', handoff: 'h-123' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        },
        assign: (url) => assigned.push(url),
        remember: (signIn) => remembered.push(signIn),
        forget: (handoff) => forgotten.push(handoff),
        collect: (handoff, settle) => {
          assert.equal(handoff, 'h-123');
          settleCollected = settle;
          return () => undefined;
        },
      },
    });

    assert.equal(typeof stop, 'function');
    assert.deepEqual(requested, [scenario.expectedUrl]);
    assert.deepEqual(assigned, ['https://oauth.example/start']);
    assert.deepEqual(remembered, [{
      handoff: 'h-123',
      setup: scenario.setup,
      provider: scenario.provider,
      purpose: scenario.purpose,
      startedAt: 1000,
    }]);

    // When the external browser finishes, the app receives the result and forgets the handoff.
    assert.ok(settleCollected);
    (settleCollected as (result: CollectedResult) => void)({ outcome: 'connected', code: '', session: null });
    assert.deepEqual(forgotten, ['h-123']);
    assert.deepEqual(results, [{ outcome: 'connected', code: '', session: null }]);
  }
});

test('startCloudConnect in a plain browser redirects directly without handoff polling', async () => {
  const requested: string[] = [];
  const assigned: string[] = [];
  let remembered = 0;

  const stop = await startCloudConnect({
    provider: 'google',
    purpose: 'backup',
    setup: true,
    csrfToken: 'csrf',
    onResult: () => assert.fail('plain browser redirects instead of polling'),
    onError: () => assert.fail('unexpected error'),
    deps: {
      inFrame: false,
      inApp: false,
      fetchImpl: async (input) => {
        requested.push(input);
        return new Response(JSON.stringify({ url: 'https://accounts.example/oauth' }), { status: 200 });
      },
      assign: (url) => assigned.push(url),
      remember: () => { remembered += 1; },
    },
  });

  assert.equal(stop, null);
  assert.deepEqual(requested, ['/api/v1/r2/google/connect']);
  assert.deepEqual(assigned, ['https://accounts.example/oauth']);
  assert.equal(remembered, 0);
});

test('startCloudConnect hands over URL when framed and popups are blocked', async () => {
  const handedOver: string[] = [];
  let collected = 0;
  let remembered = 0;

  const stop = await startCloudConnect({
    provider: 'cloudflare',
    csrfToken: 'csrf',
    onResult: () => undefined,
    onHandOver: (url) => handedOver.push(url),
    onError: () => assert.fail('unexpected error'),
    deps: {
      inFrame: true,
      inApp: false,
      isPopupsBlocked: () => true,
      fetchImpl: okJson({ url: 'https://dash.example/oauth', handoff: 'h-frame' }),
      remember: () => { remembered += 1; },
      collect: () => { collected += 1; return () => undefined; },
    },
  });

  assert.equal(typeof stop, 'function');
  assert.deepEqual(handedOver, ['https://dash.example/oauth']);
  assert.equal(remembered, 1);
  assert.equal(collected, 1);
});

test('resumeCloudConnects only collects matching handoffs and cleans up without forgetting active ones', () => {
  const waiting: WaitingSignIn[] = [
    { handoff: 'first-run', setup: true, provider: 'google', purpose: 'backup', startedAt: 10 },
    { handoff: 'data-cf', setup: false, provider: 'cloudflare', purpose: 'backup', startedAt: 20 },
    { handoff: 'links-cf', setup: false, provider: 'cloudflare', purpose: 'links', startedAt: 30 },
  ];
  const collected: string[] = [];
  const forgotten: Array<string | undefined> = [];
  const stopped: string[] = [];
  const settled: Array<[string, CollectedResult]> = [];

  const stop = resumeCloudConnects({
    match: (signIn) => signIn.setup,
    onResult: (signIn, result) => settled.push([signIn.handoff, result]),
    deps: {
      list: () => waiting,
      forget: (handoff) => forgotten.push(handoff),
      collect: (handoff, settle) => {
        collected.push(handoff);
        settle({ outcome: 'connected', code: '', session: null });
        return () => stopped.push(handoff);
      },
    },
  });

  assert.deepEqual(collected, ['first-run']);
  assert.deepEqual(forgotten, ['first-run']);
  assert.equal(settled.length, 1);
  assert.equal(settled[0]?.[0], 'first-run');
  stop();
  assert.deepEqual(stopped, ['first-run']);
});

test('connect result resolvers handle every outcome at each call site', () => {
  // FirstRun
  assert.deepEqual(resolveFirstRunConnect('google', { outcome: 'connected', code: '' }), { kind: 'done', openConnect: false });
  assert.deepEqual(resolveFirstRunConnect('cloudflare', { outcome: 'choose_account', code: '' }), { kind: 'done', openConnect: true });
  assert.deepEqual(resolveFirstRunConnect('cloudflare', { outcome: 'links', code: '' }), { kind: 'done', openConnect: false });
  assert.deepEqual(resolveFirstRunConnect('google', { outcome: 'error', code: 'google_authorization_denied' }), {
    kind: 'error',
    provider: 'google',
    code: 'google_authorization_denied',
  });

  // DataPage
  assert.deepEqual(resolveDataConnect('google', { outcome: 'connected', code: '' }), { kind: 'connected', provider: 'google' });
  assert.deepEqual(resolveDataConnect('cloudflare', { outcome: 'connected', code: '' }), { kind: 'connected', provider: 'cloudflare' });
  assert.deepEqual(resolveDataConnect('cloudflare', { outcome: 'choose_account', code: '' }), { kind: 'choose_account' });
  assert.deepEqual(resolveDataConnect('cloudflare', { outcome: 'links', code: '' }), { kind: 'links' });
  assert.deepEqual(resolveDataConnect('cloudflare', { outcome: 'error', code: 'cloudflare_r2_not_enabled' }), {
    kind: 'error',
    provider: 'cloudflare',
    code: 'cloudflare_r2_not_enabled',
  });
  assert.deepEqual(resolveDataConnect('google', { outcome: 'error', code: 'google_authorization_denied' }), {
    kind: 'error',
    provider: 'google',
    code: 'google_authorization_denied',
  });

  // Fixed links
  assert.deepEqual(resolveLinksConnect({ outcome: 'links', code: '' }), { kind: 'links' });
  assert.deepEqual(resolveLinksConnect({ outcome: 'error', code: 'cloudflare_authorization_denied' }), {
    kind: 'error',
    code: 'cloudflare_authorization_denied',
  });
  assert.deepEqual(resolveLinksConnect({ outcome: 'connected', code: '' }), {
    kind: 'error',
    code: '',
  });
});
