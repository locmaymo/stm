import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  BackupHealth, BackupManifest, ConsoleStatus, Installation, Job, LegalReview,
  ManagerUpdateStatus, OtherDevice, ProcessState, VersionOption,
} from '../../../packages/contracts/src/index.js';
import { failures, translator } from '../src/i18n.js';
import { TavernPicture } from '../src/app/tavern.js';
import {
  MAX_HOME_NOTICES,
  installedVersion,
  newerTavern,
  reconnectProvider,
  selectAccessWays,
  selectHomeNotices,
  selectInstallWork,
  selectProcessHero,
  selectSafety,
} from '../src/app/home-model.js';
import type { Resources } from '../src/app/manager.js';

const vi = translator('vi');
const viFail = failures('vi');

function makeProcess(overrides: Partial<ProcessState> = {}): ProcessState {
  return {
    status: 'running',
    installationId: 'inst-1',
    profileId: 'prof-1',
    pid: 1234,
    startedAt: '2026-12-30T10:00:00.000Z',
    error: null,
    ...overrides,
  };
}

function makeStatus(overrides: Partial<ConsoleStatus> = {}): ConsoleStatus {
  return {
    process: makeProcess(),
    tunnel: { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null },
    managerTunnel: { mode: 'off', status: 'stopped', url: null, startedAt: null, error: null },
    security: {
      status: 'running',
      host: '127.0.0.1',
      port: 8001,
      lan: false,
      passwordConfigured: false,
      passcode: false,
      error: null,
    },
    install: null,
    operation: null,
    ports: { port: 8002, reserved: { manager: 7860, access: 8001 } },
    devices: null,
    r2Problem: null,
    ...overrides,
  };
}

function makeInstallation(overrides: Partial<Installation> = {}): Installation {
  return {
    id: 'inst-1',
    selector: '1.13.4',
    resolvedRef: 'v1.13.4',
    channel: 'release',
    runtimePath: '/runtime',
    markerPath: '/runtime/.stm-installation.json',
    status: 'ready',
    progress: 100,
    step: 'Ready',
    error: null,
    createdAt: '2026-12-30T08:00:00.000Z',
    updatedAt: '2026-12-30T08:00:00.000Z',
    activatedAt: '2026-12-30T08:00:00.000Z',
    ...overrides,
  };
}

function makeHealth(overrides: Partial<BackupHealth> = {}): BackupHealth {
  return {
    local: { on: true, lastAt: '2026-12-30T11:48:00.000Z' },
    cloud: { on: true, lastAt: '2026-12-30T11:48:00.000Z' },
    trouble: null,
    ...overrides,
  };
}

function makeR2(overrides: { durable?: boolean; configured?: boolean; googleState?: 'disconnected' | 'connected' | 'reconnect_required'; cloudflareState?: 'disconnected' | 'connected' | 'reconnect_required'; mode?: 'google' | 'cloudflare' | 'keys' } = {}): Resources['r2'] {
  return {
    config: {
      mode: overrides.mode ?? 'google',
      google: {
        state: overrides.googleState ?? 'disconnected',
        email: null,
        name: null,
        connectedAt: null,
        lastError: null,
        storage: null,
      },
      cloudflare: overrides.cloudflareState ? {
        state: overrides.cloudflareState,
        account: null,
        bucket: null,
        accounts: [],
        dataPath: null,
        restReason: null,
        analyticsGranted: false,
        connectedAt: null,
        lastError: null,
        problem: null,
      } : null,
      enabled: overrides.configured ?? false,
      endpoint: null,
      bucket: null,
      environmentFields: [],
      configured: overrides.configured ?? false,
      lastUploadAt: null,
      transfer: null,
      accessKeyIdMasked: null,
      secretAccessKeyConfigured: false,
      schedule: { hotIntervalMinutes: 5, coldIntervalHours: 6, reconcileIntervalHours: 24 },
      retention: { keepRecent: 24, keepDaily: 30, keepWeekly: 0 },
      limits: { maxStorageBytes: 1e9, maxWriteOperations: 1000, maxReadOperations: 1000 },
      usage: { storageBytes: 0, blobCount: 0, snapshotCount: 0, writeOperations: 0, readOperations: 0, periodStartedAt: '', legacyObjectCount: 0, legacyBytes: 0, lastReconciledAt: null },
      lastFingerprint: null,
      lastRecovery: null,
    },
    storage: {
      durable: overrides.durable ?? true,
      filesystem: overrides.durable === false ? 'tmpfs' : 'ext4',
      assurance: overrides.durable === false ? 'temporary' : 'durable',
    },
  };
}

