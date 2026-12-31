import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConfigSettings } from '../../../packages/contracts/src/index.js';
import { changedSettings, offeredConfigSettings, yamlProblem } from '../src/config-settings.js';

function makeSettings(overrides: Partial<ConfigSettings> = {}): ConfigSettings {
  return {
    listen: false,
    listenAddress: { ipv4: '0.0.0.0', ipv6: '[::]' },
    whitelistMode: true,
    port: 8002,
    enableUserAccounts: false,
    basicAuthMode: false,
    sslEnabled: false,
    enableCorsProxy: false,
    disableCsrfProtection: false,
    lazyLoadCharacters: false,
    useDiskCache: true,
    memoryCacheCapacity: '100mb',
    requestCompression: false,
    extensions: true,
    extensionAutoUpdate: true,
    allowKeysExposure: false,
    chatBackups: true,
    chatBackupCount: 50,
    requestProxyEnabled: false,
    requestProxyUrl: 'socks5://username:password@example.com:1080',
    ...overrides,
  };
}

test('a file that could not be written is caught before the editor closes', async () => {
  assert.equal(await yamlProblem('listen: false\nperformance:\n  lazyLoadCharacters: true\n'), null);
  const unclosed = await yamlProblem('listen: [unclosed\n');
  assert.ok(unclosed);
  assert.match(unclosed.detail, /at line \d+, column \d+/u, 'the parser says where');
  // Parses, but is not a file of settings.
  assert.deepEqual(await yamlProblem('- just\n- a list\n'), { detail: '' });
  assert.deepEqual(await yamlProblem(''), { detail: '' });
});

test('offeredConfigSettings strips read-only keys and treats the shipped example proxy as empty', () => {
  const offered = offeredConfigSettings(makeSettings());
  assert.equal(offered.requestProxyUrl, '');
  assert.equal(offered.useDiskCache, true);
  assert.equal('port' in offered, false);
  assert.equal('listen' in offered, false);
});

test('changedSettings returns only modified fields or null when unchanged', () => {
  const saved = offeredConfigSettings(makeSettings());
  assert.equal(changedSettings({ ...saved }, saved), null);
  assert.deepEqual(
    changedSettings({ ...saved, lazyLoadCharacters: true, allowKeysExposure: true }, saved),
    { lazyLoadCharacters: true, allowKeysExposure: true },
  );
  assert.deepEqual(
    changedSettings({ memoryCacheCapacity: '250mb' }, saved),
    { memoryCacheCapacity: '250mb' },
  );
});
