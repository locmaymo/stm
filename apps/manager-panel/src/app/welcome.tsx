/**
 * First-run screen: greet, optionally pick a version or bring existing data in,
 * follow real installation progress, invite backup, and open SillyTavern.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DevicesStatus, LegalReview, OtherDevice, VersionSelector } from '../../../../packages/contracts/src/index.js';
import { logCatalog } from '../i18n.js';
import { activeInstallProgress, isInstallStoppable, resolveInstallFailure } from '../install-ui.js';
import { Logo } from './brands.js';
import { openSillyTavern } from './chat-open.js';
import { useConnect } from './connect.js';
import { isCloudLinked } from './data-logic.js';
import { formatVersionTag, readyInstallation } from './home-model.js';
import { Button, useTalk } from './kit.js';
import { LegalSheet } from './legal-sheet.js';
import { Refusal, useManager, useResource } from './manager.js';
import { Group, Line } from './parts.js';
import { useRestore } from './restore.js';
import { splitTermsLine } from './sign-in.js';
import { TavernPicture } from './tavern.js';
import { useInstall } from './version.js';
import {
  DoneStage, FailedInstallStage, InstallStage, isInstallActive, resolveBackupOffer,
  resolveInstallPhase, resolveTavernRun, stopButtonDelayMs, type WelcomeViewKind,
} from './welcome-install.js';
import {
  buildHaveDataOptions, resolveSelectedVersionLabel, SourceDetailView, SourcesView, WelcomeVersionSheet,
} from './welcome-sources.js';

type SubStep = 'main' | 'sources' | 'drive' | 'machine';

export function WelcomeScreen({ onDone }: { readonly onDone: () => void }) {
  const { t, fail, preferences, changePreferences, status, call, refresh } = useManager();
  const installed = useResource('installations');
  const versions = useResource('versions');
  const r2 = useResource('r2');
  const snapshots = useResource('snapshots');
  const summary = useResource('summary');
  const legal = useResource('legal');
  const install = useInstall();
  const { connect, waiting } = useConnect();
  const { open: openRestore, pickZip, pickTermux } = useRestore();
  const { say, ask } = useTalk();

  const [subStep, setSubStep] = useState<SubStep>('main');
  const [selectedVersion, setSelectedVersion] = useState<VersionSelector>('latest');
  const [versionOpen, setVersionOpen] = useState(false);
  const [legalOpen, setLegalOpen] = useState(false);
  const [localStarting, setLocalStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [slowEnoughToStop, setSlowEnoughToStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [offline, setOffline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine === false : false));
  const [checkedDevices, setCheckedDevices] = useState<DevicesStatus | null>(null);
  const [inviteDismissed, setInviteDismissed] = useState(false);
  const [openingChat, setOpeningChat] = useState(false);

  const startingRef = useRef(false);
  const reachedStartRef = useRef(false);
  const prevFailureAtRef = useRef<string | null>(null);

  const active = installed?.installations.find((item) => item.id === installed.activeInstallationId)
    ?? installed?.installations.at(-1);
  const ready = useMemo(() => readyInstallation(installed), [installed]);
  const job = status?.install ?? null;
  const serverInstalling = isInstallActive(active, job);
  const installingNow = localStarting || serverInstalling;
  const progress = activeInstallProgress(active, job);
  const phase = resolveInstallPhase(progress, active?.status, status?.process.status);

  // Track real browser connectivity so mid-install drops are explained in place.
  useEffect(() => {
    const goOffline = () => setOffline(true);
    const goOnline = () => setOffline(false);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  // Clear localStarting once the server reports the install, a fresh failure, or a running SillyTavern.
  useEffect(() => {
    const failedFreshly = active?.status === 'failed' && active.updatedAt !== prevFailureAtRef.current;
    if (localStarting && (serverInstalling || failedFreshly || ready !== null || status?.process.status === 'running')) {
      setLocalStarting(false);
    }
  }, [serverInstalling, localStarting, active?.status, active?.updatedAt, ready, status?.process.status]);

  // Once SillyTavern starts taking over, Stop is no longer offered.
  useEffect(() => {
    if (!installingNow) {
      reachedStartRef.current = false;
      setStopping(false);
      return;
    }
    if (progress?.stepCode === 'job.startingSillyTavern') reachedStartRef.current = true;
  }, [installingNow, progress?.stepCode]);

  // Reveal Stop only once an installation has been running long enough to look stuck.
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

  // Once a store is connected, say whose data is in it.
  const cloudLinked = r2 ? isCloudLinked(r2.config) : false;
  useEffect(() => {
    if ((subStep !== 'machine' && subStep !== 'drive') || !cloudLinked) return undefined;
    let cancelled = false;
    void call<{ devices?: DevicesStatus | null }>('GET', '/api/v1/devices?check=1')
      .then((payload) => { if (!cancelled) setCheckedDevices(payload.devices ?? null); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [call, cloudLinked, subStep]);

  const beginInstall = async () => {
    if (startingRef.current || installingNow) return;
    startingRef.current = true;
    prevFailureAtRef.current = active?.status === 'failed' ? active.updatedAt : null;
    setSubStep('main');
    setLocalStarting(true);
    setStartError(null);
    try {
      const review = legal ?? await call<LegalReview>('GET', '/api/v1/legal').catch(() => null);
      if (review?.required) {
        await call('POST', '/api/v1/legal/acknowledge', { accepted: true, revision: review.effective });
        refresh('legal');
      }
      await install(selectedVersion);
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

  const handleOpenChat = () => {
    if (!status || openingChat) return;
    setOpeningChat(true);
    void openSillyTavern({
      status,
      call,
      go: (place) => {
        onDone();
        if (window.location.hash !== `#${place}`) window.location.hash = place;
      },
      say,
      t,
      locale: preferences.locale,
      // Coming back from SillyTavern lands on Home, not on this screen again.
    }).then((opened) => { if (opened) onDone(); }).finally(() => setOpeningChat(false));
  };

  const handlePickDevice = (device: OtherDevice) => {
    setSubStep('main');
    openRestore({ kind: 'device', device });
    if (!installingNow && !ready) void beginInstall();
  };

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

  const view: WelcomeViewKind = subStep === 'sources'
    ? 'sources'
    : subStep === 'drive' || subStep === 'machine'
      ? 'source'
      : installingNow
        ? 'installing'
        : failure
          ? 'failed'
          : ready
            ? 'done'
            : 'greet';

  const versionLabel = resolveSelectedVersionLabel(versions?.versions ?? null, selectedVersion, t);
  const installedVersion = ready ? formatVersionTag(ready.resolvedRef || ready.selector) : null;
  const pictureRun = resolveTavernRun(view, phase, status?.process.status);
  const backupOffer = resolveBackupOffer(r2?.config ?? null);
  const driveConnected = r2?.config.mode === 'google' && r2.config.google?.state === 'connected';
  const devices = checkedDevices ?? status?.devices ?? null;
  const termsParts = splitTermsLine(t('welcome.termsLine'));

  const sourceItems = buildHaveDataOptions({
    hasGoogle: r2 === null || r2.config.google !== null,
    hasTermux: pickTermux !== null,
    onDrive: () => setSubStep('drive'),
    onZip: () => {
      setSubStep('main');
      pickZip();
      if (!installingNow && !ready) void beginInstall();
    },
    onTermux: () => {
      setSubStep('main');
      pickTermux?.();
      if (!installingNow && !ready) void beginInstall();
    },
    onMachine: () => setSubStep('machine'),
  });

  const compactVisual = view !== 'greet';

  return <div className="w-shell" data-compact={compactVisual || undefined}>
    <div className="w-visual">
      <TavernPicture run={pictureRun} tall {...(installedVersion ? { version: installedVersion } : {})} />
    </div>

    <div className="w-main">
      <header className="w-top">
        <span className="w-brand">
          <Logo id="stm" size={34} />
          <span>STM</span>
        </span>
        <div className="w-lang" role="radiogroup" aria-label={t('welcome.language')}>
          <button
            type="button"
            role="radio"
            aria-checked={preferences.locale === 'vi'}
            onClick={() => changePreferences({ locale: 'vi' })}
          >
            Tiếng Việt
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={preferences.locale === 'en'}
            onClick={() => changePreferences({ locale: 'en' })}
          >
            English
          </button>
        </div>
      </header>

      <div className="w-body">
        {view === 'greet' ? <>
          <div className="w-head">
            <h1 className="w-title">{t('welcome.title')}</h1>
          </div>

          {versionLabel ? (
            <Group>
              <Line
                icon="sillytavern"
                title={t('welcome.versionLabel')}
                value={versionLabel}
                onPress={() => setVersionOpen(true)}
              />
            </Group>
          ) : null}

          <div className="w-actions">
            <Button tone="go" size="big" full disabled={localStarting} onClick={() => { void beginInstall(); }}>
              {t('welcome.start')}
            </Button>
            <Button size="big" full disabled={localStarting} onClick={() => setSubStep('sources')}>
              {t('welcome.haveData')}
            </Button>
            <p className="w-terms">
              {termsParts.before}
              <button type="button" className="link-inline" aria-haspopup="dialog" onClick={() => setLegalOpen(true)}>
                {t('welcome.terms')}
              </button>
              {termsParts.after}
            </p>
          </div>
        </> : null}

        {view === 'sources' ? (
          <SourcesView
            t={t}
            items={sourceItems}
            driveConnected={driveConnected}
            onBack={() => setSubStep('main')}
          />
        ) : null}

        {view === 'source' && (subStep === 'drive' || subStep === 'machine') ? (
          <SourceDetailView
            t={t}
            locale={preferences.locale}
            source={subStep}
            r2Config={r2?.config ?? null}
            snapshots={snapshots?.snapshots ?? []}
            devices={devices}
            waiting={waiting}
            busy={localStarting}
            onBack={() => setSubStep('sources')}
            onConnect={(provider) => connect(provider, 'backup')}
            onPickZip={() => {
              setSubStep('main');
              pickZip();
              if (!installingNow && !ready) void beginInstall();
            }}
            onPickDevice={handlePickDevice}
            onStartInstall={() => {
              setSubStep('main');
              if (!installingNow && !ready) void beginInstall();
            }}
          />
        ) : null}

        {view === 'installing' ? (
          <InstallStage
            t={t}
            phase={phase}
            percent={progress ? progress.progress : null}
            offline={offline}
            canStop={canStop}
            stopping={stopping}
            dataChosen={cloudLinked}
            onStop={askStop}
            onHaveData={() => setSubStep('sources')}
          />
        ) : null}

        {view === 'failed' && failure ? (
          <FailedInstallStage
            t={t}
            reason={failure}
            busy={localStarting}
            versionLabel={versionLabel}
            {...(versionLabel ? { onPickVersion: () => setVersionOpen(true) } : {})}
            onRetry={() => { void beginInstall(); }}
            onHaveData={() => setSubStep('sources')}
          />
        ) : null}

        {view === 'done' ? (
          <DoneStage
            t={t}
            locale={preferences.locale}
            version={installedVersion}
            processStatus={status?.process.status}
            summary={summary?.summary ?? null}
            offer={backupOffer}
            waiting={waiting}
            openingChat={openingChat}
            inviteDismissed={inviteDismissed}
            onOpenChat={handleOpenChat}
            onConnect={(provider) => connect(provider, 'backup')}
            onDismissInvite={() => {
              setInviteDismissed(true);
              say(t('welcome.backupLaterNote'));
            }}
            onHome={onDone}
          />
        ) : null}
      </div>
    </div>

    {versionOpen && versions ? (
      <WelcomeVersionSheet
        t={t}
        versions={versions.versions}
        selected={selectedVersion}
        onSelect={setSelectedVersion}
        onClose={() => setVersionOpen(false)}
      />
    ) : null}
    {legalOpen ? <LegalSheet t={t} locale={preferences.locale} onClose={() => setLegalOpen(false)} /> : null}
  </div>;
}
