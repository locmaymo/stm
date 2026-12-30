import type { BackupHealth, BackupManifest, BackupTroubleCode, LocalBackupSchedule, Profile, R2Config } from '../../../packages/contracts/src/index.js';
import { isWaitingProfile } from '../../../packages/profiles/src/index.js';
import type { SchedulerHealth } from './r2-scheduler.js';

export interface BackupHealthDeps {
  /** Active profile, or null when SillyTavern is not installed yet. */
  readonly profile: () => Promise<Profile | null>;
  /** Whether the active profile holds user data worth protecting. */
  readonly hasData: (profile: Profile) => Promise<boolean>;
  /** Local backups recorded for the active profile. */
  readonly backups: (profileId: string) => Promise<readonly BackupManifest[]>;
  /** Local automatic backup schedule. */
  readonly localSchedule: () => Promise<LocalBackupSchedule>;
  /** Whether saver mode has switched local backups off. */
  readonly saving: () => boolean;
  /** Cloud backup configuration, read from local state with no network requests. */
  readonly cloud: () => Promise<R2Config>;
  /** Standing state reported directly by BackupScheduler. */
  readonly scheduler: () => SchedulerHealth;
  /** Files the newest cloud backup is short of, whoever asked for it. */
  readonly cloudMissing: () => Promise<number>;
}

/**
 * One answer to "is my data safe?", using only what this machine already knows.
 *
 * Priority of `trouble`:
 *   1. `reconnect_required` — the cloud account signed this manager out.
 *   2. `waiting_for_answer` — cloud holds another machine's setup awaiting a decision.
 *   3. `failing`            — scheduled backups are failing.
 *   4. `nowhere`            — local backups are off and no cloud backup is on (only once data exists).
 *   5. `incomplete`         — the newest local or cloud backup missed unreadable files.
 */
export async function backupHealth(deps: BackupHealthDeps): Promise<BackupHealth> {
  const [profile, schedule, config, cloudMissing] = await Promise.all([
    deps.profile(),
    deps.localSchedule(),
    deps.cloud(),
    deps.cloudMissing(),
  ]);
  const readyProfile = profile && !isWaitingProfile(profile) ? profile : null;
  const [hasData, manifests] = readyProfile
    ? await Promise.all([deps.hasData(readyProfile), deps.backups(readyProfile.id)])
    : [false, [] as readonly BackupManifest[]];

  const localOn = !deps.saving() && schedule.intervalMinutes > 0;
  const createdLocal = manifests
    .filter((manifest) => manifest.source === 'created')
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const newestLocal = createdLocal[0] ?? null;
  const lastGoodLocal = createdLocal.find((manifest) => (manifest.contents?.missing.count ?? 0) === 0) ?? null;

  const reconnectProvider = reconnectProviderFor(config);
  const cloudOn = config.enabled && (config.configured || reconnectProvider !== null);
  const cloudLastAt = config.lastUploadAt;

  const trouble = pickTrouble({
    reconnectProvider,
    cloudOn,
    cloudConfigured: config.configured,
    cloudLastAt,
    localOn,
    hasData,
    scheduler: deps.scheduler(),
    cloudMissing: cloudOn ? cloudMissing : 0,
    newestLocal,
  });

  return {
    local: { on: localOn, lastAt: lastGoodLocal?.createdAt ?? null },
    cloud: { on: cloudOn, lastAt: cloudLastAt },
    trouble,
  };
}

function reconnectProviderFor(config: R2Config): string | null {
  if (!config.enabled) return null;
  // Read connection state rather than config.configured, which drops to false
  // on sign-out and would make cloud backup look quietly unconfigured.
  if (config.mode === 'google' && config.google?.state === 'reconnect_required') return 'Google Drive';
  if (config.mode === 'cloudflare' && config.cloudflare?.state === 'reconnect_required') return 'Cloudflare';
  return null;
}

function pickTrouble(input: {
  readonly reconnectProvider: string | null;
  readonly cloudOn: boolean;
  readonly cloudConfigured: boolean;
  readonly cloudLastAt: string | null;
  readonly localOn: boolean;
  readonly hasData: boolean;
  readonly scheduler: SchedulerHealth;
  readonly cloudMissing: number;
  readonly newestLocal: BackupManifest | null;
}): { readonly code: BackupTroubleCode; readonly since: string | null; readonly detail: string | null } | null {
  if (input.reconnectProvider !== null) {
    return { code: 'reconnect_required', since: null, detail: input.reconnectProvider };
  }
  if (input.cloudOn && input.cloudConfigured && input.cloudLastAt === null && input.scheduler.waiting !== null) {
    return {
      code: 'waiting_for_answer',
      since: input.scheduler.waiting.since,
      detail: input.scheduler.waiting.label.trim() || null,
    };
  }
  if ((input.localOn || input.cloudOn) && input.scheduler.failing !== null) {
    return {
      code: 'failing',
      since: input.scheduler.failing.since,
      detail: input.scheduler.failing.reason.trim() || null,
    };
  }
  if (input.hasData && !input.localOn && !input.cloudOn) {
    return { code: 'nowhere', since: null, detail: null };
  }
  const localMissing = input.newestLocal?.contents?.missing.count ?? 0;
  const { cloudMissing } = input;
  const missingCount = Math.max(localMissing, cloudMissing);
  if (missingCount > 0) {
    const since = cloudMissing > localMissing
      ? input.cloudLastAt ?? input.newestLocal?.createdAt ?? null
      : input.newestLocal?.createdAt ?? input.cloudLastAt ?? null;
    return { code: 'incomplete', since, detail: String(missingCount) };
  }
  return null;
}
