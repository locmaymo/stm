/**
 * Secondary panels for AccessScreen: custom domain (Cloudflare Named Tunnel)
 * configuration sheet and the synced devices list.
 */
import { useState, type FormEvent } from 'react';
import { Check, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { machineName, type DevicesStatus, type R2Config } from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime } from '../backup-health.js';
import { machinesOf } from '../devices.js';
import { Button, Field, Sheet, useTalk } from './kit.js';
import { useManager } from './manager.js';
import { Group, Line } from './parts.js';
import { useRestore } from './restore.js';
import { mergeDevicesStatus, normalizeCustomDomain, storeDisplayName } from './access-model.js';

export function CustomDomainSheet({
  isNamed,
  initialDomain,
  busy,
  onClose,
  onStartNamed,
  onUseAuto,
}: {
  isNamed: boolean;
  initialDomain: string;
  busy: boolean;
  onClose: () => void;
  onStartNamed: (token: string, domain: string) => void;
  onUseAuto: () => void;
}) {
  const { t } = useManager();
  const [token, setToken] = useState('');
  const [domain, setDomain] = useState(initialDomain);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [domainError, setDomainError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const trimmedToken = token.trim();
    const parsedDomain = normalizeCustomDomain(domain);
    let valid = true;
    if (!trimmedToken) {
      setTokenError(t('access.customDomainTokenRequired'));
      valid = false;
    }
    if (!parsedDomain.ok) {
      setDomainError(t('access.customDomainInvalid'));
      valid = false;
    }
    if (!valid || !parsedDomain.ok) return;
    onStartNamed(trimmedToken, parsedDomain.domain);
  };

  return <Sheet t={t} title={t('access.customDomain')} onClose={onClose}>
    <p className="mu">{t('access.customDomainBody')}</p>
    <form className="stack" onSubmit={submit}>
      <Field
        label={t('access.customDomainToken')}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={token}
        error={tokenError}
        disabled={busy}
        onChange={(event) => { setToken(event.target.value); setTokenError(null); }}
      />
      <Field
        label={t('access.customDomainHost')}
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder={t('access.customDomainHostPlaceholder')}
        value={domain}
        error={domainError}
        disabled={busy}
        onChange={(event) => { setDomain(event.target.value); setDomainError(null); }}
      />
      <Button type="submit" tone="go" full disabled={busy || token.trim().length === 0}>
        {t('access.customDomainSave')}
      </Button>
      {isNamed ? (
        <Button tone="text" full disabled={busy} onClick={onUseAuto}>
          {t('access.customDomainUseAuto')}
        </Button>
      ) : null}
    </form>
  </Sheet>;
}

/** Devices sharing the same cloud backup store, with manual check and restore trigger. */
export function DevicesGroup({
  liveDevices,
  r2Config,
}: {
  liveDevices: DevicesStatus | null | undefined;
  r2Config: R2Config | null;
}) {
  const { t, preferences, call } = useManager();
  const { say } = useTalk();
  const { open: openRestore } = useRestore();
  const [checked, setChecked] = useState<DevicesStatus | null>(null);
  const [checking, setChecking] = useState(false);

  const devices = mergeDevicesStatus(liveDevices, checked);
  const storeName = storeDisplayName(r2Config, t);
  const hint = storeName
    ? t('access.devicesHint', { store: storeName })
    : t('access.devicesHintNone');

  const checkNow = (): void => {
    if (checking) return;
    setChecking(true);
    void call<{ devices?: DevicesStatus | null }>('GET', '/api/v1/devices?check=1')
      .then((payload) => {
        const next = payload.devices ?? null;
        setChecked(next);
        if (next?.ahead) {
          say(t('access.devicesAheadToast', { name: machineName(next.ahead.label) }));
        } else {
          say(t('access.devicesSyncedToast'));
        }
      })
      .catch(() => {
        say(t('kit.failed'));
      })
      .finally(() => { setChecking(false); });
  };

  // Avoid flashing "no cloud" before the first R2 read has returned.
  if (devices === null && r2Config === null) return null;

  const checkButton = devices !== null ? (
    <Button size="small" tone="text" disabled={checking} onClick={checkNow}>
      <RefreshCw size={16} aria-hidden="true" />
      {checking ? t('access.devicesChecking') : t('access.devicesCheck')}
    </Button>
  ) : undefined;

  return <Group title={t('access.devicesTitle')} hint={hint} {...(checkButton ? { end: checkButton } : {})}>
    {devices === null ? (
      <Line icon={MonitorSmartphone} title={t('access.devicesNoCloud')} />
    ) : <>
      <Line
        icon={MonitorSmartphone}
        title={t('access.deviceThis')}
        {...(devices.thisDevice.label ? { note: machineName(devices.thisDevice.label) } : {})}
        value={t('access.deviceInUse')}
        end={<Check className="tone-ok" size={18} role="img" aria-label={t('access.deviceSynced')} />}
      />
      {machinesOf(devices).filter((device) => device.label !== devices.thisDevice.label).map((device) => {
        const needsTake = device.relation === 'newer' || device.relation === 'both';
        const seen = formatRelativeTime(device.at, preferences.locale);
        return <Line
          key={device.id}
          icon={MonitorSmartphone}
          title={machineName(device.label)}
          value={seen}
          end={needsTake ? (
            <Button size="small" tone="go" onClick={() => openRestore({ kind: 'device', device })}>
              {t('access.deviceTake')}
            </Button>
          ) : (
            <Check className="tone-ok" size={18} role="img" aria-label={t('access.deviceSynced')} />
          )}
        />;
      })}
    </>}
  </Group>;
}
