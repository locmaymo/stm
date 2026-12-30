import { useEffect, useState } from 'react';
import { publicAddress } from '../addresses.js';
import { bubbleRequest, hasAppChannel, type BubbleState } from '../app-bridge.js';
import { maskProxy, savedProxy } from '../proxy-address.js';
import { currentPush, disablePush, enablePush, pushSupport, type PushSupport } from '../push.js';
import { AddressLine, Bar, Button, Hint, LinkRow, Page, Row, SwitchRow, useTalk } from './kit.js';
import { LegalSheet } from './legal-sheet.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';
import { PasswordSheet } from './password.js';
import type { Place } from './shell.js';
import { VersionSheet } from './version.js';
import {
  activeVersionLabel, configFileName, isPasswordRequiredError, replyNotificationMode,
  saverReasonKey, shouldShowCloudflareDisconnect, shouldShowKeepOnline, shouldShowSaver,
} from './settings-model.js';
import { AboutSheet, ProxySheet, ResetPasswordSheet, YamlSheet } from './settings-sheets.js';

function ReplyNotificationRow() {
  const { t, csrfToken, preferences } = useManager();
  const { say } = useTalk();
  const [appBridge] = useState(() => hasAppChannel());
  const [support, setSupport] = useState<PushSupport>(() => pushSupport());
  const [bubble, setBubble] = useState<BubbleState | null>(null);
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const mode = replyNotificationMode(appBridge, support);

  useEffect(() => {
    if (mode !== 'android') return undefined;
    let cancelled = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      void bubbleRequest().then((state) => { if (!cancelled && state) setBubble(state); });
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', load); };
  }, [mode]);

  useEffect(() => {
    if (mode !== 'push') return undefined;
    let cancelled = false;
    void currentPush()
      .then((found) => { if (!cancelled) { setSubscription(found); setChecked(true); } })
      .catch(() => { if (!cancelled) setChecked(true); });
    return () => { cancelled = true; };
  }, [mode]);

  if (mode === 'hidden') return null;
  if (mode === 'blocked') {
    return <Row t={t} label={t('settingsview.notifyReply')} note={t('settingsview.notifyBlocked')} tone="bad" />;
  }
  if (mode === 'android') {
    if (!bubble) return null;
    const change = async (request: { replies?: boolean; settings?: boolean }) => {
      setBusy(true);
      try {
        const next = await bubbleRequest(request);
        if (next) setBubble(next);
      } finally { setBusy(false); }
    };
    const bubblesBlocked = bubble.replies && bubble.enabled && bubble.bubbles && !bubble.allowed;
    return <div>
      <SwitchRow
        t={t}
        label={t('settingsview.notifyReply')}
        on={bubble.replies}
        disabled={busy}
        onChange={(next) => { void change({ replies: next }); }}
      />
      {bubblesBlocked ? <div className="line" style={{ padding: '0 16px 12px' }}>
        <p className="sm tone-bad grow">{t('settingsview.bubblesBlocked')}</p>
        <Button size="small" disabled={busy} onClick={() => { void change({ settings: true }); }}>{t('settingsview.openAndroidSettings')}</Button>
      </div> : null}
    </div>;
  }

  // Wait for the browser subscription lookup before drawing the switch state.
  if (!checked) return null;
  const togglePush = async (next: boolean) => {
    setBusy(true);
    try {
      if (next) {
        const outcome = await enablePush(csrfToken, preferences.locale);
        if (outcome === 'blocked') { setSupport('blocked'); say(t('settingsview.notifyBlocked')); return; }
        if (outcome === 'failed') { say(t('kit.failed')); return; }
        setSubscription(await currentPush());
      } else if (subscription) {
        await disablePush(csrfToken, subscription);
        setSubscription(null);
      }
    } finally { setBusy(false); }
  };

  return <SwitchRow
    t={t}
    label={t('settingsview.notifyReply')}
    on={subscription !== null}
    disabled={busy}
    onChange={(next) => { void togglePush(next); }}
  />;
}

