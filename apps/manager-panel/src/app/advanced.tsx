/**
 * Advanced settings: SillyTavern Port, runtime/config maintenance, remote STM
 * access (manager-tunnel with password-first guard), and Cloudflare fixed-domain
 * disconnect.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Download, Globe, Lock, RotateCcw, Trash2 } from 'lucide-react';
import type { PortSettings } from '../../../../packages/contracts/src/index.js';
import { publicAddress, publicLinks } from '../addresses.js';
import { AddressLine, Bar, Button, Field, useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { Group, Line, Page, SwitchLine } from './parts.js';
import { PasswordSheet } from './password.js';
import {
  activeReadyInstallation, activeVersionLabel, isPasswordRequiredError,
  shouldShowCloudflareDisconnect, validateSillyTavernPort,
} from './settings-model.js';

export function AdvancedScreen() {
  const { t, status, call, refresh } = useManager();
  const { ask, say } = useTalk();
  const installations = useResource('installations');
  const config = useResource('config');
  const r2 = useResource('r2');
  const session = useResource('session');
  const [portBusy, actPort] = useAct();
  const [maintBusy, actMaint] = useAct();
  const [secBusy, actSec] = useAct();

  const [fetchedPorts, setFetchedPorts] = useState<PortSettings | null>(null);
  const [portText, setPortText] = useState<string | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [pendingRemote, setPendingRemote] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void call<PortSettings>('GET', '/api/v1/config/port')
      .then((result) => { if (!cancelled) setFetchedPorts(result); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [call]);

  const ports = status?.ports ?? fetchedPorts;
  const serverPort = ports?.port ?? null;

  useEffect(() => {
    if (serverPort !== null) setPortText(String(serverPort));
  }, [serverPort]);

  if (!status || !ports) {
    return <Page title={t('advancedview.title')}>{null}</Page>;
  }

  const currentPortText = portText ?? String(ports.port);
  const validation = validateSillyTavernPort(currentPortText, ports.reserved);
  const portError = validation ? t(validation.key, validation.params) : null;
  const typedPort = Number(currentPortText.trim());
  const portDirty = validation === null && typedPort !== ports.port;

  const readyInstall = activeReadyInstallation(installations?.installations, installations?.activeInstallationId);
  const versionLabel = activeVersionLabel(installations?.installations, installations?.activeInstallationId, config);
  const installing = status.install !== null && status.install !== undefined;
  const hasInstalled = readyInstall !== null;

  const remoteTunnel = status.managerTunnel;
  const remoteOn = remoteTunnel.mode !== 'off';
  const remoteUrl = publicAddress(remoteTunnel);
  const remoteLinks = publicLinks(remoteTunnel);
  const showCfDisconnect = shouldShowCloudflareDisconnect(r2?.config ?? null, status.tunnel, remoteTunnel);

  const submitPort = (event: FormEvent) => {
    event.preventDefault();
    if (!portDirty || portBusy) return;
    const running = status.process.status === 'running';
    ask({
      title: t('advancedview.portChangeTitle'),
      text: <p>{t(running ? 'advancedview.portChangeBodyRunning' : 'advancedview.portChangeBody', { port: typedPort })}</p>,
      act: t('advancedview.savePort'),
      tone: 'go',
      onYes: () => actPort(async () => {
        await call('PUT', '/api/v1/config/port', { port: typedPort });
        setFetchedPorts({ ...ports, port: typedPort });
        refresh('config');
        say(t('advancedview.portSaved'));
      }),
    });
  };

  const reinstallSt = () => {
    ask({
      title: t('advancedview.reinstallTitle'),
      text: <p>{t('advancedview.reinstallBody', { version: versionLabel || 'SillyTavern' })}</p>,
      act: t('advancedview.reinstallAct'),
      tone: 'go',
      onYes: () => actMaint(async () => {
        await call('POST', '/api/v1/installations/reinstall');
        refresh('installations');
        say(t('advancedview.reinstallStarted'));
      }),
    });
  };

  const removeSt = () => {
    ask({
      title: t('advancedview.removeTitle'),
      text: <p>{t('advancedview.removeBody')}</p>,
      act: t('advancedview.removeAct'),
      tone: 'bad',
      onYes: () => actMaint(async () => {
        await call('DELETE', '/api/v1/installations');
        refresh('installations', 'config');
        say(t('advancedview.removedSt'));
      }),
    });
  };

  const resetConfig = () => {
    ask({
      title: t('advancedview.resetConfigTitle'),
      text: <p>{t('advancedview.resetConfigBody')}</p>,
      act: t('advancedview.resetConfigAct'),
      tone: 'bad',
      onYes: () => actMaint(async () => {
        await call('POST', '/api/v1/config/reset');
        refresh('config');
        say(t('advancedview.resetConfigDone'));
      }),
    });
  };

  const applyRemote = (next: boolean, skipPasswordCheck = false) => {
    if (next && !skipPasswordCheck && session?.managerPassword === false) {
      setPendingRemote(true);
      setPasswordOpen(true);
      return;
    }
    actSec(async () => {
      try {
        await call('PUT', '/api/v1/manager-tunnel', { mode: next ? 'quick' : 'off' });
        say(t(next ? 'advancedview.remoteStmOn' : 'advancedview.remoteStmOff'));
      } catch (caught: unknown) {
        if (next && isPasswordRequiredError(caught)) {
          setPendingRemote(true);
          setPasswordOpen(true);
          return;
        }
        throw caught;
      }
    });
  };

  const toggleRemote = (next: boolean) => {
    if (next) { applyRemote(true); return; }
    const usingThisLink = Boolean(remoteUrl && window.location.origin === remoteUrl.replace(/\/$/u, ''));
    ask({
      title: t('advancedview.remoteOffTitle'),
      text: <p>{t(usingThisLink ? 'advancedview.remoteOffBodyHere' : 'advancedview.remoteOffBody')}</p>,
      act: t('advancedview.remoteOffAct'),
      tone: 'bad',
      onYes: () => applyRemote(false),
    });
  };

  const onPasswordSaved = () => {
    const resume = pendingRemote;
    setPendingRemote(false);
    setPasswordOpen(false);
    refresh('session');
    if (resume) applyRemote(true, true);
  };

  const disconnectCloudflare = () => {
    ask({
      title: t('settingsview.cfDisconnectTitle'),
      text: <p>{t('settingsview.cfDisconnectBody')}</p>,
      act: t('settingsview.disconnect'),
      tone: 'bad',
      onYes: () => actSec(async () => {
        await call('POST', '/api/v1/r2/cloudflare/disconnect');
        refresh('r2');
        say(t('settingsview.cfDisconnected'));
      }),
    });
  };

  return <Page title={t('advancedview.title')}>
    <div className="even">
      <Group title={t('advancedview.ports')}>
        <form className="card-pad" onSubmit={submitPort}>
          <Field
            label="SillyTavern"
            type="number"
            inputMode="numeric"
            min={1024}
            max={65535}
            value={currentPortText}
            error={portError}
            disabled={portBusy}
            onChange={(event) => setPortText(event.target.value)}
          />
          <Button type="submit" tone={portDirty ? 'go' : 'plain'} full disabled={portBusy || !portDirty}>
            {t('advancedview.savePort')}
          </Button>
        </form>
        <Line
          icon="stm"
          title="STM"
          hint={t('advancedview.managerPortHint')}
          value={String(ports.reserved.manager)}
        />
        <Line
          icon={Globe}
          title={t('advancedview.accessPort')}
          hint={t('advancedview.accessPortHint')}
          value={String(ports.reserved.access)}
        />
      </Group>

      <Group title={t('advancedview.maintenance')}>
        <Line
          icon={Download}
          title={t('advancedview.reinstallSt')}
          disabled={maintBusy || installing || !hasInstalled}
          onPress={reinstallSt}
        />
        <Line
          icon={Trash2}
          danger
          title={t('advancedview.removeSt')}
          disabled={maintBusy || installing || !hasInstalled}
          onPress={removeSt}
        />
        <Line
          icon={RotateCcw}
          title={t('advancedview.resetConfig')}
          disabled={maintBusy || installing || !hasInstalled}
          onPress={resetConfig}
        />
      </Group>

      <Group title={t('advancedview.security')} span>
        <div>
          <SwitchLine
            icon={Lock}
            title={t('advancedview.remoteStm')}
            hint={t('advancedview.remoteStmHint')}
            on={remoteOn}
            disabled={secBusy}
            onChange={toggleRemote}
          />
          {remoteOn && remoteLinks.length > 0
            ? remoteLinks.map((link) => <AddressLine key={link.url} t={t} url={link.url} />)
            : null}
          {remoteOn && !remoteUrl && !remoteTunnel.error
            ? <div className="set-sub"><Bar percent={null} /></div>
            : null}
          {remoteOn && remoteTunnel.error
            ? <p className="sm tone-bad set-sub" role="alert">{remoteTunnel.error}</p>
            : null}
        </div>
        {showCfDisconnect ? <Line
          icon="cloudflare"
          title="Cloudflare"
          note={t('advancedview.cfFixedNote')}
          end={<Button size="small" tone="bad" disabled={secBusy} onClick={disconnectCloudflare}>
            {t('settingsview.disconnect')}
          </Button>}
        /> : null}
      </Group>
    </div>

    {passwordOpen ? <PasswordSheet
      onClose={() => { setPendingRemote(false); setPasswordOpen(false); }}
      onSaved={onPasswordSaved}
    /> : null}
  </Page>;
}
