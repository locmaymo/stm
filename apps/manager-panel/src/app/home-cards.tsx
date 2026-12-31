/**
 * The cards above the hero, at most two at once, and the one inside it.
 */
import { useEffect, useRef, useState } from 'react';
import { CircleArrowUp } from 'lucide-react';
import { formatBytes, type Job, type LegalReview, type ManagerRelease } from '../../../../packages/contracts/src/index.js';
import { legalRevision } from '../../../../packages/legal/src/index.js';
import { appFeatures, updateApp, type AppUpdateEvent } from '../app-bridge.js';
import type { CloudProvider } from '../cloud-connect.js';
import { useConnect } from './connect.js';
import { providerDisplayName, type HomeNotice, type InstallWork } from './home-model.js';
import { Bar, Button, Icon, Notice, useEasedPercent, useTalk } from './kit.js';
import { Refusal, useAct, useManager } from './manager.js';
import { Badge } from './parts.js';
import { useRestore } from './restore.js';
import type { Place } from './shell.js';
import { useInstall } from './version.js';

export interface HomeNoticeCardProps {
  readonly notice: HomeNotice;
  readonly go: (place: Place) => void;
  readonly onDismissWentBack: (id: string) => void;
  readonly onDismissManagerRelease: (version: string) => void;
  readonly onDismissTavern: (version: string) => void;
}

export function HomeNoticeCard({ notice, go, onDismissWentBack, onDismissManagerRelease, onDismissTavern }: HomeNoticeCardProps) {
  switch (notice.kind) {
    case 'reconnect':
      return <ReconnectNotice provider={notice.provider} />;
    case 'wentBack':
      return <WentBackNotice message={notice.message} onDismiss={() => onDismissWentBack(notice.id)} />;
    case 'operation':
      return <OperationNotice job={notice.job} />;
    case 'device':
      return <DeviceAheadNotice name={notice.name} subtitle={notice.subtitle} device={notice.device} />;
    case 'ephemeral':
      return <EphemeralNotice canConnectDrive={notice.canConnectDrive} go={go} />;
    case 'legal':
      return <LegalNotice legal={notice.legal} />;
    case 'stmUpdate':
      return <StmUpdateNotice release={notice.release} onDismiss={() => onDismissManagerRelease(notice.release.version)} />;
    case 'tavernUpdate':
      return <TavernUpdateNotice version={notice.version} onDismiss={() => onDismissTavern(notice.version)} />;
  }
}

function ReconnectNotice({ provider }: { provider: CloudProvider }) {
  const { t } = useManager();
  const { connect, waiting } = useConnect();
  return <Notice
    tone="bad"
    lead={<Badge icon={provider === 'google' ? 'drive' : 'cloudflare'} />}
    title={t('homeview.noticeBackupStopped')}
    note={t('homeview.noticeBackupReconnect', { provider: providerDisplayName(provider) })}
    action={
      <Button tone="go" disabled={waiting !== null} onClick={() => connect(provider, 'backup')}>
        {t('homeview.reconnect')}
      </Button>
    }
  />;
}

/** A version being made ready, inside the hero. */
export function InstallProgress({ work, running }: { work: InstallWork; running: boolean }) {
  const { t, call, stepText } = useManager();
  const [stopping, act] = useAct();
  const { progress, job, target, stoppable } = work;
  const eased = useEasedPercent(Number.isFinite(progress.progress) ? Math.min(100, Math.max(0, progress.progress)) : null);
  const percent = eased === null ? null : Math.round(eased);
  return <div className="hero-work" role="status">
    <div className="line">
      <b className="grow">{target ? t('homeview.preparingVersion', { version: target }) : t('homeview.preparingUpdate')}</b>
      {percent !== null ? <span className="mu nums">{percent}%</span> : null}
      {stoppable && job ? <Button size="small" disabled={stopping} onClick={() => act(async () => { await call('POST', `/api/v1/jobs/${encodeURIComponent(job.id)}/cancel`); })}>{t('homeview.cancel')}</Button> : null}
    </div>
    <Bar percent={percent} />
    <span className="sm mu">{running ? t('homeview.stillUsable') : stepText(progress)}</span>
  </div>;
}

