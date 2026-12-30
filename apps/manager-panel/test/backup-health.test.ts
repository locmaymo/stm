import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BackupContents, BackupHealth } from '../../../packages/contracts/src/index.js';
import { failures, translator } from '../src/i18n.js';
import {
  BackupContentsLine,
  BackupHealthBanner,
  MAX_SHOWN_MISSING,
  formatBackupContents,
  formatBackupPlugins,
  isBackupHealth,
  latestBackupAt,
  missingFilesView,
  selectBackupHealthView,
  type BackupHealthHandlers,
} from '../src/backup-health.js';

const vi = translator('vi');
const en = translator('en');
const viFail = failures('vi');
const enFail = failures('en');

const noopHandlers: BackupHealthHandlers = {
  onReconnect: () => undefined,
  onOpenLogs: () => undefined,
  onChoose: () => undefined,
  onConnect: () => undefined,
  onView: () => undefined,
};

function makeContents(overrides: Partial<BackupContents> = {}): BackupContents {
  return {
    chats: 128,
    characters: 24,
    worlds: 3,
    backgrounds: 0,
    extensions: 12,
    users: 1,
    missing: { count: 0, names: [] },
    ...overrides,
  };
}

function makeHealth(overrides: Partial<BackupHealth> = {}): BackupHealth {
  return {
    local: { on: true, lastAt: '2026-12-30T12:00:00.000Z' },
    cloud: { on: false, lastAt: null },
    trouble: null,
    ...overrides,
  };
}

test('formatBackupContents summarizes counts, hides zeroes except chats and characters, and adds users above one', () => {
  assert.equal(
    formatBackupContents(vi, makeContents()),
    '128 chat · 24 nhân vật · 3 thế giới · 12 extension',
  );
  assert.equal(
    formatBackupContents(en, makeContents()),
    '128 chats · 24 characters · 3 worlds · 12 extensions',
  );
  assert.equal(
    formatBackupContents(vi, makeContents({ chats: 0, characters: 0, worlds: 0, backgrounds: 0, extensions: 0, users: 1 })),
    '0 chat · 0 nhân vật',
  );
  assert.equal(
    formatBackupContents(vi, makeContents({ backgrounds: 5, users: 2 })),
    '128 chat · 24 nhân vật · 3 thế giới · 5 ảnh nền · 12 extension · 2 người dùng',
  );
});

test('missingFilesView caps listed names at 20 and reports the overflow count', () => {
  assert.equal(missingFilesView(makeContents()), null);

  const small = missingFilesView(makeContents({ missing: { count: 3, names: ['a.png', 'b.jsonl', 'c.json'] } }));
  assert.deepEqual(small, { count: 3, names: ['a.png', 'b.jsonl', 'c.json'], overflow: 0 });

  const twentyFive = Array.from({ length: 25 }, (_, index) => `chats/file-${index}.jsonl`);
  const capped = missingFilesView(makeContents({ missing: { count: 25, names: twentyFive } }));
  assert.equal(capped?.count, 25);
  assert.equal(capped?.names.length, MAX_SHOWN_MISSING);
  assert.equal(capped?.overflow, 5);

  // Server may already truncate `names` to 20 while keeping the full `count`.
  const preTruncated = missingFilesView(makeContents({ missing: { count: 27, names: twentyFive.slice(0, 20) } }));
  assert.equal(preTruncated?.names.length, 20);
  assert.equal(preTruncated?.overflow, 7);
});

test('BackupContentsLine renders nothing without contents, summary when complete, and destructive button when missing', () => {
  assert.equal(renderToStaticMarkup(createElement(BackupContentsLine, { t: vi, contents: undefined })), '');

  const healthyHtml = renderToStaticMarkup(createElement(BackupContentsLine, { t: vi, contents: makeContents() }));
  assert.ok(healthyHtml.includes('128 chat · 24 nhân vật · 3 thế giới · 12 extension'));
  assert.ok(!healthyHtml.includes('text-destructive'));

  const missingHtml = renderToStaticMarkup(createElement(BackupContentsLine, {
    t: vi,
    contents: makeContents({ missing: { count: 3, names: ['chats/a.jsonl', 'characters/b.png', 'worlds/c.json'] } }),
  }));
  assert.ok(missingHtml.includes('Thiếu 3 tệp'));
  assert.ok(missingHtml.includes('text-destructive'));
  assert.ok(!missingHtml.includes('128 chat'));
});

