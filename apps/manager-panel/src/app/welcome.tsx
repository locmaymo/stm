/**
 * The first screen: begin, or bring data in. Then the install, until
 * SillyTavern opens on its own.
 */
import { useEffect, useRef, useState } from 'react';
import type { LegalReview } from '../../../../packages/contracts/src/index.js';
import { logCatalog } from '../i18n.js';
import { activeInstallProgress, isInstallStoppable, resolveInstallFailure } from '../install-ui.js';
import { useConnect } from './connect.js';
import { Button, Mark, useTalk } from './kit.js';
import { LegalSheet } from './legal-sheet.js';
import { Refusal, useManager, useResource } from './manager.js';
import { useRestore } from './restore.js';
import { splitTermsLine } from './sign-in.js';
import { useInstall } from './version.js';
import {
  buildHaveDataOptions, FailedInstallStage, HaveDataSheet, InstallStage, isInstallActive,
  resolveInstallPhase, shouldOpenChatAfterInstall, stopButtonDelayMs,
} from './welcome-install.js';

export function WelcomeScreen() {
  const { t, fail, preferences, status, call, refresh } = useManager();
  const installed = useResource('installations');
  const legal = useResource('legal');
  const install = useInstall();
  const { connect } = useConnect();
  const { pickZip, pickTermux } = useRestore();
  const { say, ask } = useTalk();

  const [localStarting, setLocalStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [haveOpen, setHaveOpen] = useState(false);
  const [legalOpen, setLegalOpen] = useState(false);
  const [slowEnoughToStop, setSlowEnoughToStop] = useState(false);
  const [stopping, setStopping] = useState(false);

  const startingRef = useRef(false);
  const sawInstallRef = useRef(false);
  const openedChatRef = useRef(false);
  const reachedStartRef = useRef(false);
  const prevFailureAtRef = useRef<string | null>(null);

  const active = installed?.installations.find((item) => item.id === installed.activeInstallationId)
    ?? installed?.installations.at(-1);
  const job = status?.install ?? null;
  const serverInstalling = isInstallActive(active, job);
  const installingNow = localStarting || serverInstalling;
  const progress = activeInstallProgress(active, job);

  // Remember once an install is observed so finishing opens SillyTavern once.
  useEffect(() => {
    if (installingNow) sawInstallRef.current = true;
    const failedFreshly = active?.status === 'failed' && active.updatedAt !== prevFailureAtRef.current;
    if (localStarting && (serverInstalling || failedFreshly || status?.process.status === 'running')) {
      setLocalStarting(false);
    }
  }, [installingNow, serverInstalling, localStarting, active?.status, active?.updatedAt, status?.process.status]);

  // Once SillyTavern starts taking over, Stop is no longer offered.
  useEffect(() => {
    if (!installingNow) {
      reachedStartRef.current = false;
      setStopping(false);
      return;
    }
    if (progress?.stepCode === 'job.startingSillyTavern') reachedStartRef.current = true;
  }, [installingNow, progress?.stepCode]);

  // Reveal Stop only when the installation has been running for a while.
  const jobCreatedAt = job?.createdAt ?? active?.createdAt ?? null;
  useEffect(() => {
    if (!installingNow) {
      setSlowEnoughToStop(false);
      return undefined;
    }
    const delay = stopButtonDelayMs(jobCreatedAt, Date.now());
    if (delay === 0) {
      setSlowEnoughToStop(true);
      return undefined;
    }
    setSlowEnoughToStop(false);
    const timer = window.setTimeout(() => setSlowEnoughToStop(true), delay);
    return () => window.clearTimeout(timer);
  }, [installingNow, jobCreatedAt]);

  // When an install on this screen finishes and SillyTavern is running, open it once.
  useEffect(() => {
    if (!shouldOpenChatAfterInstall(sawInstallRef.current, openedChatRef.current, status?.process.status)) return;
    openedChatRef.current = true;
    if (window.location.hash !== '#chat') window.location.hash = 'chat';
  }, [installingNow, status?.process.status]);

  const beginInstall = async () => {
    if (startingRef.current || installingNow) return;
    startingRef.current = true;
    sawInstallRef.current = true;
    prevFailureAtRef.current = active?.status === 'failed' ? active.updatedAt : null;
    setLocalStarting(true);
    setStartError(null);
    try {
      const review = legal ?? await call<LegalReview>('GET', '/api/v1/legal').catch(() => null);
      if (review?.required) {
        await call('POST', '/api/v1/legal/acknowledge', { accepted: true, revision: review.effective });
        refresh('legal');
      }
      await install('latest');
      refresh('installations');
    } catch (error: unknown) {
      const message = error instanceof Refusal ? error.message : t('kit.failed');
      setStartError(message);
      setLocalStarting(false);
      say(message);
    } finally {
      startingRef.current = false;
    }
  };

  const cancelInstall = async (jobId: string) => {
    if (stopping) return;
    setStopping(true);
    try {
      await call('POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`);
      setLocalStarting(false);
    } catch (error: unknown) {
      say(error instanceof Refusal ? error.message : t('kit.failed'));
      setStopping(false);
    }
  };

  const askStop = () => {
    const jobId = job?.id;
    if (!jobId || stopping) return;
    ask({
      title: t('welcome.stopTitle'),
      text: t('welcome.stopBody'),
      act: t('welcome.stop'),
      tone: 'bad',
      onYes: () => { void cancelInstall(jobId); },
    });
  };

  const haveItems = buildHaveDataOptions({
    t,
    hasTermux: pickTermux !== null,
    onDrive: () => {
      setHaveOpen(false);
      if (!installingNow) void beginInstall();
      connect('google');
    },
    onZip: () => {
      setHaveOpen(false);
      pickZip();
      if (!installingNow) void beginInstall();
    },
    onTermux: () => {
      setHaveOpen(false);
      pickTermux?.();
      if (!installingNow) void beginInstall();
    },
  });

  const failure = installingNow
    ? null
    : startError ?? resolveInstallFailure({
      active,
      job,
      process: status?.process ?? { error: null },
      installingNow: false,
      t,
      fail,
      catalog: logCatalog(preferences.locale),
    });

  const canStop = slowEnoughToStop
    && Boolean(job?.id)
    && isInstallStoppable(progress?.stepCode, reachedStartRef.current);

  const termsParts = splitTermsLine(t('welcome.termsLine'));

  return <>
    {installingNow ? (
      <InstallStage
        t={t}
        phase={resolveInstallPhase(progress, active?.status, status?.process.status)}
        percent={progress ? progress.progress : null}
        canStop={canStop}
        stopping={stopping}
        onStop={askStop}
        onHaveData={() => setHaveOpen(true)}
      />
    ) : failure ? (
      <FailedInstallStage
        t={t}
        reason={failure}
        busy={localStarting}
        onRetry={() => { void beginInstall(); }}
        onHaveData={() => setHaveOpen(true)}
      />
    ) : (
      <div className="stage">
        <div className="welcome-hero">
          <Mark size={132} />
          <h1 className="welcome-title">{t('welcome.title')}</h1>
        </div>
        <div className="stage-box">
          <Button tone="go" size="big" full disabled={localStarting} onClick={() => { void beginInstall(); }}>
            {t('welcome.start')}
          </Button>
          <Button full disabled={localStarting} onClick={() => setHaveOpen(true)}>
            {t('welcome.haveData')}
          </Button>
          <p className="sm mu center" style={{ marginTop: 6 }}>
            {termsParts.before}
            <button type="button" className="link-inline" aria-haspopup="dialog" onClick={() => setLegalOpen(true)}>
              {t('welcome.terms')}
            </button>
            {termsParts.after}
          </p>
        </div>
      </div>
    )}
    {haveOpen ? <HaveDataSheet t={t} items={haveItems} onClose={() => setHaveOpen(false)} /> : null}
    {legalOpen ? <LegalSheet t={t} locale={preferences.locale} onClose={() => setLegalOpen(false)} /> : null}
  </>;
}
