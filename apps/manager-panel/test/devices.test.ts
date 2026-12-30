import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BackupContents, BackupManifest, DevicesStatus, OtherDevice } from '../../../packages/contracts/src/index.js';
import { failures, translator } from '../src/i18n.js';
import {
  AheadDeviceCard,
  OtherDevicesSection,
  defaultTakeMode,
  isVersionNewer,
  latestProfileChats,
  restorePreviewLimits,
  selectAheadDeviceView,
  selectDeviceRelationLabel,
  selectDeviceRowView,
  selectDeviceTakeDialogView,
  selectDisconnectView,
  snapshotDeviceLabel,
  type DeviceTakePreview,
} from '../src/devices.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');
const enFail = failures('en');

const NOW = Date.parse('2026-12-30T12:20:00.000Z');
const TWENTY_MIN_AGO = '2026-12-30T12:00:00.000Z';

function makeContents(overrides: Partial<BackupContents> = {}): BackupContents {
  return {
    chats: 45,
    characters: 12,
    worlds: 2,
    backgrounds: 0,
    extensions: 5,
    users: 1,
    missing: { count: 0, names: [] },
    ...overrides,
  };
}

function makeDevice(
  overrides: Omit<Partial<OtherDevice>, 'contents'> & { readonly contents?: BackupContents | undefined } = {},
): OtherDevice {
  const { contents = 'contents' in overrides ? undefined : makeContents(), ...rest } = overrides;
  return {
    id: 'dev-laptop',
    label: 'Laptop',
    at: TWENTY_MIN_AGO,
    profileId: 'prof-laptop',
    snapshotId: 'snap-1',
    sillyTavernVersion: '1.14.0',
    fileCount: 320,
    relation: 'newer',
    ...rest,
    ...(contents !== undefined ? { contents } : {}),
  };
}

function makeDevices(overrides: Partial<DevicesStatus> = {}): DevicesStatus {
  const ahead = makeDevice();
  return {
    thisDevice: { id: 'dev-phone', label: 'Phone' },
    others: [ahead],
    ahead,
    checkedAt: NOW ? new Date(NOW).toISOString() : null,
    ...overrides,
  };
}

function makePreview(overrides: Partial<DeviceTakePreview> = {}): DeviceTakePreview {
  return {
    layout: 'data',
    fileCount: 320,
    totalBytes: 18_500_000,
    files: [],
    warnings: [],
    device: makeDevice(),
    hereVersion: '1.14.0',
    ...overrides,
  };
}

test('selectAheadDeviceView hides card when no ahead device, job running, or restore-everything card visible', () => {
  const devices = makeDevices();
  assert.equal(selectAheadDeviceView(null, { t: vi, locale: 'vi', jobRunning: false, restoreEverythingVisible: false, now: NOW }), null);
  assert.equal(selectAheadDeviceView(makeDevices({ ahead: null }), { t: vi, locale: 'vi', jobRunning: false, restoreEverythingVisible: false, now: NOW }), null);
  assert.equal(selectAheadDeviceView(devices, { t: vi, locale: 'vi', jobRunning: true, restoreEverythingVisible: false, now: NOW }), null);
  assert.equal(selectAheadDeviceView(devices, { t: vi, locale: 'vi', jobRunning: false, restoreEverythingVisible: true, now: NOW }), null);
});