test('formatBackupPlugins and BackupContentsLine show server plugins as muted text, capped at 3 names plus overflow', () => {
  assert.equal(formatBackupPlugins(vi, undefined), null);
  assert.equal(formatBackupPlugins(vi, []), null);
  assert.equal(formatBackupPlugins(vi, ['a', 'b']), 'Không gồm plugin máy chủ: a, b');
  assert.equal(formatBackupPlugins(en, ['a', 'b']), 'Server plugins not included: a, b');
  assert.equal(formatBackupPlugins(vi, ['a', 'b', 'c']), 'Không gồm plugin máy chủ: a, b, c');
  assert.equal(formatBackupPlugins(vi, ['a', 'b', 'c', 'd', 'e']), 'Không gồm plugin máy chủ: a, b, c +2');
  assert.equal(formatBackupPlugins(en, ['a', 'b', 'c', 'd', 'e']), 'Server plugins not included: a, b, c +2');

  const htmlVi = renderToStaticMarkup(createElement(BackupContentsLine, {
    t: vi,
    contents: makeContents({ plugins: ['alpha', 'beta', 'gamma', 'delta'] }),
  }));
  assert.ok(htmlVi.includes('128 chat · 24 nhân vật · 3 thế giới · 12 extension · Không gồm plugin máy chủ: alpha, beta, gamma +1'));
  assert.ok(htmlVi.includes('text-muted-foreground'));
  assert.ok(!htmlVi.includes('text-destructive'));

  const htmlEn = renderToStaticMarkup(createElement(BackupContentsLine, {
    t: en,
    contents: makeContents({ plugins: ['alpha', 'beta'] }),
  }));
  assert.ok(htmlEn.includes('Server plugins not included: alpha, beta'));
  assert.ok(!htmlEn.includes('text-destructive'));

  // Missing files still show the muted plugin note alongside the warning without coloring plugins red.
  const bothHtml = renderToStaticMarkup(createElement(BackupContentsLine, {
    t: vi,
    contents: makeContents({
      plugins: ['alpha'],
      missing: { count: 1, names: ['chats/a.jsonl'] },
    }),
  }));
  assert.ok(bothHtml.includes('Thiếu 1 tệp'));
  assert.ok(bothHtml.includes('Không gồm plugin máy chủ: alpha'));
  assert.ok(bothHtml.includes('text-muted-foreground'));
});

test('latestBackupAt picks the newer of local and cloud timestamps', () => {
  assert.equal(latestBackupAt(makeHealth({ local: { on: true, lastAt: null }, cloud: { on: false, lastAt: null } })), null);
  assert.equal(
    latestBackupAt(makeHealth({ local: { on: true, lastAt: '2026-12-30T11:00:00.000Z' }, cloud: { on: true, lastAt: '2026-12-30T11:55:00.000Z' } })),
    '2026-12-30T11:55:00.000Z',
  );
  assert.equal(
    latestBackupAt(makeHealth({ local: { on: true, lastAt: '2026-12-30T11:58:00.000Z' }, cloud: { on: true, lastAt: '2026-12-30T11:55:00.000Z' } })),
    '2026-12-30T11:58:00.000Z',
  );
  assert.equal(
    latestBackupAt(makeHealth({ local: { on: false, lastAt: 'not-a-date' }, cloud: { on: true, lastAt: '2026-12-30T11:55:00.000Z' } })),
    '2026-12-30T11:55:00.000Z',
  );
});

test('selectBackupHealthView returns null when healthy with no backups yet, and green line with relative time otherwise', () => {
  const now = Date.parse('2026-12-30T12:05:00.000Z');
  assert.equal(selectBackupHealthView(null, { t: vi, locale: 'vi', fail: viFail, now }), null);
  assert.equal(
    selectBackupHealthView(makeHealth({ local: { on: true, lastAt: null }, cloud: { on: true, lastAt: null } }), { t: vi, locale: 'vi', fail: viFail, now }),
    null,
  );

  const view = selectBackupHealthView(
    makeHealth({
      local: { on: true, lastAt: '2026-12-30T11:00:00.000Z' },
      cloud: { on: true, lastAt: '2026-12-30T12:00:00.000Z' },
    }),
    { t: vi, locale: 'vi', fail: viFail, now },
  );
  assert.deepEqual(view, {
    tone: 'success',
    message: 'Dữ liệu đã được sao lưu · 5 phút trước',
    action: null,
    actionLabel: null,
  });
});

