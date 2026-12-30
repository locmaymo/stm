/**
 * Pure state helpers and sub-views for the welcome and first-install screen.
 */
import type { Installation, InstallationStatus, Job, ProcessStatus } from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import type { InstallProgressView } from '../install-ui.js';
import { Bar, Button, Mark, Options, Sheet, useEasedPercent, type Option } from './kit.js';

export type InstallPhase = 'downloading' | 'installing' | 'starting';

/** Show the Stop button only once an install has been running this long. */
export const INSTALL_STOP_DELAY_MS = 30_000;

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

/** Build the options for the "Where is your data?" sheet. */
export function buildHaveDataOptions(options: {
  readonly t: Translate;
  readonly hasTermux: boolean;
  readonly onDrive: () => void;
  readonly onZip: () => void;
  readonly onTermux: () => void;
}): readonly Option[] {
  const { t, hasTermux, onDrive, onZip, onTermux } = options;
  const items: Option[] = [
    { id: 'google', label: t('welcome.haveDrive'), note: t('welcome.haveDriveNote'), onPick: onDrive },
    { id: 'zip', label: t('welcome.haveZip'), note: t('welcome.haveZipNote'), onPick: onZip },
  ];
  if (hasTermux) {
    items.push({ id: 'termux', label: t('welcome.haveTermux'), note: t('welcome.haveTermuxNote'), onPick: onTermux });
  }
  return items;
}

const PHASE_KEYS: Readonly<Record<InstallPhase, 'welcome.downloading' | 'welcome.installing' | 'welcome.starting'>> = {
  downloading: 'welcome.downloading',
  installing: 'welcome.installing',
  starting: 'welcome.starting',
};

export function InstallStage({
  t,
  phase,
  percent,
  canStop,
  stopping,
  onStop,
  onHaveData,
}: {
  t: Translate;
  phase: InstallPhase;
  percent: number | null;
  canStop: boolean;
  stopping: boolean;
  onStop: () => void;
  onHaveData: () => void;
}) {
  const eased = useEasedPercent(percent);
  return <div className="stage">
    <Mark size={120} state="busy" />
    <div className="welcome-progress">
      <h1>{t(PHASE_KEYS[phase])}</h1>
      <Bar percent={eased} />
      <p className="sm mu">{t('welcome.willOpen')}</p>
    </div>
    <div className="stage-box">
      <Button tone="text" full onClick={onHaveData}>{t('welcome.haveData')}</Button>
      {/* Always takes its room, so the rest does not jump when it comes. */}
      <Button tone="text" full disabled={stopping || !canStop} style={canStop ? undefined : { visibility: 'hidden' }} onClick={onStop}>
        {stopping ? t('welcome.stopping') : t('welcome.stop')}
      </Button>
    </div>
  </div>;
}

export function FailedInstallStage({
  t,
  reason,
  busy,
  onRetry,
  onHaveData,
}: {
  t: Translate;
  reason: string;
  busy: boolean;
  onRetry: () => void;
  onHaveData: () => void;
}) {
  return <div className="stage">
    <Mark size={120} state="stopped" />
    <div className="stage-box">
      <h1 className="center">{t('welcome.failedTitle')}</h1>
      <p className="well well-bad tone-bad" role="alert">{reason}</p>
      <Button tone="go" full disabled={busy} onClick={onRetry}>{t('welcome.retry')}</Button>
      <Button tone="text" full disabled={busy} onClick={onHaveData}>{t('welcome.haveData')}</Button>
    </div>
  </div>;
}

export function HaveDataSheet({
  t,
  items,
  onClose,
}: {
  t: Translate;
  items: readonly Option[];
  onClose: () => void;
}) {
  return <Sheet t={t} title={t('welcome.haveTitle')} onClose={onClose}>
    <Options items={items} />
  </Sheet>;
}
