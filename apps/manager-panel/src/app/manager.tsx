/**
 * What the console knows about the manager, and the one way it asks for things.
 *
 * Everything the manager watches comes from one poll of `/api/v1/status`.
 * Everything else is a named resource, read the first time a screen uses it
 * and again after anything that could have changed it. Screens hold no copies.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  BackupHealth, BackupManifest, ConfigDocument, ConsoleStatus, DataSummary, ExtrasSettings, Installation, Job, KeptData, LegalReview, ManagerUpdateStatus,
  NotificationList, OnlineState, Profile, R2Config, R2SnapshotSummary, SaverState, StartupSettings, StorageDurabilityReport, SystemSnapshot, VersionOption,
} from '../../../../packages/contracts/src/index.js';
import { translateStep } from '../../../../packages/contracts/src/index.js';
import { failures, logCatalog, translator, type Fail, type Translate } from '../i18n.js';
import { statusIntervalMs } from '../polling.js';
import type { Preferences } from '../preferences.js';
import { apiFetch } from '../session.js';
import { usePoll } from '../use-poll.js';
import { useTalk } from './kit.js';

export interface Resources {
  readonly installations: { readonly installations: readonly Installation[]; readonly activeInstallationId: string | null };
  readonly versions: { readonly versions: readonly VersionOption[] };
  readonly profiles: { readonly profiles: readonly Profile[]; readonly activeProfileId: string | null };
  readonly r2: { readonly config: R2Config; readonly storage?: StorageDurabilityReport };
  readonly snapshots: { readonly snapshots: readonly R2SnapshotSummary[] };
  readonly health: BackupHealth;
  readonly kept: { readonly kept: KeptData | null };
  readonly summary: { readonly summary: DataSummary };
  readonly config: ConfigDocument;
  readonly startup: { readonly startup: StartupSettings };
  readonly saver: { readonly saver: SaverState };
  readonly online: OnlineState;
  readonly update: ManagerUpdateStatus;
  readonly legal: LegalReview;
  readonly session: { readonly managerPassword?: boolean };
  /** What STM does beyond running SillyTavern. */
  readonly extras: { readonly extras: ExtrasSettings };
  readonly notifications: NotificationList;
  /** Memory, disk and what takes it up; the manager measures it now and then. */
  readonly system: SystemSnapshot;
}
export type ResourceName = keyof Resources;

const PATHS: Readonly<Record<ResourceName, string>> = {
  installations: '/api/v1/installations',
  versions: '/api/v1/versions',
  profiles: '/api/v1/profiles',
  r2: '/api/v1/r2',
  snapshots: '/api/v1/r2/snapshots',
  health: '/api/v1/backups/health',
  kept: '/api/v1/backups/kept',
  summary: '/api/v1/data/summary',
  config: '/api/v1/config',
  startup: '/api/v1/startup',
  saver: '/api/v1/saver',
  online: '/api/v1/online',
  update: '/api/v1/manager-update',
  legal: '/api/v1/legal',
  session: '/api/v1/auth/session',
  extras: '/api/v1/extras',
  notifications: '/api/v1/notifications',
  system: '/api/v1/system',
};

/** The manager said no, in a sentence already fit to show. */
export class Refusal extends Error {
  public constructor(message: string, public readonly code: string | null, public readonly status: number, public readonly payload: unknown) {
    super(message);
    this.name = 'Refusal';
  }
}

export interface Manager {
  readonly t: Translate;
  readonly fail: Fail;
  readonly preferences: Preferences;
  readonly changePreferences: (update: Partial<Preferences>) => void;
  readonly csrfToken: string;
  /** Opened by the Android or desktop app rather than by a password. */
  readonly fromApp: boolean;
  readonly signOut: () => void;
  /** Null until the first answer. */
  readonly status: ConsoleStatus | null;
  /** The archives on this disk, newest first. */
  readonly archives: readonly BackupManifest[];
  /** Send a request; throws `Refusal`. Wakes the poll when it changes anything. */
  readonly call: <T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<T>;
  /** Read these again, if a screen is using them. */
  readonly refresh: (...names: ResourceName[]) => void;
  /** Follow a job to its end; throws `Refusal` when it failed. A canceled one comes back. */
  readonly follow: (jobId: string, onStep?: (job: Job) => void) => Promise<Job>;
  /** What a job is doing, in the reader's language. */
  readonly stepText: (work: Pick<Job, 'step' | 'stepCode' | 'stepParams'>) => string;
  readonly held: Partial<Resources>;
  readonly want: (name: ResourceName) => void;
}

const ManagerContext = createContext<Manager | null>(null);

export function useManager(): Manager {
  const manager = useContext(ManagerContext);
  if (!manager) throw new Error('useManager outside of ManagerHost');
  return manager;
}

/** One resource, or null until it has been read. */
export function useResource<K extends ResourceName>(name: K): Resources[K] | null {
  const { held, want } = useManager();
  useEffect(() => { want(name); }, [name, want]);
  return (held[name] as Resources[K] | undefined) ?? null;
}

/** Run something for a button: whether it is running, and a refusal said out loud. */
export function useAct(): readonly [busy: boolean, act: (work: () => Promise<void>) => void] {
  const { say } = useTalk();
  const { t } = useManager();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const act = useCallback((work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    work()
      .catch((error: unknown) => say(error instanceof Refusal ? error.message : t('kit.failed')))
      .finally(() => { running.current = false; setBusy(false); });
  }, [say, t]);
  return [busy, act];
}

