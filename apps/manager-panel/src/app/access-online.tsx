/**
 * Sub-components for AccessScreen: the featured QR card (switching across
 * active sharing ways) and the Online Cloudflare link controls (direct link,
 * Worker fixed link, default selection, show/hide, and custom domain).
 */
import { Copy, Globe, Link2, Wifi } from 'lucide-react';
import type { AccessLinkKind } from '../../../../packages/contracts/src/index.js';
import { QrCode } from '../qr-code.js';
import { AddressLine, Bar, Button, copyText, Hint, useTalk } from './kit.js';
import { useManager } from './manager.js';
import { Badge, Choice, SwitchLine } from './parts.js';
import type { AccessWay, ActiveQrWay, PublicLinkView, VisiblePublicLinks } from './access-model.js';

export function AccessQrCard({
  qrWays,
  currentQr,
  onSelectWay,
  lan,
  lanUrl,
  lanError,
  wifiBusy,
  onToggleWifi,
  pubWanted,
  linkBusy,
  onTurnOnOnline,
}: {
  qrWays: readonly ActiveQrWay[];
  currentQr: ActiveQrWay | null;
  onSelectWay: (way: AccessWay) => void;
  lan: boolean;
  lanUrl: string | null;
  lanError: string | null;
  wifiBusy: boolean;
  onToggleWifi: (next: boolean) => void;
  pubWanted: boolean;
  linkBusy: boolean;
  onTurnOnOnline: () => void;
}) {
  const { t } = useManager();
  const { say } = useTalk();
  const options = qrWays.map((way) => ({ id: way.id, label: t(way.labelKey) }));

  const copyCurrent = (): void => {
    if (!currentQr) return;
    void copyText(currentQr.url).then((ok) => say(ok ? t('kit.copied') : t('kit.copyFailed')));
  };

  return <section className="card" aria-label={t('access.qrCardLabel')}>
    {currentQr ? (
      <div className="con-qr-card">
        {qrWays.length > 1 ? (
          <div className="con-qr-pick">
            <Choice<AccessWay>
              small
              label={t('access.qrPickLabel')}
              value={currentQr.id}
              options={options}
              onPick={onSelectWay}
            />
          </div>
        ) : null}
        <div className="con-qr-box">
          <QrCode value={currentQr.url} label={currentQr.url} size={196} />
        </div>
        <div className="stack-s">
          <b>{t(currentQr.captionKey)}</b>
        </div>
        <div className="con-addr">
          <a
            className="con-addr-text"
            href={currentQr.url}
            target="_blank"
            rel="noopener noreferrer"
            title={currentQr.url}
          >
            {currentQr.url}
          </a>
          <Button size="small" onClick={copyCurrent}>
            <Copy size={16} aria-hidden="true" />
            {t('kit.copy')}
          </Button>
        </div>
      </div>
    ) : (
      <div className="card-pad">
        <div className="line">
          <Badge icon={lanUrl ? Wifi : 'cloudflare'} />
          <div className="grow">
            <b>{lanUrl ? t('access.wifiOffTitle') : t('access.noNetworkTitle')}</b>
          </div>
        </div>
        {lanUrl ? (
          <Button tone="go" full disabled={wifiBusy} onClick={() => onToggleWifi(true)}>
            {t('access.wifiTurnOn')}
          </Button>
        ) : !pubWanted ? (
          <Button tone="go" full disabled={linkBusy} onClick={onTurnOnOnline}>
            {t('access.onlineTurnOn')}
          </Button>
        ) : null}
      </div>
    )}

    <div className="con-foot">
      <SwitchLine
        icon={Wifi}
        title={t('access.wifi')}
        {...(!lanUrl ? { note: t('access.wifiOffline') } : {})}
        hint={t('access.wifiHint')}
        on={lan}
        disabled={wifiBusy || (!lan && !lanUrl)}
        onChange={onToggleWifi}
      />
      {lan && lanUrl && currentQr?.id !== 'wifi' ? (
        <AddressLine t={t} url={lanUrl} />
      ) : null}
      {lanError ? (
        <p className="sm tone-bad con-sub" role="alert">{lanError}</p>
      ) : null}
    </div>
  </section>;
}

