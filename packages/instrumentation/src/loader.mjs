/* global URL */
import { Module, register } from 'node:module';
import { createReplyFromEnvironment, installFetchObserver } from './observer.mjs';

const marker = Symbol.for('sillytavern-manager.instrumentation');

if (!globalThis[marker]) {
  globalThis[marker] = true;
  // The last finished reply, for a phone the reader left; see observer.mjs.
  const reply = createReplyFromEnvironment();
  globalThis.fetch = installFetchObserver(globalThis.fetch, { reply });
  // Shared across global fetch, the CJS bridge below, and the ESM node-fetch hook.
  globalThis.__stmInstrumentationOptions = { reply };

  // SillyTavern imports node-fetch directly. The ESM hook covers node-fetch v3;
  // this CJS bridge keeps older releases observable too.
  const originalLoad = Module._load;
  Module._load = function managerInstrumentedLoad(request, parent, isMain) {
    const loaded = originalLoad.call(this, request, parent, isMain);
    if (request !== 'node-fetch' || typeof loaded !== 'function') return loaded;
    return installFetchObserver(loaded, { reply });
  };
  register(new URL('./node-fetch-hook.mjs', import.meta.url), { parentURL: import.meta.url });
}