test('selectProcessHero maps all process states, allows Stop while starting, and formats error reason', () => {
  const running = selectProcessHero(makeProcess({ status: 'running' }), null, { t: vi, fail: viFail });
  assert.equal(running.markState, 'running');
  assert.equal(running.tone, 'ok');
  assert.equal(running.label, 'Đang chạy');
  assert.equal(running.canStop, true);

  const starting = selectProcessHero(makeProcess({ status: 'starting' }), null, { t: vi, fail: viFail });
  assert.equal(starting.markState, 'busy');
  assert.equal(starting.tone, 'go');
  assert.equal(starting.label, 'Đang khởi động');
  assert.equal(starting.canStop, true);

  // Optimistic start from error immediately transitions to starting and enables Stop.
  const retryStarting = selectProcessHero(makeProcess({ status: 'error', error: 'port busy' }), 'starting', { t: vi, fail: viFail });
  assert.equal(retryStarting.status, 'starting');
  assert.equal(retryStarting.canStop, true);

  // Optimistic stop while starting immediately transitions to stopping.
  const stopping = selectProcessHero(makeProcess({ status: 'starting' }), 'stopping', { t: vi, fail: viFail });
  assert.equal(stopping.status, 'stopping');
  assert.equal(stopping.markState, 'busy');
  assert.equal(stopping.canStop, false);

  // Restarting is one thing to the reader, and can be stopped half way.
  const restarting = selectProcessHero(makeProcess({ status: 'stopping' }), 'restarting', { t: vi, fail: viFail });
  assert.equal(restarting.label, 'Đang khởi động');
  assert.equal(restarting.canStop, true);

  const errored = selectProcessHero(makeProcess({ status: 'error', error: 'SillyTavern exited with code 1' }), null, { t: vi, fail: viFail });
  assert.equal(errored.label, 'Bị lỗi');
  assert.equal(errored.tone, 'bad');
  assert.equal(errored.error, 'SillyTavern exited with code 1');
});

test('the ways in are named, and one that is not ready is not a way in', () => {
  const off = makeStatus();
  assert.deepEqual(selectAccessWays(off, vi), []);
  const notReady = makeStatus({ security: { ...off.security, lan: true, tailscale: { status: 'off', enabled: true, url: null } } });
  assert.deepEqual(selectAccessWays(notReady, vi), ['Wi-Fi']);
  const all = makeStatus({
    security: { ...off.security, lan: true, tailscale: { status: 'ready', enabled: true, url: 'http://phone:8001' } },
    tunnel: { mode: 'quick', status: 'running', url: 'https://demo.example', startedAt: null, error: null },
  });
  assert.deepEqual(selectAccessWays(all, vi), ['Wi-Fi', 'Tailscale', 'Online']);
});

test('the chats are called backed up only when they are somewhere else, and there is always one useful press', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  const say = (overrides: Partial<BackupHealth>) => selectSafety(makeHealth(overrides), { t: vi, locale: 'vi', now });
  assert.equal(selectSafety(null, { t: vi, locale: 'vi', now }), null);
  assert.deepEqual(say({}), { title: 'Đã sao lưu', note: '12 phút trước', tone: 'ok', act: 'backup' });
  assert.deepEqual(say({ cloud: { on: true, lastAt: null } }), { title: 'Đã bật sao lưu', note: null, tone: 'mu', act: 'backup' });
  assert.deepEqual(say({ cloud: { on: false, lastAt: null } }), { title: 'Chỉ có ở máy này', note: '12 phút trước', tone: 'mu', act: 'setUp' });
  assert.deepEqual(say({ trouble: { code: 'nowhere', since: null, detail: null } }), { title: 'Chưa sao lưu', note: null, tone: 'bad', act: 'setUp' });
  assert.equal(say({ trouble: { code: 'reconnect_required', since: null, detail: null } })?.act, 'look');
  assert.deepEqual(say({ trouble: { code: 'incomplete', since: null, detail: '3' } }), { title: 'Sao lưu còn thiếu', note: 'Thiếu 3 tệp', tone: 'bad', act: 'look' });
});

