import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudflareReturn, collectCloudflareResult, forgetSignIn, inDesktopApp, inPhoneApp, inStmApp, isReturnWindow, popupsBlocked, rememberSignIn, returnWindowMode, savePopupsBlocked, waitingSignIns, whenAbandoned, type CollectedResult } from '../src/oauth.js';

test('the outcome is read from the address the manager sent the browser back to', () => {
  assert.deepEqual(cloudflareReturn('?cloudflare=signed_in'), { outcome: 'signed_in', code: '', collected: false, app: false });
  assert.deepEqual(cloudflareReturn('?cloudflare=connected&handoff=1'), { outcome: 'connected', code: '', collected: true, app: false });
  assert.deepEqual(cloudflareReturn('?cloudflare=error&cloudflare_error=login_required'), { outcome: 'error', code: 'login_required', collected: false, app: false });
  assert.deepEqual(cloudflareReturn('?cloudflare=signed_in&handoff=1&app=1'), { outcome: 'signed_in', code: '', collected: true, app: true });
});

test('a Google sign-in that ends in the phone browser is sent back to the app too', () => {
  const returned = cloudflareReturn('?google=signed_in&handoff=1&app=1');
  assert.deepEqual(returned, { outcome: 'signed_in', code: '', collected: true, app: true });
  assert.equal(isReturnWindow(returned, { opener: null }), true);
  assert.deepEqual(cloudflareReturn('?google=error&google_error=google_not_owner&handoff=1'), { outcome: 'error', code: 'google_not_owner', collected: true, app: false });
  // A console that went to Google itself is still a console when it comes back.
  assert.equal(isReturnWindow(cloudflareReturn('?google=signed_in'), { opener: null }), false);
});

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
}

test('sign-ins still waiting outlive the page that started them', () => {
  const storage = memoryStorage();
  const now = Date.now();
  rememberSignIn({ handoff: 'first', setup: true, startedAt: now }, storage);
  // Pressed again: the first page is still open in the browser, and counts.
  rememberSignIn({ handoff: 'second', setup: false, startedAt: now + 1 }, storage);
  assert.deepEqual(waitingSignIns(now, storage).map((item) => [item.handoff, item.setup]), [['first', true], ['second', false]]);

  forgetSignIn('first', storage);
  assert.deepEqual(waitingSignIns(now, storage).map((item) => item.handoff), ['second']);
  // The manager has dropped it by then, so there is nothing left to ask for.
  assert.deepEqual(waitingSignIns(now + 11 * 60 * 1000, storage), []);

  forgetSignIn(undefined, storage);
  assert.equal(storage.getItem('stm-signins-waiting'), null);
});

test('what cannot be read is no waiting sign-in, and nothing throws', () => {
  for (const stored of ['{', '{}', '[1,null,{"handoff":""},{"handoff":"a"}]']) {
    assert.deepEqual(waitingSignIns(0, { ...memoryStorage(), getItem: () => stored }), []);
  }
  const denied = () => { throw new Error('denied'); };
  const blocked = { getItem: denied, setItem: denied, removeItem: denied };
  assert.deepEqual(waitingSignIns(0, blocked), []);
  assert.doesNotThrow(() => { rememberSignIn({ handoff: 'a', setup: false, startedAt: 0 }, blocked); forgetSignIn(undefined, blocked); });
});

test('an address that says nothing about a sign-in is not one', () => {
  assert.equal(cloudflareReturn(''), null);
  assert.equal(cloudflareReturn('?tab=data'), null);
  // Anything the manager does not send is not an outcome, whoever put it there.
  assert.equal(cloudflareReturn('?cloudflare=yes'), null);
  assert.equal(cloudflareReturn('?cloudflare='), null);
});

test('the manager saying so is what makes this a window rather than a console', () => {
  // The one signal that survives the trip. Cloudflare severs the opener on the
  // way out and the window comes home unable to tell what it is.
  const collected = cloudflareReturn('?cloudflare=signed_in&handoff=1');
  assert.equal(isReturnWindow(collected, { opener: null }), true);

  // An opener still counts, for a window this manager was never told about.
  const plain = cloudflareReturn('?cloudflare=signed_in');
  assert.equal(isReturnWindow(plain, { opener: {} }), true);
  assert.equal(isReturnWindow(plain, { opener: null }), false);

  // And a console that has not been anywhere is never held up.
  assert.equal(isReturnWindow(null, { opener: {} }), false);
});

