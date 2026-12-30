import { useState } from 'react';
import { useConnect } from './connect.js';
import { AddressLine, Bar, Button, Hint, LinkRow, Page, Row, SwitchRow, useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { PinSheet } from './password.js';
import { resolvePublicLinks, shownHostAddress, tailscaleView, wifiAddress, type AccessWay } from './access-model.js';

const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';

export function AccessScreen({ back }: { back: () => void }) {
  const { t, status, call } = useManager();
  const { say, ask } = useTalk();
  const { connect, waiting } = useConnect();
  const online = useResource('online');
  const r2 = useResource('r2');
  // Each way on its own: a link takes seconds to open, and the others need not wait for it.
  const [wifiBusy, actWifi] = useAct();
  const [tailscaleBusy, actTailscale] = useAct();
  const [linkBusy, actLink] = useAct();
  const [opening, setOpening] = useState(false);
  const [busy, act] = useAct();
  const [pinOpen, setPinOpen] = useState(false);
  const [pendingWay, setPendingWay] = useState<AccessWay | null>(null);

  if (!status) return null;
  const { security, tunnel } = status;
  const lanUrl = wifiAddress(security);
  const tailscale = tailscaleView(security.tailscale);
  const pub = resolvePublicLinks(tunnel);
  const hostAddress = shownHostAddress(online?.hostAddress);
  const canConnectCloudflare = r2 !== null && r2.config.cloudflare !== null;

  const setWifi = (lan: boolean) => actWifi(async () => {
    await call('PUT', '/api/v1/access/network', { lan });
  });
  const setTailscale = (enabled: boolean) => actTailscale(async () => {
    await call('PUT', '/api/v1/access/tailscale', { enabled });
  });
  const setTunnel = (on: boolean) => actLink(async () => {
    setOpening(on);
    try { await call('PUT', '/api/v1/tunnel', { mode: on ? 'quick' : 'off' }); } finally { setOpening(false); }
  });
  const showFixedLink = () => act(async () => {
    await call('PUT', '/api/v1/access/links', { target: 'sillyTavern', showFixed: true });
  });

  const requirePinThen = (way: AccessWay, run: () => void) => {
    if (security.passwordConfigured) { run(); return; }
    setPendingWay(way);
    setPinOpen(true);
  };

  const onPinSaved = () => {
    const next = pendingWay;
    setPendingWay(null);
    setPinOpen(false);
    if (next === 'wifi') setWifi(true);
    else if (next === 'tailscale') setTailscale(true);
    else if (next === 'tunnel') setTunnel(true);
  };

  const signOutAll = () => {
    ask({
      title: t('access.signOutAllTitle'),
      text: <p>{t('access.signOutAllBody')}</p>,
      act: t('access.signOutAllAct'),
      tone: 'bad',
      onYes: () => act(async () => {
        await call('DELETE', '/api/v1/access/sessions');
        say(t('access.signedOutAll'));
      }),
    });
  };

  return <Page t={t} title={t('access.title')} back={back}>
    <div className="two">
      <section className="card">
        <SwitchRow
          t={t}
          tall
          label={t('access.wifi')}
          note={lanUrl ? t('access.wifiWho') : t('access.wifiOffline')}
          hint={t('access.wifiHint')}
          on={security.lan}
          disabled={wifiBusy || (!security.lan && !lanUrl)}
          onChange={(next) => {
            if (next) requirePinThen('wifi', () => setWifi(true));
            else setWifi(false);
          }}
        />
        {security.lan && lanUrl ? <AddressLine t={t} url={lanUrl} /> : null}
        {security.error ? <p className="sm tone-bad" role="alert" style={{ padding: '0 16px 14px' }}>{security.error}</p> : null}
      </section>

      <section className="card">
        <SwitchRow
          t={t}
          tall
          label={t('access.tailscale')}
          note={t('access.tailscaleWho')}
          hint={t('access.tailscaleHint')}
          on={tailscale.enabled}
          disabled={tailscaleBusy}
          onChange={(next) => {
            if (next) requirePinThen('tailscale', () => setTailscale(true));
            else setTailscale(false);
          }}
        />
        {tailscale.enabled ? (
          tailscale.ready && tailscale.url
            ? <AddressLine t={t} url={tailscale.url} />
            : <div className="stack-s" style={{ padding: '0 16px 14px' }}>
              <p className="sm mu">{t('access.tailscaleSetup')}</p>
              <a className="sm" href={TAILSCALE_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">{t('access.tailscaleDownload')}</a>
            </div>
        ) : null}
      </section>

      <section className="card">
        <SwitchRow
          t={t}
          tall
          label={t('access.public')}
          note={t('access.publicWho')}
          hint={t('access.publicHint')}
          on={pub.wanted}
          disabled={linkBusy}
          onChange={(next) => {
            if (next) requirePinThen('tunnel', () => setTunnel(true));
            else setTunnel(false);
          }}
        />
        {pub.wanted && pub.tempUrl ? <AddressLine t={t} url={pub.tempUrl} /> : null}
        {pub.opening || opening ? <div className="stack-s" style={{ padding: '0 16px 14px' }}>
          <Bar percent={null} />
          <p className="sm mu">{t('access.openingLink')}</p>
        </div> : null}
        {pub.error && !opening ? <div className="line" style={{ padding: '0 16px 14px' }}>
          <p className="sm tone-bad grow" role="alert">{t('access.linkFailed')}</p>
          <Button size="small" disabled={linkBusy} onClick={() => requirePinThen('tunnel', () => setTunnel(true))}>{t('access.retry')}</Button>
        </div> : null}
        {pub.wanted ? <div style={{ position: 'relative', borderTop: '1px solid var(--border)' }}>
          <div className="row" style={{ minHeight: 52, paddingRight: 12 }}>
            <span style={{ fontWeight: 500 }}>{t('access.fixedLink')}</span>
            <Hint text={t('access.fixedLinkHint')} t={t} />
            <span className="grow" />
            {pub.hiddenFixedUrl && !pub.fixedUrl ? (
              <Button size="small" disabled={busy} onClick={showFixedLink}>{t('access.showFixedLink')}</Button>
            ) : !pub.fixedUrl && !pub.fixedPending && canConnectCloudflare ? (
              <Button size="small" disabled={waiting === 'cloudflare'} onClick={() => connect('cloudflare', 'links')}>{t('access.connectCloudflare')}</Button>
            ) : null}
          </div>
          {pub.fixedUrl ? <AddressLine t={t} url={pub.fixedUrl} /> : null}
          {pub.fixedPending ? <div className="stack-s" style={{ padding: '0 16px 14px' }}>
            <Bar percent={null} />
            <p className="sm mu">{t('access.creatingFixedLink')}</p>
          </div> : null}
        </div> : null}
      </section>

      {hostAddress ? <section className="card">
        <Row t={t} label={t('access.hostAddress')} />
        <AddressLine t={t} url={hostAddress} />
      </section> : null}

      <section className="card rows">
        <LinkRow
          label={t('access.pin')}
          value={security.passwordConfigured ? t('access.pinSet') : t('access.pinNotSet')}
          onPress={() => { setPendingWay(null); setPinOpen(true); }}
        />
        <LinkRow
          label={t('access.signOutAll')}
          danger
          chevron={false}
          disabled={busy}
          onPress={signOutAll}
        />
      </section>
    </div>

    {pinOpen ? <PinSheet onClose={() => { setPendingWay(null); setPinOpen(false); }} onSaved={onPinSaved} /> : null}
  </Page>;
}
