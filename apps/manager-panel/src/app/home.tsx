/**
 * Home: SillyTavern itself, whether the chats are safe, and the four things
 * people come here for besides opening it.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleArrowUp, CloudOff, Download, ExternalLink, FolderInput, MonitorSmartphone, Play, RefreshCw, ScrollText, Smartphone, Square, Trash2 } from 'lucide-react';
import type { ConsoleStatus, Job, LogPage, ProcessState } from '../../../../packages/contracts/src/index.js';
import { hasAppChannel } from '../app-bridge.js';
import { isInstallWentBack } from '../install-ui.js';
import { browserStorage } from '../preferences.js';
import { readDismissedManagerRelease, readDismissedTavern, saveDismissedManagerRelease, saveDismissedTavern } from '../updates.js';
import { Logo } from './brands.js';
import { bestOpenUrl, openSillyTavern } from './chat-open.js';
import { ImportSheet } from './data-import.js';
import { HomeNoticeCard, InstallProgress } from './home-cards.js';
import {
  installedVersion, newerTavern, selectAccessWays, selectHomeNotices, selectInstallWork, selectProcessHero, selectSafety,
  type InstallWork, type OptimisticProcess,
} from './home-model.js';
import { BellButton, NoticesSheet } from './home-notices.js';
import { HomeOffer } from './home-offer.js';
import { Bar, Button, Mark, useTalk } from './kit.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';
import { Badge, More, Page, storeMark, Tile } from './parts.js';
import type { Place } from './shell.js';
import { TavernPicture } from './tavern.js';
import { useBackupNow } from './use-backup.js';
import { clearRememberedInstallJob, peekRememberedInstallJob, rememberInstallJob, VersionSheet } from './version.js';

const TONES = { ok: 'var(--success)', go: 'var(--amber)', bad: 'var(--destructive)', mu: 'var(--muted-foreground)' } as const;

/** Are my chats safe? One line under the buttons, with the one press that helps. */
function Safety({ go }: { go: (place: Place) => void }) {
  const { t, preferences } = useManager();
  const health = useResource('health');
  const store = useResource('r2')?.config.mode ?? null;
  const backup = useBackupNow();
  const view = selectSafety(health, { t, locale: preferences.locale });
  // Its place is kept, so the buttons above do not move when the answer comes.
  if (!view) return <div className="hero-safety" aria-hidden="true"><span className="badge" /></div>;
  const off = view.act === 'setUp';
  return <div className="hero-safety">
    <Badge icon={!off ? storeMark(store) : view.tone === 'bad' ? CloudOff : Smartphone} {...(off && view.tone === 'bad' ? { tint: 'amber' as const } : {})} ok={view.tone === 'ok' && !backup.busy} />
    <span className="grow">
      <b {...(view.act === 'look' ? { className: 'tone-bad' } : {})}>{backup.busy ? t('homeview.backingUp') : view.title}</b>
      {backup.busy ? <Bar percent={backup.percent} /> : view.note ? <><br /><span className="sm mu">{view.note}</span></> : null}
    </span>
    {view.act === 'backup'
      ? <Button size="small" disabled={backup.busy} onClick={backup.start}>{t('homeview.backUpNow')}</Button>
      : <Button size="small" onClick={() => go('data')}>{view.act === 'look' ? t('homeview.look') : t('homeview.turnOn')}</Button>}
  </div>;
}

