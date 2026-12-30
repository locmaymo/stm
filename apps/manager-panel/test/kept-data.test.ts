import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { KeptData } from '../../../packages/contracts/src/index.js';
import { translator } from '../src/i18n.js';
import {
  KeptDataRow,
  formatKeptAt,
  parseKeptData,
  parseKeptResponse,
  restoreDoneNotice,
  selectKeptDataView,
} from '../src/kept-data.js';

const vi = translator('vi');
const en = translator('en');

function makeKept(overrides: Partial<KeptData> = {}): KeptData {
  return {
    profileId: 'default',
    keptAt: '2026-12-30T14:30:00.000Z',
    fileCount: 1250,
    sizeBytes: 24_500_000,
    undone: false,
    ...overrides,
  };
}

test('parseKeptData and parseKeptResponse accept valid payloads and treat errors or malformed shapes as null', () => {
  const valid = makeKept();
  assert.deepEqual(parseKeptData(valid), valid);
  assert.deepEqual(parseKeptResponse({ kept: valid }), valid);
  assert.deepEqual(parseKeptResponse({ kept: makeKept({ undone: true }) }), makeKept({ undone: true }));

  assert.equal(parseKeptResponse({ kept: null }), null);
  assert.equal(parseKeptResponse(null), null);
  assert.equal(parseKeptResponse('<html>502</html>'), null);
  assert.equal(parseKeptResponse({}), null);
  assert.equal(parseKeptData({ ...valid, profileId: '' }), null);
  assert.equal(parseKeptData({ ...valid, keptAt: '' }), null);
  assert.equal(parseKeptData({ ...valid, fileCount: -1 }), null);
  assert.equal(parseKeptData({ ...valid, sizeBytes: Number.NaN }), null);
  assert.equal(parseKeptData({ ...valid, undone: 'false' }), null);
});

test('selectKeptDataView picks undo copy before undo and use-again copy after undo, in both locales', () => {
  assert.equal(selectKeptDataView(null, { t: vi, locale: 'vi' }), null);

  const beforeVi = selectKeptDataView(makeKept({ undone: false }), {
    t: vi,
    locale: 'vi',
    formatTime: () => '30/12/2026 21:30',
  });
  assert.deepEqual(beforeVi, {
    title: 'Dữ liệu trước khi khôi phục',
    meta: '30/12/2026 21:30 · 24.5 MB · 1.250 tệp',
    hint: 'Giữ 7 ngày, tối đa một bản. Chat viết sau lúc khôi phục sẽ được cất vào đây khi bạn hoàn tác, không mất.',
    actionLabel: 'Hoàn tác',
    deleteLabel: 'Xoá',
  });

  const beforeEn = selectKeptDataView(makeKept({ undone: false }), {
    t: en,
    locale: 'en',
    formatTime: () => '30/12/2026, 21:30',
  });
  assert.deepEqual(beforeEn, {
    title: 'Your data from before the restore',
    meta: '30/12/2026, 21:30 · 24.5 MB · 1,250 files',
    hint: en('console.keptHint'),
    actionLabel: 'Undo',
    deleteLabel: 'Delete',
  });

  const afterVi = selectKeptDataView(makeKept({ undone: true }), {
    t: vi,
    locale: 'vi',
    formatTime: () => '30/12/2026 21:35',
  });
  assert.equal(afterVi?.title, 'Dữ liệu vừa gỡ ra');
  assert.equal(afterVi?.actionLabel, 'Dùng lại');
  assert.equal(afterVi?.deleteLabel, 'Xoá');

  const afterEn = selectKeptDataView(makeKept({ undone: true }), {
    t: en,
    locale: 'en',
    formatTime: () => '30/12/2026, 21:35',
  });
  assert.equal(afterEn?.title, 'The data you took back out');
  assert.equal(afterEn?.actionLabel, 'Use it again');
  assert.equal(afterEn?.deleteLabel, 'Delete');
});

test('formatKeptAt formats valid timestamps and preserves unparseable strings', () => {
  const formatted = formatKeptAt('2026-12-30T14:30:00.000Z', 'en');
  assert.ok(formatted.length > 0);
  assert.ok(!formatted.endsWith('Z'));
  assert.equal(formatKeptAt('not-a-date', 'vi'), 'not-a-date');
});

test('restoreDoneNotice includes the undo message and button only when kept data exists', () => {
  assert.deepEqual(restoreDoneNotice(vi, null), {
    title: 'Đã khôi phục.',
    actionLabel: null,
  });
  assert.deepEqual(restoreDoneNotice(en, null), {
    title: 'Restored.',
    actionLabel: null,
  });
  assert.deepEqual(restoreDoneNotice(vi, makeKept()), {
    title: 'Đã khôi phục. Đổi ý thì bấm Hoàn tác.',
    actionLabel: 'Hoàn tác',
  });
  assert.deepEqual(restoreDoneNotice(en, makeKept()), {
    title: 'Restored. Changed your mind? Press Undo.',
    actionLabel: 'Undo',
  });
});

test('KeptDataRow renders nothing for null, renders both actions, and disables them when busy', () => {
  assert.equal(
    renderToStaticMarkup(createElement(KeptDataRow, { view: null, onUndo: () => undefined, onDelete: () => undefined })),
    '',
  );

  const view = selectKeptDataView(makeKept({ undone: false }), {
    t: vi,
    locale: 'vi',
    formatTime: () => '30/12/2026 21:30',
  });
  const html = renderToStaticMarkup(
    createElement(KeptDataRow, { view, onUndo: () => undefined, onDelete: () => undefined }),
  );
  assert.ok(html.includes('Dữ liệu trước khi khôi phục'));
  assert.ok(html.includes('30/12/2026 21:30 · 24.5 MB · 1.250 tệp'));
  assert.ok(html.includes('Giữ 7 ngày, tối đa một bản.'));
  assert.ok(html.includes('Hoàn tác'));
  assert.ok(html.includes('Xoá'));
  assert.equal(html.match(/<button\b/gu)?.length, 2);
  assert.ok(!html.includes('disabled=""'));

  const undoneView = selectKeptDataView(makeKept({ undone: true }), {
    t: en,
    locale: 'en',
    formatTime: () => '30/12/2026, 21:35',
  });
  const disabledHtml = renderToStaticMarkup(
    createElement(KeptDataRow, { view: undoneView, disabled: true, onUndo: () => undefined, onDelete: () => undefined }),
  );
  assert.ok(disabledHtml.includes('The data you took back out'));
  assert.ok(disabledHtml.includes('Use it again'));
  assert.equal(disabledHtml.match(/disabled=""/gu)?.length, 2);
});
