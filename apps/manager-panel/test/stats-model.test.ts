import test from 'node:test';
import assert from 'node:assert/strict';
import type { MetricsBucket, MetricsSnapshot } from '../../../packages/contracts/src/index.js';
import { translator } from '../src/i18n.js';
import {
  brandForMetric, buildChartBars, chartScale, defaultActiveBarId,
  formatAxisValue, formatCompact, formatCompactInline, formatLatency,
  formatRate, formatUsageDuration, isMetricsEmpty,
} from '../src/app/stats-model.js';

function makeBucket(key: string, requests: number, totalTokens: number): MetricsBucket {
  return {
    key,
    requests,
    inputTokens: Math.round(totalTokens * 0.7),
    outputTokens: Math.round(totalTokens * 0.3),
    totalTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    cacheEligibleInputTokens: 0,
    cacheObservedRequests: 0,
    cacheHitRate: null,
    streamRequests: requests,
    errors: 0,
    errorRate: 0,
    averageLatencyMs: 2500,
  };
}

function emptySnapshot(): MetricsSnapshot {
  return {
    generatedAt: '2026-12-31T12:00:00.000Z',
    range: { from: '2026-12-01T12:00:00.000Z', to: '2026-12-31T12:00:00.000Z' },
    totals: {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      cacheEligibleInputTokens: 0,
      cacheObservedRequests: 0,
      cacheHitRate: null,
      streamRequests: 0,
      errors: 0,
      errorRate: 0,
      averageLatencyMs: 0,
    },
    daily: [],
    providers: [],
    models: [],
  };
}

test('brandForMetric recognises known AI makers and returns null for unknown hosts or models', () => {
  assert.equal(brandForMetric('claude-sonnet-4-20250514', 'model'), 'claude');
  assert.equal(brandForMetric('anthropic', 'provider'), 'claude');
  assert.equal(brandForMetric('api.anthropic.com', 'provider'), 'claude');
  assert.equal(brandForMetric('gemini-2.5-pro', 'model'), 'gemini');
  assert.equal(brandForMetric('google', 'provider'), 'google');
  assert.equal(brandForMetric('generativelanguage.googleapis.com', 'provider'), 'google');
  assert.equal(brandForMetric('deepseek-chat', 'model'), 'deepseek');
  assert.equal(brandForMetric('api.deepseek.com', 'provider'), 'deepseek');
  assert.equal(brandForMetric('gpt-4o', 'model'), 'openai');
  assert.equal(brandForMetric('o3-mini', 'model'), 'openai');
  assert.equal(brandForMetric('openai', 'provider'), 'openai');
  assert.equal(brandForMetric('models.github.ai', 'provider'), 'github');
  assert.equal(brandForMetric('proxy.workers.dev', 'provider'), 'cloudflare');

  assert.equal(brandForMetric('openrouter.ai', 'provider'), null);
  assert.equal(brandForMetric('mistral-large', 'model'), null);
  assert.equal(brandForMetric('meta-llama/llama-3.3-70b', 'model'), null);
  assert.equal(brandForMetric('127.0.0.1:5000', 'provider'), null);
  assert.equal(brandForMetric('unknown', 'model'), null);
  assert.equal(brandForMetric('', 'provider'), null);
});

test('buildChartBars builds exact UTC windows for 7, 30, and 90 days', () => {
  const daily = [
    makeBucket('2026-12-25', 10, 5000),
    makeBucket('2026-12-31', 24, 18000),
  ];

  const week = buildChartBars(daily, '2026-12-31T23:50:00.000Z', 7, 'en');
  assert.equal(week.length, 7);
  assert.equal(week[0]?.id, '2026-12-25');
  assert.equal(week[0]?.axis, '25/12');
  assert.equal(week[0]?.requests, 10);
  assert.equal(week[1]?.requests, 0);
  assert.equal(week[6]?.id, '2026-12-31');
  assert.equal(week[6]?.requests, 24);

  const month = buildChartBars(daily, '2026-12-31T10:00:00.000Z', 30, 'vi');
  assert.equal(month.length, 30);
  assert.equal(month[0]?.id, '2026-12-02');
  assert.equal(month[0]?.axis, '02/12');
  assert.equal(month[1]?.axis, '');
  assert.equal(month[29]?.id, '2026-12-31');
  assert.equal(month[29]?.axis, '31/12');

  const quarter = buildChartBars(daily, '2026-12-31T10:00:00.000Z', 90, 'en');
  assert.equal(quarter.length, 30);
  assert.equal(quarter[0]?.id, '2026-10-03:2026-10-05');
  assert.equal(quarter[29]?.id, '2026-12-29:2026-12-31');
  assert.equal(quarter[29]?.requests, 24);
  assert.equal(quarter[29]?.totalTokens, 18000);
});