export function SettingsScreen({ go }: { go: (place: Place) => void }) {
  const { t, status, preferences, changePreferences, fromApp, signOut, call, refresh } = useManager();
  const { say, ask } = useTalk();
  const installations = useResource('installations');
  const startup = useResource('startup');
  const config = useResource('config');
  const saver = useResource('saver')?.saver ?? null;
  const online = useResource('online');
  const r2 = useResource('r2');
  const session = useResource('session');
  const [busy, act] = useAct();

  const [versionOpen, setVersionOpen] = useState(false);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [yamlOpen, setYamlOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [pendingRemote, setPendingRemote] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [legalOpen, setLegalOpen] = useState(false);
  const [resetPasswordOpen, setResetPasswordOpen] = useState(false);

  const [startupPending, setStartupPending] = useState<boolean | null>(null);
  const [saverPending, setSaverPending] = useState<boolean | null>(null);
  const [onlinePending, setOnlinePending] = useState<boolean | null>(null);

  if (!status) return null;

  const versionValue = activeVersionLabel(installations?.installations, installations?.activeInstallationId, config);
  const proxyUrl = config ? savedProxy(config.settings.requestProxyUrl) : '';
  const proxyOn = config ? config.settings.requestProxyEnabled && proxyUrl !== '' : false;
  const proxySupported = config?.supports?.requestProxy ?? true;
  const yamlName = configFileName(config?.path);

  const remoteTunnel = status.managerTunnel;
  const remoteOn = remoteTunnel.mode !== 'off';
  const remoteUrl = publicAddress(remoteTunnel);

  const showSaver = shouldShowSaver(saver);
  const showKeepOnline = shouldShowKeepOnline(online);
  const showCfDisconnect = shouldShowCloudflareDisconnect(r2?.config ?? null, status.tunnel, remoteTunnel);

  const toggleStartup = (next: boolean) => {
    setStartupPending(next);
    act(async () => {
      try {
        await call('PUT', '/api/v1/startup', { autoStartSillyTavern: next });
        refresh('startup');
      } finally { setStartupPending(null); }
    });
  };

  const toggleProxy = (next: boolean) => {
    if (next) { setProxyOpen(true); return; }
    act(async () => {
      await call('PUT', '/api/v1/config', { settings: { requestProxyEnabled: false } });
      refresh('config');
      say(t('settingsview.proxyOff'));
    });
  };

  const setRemote = (next: boolean) => {
    if (next && session?.managerPassword === false) {
      setPendingRemote(true);
      setPasswordOpen(true);
      return;
    }
    act(async () => {
      try {
        await call('PUT', '/api/v1/manager-tunnel', { mode: next ? 'quick' : 'off' });
        say(t(next ? 'settingsview.remoteStmOn' : 'settingsview.remoteStmOff'));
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

  const onPasswordSaved = () => {
    const resumeRemote = pendingRemote;
    setPendingRemote(false);
    setPasswordOpen(false);
    refresh('session');
    if (resumeRemote) setRemote(true);
  };

  const toggleSaver = (next: boolean) => {
    setSaverPending(next);
    act(async () => {
      try {
        await call('PUT', '/api/v1/saver', { enabled: next });
        refresh('saver');
        say(t(next ? 'settingsview.saverOn' : 'settingsview.saverOff'));
      } finally { setSaverPending(null); }
    });
  };

  const toggleKeepOnline = (next: boolean) => {
    setOnlinePending(next);
    act(async () => {
      try {
        await call('PUT', '/api/v1/online', { enabled: next });
        refresh('online');
        say(t(next ? 'settingsview.keepOnlineOn' : 'settingsview.keepOnlineOff'));
      } finally { setOnlinePending(null); }
    });
  };

  const disconnectCloudflare = () => {
    ask({
      title: t('settingsview.cfDisconnectTitle'),
      text: <p>{t('settingsview.cfDisconnectBody')}</p>,
      act: t('settingsview.disconnect'),
      tone: 'bad',
      onYes: () => act(async () => {
        await call('POST', '/api/v1/r2/cloudflare/disconnect');
        refresh('r2');
        say(t('settingsview.cfDisconnected'));
      }),
    });
  };

  const startOver = () => {
    ask({
      title: t('settingsview.resetTitle'),
      text: <p>{t('settingsview.resetBody')}</p>,
      act: t('settingsview.resetAct'),
      tone: 'bad',
      onYes: () => {
        if (session?.managerPassword !== false) {
          setResetPasswordOpen(true);
          return;
        }
        act(async () => {
          try {
            const payload = await call<{ failures?: ReadonlyArray<{ path: string }> }>('POST', '/api/v1/reset', { password: '' });
            const failed = payload.failures?.length ?? 0;
            say(failed > 0 ? t('settingsview.resetPartial', { count: failed }) : t('settingsview.resetDone'));
            window.setTimeout(() => { window.location.reload(); }, failed > 0 ? 3500 : 1200);
          } catch (caught: unknown) {
            if (caught instanceof Refusal && caught.code === 'invalid_password') {
              setResetPasswordOpen(true);
              return;
            }
            throw caught;
          }
        });
      },
    });
  };

  const saverReason = saver ? saverReasonKey(saver) : null;
  const saverHint = saverReason ? `${t('settingsview.saverHint')} ${t(saverReason)}` : t('settingsview.saverHint');

  return <Page t={t} title={t('shell.settings')}>
    <div className="two">
      <section className="stack-s">
        <h2>{t('settingsview.sillytavern')}</h2>
        <div className="card rows">
          <LinkRow label={t('settingsview.version')} value={versionValue} chevron={false} onPress={() => setVersionOpen(true)} />
          {startup
            ? <SwitchRow
              t={t}
              label={t('settingsview.autoStart')}
              on={startupPending ?? startup.startup.autoStartSillyTavern}
              disabled={busy}
              onChange={toggleStartup}
            />
            : <Row t={t} label={t('settingsview.autoStart')} />}
          {config
            ? <SwitchRow
              t={t}
              label={t('settingsview.proxy')}
              {...(proxyOn && proxyUrl ? { note: maskProxy(proxyUrl) } : {})}
              hint={t('settingsview.proxyHint')}
              on={proxyOn}
              disabled={busy || !proxySupported}
              onChange={toggleProxy}
            />
            : <Row t={t} label={t('settingsview.proxy')} hint={t('settingsview.proxyHint')} />}
          <div className="row">
            <button type="button" disabled={!config} onClick={() => setYamlOpen(true)}><b>{yamlName}</b></button>
            <Hint text={t('settingsview.yamlHint')} t={t} />
            <span className="grow" />
            <button type="button" className="mu" disabled={!config} onClick={() => setYamlOpen(true)}>{t('settingsview.open')}</button>
          </div>
        </div>
      </section>

      <section className="stack-s">
        <h2>{t('settingsview.stm')}</h2>
        <div className="card rows">
          <ReplyNotificationRow />
          <SwitchRow
            t={t}
            label={t('settingsview.lightTheme')}
            on={preferences.theme === 'light'}
            onChange={(light) => changePreferences({ theme: light ? 'light' : 'dark' })}
          />
          <LinkRow
            label={t('settingsview.language')}
            value={preferences.locale === 'vi' ? 'Tiếng Việt' : 'English'}
            chevron={false}
            onPress={() => changePreferences({ locale: preferences.locale === 'vi' ? 'en' : 'vi' })}
          />
          <div>
            <SwitchRow
              t={t}
              label={t('settingsview.remoteStm')}
              hint={t('settingsview.remoteStmHint')}
              on={remoteOn}
              disabled={busy}
              onChange={setRemote}
            />
            {remoteOn && remoteUrl ? <AddressLine t={t} url={remoteUrl} /> : null}
            {remoteOn && !remoteUrl && !remoteTunnel.error ? <div style={{ padding: '0 16px 14px' }}><Bar percent={null} /></div> : null}
            {remoteOn && remoteTunnel.error ? <p className="sm tone-bad" role="alert" style={{ padding: '0 16px 14px' }}>{remoteTunnel.error}</p> : null}
          </div>
          {!fromApp || session?.managerPassword ? <LinkRow
            label={t('settingsview.password')}
            value={t('settingsview.change')}
            chevron={false}
            onPress={() => { setPendingRemote(false); setPasswordOpen(true); }}
          /> : null}
          {!fromApp ? <LinkRow
            label={t('settingsview.signOut')}
            danger
            chevron={false}
            onPress={signOut}
          /> : null}
          {showSaver && saver ? <SwitchRow
            t={t}
            label={t('settingsview.saver')}
            hint={saverHint}
            on={saverPending ?? saver.enabled}
            disabled={busy || saver.source === 'environment'}
            onChange={toggleSaver}
          /> : null}
          {showKeepOnline && online ? <SwitchRow
            t={t}
            label={t('settingsview.keepOnline')}
            {...(online.enabled && online.status === 'unreachable' ? { note: t('settingsview.keepOnlineUnreachable'), tone: 'bad' as const } : {})}
            hint={t('settingsview.keepOnlineHint')}
            on={onlinePending ?? online.enabled}
            disabled={busy}
            onChange={toggleKeepOnline}
          /> : null}
        </div>
      </section>

      <section className="stack-s">
        <h2>{t('settingsview.other')}</h2>
        <div className="card rows">
          <LinkRow label={t('logview.title')} onPress={() => go('logs')} />
          {showCfDisconnect ? <LinkRow
            label={t('settingsview.cloudflare')}
            value={t('settingsview.disconnect')}
            chevron={false}
            disabled={busy}
            onPress={disconnectCloudflare}
          /> : null}
          <LinkRow label={t('settingsview.about')} chevron={false} onPress={() => setAboutOpen(true)} />
          <LinkRow label={t('settingsview.reset')} danger chevron={false} disabled={busy} onPress={startOver} />
        </div>
      </section>
    </div>

    {versionOpen ? <VersionSheet onClose={() => setVersionOpen(false)} /> : null}
    {proxyOpen && config ? <ProxySheet initialUrl={config.settings.requestProxyUrl} onClose={() => setProxyOpen(false)} /> : null}
    {yamlOpen && config ? <YamlSheet fileName={yamlName} initial={config.rawYaml} onClose={() => setYamlOpen(false)} /> : null}
    {passwordOpen ? <PasswordSheet onClose={() => { setPendingRemote(false); setPasswordOpen(false); }} onSaved={onPasswordSaved} /> : null}
    {aboutOpen ? <AboutSheet onClose={() => setAboutOpen(false)} onOpenLegal={() => { setAboutOpen(false); setLegalOpen(true); }} /> : null}
    {legalOpen ? <LegalSheet onClose={() => setLegalOpen(false)} t={t} locale={preferences.locale} /> : null}
    {resetPasswordOpen ? <ResetPasswordSheet onClose={() => setResetPasswordOpen(false)} /> : null}
  </Page>;
}