test('selectBackupHealthView maps every trouble code to the right tone, sentence and single action', () => {
  const reconnect = selectBackupHealthView(
    makeHealth({ trouble: { code: 'reconnect_required', since: null, detail: null } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.deepEqual(reconnect, {
    tone: 'destructive',
    message: 'Tài khoản đám mây đã đăng xuất, sao lưu đang dừng.',
    action: 'reconnect',
    actionLabel: 'Kết nối lại',
  });

  const failingPlain = selectBackupHealthView(
    makeHealth({ trouble: { code: 'failing', since: null, detail: null } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.deepEqual(failingPlain, {
    tone: 'destructive',
    message: 'Sao lưu đang lỗi.',
    action: 'logs',
    actionLabel: 'Xem log',
  });

  const failingUntranslatable = selectBackupHealthView(
    makeHealth({ trouble: { code: 'failing', since: null, detail: 'EACCES: raw error' } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.equal(failingUntranslatable?.message, 'Sao lưu đang lỗi.');

  const failingTranslated = selectBackupHealthView(
    makeHealth({ trouble: { code: 'failing', since: null, detail: 'r2_storage_ceiling' } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.equal(failingTranslated?.tone, 'destructive');
  assert.equal(failingTranslated?.action, 'logs');
  assert.ok(failingTranslated?.message.startsWith('Sao lưu đang lỗi. '));
  assert.ok(failingTranslated?.message.includes(viFail.of('r2_storage_ceiling', null, '')));

  const failingTranslatedEn = selectBackupHealthView(
    makeHealth({ trouble: { code: 'failing', since: null, detail: 'r2_storage_ceiling' } }),
    { t: en, locale: 'en', fail: enFail },
  );
  assert.equal(failingTranslatedEn?.message, `Backups are failing. ${enFail.of('r2_storage_ceiling', null, '')}`);

  const waiting = selectBackupHealthView(
    makeHealth({ trouble: { code: 'waiting_for_answer', since: null, detail: null } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.deepEqual(waiting, {
    tone: 'attention',
    message: 'Đám mây đang giữ dữ liệu của máy khác. Bạn cần chọn.',
    action: 'choose',
    actionLabel: 'Chọn',
  });

  const nowhere = selectBackupHealthView(
    makeHealth({ trouble: { code: 'nowhere', since: null, detail: null } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.deepEqual(nowhere, {
    tone: 'attention',
    message: 'Dữ liệu chưa được sao lưu ở đâu cả.',
    action: 'connect',
    actionLabel: 'Kết nối Google Drive',
  });

  const incomplete = selectBackupHealthView(
    makeHealth({ trouble: { code: 'incomplete', since: null, detail: '3' } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.deepEqual(incomplete, {
    tone: 'attention',
    message: 'Bản sao lưu gần nhất thiếu 3 tệp.',
    action: 'view',
    actionLabel: 'Xem',
  });

  const incompleteNoCount = selectBackupHealthView(
    makeHealth({ trouble: { code: 'incomplete', since: null, detail: null } }),
    { t: vi, locale: 'vi', fail: viFail },
  );
  assert.equal(incompleteNoCount?.tone, 'attention');
  assert.equal(incompleteNoCount?.action, 'view');
  assert.equal(incompleteNoCount?.message, 'Bản sao lưu gần nhất bị thiếu tệp.');
});

test('isBackupHealth rejects malformed responses so 404 or fallback payloads render nothing', () => {
  assert.equal(isBackupHealth(makeHealth()), true);
  assert.equal(isBackupHealth(makeHealth({ trouble: { code: 'nowhere', since: null, detail: null } })), true);
  assert.equal(isBackupHealth(null), false);
  assert.equal(isBackupHealth('<html>404</html>'), false);
  assert.equal(isBackupHealth({ local: { on: true, lastAt: null } }), false);
  assert.equal(isBackupHealth({ local: { on: true, lastAt: null }, cloud: { on: false, lastAt: null }, trouble: { code: 'unknown', since: null, detail: null } }), false);
});

test('BackupHealthBanner renders aria-live polite, theme tones and exactly one button on trouble', () => {
  assert.equal(renderToStaticMarkup(createElement(BackupHealthBanner, { view: null, handlers: noopHandlers })), '');

  const okView = selectBackupHealthView(makeHealth(), { t: vi, locale: 'vi', fail: viFail, now: Date.parse('2026-12-30T12:05:00.000Z') });
  const okHtml = renderToStaticMarkup(createElement(BackupHealthBanner, { view: okView, handlers: noopHandlers }));
  assert.ok(okHtml.includes('aria-live="polite"'));
  assert.ok(okHtml.includes('--success'));
  assert.ok(!okHtml.includes('<button'));

  const redView = selectBackupHealthView(makeHealth({ trouble: { code: 'reconnect_required', since: null, detail: null } }), { t: vi, locale: 'vi', fail: viFail });
  const redHtml = renderToStaticMarkup(createElement(BackupHealthBanner, { view: redView, handlers: noopHandlers }));
  assert.ok(redHtml.includes('aria-live="polite"'));
  assert.ok(redHtml.includes('bg-destructive/10'));
  assert.equal(redHtml.match(/<button\b/gu)?.length, 1);
  assert.ok(redHtml.includes('Kết nối lại'));

  const amberView = selectBackupHealthView(makeHealth({ trouble: { code: 'nowhere', since: null, detail: null } }), { t: vi, locale: 'vi', fail: viFail });
  const amberHtml = renderToStaticMarkup(createElement(BackupHealthBanner, { view: amberView, handlers: noopHandlers }));
  assert.ok(amberHtml.includes('aria-live="polite"'));
  assert.ok(amberHtml.includes('--attention-background'));
  assert.equal(amberHtml.match(/<button\b/gu)?.length, 1);
  assert.ok(amberHtml.includes('Kết nối Google Drive'));
});
