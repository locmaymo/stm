import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { getPlatformPaths } from '../../platform/src/index.js';
import type { Profile } from '../../contracts/src/index.js';
import {
  contentKeyOf,
  pictureFoldersDigest,
  settingsDigest,
  parseDeviceCard,
  R2Manager,
  relationOf,
  type SyncSource,
} from '../src/index.js';
import { hashFile, type HashedFile } from '../src/sync.js';

const CREDENTIALS = {
  endpoint: 'https://account.r2.cloudflarestorage.com',
  bucket: 'stm-devices-bucket',
  accessKeyId: 'access-key-1234',
  secretAccessKey: 'secret-key-5678',
  enabled: true,
} as const;

const PREFIX = 'sillytavern-manager/';

function makeProfile(id: string): Profile {
  return {
    id,
    name: 'Default',
    installationId: 'install-1',
    runtimePath: '/runtime',
    configPath: '/runtime/config.yaml',
    dataPath: '/runtime/data',
    layout: 'data',
    active: true,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    activatedAt: null,
  };
}

interface FakeStorage {
  readonly fetchImpl: typeof fetch;
  readonly objects: Map<string, Buffer>;
  readonly modified: Map<string, string>;
  readonly etags: Map<string, string>;
  readonly requests: { list: number; put: number; get: number; delete: number; gets: string[]; puts: string[] };
  clock: number;
  hook?: ((method: string, key: string) => Promise<Response | undefined> | Response | undefined) | undefined;
}