function TavernUpdateNotice({ version, onDismiss }: { version: string; onDismiss: () => void }) {
  const { t } = useManager();
  const { say } = useTalk();
  const install = useInstall();
  const [busy, act] = useAct();
  return <Notice
    lead={<Badge icon="sillytavern" />}
    title={t('homeview.tavernUpdateTitle', { version })}
    action={<span className="line" style={{ gap: 4 }}>
      <Button size="small" tone="go" disabled={busy} onClick={() => act(async () => {
        await install('latest');
        say(t('version.preparingOne', { version }));
      })}><CircleArrowUp size={17} aria-hidden="true" />{t('homeview.update')}</Button>
      <button type="button" className="btn-icon" aria-label={t('homeview.later')} onClick={onDismiss}><Icon name="close" size={20} /></button>
    </span>}
  />;
}

function WentBackNotice({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const { t } = useManager();
  return <Notice
    tone="bad"
    lead={<Badge icon="sillytavern" />}
    title={t('version.wentBackTitle')}
    note={message}
    action={
      <button type="button" className="btn-icon" aria-label={t('kit.close')} onClick={onDismiss}>
        <Icon name="close" size={20} />
      </button>
    }
  />;
}

function OperationNotice({ job }: { job: Job }) {
  const { t, call, stepText } = useManager();
  const [stopping, act] = useAct();
  const percent = Number.isFinite(job.progress) ? Math.min(100, Math.max(0, Math.round(job.progress))) : null;
  const stop = () => {
    act(async () => {
      await call('POST', `/api/v1/jobs/${encodeURIComponent(job.id)}/cancel`);
    });
  };
  return <div className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }} role="status">
    <div className="line">
      <b className="grow">{stepText(job)}</b>
      {percent !== null ? <span className="mu nums">{percent}%</span> : null}
      <Button size="small" disabled={stopping} onClick={stop}>{t('homeview.cancel')}</Button>
    </div>
    <Bar percent={percent} />
  </div>;
}

function DeviceAheadNotice({ name, subtitle, device }: { name: string; subtitle: string; device: Extract<HomeNotice, { kind: 'device' }>['device'] }) {
  const { t, call, refresh } = useManager();
  const { open } = useRestore();
  const [busy, act] = useAct();
  const title = device.relation === 'both'
    ? t('homeview.deviceBothTitle', { name })
    : t('homeview.deviceAheadTitle', { name });
  return <Notice
    title={title}
    note={subtitle}
    action={<div className="line" style={{ gap: 4 }}>
      <Button tone="go" onClick={() => open({ kind: 'device', device })}>
        {t('homeview.takeDevice')}
      </Button>
      <button type="button" className="btn-icon" aria-label={t('homeview.deviceLater')} disabled={busy} onClick={() => act(async () => {
        await call('POST', `/api/v1/devices/${encodeURIComponent(device.id)}/later`);
        refresh('health');
      })}>
        <Icon name="close" size={20} />
      </button>
    </div>}
  />;
}

function EphemeralNotice({ canConnectDrive, go }: { canConnectDrive: boolean; go: (place: Place) => void }) {
  const { t } = useManager();
  const { connect, waiting } = useConnect();
  return <Notice
    title={t('homeview.ephemeralTitle')}
    note={t('homeview.ephemeralNote')}
    action={canConnectDrive
      ? <Button tone="go" disabled={waiting !== null} onClick={() => connect('google', 'backup')}>{t('homeview.connectDrive')}</Button>
      : <Button tone="go" onClick={() => go('data')}>{t('homeview.setUpBackup')}</Button>}
  />;
}