/** SillyTavern itself: its picture, and the two buttons people come here for. */
function Hero({ status, version, work, go, onVersion, children }: { status: ConsoleStatus; version: string | null; work: InstallWork | null; go: (place: Place) => void; onVersion: () => void; children: ReactNode }) {
  const { t, fail, preferences, call, refresh } = useManager();
  const { ask, say } = useTalk();
  const [optimistic, setOptimistic] = useState<OptimisticProcess>(null);
  const [opening, setOpening] = useState(false);
  const [changing, act] = useAct();
  const latest = useRef<OptimisticProcess>(null);
  latest.current = optimistic;

  // The press is believed until the manager has caught up with it.
  const server = status.process.status;
  useEffect(() => {
    if (optimistic === 'stopping' && (server === 'stopping' || server === 'stopped')) setOptimistic(null);
    if (optimistic === 'restarting' && server === 'starting') setOptimistic(null);
    if (optimistic === 'starting' && (server === 'starting' || server === 'running')) setOptimistic(null);
  }, [optimistic, server]);

  const hero = selectProcessHero(status.process, optimistic, { t, fail });
  const up = hero.status === 'running';
  const busy = hero.status === 'starting' || hero.status === 'stopping';

  // Start and Stop do not wait for each other, so Stop works while starting.
  const send = (wish: 'starting' | 'stopping' | 'restarting', path: string): void => {
    setOptimistic(wish);
    const forget = (): void => { if (latest.current === wish) setOptimistic(null); };
    void call<ProcessState>('POST', path)
      .then((next) => {
        if (wish !== 'stopping' && next.status === 'error') { forget(); say(fail.of(next.errorCode, next.error, t('homeview.processFailed'))); }
        // The status that says so comes a moment after the answer. Without the
        // wait the screen would show the old state once more in between.
        else window.setTimeout(forget, 1500);
      })
      .catch((error: unknown) => { forget(); say(error instanceof Refusal ? error.message : t('kit.failed')); });
  };
  const start = (): void => send('starting', '/api/v1/process/start');
  const open = (): void => {
    if (opening) return;
    setOpening(true);
    void openSillyTavern({ status, call, go, say, t, locale: preferences.locale }).finally(() => setOpening(false));
  };
  const address = typeof window === 'undefined' ? null : bestOpenUrl(status, window.location);

  return <section className="card hero" aria-label="SillyTavern">
    <button type="button" className="hero-window" disabled={busy || opening} aria-label={up ? t('homeview.open') : t('homeview.startTavern')} onClick={up ? open : start}>
      <TavernPicture run={hero.status === 'error' ? 'stopped' : hero.status} version={version ?? ''} own={status.process.startedAt ?? ''} />
    </button>
    <div className="hero-side">
      <div className="hero-state">
        <span className="dot" data-pulse={busy || undefined} style={{ color: TONES[hero.tone] }} />
        <b className="grow" role="status">{hero.label}</b>
        {version ? <span className="tag hero-version" title={t('version.title')} aria-label={`${t('version.title')} ${version}`}><Logo id="sillytavern" size={16} />{version}</span> : null}
      </div>
      {hero.error ? <p className="sm tone-bad hero-error" role="alert">{hero.error}</p> : null}
      {work ? <InstallProgress work={work} running={up} /> : null}
      {up
        ? <Button tone="go" size="big" full disabled={opening} onClick={open}>{t('homeview.open')}</Button>
        : <Button tone="go" size="big" full disabled={busy} onClick={start}>{busy ? t('homeview.stoppingWait') : <><Play size={20} fill="currentColor" aria-hidden="true" />{t('homeview.startTavern')}</>}</Button>}
      <div className="hero-acts">
        <Button grow disabled={!hero.canStop} aria-label={t('homeview.stopTavern')} onClick={() => send('stopping', '/api/v1/process/stop')}><Square size={15} fill="currentColor" aria-hidden="true" />{t('homeview.stop')}</Button>
        {hero.status === 'error'
          ? <Button grow onClick={() => go('logs')}><ScrollText size={17} aria-hidden="true" />{t('homeview.logs')}</Button>
          : <Button grow disabled={!up} onClick={() => send('restarting', '/api/v1/process/restart')}><RefreshCw size={17} aria-hidden="true" />{t('homeview.restart')}</Button>}
        <More label={t('homeview.more')} items={[
          // The app is SillyTavern's own window on a phone; it has no tabs.
          ...(hasAppChannel() ? [] : [{ icon: ExternalLink, label: t('homeview.openInNewTab'), disabled: !up || !address, onPick: () => { if (address) window.open(address, '_blank', 'noopener,noreferrer'); } }]),
          { icon: CircleArrowUp, label: t('homeview.changeVersion'), onPick: onVersion },
          { icon: ScrollText, label: t('homeview.logs'), onPick: () => go('logs') },
          { icon: Download, label: t('homeview.reinstall'), disabled: work !== null || changing, onPick: () => ask({
            title: t('homeview.reinstallTitle'), text: t('homeview.reinstallText'), act: t('homeview.reinstall'), tone: 'go',
            onYes: () => act(async () => {
              const made = await call<{ job?: Job }>('POST', '/api/v1/installations/reinstall');
              rememberInstallJob(made.job?.id ?? null);
              refresh('installations');
            }),
          }) },
          { icon: Trash2, label: t('homeview.remove'), danger: true, disabled: work !== null || changing, onPick: () => ask({
            title: t('homeview.removeTitle'), text: t('homeview.removeText'), act: t('homeview.removeAct'), tone: 'bad',
            onYes: () => act(async () => { await call('DELETE', '/api/v1/installations'); refresh('installations', 'versions'); }),
          }) },
        ]} />
      </div>
    </div>
    {children}
  </section>;
}

/**
 * What became of the switch started here or in Settings: whether it has got as
 * far as starting SillyTavern, and whether it had to be taken back.
 */
