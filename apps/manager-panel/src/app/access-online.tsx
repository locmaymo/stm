/**
 * Sub-components for AccessScreen: the featured QR card (switching across
 * active sharing ways) and the Online Cloudflare link controls (direct link,
 * Worker fixed link, default selection, show/hide, and custom domain).
 */
import type { MouseEvent } from 'react';
import { Globe, Link2, Wifi } from 'lucide-react';
import type { AccessLinkKind } from '../../../../packages/contracts/src/index.js';
import { QrCode } from '../qr-code.js';
import { AddressLine, Bar, Button, Hint } from './kit.js';
import { useManager } from './manager.js';
import { Choice, SwitchLine } from './parts.js';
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
  onOpenLink,
}: {
  qrWays: readonly ActiveQrWay[];
  currentQr: ActiveQrWay | null;
  onSelectWay: (way: AccessWay) => void;
  lan: boolean;
  lanUrl: string | null;
  lanError: string | null;
  wifiBusy: boolean;
  onToggleWifi: (next: boolean) => void;
  onOpenLink?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
}) {
  const { t } = useManager();
  const options = qrWays.map((way) => ({ id: way.id, label: t(way.labelKey) }));

  return <section className="card rows" aria-label={t('access.qrCardLabel')}>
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
        ) : <span className="sm mu">{t(qrWays[0]?.labelKey ?? 'access.qrPickLabel')}</span>}
        <div className="con-qr-box">
          <QrCode value={currentQr.url} label={currentQr.url} size={196} />
        </div>
        <div className="stack-s">
          <b>{t(currentQr.captionKey)}</b>
        </div>
      </div>
    ) : null}

    <div>
      <SwitchLine
        icon={Wifi}
        title={t('access.wifi')}
        {...(!lanUrl ? { note: t('access.wifiOffline') } : {})}
        hint={t('access.wifiHint')}
        on={lan}
        disabled={wifiBusy || (!lan && !lanUrl)}
        onChange={onToggleWifi}
      />
      {lan && lanUrl && !lanError ? (
        <AddressLine t={t} url={lanUrl} {...(onOpenLink ? { onOpen: onOpenLink } : {})} />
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
  opening,
  canConnectCloudflare,
  waitingCloudflare,
  busy,
  linkBusy,
  onSetPreferred,
  onSetShowFixed,
  onToggleHideDirect,
  onConnectCloudflare,
  onOpenDomainSheet,
  onOpenLink,
}: {
  pub: PublicLinkView;
  pubLinks: VisiblePublicLinks;
  customDomain: string;
  opening: boolean;
  canConnectCloudflare: boolean;
  waitingCloudflare: boolean;
  busy: boolean;
  linkBusy: boolean;
  onSetPreferred: (kind: AccessLinkKind) => void;
  onSetShowFixed: (show: boolean) => void;
  onToggleHideDirect: (hidden: boolean) => void;
  onConnectCloudflare: () => void;
  onOpenDomainSheet: () => void;
  onOpenLink?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
}) {
  const { t } = useManager();
  const onlineLive = pub.wanted && pub.running && !opening && !pub.error;
  const namedUrl = onlineLive && pub.mode === 'named' && customDomain ? `https://${customDomain}` : null;
  const showDirectHeader = pub.mode === 'quick'
    && (pubLinks.showFixed || pub.fixedPending || Boolean(pub.hiddenFixedUrl));
  const linkProps = onOpenLink ? { onOpen: onOpenLink } : {};

  return <>
    {pub.wanted && pub.mode === 'quick' && !opening ? <>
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
          <AddressLine t={t} url={pub.tempUrl} {...linkProps} />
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
            <Hint text={t('access.fixedLinkHint')} t={t} />
            {pubLinks.showFixed && pubLinks.showDirect && pubLinks.preferred === 'fixed' ? (
              <span className="tag tag-go">{t('access.linkDefault')}</span>
            ) : null}
          </span>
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
        {pub.fixedUrl ? <AddressLine t={t} url={pub.fixedUrl} {...linkProps} /> : null}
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
          <span className="line2-words">
            <span className="con-inline-tag">
              <b>{t('access.customDomain')}</b>
              <Hint text={t('access.customDomainHint')} t={t} />
            </span>
            {pub.mode === 'named' && customDomain && !namedUrl ? (
              <span className="sm mu line2-note">{customDomain}</span>
            ) : null}
          </span>
          <span className="grow" />
          <Button size="small" disabled={linkBusy} onClick={onOpenDomainSheet}>
            {pub.mode === 'named' ? t('access.customDomainEdit') : t('access.customDomainSet')}
          </Button>
        </div>
        {namedUrl ? <AddressLine t={t} url={namedUrl} {...linkProps} /> : null}
      </div>
    ) : null}
  </>;
}
