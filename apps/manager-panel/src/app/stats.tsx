/**
 * Usage statistics from `/api/v1/metrics?days=N`: 7/30/90-day range, four key
 * numbers, interactive UTC daily bar chart, model and provider breakdowns, and
 * a one-tap sheet with every detailed token, latency, error, and app-usage stat.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { MetricsBucket, MetricsSnapshot } from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { usePoll } from '../use-poll.js';
import { Logo } from './brands.js';
import { Button, Hint, Notice, Sheet } from './kit.js';
import { Refusal, useManager } from './manager.js';
import { Badge, Choice, Group, Line, Meter, Page } from './parts.js';
import {
  brandForMetric, buildChartBars, chartScale, defaultActiveBarId,
  formatAxisValue, formatCompact, formatCompactInline, formatCount,
  formatLatency, formatRate, formatUsageDuration, isMetricsEmpty,
  type ChartMeasure, type StatsDays,
} from './stats-model.js';

const POLL_MS = 30_000;
const INITIAL_ROWS = 8;

const RANGE_IDS = ['7', '30', '90'] as const;
type RangeId = (typeof RANGE_IDS)[number];

function requestsText(count: number, locale: LocaleCode, t: Translate): string {
  return count === 1
    ? t('statsview.requestsShortOne')
    : t('statsview.requestsShort', { count: formatCount(count, locale) });
}

function errorsText(count: number, locale: LocaleCode, t: Translate): string {
  return count === 1
    ? t('statsview.errorsCountOne')
    : t('statsview.errorsCount', { count: formatCount(count, locale) });
}

function startsText(count: number, locale: LocaleCode, t: Translate): string {
  return count === 1
    ? t('statsview.startsCountOne')
    : t('statsview.startsCount', { count: formatCount(count, locale) });
}

function StatsSkeleton() {
  return <div className="stack" aria-busy="true">
    <div className="stat-kpis">
      {[0, 1, 2, 3].map((item) => (
        <div key={item} className="card stat-kpi">
          <span className="stat-skel stat-skel-num" />
          <span className="stat-skel stat-skel-label" />
        </div>
      ))}
    </div>
    <div className="card card-pad">
      <span className="stat-skel stat-skel-head" />
      <span className="stat-skel stat-skel-chart" />
    </div>
  </div>;
}

function BreakdownGroup({ title, kind, rows, locale, t }: {
  title: string;
  kind: 'model' | 'provider';
  rows: readonly MetricsBucket[];
  locale: LocaleCode;
  t: Translate;
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(false); }, [rows]);

  const visible = expanded ? rows : rows.slice(0, INITIAL_ROWS);
  const hiddenCount = rows.length - visible.length;
  const maxWeight = Math.max(1, ...rows.map((item) => (item.totalTokens > 0 ? item.totalTokens : item.requests)));

  return <Group title={title}>
    {rows.length === 0 ? (
      <p className="sm mu center stat-empty-rows">{t('statsview.noRows')}</p>
    ) : <>
      {visible.map((item) => {
        const brand = brandForMetric(item.key, kind);
        const weight = item.totalTokens > 0 ? item.totalTokens : item.requests;
        const showSource = Boolean(item.completionSource && item.completionSource.toLowerCase() !== item.key.toLowerCase());
        return <div key={item.key} className="stat-row">
          <div className="stat-row-top">
            <span className="stat-row-title">
              <span className={brand ? 'stat-row-name brand-name' : 'stat-row-name'}>
                {brand ? <Logo id={brand} size={18} /> : null}
                <span>{item.key}</span>
              </span>
              {showSource ? <span className="stat-row-sub sm mu">{item.completionSource}</span> : null}
            </span>
            <span className="stat-row-meta nums">
              {requestsText(item.requests, locale, t)} · {t('statsview.tokensShort', { value: formatCompactInline(item.totalTokens, locale, t) })}
            </span>
          </div>
          <Meter percent={(weight / maxWeight) * 100} />
        </div>;
      })}
      {hiddenCount > 0 ? (
        <div className="stat-more">
          <Button size="small" tone="text" onClick={() => setExpanded(true)}>
            {t('statsview.showMore', { count: formatCount(hiddenCount, locale) })}
          </Button>
        </div>
      ) : null}
    </>}
  </Group>;
}

function DetailLine({ label, value, hint, t }: { label: string; value: string; hint?: string; t: Translate }) {
  return <div className="stat-detail-row">
    <span className="stat-detail-label">
      <span>{label}</span>
      {hint ? <Hint text={hint} t={t} /> : null}
    </span>
    <span className="stat-detail-val nums">{value}</span>
  </div>;
}

function DetailsSheet({ snapshot, locale, t, onClose }: {
  snapshot: MetricsSnapshot;
  locale: LocaleCode;
  t: Translate;
  onClose: () => void;
}) {
  const { totals, appUsage } = snapshot;
  const cached = (value: number): string => (totals.cacheObservedRequests === 0 ? '-' : formatCount(value, locale));

  return <Sheet t={t} title={t('statsview.detailsTitle')} onClose={onClose}>
    <div className="stack">
      <section className="stack-s">
        <h2>{t('statsview.sectionTokens')}</h2>
        <div className="stat-detail-list">
          <DetailLine label={t('statsview.tokens')} value={formatCount(totals.totalTokens, locale)} t={t} />
          <DetailLine label={t('statsview.inputTokens')} value={formatCount(totals.inputTokens, locale)} t={t} />
          <DetailLine label={t('statsview.outputTokens')} value={formatCount(totals.outputTokens, locale)} t={t} />
          <DetailLine label={t('statsview.cacheRead')} value={cached(totals.cacheReadTokens)} t={t} />
          <DetailLine label={t('statsview.cacheWrite')} value={cached(totals.cacheWriteTokens)} t={t} />
          <DetailLine label={t('statsview.reasoningTokens')} value={formatCount(totals.reasoningTokens, locale)} t={t} />
          <DetailLine label={t('statsview.cacheHit')} value={formatRate(totals.cacheHitRate, locale)} t={t} />
          <DetailLine label={t('statsview.cacheRequests')} value={formatCount(totals.cacheObservedRequests, locale)} t={t} />
        </div>
      </section>

      <section className="stack-s">
        <h2>{t('statsview.sectionSpeed')}</h2>
        <div className="stat-detail-list">
          <DetailLine label={t('statsview.requests')} value={formatCount(totals.requests, locale)} t={t} />
          <DetailLine label={t('statsview.streaming')} value={formatCount(totals.streamRequests, locale)} t={t} />
          <DetailLine label={t('statsview.errors')} value={formatCount(totals.errors, locale)} t={t} />
          <DetailLine label={t('statsview.errorRate')} value={totals.requests > 0 ? formatRate(totals.errorRate, locale) : '-'} t={t} />
          <DetailLine label={t('statsview.avgLatency')} value={formatLatency(totals.averageLatencyMs, totals.requests, locale, t)} t={t} />
        </div>
      </section>

      {appUsage ? (
        <section className="stack-s">
          <h2>{t('statsview.sectionApp')}</h2>
          <div className="stat-detail-list">
            <DetailLine label={t('statsview.stActive')} value={formatUsageDuration(appUsage.totals.sillyTavernSeconds, locale, t)} t={t} />
            <DetailLine label={t('statsview.managerRunning')} value={formatUsageDuration(appUsage.totals.managerSeconds, locale, t)} t={t} />
            <DetailLine
              label={t('statsview.consoleOpen')}
              value={formatUsageDuration(appUsage.totals.consoleSeconds, locale, t)}
              hint={t('statsview.consoleOpenHint')}
              t={t}
            />
            <DetailLine label={t('statsview.starts')} value={startsText(appUsage.totals.starts, locale, t)} t={t} />
          </div>
        </section>
      ) : null}
    </div>
  </Sheet>;
}

export function StatsScreen() {
  const { t, preferences, call } = useManager();
  const locale = preferences.locale;
  const [days, setDays] = useState<StatsDays>(30);
  const [measure, setMeasure] = useState<ChartMeasure>('requests');
  const [picked, setPicked] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<MetricsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);
  const loadedDays = useRef<StatsDays>(days);

  const load = useCallback(async (targetDays: StatsDays) => {
    const id = ++requestId.current;
    setRefreshing(true);
    try {
      const next = await call<MetricsSnapshot>('GET', `/api/v1/metrics?days=${targetDays}`);
      if (id !== requestId.current) return;
      setSnapshot(next);
      setError(null);
    } catch (caught: unknown) {
      if (id !== requestId.current) return;
      setError(caught instanceof Refusal ? caught.message : t('statsview.loadFailed'));
    } finally {
      if (id === requestId.current) setRefreshing(false);
    }
  }, [call, t]);

  useEffect(() => {
    if (loadedDays.current === days) return;
    loadedDays.current = days;
    setSnapshot(null);
    setError(null);
    setPicked(null);
    void load(days);
  }, [days, load]);

  usePoll(() => load(days), { intervalMs: POLL_MS });

  const rangeOptions = useMemo(() => RANGE_IDS.map((id) => ({
    id,
    label: t('statsview.days', { count: id }),
  })), [t]);

  const measureOptions = useMemo(() => [
    { id: 'requests' as const, label: t('statsview.chartRequests') },
    { id: 'totalTokens' as const, label: t('statsview.chartTokens') },
  ], [t]);

  const bars = useMemo(
    () => (snapshot ? buildChartBars(snapshot.daily, snapshot.range.to, days, locale) : []),
    [days, locale, snapshot],
  );
  const values = useMemo(() => bars.map((bar) => bar[measure]), [bars, measure]);
  const scale = useMemo(() => chartScale(values), [values]);
  const fallbackId = useMemo(() => defaultActiveBarId(bars, measure), [bars, measure]);
  const activeBar = bars.find((bar) => bar.id === picked) ?? bars.find((bar) => bar.id === fallbackId) ?? null;

  const switchRange = (id: RangeId): void => {
    const next = Number(id) as StatsDays;
    if (next !== days) setDays(next);
  };

  const empty = snapshot !== null && isMetricsEmpty(snapshot);
  const tokenKpi = snapshot ? formatCompact(snapshot.totals.totalTokens, locale, t) : null;
  const stSeconds = snapshot?.appUsage?.totals.sillyTavernSeconds ?? 0;
  const managerSeconds = snapshot?.appUsage?.totals.managerSeconds ?? 0;

  return <Page
    title={t('statsview.title')}
    end={<button
      type="button"
      className="btn-icon"
      aria-label={t('statsview.refresh')}
      disabled={refreshing}
      onClick={() => { void load(days); }}
    ><RefreshCw size={18} aria-hidden="true" /></button>}
  >
    <Choice label={t('statsview.rangeLabel')} value={String(days) as RangeId} options={rangeOptions} onPick={switchRange} />

    {!snapshot ? (
      error ? (
        <section className="card stat-empty">
          <Badge icon={BarChart3} tint="red" />
          <p className="tone-bad">{error}</p>
          <Button size="small" onClick={() => { void load(days); }}>{t('statsview.retry')}</Button>
        </section>
      ) : (
        <StatsSkeleton />
      )
    ) : <>
      {error ? <Notice tone="bad" title={error} /> : null}

      {empty ? <>
        <section className="card stat-empty">
          <Badge icon={BarChart3} />
          <p><b>{t('statsview.emptyTitle')}</b></p>
          <p className="sm mu">{t('statsview.emptyBody')}</p>
        </section>
        {snapshot.appUsage && (managerSeconds > 0 || stSeconds > 0) ? (
          <Group>
            <Line
              icon={SlidersHorizontal}
              title={t('statsview.details')}
              note={t('statsview.detailsSummaryUsage', { time: formatUsageDuration(managerSeconds, locale, t) })}
              onPress={() => setDetailsOpen(true)}
            />
          </Group>
        ) : null}
      </> : <>
        <div className="stat-kpis" aria-label={t('statsview.title')}>
          <div className="card stat-kpi">
            <span className="stat-num nums">{formatCount(snapshot.totals.requests, locale)}</span>
            <span className="stat-label">{t('statsview.requests')}</span>
          </div>
          <div className="card stat-kpi">
            <span className="stat-num nums">
              {tokenKpi?.num}
              {tokenKpi?.unit ? <span className="stat-unit">{tokenKpi.unit}</span> : null}
            </span>
            <span className="stat-label">{t('statsview.tokens')}</span>
          </div>
          <div className="card stat-kpi">
            <span className="stat-num nums">{formatRate(snapshot.totals.cacheHitRate, locale)}</span>
            <span className="stat-label">{t('statsview.cacheHit')}</span>
          </div>
          <div className="card stat-kpi">
            <span className="stat-num nums">{formatUsageDuration(stSeconds, locale, t)}</span>
            <span className="stat-label">{t('statsview.stActive')}</span>
          </div>
        </div>

        <Group>
          <Line
            icon={SlidersHorizontal}
            title={t('statsview.details')}
            note={t('statsview.detailsSummary', {
              latency: formatLatency(snapshot.totals.averageLatencyMs, snapshot.totals.requests, locale, t),
              errors: errorsText(snapshot.totals.errors, locale, t),
            })}
            onPress={() => setDetailsOpen(true)}
          />
        </Group>

        <section className="card card-pad" aria-label={t('statsview.chartTitle')}>
          <div className="chart-head">
            <h2>{t('statsview.chartTitle')}</h2>
            <Choice
              small
              label={t('statsview.chartMeasure')}
              value={measure}
              options={measureOptions}
              onPick={setMeasure}
            />
          </div>
          {activeBar ? (
            <div className="chart-readout nums" aria-live="polite">
              {t('statsview.chartReadout', {
                when: activeBar.full,
                requests: requestsText(activeBar.requests, locale, t),
                tokens: t('statsview.tokensShort', { value: formatCompactInline(activeBar.totalTokens, locale, t) }),
              })}
            </div>
          ) : null}

          <div className="chart-wrap">
            <div className="chart-yaxis nums" aria-hidden="true">
              <span>{formatAxisValue(scale.top, locale)}</span>
              <span>{formatAxisValue(scale.mid, locale)}</span>
              <span>0</span>
            </div>
            <div className="chart-plot">
              <div
                className="chart-bars"
                data-dense={bars.length > 14 || undefined}
                style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}
              >
                <span className="chart-gridline" style={{ top: '6px' }} aria-hidden="true" />
                <span className="chart-gridline" style={{ top: '50%' }} aria-hidden="true" />
                {bars.map((bar) => {
                  const val = bar[measure];
                  const pct = val === 0 ? 0 : Math.max(6, Math.round((val / scale.top) * 100));
                  const isActive = activeBar?.id === bar.id;
                  const label = t('statsview.chartReadout', {
                    when: bar.full,
                    requests: requestsText(bar.requests, locale, t),
                    tokens: t('statsview.tokensShort', { value: formatCompactInline(bar.totalTokens, locale, t) }),
                  });
                  return <button
                    key={bar.id}
                    type="button"
                    className="chart-col"
                    aria-pressed={isActive}
                    aria-label={label}
                    onMouseEnter={() => setPicked(bar.id)}
                    onFocus={() => setPicked(bar.id)}
                    onClick={() => setPicked(bar.id)}
                  >
                    <span
                      className="chart-bar"
                      data-empty={val === 0 || undefined}
                      style={{ height: `${pct}%` }}
                    />
                  </button>;
                })}
              </div>
              <div
                className="chart-xlabels nums"
                style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}
                aria-hidden="true"
              >
                {bars.map((bar) => (
                  <span key={bar.id} className="chart-xlabel" data-active={activeBar?.id === bar.id || undefined}>
                    {bar.axis}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        <div className="even">
          <BreakdownGroup title={t('statsview.byModel')} kind="model" rows={snapshot.models} locale={locale} t={t} />
          <BreakdownGroup title={t('statsview.byProvider')} kind="provider" rows={snapshot.providers} locale={locale} t={t} />
        </div>
      </>}

      {detailsOpen ? <DetailsSheet snapshot={snapshot} locale={locale} t={t} onClose={() => setDetailsOpen(false)} /> : null}
    </>}
  </Page>;
}
