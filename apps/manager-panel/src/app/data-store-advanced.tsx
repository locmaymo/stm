/**
 * Usage meters and collapsible Advanced controls (exact schedule numbers,
 * local backup schedule, and legacy cleanup) inside StoreSheet.
 */
import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type {
  LocalBackupSchedule,
  R2Config,
  R2UsageResponse,
  R2UsageWarning,
} from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import {
  formatSize,
  LOCAL_BACKUP_CHOICES,
  selectCloudMeter,
  selectUsageBars,
  type LocalSchedulePresetId,
} from './data-logic.js';
import { Button, Field, useTalk } from './kit.js';
import { Refusal, useAct, useManager } from './manager.js';
import { Choice, Line, Meter, SwitchLine } from './parts.js';

function warningText(t: Translate, warning: R2UsageWarning): string {
  const metric = t(
    warning.metric === 'storage'
      ? 'dataview.storageUsed'
      : warning.metric === 'classA'
        ? 'dataview.usageWrites'
        : 'dataview.usageReads',
  );
  const percent = `${Math.round((warning.used / Math.max(1, warning.limit)) * 100)}%`;
  return t('dataview.usageWarning', { metric, percent });
}

export function StoreUsageSection({
  config,
  cfUsage,
  locale,
  t,
}: {
  readonly config: R2Config;
  readonly cfUsage: R2UsageResponse | null;
  readonly locale: LocaleCode;
  readonly t: Translate;
}) {
  if (config.mode === 'google') {
    const meter = selectCloudMeter(config, locale, t);
    if (!meter) return null;
    return <div className="data-usage-list">
      <div className="data-meter-box">
        <div className="line">
          <span className="sm mu grow">{t('dataview.storageUsed')}</span>
          <span className="sm nums">
            {meter.limitText ? t('dataview.storageSpace', { used: meter.usedText, limit: meter.limitText }) : meter.usedText}
          </span>
        </div>
        {meter.percent !== null ? <Meter percent={meter.percent} {...(meter.warn ? { tone: 'bad' as const } : {})} /> : null}
        {meter.note ? <span className="sm mu">{meter.note}</span> : null}
      </div>
    </div>;
  }

  const bars = selectUsageBars(config, cfUsage?.usage ?? null, locale, t);
  const warnings = cfUsage?.usage?.warnings ?? [];
  return <div className="data-usage-list">
    {cfUsage?.usage ? <span className="sm mu">{t('dataview.usageAccount')}</span> : null}
    {warnings.length > 0 ? (
      <div className="well well-bad stack-s" role="status">
        {warnings.map((warning) => (
          <span key={`${warning.scope}-${warning.metric}`} className="tone-bad">{warningText(t, warning)}</span>
        ))}
      </div>
    ) : null}
    {bars.map((bar) => (
      <div key={bar.id} className="data-meter-box">
        <div className="line">
          <span className="sm mu grow">{bar.label}</span>
          <span className="sm nums">{bar.valueText}</span>
        </div>
        <Meter percent={bar.percent} {...(bar.warn ? { tone: 'bad' as const } : {})} />
      </div>
    ))}
    {cfUsage?.unavailable === 'analytics_not_granted' ? (
      <span className="sm mu">{t('dataview.usageNotGranted')}</span>
    ) : null}
    {config.mode === 'cloudflare' && config.cloudflare?.restReason ? (
      <span className="sm tone-bad">{t('dataview.cfRestSlow')}</span>
    ) : null}
  </div>;
}

