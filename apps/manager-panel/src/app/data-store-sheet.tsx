/**
 * Storage settings sheet: account and usage meters, upload schedule and
 * retention, Cloudflare bucket picker, connection check, other devices on this
 * storage, restoring old data/settings, S3 editing, switching, and disconnect.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  CloudOff,
  Database,
  History,
  KeyRound,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import {
  machineName,
  type DevicesStatus,
  type ManagerSettingsOffer,
  type R2CheckResult,
  type R2Config,
  type R2UsageResponse,
} from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime } from '../backup-health.js';
import { machinesOf, otherDeviceNames } from '../devices.js';
import type { Translate } from '../i18n.js';
import { useConnect } from './connect.js';
import {
  cloudAccountLabel,
  cloudPlaceName,
  cloudReconnectProvider,
  formatSize,
  isCloudExpired,
  localeTagFor,
  matchHistoryChoice,
  matchUploadChoice,
  R2_HISTORY_CHOICES,
  R2_UPLOAD_CHOICES,
} from './data-logic.js';
import { StoreAdvancedSection, StoreUsageSection } from './data-store-advanced.js';
import { Button, Options, Sheet, SwitchRow, useTalk } from './kit.js';
import { useAct, useManager } from './manager.js';
import { Badge, Choice, Line, storeMark } from './parts.js';
import { useRestore } from './restore.js';

interface CloudflareBucketOption {
  readonly name: string;
  readonly jurisdiction: string;
}

function DeleteRemoteToggle({
  t,
  place,
  onChange,
}: {
  readonly t: Translate;
  readonly place: string;
  readonly onChange: (checked: boolean) => void;
}) {
  const [checked, setChecked] = useState(false);
  return <div className="card" style={{ marginTop: 12 }}>
    <SwitchRow
      t={t}
      label={t('dataview.deleteRemoteCopies', { place })}
      on={checked}
      onChange={(next) => { setChecked(next); onChange(next); }}
    />
  </div>;
}

export function StoreSheet({
  config,
  devices,
  saving,
  onDevicesChecked,
  onChangeStore,
  onEditS3,
  onClose,
}: {
  readonly config: R2Config;
  readonly devices: DevicesStatus | null;
  readonly saving: boolean;
  readonly onDevicesChecked: (next: DevicesStatus | null) => void;
  readonly onChangeStore: () => void;
  readonly onEditS3: () => void;
  readonly onClose: () => void;
}) {
  const { t, fail, preferences, call, refresh } = useManager();
  const { ask, say } = useTalk();
  const { connect, waiting } = useConnect();
  const { open: openRestore } = useRestore();
  const locale = preferences.locale;

  const [view, setView] = useState<'main' | 'bucket'>('main');
  const [advanced, setAdvanced] = useState(false);
  const [cfUsage, setCfUsage] = useState<R2UsageResponse | null>(null);
  const [checkResult, setCheckResult] = useState<R2CheckResult | null>(null);
  const [buckets, setBuckets] = useState<readonly CloudflareBucketOption[] | null>(null);
  const [bucketError, setBucketError] = useState<string | null>(null);
  const [settingsOffer, setSettingsOffer] = useState<ManagerSettingsOffer | null>(null);
  const [checkingDevices, setCheckingDevices] = useState(false);
  const [busy, act] = useAct();
  const deleteRemoteRef = useRef(false);

  const place = cloudPlaceName(config, t);
  const account = cloudAccountLabel(config);
  const expired = isCloudExpired(config, null);
  const reconnectProvider = cloudReconnectProvider(config);
  const allEnvLocked = config.mode === 'keys' && config.environmentFields.length >= 4;
  const cfConnected = config.mode === 'cloudflare' && config.cloudflare?.state === 'connected';
  const nf = useMemo(() => new Intl.NumberFormat(localeTagFor(locale)), [locale]);

  useEffect(() => {
    if (config.mode === 'google') {
      void call('GET', '/api/v1/r2/google').then(() => refresh('r2')).catch(() => undefined);
    }
    if (cfConnected) {
      void call<R2UsageResponse>('GET', '/api/v1/r2/usage').then(setCfUsage).catch(() => undefined);
    }
    if (config.configured && config.enabled) {
      void call<{ settings?: ManagerSettingsOffer }>('GET', '/api/v1/r2/settings')
        .then((payload) => setSettingsOffer(payload.settings ?? null))
        .catch(() => undefined);
    }
  }, [call, cfConnected, config.configured, config.enabled, config.mode, refresh]);

  useEffect(() => {
    if (view !== 'bucket' || !cfConnected) return;
    let cancelled = false;
    setBucketError(null);
    void call<{ buckets?: CloudflareBucketOption[] }>('GET', '/api/v1/r2/cloudflare/buckets')
      .then((payload) => { if (!cancelled) setBuckets(payload.buckets ?? []); })
      .catch(() => { if (!cancelled) setBucketError(t('kit.failed')); });
    return () => { cancelled = true; };
  }, [call, cfConnected, t, view]);

  const updateR2 = async (body: Record<string, unknown>, toastKey = 'dataview.scheduleUpdated') => {
    await call('PUT', '/api/v1/r2', body);
    refresh('r2', 'health');
    say(t(toastKey as 'dataview.scheduleUpdated'));
  };

  const runCheck = () => {
    act(async () => {
      const payload = await call<{ check?: R2CheckResult }>('POST', '/api/v1/r2/check');
      if (payload.check) setCheckResult(payload.check);
      if (cfConnected) {
        const refreshed = await call<R2UsageResponse>('GET', '/api/v1/r2/usage?refresh=1').catch(() => null);
        if (refreshed) setCfUsage(refreshed);
      }
      refresh('r2', 'health', 'snapshots');
    });
  };

  const refreshDevices = async () => {
    setCheckingDevices(true);
    try {
      const payload = await call<{ devices?: DevicesStatus | null }>('GET', '/api/v1/devices?check=1');
      onDevicesChecked(payload.devices ?? null);
      refresh('snapshots');
    } catch {
      // Leave current list visible.
    } finally {
      setCheckingDevices(false);
    }
  };

  const selectBucket = (name: string) => {
    if (name === config.cloudflare?.bucket) { setView('main'); return; }
    act(async () => {
      await call('POST', '/api/v1/r2/cloudflare/bucket', { name });
      refresh('r2', 'snapshots', 'health');
      say(t('dataview.bucketSaved', { bucket: name }));
      setView('main');
    });
  };

  const restoreSettings = () => {
    act(async () => {
      await call('POST', '/api/v1/r2/settings/restore', { passwords: true, schedules: true });
      say(t('dataview.settingsOfferRestored'));
      window.setTimeout(() => { window.location.reload(); }, 1200);
    });
  };

  const dismissSettingsOffer = () => {
    act(async () => {
      await call('POST', '/api/v1/r2/settings/dismiss');
      setSettingsOffer(null);
    });
  };

  const confirmRestoreAll = () => {
    ask({
      title: t('dataview.restoreOldTitle', { place }),
      text: <p className="mu">{t('dataview.restoreOldBody')}</p>,
      act: t('dataview.restoreOldStart'),
      tone: 'go',
      onYes: () => {
        act(async () => {
          await call('POST', '/api/v1/r2/restore');
          say(t('dataview.restoreOldStarted'));
          onClose();
        });
      },
    });
  };

  const confirmDisconnect = () => {
    deleteRemoteRef.current = false;
    const otherNames = otherDeviceNames(devices);
    const body = otherNames.length > 0
      ? t('dataview.disconnectBodyOthers', { names: otherNames.join(', ') })
      : t('dataview.disconnectBody');
    const allowDelete = config.mode === 'google' && otherNames.length === 0;

    ask({
      title: t('dataview.disconnectTitle', { place }),
      text: <>
        <p className="mu">{body}</p>
        {allowDelete
          ? <DeleteRemoteToggle t={t} place={place} onChange={(checked) => { deleteRemoteRef.current = checked; }} />
          : null}
      </>,
      act: t('dataview.disconnect'),
      tone: 'bad',
      onYes: () => {
        act(async () => {
          if (config.mode === 'google') {
            const payload = await call<{ deletedBackups?: boolean }>(
              'POST',
              '/api/v1/r2/google/disconnect',
              { deleteBackups: allowDelete && deleteRemoteRef.current },
            );
            refresh('r2', 'health', 'snapshots');
            onClose();
            say(payload.deletedBackups ? t('dataview.disconnectedDeleted') : t('dataview.disconnected'));
            return;
          }
          if (config.mode === 'cloudflare') {
            await call('POST', '/api/v1/r2/cloudflare/disconnect');
            refresh('r2', 'health', 'snapshots');
            onClose();
            say(t('dataview.disconnected'));
            return;
          }
          await call('PUT', '/api/v1/r2', {
            mode: 'keys',
            enabled: false,
            endpoint: null,
            bucket: null,
            accessKeyId: null,
            secretAccessKey: null,
          });
          refresh('r2', 'health', 'snapshots');
          onClose();
          say(t('dataview.disconnected'));
        });
      },
    });
  };

  const uploadPreset = matchUploadChoice(config.schedule.hotIntervalMinutes, config.schedule.coldIntervalHours);
  const historyPreset = matchHistoryChoice(config.retention.keepRecent, config.retention.keepDaily, config.retention.keepWeekly);
  const others = machinesOf(devices);

  if (view === 'bucket') {
    return <Sheet t={t} title={t('dataview.chooseBucket')} onClose={() => { if (!busy) setView('main'); }}>
      {bucketError ? <p className="well well-bad tone-bad">{bucketError}</p> : null}
      {buckets && buckets.length === 0 ? <p className="mu">{t('dataview.bucketsEmpty')}</p> : null}
      {buckets && buckets.length > 0 ? (
        <Options items={buckets.map((item) => ({
          id: `${item.jurisdiction}/${item.name}`,
          label: item.name,
          on: item.name === config.cloudflare?.bucket,
          disabled: busy,
          onPick: () => selectBucket(item.name),
        }))} />
      ) : null}
      <Button tone="text" full disabled={busy} onClick={() => setView('main')}>{t('dataview.cancel')}</Button>
    </Sheet>;
  }

  return <Sheet t={t} title={t('dataview.storage')} onClose={() => { if (!busy) onClose(); }}>
    <div className="card card-pad">
      <div className="line">
        <Badge icon={storeMark(config.mode)} {...(config.enabled && !expired ? { ok: true } : {})} />
        <div className="grow">
          <b>{place}</b>
          {account ? <><br /><span className="sm mu">{account}</span></> : null}
        </div>
      </div>
      {expired && reconnectProvider ? (
        <Button tone="go" full disabled={waiting !== null} onClick={() => connect(reconnectProvider, 'backup')}>
          {t('dataview.reconnect', { place })}
        </Button>
      ) : null}
      <StoreUsageSection config={config} cfUsage={cfUsage} locale={locale} t={t} />
    </div>

    {settingsOffer?.available && !settingsOffer.mine ? (
      <div className="card card-pad">
        <div className="stack-s">
          <b>{t('dataview.settingsOfferTitle', { name: machineName(settingsOffer.label ?? '') })}</b>
          <span className="sm mu">
            {t('dataview.settingsOfferNote', {
              when: settingsOffer.writtenAt ? formatRelativeTime(settingsOffer.writtenAt, locale) : '',
            })}
          </span>
          {settingsOffer.hasAdminPassword ? <span className="sm tone-bad">{t('dataview.settingsOfferPassword')}</span> : null}
        </div>
        <div className="half">
          <Button size="small" disabled={busy} onClick={dismissSettingsOffer}>{t('dataview.settingsOfferDismiss')}</Button>
          <Button size="small" tone="go" disabled={busy} onClick={restoreSettings}>{t('dataview.settingsOfferRestore')}</Button>
        </div>
      </div>
    ) : null}

    <div className="card card-pad">
      <div className="data-choice-block">
        <b>{t('dataview.storeBackUpEvery')}</b>
        <Choice
          label={t('dataview.storeBackUpEvery')}
          value={uploadPreset ?? ''}
          disabled={busy}
          options={R2_UPLOAD_CHOICES.map((item) => ({ id: item.id, label: t(item.label) }))}
          onPick={(id) => {
            const chosen = R2_UPLOAD_CHOICES.find((item) => item.id === id);
            if (chosen) act(() => updateR2({ hotIntervalMinutes: chosen.hotIntervalMinutes, coldIntervalHours: chosen.coldIntervalHours }));
          }}
        />
      </div>
      <div className="data-choice-block">
        <b>{t('dataview.storeKeepHistory')}</b>
        <Choice
          small
          label={t('dataview.storeKeepHistory')}
          value={historyPreset ?? ''}
          disabled={busy}
          options={R2_HISTORY_CHOICES.map((item) => ({ id: item.id, label: t(item.label) }))}
          onPick={(id) => {
            const chosen = R2_HISTORY_CHOICES.find((item) => item.id === id);
            if (chosen) act(() => updateR2({ keepRecent: chosen.keepRecent, keepDaily: chosen.keepDaily, keepWeekly: chosen.keepWeekly }));
          }}
        />
        <span className="sm mu">
          {t(config.retention.keepWeekly > 0 ? 'dataview.keepExplain' : 'dataview.keepExplainDays', {
            recent: config.retention.keepRecent,
            daily: config.retention.keepDaily,
            weekly: config.retention.keepWeekly,
          })}
        </span>
      </div>
    </div>

    <div className="card rows">
      {cfConnected ? (
        <Line
          icon={Database}
          title={t('dataview.bucket')}
          {...(config.cloudflare?.bucket ? { value: config.cloudflare.bucket } : {})}
          disabled={busy}
          onPress={() => setView('bucket')}
        />
      ) : null}
      <Line
        icon={ShieldCheck}
        title={t('dataview.checkConnection')}
        {...(busy ? { value: t('dataview.checkingConnection') } : {})}
        disabled={busy || !config.configured}
        onPress={runCheck}
      />
      {config.configured ? (
        <Line
          icon={History}
          title={t('dataview.restoreOldData')}
          disabled={busy}
          onPress={confirmRestoreAll}
        />
      ) : null}
      <Line
        icon={SlidersHorizontal}
        title={t('dataview.advanced')}
        end={advanced ? <ChevronUp size={18} className="mu" aria-hidden="true" /> : <ChevronDown size={18} className="mu" aria-hidden="true" />}
        onPress={() => setAdvanced((now) => !now)}
      />
    </div>

    {checkResult ? (
      checkResult.failure
        ? <p className="well well-bad tone-bad" role="alert">{fail.of(checkResult.failure.code, checkResult.failure.message, t('kit.failed'))}</p>
        : <p className="well tone-ok" role="status">
          {t('dataview.checkOk', {
            size: formatSize(checkResult.totalBytes, locale),
            points: nf.format(checkResult.snapshotCount),
          })}
        </p>
    ) : null}

    {advanced ? (
      <StoreAdvancedSection
        config={config}
        saving={saving}
        onSaveExact={(values) => updateR2(values)}
      />
    ) : null}

    <div className="stack-s">
      <div className="line" style={{ padding: '0 4px' }}>
        <h2 className="grow">{t('dataview.otherDevices')}</h2>
        <button
          type="button"
          className="btn-icon"
          aria-label={t('dataview.importOtherCheck')}
          disabled={checkingDevices}
          onClick={() => { void refreshDevices(); }}
        >
          <RefreshCw size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="card rows">
        {others.length > 0 ? others.map((device) => {
          const when = formatRelativeTime(device.at, locale);
          const chats = device.contents
            ? device.contents.chats === 1
              ? t('dataview.chatsCountOne')
              : t('dataview.chatsCount', { count: nf.format(device.contents.chats) })
            : null;
          return <Line
            key={device.id}
            icon={MonitorSmartphone}
            title={machineName(device.label)}
            note={chats ? `${chats} · ${when}` : when}
            onPress={() => { onClose(); openRestore({ kind: 'device', device }); }}
          />;
        }) : (
          <Line icon={MonitorSmartphone} title={t('dataview.otherDevicesNone')} />
        )}
      </div>
    </div>

    <div className="card rows">
      {config.mode === 'keys' ? (
        <Line icon={KeyRound} title={t('dataview.editS3')} disabled={busy} onPress={onEditS3} />
      ) : null}
      <Line icon={ArrowLeftRight} title={t('dataview.changeStore')} disabled={busy} onPress={onChangeStore} />
      {allEnvLocked ? null : (
        <Line icon={CloudOff} danger title={t('dataview.disconnect')} disabled={busy} onPress={confirmDisconnect} />
      )}
    </div>
  </Sheet>;
}
