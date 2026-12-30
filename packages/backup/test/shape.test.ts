import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { getPlatformPaths } from '../../platform/src/index.js';
import type { Profile } from '../../contracts/src/index.js';
import { BackupError, BackupStore, ZipWriter } from '../src/index.js';
import { CaseNameTracker, MAX_ARCHIVE_WRAPPER_DEPTH, RECOGNIZED_DATA_NAMES, isConfigName, normalizeSeparators, readArchiveShape } from '../src/shape.js';

interface TestEnv {
  readonly root: string;
  readonly profile: Profile;
  readonly userRoot: string;
  readonly store: BackupStore;
}

async function createEnv(label: string): Promise<TestEnv> {
  const root = await mkdtemp(join(tmpdir(), `stm-shape-${label}-`));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const runtimePath = join(root, 'runtime');
  const dataPath = join(runtimePath, 'data');
  const userRoot = join(dataPath, 'default-user');
  const configPath = join(runtimePath, 'config.yaml');
  await mkdir(userRoot, { recursive: true });
  await writeFile(configPath, 'port: 8000\n', 'utf8');
  const profile: Profile = {
    id: `profile-${label}`,
    name: 'Default',
    installationId: 'inst-1',
    runtimePath,
    configPath,
    dataPath,
    layout: 'data',
    active: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    activatedAt: new Date().toISOString(),
  };
  return { root, profile, userRoot, store: new BackupStore({ paths, logger: () => undefined }) };
}

/** Build a real ZIP on disk using `ZipWriter`. */
async function writeZip(dir: string, entries: ReadonlyArray<readonly [string, string | Buffer]>): Promise<string> {
  const archivePath = join(dir, 'fixture.zip');
  const writer = new ZipWriter(archivePath);
  for (const [name, body] of entries) {
    const buffer = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    await writer.addStream(name, Readable.from([buffer]), buffer.length);
  }
  await writer.finish();
  return archivePath;
}

/** Collect every file under `root` as sorted POSIX-relative paths. */
async function listFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const child of await readdir(current, { withFileTypes: true })) {
      const full = join(current, child.name);
      if (child.isDirectory()) await walk(full);
      else result.push(relative(root, full).replaceAll('\\', '/'));
    }
  };
  await walk(root);
  return result.sort();
}

/** Build a raw stored ZIP with full control over flags, raw filename bytes, extra fields, and CRC. */
interface RawZipEntry {
  readonly nameBytes: Buffer;
  readonly data: Buffer;
  readonly flags?: number;
  readonly extra?: Buffer;
  readonly crcOverride?: number;
}

