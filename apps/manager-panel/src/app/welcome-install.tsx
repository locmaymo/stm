/**
 * Pure state helpers and progress/failure/done sub-views for first-run setup.
 */
import { useEffect, useState } from 'react';
import { Check, CircleDot, Cloud, Loader2, MessageCircle, Smartphone, WifiOff } from 'lucide-react';
import type {
  DataSummary, Installation, InstallationStatus, Job, ProcessStatus, R2Config, R2ConnectionMode,
} from '../../../../packages/contracts/src/index.js';
import type { CloudProvider } from '../cloud-connect.js';
import type { MessageKey, Translate } from '../i18n.js';
import type { InstallProgressView } from '../install-ui.js';
import type { LocaleCode } from '../preferences.js';
import { Logo } from './brands.js';
import { isCloudLinked } from './data-logic.js';
import { Bar, Button, Notice, useEasedPercent } from './kit.js';
import { Badge, Done, Group, Line, storeMark, type Glyph } from './parts.js';
import type { TavernRun } from './tavern.js';

export type InstallPhase = 'downloading' | 'installing' | 'starting';
export type StageState = 'pending' | 'active' | 'paused' | 'done';
export type WelcomeViewKind = 'greet' | 'sources' | 'source' | 'installing' | 'failed' | 'done';

/** Show the Stop button only once an install has been running this long. */
export const INSTALL_STOP_DELAY_MS = 30_000;

/** Rotate setup tips at a calm pace while the installer works. */
export const INSTALL_TIP_MS = 4000;

const DOWNLOADING_STEPS: ReadonlySet<string> = new Set([
  'install.waiting',
  'install.starting',
  'install.resolved',
  'install.preparingCheckout',
  'install.checkedOut',
  'install.downloading',
  'install.downloadingArchive',
  'install.extracting',
]);

const INSTALLING_STEPS: ReadonlySet<string> = new Set([
  'install.installingDependencies',
  'install.checking',
  'install.safetyCopy',
]);

const STARTING_STEPS: ReadonlySet<string> = new Set([
  'job.startingSillyTavern',
  'install.ready',
]);

export interface InstallStageItem {
  readonly id: InstallPhase;
  readonly labelKey: 'welcome.downloading' | 'welcome.installing' | 'welcome.starting';
  readonly state: StageState;
}

const STAGE_ORDER: readonly {
  readonly id: InstallPhase;
  readonly labelKey: 'welcome.downloading' | 'welcome.installing' | 'welcome.starting';
}[] = [
  { id: 'downloading', labelKey: 'welcome.downloading' },
  { id: 'installing', labelKey: 'welcome.installing' },
  { id: 'starting', labelKey: 'welcome.starting' },
];

const TIPS: readonly { readonly icon: Glyph; readonly key: MessageKey }[] = [
  { icon: CircleDot, key: 'welcome.tipButton' },
  { icon: Cloud, key: 'welcome.tipBackup' },
  { icon: Smartphone, key: 'welcome.tipDevices' },
];

/** Whether an install job or installation record is currently in flight. */
export function isInstallActive(active: Installation | undefined, job: Job | null): boolean {
  if (job && (job.state === 'running' || job.state === 'queued')) return true;
  if (active && active.status !== 'ready' && active.status !== 'failed') return true;
  return false;
}

/** Collapse detailed installer steps into the three plain labels shown on screen. */
export function resolveInstallPhase(
  progress: InstallProgressView | null,
  activeStatus: InstallationStatus | undefined,
  processStatus: ProcessStatus | undefined,
): InstallPhase {
  const code = progress?.stepCode;
  if (code) {
    if (STARTING_STEPS.has(code)) return 'starting';
    if (INSTALLING_STEPS.has(code)) return 'installing';
    if (DOWNLOADING_STEPS.has(code)) return 'downloading';
  }
  if (processStatus === 'starting' || activeStatus === 'health_check' || activeStatus === 'ready') return 'starting';
  if (activeStatus === 'installing') return 'installing';
  if (activeStatus === 'queued' || activeStatus === 'downloading' || activeStatus === 'extracting') return 'downloading';
  if (progress) {
    if (progress.progress >= 90) return 'starting';
    if (progress.progress >= 45) return 'installing';
  }
  return 'downloading';
}

/** Turn the current install phase into the ordered three-step checklist. */
export function resolveInstallStages(
  phase: InstallPhase,
  offline: boolean,
  finished = false,
): readonly InstallStageItem[] {
  const activeIndex = STAGE_ORDER.findIndex((stage) => stage.id === phase);
  return STAGE_ORDER.map((stage, index) => {
    const state: StageState = finished || index < activeIndex
      ? 'done'
      : index === activeIndex
        ? (offline ? 'paused' : 'active')
        : 'pending';
    return { id: stage.id, labelKey: stage.labelKey, state };
  });
}