/** A manager that answers `ready: false` a few times, then with the result. */
function manager(replies: readonly unknown[], status = 200) {
  let asked = 0;
  return {
    asked: () => asked,
    fetchImpl: (async () => {
      const body = replies[Math.min(asked, replies.length - 1)];
      asked += 1;
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch,
  };
}

/**
 * Runs the waiting at once, and only so many times.
 *
 * Bounded because a manager that never becomes ready is a poll that never
 * stops, and in a test with no clock to run out that is a hang rather than a
 * failure.
 */
function immediately(times = 4) {
  let left = times;
  return (run: () => void) => { if (left > 0) { left -= 1; run(); } };
}

async function settled(stub: ReturnType<typeof manager>): Promise<CollectedResult | null> {
  let result: CollectedResult | null = null;
  collectCloudflareResult('a-name', (value) => { result = value; }, { fetchImpl: stub.fetchImpl, wait: immediately() });
  // The loop is a chain of promises; let it run out.
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  return result;
}

test('the answer is collected from the manager, because the window cannot bring it', async () => {
  const stub = manager([
    { ready: false },
    { ready: false },
    { ready: true, outcome: 'signed_in', code: '', session: { csrfToken: 'csrf' }, token: 'session-token' },
  ]);
  assert.deepEqual(await settled(stub), {
    outcome: 'signed_in',
    code: '',
    session: { csrfToken: 'csrf', token: 'session-token' },
  });
  // Asked until it had one, and not again afterwards.
  assert.equal(stub.asked(), 3);
});

test('an outcome with no session is carried through rather than swallowed', async () => {
  // Signing in is not the only thing that ends this way round, and a console
  // told nothing watches a spinner that has stopped meaning anything.
  const stub = manager([{ ready: true, outcome: 'error', code: 'cloudflare_not_owner' }]);
  assert.deepEqual(await settled(stub), { outcome: 'error', code: 'cloudflare_not_owner', session: null });
});

test('a half-written session is no session at all', async () => {
  // Rather than a console that believes it is signed in and holds nothing to
  // prove it, which is a sign-in screen that will not come back.
  for (const reply of [
    { ready: true, outcome: 'signed_in', session: { csrfToken: 'csrf' } },
    { ready: true, outcome: 'signed_in', token: 'session-token' },
    { ready: true, outcome: 'signed_in', session: {}, token: 'session-token' },
  ]) {
    assert.equal((await settled(manager([reply])))?.session, null);
  }
});

test('a name the manager does not know ends the asking', async () => {
  // Spent, expired, or never issued. Asking again cannot change any of those.
  const stub = manager([{ error: { code: 'not_found' } }], 404);
  assert.equal(await settled(stub), null);
  assert.equal(stub.asked(), 1);
});

test('a sign-in that will never be answered is said to be lost, once', async () => {
  let lost = 0;
  collectCloudflareResult('gone', () => assert.fail('nothing was ready'), { fetchImpl: manager([{}], 404).fetchImpl, wait: immediately(), lost: () => { lost += 1; } });
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  assert.equal(lost, 1);

  let now = 0;
  collectCloudflareResult('slow', () => assert.fail('nothing was ready'), { fetchImpl: manager([{ ready: false }]).fetchImpl, now: () => { const at = now; now += 11 * 60 * 1000; return at; }, wait: immediately(), lost: () => { lost += 1; } });
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  assert.equal(lost, 2);
});

test('nonsense in the answer is not an outcome', async () => {
  for (const reply of [{ ready: true }, { ready: true, outcome: 'whatever' }, { ready: 'yes', outcome: 'signed_in' }]) {
    assert.equal(await settled(manager([reply])), null);
  }
});

test('collecting stops when the console asking is done with it', async () => {
  const stub = manager([{ ready: false }]);
  const stop = collectCloudflareResult('a-name', () => assert.fail('nothing was ready'), { fetchImpl: stub.fetchImpl, wait: immediately() });
  stop();
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  assert.ok(stub.asked() <= 1, `asked ${stub.asked()} times after being stopped`);
});

/** Holds each wait until the test lets it run, so ordering is the test's. */
function queued() {
  const pending: Array<() => void> = [];
  return {
    wait: (run: () => void) => { pending.push(run); },
    run: (times = 1) => { for (let turn = 0; turn < times && pending.length > 0; turn += 1) pending.shift()!(); },
  };
}

test('a window the reader shut without finishing stops the console waiting on it', () => {
  // Otherwise the sign-in screen waits on an answer that is not coming, with
  // its buttons disabled, so they cannot start another one either.
  const clock = queued();
  let abandoned = 0;
  whenAbandoned({ closed: true } as Window, () => { abandoned += 1; }, { wait: clock.wait });
  clock.run();
  assert.equal(abandoned, 0, 'not the instant it closes: a window that finished closes too');
  clock.run();
  assert.equal(abandoned, 1);
});

test('a window still open is left alone, however long it takes', () => {
  const clock = queued();
  let abandoned = 0;
  whenAbandoned({ closed: false } as Window, () => { abandoned += 1; }, { wait: clock.wait });
  clock.run(20);
  assert.equal(abandoned, 0);
});

test('a window that closed because it finished is never called abandoned', () => {
  // It closes the moment it gets home, before the console has collected what
  // it left; collecting the answer is what stops this.
  const clock = queued();
  let abandoned = 0;
  const stop = whenAbandoned({ closed: true } as Window, () => { abandoned += 1; }, { wait: clock.wait });
  clock.run();
  stop();
  clock.run(5);
  assert.equal(abandoned, 0);
});

test('a browser that refuses a window is only asked once', () => {
  /*
   * The refusal belongs to the frame, not to the press. Asking again on every
   * press costs the reader a second pop-up warning and buys nothing, while the
   * thing that does work - an ordinary link they press themselves - is what
   * the console offers instead once it knows.
   */
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  assert.equal(popupsBlocked(storage), false);
  savePopupsBlocked(true, storage);
  assert.equal(popupsBlocked(storage), true);
  // A browser that starts allowing them again is believed just as readily.
  savePopupsBlocked(false, storage);
  assert.equal(popupsBlocked(storage), false);

  // A private window, or a frame with site data blocked, throws on both. The
  // console then tries a window again, which is where it started.
  const blocked = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
  };
  assert.equal(popupsBlocked(blocked), false);
  assert.doesNotThrow(() => savePopupsBlocked(true, blocked));
});

test('the phone and desktop apps are recognised by the names they add to their user agents, and nothing else is', () => {
  const androidUa = 'Mozilla/5.0 (Linux; Android 11; LM-V500N Build/RKQ1; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 STMAndroid/1.0.0';
  const desktopUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132.0.0.0 Safari/537.36 Edg/132.0.0.0 STMDesktop/1.0.0';
  const browserUa = 'Mozilla/5.0 (Linux; Android 11; LM-V500N) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
  assert.equal(inPhoneApp(androidUa), true);
  assert.equal(inPhoneApp(desktopUa), false);
  assert.equal(inPhoneApp(browserUa), false);
  assert.equal(inPhoneApp('Mozilla/5.0 NotSTMAndroid/1.0'), false);
  assert.equal(inDesktopApp(desktopUa), true);
  assert.equal(inDesktopApp(androidUa), false);
  assert.equal(inDesktopApp(browserUa), false);
  assert.equal(inDesktopApp('Mozilla/5.0 NotSTMDesktop/1.0'), false);
  assert.equal(inStmApp(androidUa), true);
  assert.equal(inStmApp(desktopUa), true);
  assert.equal(inStmApp(browserUa), false);
});

test('app=1 return page uses Android intent on Android and desktop notice on Windows without opening a second console', () => {
  const androidBrowser = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
  const windowsBrowser = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132.0.0.0 Safari/537.36';
  assert.equal(returnWindowMode(true, androidBrowser), 'androidApp');
  assert.equal(returnWindowMode(true, windowsBrowser), 'desktopApp');
  assert.equal(returnWindowMode(false, windowsBrowser), 'popup');

  // Even without handoff=1, app=1 is always a return window and never loads a second console.
  const appOnly = cloudflareReturn('?google=connected&app=1');
  assert.equal(isReturnWindow(appOnly, { opener: null }), true);
});

test('waitingSignIns preserves provider and purpose for resumed cloud connections', () => {
  const storage = memoryStorage();
  const now = Date.now();
  rememberSignIn({ handoff: 'g1', setup: true, provider: 'google', purpose: 'backup', startedAt: now }, storage);
  rememberSignIn({ handoff: 'c1', setup: false, provider: 'cloudflare', purpose: 'links', startedAt: now + 1 }, storage);
  assert.deepEqual(waitingSignIns(now, storage), [
    { handoff: 'g1', setup: true, provider: 'google', purpose: 'backup', startedAt: now },
    { handoff: 'c1', setup: false, provider: 'cloudflare', purpose: 'links', startedAt: now + 1 },
  ]);
});