export function StoreAdvancedSection({
  config,
  saving,
  onSaveExact,
}: {
  readonly config: R2Config;
  readonly saving: boolean;
  readonly onSaveExact: (values: {
    readonly hotIntervalMinutes: number;
    readonly coldIntervalHours: number;
    readonly keepRecent: number;
    readonly keepDaily: number;
    readonly keepWeekly: number;
  }) => Promise<void>;
}) {
  const { t, preferences, call, refresh } = useManager();
  const { say } = useTalk();
  const locale = preferences.locale;

  const [hot, setHot] = useState(String(config.schedule.hotIntervalMinutes));
  const [cold, setCold] = useState(String(config.schedule.coldIntervalHours));
  const [recent, setRecent] = useState(String(config.retention.keepRecent));
  const [daily, setDaily] = useState(String(config.retention.keepDaily));
  const [weekly, setWeekly] = useState(String(config.retention.keepWeekly));
  const [localSchedule, setLocalSchedule] = useState<LocalBackupSchedule | null>(null);
  const [lastInterval, setLastInterval] = useState(30);
  const [busy, act] = useAct();
  const [exactError, setExactError] = useState<string | null>(null);

  useEffect(() => {
    setHot(String(config.schedule.hotIntervalMinutes));
    setCold(String(config.schedule.coldIntervalHours));
    setRecent(String(config.retention.keepRecent));
    setDaily(String(config.retention.keepDaily));
    setWeekly(String(config.retention.keepWeekly));
  }, [
    config.schedule.hotIntervalMinutes,
    config.schedule.coldIntervalHours,
    config.retention.keepRecent,
    config.retention.keepDaily,
    config.retention.keepWeekly,
  ]);

  useEffect(() => {
    if (saving) return;
    let cancelled = false;
    void call<{ schedule?: LocalBackupSchedule }>('GET', '/api/v1/backups/schedule')
      .then((payload) => {
        if (cancelled || !payload.schedule) return;
        setLocalSchedule(payload.schedule);
        if (payload.schedule.intervalMinutes > 0) setLastInterval(payload.schedule.intervalMinutes);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [call, saving]);

  const parseIntOr = (raw: string, fallback: number): number => {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const submitExact = () => {
    setExactError(null);
    act(async () => {
      try {
        await onSaveExact({
          hotIntervalMinutes: parseIntOr(hot, config.schedule.hotIntervalMinutes),
          coldIntervalHours: parseIntOr(cold, config.schedule.coldIntervalHours),
          keepRecent: parseIntOr(recent, config.retention.keepRecent),
          keepDaily: parseIntOr(daily, config.retention.keepDaily),
          keepWeekly: parseIntOr(weekly, config.retention.keepWeekly),
        });
      } catch (caught: unknown) {
        setExactError(caught instanceof Refusal ? caught.message : t('kit.failed'));
      }
    });
  };

  const saveLocalSchedule = (intervalMinutes: number) => {
    act(async () => {
      const payload = await call<{ schedule: LocalBackupSchedule }>('PUT', '/api/v1/backups/schedule', { intervalMinutes });
      setLocalSchedule(payload.schedule);
      if (payload.schedule.intervalMinutes > 0) setLastInterval(payload.schedule.intervalMinutes);
      refresh('health');
      say(t('dataview.localScheduleUpdated'));
    });
  };

  const removeLegacy = () => {
    act(async () => {
      await call('DELETE', '/api/v1/r2/legacy');
      refresh('r2', 'snapshots');
      say(t('dataview.legacyRemoved'));
    });
  };

  const bucketValue = config.mode === 'cloudflare'
    ? config.cloudflare?.bucket
    : config.mode === 'keys'
      ? config.bucket
      : null;

  const localPreset: LocalSchedulePresetId | null = localSchedule
    ? LOCAL_BACKUP_CHOICES.find((item) => item.intervalMinutes === localSchedule.intervalMinutes)?.id ?? null
    : null;

  return <div className="data-adv">
    {bucketValue ? (
      <div className="data-adv-row">
        <span className="sm mu">{t('dataview.bucket')}</span>
        <span className="sm data-adv-val">{bucketValue}</span>
      </div>
    ) : null}
    {config.mode === 'keys' && config.endpoint ? (
      <div className="data-adv-row">
        <span className="sm mu">{t('dataview.s3Endpoint')}</span>
        <span className="sm data-adv-val">{config.endpoint}</span>
      </div>
    ) : null}

    <form className="stack-s" onSubmit={(event) => { event.preventDefault(); submitExact(); }}>
      <div className="data-exact-grid">
        <Field label={t('dataview.exactHot')} type="number" min={1} value={hot} disabled={busy} onChange={(e) => setHot(e.target.value)} />
        <Field label={t('dataview.exactCold')} type="number" min={1} value={cold} disabled={busy} onChange={(e) => setCold(e.target.value)} />
        <Field label={t('dataview.exactRecent')} type="number" min={1} value={recent} disabled={busy} onChange={(e) => setRecent(e.target.value)} />
        <Field label={t('dataview.exactDaily')} type="number" min={0} value={daily} disabled={busy} onChange={(e) => setDaily(e.target.value)} />
        <Field label={t('dataview.exactWeekly')} type="number" min={0} value={weekly} disabled={busy} onChange={(e) => setWeekly(e.target.value)} />
      </div>
      {exactError ? <p className="sm tone-bad" role="alert">{exactError}</p> : null}
      <Button type="submit" size="small" full disabled={busy}>{t('dataview.save')}</Button>
    </form>

    {!saving && localSchedule !== null ? (
      <div className="card rows">
        <SwitchLine
          title={t('dataview.localBackup')}
          on={localSchedule.intervalMinutes > 0}
          disabled={busy}
          onChange={(on) => saveLocalSchedule(on ? lastInterval : 0)}
        />
        {localSchedule.intervalMinutes > 0 ? (
          <div style={{ padding: '10px 14px 14px' }}>
            <Choice
              small
              label={t('dataview.localBackup')}
              value={localPreset ?? '30m'}
              disabled={busy}
              options={LOCAL_BACKUP_CHOICES.map((item) => ({ id: item.id, label: t(item.label) }))}
              onPick={(id) => {
                const found = LOCAL_BACKUP_CHOICES.find((item) => item.id === id);
                if (found) saveLocalSchedule(found.intervalMinutes);
              }}
            />
          </div>
        ) : null}
      </div>
    ) : null}

    {config.usage.legacyObjectCount > 0 ? (
      <div className="card rows">
        <Line
          icon={Trash2}
          danger
          title={t('dataview.removeLegacy')}
          value={formatSize(config.usage.legacyBytes, locale)}
          disabled={busy}
          onPress={removeLegacy}
        />
      </div>
    ) : null}
  </div>;
}