function LegalNotice({ legal }: { legal: LegalReview }) {
  const { t, preferences, call, refresh } = useManager();
  const { ask, say } = useTalk();
  const [busy, act] = useAct();
  const openReview = () => {
    const notes = legalRevision(preferences.locale);
    ask({
      title: t('homeview.termsTitle'),
      text: <div className="stack-s">
        <p>{notes.summary}</p>
        {notes.changes.length > 0 ? (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {notes.changes.map((line, index) => <li key={index} className="sm mu">{line}</li>)}
          </ul>
        ) : null}
      </div>,
      act: t('homeview.termsAgree'),
      tone: 'go',
      onYes: () => {
        act(async () => {
          await call('POST', '/api/v1/legal/acknowledge', { accepted: true, revision: legal.effective });
          refresh('legal');
          say(t('homeview.termsAccepted'));
        });
      },
    });
  };
  return <Notice
    title={t('homeview.termsTitle')}
    note={t('homeview.termsNote', { revision: legal.revision })}
    action={<Button disabled={busy} onClick={openReview}>{t('homeview.termsReview')}</Button>}
  />;
}

function StmUpdateNotice({ release, onDismiss }: { release: ManagerRelease; onDismiss: () => void }) {
  const { t } = useManager();
  const { say } = useTalk();
  const [canAppUpdate, setCanAppUpdate] = useState(false);
  const [updateEvent, setUpdateEvent] = useState<AppUpdateEvent | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    void appFeatures().then((features) => { if (live) setCanAppUpdate(features.appUpdate === true); });
    return () => {
      live = false;
      abort.current?.abort();
    };
  }, []);

  const downloading = updateEvent !== null && updateEvent.state !== 'failed' && updateEvent.state !== 'canceled';

  const startUpdate = () => {
    if (!canAppUpdate) {
      window.open(release.url, '_blank', 'noopener,noreferrer');
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setUpdateEvent({ state: 'progress', received: 0, total: -1 });
    void updateApp(release.version, setUpdateEvent, controller.signal).then((ended) => {
      if (abort.current === controller) abort.current = null;
      if (ended?.state === 'failed') {
        setUpdateEvent(null);
        say(t('homeview.stmUpdateFailed'));
        return;
      }
      setUpdateEvent(ended?.state === 'canceled' ? null : ended);
    }).catch((error: unknown) => {
      setUpdateEvent(null);
      say(error instanceof Refusal ? error.message : t('homeview.stmUpdateFailed'));
    });
  };

  if (downloading && updateEvent) {
    const known = updateEvent.state === 'progress' && updateEvent.total > 0;
    const percent = known ? Math.min(100, Math.round((updateEvent.received / updateEvent.total) * 100)) : null;
    const statusText = updateEvent.state === 'permission'
      ? t('homeview.stmUpdatePermission')
      : updateEvent.state === 'installing'
        ? t('homeview.stmUpdateInstalling')
        : known
          ? t('homeview.stmUpdateDownloading', { done: formatBytes(updateEvent.received), total: formatBytes(updateEvent.total) })
          : t('homeview.stmUpdateStarting');
    return <div className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }} role="status">
      <div className="line">
        <Badge icon="stm" />
        <b className="grow">{t('homeview.stmUpdateTitle', { version: release.version })}</b>
        {updateEvent.state === 'progress' ? (
          <Button size="small" onClick={() => abort.current?.abort()}>{t('homeview.cancel')}</Button>
        ) : null}
      </div>
      <Bar percent={percent} />
      <p className="sm mu">{statusText}</p>
    </div>;
  }

  return <Notice
    lead={<Badge icon="stm" />}
    title={t('homeview.stmUpdateTitle', { version: release.version })}
    action={
      <div className="line" style={{ gap: 4 }}>
        <Button tone="go" onClick={startUpdate}>{t('homeview.stmUpdateAction')}</Button>
        <button type="button" className="btn-icon" aria-label={t('kit.close')} onClick={onDismiss}>
          <Icon name="close" size={20} />
        </button>
      </div>
    }
  />;
}