test('selectAheadDeviceView formats newer relation with optional chat diff only when remote has more chats', () => {
  const devices = makeDevices({ ahead: makeDevice({ relation: 'newer', contents: makeContents({ chats: 45 }) }) });

  const withMoreVi = selectAheadDeviceView(devices, { t: vi, locale: 'vi', hereChats: 42, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(withMoreVi?.title, 'Laptop có bản mới hơn');
  assert.equal(withMoreVi?.subtitle, '20 phút trước · thêm 3 chat');
  assert.equal(withMoreVi?.takeLabel, 'Lấy về');
  assert.equal(withMoreVi?.laterLabel, 'Để sau');

  const withMoreEn = selectAheadDeviceView(devices, { t: en, locale: 'en', hereChats: 42, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(withMoreEn?.title, 'Laptop has newer data');
  assert.equal(withMoreEn?.subtitle, '20 minutes ago · 3 more chats');

  // Equal or fewer chats on the other machine omits the chat delta.
  const sameChats = selectAheadDeviceView(devices, { t: vi, locale: 'vi', hereChats: 45, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(sameChats?.subtitle, '20 phút trước');
  const fewerChats = selectAheadDeviceView(devices, { t: vi, locale: 'vi', hereChats: 60, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(fewerChats?.subtitle, '20 phút trước');

  // Unknown local chats or missing remote contents omits the chat delta.
  const unknownHere = selectAheadDeviceView(devices, { t: vi, locale: 'vi', hereChats: null, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(unknownHere?.subtitle, '20 phút trước');

  const noContents = makeDevices({ ahead: makeDevice({ relation: 'newer', contents: undefined }) });
  const withoutContents = selectAheadDeviceView(noContents, { t: vi, locale: 'vi', hereChats: 10, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(withoutContents?.subtitle, '20 phút trước');
});

test('selectAheadDeviceView formats both relation in Vietnamese and English', () => {
  const devices = makeDevices({ ahead: makeDevice({ relation: 'both' }) });

  const viewVi = selectAheadDeviceView(devices, { t: vi, locale: 'vi', hereChats: 10, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(viewVi?.relation, 'both');
  assert.equal(viewVi?.title, 'Laptop và máy này đều có thay đổi');
  assert.equal(viewVi?.subtitle, 'Chọn bản muốn dùng. Bản còn lại vẫn nằm trong đám mây.');

  const viewEn = selectAheadDeviceView(devices, { t: en, locale: 'en', hereChats: 10, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  assert.equal(viewEn?.relation, 'both');
  assert.equal(viewEn?.title, 'Both Laptop and this machine have changes');
  assert.equal(viewEn?.subtitle, 'Choose which one to use. The other stays in the cloud.');
});

test('selectDeviceRelationLabel and selectDeviceRowView cover every relation and missing contents', () => {
  assert.equal(selectDeviceRelationLabel('same', vi), 'Giống máy này');
  assert.equal(selectDeviceRelationLabel('older', vi), 'Máy này mới hơn');
  assert.equal(selectDeviceRelationLabel('newer', vi), 'Có bản mới hơn');
  assert.equal(selectDeviceRelationLabel('both', vi), 'Cả hai có thay đổi');

  assert.equal(selectDeviceRelationLabel('same', en), 'Same as this machine');
  assert.equal(selectDeviceRelationLabel('older', en), 'This machine is newer');
  assert.equal(selectDeviceRelationLabel('newer', en), 'Newer data');
  assert.equal(selectDeviceRelationLabel('both', en), 'Both have changes');

  const sameRow = selectDeviceRowView(makeDevice({ relation: 'same' }), { t: vi, locale: 'vi', now: NOW });
  assert.equal(sameRow.canTake, false);
  assert.equal(sameRow.statusLabel, 'Giống máy này');
  assert.equal(sameRow.meta, 'gửi lần cuối 20 phút trước · 45 chat');

  const olderRow = selectDeviceRowView(makeDevice({ relation: 'older' }), { t: vi, locale: 'vi', now: NOW });
  assert.equal(olderRow.canTake, true);
  assert.equal(olderRow.statusLabel, 'Máy này mới hơn');

  const newerRow = selectDeviceRowView(makeDevice({ relation: 'newer' }), { t: vi, locale: 'vi', now: NOW });
  assert.equal(newerRow.canTake, true);
  assert.equal(newerRow.statusLabel, 'Có bản mới hơn');

  const bothRow = selectDeviceRowView(makeDevice({ relation: 'both' }), { t: vi, locale: 'vi', now: NOW });
  assert.equal(bothRow.canTake, true);
  assert.equal(bothRow.statusLabel, 'Cả hai có thay đổi');

  // Device without contents shows only the last-sent timestamp without chat counts.
  const noContentsRow = selectDeviceRowView(makeDevice({ contents: undefined }), { t: vi, locale: 'vi', now: NOW });
  assert.equal(noContentsRow.chats, null);
  assert.equal(noContentsRow.meta, 'gửi lần cuối 20 phút trước');
});

test('isVersionNewer compares release numbers and ignores non-numeric refs', () => {
  assert.equal(isVersionNewer('1.14.0', '1.13.4'), true);
  assert.equal(isVersionNewer('v1.14.2', '1.14.0'), true);
  assert.equal(isVersionNewer('1.12.0', '1.9.5'), true);
  assert.equal(isVersionNewer('1.14.0', '1.14.0'), false);
  assert.equal(isVersionNewer('1.13.0', '1.14.0'), false);
  assert.equal(isVersionNewer(null, '1.14.0'), false);
  assert.equal(isVersionNewer('1.14.0', null), false);
  assert.equal(isVersionNewer('staging', '1.14.0'), false);
  assert.equal(isVersionNewer('1.14.0', 'staging'), false);
});

test('defaultTakeMode and selectDeviceTakeDialogView handle relation defaults, contents fallback, version warning, and saver mode', () => {
  assert.equal(defaultTakeMode('newer'), 'replace');
  assert.equal(defaultTakeMode('older'), 'replace');
  assert.equal(defaultTakeMode('same'), 'replace');
  assert.equal(defaultTakeMode('both'), 'merge');

  const normalNewer = selectDeviceTakeDialogView(
    makePreview({ device: makeDevice({ relation: 'newer', sillyTavernVersion: '1.15.0' }), hereVersion: '1.14.0' }),
    { t: vi, locale: 'vi', saving: false, now: NOW },
  );
  assert.equal(normalNewer.title, 'Lấy dữ liệu từ Laptop');
  assert.equal(normalNewer.summary, '45 chat · 12 nhân vật · 20 phút trước');
  assert.equal(normalNewer.defaultMode, 'replace');
  assert.equal(normalNewer.replaceLabel, 'Dùng y như Laptop');
  assert.equal(normalNewer.mergeLabel, 'Giữ cả chat của máy này');
  assert.equal(normalNewer.mergeHint, 'Không mất tin nhắn nào. Chat mà cả hai máy cùng viết sẽ thành hai chat.');
  assert.equal(normalNewer.versionWarning, 'Laptop dùng SillyTavern 1.15.0, mới hơn máy này. Nên cập nhật ở đây trước.');
  assert.equal(normalNewer.safety, 'SillyTavern nghỉ vài giây. Hoàn tác được trong 7 ngày.');

  // Both relation defaults to merge and omits version warning when versions match.
  const bothDialog = selectDeviceTakeDialogView(
    makePreview({ device: makeDevice({ relation: 'both', sillyTavernVersion: '1.14.0' }), hereVersion: '1.14.0' }),
    { t: vi, locale: 'vi', saving: false, now: NOW },
  );
  assert.equal(bothDialog.defaultMode, 'merge');
  assert.equal(bothDialog.versionWarning, null);

  // Device without contents falls back to file count and size.
  const noContents = selectDeviceTakeDialogView(
    makePreview({ device: makeDevice({ contents: undefined }) }),
    { t: vi, locale: 'vi', saving: false, now: NOW },
  );
  assert.equal(noContents.summary, '320 tệp · 18.5 MB · 20 phút trước');

  // Saver mode does not promise 7-day undo in either locale.
  const saverVi = selectDeviceTakeDialogView(makePreview(), { t: vi, locale: 'vi', saving: true, now: NOW });
  assert.equal(saverVi.safety, vi('console.restoreSafetySaver'));
  assert.ok(!saverVi.safety.includes('7 ngày'));
  assert.ok(!saverVi.safety.includes('Hoàn tác'));

  const saverEn = selectDeviceTakeDialogView(makePreview(), { t: en, locale: 'en', saving: true, now: NOW });
  assert.equal(saverEn.safety, en('console.restoreSafetySaver'));
  assert.ok(!saverEn.safety.toLowerCase().includes('undo'));
  assert.ok(!saverEn.safety.includes('7 days'));
});

test('snapshotDeviceLabel labels own profiles as This machine and other profiles by machine name', () => {
  const devices = makeDevices({
    others: [
      makeDevice({ id: 'd1', label: 'Workstation', profileId: 'prof-work' }),
      makeDevice({ id: 'd2', label: 'studio-123456789012.hosted.example', profileId: 'prof-hosted' }),
    ],
  });

  assert.equal(snapshotDeviceLabel('prof-mine', { t: vi, ownProfileIds: ['prof-mine'], devices }), 'Máy này');
  assert.equal(snapshotDeviceLabel('prof-mine', { t: en, ownProfileIds: ['prof-mine'], devices }), 'This machine');
  assert.equal(snapshotDeviceLabel('prof-work', { t: vi, ownProfileIds: ['prof-mine'], devices }), 'Workstation');
  assert.equal(snapshotDeviceLabel('prof-hosted', { t: vi, ownProfileIds: ['prof-mine'], devices }), 'studio-12345...sted.example');
  assert.equal(snapshotDeviceLabel('prof-unknown', { t: vi, ownProfileIds: ['prof-mine'], devices }), null);
});

test('selectDisconnectView names other machines and hides delete option when other machines exist', () => {
  const withOthers = makeDevices({
    others: [
      makeDevice({ id: 'd1', label: 'PC' }),
      makeDevice({ id: 'd2', label: 'Pixel' }),
    ],
  });

  const gdOthersVi = selectDisconnectView('google', withOthers, vi);
  assert.equal(gdOthersVi.allowDeleteBackups, false);
  assert.ok(gdOthersVi.description.includes('PC, Pixel vẫn sao lưu bình thường.'));

  const cfOthersVi = selectDisconnectView('cloudflare', withOthers, vi);
  assert.equal(cfOthersVi.allowDeleteBackups, false);
  assert.ok(cfOthersVi.description.includes('PC, Pixel vẫn sao lưu bình thường.'));

  const gdOthersEn = selectDisconnectView('google', withOthers, en);
  assert.equal(gdOthersEn.allowDeleteBackups, false);
  assert.ok(gdOthersEn.description.includes('PC, Pixel will keep backing up as usual.'));

  const alone = makeDevices({ others: [], ahead: null });
  const gdAlone = selectDisconnectView('google', alone, vi);
  assert.equal(gdAlone.allowDeleteBackups, true);
  assert.equal(gdAlone.description, vi('console.gdDisconnectBody'));

  const cfAlone = selectDisconnectView('cloudflare', alone, vi);
  assert.equal(cfAlone.allowDeleteBackups, false);
  assert.equal(cfAlone.description, vi('console.cfDisconnectBody'));

  // 409 other_devices error code resolves cleanly in both locales.
  const payload = { error: { code: 'other_devices', message: 'Other devices still use this storage' } };
  assert.equal(viFail.body(payload, 'fallback'), vi('errors.other_devices'));
  assert.equal(enFail.body(payload, 'fallback'), en('errors.other_devices'));
});

test('latestProfileChats reads the newest backup with contents for the active profile', () => {
  const makeBackup = (id: string, profileId: string, createdAt: string, contents?: BackupContents): BackupManifest => ({
    schemaVersion: 1,
    id,
    name: `${id}.zip`,
    createdAt,
    profileId,
    profileName: 'Main',
    layout: 'data',
    sizeBytes: 1000,
    checksumSha256: 'abc',
    fileCount: 10,
    source: 'created',
    ...(contents ? { contents } : {}),
  });

  const list = [
    makeBackup('b1', 'p1', '2026-12-29T10:00:00.000Z', makeContents({ chats: 10 })),
    makeBackup('b2', 'p1', '2026-12-30T10:00:00.000Z', makeContents({ chats: 25 })),
    makeBackup('b3', 'p1', '2026-12-30T11:00:00.000Z'), // no contents
    makeBackup('b4', 'p2', '2026-12-30T12:00:00.000Z', makeContents({ chats: 99 })),
  ];
  assert.equal(latestProfileChats(list, 'p1'), 25);
  assert.equal(latestProfileChats(list, 'p2'), 99);
  assert.equal(latestProfileChats(list, 'p3'), null);
  assert.equal(latestProfileChats(list, null), null);
});

test('restorePreviewLimits enforces saver-mode capacity and trim state', () => {
  const preview = makePreview({
    capacity: {
      replace: {
        availableBytes: 100,
        neededBytes: 150,
        trimmedNeededBytes: 80,
        junkBytes: 70,
        junkFiles: 12,
        fits: false,
        fitsTrimmed: true,
      },
      merge: {
        availableBytes: 100,
        neededBytes: 200,
        trimmedNeededBytes: 120,
        junkBytes: 80,
        junkFiles: 12,
        fits: false,
        fitsTrimmed: false,
      },
    },
  });

  const replaceUntrimmed = restorePreviewLimits(preview, 'replace', false);
  assert.equal(replaceUntrimmed.blockedBySize, true);
  assert.equal(replaceUntrimmed.junkNeeded, true);
  assert.equal(replaceUntrimmed.junkOffered, true);

  const replaceTrimmed = restorePreviewLimits(preview, 'replace', true);
  assert.equal(replaceTrimmed.blockedBySize, false);
  assert.deepEqual(replaceTrimmed.trimmed, { files: 12, bytes: 70 });

  const mergeTooLarge = restorePreviewLimits(preview, 'merge', true);
  assert.equal(mergeTooLarge.blockedBySize, true);
  assert.equal(mergeTooLarge.junkOffered, false);
});

test('AheadDeviceCard and OtherDevicesSection render expected text and button states', () => {
  assert.equal(
    renderToStaticMarkup(createElement(AheadDeviceCard, { view: null, onTake: () => undefined, onLater: () => undefined })),
    '',
  );

  const aheadView = selectAheadDeviceView(makeDevices(), { t: vi, locale: 'vi', hereChats: 42, jobRunning: false, restoreEverythingVisible: false, now: NOW });
  const cardHtml = renderToStaticMarkup(
    createElement(AheadDeviceCard, { view: aheadView, onTake: () => undefined, onLater: () => undefined }),
  );
  assert.ok(cardHtml.includes('Laptop có bản mới hơn'));
  assert.ok(cardHtml.includes('20 phút trước · thêm 3 chat'));
  assert.ok(cardHtml.includes('Lấy về'));
  assert.ok(cardHtml.includes('Để sau'));

  const emptyHtml = renderToStaticMarkup(
    createElement(OtherDevicesSection, { t: vi, locale: 'vi', devices: makeDevices({ others: [], ahead: null }), onTake: () => undefined }),
  );
  assert.ok(emptyHtml.includes('Máy khác của bạn'));
  assert.ok(emptyHtml.includes('Kết nối cùng tài khoản này trên máy khác thì máy đó hiện ở đây.'));

  const listHtml = renderToStaticMarkup(
    createElement(OtherDevicesSection, {
      t: vi,
      locale: 'vi',
      devices: makeDevices({
        others: [
          makeDevice({ id: 'd-same', label: 'Phone-A', relation: 'same' }),
          makeDevice({ id: 'd-older', label: 'PC-B', relation: 'older', contents: undefined }),
        ],
      }),
      onTake: () => undefined,
    }),
  );
  assert.ok(listHtml.includes('Phone-A'));
  assert.ok(listHtml.includes('Giống máy này'));
  assert.ok(listHtml.includes('PC-B'));
  assert.ok(listHtml.includes('Máy này mới hơn'));
  // Only the `same` device button is disabled; the `older` device button stays enabled.
  assert.equal(listHtml.match(/disabled=""/gu)?.length, 1);
});
