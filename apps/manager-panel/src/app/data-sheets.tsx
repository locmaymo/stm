/**
 * Storage, destination picker, and missing-files sheets for the Data screen.
 */
import { useEffect, useRef, useState } from 'react';
import {
  machineName,
  type DevicesStatus,
  type R2CheckResult,
  type R2Config,
} from '../../../../packages/contracts/src/index.js';
import type { MissingFilesView } from '../backup-health.js';
import type { CloudProvider } from '../cloud-connect.js';
import { selectDisconnectView } from '../devices.js';
import type { Translate } from '../i18n.js';
import { cloudPlaceName, selectCloudStorageNote } from './data-logic.js';
import { Button, Field, Options, Row, Sheet, SwitchRow, useTalk, type Option } from './kit.js';
import { Refusal, useAct, useManager } from './manager.js';

const SECRET_MASK = '********';

/** Stateful switch rendered inside `ask(...)` for optionally deleting remote Google Drive backups. */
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

export function StorageSheet({
  config,
  devices,
  onClose,
}: {
  readonly config: R2Config;
  readonly devices: DevicesStatus | null;
  readonly onClose: () => void;
}) {
  const { t, preferences, call, refresh } = useManager();
  const { say, ask } = useTalk();
  const [busy, act] = useAct();
  const deleteRemoteRef = useRef(false);
  const place = cloudPlaceName(config, t);
  const spaceNote = selectCloudStorageNote(config, preferences.locale, t);

  // Refresh Google Drive storage quota when opening the sheet so remaining space is fresh.
  useEffect(() => {
    if (config.mode !== 'google') return;
    void call('GET', '/api/v1/r2/google').then(() => refresh('r2')).catch(() => undefined);
  }, [call, config.mode, refresh]);

  const accountValue = config.mode === 'google'
    ? config.google?.email
    : config.mode === 'cloudflare'
    ? config.cloudflare?.account?.name
    : config.endpoint;
  const bucketValue = config.mode === 'cloudflare'
    ? config.cloudflare?.bucket
    : config.mode === 'keys'
    ? config.bucket
    : null;
  const allEnvLocked = config.mode === 'keys' && config.environmentFields.length >= 4;

  const startDisconnect = () => {
    deleteRemoteRef.current = false;
    const otherNames = (devices?.others ?? [])
      .map((device) => machineName(device.label))
      .filter((label) => label.length > 0);
    const body = otherNames.length > 0
      ? t('dataview.disconnectBodyOthers', { names: otherNames.join(', ') })
      : t('dataview.disconnectBody');
    const allowDelete = config.mode === 'google'
      && selectDisconnectView('google', devices, t).allowDeleteBackups;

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

  return <Sheet t={t} title={place} onClose={() => { if (!busy) onClose(); }}>
    <div className="card rows">
      {accountValue ? <Row t={t} label={t('dataview.account')} note={accountValue} tall /> : null}
      {bucketValue ? <Row t={t} label={t('dataview.bucket')} note={bucketValue} tall /> : null}
      {spaceNote ? <Row t={t} label={spaceNote} /> : null}
    </div>
    {allEnvLocked ? null : <Button full tone="bad" disabled={busy} onClick={startDisconnect}>
      {t('dataview.disconnect')}
    </Button>}
  </Sheet>;
}

export function DestinationSheet({
  config,
  onConnect,
  onClose,
}: {
  readonly config: R2Config;
  readonly onConnect: (provider: CloudProvider) => void;
  readonly onClose: () => void;
}) {
  const { t, call, refresh } = useManager();
  const { say } = useTalk();
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'pick' | 's3'>(
    config.google === null && config.cloudflare === null ? 's3' : 'pick',
  );
  const [endpoint, setEndpoint] = useState(config.endpoint ?? '');
  const [bucket, setBucket] = useState(config.bucket ?? '');
  const [accessKeyId, setAccessKeyId] = useState(config.accessKeyIdMasked ? SECRET_MASK : '');
  const [secretAccessKey, setSecretAccessKey] = useState(config.secretAccessKeyConfigured ? SECRET_MASK : '');
  const [error, setError] = useState<string | null>(null);

  const locked = new Set<string>(config.environmentFields);
  const keysReady = Boolean(
    endpoint.trim()
    && bucket.trim()
    && accessKeyId.trim()
    && (secretAccessKey.trim() || config.secretAccessKeyConfigured),
  );

  const options: Option[] = [
    ...(config.google !== null ? [{
      id: 'google',
      label: t('dataview.googleDrive'),
      note: t('dataview.driveNote'),
      onPick: () => { onClose(); onConnect('google'); },
    }] : []),
    ...(config.cloudflare !== null ? [{
      id: 'cloudflare',
      label: t('dataview.cloudflareR2'),
      note: t('dataview.cloudflareNote'),
      onPick: () => { onClose(); onConnect('cloudflare'); },
    }] : []),
    {
      id: 's3',
      label: t('dataview.s3Store'),
      note: t('dataview.s3Note'),
      onPick: () => { setError(null); setView('s3'); },
    },
  ];

  const saveKeys = async () => {
    if (!keysReady || busy) return;
    setBusy(true);
    setError(null);
    const wasEnabled = config.enabled;
    try {
      await call('PUT', '/api/v1/r2', {
        mode: 'keys',
        enabled: true,
        endpoint: endpoint.trim(),
        bucket: bucket.trim(),
        accessKeyId: accessKeyId.trim(),
        secretAccessKey: secretAccessKey.trim(),
      });
      const checked = await call<{ check?: R2CheckResult }>('POST', '/api/v1/r2/check');
      if (checked.check?.failure) {
        if (!wasEnabled) await call('PUT', '/api/v1/r2', { enabled: false }).catch(() => undefined);
        setError(checked.check.failure.message);
        return;
      }
      refresh('r2', 'health', 'snapshots');
      onClose();
      say(t('dataview.s3Connected'));
    } catch (err: unknown) {
      setError(err instanceof Refusal ? err.message : t('kit.failed'));
    } finally {
      setBusy(false);
    }
  };

  return <Sheet t={t} title={view === 'pick' ? t('dataview.otherTitle') : t('dataview.s3Title')} onClose={() => { if (!busy) onClose(); }}>
    {view === 'pick'
      ? <Options items={options} />
      : <form className="stack" onSubmit={(event) => { event.preventDefault(); void saveKeys(); }}>
        {locked.size > 0 ? <p className="well">{t('dataview.s3EnvNote')}</p> : null}
        <Field
          label={t('dataview.s3Endpoint')}
          value={endpoint}
          onChange={(event) => setEndpoint(event.target.value)}
          placeholder="https://ACCOUNT_ID.r2.cloudflarestorage.com"
          autoComplete="off"
          disabled={busy || locked.has('endpoint')}
        />
        <Field
          label={t('dataview.s3Bucket')}
          value={bucket}
          onChange={(event) => setBucket(event.target.value)}
          autoComplete="off"
          disabled={busy || locked.has('bucket')}
        />
        <Field
          label={t('dataview.s3AccessKey')}
          value={accessKeyId}
          onChange={(event) => setAccessKeyId(event.target.value)}
          autoComplete="off"
          disabled={busy || locked.has('accessKeyId')}
        />
        <Field
          label={t('dataview.s3SecretKey')}
          type="password"
          value={secretAccessKey}
          onChange={(event) => setSecretAccessKey(event.target.value)}
          autoComplete="new-password"
          disabled={busy || locked.has('secretAccessKey')}
        />
        {error ? <p className="well well-bad tone-bad" role="alert">{error}</p> : null}
        <div className="half">
          <Button disabled={busy} onClick={() => { if (options.length > 1) setView('pick'); else onClose(); }}>
            {t('dataview.cancel')}
          </Button>
          <Button type="submit" tone="go" disabled={busy || !keysReady}>{t('dataview.s3SaveAndCheck')}</Button>
        </div>
      </form>}
  </Sheet>;
}

export function MissingFilesSheet({
  missing,
  onClose,
}: {
  readonly missing: MissingFilesView;
  readonly onClose: () => void;
}) {
  const { t } = useManager();
  return <Sheet t={t} title={t('dataview.missingFilesTitle')} onClose={onClose}>
    {missing.names.length > 0
      ? <div className="well well-bad stack-s">
        {missing.names.map((name) => <p key={name}>{name}</p>)}
      </div>
      : <p className="mu">{t('dataview.missingFilesEmpty')}</p>}
    {missing.overflow > 0 && missing.names.length > 0
      ? <p className="sm mu">{t('dataview.missingMore', { count: missing.overflow })}</p>
      : null}
  </Sheet>;
}