test('chartScale and defaultActiveBarId pick clean ceilings and latest active bar', () => {
  assert.deepEqual(chartScale([0, 0, 0]), { top: 4, mid: 2 });
  assert.deepEqual(chartScale([0, 3, 1]), { top: 3, mid: 1 });
  assert.deepEqual(chartScale([5, 32, 19]), { top: 40, mid: 20 });
  assert.deepEqual(chartScale([0, 186_000]), { top: 200_000, mid: 100_000 });

  const bars = buildChartBars([makeBucket('2026-12-28', 8, 4200)], '2026-12-31T00:00:00.000Z', 7, 'en');
  assert.equal(defaultActiveBarId(bars, 'requests'), '2026-12-28');
  assert.equal(defaultActiveBarId(bars, 'totalTokens'), '2026-12-28');

  const emptyBars = buildChartBars([], '2026-12-31T00:00:00.000Z', 7, 'en');
  assert.equal(defaultActiveBarId(emptyBars, 'requests'), '2026-12-31');
});

test('number, rate, latency, and duration formatters respect locale conventions', () => {
  const tVi = translator('vi');
  const tEn = translator('en');

  assert.deepEqual(formatCompact(420, 'vi', tVi), { num: '420', unit: '' });
  assert.deepEqual(formatCompact(1_350, 'vi', tVi), { num: '1,4', unit: 'nghìn' });
  assert.deepEqual(formatCompact(186_000, 'vi', tVi), { num: '186', unit: 'nghìn' });
  assert.deepEqual(formatCompact(1_320_000, 'vi', tVi), { num: '1,3', unit: 'triệu' });
  assert.equal(formatCompactInline(1_320_000, 'vi', tVi), '1,3 triệu');
  assert.equal(formatCompactInline(1_320_000, 'en', tEn), '1.3M');

  assert.equal(formatAxisValue(800, 'en'), '800');
  assert.equal(formatAxisValue(2_500, 'vi'), '2,5K');
  assert.equal(formatAxisValue(200_000, 'en'), '200K');
  assert.equal(formatAxisValue(1_500_000, 'en'), '1.5M');

  assert.equal(formatRate(null, 'vi'), '-');
  assert.equal(formatRate(0.642, 'vi'), '64,2%');
  assert.equal(formatRate(0.642, 'en'), '64.2%');

  assert.equal(formatLatency(2400, 0, 'vi', tVi), '-');
  assert.equal(formatLatency(420, 5, 'vi', tVi), '420 ms');
  assert.equal(formatLatency(3420, 5, 'vi', tVi), '3,4 giây');
  assert.equal(formatLatency(3420, 5, 'en', tEn), '3.4 s');

  assert.equal(formatUsageDuration(45, 'vi', tVi), '45 giây');
  assert.equal(formatUsageDuration(180, 'vi', tVi), '3 phút');
  assert.equal(formatUsageDuration(7_200, 'vi', tVi), '2,0 giờ');
  assert.equal(formatUsageDuration(3 * 86_400, 'en', tEn), '3.0 d');
});

test('isMetricsEmpty identifies snapshots with no recorded model usage', () => {
  const blank = emptySnapshot();
  assert.equal(isMetricsEmpty(blank), true);

  const populated: MetricsSnapshot = {
    ...blank,
    totals: { ...blank.totals, requests: 1 },
    daily: [makeBucket('2026-12-31', 1, 500)],
  };
  assert.equal(isMetricsEmpty(populated), false);
});
