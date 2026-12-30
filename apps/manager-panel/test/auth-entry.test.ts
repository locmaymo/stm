import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appToken,
  chooseEntryScreen,
  createAppReauth,
  exchangeAppToken,
  readAppTokenFromHash,
  setAppToken,
  takeAppTokenFromLocation,
  type AppTokenStorage,
} from '../src/auth-entry.js';

function memoryStorage(): AppTokenStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

test('chooseEntryScreen selects app, needsReset, setup, or login in priority order', () => {
  assert.equal(chooseEntryScreen({ setupRequired: false, app: true, needsReset: false }), 'app');
  assert.equal(chooseEntryScreen({ setupRequired: true, app: true, needsReset: false }), 'app');
  assert.equal(chooseEntryScreen({ setupRequired: false, app: false, needsReset: true }), 'needsReset');
  assert.equal(chooseEntryScreen({ setupRequired: true, app: false, needsReset: true }), 'needsReset');
  assert.equal(chooseEntryScreen({ setupRequired: true, app: false, needsReset: false }), 'setup');
  assert.equal(chooseEntryScreen({ setupRequired: false, app: false, needsReset: false }), 'login');
  assert.equal(chooseEntryScreen({ setupRequired: true }), 'setup');
  assert.equal(chooseEntryScreen({ setupRequired: false }), 'login');
});

test('readAppTokenFromHash extracts only non-empty #app= fragments', () => {
  assert.equal(readAppTokenFromHash('#app=secret-token-123'), 'secret-token-123');
  assert.equal(readAppTokenFromHash('#app=tok%2Ben%3D1'), 'tok+en=1');
  assert.equal(readAppTokenFromHash('#app='), null);
  assert.equal(readAppTokenFromHash('#app=%20%20'), null);
  assert.equal(readAppTokenFromHash('#overview'), null);
  assert.equal(readAppTokenFromHash('#gallery'), null);
  assert.equal(readAppTokenFromHash(''), null);
});

test('takeAppTokenFromLocation stores the token and strips the fragment via replaceState', () => {
  const storage = memoryStorage();
  setAppToken(null, storage);
  const replaced: string[] = [];
  const history = {
    replaceState: (_data: unknown, _unused: string, url?: string | URL | null) => {
      replaced.push(String(url ?? ''));
    },
  };

  const token = takeAppTokenFromLocation(
    { pathname: '/', search: '?lang=vi', hash: '#app=my-token' },
    history,
    storage,
  );
  assert.equal(token, 'my-token');
  assert.deepEqual(replaced, ['/?lang=vi']);
  assert.equal(appToken(storage), 'my-token');
  assert.equal(storage.getItem('stm_app_token'), 'my-token');

  // Non-app hash leaves the URL untouched.
  const none = takeAppTokenFromLocation(
    { pathname: '/', search: '', hash: '#data' },
    history,
    storage,
  );
  assert.equal(none, null);
  assert.equal(replaced.length, 1);

  setAppToken(null, storage);
  assert.equal(appToken(storage), null);
});

test('app token still works in memory when sessionStorage throws', () => {
  const blocked: AppTokenStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
  };
  setAppToken('mem-only-token', blocked);
  assert.equal(appToken(blocked), 'mem-only-token');
  setAppToken(null, blocked);
  assert.equal(appToken(blocked), null);
});

test('app token falls back to sessionStorage when memory was cleared', () => {
  const storage = memoryStorage();
  setAppToken(null, storage);
  storage.setItem('stm_app_token', 'from-session-storage');
  assert.equal(appToken(storage), 'from-session-storage');
  setAppToken(null, storage);
});

test('exchangeAppToken posts to /api/v1/auth/app and parses the session', async () => {
  const seen: Array<{ url: string; body: string }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), body: String(init?.body ?? '') });
    return new Response(
      JSON.stringify({ session: { csrfToken: 'csrf-1' }, token: 'sess-1', firstRun: true, managerPassword: false }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const session = await exchangeAppToken('app-tok', fetchImpl);
  assert.deepEqual(seen, [{ url: '/api/v1/auth/app', body: JSON.stringify({ token: 'app-tok' }) }]);
  assert.deepEqual(session, { csrfToken: 'csrf-1', token: 'sess-1', firstRun: true, managerPassword: false });

  const rejected = await exchangeAppToken(
    'bad-tok',
    (async () => new Response(JSON.stringify({ error: { code: 'invalid_credentials' } }), { status: 401 })) as unknown as typeof fetch,
  );
  assert.equal(rejected, null);
});

test('createAppReauth retries once on 401 and refuses loops until marked healthy', async () => {
  let calls = 0;
  const reauth = createAppReauth({
    readToken: () => 'held-token',
    exchange: async () => {
      calls += 1;
      return { csrfToken: `csrf-${calls}`, token: `tok-${calls}`, firstRun: false, managerPassword: false };
    },
  });

  // First 401 triggers one exchange.
  const first = await reauth.tryRecover();
  assert.equal(first?.csrfToken, 'csrf-1');
  assert.equal(calls, 1);
  assert.equal(reauth.attempted(), true);

  // Immediate second 401 (without any successful call in between) does NOT retry again.
  const second = await reauth.tryRecover();
  assert.equal(second, null);
  assert.equal(calls, 1);

  // After a real API call succeeds, a future 401 may recover once again.
  reauth.markHealthy();
  assert.equal(reauth.attempted(), false);
  const third = await reauth.tryRecover();
  assert.equal(third?.csrfToken, 'csrf-2');
  assert.equal(calls, 2);
});

test('createAppReauth does nothing without a token and does not retry a failed exchange', async () => {
  let calls = 0;
  const noToken = createAppReauth({
    readToken: () => null,
    exchange: async () => { calls += 1; return null; },
  });
  assert.equal(await noToken.tryRecover(), null);
  assert.equal(calls, 0);

  const failing = createAppReauth({
    readToken: () => 'bad-token',
    exchange: async () => { calls += 1; return null; },
  });
  assert.equal(await failing.tryRecover(), null);
  assert.equal(await failing.tryRecover(), null);
  assert.equal(calls, 1);
});
