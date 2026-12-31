/**
 * Machine health, storage breakdown, RAM saver mode, in-RAM character cache,
 * and chat backup retention.
 */
import { useCallback, useMemo, useState } from 'react';
import { Archive, Cpu, HardDrive, History, Leaf, MemoryStick, MessagesSquare } from 'lucide-react';
import type { SystemSnapshot } from '../../../../packages/contracts/src/index.js';
import { usePoll } from '../use-poll.js';
import { formatSize, localeTagFor } from './data-format.js';
import { Button, useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { Badge, Choice, Group, Line, Meter, Page, SwitchLine } from './parts.js';
import {
  appendMetricSample, chatBackupCountOptions, extractSeries, formatMemoryCacheLabel,
  memoryCacheOptions, sampleFromSnapshot, sparklinePath, sumArchiveBytes, type MetricSample,
} from './settings-machine-model.js';
import { saverReasonKey } from './settings-model.js';

const SYSTEM_POLL_MS = 5_000;
const MEASURING_POLL_MS = 2_500;

/** Lightweight SVG sparkline rendered only from real samples collected over time. */
function Sparkline({ points, tone }: { points: readonly number[]; tone: 'primary' | 'success' | 'amber' }) {
  const path = sparklinePath(points);
  if (!path) return null;
  return <svg className="set-spark" viewBox="0 0 180 42" preserveAspectRatio="none" aria-hidden="true">
    <line className="set-spark-base" x1="0" y1="40" x2="180" y2="40" />
    <path className="set-spark-line" data-tone={tone} d={path} />
  </svg>;
}

export function MachineScreen() {
  const { t, preferences, archives, call, refresh, held } = useManager();
  const { say } = useTalk();
  const saver = useResource('saver')?.saver ?? null;
  const config = useResource('config');
  const [saverBusy, actSaver] = useAct();
  const [configBusy, actConfig] = useAct();
  const [remeasuring, actRemeasure] = useAct();

  const [system, setSystem] = useState<SystemSnapshot | null>(() => held.system ?? null);
  const [history, setHistory] = useState<readonly MetricSample[]>(() => (
    held.system ? [sampleFromSnapshot(held.system)] : []
  ));
  const [saverPending, setSaverPending] = useState<boolean | null>(null);

  const pollSystem = useCallback(async () => {
    try {
      const snapshot = await call<SystemSnapshot>('GET', '/api/v1/system');
      setSystem(snapshot);
      setHistory((current) => appendMetricSample(current, snapshot));
    } catch {
      // Next tick retries; keep the last known reading.
    }
  }, [call]);

  usePoll(pollSystem, { intervalMs: system?.storage.measuring ? MEASURING_POLL_MS : SYSTEM_POLL_MS });

  const locale = preferences.locale;
  const nf = useMemo(() => new Intl.NumberFormat(localeTagFor(locale)), [locale]);
  const cpuSeries = useMemo(() => extractSeries(history, (sample) => sample.cpu), [history]);
  const ramSeries = useMemo(() => extractSeries(history, (sample) => sample.ramPercent), [history]);
  const diskSeries = useMemo(() => extractSeries(history, (sample) => sample.diskPercent), [history]);
  const localBackupsBytes = useMemo(() => sumArchiveBytes(archives), [archives]);

  const remeasure = () => {
    actRemeasure(async () => {
      const snapshot = await call<SystemSnapshot>('POST', '/api/v1/system/measure');
      setSystem(snapshot);
      setHistory((current) => appendMetricSample(current, snapshot));
    });
  };

  const toggleSaver = (next: boolean) => {
    setSaverPending(next);
    actSaver(async () => {
      try {
        await call('PUT', '/api/v1/saver', { enabled: next });
        refresh('saver');
        say(t(next ? 'machineview.saverOn' : 'machineview.saverOff'));
      } finally { setSaverPending(null); }
    });
  };

  const setMemoryCache = (capacity: string) => {
    actConfig(async () => {
      await call('PUT', '/api/v1/config', { settings: { memoryCacheCapacity: capacity } });
      refresh('config');
      say(t('machineview.configSaved'));
    });
  };

  const setChatBackupCount = (count: number) => {
    actConfig(async () => {
      await call('PUT', '/api/v1/config', { settings: { chatBackupCount: count } });
      refresh('config');
      say(t('machineview.configSaved'));
    });
  };

  const ramPercent = system && system.memory.totalBytes > 0
    ? Math.round((system.memory.usedBytes / system.memory.totalBytes) * 100)
    : null;
  const diskUsed = system && !system.storage.inMemory && system.storage.totalBytes !== null && system.storage.freeBytes !== null
    ? Math.max(0, system.storage.totalBytes - system.storage.freeBytes)
    : null;
  const diskPercent = diskUsed !== null && system?.storage.totalBytes
    ? Math.round((diskUsed / system.storage.totalBytes) * 100)
    : null;

  const saverReason = saver ? saverReasonKey(saver) : null;
  const saverHint = saverReason ? `${t('machineview.saverHint')} ${t(saverReason)}` : t('machineview.saverHint');
  const measuring = system?.storage.measuring === true;

  const formatMeasured = (bytes: number | null | undefined): string => {
    if (bytes !== null && bytes !== undefined) return formatSize(bytes, locale);
    return measuring ? t('machineview.measuring') : '—';
  };

  return <Page title={t('machineview.title')}>
    {system ? <div className="set-metrics">
      <section className="card set-metric" aria-label={t('machineview.cpu')}>
        <div className="set-metric-head">
          <Badge icon={Cpu} />
          <div className="grow"><b>{t('machineview.cpu')}</b></div>
        </div>
        <div className="set-metric-val">
          {system.cpu.usagePercent !== null ? `${Math.round(system.cpu.usagePercent)}%` : '—'}
        </div>
        {system.cpu.usagePercent !== null
          ? <Meter percent={system.cpu.usagePercent} {...(system.cpu.usagePercent >= 90 ? { tone: 'bad' as const } : {})} />
          : null}
        {cpuSeries.length >= 2 ? <Sparkline points={cpuSeries} tone="primary" /> : null}
      </section>

      <section className="card set-metric" aria-label={t('machineview.ram')}>
        <div className="set-metric-head">
          <Badge icon={MemoryStick} />
          <div className="grow"><b>{t('machineview.ram')}</b></div>
        </div>
        <div className="set-metric-val">
          {formatSize(system.memory.usedBytes, locale)} / {formatSize(system.memory.totalBytes, locale)}
        </div>
        {ramPercent !== null
          ? <Meter percent={ramPercent} {...(ramPercent >= 90 ? { tone: 'bad' as const } : {})} />
          : null}
        {ramSeries.length >= 2 ? <Sparkline points={ramSeries} tone="success" /> : null}
      </section>

      <section className="card set-metric" aria-label={t('machineview.disk')}>
        <div className="set-metric-head">
          <Badge icon={HardDrive} />
          <div className="grow"><b>{t('machineview.disk')}</b></div>
        </div>
        <div className="set-metric-val">
          {system.storage.inMemory
            ? t('machineview.inMemory')
            : diskUsed !== null && system.storage.totalBytes !== null
              ? `${formatSize(diskUsed, locale)} / ${formatSize(system.storage.totalBytes, locale)}`
              : '—'}
        </div>
        {diskPercent !== null
          ? <Meter percent={diskPercent} {...(diskPercent >= 90 ? { tone: 'bad' as const } : {})} />
          : null}
        {diskSeries.length >= 2 ? <Sparkline points={diskSeries} tone="amber" /> : null}
      </section>
    </div> : null}

    <div className="even">
    {system ? <Group
      title={t('machineview.storage')}
      end={<Button size="small" disabled={remeasuring || measuring} onClick={remeasure}>
        {measuring ? t('machineview.measuring') : t('machineview.remeasure')}
      </Button>}
    >
      <Line
        icon="stm"
        title={t('machineview.stmUsage')}
        value={formatMeasured(system.storage.managerBytes)}
      />
      <Line
        icon={MessagesSquare}
        title={t('machineview.userData')}
        {...(system.storage.dataFileCount !== null
          ? { note: t('machineview.filesCount', { count: nf.format(system.storage.dataFileCount) }) }
          : {})}
        value={formatMeasured(system.storage.dataBytes)}
      />
      {archives.length > 0 ? <Line
        icon={Archive}
        title={t('machineview.localBackups')}
        value={formatSize(localBackupsBytes, locale)}
      /> : null}
    </Group> : null}

    {saver || config ? <Group title={t('machineview.optimize')}>
      {saver ? <SwitchLine
        icon={Leaf}
        title={t('machineview.saver')}
        hint={saverHint}
        on={saverPending ?? saver.enabled}
        disabled={saverBusy || saver.source === 'environment'}
        onChange={toggleSaver}
      /> : null}
      {config ? <div>
        <Line
          icon={MemoryStick}
          title={t('machineview.memoryCache')}
          hint={t('machineview.memoryCacheHint')}
          value={formatMemoryCacheLabel(config.settings.memoryCacheCapacity, t('machineview.cacheOff'))}
        />
        <div className="set-sub set-choice-fit">
          <Choice<string>
            small
            label={t('machineview.memoryCache')}
            value={config.settings.memoryCacheCapacity}
            disabled={configBusy}
            options={memoryCacheOptions(config.settings.memoryCacheCapacity).map((value) => ({
              id: value,
              label: formatMemoryCacheLabel(value, t('machineview.cacheOff')),
            }))}
            onPick={setMemoryCache}
          />
        </div>
      </div> : null}
      {config ? <div>
        <Line
          icon={History}
          title={t('machineview.chatBackupCount')}
          hint={t('machineview.chatBackupCountHint')}
          {...(!config.settings.chatBackups ? { note: t('machineview.chatBackupsOffNote') } : {})}
          value={String(config.settings.chatBackupCount)}
        />
        <div className="set-sub set-choice-fit">
          <Choice<string>
            small
            label={t('machineview.chatBackupCount')}
            value={String(config.settings.chatBackupCount)}
            disabled={configBusy || !config.settings.chatBackups}
            options={chatBackupCountOptions(config.settings.chatBackupCount).map((count) => ({
              id: String(count),
              label: String(count),
            }))}
            onPick={(next) => setChatBackupCount(Number(next))}
          />
        </div>
      </div> : null}
    </Group> : null}
    </div>
  </Page>;
}