const JOB_POLL_MS = 1000;

export function ManagerHost({ csrfToken, fromApp, preferences, changePreferences, signOut, children }: {
  csrfToken: string; fromApp: boolean; preferences: Preferences; changePreferences: (update: Partial<Preferences>) => void; signOut: () => void; children: ReactNode;
}) {
  const t = useMemo(() => translator(preferences.locale), [preferences.locale]);
  const fail = useMemo(() => failures(preferences.locale), [preferences.locale]);
  const [status, setStatus] = useState<ConsoleStatus | null>(null);
  const [archives, setArchives] = useState<readonly BackupManifest[]>([]);
  const [held, setHeld] = useState<Partial<Resources>>({});
  const wanted = useRef(new Set<ResourceName>());
  const archivesTag = useRef<string | null>(null);
  const working = useRef<string | null>(null);
  const cloudTag = useRef<string | undefined>(undefined);

  const read = useCallback(async (name: ResourceName) => {
    const response = await apiFetch(PATHS[name], { credentials: 'same-origin' }).catch(() => null);
    if (!response?.ok) return;
    const value = await response.json().catch(() => null) as Resources[ResourceName] | null;
    if (value) setHeld((current) => ({ ...current, [name]: value }));
  }, []);
  const want = useCallback((name: ResourceName) => {
    if (wanted.current.has(name)) return;
    wanted.current.add(name);
    void read(name);
  }, [read]);
  const refresh = useCallback((...names: ResourceName[]) => {
    for (const name of names) if (wanted.current.has(name)) void read(name);
  }, [read]);

  const poll = useCallback(async () => {
    const query = new URLSearchParams({ include: 'backups' });
    if (archivesTag.current !== null) query.set('backupsTag', archivesTag.current);
    const response = await apiFetch(`/api/v1/status?${query.toString()}`, { credentials: 'same-origin' }).catch(() => null);
    if (!response?.ok) return;
    const next = await response.json() as ConsoleStatus;
    if (next.backupsTag !== undefined) archivesTag.current = next.backupsTag;
    if (next.backups) setArchives(next.backups);
    setStatus(next);
    // Work that has just ended may have changed anything on screen.
    const now = [next.install?.id, next.operation?.id].filter(Boolean).join(' ') || null;
    if (working.current !== null && working.current !== now) refresh(...wanted.current);
    // So may a backup made on the clock, or a store connected from another window.
    else if (cloudTag.current !== undefined && cloudTag.current !== next.cloudTag) refresh('r2', 'health', 'snapshots');
    working.current = now;
    cloudTag.current = next.cloudTag;
  }, [refresh]);

  const intervalMs = statusIntervalMs({
    process: status?.process,
    tunnel: status?.tunnel,
    managerTunnel: status?.managerTunnel,
    working: Boolean(status?.install ?? status?.operation),
    readingLog: false,
    easePolling: status?.easePolling === true,
  });
  usePoll(poll, { intervalMs });

  const call = useCallback(async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await apiFetch(path, {
      method,
      credentials: 'same-origin',
      headers: { ...(method === 'GET' ? {} : { 'x-csrf-token': csrfToken }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => { throw new Refusal(t('kit.offline'), 'offline', 0, null); });
    const payload = await response.json().catch(() => null) as T & { error?: { code?: string } };
    if (!response.ok) throw new Refusal(fail.body(payload, t('kit.failed')), payload?.error?.code ?? null, response.status, payload);
    if (method !== 'GET') void poll();
    return payload;
  }, [csrfToken, fail, poll, t]);

  const follow = useCallback(async (jobId: string, onStep?: (job: Job) => void): Promise<Job> => {
    for (let misses = 0; ;) {
      try {
        const job = await call<Job>('GET', `/api/v1/jobs/${encodeURIComponent(jobId)}`);
        misses = 0;
        onStep?.(job);
        if (job.state === 'failed') throw new Refusal(fail.of(job.errorCode, job.error, t('kit.failed')), job.errorCode ?? 'job_failed', 200, job);
        if (job.state === 'succeeded' || job.state === 'canceled') { refresh(...wanted.current); void poll(); return job; }
      } catch (error: unknown) {
        // A line that drops is not work that failed: the manager carries on without us.
        if (!(error instanceof Refusal) || error.code !== 'offline' || ++misses > 60) throw error;
      }
      await new Promise((resolve) => { window.setTimeout(resolve, JOB_POLL_MS); });
    }
  }, [call, fail, poll, refresh, t]);

  const stepText = useCallback((work: Pick<Job, 'step' | 'stepCode' | 'stepParams'>) => {
    const text = translateStep(work.step, logCatalog(preferences.locale), work.stepCode, work.stepParams);
    // Sizes arrive already written, with a point; Vietnamese writes a comma.
    return preferences.locale === 'vi' ? text.replace(/(\d)\.(\d+ [KMG]B)/gu, '$1,$2') : text;
  }, [preferences.locale]);

  const manager = useMemo<Manager>(() => ({ t, fail, preferences, changePreferences, csrfToken, fromApp, signOut, status, archives, call, refresh, follow, stepText, held, want }),
    [t, fail, preferences, changePreferences, csrfToken, fromApp, signOut, status, archives, call, refresh, follow, stepText, held, want]);
  return <ManagerContext.Provider value={manager}>{children}</ManagerContext.Provider>;
}
