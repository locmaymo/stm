/**
 * Use on another device: big QR card for active ways (Wi-Fi, Tailscale, Online),
 * online toggles with Cloudflare Worker fixed links and Named Tunnel custom
 * domains, synced devices, host address, PIN, and remote sign-out.
 */
import { useMemo, useState, type MouseEvent } from 'react';
import { ExternalLink, Globe, LogOut } from 'lucide-react';
import type { AccessLinkKind } from '../../../../packages/contracts/src/index.js';
import { hasAppChannel, openInApp } from '../app-bridge.js';
import { browserStorage } from '../preferences.js';
import { gatewayEmbedUrl, inLanguage } from './chat-open.js';
import { useConnect } from './connect.js';
import { AddressLine, Bar, Button, Hint, Switch, useTalk } from './kit.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';
import { Badge, Group, Line, Page } from './parts.js';
import { PinSheet } from './password.js';
import { CustomDomainSheet, DevicesGroup } from './access-domain.js';
import { AccessQrCard, OnlineLinksDetails } from './access-online.js';
import {
  activeQrWays,
  isLocalTavernLink,
  pickQrWay,
  readHideDirectLink,
  readSavedCustomDomain,
  resolvePublicLinks,
  saveCustomDomain,
  saveHideDirectLink,
  shownHostAddress,
  tailscaleView,
  visiblePublicLinks,
  wifiAddress,
  type AccessWay,
} from './access-model.js';

const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';

