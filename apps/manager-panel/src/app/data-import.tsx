/**
 * Bring data in from a ZIP file, Termux on Android, or another device sharing
 * cloud storage. Shared by DataScreen, HomeScreen, and WelcomeScreen.
 */
import { useEffect, useState } from 'react';
import { Cloud, Database, FileArchive, RefreshCw } from 'lucide-react';
import { machineName, type DevicesStatus } from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime } from '../backup-health.js';
import { machinesOf } from '../devices.js';
import { useConnect } from './connect.js';
import { cloudPlaceName, formatPointTime, isCloudLinked } from './data-logic.js';
import { ConnectSheet } from './data-sheets.js';
import { Button, Sheet } from './kit.js';
import { useManager, useResource } from './manager.js';
import { Line, storeMark } from './parts.js';
import { useRestore } from './restore.js';

export function ImportSheet({ onClose }: { onClose: () => void }) {
  const { t, preferences, status, call, refresh } = useManager();
  const { connect, waiting } = useConnect();
  const { open: openRestore, pickZip, pickTermux } = useRestore();
  const r2Data = useResource('r2');
  const snapshotsData = useResource('snapshots');
  const locale = preferences.locale;

  const [step, setStep] = useState<'source' | 'other' | 's3'>('source');
  const [checkedDevices, setCheckedDevices] = useState<DevicesStatus | null>(null);
  const [checking, setChecking] = useState(false);

  const config = r2Data?.config ?? null;
  const linked = config !== null && isCloudLinked(config);
  const place = config ? cloudPlaceName(config, t) : t('dataview.cloudCopy');
  const devices = checkedDevices ?? status?.devices ?? null;
  const others = machinesOf(devices);
  const snapshots = snapshotsData?.snapshots ?? [];

  const checkDevices = async () => {
    setChecking(true);
    try {
      const payload = await call<{ devices?: DevicesStatus | null }>('GET', '/api/v1/devices?check=1');
      setCheckedDevices(payload.devices ?? null);
      refresh('snapshots');
    } catch {
      // Keep last known device list when offline.
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (step !== 'other' || !linked) return;
    void checkDevices();
  }, [step, linked]);

  if (step === 's3' && config) {
    return <ConnectSheet config={config} initial="keys" onClose={onClose} />;
  }

  const otherIcon = linked && config ? storeMark(config.mode) : Cloud;

  return <Sheet t={t} title={t('dataview.importData')} onClose={onClose}>
    {step === 'source' ? (
      <div className="card rows">
        <Line
          icon={FileArchive}
          title={t('dataview.importZip')}
          onPress={() => { onClose(); pickZip(); }}
        />
        {pickTermux ? (
          <Line
            icon="termux"
            title={t('dataview.importTermux')}
            onPress={() => { onClose(); pickTermux(); }}
          />
        ) : null}
        <Line
          icon={otherIcon}
          title={t('dataview.importOtherDevice')}
          {...(others.length > 0 ? { value: String(others.length) } : {})}
          onPress={() => setStep('other')}
        />
      </div>
    ) : null}

    {step === 'other' && !linked ? <>
      <p className="mu">{t('dataview.importOtherConnect')}</p>
      <div className="card rows">
        {config?.google !== null ? (
          <Line
            icon="drive"
            title={t('dataview.googleDrive')}
            note={t('dataview.driveNote')}
            disabled={waiting !== null}
            onPress={() => { onClose(); connect('google', 'backup'); }}
          />
        ) : null}
        {config?.cloudflare !== null ? (
          <Line
            icon="cloudflare"
            title={t('dataview.cloudflareR2')}
            note={t('dataview.cloudflareNote')}
            disabled={waiting !== null}
            onPress={() => { onClose(); connect('cloudflare', 'backup'); }}
          />
        ) : null}
        <Line
          icon={Database}
          title={t('dataview.s3Other')}
          note={t('dataview.s3Note')}
          onPress={() => setStep('s3')}
        />
      </div>
      <Button tone="text" full onClick={() => setStep('source')}>{t('dataview.importOtherBack')}</Button>
    </> : null}

    {step === 'other' && linked ? <>
      {others.length > 0 ? (
        <div className="card rows">
          {others.map((device) => {
            const when = formatRelativeTime(device.at, locale);
            const chats = device.contents
              ? device.contents.chats === 1
                ? t('dataview.chatsCountOne')
                : t('dataview.chatsCount', { count: device.contents.chats })
              : null;
            return <Line
              key={device.id}
              icon={storeMark(config.mode)}
              title={machineName(device.label)}
              note={chats ? `${chats} · ${when}` : when}
              onPress={() => { onClose(); openRestore({ kind: 'device', device }); }}
            />;
          })}
        </div>
      ) : (
        <p className="mu">{t('dataview.importOtherEmpty', { place })}</p>
      )}

      {others.length === 0 && snapshots.length > 0 ? (
        <div className="card rows">
          <Line
            icon={storeMark(config.mode)}
            title={t('dataview.importOtherLatest', { place })}
            note={formatPointTime(snapshots[0]!.createdAt, locale, t)}
            onPress={() => { onClose(); openRestore({ kind: 'snapshot', snapshot: snapshots[0]! }); }}
          />
        </div>
      ) : null}

      <Button full disabled={checking} onClick={() => { void checkDevices(); }}>
        <RefreshCw size={17} aria-hidden="true" />
        {checking ? t('dataview.importOtherChecking') : t('dataview.importOtherCheck')}
      </Button>
      <Button tone="text" full onClick={() => setStep('source')}>{t('dataview.importOtherBack')}</Button>
    </> : null}
  </Sheet>;
}