function buildRawStoredZip(entries: readonly RawZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of entries) {
    const flags = item.flags ?? 0x0800;
    const extra = item.extra ?? Buffer.alloc(0);
    const crc = item.crcOverride ?? (crc32(item.data) >>> 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(item.data.length, 18);
    local.writeUInt32LE(item.data.length, 22);
    local.writeUInt16LE(item.nameBytes.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(item.data.length, 20);
    central.writeUInt32LE(item.data.length, 24);
    central.writeUInt16LE(item.nameBytes.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offset, 42);
    locals.push(local, item.nameBytes, extra, item.data);
    centrals.push(central, item.nameBytes, extra);
    offset += 30 + item.nameBytes.length + extra.length + item.data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function unicodePathExtra(rawName: Buffer, unicodeName: string, crcOverride?: number): Buffer {
  const utf8 = Buffer.from(unicodeName, 'utf8');
  const size = 1 + 4 + utf8.length;
  const buf = Buffer.alloc(4 + size);
  buf.writeUInt16LE(0x7075, 0);
  buf.writeUInt16LE(size, 2);
  buf.writeUInt8(1, 4);
  buf.writeUInt32LE(crcOverride ?? (crc32(rawName) >>> 0), 5);
  utf8.copy(buf, 9);
  return buf;
}

test('shape.ts exports recognition primitives and helpers', () => {
  assert.ok(RECOGNIZED_DATA_NAMES.has('chats'));
  assert.ok(RECOGNIZED_DATA_NAMES.has('assets'));
  assert.equal(MAX_ARCHIVE_WRAPPER_DEPTH, 4);
  assert.equal(isConfigName('config.yaml'), true);
  assert.equal(isConfigName('config.yml'), true);
  assert.equal(isConfigName('other.yaml'), false);
  assert.equal(normalizeSeparators('data\\default-user\\chats\\a.jsonl'), 'data/default-user/chats/a.jsonl');
});

test('restores default-user contents at root, wrapped in default-user/, and under data/default-user/', async () => {
  for (const [label, prefix] of [['root', ''], ['default-user', 'default-user/'], ['data-default-user', 'data/default-user/']] as const) {
    const env = await createEnv(label);
    const entries: Array<[string, string]> = [
      [`${prefix}settings.json`, '{"theme":"dark"}'],
      [`${prefix}chats/Alice/1.jsonl`, '{"mes":"hi"}'],
      [`${prefix}characters/Alice.png`, 'png-bytes'],
    ];
    if (prefix === 'data/default-user/') {
      entries.push(
        ['data/_storage/users.json', '{}'],
        ['data/_cache/tmp.bin', 'cache'],
        ['data/_uploads/up.bin', 'upload'],
        ['data/_webpack/bundle.js', 'webpack'],
        ['data/cookie-secret.txt', 'cookie'],
      );
    }
    const zip = await writeZip(env.root, entries);
    const preview = await env.store.preview(zip);
    assert.equal(preview.recognized, true, label);
    assert.equal(preview.root, prefix, label);
    assert.deepEqual(preview.files.map((f) => f.name).sort(), ['characters/Alice.png', 'chats/Alice/1.jsonl', 'settings.json'], label);

    await env.store.restore(env.profile, zip, { mode: 'replace' });
    assert.deepEqual(await listFiles(env.userRoot), ['characters/Alice.png', 'chats/Alice/1.jsonl', 'settings.json'], label);
    assert.equal(await readFile(join(env.userRoot, 'chats', 'Alice', '1.jsonl'), 'utf8'), '{"mes":"hi"}');
  }
});

test('restores full SillyTavern directory from data/default-user without mistaking default/content or public/', async () => {
  const env = await createEnv('full-st');
  const zip = await writeZip(env.root, [
    ['SillyTavern/package.json', '{"name":"sillytavern"}'],
    ['SillyTavern/server.js', 'console.log("st")'],
    ['SillyTavern/config.yaml', 'port: 8002\nlisten: true\n'],
    ['SillyTavern/node_modules/express/index.js', 'module.exports = {}'],
    ['SillyTavern/default/content/characters/Seraphina.png', 'stock-char'],
    ['SillyTavern/default/content/settings.json', '{"stock":true}'],
    ['SillyTavern/public/index.html', '<html></html>'],
    ['SillyTavern/public/scripts/app.js', 'console.log(1)'],
    ['SillyTavern/data/default-user/settings.json', '{"real":true}'],
    ['SillyTavern/data/default-user/chats/Alice/chat.jsonl', '{"mes":"real"}'],
    ['SillyTavern/data/_cache/x', 'cache'],
  ]);

  const preview = await env.store.preview(zip);
  assert.equal(preview.recognized, true);
  assert.equal(preview.root, 'SillyTavern/data/default-user/');
  assert.deepEqual(preview.files.map((f) => f.name).sort(), ['chats/Alice/chat.jsonl', 'config.yaml', 'settings.json']);

  await env.store.restore(env.profile, zip, { mode: 'replace' });
  assert.deepEqual(await listFiles(env.userRoot), ['chats/Alice/chat.jsonl', 'settings.json']);
  assert.equal(await readFile(join(env.userRoot, 'settings.json'), 'utf8'), '{"real":true}');
  assert.equal(await readFile(env.profile.configPath, 'utf8'), 'port: 8002\nlisten: true\n');
});

test('multi-user data/ maps default-user to root, other users and _storage under _users/, and keeps STM _users/ intact', () => {
  const multi = readArchiveShape([
    { name: 'SillyTavern/data/default-user/settings.json', directory: false },
    { name: 'SillyTavern/data/default-user/chats/main.jsonl', directory: false },
    { name: 'SillyTavern/data/alice/settings.json', directory: false },
    { name: 'SillyTavern/data/alice/chats/a.jsonl', directory: false },
    { name: 'SillyTavern/data/bob/characters/Hero.png', directory: false },
    { name: 'SillyTavern/data/_storage/users.json', directory: false },
    { name: 'SillyTavern/data/_cache/c.bin', directory: false },
    { name: 'SillyTavern/data/_uploads/u.bin', directory: false },
    { name: 'SillyTavern/data/_webpack/w.js', directory: false },
    { name: 'SillyTavern/data/cookie-secret.txt', directory: false },
    { name: 'SillyTavern/config.yaml', directory: false },
  ]);
  assert.equal(multi.recognized, true);
  assert.equal(multi.prefix, 'SillyTavern/data/default-user/');
  assert.equal(multi.place('SillyTavern/data/default-user/settings.json'), 'settings.json');
  assert.equal(multi.place('SillyTavern/data/default-user/chats/main.jsonl'), 'chats/main.jsonl');
  assert.equal(multi.place('SillyTavern/data/alice/settings.json'), '_users/alice/settings.json');
  assert.equal(multi.place('SillyTavern/data/alice/chats/a.jsonl'), '_users/alice/chats/a.jsonl');
  assert.equal(multi.place('SillyTavern/data/bob/characters/Hero.png'), '_users/bob/characters/Hero.png');
  assert.equal(multi.place('SillyTavern/data/_storage/users.json'), '_users/_storage/users.json');
  assert.equal(multi.place('SillyTavern/data/_cache/c.bin'), null);
  assert.equal(multi.place('SillyTavern/data/_uploads/u.bin'), null);
  assert.equal(multi.place('SillyTavern/data/_webpack/w.js'), null);
  assert.equal(multi.place('SillyTavern/data/cookie-secret.txt'), null);
  assert.equal(multi.place('SillyTavern/config.yaml'), 'config.yaml');

  // Single-user data/ drops _storage.
  const single = readArchiveShape([
    { name: 'data/default-user/settings.json', directory: false },
    { name: 'data/_storage/users.json', directory: false },
  ]);
  assert.equal(single.recognized, true);
  assert.equal(single.place('data/_storage/users.json'), null);

  // STM's own multi-user backup keeps `_users/` names unchanged.
  const stm = readArchiveShape([
    { name: 'settings.json', directory: false },
    { name: 'chats/main.jsonl', directory: false },
    { name: '_users/alice/chats/a.jsonl', directory: false },
    { name: '_users/_storage/users.json', directory: false },
    { name: 'config.yaml', directory: false },
  ]);
  assert.equal(stm.recognized, true);
  assert.equal(stm.prefix, '');
  assert.equal(stm.place('chats/main.jsonl'), 'chats/main.jsonl');
  assert.equal(stm.place('_users/alice/chats/a.jsonl'), '_users/alice/chats/a.jsonl');
  assert.equal(stm.place('_users/_storage/users.json'), '_users/_storage/users.json');
  assert.equal(stm.place('config.yaml'), 'config.yaml');
});

test('restores legacy public/ layout with root secrets/stats/config, assets, third-party extensions, and drops runtime static files', async () => {
  for (const [label, wrap] of [['unwrapped', ''], ['wrapped', 'SillyTavern/']] as const) {
    const env = await createEnv(`legacy-${label}`);
    const zip = await writeZip(env.root, [
      [`${wrap}secrets.json`, '{"api_key":"k"}'],
      [`${wrap}stats.json`, '{"total":5}'],
      [`${wrap}config.yaml`, 'port: 8009\n'],
      [`${wrap}server.js`, 'runtime code'],
      [`${wrap}public/settings.json`, '{"legacy":true}'],
      [`${wrap}public/chats/Aqua/log.jsonl`, '{"mes":"old"}'],
      [`${wrap}public/characters/Aqua.png`, 'aqua-card'],
      [`${wrap}public/assets/Aqua/dress.png`, 'user-asset'],
      [`${wrap}public/scripts/extensions/third-party/MyExt/manifest.json`, '{"name":"MyExt"}'],
      [`${wrap}public/scripts/extensions/third-party/MyExt/index.js`, 'export {}'],
      [`${wrap}public/scripts/app.js`, 'runtime script'],
      [`${wrap}public/lib/jquery.min.js`, 'lib'],
      [`${wrap}public/css/style.css`, 'body{}'],
      [`${wrap}public/img/five.png`, 'img'],
      [`${wrap}public/webfonts/fa.woff2`, 'font'],
      [`${wrap}public/locales/en.json`, '{}'],
      [`${wrap}public/sounds/click.mp3`, 'mp3'],
      [`${wrap}public/index.html`, '<html></html>'],
      [`${wrap}public/login.html`, '<html></html>'],
      [`${wrap}public/script.js`, 'js'],
      [`${wrap}public/custom.js`, 'js'],
      [`${wrap}public/favicon.ico`, 'ico'],
      [`${wrap}public/i18n.json`, '{}'],
      [`${wrap}public/jsconfig.json`, '{}'],
      [`${wrap}public/robots.txt`, 'User-agent: *'],
      [`${wrap}public/st-launcher.ico`, 'ico'],
      [`${wrap}public/style.css`, 'body{}'],
    ]);

    const expectedUserFiles = [
      'assets/Aqua/dress.png',
      'characters/Aqua.png',
      'chats/Aqua/log.jsonl',
      'extensions/MyExt/index.js',
      'extensions/MyExt/manifest.json',
      'secrets.json',
      'settings.json',
      'stats.json',
    ];
    const preview = await env.store.preview(zip);
    assert.equal(preview.recognized, true, label);
    assert.equal(preview.root, `${wrap}public/`, label);
    assert.deepEqual(preview.files.map((f) => f.name).sort(), [...expectedUserFiles, 'config.yaml'].sort(), label);

    await env.store.restore(env.profile, zip, { mode: 'replace' });
    assert.deepEqual(await listFiles(env.userRoot), expectedUserFiles, label);
    assert.equal(await readFile(join(env.userRoot, 'secrets.json'), 'utf8'), '{"api_key":"k"}');
    assert.equal(await readFile(join(env.userRoot, 'stats.json'), 'utf8'), '{"total":5}');
    assert.equal(await readFile(join(env.userRoot, 'assets', 'Aqua', 'dress.png'), 'utf8'), 'user-asset');
    assert.equal(await readFile(join(env.userRoot, 'extensions', 'MyExt', 'manifest.json'), 'utf8'), '{"name":"MyExt"}');
    assert.equal(await readFile(env.profile.configPath, 'utf8'), 'port: 8009\n');
  }
});

test('ignores __MACOSX/, .DS_Store, Thumbs.db, and desktop.ini at every level during recognition and restore', async () => {
  const env = await createEnv('os-junk');
  const zip = await writeZip(env.root, [
    ['__MACOSX/SillyTavern/._config.yaml', 'mac-resource'],
    ['__MACOSX/SillyTavern/data/default-user/._settings.json', 'mac-resource'],
    ['.DS_Store', 'junk'],
    ['SillyTavern/.DS_Store', 'junk'],
    ['SillyTavern/Thumbs.db', 'junk'],
    ['SillyTavern/data/default-user/desktop.ini', 'junk'],
    ['SillyTavern/data/default-user/chats/.DS_Store', 'junk'],
    ['SillyTavern/data/default-user/chats/Thumbs.db', 'junk'],
    ['SillyTavern/data/default-user/__MACOSX/._a.jsonl', 'junk'],
    ['SillyTavern/config.yaml', 'port: 8005\n'],
    ['SillyTavern/data/default-user/settings.json', '{"clean":true}'],
    ['SillyTavern/data/default-user/chats/a.jsonl', '{"mes":"ok"}'],
  ]);

  const preview = await env.store.preview(zip);
  assert.equal(preview.recognized, true);
  assert.equal(preview.root, 'SillyTavern/data/default-user/');
  assert.deepEqual(preview.files.map((f) => f.name).sort(), ['chats/a.jsonl', 'config.yaml', 'settings.json']);

  await env.store.restore(env.profile, zip, { mode: 'replace' });
  assert.deepEqual(await listFiles(env.userRoot), ['chats/a.jsonl', 'settings.json']);
  assert.equal(await readFile(env.profile.configPath, 'utf8'), 'port: 8005\n');
});

test('recognizes config.yml beside data/ or public/ inside a wrapper', async () => {
  const env = await createEnv('config-yml');
  const zip = await writeZip(env.root, [
    ['backup/SillyTavern/config.yml', 'port: 8123\n'],
    ['backup/SillyTavern/data/default-user/settings.json', '{}'],
  ]);
  const preview = await env.store.preview(zip);
  assert.equal(preview.recognized, true);
  assert.deepEqual(preview.files.map((f) => f.name).sort(), ['config.yml', 'settings.json']);

  await env.store.restore(env.profile, zip, { mode: 'replace' });
  assert.equal(await readFile(env.profile.configPath, 'utf8'), 'port: 8123\n');
});

test('leaves unrecognized archives and stock source trees as recognized: false', async () => {
  const env = await createEnv('unrecognized');
  const zip = await writeZip(env.root, [
    ['SillyTavern/package.json', '{}'],
    ['SillyTavern/server.js', ''],
    ['SillyTavern/default/content/characters/Seraphina.png', 'stock'],
    ['SillyTavern/public/index.html', '<html></html>'],
    ['SillyTavern/public/scripts/app.js', ''],
  ]);
  const preview = await env.store.preview(zip);
  assert.equal(preview.recognized, false);
  await assert.rejects(
    () => env.store.restore(env.profile, zip, { mode: 'replace' }),
    (error: unknown) => error instanceof BackupError && error.code === 'unrecognized_archive',
  );
});

test('when both data/default-user and legacy public/ exist, prefers data/default-user and imports non-conflicting third-party extensions', async () => {
  const env = await createEnv('both-data-and-public');
  const zip = await writeZip(env.root, [
    ['SillyTavern/data/default-user/settings.json', '{"source":"data"}'],
    ['SillyTavern/data/default-user/chats/new.jsonl', '{"mes":"new"}'],
    ['SillyTavern/data/default-user/extensions/SharedExt/index.js', 'from-data'],
    ['SillyTavern/public/settings.json', '{"source":"public"}'],
    ['SillyTavern/public/chats/old.jsonl', '{"mes":"old"}'],
    ['SillyTavern/public/scripts/extensions/third-party/SharedExt/index.js', 'from-public'],
    ['SillyTavern/public/scripts/extensions/third-party/PublicOnly/manifest.json', '{"name":"PublicOnly"}'],
    ['SillyTavern/public/scripts/extensions/third-party/PublicOnly/index.js', 'public-only'],
    ['SillyTavern/public/scripts/app.js', 'runtime'],
  ]);

  const expected = [
    'chats/new.jsonl',
    'extensions/PublicOnly/index.js',
    'extensions/PublicOnly/manifest.json',
    'extensions/SharedExt/index.js',
    'settings.json',
  ];
  const preview = await env.store.preview(zip);
  assert.equal(preview.recognized, true);
  assert.equal(preview.root, 'SillyTavern/data/default-user/');
  assert.deepEqual(preview.files.map((f) => f.name).sort(), expected);

  await env.store.restore(env.profile, zip, { mode: 'replace' });
  assert.deepEqual(await listFiles(env.userRoot), expected);
  assert.equal(await readFile(join(env.userRoot, 'settings.json'), 'utf8'), '{"source":"data"}');
  assert.equal(await readFile(join(env.userRoot, 'extensions', 'SharedExt', 'index.js'), 'utf8'), 'from-data');
  assert.equal(await readFile(join(env.userRoot, 'extensions', 'PublicOnly', 'index.js'), 'utf8'), 'public-only');
});

test('disk ZIP restore rejects CRC-32 mismatch for stored, deflated, and empty entries', async () => {
  // 1. Deflated entry built with ZipWriter, then CRC tampered in central directory.
  const envDeflated = await createEnv('crc-deflated');
  const deflatedPath = await writeZip(envDeflated.root, [
    ['settings.json', '{"ok":true}'],
    ['chats/a.jsonl', '{"mes":"hello world"}'],
  ]);
  const bytes = Buffer.from(await readFile(deflatedPath));
  const cdOffset = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(cdOffset >= 0);
  // Flip one bit in the first central-directory entry's CRC-32 (offset + 16).
  bytes[cdOffset + 16] = (bytes[cdOffset + 16]! ^ 0x01) & 0xff;
  await writeFile(deflatedPath, bytes);
  await assert.rejects(
    () => envDeflated.store.restore(envDeflated.profile, deflatedPath, { mode: 'replace' }),
    (error: unknown) => error instanceof BackupError && error.code === 'invalid_archive' && error.message.includes('Archive entry is damaged:'),
  );

  // 2. Stored entry with corrupted payload bytes.
  const envStored = await createEnv('crc-stored');
  const storedPath = join(envStored.root, 'stored-bad.zip');
  const storedData = Buffer.from('{"mes":"original"}', 'utf8');
  await writeFile(storedPath, buildRawStoredZip([
    { nameBytes: Buffer.from('settings.json', 'utf8'), data: Buffer.from('{}', 'utf8') },
    { nameBytes: Buffer.from('chats/a.jsonl', 'utf8'), data: storedData, crcOverride: ((crc32(storedData) >>> 0) ^ 0xff) >>> 0 },
  ]));
  await assert.rejects(
    () => envStored.store.restore(envStored.profile, storedPath, { mode: 'replace' }),
    (error: unknown) => error instanceof BackupError && error.code === 'invalid_archive' && error.message.includes('Archive entry is damaged:'),
  );

  // 3. Empty entry claiming a non-zero CRC.
  const envEmpty = await createEnv('crc-empty');
  const emptyPath = join(envEmpty.root, 'empty-bad.zip');
  await writeFile(emptyPath, buildRawStoredZip([
    { nameBytes: Buffer.from('settings.json', 'utf8'), data: Buffer.from('{}', 'utf8') },
    { nameBytes: Buffer.from('chats/empty.jsonl', 'utf8'), data: Buffer.alloc(0), crcOverride: 0xdeadbeef },
  ]));
  await assert.rejects(
    () => envEmpty.store.restore(envEmpty.profile, emptyPath, { mode: 'replace' }),
    (error: unknown) => error instanceof BackupError && error.code === 'invalid_archive' && error.message.includes('Archive entry is damaged:'),
  );
});

test('decodes non-UTF-8 ZIP entry names (flag 0x800 off) via strict UTF-8, Info-ZIP 0x7075, or CP437 without U+FFFD', async () => {
  const env = await createEnv('non-utf8');
  const rawUtf8 = Buffer.from('chats/trò chuyện.jsonl', 'utf8');
  // Invalid UTF-8 (0x82 in CP437 = 'é'), paired with Info-ZIP 0x7075 Unicode Path.
  const rawWith7075 = Buffer.from([...'chats/caf'.split('').map((c) => c.charCodeAt(0)), 0x82, ...'.jsonl'.split('').map((c) => c.charCodeAt(0))]);
  // ASCII fallback paired with Info-ZIP 0x7075 Unicode Path.
  const rawAsciiWith7075 = Buffer.from('chats/____.jsonl', 'ascii');
  // Invalid UTF-8 without 0x7075 -> CP437 (`chats/café_üñ.jsonl`).
  const rawCp437 = Buffer.concat([
    Buffer.from('chats/caf', 'ascii'),
    Buffer.from([0x82, 0x5f, 0x81, 0xa4]), // é _ ü ñ in CP437
    Buffer.from('.jsonl', 'ascii'),
  ]);
  // Invalid UTF-8 with mismatched 0x7075 CRC -> falls back to CP437 cleanly.
  const rawBad7075 = Buffer.concat([Buffer.from('chats/bad_', 'ascii'), Buffer.from([0x90, 0x85]), Buffer.from('.jsonl', 'ascii')]); // É à

  const archivePath = join(env.root, 'legacy-encoding.zip');
  await writeFile(archivePath, buildRawStoredZip([
    { nameBytes: Buffer.from('settings.json', 'ascii'), data: Buffer.from('{}', 'utf8'), flags: 0 },
    { nameBytes: rawUtf8, data: Buffer.from('utf8', 'utf8'), flags: 0 },
    { nameBytes: rawWith7075, data: Buffer.from('7075-bin', 'utf8'), flags: 0, extra: unicodePathExtra(rawWith7075, 'chats/nhật ký.jsonl') },
    { nameBytes: rawAsciiWith7075, data: Buffer.from('7075-ascii', 'utf8'), flags: 0, extra: unicodePathExtra(rawAsciiWith7075, 'chats/日本語.jsonl') },
    { nameBytes: rawCp437, data: Buffer.from('cp437', 'utf8'), flags: 0 },
    { nameBytes: rawBad7075, data: Buffer.from('bad7075', 'utf8'), flags: 0, extra: unicodePathExtra(rawBad7075, 'chats/wrong.jsonl', 0x12345678) },
  ]));

  const preview = await env.store.preview(archivePath);
  assert.equal(preview.recognized, true);
  const names = preview.files.map((f) => f.name).sort();
  for (const name of names) assert.equal(name.includes('\uFFFD'), false, `unexpected U+FFFD in ${name}`);
  assert.deepEqual(names, [
    'chats/bad_Éà.jsonl',
    'chats/café_üñ.jsonl',
    'chats/nhật ký.jsonl',
    'chats/trò chuyện.jsonl',
    'chats/日本語.jsonl',
    'settings.json',
  ].sort());

  await env.store.restore(env.profile, archivePath, { mode: 'replace' });
  assert.equal(await readFile(join(env.userRoot, 'chats', 'trò chuyện.jsonl'), 'utf8'), 'utf8');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'nhật ký.jsonl'), 'utf8'), '7075-bin');
  assert.equal(await readFile(join(env.userRoot, 'chats', '日本語.jsonl'), 'utf8'), '7075-ascii');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'café_üñ.jsonl'), 'utf8'), 'cp437');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'bad_Éà.jsonl'), 'utf8'), 'bad7075');
});