/** In-memory S3 bucket with a controllable storage clock and per-request hooks. */
function fakeStorage(startIso = '2026-11-01T10:00:00.000Z'): FakeStorage {
  const objects = new Map<string, Buffer>();
  const modified = new Map<string, string>();
  const etags = new Map<string, string>();
  let etagSeq = 0;
  const requests = { list: 0, put: 0, get: 0, delete: 0, gets: [] as string[], puts: [] as string[] };
  const state: FakeStorage = {
    objects,
    modified,
    etags,
    requests,
    clock: Date.parse(startIso),
    fetchImpl: async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = init?.method ?? 'GET';
      const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
      if (state.hook) {
        const override = await state.hook(method, key);
        if (override) return override;
      }
      if (method === 'GET' && url.searchParams.get('list-type') === '2') {
        requests.list += 1;
        const prefix = url.searchParams.get('prefix') ?? '';
        const matching = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort();
        const contents = matching.map((name) => {
          const ts = modified.get(name) ?? new Date(state.clock).toISOString();
          const etag = etags.get(name) ?? `e-${ts}`;
          return `<Contents><Key>${name}</Key><Size>${objects.get(name)?.byteLength ?? 0}</Size><LastModified>${ts}</LastModified><ETag>"${etag}"</ETag></Contents>`;
        }).join('');
        return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`, { status: 200 });
      }
      if (method === 'PUT') {
        requests.put += 1;
        requests.puts.push(key);
        objects.set(key, Buffer.from(await new Response(init?.body ?? null).arrayBuffer()));
        state.clock += 1000;
        modified.set(key, new Date(state.clock).toISOString());
        etagSeq += 1;
        etags.set(key, `e-${etagSeq}`);
        return new Response('', { status: 200 });
      }
      if (method === 'GET') {
        requests.get += 1;
        requests.gets.push(key);
        const body = objects.get(key);
        if (!body) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
        return new Response(new Uint8Array(body), { status: 200 });
      }
      if (method === 'DELETE') {
        requests.delete += 1;
        objects.delete(key);
        modified.delete(key);
        etags.delete(key);
        return new Response(null, { status: 204 });
      }
      return new Response('', { status: 200 });
    },
  };
  return state;
}

interface DeviceFixture {
  readonly root: string;
  readonly manager: R2Manager;
  readonly profile: Profile;
  readonly id: string;
}

async function createDevice(
  storage: FakeStorage,
  label: string,
  options: { id?: string; profileId?: string; now?: () => Date; root?: string; bucket?: string } = {},
): Promise<DeviceFixture> {
  const root = options.root ?? await mkdtemp(join(tmpdir(), `stm-dev-${label}-`));
  const paths = getPlatformPaths({ platform: 'linux', env: { STM_DATA_DIR: root } });
  const id = options.id ?? `dev-${label}`;
  const manager = new R2Manager({
    paths,
    env: { STM_DATA_DIR: root },
    logger: () => undefined,
    fetchImpl: storage.fetchImpl,
    installationLabel: label,
    now: options.now ?? (() => new Date((storage.clock += 100))),
  });
  manager.noteInstallation(id);
  await manager.update({ ...CREDENTIALS, ...(options.bucket ? { bucket: options.bucket } : {}) });
  return { root, manager, profile: makeProfile(options.profileId ?? `profile-${label}`), id };
}

async function source(root: string, name: string, body: string): Promise<SyncSource> {
  const path = join(root, name.replaceAll('/', '__').replaceAll(':', '_'));
  await writeFile(path, body, 'utf8');
  const file = await hashFile(name, path);
  assert.ok(file);
  return { file, path };
}

function hashed(name: string, hashChar: string, length = 10): HashedFile {
  return { name, sizeBytes: length, mtimeMs: 1, chunks: [{ hash: hashChar.repeat(64), offset: 0, length }] };
}

test('settingsDigest sees what somebody chose and not what opening SillyTavern rewrites', () => {
  const of = (value: unknown): string | null => settingsDigest(Buffer.from(JSON.stringify(value), 'utf8'));
  const settings = { currentVersion: '1.19.0', active_character: 'Alice.png', main_api: 'openai', power_user: { theme: 'Azure', personas: { 'me.png': 'Me' } }, extension_settings: { note: { default: 'hi' }, tracker: { lastRun: 5, checked_at: '2026-01-01' } }, accountStorage: { a: 1 } };
  const base = of(settings);
  assert.ok(base);
  // A newer version adds its settings at their defaults; opening notes where and when.
  assert.equal(of({ ...settings, currentVersion: '1.20.2', active_character: 'Bob.png', kai_settings: { singleline: false, smoothing_factor: 0, url: '' }, extension_settings: { note: { default: 'hi' }, tracker: { lastRun: 9, checked_at: '2026-02-02' } }, accountStorage: { a: 2 } }), base);
  // The order SillyTavern happens to write them in says nothing.
  assert.equal(of(Object.fromEntries(Object.entries(settings).reverse())), base);
  assert.notEqual(of({ ...settings, main_api: 'kobold' }), base);
  assert.notEqual(of({ ...settings, power_user: { ...settings.power_user, theme: 'Dark' } }), base);
  assert.notEqual(of({ ...settings, extension_settings: { note: { default: 'changed' } } }), base);
  assert.equal(settingsDigest(Buffer.from('{ half', 'utf8')), null);
  const files = [hashed('settings.json', '1')];
  assert.notEqual(contentKeyOf(files, base), contentKeyOf(files, of({ main_api: 'kobold' })));
  assert.equal(contentKeyOf(files, base), contentKeyOf([hashed('settings.json', '2')], base));
});

test('contentKeyOf ignores startup noise, backups/, and git-extension internals while tracking extension add/remove and non-git extensions', () => {
  const chat = hashed('chats/Alice/hi.jsonl', '1');
  const base = contentKeyOf([chat]);
  const noisy = contentKeyOf([
    chat,
    hashed('settings.json', 'a'),
    hashed('stats.json', 'b'),
    hashed('content.log', 'c'),
    hashed('config.yaml', 'd'),
    hashed('backups/chat-auto.jsonl', 'e'),
    hashed('.git/index', 'f'),
    hashed('_users/bob/settings.json', '2'),
    hashed('_users/bob/stats.json', '3'),
    hashed('_users/bob/content.log', '4'),
    hashed('_users/bob/config.yaml', '5'),
    hashed('_users/bob/backups/settings-old.json', '6'),
  ]);
  assert.equal(noisy, base);
  assert.notEqual(contentKeyOf([chat, hashed('chats/Alice/hi.jsonl', '9')]), base);
  assert.notEqual(contentKeyOf([chat, hashed('_users/bob/chats/Caro/a.jsonl', '7')]), base);

  // Git-backed extension: updating/adding/removing files inside it (git pull) does NOT change contentKey.
  const withGitExtBefore = contentKeyOf([
    chat,
    hashed('extensions/MemoryBooks/.git/HEAD', '1'),
    hashed('extensions/MemoryBooks/index.js', '2'),
    hashed('extensions/MemoryBooks/old.js', '3'),
    hashed('_users/bob/extensions/Helper/.git/HEAD', '4'),
    hashed('_users/bob/extensions/Helper/main.js', '5'),
  ]);
  const withGitExtAfterPull = contentKeyOf([
    chat,
    hashed('extensions/MemoryBooks/.git/HEAD', 'a'),
    hashed('extensions/MemoryBooks/index.js', 'b'),
    hashed('extensions/MemoryBooks/new.js', 'c'),
    hashed('_users/bob/extensions/Helper/.git/HEAD', 'd'),
    hashed('_users/bob/extensions/Helper/main.js', 'e'),
    hashed('_users/bob/extensions/Helper/extra.js', 'f'),
  ]);
  assert.equal(withGitExtAfterPull, withGitExtBefore, 'git pull inside extensions does not change contentKey');

  // Adding or removing a git-backed extension DOES change contentKey (for any user).
  assert.notEqual(withGitExtBefore, base, 'adding a git extension changes contentKey');
  const removedBobExt = contentKeyOf([
    chat,
    hashed('extensions/MemoryBooks/.git/HEAD', '1'),
    hashed('extensions/MemoryBooks/index.js', '2'),
  ]);
  assert.notEqual(removedBobExt, withGitExtBefore, 'removing another user\'s git extension changes contentKey');
  const addedSecondExt = contentKeyOf([
    chat,
    hashed('extensions/MemoryBooks/.git/HEAD', '1'),
    hashed('extensions/SecondExt/.git/HEAD', '2'),
  ]);
  assert.notEqual(addedSecondExt, removedBobExt, 'adding another git extension changes contentKey');

  // Non-git extension: hashed file-by-file, so changing any file inside it DOES change contentKey.
  const nonGitBefore = contentKeyOf([
    chat,
    hashed('extensions/CustomLocal/index.js', '1'),
    hashed('_users/bob/extensions/BobLocal/index.js', '2'),
  ]);
  const nonGitChangedDefault = contentKeyOf([
    chat,
    hashed('extensions/CustomLocal/index.js', '9'),
    hashed('_users/bob/extensions/BobLocal/index.js', '2'),
  ]);
  const nonGitChangedOtherUser = contentKeyOf([
    chat,
    hashed('extensions/CustomLocal/index.js', '1'),
    hashed('_users/bob/extensions/BobLocal/index.js', '8'),
  ]);
  assert.notEqual(nonGitChangedDefault, nonGitBefore, 'non-git extension file edit changes contentKey');
  assert.notEqual(nonGitChangedOtherUser, nonGitBefore, 'non-git extension edit under another user changes contentKey');
});

test('relationOf compares edit counters and treats identical contentKey as same', () => {
  assert.equal(relationOf({ edits: { a: 1 } }, { edits: { a: 1 } }), 'same');
  assert.equal(relationOf({ edits: { a: 2 } }, { edits: { a: 1 } }), 'older');
  assert.equal(relationOf({ edits: { a: 1 } }, { edits: { a: 2 } }), 'newer');
  assert.equal(relationOf({ edits: { a: 2, b: 1 } }, { edits: { a: 1, b: 2 } }), 'both');
  // Identical non-empty contentKey wins even when counters diverged.
  assert.equal(relationOf({ edits: { a: 2 }, contentKey: 'abc' }, { edits: { b: 1 }, contentKey: 'abc' }), 'same');
  // Empty contentKey means unknown and never masks a counter difference.
  assert.equal(relationOf({ edits: { a: 1 }, contentKey: '' }, { edits: { a: 2 }, contentKey: '' }), 'newer');
});

test('parseDeviceCard returns null for damaged or unfamiliar cards', () => {
  assert.equal(parseDeviceCard(null), null);
  assert.equal(parseDeviceCard({ schemaVersion: 2 }), null);
  assert.equal(parseDeviceCard({ schemaVersion: 1, id: '../evil' }), null);
  assert.equal(parseDeviceCard({ schemaVersion: 1, id: 'a', label: 'A', at: 'not-a-date', profileId: 'p', snapshotId: 's', fileCount: 1, contentKey: 'k', edits: {}, nonce: 'n' }), null);
  assert.equal(parseDeviceCard({ schemaVersion: 1, id: 'a', label: 'A', at: '2026-11-01T00:00:00.000Z', profileId: 'p', snapshotId: 's', fileCount: 1, contentKey: 'k', edits: { a: -1 }, nonce: 'n' }), null);
});

test('two devices take turns and handle concurrent edits via devices/readDevice/tookDevice', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');

  // PC writes first chat.
  const chat1 = await source(pc.root, 'chats/A/talk.jsonl', 'from pc\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat1], fingerprint: 'pc-1', sillyTavernVersion: '1.13.4' });

  // Phone checks storage and sees PC as newer and ahead.
  const phoneView1 = await phone.manager.devices({ atMostEvery: 0 });
  assert.equal(phoneView1?.others.length, 1);
  assert.equal(phoneView1?.ahead?.id, 'dev-pc');
  assert.equal(phoneView1?.ahead?.relation, 'newer');
  assert.equal(phoneView1?.ahead?.sillyTavernVersion, '1.13.4');

  // Phone reads PC's snapshot and takes it in.
  const fetched = await phone.manager.readDevice('dev-pc');
  assert.equal(fetched.device.id, 'dev-pc');
  assert.equal(fetched.snapshot.files[0]?.name, 'chats/A/talk.jsonl');
  await phone.manager.tookDevice(fetched.device, fetched.snapshot);

  // Immediately from memory (no atMostEvery): relation is same, ahead is null.
  const listsBefore = storage.requests.list;
  const phoneView2 = await phone.manager.devices();
  assert.equal(storage.requests.list, listsBefore, 'without atMostEvery, reads only from memory');
  assert.equal(phoneView2?.ahead, null);
  assert.equal(phoneView2?.others[0]?.relation, 'same');

  // Phone replies and backs up -> PC now sees phone as newer.
  const chat2 = await source(phone.root, 'chats/A/talk.jsonl', 'from pc\nfrom phone\n');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [chat2], fingerprint: 'phone-1' });
  const pcView1 = await pc.manager.devices({ atMostEvery: 0 });
  assert.equal(pcView1?.ahead?.id, 'dev-phone');
  assert.equal(pcView1?.ahead?.relation, 'newer');

  // PC also edits without taking phone's data -> both sides see 'both'.
  const chatPcDiverged = await source(pc.root, 'chats/A/talk.jsonl', 'from pc\nfrom pc too\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chatPcDiverged], fingerprint: 'pc-2' });
  assert.equal((await pc.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'both');
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'both');

  // PC takes phone's data -> edits become max, relation becomes same.
  const fromPhone = await pc.manager.readDevice('dev-phone');
  await pc.manager.tookDevice(fromPhone.device, fromPhone.snapshot);
  assert.equal((await pc.manager.devices())?.ahead, null);
  assert.equal((await pc.manager.devices())?.others[0]?.relation, 'same');
});

test('a new device with no chat yet has nothing of its own, so the other device is simply newer', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/talk.jsonl', 'from pc\n')], fingerprint: 'pc-1' });
  const stock = await source(phone.root, 'characters/Seraphina.png', 'stock card');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [stock], fingerprint: 'phone-0' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'newer');
  assert.equal((await pc.manager.devices({ atMostEvery: 0 }))?.ahead, null);

  // Its first chat is its own.
  const first = await source(phone.root, 'chats/B/new.jsonl', 'from phone\n');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [stock, first], fingerprint: 'phone-1' });
  assert.equal((await phone.manager.devices())?.ahead?.relation, 'both');
});

test('changing only settings.json/stats.json/content.log/config.yaml/backups/git-extension files backs up fully without becoming newer', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');

  const chat = await source(pc.root, 'chats/A/talk.jsonl', 'hello\n');
  const settings1 = await source(pc.root, 'settings.json', '{"theme":"light"}');
  const git1 = await source(pc.root, 'extensions/ext/.git/HEAD', 'ref: refs/heads/main\n');
  const gitCode1 = await source(pc.root, 'extensions/ext/index.js', 'export const v = 1;\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat, settings1, git1, gitCode1], fingerprint: 'pc-1' });

  // Phone takes PC's data and syncs its own identical copy.
  const fromPc = await phone.manager.readDevice('dev-pc');
  await phone.manager.tookDevice(fromPc.device, fromPc.snapshot);

  // PC opens SillyTavern: startup files, backups/, and a git-pull inside extensions/ext/ change.
  const settings2 = await source(pc.root, 'settings.json', '{"theme":"light","currentVersion":"2"}');
  const stats = await source(pc.root, 'stats.json', '{"opened":2}');
  const log = await source(pc.root, 'content.log', 'started\n');
  const cfg = await source(pc.root, 'config.yaml', 'port: 8002\n');
  const backupFile = await source(pc.root, 'backups/auto.jsonl', 'backup\n');
  const git2 = await source(pc.root, 'extensions/ext/.git/HEAD', 'ref: refs/heads/dev\n');
  const gitCode2 = await source(pc.root, 'extensions/ext/index.js', 'export const v = 2;\n');
  const gitAdded = await source(pc.root, 'extensions/ext/pulled.js', 'export {};\n');
  const synced = await pc.manager.syncProfile({ profile: pc.profile, sources: [chat, settings2, stats, log, cfg, backupFile, git2, gitCode2, gitAdded], fingerprint: 'pc-2' });

  // Every file (including updated git extension and backups/) IS backed up in the snapshot.
  const latest = await pc.manager.readSnapshot(pc.profile.id, synced.snapshot.id);
  assert.equal(latest.files.length, 9);
  const settingsEntry = latest.files.find((f) => f.name === 'settings.json')!;
  assert.equal((await pc.manager.readBlob(settingsEntry.chunks[0]!.hash)).toString('utf8'), '{"theme":"light","currentVersion":"2"}');
  const pulledEntry = latest.files.find((f) => f.name === 'extensions/ext/index.js')!;
  assert.equal((await pc.manager.readBlob(pulledEntry.chunks[0]!.hash)).toString('utf8'), 'export const v = 2;\n');

  // Phone checks: PC is NOT newer.
  const phoneView = await phone.manager.devices({ atMostEvery: 0 });
  assert.equal(phoneView?.ahead, null);
  assert.equal(phoneView?.others[0]?.relation, 'same');
});

test('devices({atMostEvery}) skips unchanged lastModified, deduplicates concurrent calls, ignores corrupt cards and counts charges', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');

  const chat = await source(pc.root, 'chats/A/talk.jsonl', 'hi\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat], fingerprint: 'pc-1' });
  // Put a corrupt card and an unknown-schema card beside PC's valid card.
  storage.objects.set(`${PREFIX}devices/broken.json`, Buffer.from('{not valid json', 'utf8'));
  storage.modified.set(`${PREFIX}devices/broken.json`, new Date(storage.clock).toISOString());
  storage.objects.set(`${PREFIX}devices/future.json`, Buffer.from(JSON.stringify({ schemaVersion: 99, id: 'future' }), 'utf8'));
  storage.modified.set(`${PREFIX}devices/future.json`, new Date(storage.clock).toISOString());

  const usageBefore = (await phone.manager.getConfig()).usage;
  const listsBefore = storage.requests.list;
  // Two concurrent polls share one listing.
  const [first, second] = await Promise.all([
    phone.manager.devices({ atMostEvery: 0 }),
    phone.manager.devices({ atMostEvery: 0 }),
  ]);
  assert.equal(storage.requests.list - listsBefore, 1, 'concurrent calls share one listing');
  assert.equal(first?.others.length, 1);
  assert.equal(second?.others.length, 1);
  assert.equal(first?.others[0]?.id, 'dev-pc');

  // Charges are recorded like other commands.
  const usageAfter = (await phone.manager.getConfig()).usage;
  assert.ok(usageAfter.writeOperations > usageBefore.writeOperations);
  assert.ok(usageAfter.readOperations > usageBefore.readOperations);

  // Reading a corrupt or unknown device throws device_unknown.
  await assert.rejects(phone.manager.readDevice('broken'), { code: 'device_unknown' });
  await assert.rejects(phone.manager.readDevice('nonexistent'), { code: 'device_unknown' });

  // Second check with unchanged lastModified does not re-read PC's card.
  storage.requests.gets.length = 0;
  await phone.manager.devices({ atMostEvery: 0 });
  assert.equal(storage.requests.gets.includes(`${PREFIX}devices/dev-pc.json`), false);
});

test('duplicate deviceId (copied data directory) gets a new deviceId, while power loss after PUT keeps the same id', async () => {
  const storage = fakeStorage();
  const original = await createDevice(storage, 'pc');
  const chat1 = await source(original.root, 'chats/A/talk.jsonl', 'v1\n');
  await original.manager.syncProfile({ profile: original.profile, sources: [chat1], fingerprint: 'v1' });

  // Copy original's state directory onto a cloned machine (same deviceId, same nonce).
  const clonedRoot = await mkdtemp(join(tmpdir(), 'stm-dev-clone-'));
  await cp(join(original.root, 'state'), join(clonedRoot, 'state'), { recursive: true });
  const clone = await createDevice(storage, 'clone', { root: clonedRoot, id: 'dev-pc' });

  // Original syncs again -> its card on storage now has a new nonce.
  const chat2 = await source(original.root, 'chats/A/talk.jsonl', 'v2\n');
  await original.manager.syncProfile({ profile: original.profile, sources: [chat2], fingerprint: 'v2' });

  // Clone polls devices: sees foreign nonce on dev-pc -> picks a new deviceId, keeps old edits, sees original as newer!
  const view = await clone.manager.devices({ atMostEvery: 0 });
  assert.notEqual(view?.thisDevice.id, 'dev-pc');
  assert.equal(view?.ahead?.id, 'dev-pc');
  assert.equal(view?.ahead?.relation, 'newer');

  // Clone syncs its own edit: writes under its NEW id without clobbering dev-pc.
  const chatClone = await source(clone.root, 'chats/A/talk.jsonl', 'v1-clone\n');
  await clone.manager.syncProfile({ profile: clone.profile, sources: [chatClone], fingerprint: 'clone-1' });
  assert.ok(storage.objects.has(`${PREFIX}devices/dev-pc.json`));
  assert.ok(storage.objects.has(`${PREFIX}devices/${view!.thisDevice.id}.json`));

  // Power-loss case: pendingNonce written to state/devices.json, card written with pendingNonce, final save skipped.
  const statePath = join(original.root, 'state', 'devices.json');
  const stateBefore = JSON.parse(await readFile(statePath, 'utf8')) as { deviceId: string; nonce: string; pendingNonce: string | null };
  const cardKey = `${PREFIX}devices/${stateBefore.deviceId}.json`;
  const cardOnStore = JSON.parse(storage.objects.get(cardKey)!.toString('utf8')) as { nonce: string; edits: Record<string, number> };
  const powerLossNonce = 'deadbeef12345678';
  // Simulate: pendingNonce saved before PUT, PUT succeeded with powerLossNonce, crash before final save.
  await writeFile(statePath, JSON.stringify({ ...stateBefore, pendingNonce: powerLossNonce }, null, 2));
  storage.objects.set(cardKey, Buffer.from(JSON.stringify({ ...cardOnStore, nonce: powerLossNonce }), 'utf8'));
  storage.clock += 5000;
  storage.modified.set(cardKey, new Date(storage.clock).toISOString());

  const restarted = await createDevice(storage, 'pc', { root: original.root, id: 'dev-pc' });
  const afterRestart = await restarted.manager.devices({ atMostEvery: 0 });
  assert.equal(afterRestart?.thisDevice.id, 'dev-pc', 'pendingNonce is accepted as ours without rotating deviceId');
});

test('a theme changed on one device is offered to the other, and taking it settles both', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');
  const chat = await source(pc.root, 'chats/A/talk.jsonl', 'one\n');
  const light = await source(pc.root, 'settings.json', '{"power_user":{"theme":"light"}}');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat, light], fingerprint: 'pc-1' });
  const first = await phone.manager.readDevice('dev-pc');
  await phone.manager.tookDevice(first.device, first.snapshot);

  const dark = await source(pc.root, 'settings.json', '{"power_user":{"theme":"dark"}}');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat, dark], fingerprint: 'pc-2' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.id, 'dev-pc');

  const second = await phone.manager.readDevice('dev-pc');
  await phone.manager.tookDevice(second.device, second.snapshot);
  // SillyTavern opening on the phone rewrites the file and chooses nothing.
  const opened = await source(phone.root, 'settings.json', '{"currentVersion":"2","power_user":{"theme":"dark","new_switch":false}}');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [await source(phone.root, 'chats/A/talk.jsonl', 'one\n'), opened], fingerprint: 'phone-1' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead, null);
  assert.equal((await pc.manager.devices({ atMostEvery: 0 }))?.ahead, null);
});

test('putOffDevice hides a device from ahead until its edits increase further', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');

  const chat1 = await source(pc.root, 'chats/A/talk.jsonl', 'one\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat1], fingerprint: 'pc-1' });

  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.id, 'dev-pc');
  await phone.manager.putOffDevice('dev-pc');
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead, null);

  // PC syncs noise only (edits do not increase) -> still put off.
  const noise = await source(pc.root, 'settings.json', '{"currentVersion":"2"}');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat1, noise], fingerprint: 'pc-noise' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead, null);

  // PC makes a real edit -> edits increase -> offered again!
  const chat2 = await source(pc.root, 'chats/A/talk.jsonl', 'one\ntwo\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat2, noise], fingerprint: 'pc-2' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.id, 'dev-pc');
});

test('unheld files stay in snapshots until a file of the same name appears locally', async () => {
  const storage = fakeStorage();
  const linux = await createDevice(storage, 'linux');
  const win = await createDevice(storage, 'win');

  const normal = await source(linux.root, 'chats/A/ok.jsonl', 'ok\n');
  const weird = await source(linux.root, 'chats/A/bad:name.jsonl', 'special\n');
  await linux.manager.syncProfile({ profile: linux.profile, sources: [normal, weird], fingerprint: 'l-1' });

  const fromLinux = await win.manager.readDevice('dev-linux');
  await win.manager.tookDevice(fromLinux.device, fromLinux.snapshot, ['chats/A/bad:name.jsonl']);

  // Windows only has the normal file on disk; syncProfile still carries the unheld file.
  const edited = await source(win.root, 'chats/A/ok.jsonl', 'ok updated\n');
  const synced1 = await win.manager.syncProfile({ profile: win.profile, sources: [edited], fingerprint: 'w-1' });
  const snap1 = await win.manager.readSnapshot(win.profile.id, synced1.snapshot.id);
  assert.deepEqual(snap1.files.map((f) => f.name), ['chats/A/bad:name.jsonl', 'chats/A/ok.jsonl']);

  // Once a file of the same name appears in inputs, it replaces and clears unheld.
  const localSame = await source(win.root, 'chats/A/bad:name.jsonl', 'local replacement\n');
  await win.manager.syncProfile({ profile: win.profile, sources: [edited, localSame], fingerprint: 'w-2' });
  const state = JSON.parse(await readFile(join(win.root, 'state', 'devices.json'), 'utf8')) as { unheld: HashedFile[] };
  assert.deepEqual(state.unheld, []);
});

test('syncProfile writes a missing card even when nothing new to send, and survives a failed card write', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const chat = await source(pc.root, 'chats/A/talk.jsonl', 'hello\n');

  // Fail ONLY the device card PUT on the first sync.
  let failCard = true;
  storage.hook = (method, key) => {
    if (method === 'PUT' && key.startsWith(`${PREFIX}devices/`) && failCard) {
      failCard = false;
      return new Response('refused', { status: 403 });
    }
    return undefined;
  };
  const first = await pc.manager.syncProfile({ profile: pc.profile, sources: [chat], fingerprint: 'fp-1' });
  assert.equal(first.written, true);
  assert.equal(storage.objects.has(`${PREFIX}devices/dev-pc.json`), false);
  // Fingerprint was not locked in because the card failed.
  assert.equal((await pc.manager.getConfig()).lastFingerprint, null);

  // Next run passes previous (same files, nothing new to send) -> writes no duplicate snapshot, writes the card!
  const previous = await pc.manager.latestSnapshot(pc.profile.id);
  assert.ok(previous);
  const second = await pc.manager.syncProfile({ profile: pc.profile, sources: [chat], previous, fingerprint: 'fp-1' });
  assert.equal(second.written, false);
  assert.equal((await pc.manager.listSnapshots(pc.profile.id)).length, 1);
  assert.equal(storage.objects.has(`${PREFIX}devices/dev-pc.json`), true);
  assert.equal((await pc.manager.getConfig()).lastFingerprint, 'fp-1');
});

test('forgetThisDevice removes own card and reports whether any other device remains', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');

  const chat = await source(pc.root, 'chats/A/talk.jsonl', 'hi\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat], fingerprint: '1' });
  await phone.manager.syncProfile({ profile: phone.profile, sources: [chat], fingerprint: '1' });

  assert.equal(await pc.manager.forgetThisDevice(), false, 'phone is still on this storage');
  assert.equal(storage.objects.has(`${PREFIX}devices/dev-pc.json`), false);
  assert.equal(await phone.manager.forgetThisDevice(), true, 'no other device remains');
  assert.equal(storage.objects.has(`${PREFIX}devices/dev-phone.json`), false);
});

test('reconcile respects 24h grace using storage clock even with 2-day local clock skew, and handles sweep races', async () => {
  const storage = fakeStorage('2026-11-01T10:00:00.000Z');
  // PC's local clock is 2 days FAST relative to storage.
  const fastOffset = 2 * 24 * 60 * 60 * 1000;
  const pc = await createDevice(storage, 'pc', { now: () => new Date(storage.clock + fastOffset) });
  const phone = await createDevice(storage, 'phone', { now: () => new Date(storage.clock) });
  await pc.manager.update({ keepRecent: 1, keepDaily: 0, keepWeekly: 0 });

  // Phone uploaded a chunk that no snapshot names yet (simulating mid-upload).
  const inFlightHash = 'a'.repeat(64);
  const inFlightKey = `${PREFIX}blobs/aa/${inFlightHash}`;
  storage.objects.set(inFlightKey, Buffer.from([0, 1, 2, 3]));
  storage.modified.set(inFlightKey, new Date(storage.clock).toISOString());

  const chat1 = await source(pc.root, 'chats/A/talk.jsonl', 'v1\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat1], fingerprint: '1' });

  // Even though PC's local clock is 2 days ahead, storage's max lastModified is "now",
  // so the fresh chunk is protected by the 24h grace period.
  const early = await pc.manager.reconcile();
  assert.equal(early.collectedBlobs, 0);
  assert.equal(storage.objects.has(inFlightKey), true);
  assert.equal(storage.objects.has(`${PREFIX}sync/sweep.json`), false);

  // Now advance storage clock 25 hours, write v2 on PC, prune v1, and reconcile.
  storage.clock += 25 * 60 * 60 * 1000;
  const chat2 = await source(pc.root, 'chats/A/talk.jsonl', 'v2\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [chat2], fingerprint: '2' });
  await pc.manager.pruneSnapshots(pc.profile.id);

  // Also test phone holding v1 in its ledger before the sweep.
  const phoneV1 = await source(phone.root, 'chats/A/talk.jsonl', 'v1\n');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [phoneV1], fingerprint: 'p-1' });
  // Remove phone's snapshot & card so v1's blob becomes unreferenced and >24h old.
  for (const key of [...storage.objects.keys()]) {
    if (key.includes('/snapshots/profile-phone/') || key.endsWith('/dev-phone.json')) storage.objects.delete(key);
  }
  const v1Hash = chat1.file.chunks[0]!.hash;
  const v1BlobKey = `${PREFIX}blobs/${v1Hash.slice(0, 2)}/${v1Hash}`;
  storage.modified.set(v1BlobKey, '2026-10-30T00:00:00.000Z');

  const swept = await pc.manager.reconcile();
  assert.ok(swept.collectedBlobs >= 2, 'collects both the old in-flight chunk and old v1 chunk');
  assert.equal(storage.objects.has(v1BlobKey), false);
  assert.equal(storage.objects.has(`${PREFIX}sync/sweep.json`), true);

  // Phone still has v1Hash in its local ledger; seeing the new sweep mark makes it rebuild and re-upload v1!
  await phone.manager.syncProfile({ profile: phone.profile, sources: [phoneV1], fingerprint: 'p-2' });
  assert.equal((await phone.manager.readBlob(v1Hash)).toString('utf8'), 'v1\n');

  // Pre-snapshot sweep race: another machine sweeps while phone is uploading (after initial sweep check, before snapshot PUT).
  const sharedChunkFile = await source(phone.root, 'chats/A/race.jsonl', 'race content\n');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [sharedChunkFile], fingerprint: 'p-race-1' });
  const raceHash = sharedChunkFile.file.chunks[0]!.hash;
  const raceBlobKey = `${PREFIX}blobs/${raceHash.slice(0, 2)}/${raceHash}`;
  const extraFile = await source(phone.root, 'chats/A/extra.jsonl', 'extra content\n');

  let triggeredSweep = false;
  storage.hook = (method, key) => {
    // When phone uploads extraFile's blob, simulate PC sweeping and deleting raceBlobKey + writing new sweep.json!
    if (!triggeredSweep && method === 'PUT' && key.includes('/blobs/')) {
      triggeredSweep = true;
      storage.objects.delete(raceBlobKey);
      storage.objects.set(`${PREFIX}sync/sweep.json`, Buffer.from(JSON.stringify({ schemaVersion: 1, id: 'sweep-mid-upload', at: new Date(storage.clock).toISOString() }), 'utf8'));
    }
    return undefined;
  };
  const raced = await phone.manager.syncProfile({ profile: phone.profile, sources: [sharedChunkFile, extraFile], fingerprint: 'p-race-2' });
  storage.hook = undefined;
  assert.equal(triggeredSweep, true);
  assert.equal(raced.written, true);
  // Pre-snapshot check noticed the new sweep mark and re-uploaded raceHash before writing the snapshot!
  assert.equal((await phone.manager.readBlob(raceHash)).toString('utf8'), 'race content\n');
});

test('pruneSnapshots only touches its own profile and never deletes a snapshot pointed to by a device card', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');
  await pc.manager.update({ keepRecent: 1, keepDaily: 0, keepWeekly: 0 });

  const c1 = await source(pc.root, 'chats/A/talk.jsonl', 'one\n');
  const first = await pc.manager.syncProfile({ profile: pc.profile, sources: [c1], fingerprint: '1' });
  storage.clock += 60_000;
  const c2 = await source(pc.root, 'chats/A/talk.jsonl', 'two\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [c2], fingerprint: '2' });
  await phone.manager.syncProfile({ profile: phone.profile, sources: [c1], fingerprint: 'p-1' });

  // Suppose another device's card still points at pc's first snapshot.
  const pinnedCard = {
    schemaVersion: 1,
    id: 'dev-pinned',
    label: 'Pinned',
    at: new Date(storage.clock).toISOString(),
    profileId: pc.profile.id,
    snapshotId: first.snapshot.id,
    sillyTavernVersion: null,
    fileCount: 1,
    contentKey: 'k',
    edits: { 'dev-pinned': 1 },
    nonce: 'nonce-pinned',
  };
  storage.objects.set(`${PREFIX}devices/dev-pinned.json`, Buffer.from(JSON.stringify(pinnedCard), 'utf8'));

  const pruned = await pc.manager.pruneSnapshots(pc.profile.id);
  assert.equal(pruned.length, 0, 'snapshot referenced by a device card is protected');
  assert.equal((await pc.manager.listSnapshots(pc.profile.id)).length, 2);
  assert.equal((await phone.manager.listSnapshots(phone.profile.id)).length, 1, 'other profile is untouched');
});

test('migrating from legacy device-sync.json.gz seeds edits and contentKey, removes old file, and writes sync/line.json once', async () => {
  const storage = fakeStorage();
  const rootA = await mkdtemp(join(tmpdir(), 'stm-mig-a-'));
  const rootB = await mkdtemp(join(tmpdir(), 'stm-mig-b-'));
  await mkdir(join(rootA, 'state'), { recursive: true });
  await mkdir(join(rootB, 'state'), { recursive: true });

  const fileA = hashed('chats/A/talk.jsonl', 'a');
  const fileB = hashed('chats/A/talk.jsonl', 'b');
  await writeFile(join(rootA, 'state', 'device-sync.json.gz'), gzipSync(Buffer.from(JSON.stringify({
    schemaVersion: 1, lineId: 'shared-1', profileId: 'profile-a', seq: 5, snapshotId: 'snap-5',
    files: [fileA], writtenBy: 'pc', mine: true, unheld: [], syncedAt: '2026-10-01T00:00:00.000Z', sweep: null, behind: null,
  }))));
  await writeFile(join(rootB, 'state', 'device-sync.json.gz'), gzipSync(Buffer.from(JSON.stringify({
    schemaVersion: 1, lineId: 'shared-1', profileId: 'profile-b', seq: 3, snapshotId: 'snap-3',
    files: null, writtenBy: 'pc', mine: false, unheld: [], syncedAt: '2026-10-01T00:00:00.000Z', sweep: null, behind: null,
  }))));

  const devA = await createDevice(storage, 'a', { root: rootA, id: 'dev-a', profileId: 'profile-a' });
  const devB = await createDevice(storage, 'b', { root: rootB, id: 'dev-b', profileId: 'profile-b' });

  // First sync on devA triggers migration, removes device-sync.json.gz, writes under its OWN profileId, and writes sync/line.json.
  const chatA = await source(rootA, 'chats/A/talk.jsonl', 'newer data on a\n');
  const syncedA = await devA.manager.syncProfile({ profile: devA.profile, sources: [chatA], fingerprint: 'a-1' });
  assert.equal(syncedA.snapshot.profileId, 'profile-a', 'writes under its own profileId, not the legacy lineId');
  await assert.rejects(stat(join(rootA, 'state', 'device-sync.json.gz')));

  // Legacy sync/line.json was written once in legacy format.
  const lineRaw = storage.objects.get(`${PREFIX}sync/line.json`);
  assert.ok(lineRaw);
  const lineParsed = JSON.parse(lineRaw.toString('utf8')) as { schemaVersion: number; lineId: string; createdBy: string };
  assert.equal(lineParsed.schemaVersion, 1);
  assert.equal(lineParsed.lineId, 'profile-a');
  assert.equal(lineParsed.createdBy, 'a');

  // devB migrates (seq 3, files: null -> contentKey '') and immediately sees devA (line-shared-1: 5, dev-a: 1) as newer!
  const bView = await devB.manager.devices({ atMostEvery: 0 });
  await assert.rejects(stat(join(rootB, 'state', 'device-sync.json.gz')));
  assert.equal(bView?.ahead?.id, 'dev-a');
  assert.equal(bView?.ahead?.relation, 'newer');
  assert.equal(fileB.name, 'chats/A/talk.jsonl');
});

test('newestForRecovery picks newest profile with chats, prefers device card snapshot, and respects exceptProfileId', async () => {
  const storage = fakeStorage('2026-11-01T10:00:00.000Z');
  const pc = await createDevice(storage, 'pc', { profileId: 'profile-pc' });
  const phone = await createDevice(storage, 'phone', { profileId: 'profile-phone' });
  const blank = await createDevice(storage, 'blank', { profileId: 'profile-blank' });

  // PC has a chat at T=0.
  const pcChat = await source(pc.root, 'chats/Alice/one.jsonl', 'hi\n');
  const pcSnap = await pc.manager.syncProfile({ profile: pc.profile, sources: [pcChat], fingerprint: 'pc-1' });

  // Phone has ONLY settings.json (0 chats) at T+1h.
  storage.clock += 60 * 60 * 1000;
  const phoneSettings = await source(phone.root, 'settings.json', '{}');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [phoneSettings], fingerprint: 'ph-1' });

  // Blank machine asks newestForRecovery -> picks PC (has chats), NOT phone (newer but 0 chats).
  const picked1 = await blank.manager.newestForRecovery('profile-blank');
  assert.equal(picked1?.profileId, 'profile-pc');
  assert.equal(picked1?.id, pcSnap.snapshot.id);

  // Excluding PC leaves only phone (0 chats) -> falls back to newest overall (phone).
  const picked2 = await blank.manager.newestForRecovery('profile-pc');
  assert.equal(picked2?.profileId, 'profile-phone');
});

test('refreshDevices preserves concurrent syncProfile, putOffDevice, and tookDevice updates without rotating deviceId', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');
  const tablet = await createDevice(storage, 'tablet');

  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/pc.jsonl', 'pc-1\n')], fingerprint: 'pc-1' });
  await phone.manager.syncProfile({ profile: phone.profile, sources: [await source(phone.root, 'chats/B/ph.jsonl', 'ph-1\n')], fingerprint: 'ph-1' });
  await tablet.manager.syncProfile({ profile: tablet.profile, sources: [await source(tablet.root, 'chats/C/tb.jsonl', 'tb-1\n')], fingerprint: 'tb-1' });
  // Seed pc's cache once so putOffDevice / readDevice know about tablet.
  await pc.manager.devices({ atMostEvery: 0 });
  const tabletRead = await pc.manager.readDevice('dev-tablet');
  assert.ok(tabletRead);

  // Phone writes a newer edit so pc's next refreshDevices will fetch phone's card.
  await phone.manager.syncProfile({ profile: phone.profile, sources: [await source(phone.root, 'chats/B/ph.jsonl', 'ph-2\n')], fingerprint: 'ph-2' });

  let started!: () => void;
  let release!: () => void;
  const readingPhone = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let heldOnce = false;
  storage.hook = async (method, key) => {
    if (method === 'GET' && key === `${PREFIX}devices/dev-phone.json` && !heldOnce) {
      heldOnce = true;
      started();
      await gate;
    }
    return undefined;
  };

  const refreshPromise = pc.manager.devices({ atMostEvery: 0 });
  await readingPhone;

  // While refreshDevices is suspended mid-read, run syncProfile + putOffDevice + tookDevice.
  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/pc.jsonl', 'pc-2\n')], fingerprint: 'pc-2' });
  await pc.manager.putOffDevice('dev-phone');
  await pc.manager.tookDevice(tabletRead.device, tabletRead.snapshot, ['chats/C/tb.jsonl']);

  release();
  await refreshPromise;
  storage.hook = undefined;

  const saved = JSON.parse(await readFile(join(pc.root, 'state', 'devices.json'), 'utf8')) as {
    deviceId: string;
    nonce: string | null;
    edits: Record<string, number>;
    putOff: Record<string, Record<string, number>>;
    unheld: HashedFile[];
  };
  const ownCard = JSON.parse(storage.objects.get(`${PREFIX}devices/dev-pc.json`)!.toString('utf8')) as { nonce: string };
  assert.equal(saved.deviceId, 'dev-pc', 'deviceId must not rotate');
  assert.equal(saved.nonce, ownCard.nonce, 'nonce from concurrent syncProfile must not be overwritten');
  assert.equal(saved.edits['dev-pc'], 2, 'edits from concurrent syncProfile must be kept');
  assert.equal(saved.edits['dev-tablet'], 1, 'edits merged by concurrent tookDevice must be kept');
  assert.ok(saved.putOff['dev-phone'], 'putOff recorded during refresh must be kept');
  assert.deepEqual(saved.unheld.map((f) => f.name), ['chats/C/tb.jsonl'], 'unheld from tookDevice must be kept');

  // A follow-up refresh still recognizes pc's own card and does not spawn a ghost device.
  const after = await pc.manager.devices({ atMostEvery: 0 });
  assert.ok(after?.others.every((other) => other.id !== 'dev-pc'));
  const pcCards = [...storage.objects.keys()].filter((k) => k.startsWith(`${PREFIX}devices/`) && !k.endsWith('dev-phone.json') && !k.endsWith('dev-tablet.json'));
  assert.deepEqual(pcCards, [`${PREFIX}devices/dev-pc.json`]);
});

test('remembered nonces prevent ghost devices across storage switches and failed forget deletes, while clones still split', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc', { bucket: 'bucket-a' });

  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/talk.jsonl', 'v1\n')], fingerprint: '1' });
  await pc.manager.saveManagerSettings({
    schemaVersion: 1,
    installId: 'dev-pc',
    adminPasswordHash: null,
    accessPasswordHash: null,
    accessPasscode: false,
    accessLanEnabled: false,
    tunnelQuick: false,
    managerTunnelQuick: false,
    autoStartSillyTavern: true,
    keepOnline: true,
    keepOnlineMinutes: 60,
    sillyTavernPort: 8002,
    localIntervalMinutes: 0,
    r2: {
      hotIntervalMinutes: 5,
      coldIntervalHours: 6,
      reconcileIntervalHours: 24,
      keepRecent: 24,
      keepDaily: 30,
      keepWeekly: 0,
      maxStorageBytes: 8_000_000_000,
      maxWriteOperations: 800_000,
      maxReadOperations: 8_000_000,
    },
    versionSelector: null,
    versionRef: null,
  });
  assert.ok(storage.objects.has(`${PREFIX}settings/dev-pc.json`));

  // Switch to another bucket, sync there, then switch back to bucket-a.
  await pc.manager.update({ ...CREDENTIALS, bucket: 'bucket-b' });
  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/talk.jsonl', 'v2\n')], fingerprint: '2' });
  await pc.manager.update({ ...CREDENTIALS, bucket: 'bucket-a' });
  const backView = await pc.manager.devices({ atMostEvery: 0 });
  assert.equal(backView?.others.length, 0, 'returning to first bucket recognizes its own older card');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/talk.jsonl', 'v3\n')], fingerprint: '3' });
  const cardsAfterSwitch = [...storage.objects.keys()].filter((k) => k.startsWith(`${PREFIX}devices/`));
  assert.deepEqual(cardsAfterSwitch, [`${PREFIX}devices/dev-pc.json`]);

  // Fail DELETE of the card during forgetThisDevice, then reconnect/check again.
  storage.hook = (method, key) => {
    if (method === 'DELETE' && key === `${PREFIX}devices/dev-pc.json`) return new Response('boom', { status: 500 });
    return undefined;
  };
  await pc.manager.forgetThisDevice();
  storage.hook = undefined;
  assert.ok(storage.objects.has(`${PREFIX}settings/dev-pc.json`), 'forgetThisDevice keeps settings/<id>.json for reinstalls');

  const afterForget = await pc.manager.devices({ atMostEvery: 0 });
  assert.equal(afterForget?.others.length, 0, 'reconnecting after failed forget delete still recognizes own card');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/talk.jsonl', 'v4\n')], fingerprint: '4' });
  const cardsAfterForget = [...storage.objects.keys()].filter((k) => k.startsWith(`${PREFIX}devices/`));
  assert.deepEqual(cardsAfterForget, [`${PREFIX}devices/dev-pc.json`]);

  // A cloned data directory still splits once the original publishes a nonce the clone never wrote.
  const cloneRoot = await mkdtemp(join(tmpdir(), 'stm-dev-clone-nonce-'));
  await cp(pc.root, cloneRoot, { recursive: true });
  await pc.manager.syncProfile({ profile: pc.profile, sources: [await source(pc.root, 'chats/A/talk.jsonl', 'v5\n')], fingerprint: '5' });

  const clone = await createDevice(storage, 'pc-clone', { root: cloneRoot, id: 'dev-pc', profileId: 'profile-pc-clone', bucket: 'bucket-a' });
  const cloneView = await clone.manager.devices({ atMostEvery: 0 });
  assert.equal(cloneView?.others.length, 1, 'clone sees original card as another device');
  assert.equal(cloneView?.others[0]?.id, 'dev-pc');
  await clone.manager.syncProfile({ profile: clone.profile, sources: [await source(cloneRoot, 'chats/A/talk.jsonl', 'clone\n')], fingerprint: 'c-1' });
  const cardsAfterClone = [...storage.objects.keys()].filter((k) => k.startsWith(`${PREFIX}devices/`));
  assert.equal(cardsAfterClone.length, 2, 'clone published its own separate card');
});

test('devices re-reads a card when etag changes within the same lastModified second', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');

  const snap1 = await phone.manager.syncProfile({ profile: phone.profile, sources: [await source(phone.root, 'chats/A/talk.jsonl', 'first\n')], fingerprint: '1' });
  const cardKey = `${PREFIX}devices/dev-phone.json`;
  const firstModified = storage.modified.get(cardKey)!;
  const firstEtag = storage.etags.get(cardKey)!;

  storage.requests.gets.length = 0;
  const firstView = await pc.manager.devices({ atMostEvery: 0 });
  assert.equal(firstView?.others[0]?.snapshotId, snap1.snapshot.id);
  assert.equal(storage.requests.gets.filter((key) => key === cardKey).length, 1);

  // Unchanged lastModified and etag -> skips re-reading the card.
  await pc.manager.devices({ atMostEvery: 0 });
  assert.equal(storage.requests.gets.filter((key) => key === cardKey).length, 1);

  // Second write lands in the exact same lastModified second, with a new etag.
  const snap2 = await phone.manager.syncProfile({ profile: phone.profile, sources: [await source(phone.root, 'chats/A/talk.jsonl', 'second\n')], fingerprint: '2' });
  storage.modified.set(cardKey, firstModified);
  assert.notEqual(storage.etags.get(cardKey), firstEtag);

  storage.requests.gets.length = 0;
  const secondView = await pc.manager.devices({ atMostEvery: 0 });
  assert.equal(storage.requests.gets.filter((key) => key === cardKey).length, 1, 'new etag triggers re-read despite identical lastModified');
  assert.equal(secondView?.others[0]?.snapshotId, snap2.snapshot.id);
});

test('what a machine was before the app was installed on it again is not offered as one more machine', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const before = await createDevice(storage, 'Phone', { id: 'dev-phone-before', profileId: 'profile-before' });
  const after = await createDevice(storage, 'Phone', { id: 'dev-phone-after', profileId: 'profile-after' });
  await before.manager.syncProfile({ profile: before.profile, sources: [await source(before.root, 'chats/A/talk.jsonl', 'old\n')], fingerprint: 'before' });
  assert.equal((await pc.manager.devices({ atMostEvery: 0 }))?.ahead?.id, 'dev-phone-before', 'alone, it is still a way back to its data');

  await after.manager.syncProfile({ profile: after.profile, sources: [await source(after.root, 'chats/B/talk.jsonl', 'new\n')], fingerprint: 'after' });
  assert.equal((await pc.manager.devices({ atMostEvery: 0 }))?.ahead?.id, 'dev-phone-after');
  const latest = await pc.manager.readDevice('dev-phone-after');
  await pc.manager.tookDevice(latest.device, latest.snapshot);
  const view = await pc.manager.devices({ atMostEvery: 0 });
  assert.equal(view?.ahead, null, 'taking the newest one settles it');
  assert.equal(view?.others.length, 2, 'and the older one still says whose its recovery points are');
});

test('undoing what was taken gives back what this machine stood for, so its smaller data is never offered as newer', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const phone = await createDevice(storage, 'phone');
  const mine = await source(pc.root, 'chats/A/talk.jsonl', 'pc\n');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [mine], fingerprint: 'pc-1' });
  await phone.manager.syncProfile({ profile: phone.profile, sources: [await source(phone.root, 'chats/B/talk.jsonl', 'phone\n')], fingerprint: 'phone-1' });

  // PC takes the phone's data, sends the two together, then undoes it.
  await pc.manager.devices({ atMostEvery: 0 });
  const theirs = await pc.manager.readDevice('dev-phone');
  await pc.manager.tookDevice(theirs.device, theirs.snapshot, [], 'kept-1');
  const both = [mine, await source(pc.root, 'chats/B/talk.jsonl', 'phone\n')];
  await pc.manager.syncProfile({ profile: pc.profile, sources: both, fingerprint: 'pc-2' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'newer');
  await pc.manager.swappedAside('kept-1', 'kept-2');
  assert.equal((await pc.manager.devices({ atMostEvery: 0 }))?.ahead, null, 'and is not asked again about what it just gave back');
  await pc.manager.syncProfile({ profile: pc.profile, sources: [mine], fingerprint: 'pc-3' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'both', 'the phone has chats this one lacks');

  // The undo of something else changes nothing, and going forward again holds everything.
  await pc.manager.swappedAside('kept-1', 'kept-9');
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'both');
  await pc.manager.swappedAside('kept-2', 'kept-3');
  await pc.manager.syncProfile({ profile: pc.profile, sources: both, fingerprint: 'pc-4' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'newer');
});

test('measuring pictures again is no change, a background folder is', () => {
  const of = (value: unknown): string | null => pictureFoldersDigest(Buffer.from(JSON.stringify(value), 'utf8'));
  const picture = (mtime: number, folderIds: string[] = []) => ({ hash: 'a', aspectRatio: 1, addedTimestamp: mtime, mtime, folderIds });
  assert.equal(of({ version: 1, images: { 'a.jpg': picture(1) }, folders: [] }), null);
  assert.equal(of({ version: 1, images: { 'a.jpg': picture(2), 'b.jpg': picture(3) } }), null);
  const folders = [{ id: 'f1', name: 'Night' }];
  const kept = of({ images: { 'a.jpg': picture(1, ['f1']) }, folders });
  assert.notEqual(kept, null);
  assert.equal(kept, of({ images: { 'a.jpg': picture(9, ['f1']) }, folders }));
  assert.notEqual(kept, of({ images: { 'a.jpg': picture(1) }, folders }));
  const file = (hash: string) => ({ name: 'image-metadata.json', sizeBytes: 1, mtimeMs: 1, chunks: [{ hash, offset: 0, length: 1 }] });
  assert.equal(contentKeyOf([file('one')]), contentKeyOf([file('two')]));
});

test('taking one of two devices that hold the same data settles both, even with own chats kept', async () => {
  const storage = fakeStorage();
  const pc = await createDevice(storage, 'pc');
  const tablet = await createDevice(storage, 'tablet');
  const phone = await createDevice(storage, 'phone');
  for (const device of [pc, tablet]) {
    const chat = await source(device.root, 'chats/A/talk.jsonl', 'the same talk\n');
    await device.manager.syncProfile({ profile: device.profile, sources: [chat], fingerprint: 'same-1' });
  }
  const own = await source(phone.root, 'chats/B/own.jsonl', 'only on the phone\n');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [own], fingerprint: 'phone-1' });
  assert.equal((await phone.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'both');

  const taken = await phone.manager.readDevice('dev-pc');
  await phone.manager.tookDevice(taken.device, taken.snapshot);
  const theirs = await source(phone.root, 'chats/A/talk.jsonl', 'the same talk\n');
  await phone.manager.syncProfile({ profile: phone.profile, sources: [own, theirs], fingerprint: 'phone-2' });

  const after = await phone.manager.devices({ atMostEvery: 0 });
  assert.equal(after?.ahead, null);
  assert.deepEqual(after?.others.map((other) => other.relation), ['older', 'older']);
  assert.equal((await tablet.manager.devices({ atMostEvery: 0 }))?.ahead?.relation, 'newer');
});