function useSwitch(status: ConsoleStatus | null): { readonly reachedStart: string | null; readonly wentBack: { readonly id: string; readonly message: string } | null; readonly dismiss: (id: string) => void } {
  const { t, fail, call, refresh, stepText } = useManager();
  const { say } = useTalk();
  const installations = useResource('installations');
  const [reachedStart, setReachedStart] = useState<string | null>(null);
  const [ended, setEnded] = useState<{ readonly id: string; readonly message: string } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const jobId = status?.install?.id ?? null;
  const stepCode = status?.install?.stepCode;

  useEffect(() => { if (jobId && stepCode === 'job.startingSillyTavern') setReachedStart(jobId); }, [jobId, stepCode]);

  useEffect(() => {
    if (jobId) { rememberInstallJob(jobId); setEnded(null); return undefined; }
    const tracked = peekRememberedInstallJob();
    if (!tracked) return undefined;
    let cancelled = false;
    clearRememberedInstallJob(tracked);
    void call<Job>('GET', `/api/v1/jobs/${encodeURIComponent(tracked)}`).then((job) => {
      if (cancelled) return;
      if (isInstallWentBack(undefined, job)) setEnded({ id: job.id, message: stepText(job) });
      else if (job.state === 'failed') say(fail.of(job.errorCode, job.error, t('version.switchFailed')));
      else if (job.state === 'succeeded') refresh('installations', 'versions');
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [call, fail, jobId, refresh, say, stepText, t]);

  // The record of an installation says so too, to a page opened afterwards.
  const recorded = useMemo(() => {
    const found = installations?.installations.find((item) => isInstallWentBack(item, null));
    return found && found.id !== dismissed ? { id: found.id, message: stepText(found) } : null;
  }, [dismissed, installations, stepText]);

  return { reachedStart, wentBack: ended && ended.id !== dismissed ? ended : recorded, dismiss: setDismissed };
}

/** How many errors the log holds since SillyTavern was started; null until it has been read. */
function useErrors(since: string | null): number | null {
  const { call } = useManager();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void call<LogPage>('GET', '/api/v1/logs?after=0&source=all').then((page) => {
      if (live) setCount(page.entries.filter((entry) => entry.level === 'error' && (since === null || entry.timestamp >= since)).length);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [call, since]);
  return count;
}

export function HomeScreen({ go }: { go: (place: Place) => void }) {
  const { t, preferences, status, archives } = useManager();
  const installations = useResource('installations');
  const versions = useResource('versions');
  const health = useResource('health');
  const r2 = useResource('r2');
  const profiles = useResource('profiles');
  const legal = useResource('legal');
  const update = useResource('update');
  const [sheet, setSheet] = useState<'version' | 'notices' | 'import' | null>(null);
  const [managerSeen, setManagerSeen] = useState(() => readDismissedManagerRelease(browserStorage()));
  const [tavernSeen, setTavernSeen] = useState(() => readDismissedTavern(browserStorage()));
  const { reachedStart, wentBack, dismiss } = useSwitch(status);
  const errors = useErrors(status?.process.startedAt ?? null);
  if (!status) return null;

  const version = installedVersion(installations);
  const newer = newerTavern(installations, versions?.versions ?? null);
  const work = selectInstallWork(status, installations, reachedStart, newer);
  const ways = selectAccessWays(status, t);
  const notices = selectHomeNotices({
    status, health, r2, legal, update, archives, t,
    locale: preferences.locale,
    installing: work !== null,
    dismissedManagerRelease: managerSeen,
    newerTavern: newer !== null && newer !== tavernSeen ? newer : null,
    activeProfileId: profiles?.activeProfileId ?? null,
    wentBackNotice: wentBack,
  });

  return <Page title={t('shell.home')} lead={<span className="only-phone"><Mark size={34} /></span>} end={<BellButton summary={status.notifications ?? null} onPress={() => setSheet('notices')} />}>
    {notices.map((notice) => <HomeNoticeCard
      key={notice.kind}
      notice={notice}
      go={go}
      onDismissWentBack={dismiss}
      onDismissManagerRelease={(release) => { saveDismissedManagerRelease(release, browserStorage()); setManagerSeen(release); }}
      onDismissTavern={(release) => { saveDismissedTavern(release, browserStorage()); setTavernSeen(release); }}
    />)}
    {notices.length === 0 ? <HomeOffer /> : null}
    <Hero status={status} version={version} work={work} go={go} onVersion={() => setSheet('version')}><Safety go={go} /></Hero>
    <div className="tiles">
      <Tile icon={MonitorSmartphone} title={t('homeview.tileAccess')} value={ways.join(', ') || t('homeview.accessOff')} onPress={() => go('access')} />
      <Tile icon={FolderInput} title={t('homeview.tileImport')} value={hasAppChannel() ? 'ZIP, Termux' : 'ZIP'} onPress={() => setSheet('import')} />
      <Tile icon="sillytavern" title={t('version.title')} value={newer ? t('homeview.versionNew') : version} onPress={() => setSheet('version')} />
      <Tile icon={ScrollText} title={t('homeview.logs')} {...(errors === null ? {} : { value: errors === 0 ? t('homeview.noErrors') : errors === 1 ? t('homeview.oneError') : t('homeview.manyErrors', { count: errors }) })} onPress={() => go('logs')} />
    </div>
    {sheet === 'version' ? <VersionSheet onClose={() => setSheet(null)} /> : null}
    {sheet === 'notices' ? <NoticesSheet onClose={() => setSheet(null)} go={go} onVersion={() => setSheet('version')} /> : null}
    {sheet === 'import' ? <ImportSheet onClose={() => setSheet(null)} /> : null}
  </Page>;
}