/** Match the TavernPicture state to what the real manager is doing right now. */
export function resolveTavernRun(
  view: WelcomeViewKind,
  phase: InstallPhase,
  processStatus: ProcessStatus | undefined,
): TavernRun {
  if (view === 'done') {
    if (processStatus === 'running') return 'running';
    if (processStatus === 'starting') return 'starting';
    return 'stopped';
  }
  if (view === 'installing') {
    if (processStatus === 'running') return 'running';
    return phase === 'starting' ? 'starting' : 'installing';
  }
  return 'missing';
}

/** Milliseconds left before the Stop button should appear for a slow install. */
export function stopButtonDelayMs(createdAt: string | null | undefined, now: number, thresholdMs = INSTALL_STOP_DELAY_MS): number {
  if (!createdAt) return thresholdMs;
  const started = Date.parse(createdAt);
  if (Number.isNaN(started)) return thresholdMs;
  return Math.max(0, thresholdMs - Math.max(0, now - started));
}

/** Whether the first install has reached a running SillyTavern and should open chat. */
export function shouldOpenChatAfterInstall(sawInstall: boolean, alreadyOpened: boolean, processStatus: ProcessStatus | undefined): boolean {
  return sawInstall && !alreadyOpened && processStatus === 'running';
}

export type BackupOffer =
  | { readonly kind: 'loading' }
  | { readonly kind: 'connected'; readonly mode: R2ConnectionMode; readonly account: string | null }
  | { readonly kind: 'invite'; readonly google: boolean; readonly cloudflare: boolean }
  | { readonly kind: 'none' };

/**
 * Decide what the Done screen shows for backups without flashing "unconnected"
 * before `/api/v1/r2` arrives or asking again when storage is already linked.
 */
export function resolveBackupOffer(config: R2Config | null): BackupOffer {
  if (config === null) return { kind: 'loading' };
  if (isCloudLinked(config)) {
    const account = config.mode === 'google'
      ? config.google?.email ?? null
      : config.mode === 'cloudflare'
        ? config.cloudflare?.account?.name ?? config.cloudflare?.bucket ?? null
        : config.bucket ?? null;
    return { kind: 'connected', mode: config.mode, account };
  }
  const google = config.google !== null;
  const cloudflare = config.cloudflare !== null;
  if (!google && !cloudflare) return { kind: 'none' };
  return { kind: 'invite', google, cloudflare };
}

export function InstallStage({
  t,
  phase,
  percent,
  offline,
  canStop,
  stopping,
  onStop,
  onHaveData,
}: {
  readonly t: Translate;
  readonly phase: InstallPhase;
  readonly percent: number | null;
  readonly offline: boolean;
  readonly canStop: boolean;
  readonly stopping: boolean;
  readonly onStop: () => void;
  readonly onHaveData: () => void;
}) {
  const eased = useEasedPercent(percent);
  const [tipIndex, setTipIndex] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTipIndex((now) => (now + 1) % TIPS.length);
    }, INSTALL_TIP_MS);
    return () => window.clearInterval(timer);
  }, []);

  const stages = resolveInstallStages(phase, offline);
  const rounded = eased !== null && Number.isFinite(eased) ? Math.min(100, Math.max(0, Math.round(eased))) : null;
  const activeTip = TIPS[tipIndex % TIPS.length] ?? TIPS[0]!;
  const TipIcon = activeTip.icon;

  return <>
    <div className="w-progress-head">
      <h1 className="w-title">{t('welcome.settingUp')}</h1>
      {rounded !== null ? <span className="w-percent" aria-live="polite">{rounded}%</span> : null}
    </div>

    <Bar percent={eased} />

    {offline ? <Notice tone="bad" title={t('welcome.offlineTitle')} note={t('welcome.offlineNote')} /> : null}

    <section className="card card-pad">
      <ol className="w-stages">
        {stages.map((stage) => (
          <li key={stage.id} className="w-stage" data-state={stage.state}>
            <span className="w-stage-mark" aria-hidden="true">
              {stage.state === 'done' ? <Check size={18} strokeWidth={2.5} aria-hidden="true" />
                : stage.state === 'paused' ? <WifiOff size={18} aria-hidden="true" />
                  : stage.state === 'active' ? <Loader2 size={18} className="w-spin" aria-hidden="true" /> : null}
            </span>
            <span>{t(stage.labelKey)}</span>
          </li>
        ))}
      </ol>
    </section>

    <div className="w-tip" role="status" aria-live="polite">
      <TipIcon size={20} aria-hidden="true" />
      <span>{t(activeTip.key)}</span>
    </div>

    <p className="w-phone-note only-phone">
      <Smartphone size={18} aria-hidden="true" />
      <span>{t('welcome.screenOffNote')}</span>
    </p>

    <div className="w-foot-row">
      {/* Always holds its room so the rest of the screen does not jump when Stop appears. */}
      <Button
        tone="text"
        disabled={stopping || !canStop}
        style={canStop ? undefined : { visibility: 'hidden' }}
        onClick={onStop}
      >
        {stopping ? t('welcome.stopping') : t('welcome.stop')}
      </Button>
      <Button tone="text" onClick={onHaveData}>{t('welcome.haveData')}</Button>
    </div>
  </>;
}

