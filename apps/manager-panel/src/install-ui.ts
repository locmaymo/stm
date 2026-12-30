import type { StatusTone } from '../../../packages/ui/src/index.js';
import { translateStep, type Installation, type Job, type MessageParams, type ProcessState } from '../../../packages/contracts/src/index.js';
import type { Fail, MessageKey, Translate } from './i18n.js';

/** Steps from which stopping an installation is no longer offered. */
const NON_STOPPABLE_INSTALL_STEPS: ReadonlySet<string> = new Set([
  'job.startingSillyTavern',
  'install.ready',
  'install.wentBack',
  'install.failed',
  'install.canceled',
  'job.completed',
  'job.failed',
  'job.stopped',
]);

export interface InstallProgressView {
  readonly step: string;
  readonly stepCode?: string;
  readonly stepParams?: MessageParams;
  readonly progress: number;
}

/** Confirmation copy for installing, updating or reinstalling SillyTavern. */
export function installConfirmBody(
  t: Translate,
  options: { readonly kind: 'install' | 'reinstall'; readonly saving: boolean; readonly installed: boolean },
): string {
  if (options.saving) {
    return t(options.kind === 'reinstall' ? 'console.reinstallConfirmBodySaving' : 'console.installConfirmBodySaving');
  }
  if (!options.installed) return t('console.installConfirmBodyFirst');
  return t(options.kind === 'reinstall' ? 'console.reinstallConfirmBody' : 'console.installConfirmBody');
}

/**
 * Status pill tone and label for the SillyTavern card.
 *
 * When updating beside a running SillyTavern, the running copy stays up and
 * usable, so the card still reads as Running rather than Installing.
 */
export function runtimeStatusView(options: {
  readonly process: Pick<ProcessState, 'status'>;
  readonly installed: boolean;
  readonly installingNow: boolean;
  readonly installFailed: boolean;
  readonly paused: boolean;
}): { readonly tone: StatusTone; readonly stateKey: MessageKey } {
  if (options.process.status === 'running') {
    return { tone: 'online', stateKey: 'console.stateRunning' };
  }
  if (options.installingNow) {
    return { tone: 'working', stateKey: 'console.stateInstalling' };
  }
  if (options.installFailed) {
    return { tone: 'attention', stateKey: 'console.stateInstallFailed' };
  }
  if (options.process.status === 'starting') {
    return { tone: 'working', stateKey: 'console.stateStarting' };
  }
  if (options.process.status === 'stopping') {
    return { tone: 'working', stateKey: 'console.stateStopping' };
  }
  if (options.process.status === 'error') {
    return { tone: 'attention', stateKey: 'console.stateError' };
  }
  if (options.paused) {
    return { tone: 'offline', stateKey: 'console.statePaused' };
  }
  if (options.installed) {
    return { tone: 'offline', stateKey: 'console.stateStopped' };
  }
  return { tone: 'offline', stateKey: 'console.stateNotInstalled' };
}

/** Pick the freshest progress snapshot across the installation record and its job. */
export function activeInstallProgress(active: Installation | undefined, job: Job | null): InstallProgressView | null {
  if (job?.state === 'running') {
    const preferJob = !active
      || active.status === 'ready'
      || active.status === 'failed'
      || job.stepCode === 'job.startingSillyTavern'
      || job.stepCode === 'job.stopping'
      || job.updatedAt >= active.updatedAt;
    const source = preferJob ? job : active;
    return {
      step: source.step,
      ...(source.stepCode !== undefined ? { stepCode: source.stepCode } : {}),
      ...(source.stepParams !== undefined ? { stepParams: source.stepParams } : {}),
      progress: source.progress,
    };
  }
  if (active && active.status !== 'ready' && active.status !== 'failed') {
    return {
      step: active.step,
      ...(active.stepCode !== undefined ? { stepCode: active.stepCode } : {}),
      ...(active.stepParams !== undefined ? { stepParams: active.stepParams } : {}),
      progress: active.progress,
    };
  }
  return null;
}

/**
 * Whether the Stop button for an installation in flight should be shown.
 *
 * `install.safetyCopy` can still be stopped; from `job.startingSillyTavern`
 * onward the new version is already taking over, so Stop is hidden.
 */
export function isInstallStoppable(stepCode: string | undefined, reachedStart = false): boolean {
  if (reachedStart) return false;
  if (stepCode !== undefined && NON_STOPPABLE_INSTALL_STEPS.has(stepCode)) return false;
  return true;
}

/** Whether an installation ended by rolling back to the previous version. */
export function isInstallWentBack(active: Installation | undefined, job: Job | null): boolean {
  return job?.stepCode === 'install.wentBack' || active?.stepCode === 'install.wentBack';
}

/** Error message shown under the SillyTavern card, including `install.wentBack`. */
export function resolveInstallFailure(options: {
  readonly active: Installation | undefined;
  readonly job: Job | null;
  readonly process: Pick<ProcessState, 'error' | 'errorCode'>;
  readonly installingNow: boolean;
  readonly t: Translate;
  readonly fail: Fail;
  readonly catalog: Record<string, unknown>;
}): string | null {
  const { active, job, process, installingNow, t, fail, catalog } = options;
  if (!installingNow) {
    if (job?.stepCode === 'install.wentBack') {
      return translateStep(job.step || job.error || t('console.heroInstallFailed'), catalog, 'install.wentBack', job.stepParams);
    }
    if (active?.stepCode === 'install.wentBack') {
      return translateStep(active.step || active.error || t('console.heroInstallFailed'), catalog, 'install.wentBack', active.stepParams);
    }
    if (active?.status === 'failed' && active.error) {
      return fail.of(active.errorCode, active.error, t('console.heroInstallFailed'));
    }
    if (job?.state === 'failed' && job.error) {
      return fail.of(undefined, job.error, t('console.heroInstallFailed'));
    }
  }
  if (process.error) {
    return fail.of(process.errorCode, process.error, t('console.heroFailed'));
  }
  return null;
}
