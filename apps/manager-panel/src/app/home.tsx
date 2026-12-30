/**
 * The overview: SillyTavern's state, the three places that matter most, and at
 * most two timely notices above them.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Job, ProcessState } from '../../../../packages/contracts/src/index.js';
import { isInstallWentBack } from '../install-ui.js';
import { browserStorage } from '../preferences.js';
import { readDismissedManagerRelease, saveDismissedManagerRelease } from '../updates.js';
import { openSillyTavern } from './chat-open.js';
import { HomeNoticeCard } from './home-cards.js';
import {
  selectAccessRow, selectBackupRow, selectHomeNotices, selectProcessHero, selectVersionRow,
  type OptimisticProcess,
} from './home-model.js';
import { Button, LinkRow, Mark, useTalk } from './kit.js';
import { Refusal, useManager, useResource } from './manager.js';
import type { Place } from './shell.js';
import { clearRememberedInstallJob, peekRememberedInstallJob, rememberInstallJob, VersionSheet } from './version.js';

export function HomeScreen({ go }: { go: (place: Place) => void }) {
  const { t, fail, preferences, status, archives, call, refresh, stepText } = useManager();
  const { say } = useTalk();
  const installations = useResource('installations');
  const versions = useResource('versions');
  const health = useResource('health');
  const r2 = useResource('r2');
  const profiles = useResource('profiles');
  const legal = useResource('legal');
  const update = useResource('update');

  const [optimistic, setOptimistic] = useState<OptimisticProcess>(null);
  const [openingChat, setOpeningChat] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [dismissedManager, setDismissedManager] = useState<string | null>(() => readDismissedManagerRelease(browserStorage()));
  const [reachedStartJobId, setReachedStartJobId] = useState<string | null>(null);
  const [wentBack, setWentBack] = useState<{ readonly id: string; readonly message: string } | null>(null);
  const [dismissedWentBackId, setDismissedWentBackId] = useState<string | null>(null);
  const optimisticRef = useRef<OptimisticProcess>(null);
  optimisticRef.current = optimistic;

  // Clear optimistic process state once the server reports the requested transition.
  const serverProcessStatus = status?.process.status ?? null;
  useEffect(() => {
    if (optimistic === 'stopping' && (serverProcessStatus === 'stopping' || serverProcessStatus === 'stopped')) setOptimistic(null);
    if (optimistic === 'starting' && (serverProcessStatus === 'starting' || serverProcessStatus === 'running')) setOptimistic(null);
  }, [optimistic, serverProcessStatus]);

  // Track whether the active installation job has reached SillyTavern startup
  // (after which Stop is hidden) and watch for an automatic rollback when it ends.
  const activeInstallJob = status?.install ?? null;
  const activeInstallJobId = activeInstallJob?.id ?? null;
  const activeInstallStepCode = activeInstallJob?.stepCode;

  useEffect(() => {
    if (activeInstallJobId && activeInstallStepCode === 'job.startingSillyTavern') {
      setReachedStartJobId(activeInstallJobId);
    }
  }, [activeInstallJobId, activeInstallStepCode]);

  useEffect(() => {
    if (activeInstallJobId) {
      rememberInstallJob(activeInstallJobId);
      setWentBack(null);
      return undefined;
    }
    const trackedId = peekRememberedInstallJob();
    if (!trackedId) return undefined;
    let cancelled = false;
    clearRememberedInstallJob(trackedId);
    void call<Job>('GET', `/api/v1/jobs/${encodeURIComponent(trackedId)}`)
      .then((job) => {
        if (cancelled) return;
        if (isInstallWentBack(undefined, job)) {
          setWentBack({ id: job.id, message: stepText(job) });
        } else if (job.state === 'failed') {
          say(fail.of(undefined, job.error, t('version.switchFailed')));
        } else if (job.state === 'succeeded') {
          refresh('installations', 'versions');
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [activeInstallJobId, call, fail, refresh, say, stepText, t]);

  // Also notice `install.wentBack` if reported directly on an installation record.
  const installationWentBack = useMemo(() => {
    if (!installations) return null;
    const found = installations.installations.find((item) => isInstallWentBack(item, null));
    if (!found || found.id === dismissedWentBackId) return null;
    return { id: found.id, message: stepText(found) };
  }, [dismissedWentBackId, installations, stepText]);

  const activeWentBack = wentBack && wentBack.id !== dismissedWentBackId ? wentBack : installationWentBack;

  if (!status) return null;

  const hero = selectProcessHero(status.process, optimistic, { t, fail });
  const accessRow = selectAccessRow(status, t);
  const backupRow = selectBackupRow(health, { t, locale: preferences.locale, fail });
  const versionRow = selectVersionRow(installations, versions?.versions ?? null, t);

  const notices = selectHomeNotices({
    status,
    installations,
    health,
    r2,
    legal,
    update,
    dismissedManagerRelease: dismissedManager,
    archives,
    activeProfileId: profiles?.activeProfileId ?? null,
    reachedStartJobId,
    wentBackNotice: activeWentBack,
    t,
    locale: preferences.locale,
  });

  // Start and Stop stay independent so Stop works even while Start is still awaiting the server.
  const startSillyTavern = () => {
    setOptimistic('starting');
    void call<ProcessState>('POST', '/api/v1/process/start')
      .then((next) => {
        if (optimisticRef.current === 'starting') setOptimistic(null);
        if (next.status === 'error') say(fail.of(next.errorCode, next.error, t('homeview.processFailed')));
      })
      .catch((error: unknown) => {
        if (optimisticRef.current === 'starting') setOptimistic(null);
        say(error instanceof Refusal ? error.message : t('kit.failed'));
      });
  };

  const stopSillyTavern = () => {
    setOptimistic('stopping');
    void call<ProcessState>('POST', '/api/v1/process/stop')
      .then(() => {
        if (optimisticRef.current === 'stopping') setOptimistic(null);
      })
      .catch((error: unknown) => {
        if (optimisticRef.current === 'stopping') setOptimistic(null);
        say(error instanceof Refusal ? error.message : t('kit.failed'));
      });
  };

  const handleOpenChat = () => {
    if (openingChat) return;
    setOpeningChat(true);
    void openSillyTavern({ status, call, go, say, t }).finally(() => setOpeningChat(false));
  };

  const dismissManagerRelease = (version: string) => {
    saveDismissedManagerRelease(version, browserStorage());
    setDismissedManager(version);
  };

  const dismissWentBack = (id: string) => {
    setDismissedWentBackId(id);
    if (wentBack?.id === id) setWentBack(null);
  };

  return <div className="page">
    {notices.map((notice) => (
      <HomeNoticeCard
        key={notice.kind}
        notice={notice}
        go={go}
        running={hero.status === 'running'}
        onDismissWentBack={dismissWentBack}
        onDismissManagerRelease={dismissManagerRelease}
      />
    ))}

    <div className="two">
      <section className="card" style={{ borderRadius: 26, padding: '30px 20px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18 }}>
        <Mark size={112} state={hero.markState} />
        <h1 style={{ fontSize: 28, display: 'flex', alignItems: 'center', gap: 12 }} aria-live="polite">
          <span className={`dot tone-${hero.tone}`} aria-hidden="true" />
          {hero.label}
        </h1>
        {hero.error ? <p className="sm tone-bad center" role="alert">{hero.error}</p> : null}
        <div className="line" style={{ width: '100%' }}>
          {hero.status === 'running' ? <>
            <Button tone="go" size="big" grow disabled={openingChat} onClick={handleOpenChat}>{t('homeview.open')}</Button>
            <Button tone="stop" size="big" onClick={stopSillyTavern}>{t('homeview.stop')}</Button>
          </> : hero.status === 'starting' ? (
            <Button tone="stop" size="big" grow onClick={stopSillyTavern}>{t('homeview.stop')}</Button>
          ) : hero.status === 'stopping' ? (
            <Button size="big" grow disabled>{t('homeview.stoppingWait')}</Button>
          ) : hero.status === 'error' ? <>
            <Button tone="go" size="big" grow onClick={startSillyTavern}>{t('homeview.retry')}</Button>
            <Button size="big" onClick={() => go('logs')}>{t('homeview.viewLogs')}</Button>
          </> : (
            <Button tone="go" size="big" grow onClick={startSillyTavern}>{t('homeview.start')}</Button>
          )}
        </div>
      </section>

      <section className="card rows">
        <LinkRow label={t('homeview.rowAccess')} note={accessRow.value} tone={accessRow.tone} onPress={() => go('access')} />
        <LinkRow label={t('homeview.rowBackup')} {...(backupRow ? { note: backupRow.value, tone: backupRow.tone } : {})} onPress={() => go('data')} />
        <LinkRow label={t('homeview.rowVersion')} {...(versionRow ? { note: versionRow.value, tone: versionRow.tone } : {})} onPress={() => setVersionOpen(true)} />
      </section>
    </div>

    {versionOpen ? <VersionSheet onClose={() => setVersionOpen(false)} /> : null}
  </div>;
}