export function AccessScreen() {
  const { t, fail, preferences, status, call } = useManager();
  const { say, ask } = useTalk();
  const { connect, waiting } = useConnect();
  const online = useResource('online');
  const r2 = useResource('r2');

  // Each way runs on its own action lock so a slow tunnel start never blocks Wi-Fi or Tailscale.
  const [wifiBusy, actWifi] = useAct();
  const [tailscaleBusy, actTailscale] = useAct();
  const [linkBusy, actLink] = useAct();
  const [busy, act] = useAct();
  const [opening, setOpening] = useState(false);

  const [selectedWay, setSelectedWay] = useState<AccessWay | null>(null);
  const [pinOpen, setPinOpen] = useState(false);
  const [pendingWay, setPendingWay] = useState<AccessWay | null>(null);
  const [domainSheetOpen, setDomainSheetOpen] = useState(false);
  const [customDomain, setCustomDomain] = useState(() => readSavedCustomDomain(browserStorage()));
  const [hideDirect, setHideDirect] = useState(() => readHideDirectLink(browserStorage()));

  const security = status?.security ?? null;
  const tunnel = status?.tunnel ?? null;
  const lanUrl = security ? wifiAddress(security) : null;
  const tailscale = tailscaleView(security?.tailscale);
  const pub = tunnel ? resolvePublicLinks(tunnel) : null;
  const pubLinks = pub ? visiblePublicLinks(pub, hideDirect) : null;

  const qrWays = useMemo(() => {
    if (!security || !pub || !pubLinks) return [];
    return activeQrWays({
      lan: security.lan,
      lanUrl,
      lanError: security.error,
      tailscale,
      pub,
      publicPrimaryUrl: pubLinks.primaryUrl,
      customDomain,
      opening,
    });
  }, [security, lanUrl, tailscale, pub, pubLinks, customDomain, opening]);

  if (!status || !security || !tunnel || !pub || !pubLinks) return null;

  const currentQr = pickQrWay(qrWays, selectedWay);
  const hostAddress = shownHostAddress(online?.hostAddress);
  const canConnectCloudflare = r2 !== null && r2.config.cloudflare !== null;

  const setWifi = (lan: boolean) => actWifi(async () => {
    await call('PUT', '/api/v1/access/network', { lan });
    say(t(lan ? 'access.wifiOnDone' : 'access.wifiOffDone'));
  });

  const setTailscale = (enabled: boolean) => actTailscale(async () => {
    await call('PUT', '/api/v1/access/tailscale', { enabled });
    say(t(enabled ? 'access.tailscaleOnDone' : 'access.tailscaleOffDone'));
  });

  const setTunnel = (on: boolean) => actLink(async () => {
    setOpening(on);
    try {
      await call('PUT', '/api/v1/tunnel', { mode: on ? 'quick' : 'off' });
      say(t(on ? 'access.onlineOnDone' : 'access.onlineOffDone'));
    } finally {
      setOpening(false);
    }
  });

  const startNamedTunnel = (token: string, domain: string) => actLink(async () => {
    setOpening(true);
    try {
      await call('PUT', '/api/v1/tunnel', { mode: 'named', token });
      saveCustomDomain(domain, browserStorage());
      setCustomDomain(domain);
      setDomainSheetOpen(false);
      say(t('access.customDomainSaved'));
    } finally {
      setOpening(false);
    }
  });

  const switchToAutoLink = () => actLink(async () => {
    setOpening(true);
    try {
      await call('PUT', '/api/v1/tunnel', { mode: 'quick' });
      setDomainSheetOpen(false);
      say(t('access.customDomainCleared'));
    } finally {
      setOpening(false);
    }
  });

  const setPreferredLink = (preferred: AccessLinkKind) => act(async () => {
    await call('PUT', '/api/v1/access/links', {
      target: 'sillyTavern',
      preferred,
      ...(preferred === 'fixed' ? { showFixed: true } : {}),
    });
  });

  const setShowFixedLink = (showFixed: boolean) => act(async () => {
    await call('PUT', '/api/v1/access/links', { target: 'sillyTavern', showFixed });
  });

  const toggleHideDirect = (next: boolean): void => {
    setHideDirect(next);
    saveHideDirectLink(next, browserStorage());
  };

  const requirePinThen = (way: AccessWay, run: () => void): void => {
    if (security.passwordConfigured) { run(); return; }
    setPendingWay(way);
    setPinOpen(true);
  };

  const onPinSaved = (): void => {
    const next = pendingWay;
    setPendingWay(null);
    setPinOpen(false);
    if (next === 'wifi') setWifi(true);
    else if (next === 'tailscale') setTailscale(true);
    else if (next === 'tunnel') setTunnel(true);
  };

  const signOutAll = (): void => {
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

  const tunnelErrorText = pub.error ? fail.of(null, pub.error, t('access.linkFailed')) : null;

  // Inside the Android app, route loopback SillyTavern links through the gateway
  // door so the app opens its single SillyTavern view with tools and session.
  const openAddress = (event: MouseEvent<HTMLAnchorElement>, url: string): void => {
    if (!hasAppChannel() || !isLocalTavernLink(url, status.ports.port, security.port)) return;
    event.preventDefault();
    void call('POST', '/api/v1/access/embed-session')
      .then(() => {
        const embedUrl = inLanguage(gatewayEmbedUrl(window.location.hostname, security.port), preferences.locale);
        openInApp(embedUrl);
      })
      .catch((error: unknown) => {
        say(error instanceof Refusal ? error.message : t('homeview.embedFailed'));
      });
  };

  return <Page title={t('access.title')}>
    <div className="cols cols-even cols-fill">
      <div className="col">
        <AccessQrCard
          qrWays={qrWays}
          currentQr={currentQr}
          onSelectWay={setSelectedWay}
          lan={security.lan}
          lanUrl={lanUrl}
          lanError={security.error}
          wifiBusy={wifiBusy}
          onToggleWifi={(next) => {
            if (next) requirePinThen('wifi', () => setWifi(true));
            else setWifi(false);
          }}
          onOpenLink={openAddress}
        />

        {hostAddress ? (
          <Group title={t('access.hostAddress')}>
            <div>
              <Line icon={Globe} title={t('access.hostAddress')} />
              <AddressLine t={t} url={hostAddress} onOpen={openAddress} />
            </div>
          </Group>
        ) : null}

        <Group title={t('access.securityTitle')}>
          <Line
            icon="sillytavern"
            title={t('access.pin')}
            value={security.passwordConfigured ? t('access.pinSet') : t('access.pinNotSet')}
            onPress={() => { setPendingWay(null); setPinOpen(true); }}
          />
          <Line
            icon={LogOut}
            danger
            title={t('access.signOutAll')}
            disabled={busy}
            onPress={signOutAll}
          />
        </Group>
      </div>

      <div className="col">
        <Group title={t('access.onlineGroup')}>
          <div>
            <div className="row line2">
              <Badge icon="tailscale" />
              <span className="line2-words">
                <span className="con-inline-tag">
                  <span className="line2-title">{t('access.tailscale')}</span>
                  <span className="tag tag-go">{t('access.recommended')}</span>
                </span>
              </span>
              <Hint text={t('access.tailscaleHint')} t={t} />
              <span className="grow" />
              <Switch
                label={t('access.tailscale')}
                on={tailscale.enabled}
                disabled={tailscaleBusy}
                onChange={(next) => {
                  if (next) requirePinThen('tailscale', () => setTailscale(true));
                  else setTailscale(false);
                }}
              />
            </div>
            {tailscale.enabled ? (
              tailscale.ready && tailscale.url ? (
                <AddressLine t={t} url={tailscale.url} onOpen={openAddress} />
              ) : (
                <div className="con-sub">
                  <ol className="con-steps">
                    <li>{t('access.tailscaleStepDownload')}</li>
                    <li>{t('access.tailscaleStepSignIn')}</li>
                  </ol>
                  <div className="con-step-actions">
                    <a
                      className="btn btn-small con-link-btn"
                      href={TAILSCALE_DOWNLOAD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink size={15} aria-hidden="true" />
                      {t('access.tailscaleDownload')}
                    </a>
                  </div>
                </div>
              )
            ) : null}
          </div>

          <div>
            <div className="row line2">
              <Badge icon="cloudflare" />
              <span className="line2-words">
                <span className="line2-title">{t('access.online')}</span>
                {pub.mode === 'named' && pub.running && !opening ? (
                  <span className="sm tone-ok line2-note">{t('access.customDomainRunning')}</span>
                ) : null}
              </span>
              <Hint text={t('access.onlineHint')} t={t} />
              <span className="grow" />
              <Switch
                label={t('access.online')}
                on={pub.wanted || opening}
                disabled={linkBusy}
                onChange={(next) => {
                  if (next) requirePinThen('tunnel', () => setTunnel(true));
                  else setTunnel(false);
                }}
              />
            </div>

            {pub.opening || opening ? (
              <div className="con-sub" role="status">
                <Bar percent={null} />
                <span className="sm mu">{t('access.openingLink')}</span>
              </div>
            ) : null}

            {tunnelErrorText && !opening ? (
              <div className="line con-sub">
                <p className="sm tone-bad grow" role="alert">{tunnelErrorText}</p>
                <Button
                  size="small"
                  disabled={linkBusy}
                  onClick={() => requirePinThen('tunnel', () => setTunnel(true))}
                >
                  {t('access.retry')}
                </Button>
              </div>
            ) : null}

            <OnlineLinksDetails
              pub={pub}
              pubLinks={pubLinks}
              customDomain={customDomain}
              opening={opening}
              canConnectCloudflare={canConnectCloudflare}
              waitingCloudflare={waiting === 'cloudflare'}
              busy={busy}
              linkBusy={linkBusy}
              onSetPreferred={setPreferredLink}
              onSetShowFixed={setShowFixedLink}
              onToggleHideDirect={toggleHideDirect}
              onConnectCloudflare={() => connect('cloudflare', 'links')}
              onOpenDomainSheet={() => setDomainSheetOpen(true)}
              onOpenLink={openAddress}
            />
          </div>
        </Group>

        <DevicesGroup liveDevices={status.devices} r2Config={r2?.config ?? null} />
      </div>
    </div>

    {pinOpen ? (
      <PinSheet
        onClose={() => { setPendingWay(null); setPinOpen(false); }}
        onSaved={onPinSaved}
        {...(pendingWay ? { title: t('access.pinRequiredTitle'), submitLabel: t('access.pinRequiredSave') } : {})}
      />
    ) : null}

    {domainSheetOpen ? (
      <CustomDomainSheet
        isNamed={pub.mode === 'named'}
        initialDomain={customDomain}
        busy={linkBusy}
        onClose={() => setDomainSheetOpen(false)}
        onStartNamed={startNamedTunnel}
        onUseAuto={switchToAutoLink}
      />
    ) : null}
  </Page>;
}