test('disambiguates entries differing only in case on case-insensitive platforms without losing either file', async () => {
  const env = await createEnv('case-collision');
  const zip = await writeZip(env.root, [
    ['settings.json', '{}'],
    ['chats/Alice.jsonl', 'upper'],
    ['chats/alice.jsonl', 'lower'],
    ['chats/ALICE.jsonl', 'all-caps'],
    ['chats/README', 'readme-upper'],
    ['chats/readme', 'readme-lower'],
    ['extensions/ext/.ENV', 'env-upper'],
    ['extensions/ext/.env', 'env-lower'],
    ['chats/Hero/log.jsonl', 'dir-upper'],
    ['chats/hero/log.jsonl', 'dir-lower'],
  ]);

  const preview = await env.store.restore(env.profile, zip, { mode: 'replace', caseInsensitive: true });
  assert.deepEqual(preview.files.map((f) => f.name).sort(), [
    'chats/ALICE (3).jsonl',
    'chats/Alice.jsonl',
    'chats/Hero/log.jsonl',
    'chats/README',
    'chats/alice (2).jsonl',
    'chats/hero/log (2).jsonl',
    'chats/readme (2)',
    'extensions/ext/.ENV',
    'extensions/ext/.env (2)',
    'settings.json',
  ].sort());

  assert.equal(await readFile(join(env.userRoot, 'chats', 'Alice.jsonl'), 'utf8'), 'upper');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'alice (2).jsonl'), 'utf8'), 'lower');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'ALICE (3).jsonl'), 'utf8'), 'all-caps');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'README'), 'utf8'), 'readme-upper');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'readme (2)'), 'utf8'), 'readme-lower');
  assert.equal(await readFile(join(env.userRoot, 'extensions', 'ext', '.ENV'), 'utf8'), 'env-upper');
  assert.equal(await readFile(join(env.userRoot, 'extensions', 'ext', '.env (2)'), 'utf8'), 'env-lower');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'Hero', 'log.jsonl'), 'utf8'), 'dir-upper');
  assert.equal(await readFile(join(env.userRoot, 'chats', 'hero', 'log (2).jsonl'), 'utf8'), 'dir-lower');

  // With caseInsensitive: false, distinct-case entries keep their original names,
  // while exact duplicates are still rejected.
  const sensitive = new CaseNameTracker(false);
  assert.equal(sensitive.claim('chats/Alice.jsonl'), 'chats/Alice.jsonl');
  assert.equal(sensitive.claim('chats/alice.jsonl'), 'chats/alice.jsonl');
  assert.equal(sensitive.claim('chats/Alice.jsonl'), null);

  const dupZip = await writeZip(env.root, [
    ['settings.json', '{}'],
    ['chats/dup.jsonl', 'first'],
    ['chats/dup.jsonl', 'second'],
  ]);
  await assert.rejects(
    () => env.store.restore(env.profile, dupZip, { mode: 'replace', caseInsensitive: true }),
    (error: unknown) => error instanceof BackupError && error.code === 'unsafe_archive',
  );
});

test('a stray folder inside a user directory is not taken for the profile', () => {
  for (const stray of ['default-user/chats/Old/1.jsonl', 'public/chats/Old/1.jsonl', 'data/default-user/chats/Old/1.jsonl']) {
    const { recognized, place } = readArchiveShape(['chats/Ann/1.jsonl', 'settings.json', stray].map((name) => ({ name, directory: false })));
    assert.equal(recognized, true);
    assert.equal(place('chats/Ann/1.jsonl'), 'chats/Ann/1.jsonl');
    assert.equal(place(stray), stray);
  }
});

test('hidden folders beside the users in data/ are not users', () => {
  const { place } = readArchiveShape(['data/default-user/settings.json', 'data/.git/HEAD', 'data/_old/x', 'data/_storage/a'].map((name) => ({ name, directory: false })));
  assert.equal(place('data/.git/HEAD'), null);
  assert.equal(place('data/_old/x'), null);
  assert.equal(place('data/_storage/a'), null);
});
