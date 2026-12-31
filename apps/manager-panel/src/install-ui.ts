import { translateStep, type Installation, type Job, type MessageParams, type ProcessState } from '../../../packages/contracts/src/index.js';
import type { Fail, Translate } from './i18n.js';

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

/** Whether an installation failed because the device ran out of free disk space. */
export function isDiskSpaceError(code: string | null | undefined, message: string | null | undefined): boolean {
  if (code === 'no_space' || code === 'enospc' || code === 'restore_too_large') return true;
  if (!message) return false;
  return /\bENOSPC\b|no space left on device|not enough (?:free )?(?:disk )?space/iu.test(message);
}

/** Error message shown under the SillyTavern card, including `install.wentBack` and low disk space. */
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
      if (isDiskSpaceError(active.errorCode, active.error)) return t('welcome.diskFull');
      return fail.of(active.errorCode, active.error, t('console.heroInstallFailed'));
    }
    if (job?.state === 'failed' && job.error) {
      if (isDiskSpaceError(undefined, job.error)) return t('welcome.diskFull');
      return fail.of(undefined, job.error, t('console.heroInstallFailed'));
    }
  }
  if (process.error) {
    if (isDiskSpaceError(process.errorCode, process.error)) return t('welcome.diskFull');
    return fail.of(process.errorCode, process.error, t('console.heroFailed'));
  }
  return null;
}