export function OnlineLinksDetails({
  pub,
  pubLinks,
  customDomain,
  canConnectCloudflare,
  waitingCloudflare,
  busy,
  linkBusy,
  onSetPreferred,
  onSetShowFixed,
  onToggleHideDirect,
  onConnectCloudflare,
  onOpenDomainSheet,
}: {
  pub: PublicLinkView;
  pubLinks: VisiblePublicLinks;
  customDomain: string;
  canConnectCloudflare: boolean;
  waitingCloudflare: boolean;
  busy: boolean;
  linkBusy: boolean;
  onSetPreferred: (kind: AccessLinkKind) => void;
  onSetShowFixed: (show: boolean) => void;
  onToggleHideDirect: (hidden: boolean) => void;
  onConnectCloudflare: () => void;
  onOpenDomainSheet: () => void;
}) {
  const { t } = useManager();
  const namedUrl = pub.mode === 'named' && pub.running && customDomain ? `https://${customDomain}` : null;
  const showDirectHeader = pub.mode === 'quick'
    && (pubLinks.showFixed || pub.fixedPending || Boolean(pub.hiddenFixedUrl));

  return <>
    {namedUrl ? <AddressLine t={t} url={namedUrl} /> : null}

    {pub.wanted && pub.mode === 'quick' ? <>
      {pubLinks.showDirect && pub.tempUrl ? (
        <div className="con-link-block">
          {showDirectHeader ? (
            <div className="con-link-head">
              <span className="con-link-label">{t('access.directLink')}</span>
              <Hint text={t('access.directLinkHint')} t={t} />
              {pubLinks.showFixed && pubLinks.preferred === 'tunnel' ? (
                <span className="tag tag-go">{t('access.linkDefault')}</span>
              ) : null}
              <span className="grow" />
              <span className="con-link-actions">
                {pubLinks.showFixed && pubLinks.preferred !== 'tunnel' ? (
                  <Button size="small" tone="text" disabled={busy} onClick={() => onSetPreferred('tunnel')}>
                    {t('access.setDefault')}
                  </Button>
                ) : null}
                {pubLinks.canHideDirect ? (
                  <Button size="small" tone="text" onClick={() => onToggleHideDirect(true)}>
                    {t('access.hideLink')}
                  </Button>
                ) : null}
              </span>
            </div>
          ) : null}
          <AddressLine t={t} url={pub.tempUrl} />
        </div>
      ) : pub.tempUrl && pubLinks.showFixed ? (
        <div className="con-link-head">
          <span className="con-link-label">{t('access.directLink')}</span>
          <span className="sm mu">{t('access.linkHidden')}</span>
          <span className="grow" />
          <Button size="small" tone="text" onClick={() => onToggleHideDirect(false)}>
            {t('access.showLink')}
          </Button>
        </div>
      ) : null}

      <div className="con-sub-sep">
        <div className="con-sub-head">
          <Link2 size={18} className="mu" aria-hidden="true" />
          <span className="con-inline-tag">
            <b>{t('access.fixedLink')}</b>
            {pubLinks.showFixed && pubLinks.showDirect && pubLinks.preferred === 'fixed' ? (
              <span className="tag tag-go">{t('access.linkDefault')}</span>
            ) : null}
          </span>
          <Hint text={t('access.fixedLinkHint')} t={t} />
          <span className="grow" />
          {pub.fixedUrl ? (
            <span className="con-link-actions">
              {pubLinks.showDirect && pubLinks.preferred !== 'fixed' ? (
                <Button size="small" tone="text" disabled={busy} onClick={() => onSetPreferred('fixed')}>
                  {t('access.setDefault')}
                </Button>
              ) : null}
              {pubLinks.canHideFixed ? (
                <Button size="small" tone="text" disabled={busy} onClick={() => onSetShowFixed(false)}>
                  {t('access.hideLink')}
                </Button>
              ) : null}
            </span>
          ) : pub.hiddenFixedUrl ? (
            <Button size="small" disabled={busy} onClick={() => onSetShowFixed(true)}>
              {t('access.showLink')}
            </Button>
          ) : !pub.fixedPending && canConnectCloudflare ? (
            <Button size="small" disabled={waitingCloudflare} onClick={onConnectCloudflare}>
              {t('access.connectCloudflare')}
            </Button>
          ) : null}
        </div>
        {pub.fixedUrl ? <AddressLine t={t} url={pub.fixedUrl} /> : null}
        {pub.fixedPending ? (
          <div className="con-sub" role="status">
            <Bar percent={null} />
            <span className="sm mu">{t('access.creatingFixedLink')}</span>
          </div>
        ) : null}
      </div>
    </> : null}

    {pub.wanted ? (
      <div className="con-sub-sep">
        <div className="con-sub-head">
          <Globe size={18} className="mu" aria-hidden="true" />
          <span className="grow">
            <b>{t('access.customDomain')}</b>
            {pub.mode === 'named' && customDomain ? (
              <><br /><span className="sm mu">{customDomain}</span></>
            ) : null}
          </span>
          <Hint text={t('access.customDomainHint')} t={t} />
          <Button size="small" disabled={linkBusy} onClick={onOpenDomainSheet}>
            {pub.mode === 'named' ? t('access.customDomainEdit') : t('access.customDomainSet')}
          </Button>
        </div>
      </div>
    ) : null}
  </>;
}
