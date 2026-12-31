/**
 * ConnectSheet (Google Drive, Cloudflare R2, or manual S3 keys) and
 * MissingFilesSheet for the Data screen.
 */
import { useState } from 'react';
import { Database } from 'lucide-react';
import type { R2CheckResult, R2Config, R2ConnectionMode } from '../../../../packages/contracts/src/index.js';
import type { MissingFilesView } from '../backup-health.js';
import { useConnect } from './connect.js';
import { Button, Field, Sheet, useTalk } from './kit.js';
import { Refusal, useAct, useManager } from './manager.js';
import { Badge, Line, SignInButton, storeMark } from './parts.js';

const SECRET_MASK = '********';

export type ConnectInitial = R2ConnectionMode | 'pick';

export function ConnectSheet({
  config,
  initial,
  onClose,
}: {
  readonly config: R2Config;
  readonly initial: ConnectInitial;
  readonly onClose: () => void;
}) {
  const { t, fail, call, refresh } = useManager();
  const { connect, waiting } = useConnect();
  const { say } = useTalk();
  const [actBusy, act] = useAct();

  const [step, setStep] = useState<ConnectInitial>(
    initial === 'pick' && config.google === null && config.cloudflare === null ? 'keys' : initial,
  );
  const [endpoint, setEndpoint] = useState(config.endpoint ?? '');
  const [bucket, setBucket] = useState(config.bucket ?? '');
  const [accessKeyId, setAccessKeyId] = useState(config.accessKeyIdMasked ? SECRET_MASK : '');
  const [secretAccessKey, setSecretAccessKey] = useState(config.secretAccessKeyConfigured ? SECRET_MASK : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const locked = new Set<string>(config.environmentFields);
  const keysReady = Boolean(
    endpoint.trim()
    && bucket.trim()
    && accessKeyId.trim()
    && (secretAccessKey.trim() || config.secretAccessKeyConfigured),
  );

  const switchToExisting = (mode: 'google' | 'cloudflare') => {
    act(async () => {
      await call('PUT', '/api/v1/r2', { mode, enabled: true });
      refresh('r2', 'health', 'snapshots');
      say(t(mode === 'google' ? 'connecting.googleConnected' : 'connecting.cloudflareConnected'));
      onClose();
    });
  };

  const saveKeys = async () => {
    if (busy) return;
    if (!keysReady) {
      setError(t('dataview.s3FillAll'));
      return;
    }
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
        setError(fail.of(checked.check.failure.code, checked.check.failure.message, t('kit.failed')));
        return;
      }
      refresh('r2', 'health', 'snapshots');
      onClose();
      say(t('dataview.s3Connected'));
    } catch (caught: unknown) {
      setError(caught instanceof Refusal ? caught.message : t('kit.failed'));
    } finally {
      setBusy(false);
    }
  };

  const title = step === 'pick'
    ? t('dataview.chooseStore')
    : step === 'google'
      ? t('dataview.googleDrive')
      : step === 'cloudflare'
        ? t('dataview.cloudflareR2')
        : t('dataview.s3Title');

  const googleReady = config.google?.state === 'connected';
  const cfReady = config.cloudflare?.state === 'connected';
  const working = busy || actBusy || waiting !== null;

  return <Sheet t={t} title={title} onClose={() => { if (!busy && !actBusy) onClose(); }}>
    {step === 'pick' ? (
      <div className="card rows">
        {config.google !== null ? (
          <Line
            icon="drive"
            title={t('dataview.googleDrive')}
            note={config.google.email ?? t('dataview.driveNote')}
            {...(config.mode === 'google' && config.configured ? { value: t('dataview.inUse') } : {})}
            onPress={() => setStep('google')}
          />
        ) : null}
        {config.cloudflare !== null ? (
          <Line
            icon="cloudflare"
            title={t('dataview.cloudflareR2')}
            note={config.cloudflare.account?.name ?? t('dataview.cloudflareNote')}
            {...(config.mode === 'cloudflare' && config.configured ? { value: t('dataview.inUse') } : {})}
            onPress={() => setStep('cloudflare')}
          />
        ) : null}
        <Line
          icon={Database}
          title={t('dataview.s3Other')}
          note={t('dataview.s3Note')}
          {...(config.mode === 'keys' && config.configured ? { value: t('dataview.inUse') } : {})}
          onPress={() => { setError(null); setStep('keys'); }}
        />
      </div>
    ) : null}

    {step === 'google' ? <>
      <p className="mu">{t('dataview.drivePrivacy')}</p>
      <div className="pair" aria-hidden="true">
        <Badge icon="stm" />
        <i />
        <Badge icon={storeMark('google')} />
      </div>
      {googleReady && config.mode !== 'google' ? (
        <Button tone="go" size="big" full disabled={working} onClick={() => switchToExisting('google')}>
          {t('dataview.useConnectedAccount', { account: config.google?.email ?? t('dataview.googleDrive') })}
        </Button>
      ) : null}
      <SignInButton
        brand="google"
        disabled={working}
        onClick={() => { onClose(); connect('google', 'backup'); }}
      >
        {googleReady ? t('dataview.switchGoogleAccount') : t('dataview.continueGoogle')}
      </SignInButton>
      {initial === 'pick' ? (
        <Button tone="text" full disabled={working} onClick={() => setStep('pick')}>
          {t('dataview.chooseOtherStore')}
        </Button>
      ) : null}
    </> : null}

    {step === 'cloudflare' ? <>
      <p className="mu">{t('dataview.cloudflareNote')}</p>
      <div className="pair" aria-hidden="true">
        <Badge icon="stm" />
        <i />
        <Badge icon={storeMark('cloudflare')} />
      </div>
      {cfReady && config.mode !== 'cloudflare' ? (
        <Button tone="go" size="big" full disabled={working} onClick={() => switchToExisting('cloudflare')}>
          {t('dataview.useConnectedAccount', { account: config.cloudflare?.account?.name ?? t('dataview.cloudflareR2') })}
        </Button>
      ) : null}
      <SignInButton
        brand="cloudflare"
        disabled={working}
        onClick={() => { onClose(); connect('cloudflare', 'backup'); }}
      >
        {cfReady ? t('dataview.switchCloudflareAccount') : t('dataview.continueCloudflare')}
      </SignInButton>
      {initial === 'pick' ? (
        <Button tone="text" full disabled={working} onClick={() => setStep('pick')}>
          {t('dataview.chooseOtherStore')}
        </Button>
      ) : null}
    </> : null}

    {step === 'keys' ? (
      <form className="stack" onSubmit={(event) => { event.preventDefault(); void saveKeys(); }}>
        {locked.size > 0 ? <p className="well">{t('dataview.s3EnvNote')}</p> : null}
        <Field
          label={t('dataview.s3Endpoint')}
          placeholder="https://s3.example"
          value={endpoint}
          onChange={(event) => setEndpoint(event.target.value)}
          autoComplete="off"
          disabled={busy || locked.has('endpoint')}
        />
        <Field
          label={t('dataview.s3Bucket')}
          placeholder="stm-backups"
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
        <Button type="submit" tone="go" full disabled={busy || !keysReady}>{t('dataview.s3SaveAndCheck')}</Button>
        {initial === 'pick' && (config.google !== null || config.cloudflare !== null) ? (
          <Button tone="text" full disabled={busy} onClick={() => setStep('pick')}>
            {t('dataview.chooseOtherStore')}
          </Button>
        ) : null}
      </form>
    ) : null}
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