export function FailedInstallStage({
  t,
  reason,
  busy,
  versionLabel,
  onPickVersion,
  onRetry,
  onHaveData,
}: {
  readonly t: Translate;
  readonly reason: string;
  readonly busy: boolean;
  readonly versionLabel?: string | null;
  readonly onPickVersion?: () => void;
  readonly onRetry: () => void;
  readonly onHaveData: () => void;
}) {
  return <>
    <div className="w-head">
      <h1 className="w-title">{t('welcome.failedTitle')}</h1>
    </div>

    <p className="well well-bad tone-bad" role="alert">{reason}</p>

    {versionLabel && onPickVersion ? (
      <Group>
        <Line icon="sillytavern" title={t('welcome.versionLabel')} value={versionLabel} onPress={onPickVersion} />
      </Group>
    ) : null}

    <div className="w-actions">
      <Button tone="go" size="big" full disabled={busy} onClick={onRetry}>{t('welcome.retry')}</Button>
      <Button size="big" full disabled={busy} onClick={onHaveData}>{t('welcome.haveData')}</Button>
    </div>
  </>;
}

function connectedTitleKey(mode: R2ConnectionMode): MessageKey {
  if (mode === 'google') return 'welcome.connectedDrive';
  if (mode === 'cloudflare') return 'welcome.connectedCloudflare';
  return 'welcome.connectedStore';
}

export function DoneStage({
  t,
  locale,
  version,
  processStatus,
  summary,
  offer,
  waiting,
  openingChat,
  inviteDismissed,
  onOpenChat,
  onConnect,
  onDismissInvite,
  onHome,
}: {
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly version: string | null;
  readonly processStatus: ProcessStatus | undefined;
  readonly summary: DataSummary | null;
  readonly offer: BackupOffer;
  readonly waiting: CloudProvider | null;
  readonly openingChat: boolean;
  readonly inviteDismissed: boolean;
  readonly onOpenChat: () => void;
  readonly onConnect: (provider: CloudProvider) => void;
  readonly onDismissInvite: () => void;
  readonly onHome: () => void;
}) {
  const nf = new Intl.NumberFormat(locale === 'vi' ? 'vi-VN' : 'en-GB');
  const hasCounts = summary !== null && (summary.chats > 0 || summary.characters > 0);
  const runningBadge = processStatus === 'running' && version
    ? t('welcome.runningVersion', { version })
    : version;

  return <>
    <div className="w-head">
      {runningBadge ? <Done>{runningBadge}</Done> : null}
      <h1 className="w-title">{t('welcome.readyTitle')}</h1>
      {hasCounts ? (
        <p className="w-sub">
          {t('welcome.summaryCounts', {
            chats: nf.format(summary.chats),
            characters: nf.format(summary.characters),
          })}
        </p>
      ) : null}
    </div>

    <Button tone="go" size="big" full disabled={openingChat} onClick={onOpenChat}>
      <MessageCircle size={20} aria-hidden="true" />
      {t('welcome.openSillyTavern')}
    </Button>

    {offer.kind === 'connected' ? (
      <section className="card card-pad">
        <div className="line">
          <Badge icon={storeMark(offer.mode)} ok />
          <div className="grow">
            <b>{t(connectedTitleKey(offer.mode))}</b>
            {offer.account ? <><br /><span className="sm mu">{offer.account}</span></> : null}
          </div>
          <Done>{t('welcome.safe')}</Done>
        </div>
      </section>
    ) : offer.kind === 'invite' && !inviteDismissed ? (
      <section className="card card-pad">
        <div className="line">
          <Badge icon={offer.google ? 'drive' : 'cloudflare'} />
          <div className="grow">
            <b>{t('welcome.autoBackup')}</b><br />
            <span className="sm mu">{t(offer.google ? 'welcome.driveFree' : 'welcome.cloudflareFree')}</span>
          </div>
        </div>
        {waiting !== null ? <Bar percent={null} /> : null}
        <div className="w-invite-acts">
          {offer.google ? (
            <Button grow disabled={waiting !== null} onClick={() => onConnect('google')}>
              <Logo id="google" size={20} />
              {waiting === 'google' ? t('welcome.connecting') : t('welcome.connectDrive')}
            </Button>
          ) : null}
          {offer.cloudflare ? (
            <Button grow disabled={waiting !== null} onClick={() => onConnect('cloudflare')}>
              <Logo id="cloudflare" size={24} />
              {waiting === 'cloudflare' ? t('welcome.connecting') : t('welcome.connectCloudflare')}
            </Button>
          ) : null}
          <Button tone="text" disabled={waiting !== null} onClick={onDismissInvite}>
            {t('welcome.later')}
          </Button>
        </div>
      </section>
    ) : null}
    <Button tone="text" full onClick={onHome}>{t('welcome.toStm')}</Button>
  </>;
}
