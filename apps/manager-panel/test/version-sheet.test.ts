import test from 'node:test';
import assert from 'node:assert/strict';
import type { Installation, VersionOption } from '../../../packages/contracts/src/index.js';
import { translator } from '../src/i18n.js';
import { MAX_INITIAL_VERSIONS, selectVersionChoices, previousVersion, selectVersionSheet } from '../src/app/version.js';

const vi = translator('vi');
const en = translator('en');

function option(selector: string, ref: string, channel: 'release' | 'staging' = 'release', tag: string | null = null): VersionOption {
  return { selector, label: selector, ref, channel, tag, publishedAt: null };
}

function installed(selector: string, resolvedRef: string): Installation {
  return {
    id: 'inst-1',
    selector,
    resolvedRef,
    channel: selector === 'staging' ? 'staging' : 'release',
    runtimePath: '/runtime',
    markerPath: '/runtime/.stm-installation.json',
    status: 'ready',
    progress: 100,
    step: 'Ready',
    error: null,
    createdAt: '2026-12-30T08:00:00.000Z',
    updatedAt: '2026-12-30T08:00:00.000Z',
    activatedAt: '2026-12-30T08:00:00.000Z',
  };
}

const catalogue: VersionOption[] = [
  option('latest', 'v1.14.0', 'release', '1.14.0'),
  option('release', 'release', 'release', null),
  option('staging', 'staging', 'staging', null),
  option('1.14.0', 'v1.14.0', 'release', '1.14.0'),
  option('1.13.4', 'v1.13.4', 'release', '1.13.4'),
  option('1.13.3', 'v1.13.3', 'release', '1.13.3'),
  option('1.13.2', 'v1.13.2', 'release', '1.13.2'),
  option('1.13.1', 'v1.13.1', 'release', '1.13.1'),
  option('1.12.14', 'v1.12.14', 'release', '1.12.14'),
];

test('selectVersionChoices deduplicates latest against its matching tag, caps initial list at 5, and pre-selects latest when behind', () => {
  const list = selectVersionChoices(catalogue, installed('1.13.4', 'v1.13.4'), vi);

  // `1.14.0` tag was merged with `latest`, leaving 8 unique options (6 releases + 2 branches).
  assert.equal(list.all.length, 8);
  assert.equal(list.initial.length, MAX_INITIAL_VERSIONS);
  assert.equal(list.hasMore, true);
  assert.deepEqual(list.initial.map((item) => item.label), ['1.14.0', '1.13.4', '1.13.3', '1.13.2', '1.13.1']);
  assert.equal(list.initial[0]?.note, 'Mới nhất');
  assert.equal(list.initial[1]?.note, 'Ổn định, đang dùng');
  assert.equal(list.initial[1]?.isCurrent, true);
  assert.equal(list.defaultSelector, 'latest');
});

test('selectVersionChoices keeps an older installed version inside the first 5 entries', () => {
  const list = selectVersionChoices(catalogue, installed('1.12.14', 'v1.12.14'), en);
  assert.equal(list.initial.length, MAX_INITIAL_VERSIONS);
  assert.equal(list.initial[0]?.label, '1.14.0');
  assert.equal(list.initial[1]?.label, '1.12.14');
  assert.equal(list.initial[1]?.isCurrent, true);
  assert.equal(list.initial[1]?.note, 'Stable, in use');
  assert.equal(list.hasMore, true);
});

test('selectVersionChoices defaults to the current version when already on latest', () => {
  const list = selectVersionChoices(catalogue, installed('latest', 'v1.14.0'), vi);
  assert.equal(list.initial[0]?.isCurrent, true);
  assert.equal(list.initial[0]?.note, 'Mới nhất, đang dùng');
  assert.equal(list.defaultSelector, 'latest');
});

test('selectVersionChoices includes an unlisted installed version so the reader always sees what is running', () => {
  const list = selectVersionChoices(catalogue.slice(0, 5), installed('1.10.0', 'v1.10.0'), vi);
  const current = list.initial.find((item) => item.isCurrent);
  assert.ok(current);
  assert.equal(current?.label, '1.10.0');
  assert.equal(current?.note, 'Ổn định, đang dùng');
});

test('Staging is offered only to who asks for it, and the way back is always there', () => {
  const list = selectVersionChoices(catalogue, installed('1.13.4', 'v1.13.4'), vi);
  const release = selectVersionSheet(list, 'release');
  assert.equal(release.featured?.label, '1.14.0');
  assert.equal(release.others.some((item) => item.branch === 'staging'), false);
  const staging = selectVersionSheet(list, 'staging');
  assert.equal(staging.featured?.branch, 'staging');
  assert.ok(staging.others.some((item) => item.isLatest));
  // Whatever is in use is listed even where its channel is not.
  const onStaging = selectVersionSheet(selectVersionChoices(catalogue, installed('staging', 'staging'), vi), 'release');
  assert.equal(onStaging.current?.branch, 'staging');
  assert.ok(onStaging.others.some((item) => item.isCurrent));
});

test('going back names the version used last, not one that failed or the same one again', () => {
  const at = (id: string, resolvedRef: string, activatedAt: string | null, status: Installation['status'] = 'ready'): Installation => ({ ...installed('latest', resolvedRef), id, activatedAt, status });
  const all = [at('now', '1.20.2', '2026-12-30T13:00:00Z'), at('old', '1.18.0', '2026-12-01T00:00:00Z'), at('before', '1.19.0', '2026-12-29T00:00:00Z'), at('bad', '1.20.3', '2026-12-30T12:00:00Z', 'failed'), at('same', '1.20.2', '2026-12-30T11:00:00Z')];
  assert.equal(previousVersion(all, 'now'), '1.19.0');
  assert.equal(previousVersion([all[0]!], 'now'), null);
  assert.equal(previousVersion([{ ...all[0]!, replacedRef: '1.20.1' }, ...all.slice(1)], 'now'), '1.20.1', 'what the manager wrote down comes first');
});
