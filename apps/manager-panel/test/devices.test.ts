import test from 'node:test';
import assert from 'node:assert/strict';
import type { BackupContents, BackupManifest, OtherDevice, RestorePreview } from '../../../packages/contracts/src/index.js';
import { isVersionNewer, latestProfileChats, restorePreviewLimits } from '../src/devices.js';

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

function makePreview(overrides: Partial<RestorePreview> = {}): RestorePreview {
  return {
    layout: 'data',
    fileCount: 320,
    totalBytes: 18_500_000,
    files: [],
    warnings: [],
    ...overrides,
  };
}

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