test('a newer SillyTavern is claimed only once the versions are known', () => {
  const at = (selector: Installation['selector'], resolvedRef: string): Resources['installations'] => ({ installations: [makeInstallation({ selector, resolvedRef })], activeInstallationId: 'inst-1' });
  const versions: VersionOption[] = [
    { selector: 'latest', label: '1.14.0', ref: 'v1.14.0', channel: 'release', tag: '1.14.0', publishedAt: null },
    { selector: '1.13.4', label: '1.13.4', ref: 'v1.13.4', channel: 'release', tag: '1.13.4', publishedAt: null },
  ];
  assert.equal(installedVersion(at('1.13.4', 'v1.13.4')), '1.13.4');
  assert.equal(newerTavern(at('1.13.4', 'v1.13.4'), null), null);
  assert.equal(newerTavern(at('1.13.4', 'v1.13.4'), versions), '1.14.0');
  assert.equal(newerTavern(at('latest', 'v1.14.0'), versions), null);
});

test('selectHomeNotices enforces priority order and caps at 2 cards', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  const ahead: OtherDevice = {
    id: 'dev-pc',
    label: 'Máy tính',
    at: '2026-12-30T11:40:00.000Z',
    profileId: 'prof-pc',
    snapshotId: 'snap-1',
    sillyTavernVersion: '1.13.4',
    fileCount: 20,
    contents: { chats: 135, characters: 48, worlds: 0, backgrounds: 0, extensions: 0, users: 1, missing: { count: 0, names: [] } },
    relation: 'newer',
  };
  const archives: BackupManifest[] = [{
    schemaVersion: 1,
    id: 'b-1',
    name: 'local.zip',
    createdAt: '2026-12-30T11:00:00.000Z',
    profileId: 'prof-1',
    profileName: 'Main',
    layout: 'data',
    sizeBytes: 1000,
    checksumSha256: 'abc',
    fileCount: 10,
    source: 'created',
    contents: { chats: 132, characters: 48, worlds: 0, backgrounds: 0, extensions: 0, users: 1, missing: { count: 0, names: [] } },
  }];
  const installJob: Job = {
    id: 'job-inst',
    kind: 'installation',
    state: 'running',
    progress: 55,
    step: 'Downloading 1.14.0',
    stepCode: 'install.downloading',
    stepParams: { ref: '1.14.0' },
    installationId: 'inst-2',
    createdAt: '2026-12-30T11:58:00.000Z',
    updatedAt: '2026-12-30T11:59:00.000Z',
    error: null,
  };
  const legal: LegalReview = { required: true, revision: '2026.12', effective: '2026-12-01', accepted: '2026-09-01', acknowledgedAt: null };
  const update: ManagerUpdateStatus = {
    version: '1.3.0',
    checkedAt: '2026-12-30T11:00:00.000Z',
    update: { version: '1.4.0', name: null, notes: 'Fixes', url: 'https://releases.example/v1.4.0', publishedAt: null },
  };

  // All of them at once: only reconnecting and the newer device survive.
  const topTwo = selectHomeNotices({
    status: makeStatus({ install: installJob, devices: { thisDevice: { id: 'this', label: 'Phone' }, others: [ahead], ahead, checkedAt: null } }),
    installing: false,
    newerTavern: null,
    health: makeHealth({ trouble: { code: 'reconnect_required', since: null, detail: null } }),
    r2: makeR2({ durable: false, configured: false, googleState: 'reconnect_required', mode: 'google' }),
    legal,
    update,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.equal(topTwo.length, MAX_HOME_NOTICES);
  assert.equal(topTwo[0]?.kind, 'reconnect');
  if (topTwo[0]?.kind === 'reconnect') assert.equal(topTwo[0].provider, 'google');
  assert.equal(topTwo[1]?.kind, 'device');

  // The version being made ready is shown in the hero, and can be stopped until
  // it has begun to start SillyTavern, even if the step moves on afterwards.
  const here: Resources['installations'] = { installations: [makeInstallation()], activeInstallationId: 'inst-1' };
  const work = selectInstallWork(makeStatus({ install: installJob }), here, null);
  assert.equal(work?.target, '1.14.0');
  assert.equal(work?.stoppable, true);
  assert.equal(selectInstallWork(makeStatus({ install: installJob }), here, installJob.id)?.stoppable, false);
  assert.equal(selectInstallWork(makeStatus(), here, null), null);
  const asLatest = { ...here, installations: here.installations.map((item) => ({ ...item, id: installJob.installationId ?? '', resolvedRef: '', selector: 'latest' as const })) };
  assert.equal(selectInstallWork(makeStatus({ install: installJob }), asLatest, null, '1.20.2')?.target, '1.20.2');
  assert.equal(selectInstallWork(makeStatus({ install: installJob }), asLatest, null)?.target, null);

  // Backing up has its own line under the buttons; other work has none.
  const operation = (kind: Job['kind']) => selectHomeNotices({
    status: makeStatus({ operation: { ...installJob, kind } }), installing: false, newerTavern: '1.14.0', health: makeHealth(), r2: null, legal: null, update,
    dismissedManagerRelease: null, archives, activeProfileId: 'prof-1', wentBackNotice: null, t: vi, locale: 'vi', now,
  }).map((item) => item.kind);
  assert.deepEqual(operation('r2Upload'), ['tavernUpdate', 'stmUpdate']);
  assert.deepEqual(operation('restore'), ['operation', 'tavernUpdate']);

  // Without (a) and (b), (c) device ahead + (d) ephemeral appear, with "+3 chat" subtitle.
  const cd = selectHomeNotices({
    status: makeStatus({ devices: { thisDevice: { id: 'this', label: 'Phone' }, others: [ahead], ahead, checkedAt: null } }),
    installing: false,
    newerTavern: null,
    health: makeHealth(),
    r2: makeR2({ durable: false, configured: false }),
    legal,
    update,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(cd.map((item) => item.kind), ['device', 'ephemeral']);
  if (cd[0]?.kind === 'device') {
    assert.equal(cd[0].name, 'Máy tính');
    assert.equal(cd[0].subtitle, '20 phút trước, thêm 3 chat');
  }

  // Without (a)-(d), (e) legal + (f) stmUpdate appear; dismissing STM release hides (f).
  const ef = selectHomeNotices({
    status: makeStatus(),
    installing: false,
    newerTavern: null,
    health: makeHealth(),
    r2: makeR2({ durable: true, configured: true }),
    legal,
    update,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(ef.map((item) => item.kind), ['legal', 'stmUpdate']);

  const efDismissed = selectHomeNotices({
    status: makeStatus(),
    installing: false,
    newerTavern: null,
    health: makeHealth(),
    r2: makeR2({ durable: true, configured: true }),
    legal,
    update,
    dismissedManagerRelease: '1.4.0',
    archives,
    activeProfileId: 'prof-1',
    wentBackNotice: null,
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(efDismissed.map((item) => item.kind), ['legal']);

  // Went-back notice appears in slot (b) when install finished by reverting.
  const reverted = selectHomeNotices({
    status: makeStatus(),
    installing: false,
    newerTavern: null,
    health: makeHealth(),
    r2: makeR2({ durable: true, configured: true }),
    legal: null,
    update: null,
    dismissedManagerRelease: null,
    archives,
    activeProfileId: 'prof-1',
    wentBackNotice: { id: 'job-inst', message: '1.14.0 không mở được, đã quay về 1.13.4' },
    t: vi,
    locale: 'vi',
    now,
  });
  assert.deepEqual(reverted.map((item) => item.kind), ['wentBack']);
});

test('reconnectProvider selects Cloudflare when Cloudflare is the expired connection', () => {
  assert.equal(reconnectProvider(makeR2({ mode: 'cloudflare', cloudflareState: 'reconnect_required', googleState: 'disconnected' })), 'cloudflare');
  assert.equal(reconnectProvider(makeR2({ mode: 'keys', googleState: 'disconnected' })), null);
});

test('TavernPicture renders SillyTavern top chrome with no nested interactive buttons', () => {
  for (const run of ['running', 'stopped', 'starting', 'stopping'] as const) {
    const html = renderToStaticMarkup(createElement(TavernPicture, { run, version: '1.13.4' }));
    assert.ok(html.includes(`data-run="${run}"`));
    assert.ok(html.includes('class="tv-top"'));
    assert.ok(html.includes('Recent Chats'));
    assert.ok(html.includes('1.13.4'));
    assert.doesNotMatch(html, /<button\b/u, 'TavernPicture sits inside hero-window button and must not render nested buttons');
  }
});

test('Hero markup keeps preview clickable without nesting buttons and places safety below controls', () => {
  const source = readFileSync(new URL('../src/app/home.tsx', import.meta.url), 'utf8');
  const heroMatch = /<section className="card hero"[\s\S]*?<\/section>/u.exec(source);
  assert.ok(heroMatch, 'Hero section must exist in home.tsx');
  const heroJsx = heroMatch[0];

  const previewOpen = heroJsx.indexOf('<button type="button" className="hero-window"');
  const previewClose = heroJsx.indexOf('</button>', previewOpen);
  const sideOpen = heroJsx.indexOf('<div className="hero-side">');
  const childrenPos = heroJsx.indexOf('{children}');

  assert.ok(previewOpen > 0 && previewClose > previewOpen, 'hero-window button must close cleanly');
  assert.ok(sideOpen > previewClose, 'hero-side controls must be a sibling after hero-window, never nested inside it');
  assert.ok(childrenPos > sideOpen, 'safety children must appear after hero-side');
  const previewBody = heroJsx.slice(previewOpen + 1, previewClose);
  assert.doesNotMatch(previewBody, /<button\b|<Button\b/u, 'hero-window must not contain nested buttons');

  // `{children}` sits outside `.hero-side` so mobile places it below the overlaid preview.
  const betweenSideAndChildren = heroJsx.slice(sideOpen, childrenPos);
  const openDivs = (betweenSideAndChildren.match(/<div\b/gu) ?? []).length;
  const closeDivs = (betweenSideAndChildren.match(/<\/div>/gu) ?? []).length;
  assert.equal(openDivs, closeDivs, 'hero-side must close before {children}');
  assert.ok(heroJsx.includes('hero-error'), 'error text wraps safely on narrow phones');
  assert.ok(heroJsx.includes('<InstallProgress'), 'install progress remains inside hero controls');
});

test('look.css overlays hero controls on mobile with translucent card surface and keeps desktop side-by-side', () => {
  const css = readFileSync(new URL('../src/app/look.css', import.meta.url), 'utf8');
  const [mobilePart, desktopPart] = css.split('@media (min-width: 860px)');
  assert.ok(mobilePart && desktopPart, 'look.css must split mobile and 860px+ desktop rules');

  // Mobile: preview and controls share grid row 1, translucent var(--card) backdrop, no gradient, safety on row 2.
  assert.match(mobilePart, /\.stm \.hero-window\s*\{[^}]*grid-column:\s*1;\s*grid-row:\s*1;/u);
  assert.match(mobilePart, /\.stm \.hero-side\s*\{[^}]*grid-column:\s*1;\s*grid-row:\s*1;/u);
  assert.match(mobilePart, /\.stm \.hero-side\s*\{[^}]*color-mix\(in srgb,\s*var\(--card\)/u);
  assert.doesNotMatch(mobilePart, /\.stm \.hero-side\s*\{[^}]*gradient\(/u);
  assert.match(mobilePart, /\.stm \.hero-safety\s*\{[^}]*grid-column:\s*1;\s*grid-row:\s*2;/u);
  assert.match(mobilePart, /\.stm \.hero-acts > \.btn\s*\{[^}]*flex:\s*1 1 auto;/u);
  assert.doesNotMatch(css, /\.stm \.hero(?:-side|-acts)?\s*:active/u);

  // Desktop: side-by-side two-column grid with plain card side and 16/10 tavern picture.
  assert.match(desktopPart, /\.stm \.hero\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.5fr\)\s*minmax\(330px,\s*1fr\)/u);
  assert.match(desktopPart, /\.stm \.hero-window\s*\{[^}]*grid-row:\s*1 \/ 3;/u);
  assert.match(desktopPart, /\.stm \.hero-side\s*\{[^}]*grid-column:\s*2;\s*grid-row:\s*1;[^}]*background:\s*none;/u);
  assert.match(desktopPart, /\.stm \.hero-safety\s*\{[^}]*grid-column:\s*2;\s*grid-row:\s*2;/u);
});
