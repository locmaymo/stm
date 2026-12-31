import { spawn, type ChildProcess } from 'node:child_process';
import { describeExit, logEvent, logLineText, STOP_REASON_TEXT, stopReasonCode, type Installation, type LogSink, type MessageParams, type ProcessState, type Profile, type StopReason } from '../../../packages/contracts/src/index.js';
import { assertInstallationMarker, RuntimeError, type RuntimeManager } from '../../../packages/sillytavern-runtime/src/index.js';
import { SILLYTAVERN_PORT } from './ports.js';
import { defaultHeapMb } from './heap.js';
import { MANAGER_VERSION } from './version.js';

/**
 * What Node writes when a process has used all the JavaScript memory it was
 * given, just before it aborts. Seen as the last lines SillyTavern prints.
 */
const OUT_OF_MEMORY = /JavaScript heap out of memory|Ineffective mark-compacts near heap limit|Reached heap limit/u;

export interface ProcessSupervisorOptions {
  readonly runtime: RuntimeManager;
  readonly logger?: LogSink;
  readonly now?: () => Date;
  readonly nodePath?: string;
  readonly profileResolver?: (installation: Installation) => Promise<Profile | null>;
  readonly startupTimeoutMs?: number;
  readonly profileLifecycle?: {
    readonly prepare: (profile: Profile, runtimePath: string) => Promise<'data' | 'public'>;
    readonly persist: (profile: Profile, runtimePath: string, runtimeLayout: 'data' | 'public') => Promise<void>;
    readonly legacyHeapMb?: (profile: Profile, runtimePath: string) => Promise<number | null>;
  };
  /**
   * Which port to start SillyTavern on, read at each start.
   *
   * A function rather than a number because the console can move it between
   * one start and the next, and a value captured in the constructor would keep
   * launching on the port it was moved away from.
   */
  readonly port?: () => number;
  /** Test hook; production waits for HTTP on the port above. */
  readonly readinessCheck?: (child: ChildProcess, port: number, signal: AbortSignal) => Promise<void>;
  /** Runtime loader and JSONL destination for privacy-safe usage metrics. */
  readonly instrumentationPath?: string;
  readonly metricsFile?: string;
  /** Where the observer puts the start of the last finished reply, for reply notifications. */
  readonly replyFile?: string;
  /** How much JavaScript memory SillyTavern may use, in MiB, read at each start; null for Node's default. See heap.ts. */
  readonly heapMb?: () => number | null;
}

/** How long SillyTavern gets to end by itself before it is ended. */
const STOP_GRACE_MS = 2_000;
/** How long an ended process may take to be gone. */
const KILL_WAIT_MS = 5_000;
/** How long after the process is gone its last lines may still arrive. */
const LAST_LINES_MS = 300;

/** One attempt at running SillyTavern, from being asked for to being gone. */
interface Run {
  child: ChildProcess | null;
  profile: Profile | null;
  layout: 'data' | 'public';
  /** What ended it, once something has. Nothing of this run writes a state after that but the stop itself. */
  endReason: StopReason | null;
  ending: Promise<void> | null;
  readonly abort: AbortController;
  /** Settles when there is a process, or when there is not going to be one. */
  readonly launched: Promise<void>;
  readonly markLaunched: () => void;
  /** Settles when the process is gone and its last lines are in. */
  readonly gone: Promise<void>;
  readonly markGone: () => void;
  /** The whole of bringing it up; never rejects. */
  started: Promise<void>;
}

function newRun(): Run {
  let markLaunched!: () => void;
  let markGone!: () => void;
  const launched = new Promise<void>((resolve) => { markLaunched = resolve; });
  const gone = new Promise<void>((resolve) => { markGone = resolve; });
  return { child: null, profile: null, layout: 'data', endReason: null, ending: null, abort: new AbortController(), launched, markLaunched, gone, markGone, started: Promise.resolve() };
}

/** SillyTavern held still for work on its files; see `pause`. */
export interface Pause {
  /**
   * Let go. Starts SillyTavern again when it was on, and says how that went.
   * `stayOff` leaves it stopped, for files it must not be started on.
   */
  readonly resume: (options?: { readonly evenAfterCrash?: boolean; readonly stayOff?: boolean }) => Promise<ProcessState>;
}

/**
 * The one place that starts and stops SillyTavern.
 *
 * Two things are kept apart that used to be one: whether somebody wants
 * SillyTavern on (`wanted`), and whether it happens to be up right now. Work
 * that needs it out of the way pauses it and lets go afterwards; what decides
 * whether it comes back is what was wanted, so Stop pressed during a restore
 * is still stopped when the restore is over.
 */
export class ProcessSupervisor {
  private readonly runtime: RuntimeManager;
  private readonly logger: LogSink;
  private readonly now: () => Date;
  private readonly nodePath: string;
  private readonly startupTimeoutMs: number;
  private readonly profileResolver: ((installation: Installation) => Promise<Profile | null>) | undefined;
  private readonly profileLifecycle: ProcessSupervisorOptions['profileLifecycle'];
  private readonly port: () => number;
  private readonly readinessCheck: (child: ChildProcess, port: number, signal: AbortSignal) => Promise<void>;
  private readonly instrumentationPath: string | undefined;
  private readonly metricsFile: string | undefined;
  private readonly replyFile: string | undefined;
  private readonly heapMb: () => number | null;
  /** The memory the running SillyTavern was given, in MiB, for saying so if it runs out. */
  private runHeapMb = 0;
  /** Whether the running SillyTavern said it had run out of memory. */
  private outOfMemory = false;
  /** The run there is, until it is over; null when SillyTavern is off. */
  private run: Run | null = null;
  /** Whether SillyTavern is meant to be on: set by a start, cleared by a stop. */
  private wanted = false;
  /** How many pieces of work are holding SillyTavern still. */
  private holds = 0;
  /** Whether letting go of the last hold is to start it. */
  private due = false;
  /** Set once the manager is on its way out; nothing starts after that. */
  private closed = false;
  /** What a start that was called off is still finishing with the profile. */
  private leftover: Promise<void> = Promise.resolve();
  private buffer = '';
  private current: ProcessState = { status: 'stopped', installationId: null, profileId: null, pid: null, startedAt: null, error: null };
  public constructor(options: ProcessSupervisorOptions) {
    this.runtime = options.runtime;
    this.logger = options.logger ?? ((line) => console.log(logLineText(line)));
    this.now = options.now ?? (() => new Date());
    this.nodePath = options.nodePath ?? process.execPath;
    // The first real launch can compile SillyTavern's frontend before the port
    // is available, especially on free-tier workspaces.
    this.startupTimeoutMs = options.startupTimeoutMs ?? 1_200_000;
    this.profileResolver = options.profileResolver;
    this.profileLifecycle = options.profileLifecycle;
    this.port = options.port ?? (() => SILLYTAVERN_PORT);
    this.readinessCheck = options.readinessCheck ?? ((child, port, signal) => waitForHttpReady(`http://127.0.0.1:${port}/`, child, this.startupTimeoutMs, signal));
    this.instrumentationPath = options.instrumentationPath;
    this.metricsFile = options.metricsFile;
    this.replyFile = options.replyFile;
    this.heapMb = options.heapMb ?? (() => null);
  }

  public getState(): ProcessState { return { ...this.current }; }

  /**
   * Turn SillyTavern on.
   *
   * Answers once it responds, or once it is known not to. Pressed again while
   * it is coming up, the answer is the state the first press has reached;
   * pressed while it is stopping, it starts when that is over; pressed while
   * something holds it still, it starts when that lets go.
   */
  public async start(): Promise<ProcessState> {
    if (this.closed) return this.getState();
    this.wanted = true;
    if (this.holds > 0) { this.due = true; return this.getState(); }
    while (this.run?.ending) await this.run.ending;
    if (!this.wanted || this.closed) return this.getState();
    if (this.holds > 0) { this.due = true; return this.getState(); }
    if (this.run) { await this.run.launched; return this.getState(); }
    const run = newRun();
    this.run = run;
    this.current = { status: 'starting', installationId: this.current.installationId, profileId: this.current.profileId, pid: null, startedAt: null, error: null, stepCode: 'process.preparingProfile' };
    run.started = this.bringUp(run).catch((error: unknown) => { this.failRun(run, this.current.installationId, error instanceof Error ? error.message : 'SillyTavern could not be started'); }).finally(() => { run.markLaunched(); });
    await run.started;
    // Called off: the answer is where the stop ended, not where it was.
    if (run.ending) await run.ending;
    return this.getState();
  }

  /** Turn SillyTavern off, whatever it is in the middle of. It stays off until somebody starts it. */
  public async stop(reason: StopReason = 'requested'): Promise<ProcessState> {
    this.wanted = false;
    this.due = false;
    if (reason === 'shutdown') this.closed = true;
    await this.end(reason);
    return this.getState();
  }

  public async restart(reason: StopReason = 'restart'): Promise<ProcessState> {
    this.wanted = true;
    await this.end(reason);
    return this.wanted ? this.start() : this.getState();
  }

  /**
   * Take SillyTavern out of the way of work on its files.
   *
   * Resolves once nothing of it is touching them any more, a start that was
   * still preparing included. The caller has to let go again with `resume`,
   * whatever became of its work.
   */
  public async pause(reason: StopReason): Promise<Pause> {
    this.holds += 1;
    if (this.run && !this.run.ending) this.due = true;
    // Only a run there is: what the last one failed of stays on the screen.
    if (this.run) await this.end(reason);
    await this.leftover;
    let held = true;
    return {
      resume: async (options = {}) => {
        if (!held) return this.getState();
        held = false;
        this.holds -= 1;
        if (options.evenAfterCrash && this.wanted) this.due = true;
        if (this.holds > 0) return this.getState();
        const due = this.due && this.wanted && !options.stayOff;
        this.due = false;
        return due ? this.start() : this.getState();
      },
    };
  }

  public async close(): Promise<void> { await this.stop('shutdown'); }

  private async bringUp(run: Run): Promise<void> {
    await this.leftover;
    if (run.endReason) return;
    const installation = await this.runtime.getActiveInstallation();
    if (!installation || installation.status !== 'ready') { this.failRun(run, null, 'Install SillyTavern before starting it'); return; }
    const profile = this.profileResolver ? await this.profileResolver(installation) : null;
    // The marker check refuses with a code of its own; keeping it is what lets
    // the panel say which of the two went wrong in the reader's language.
    try { await assertInstallationMarker(installation); }
    catch (error: unknown) { this.failRun(run, installation.id, error instanceof Error ? error.message : 'The SillyTavern installation marker is invalid', error instanceof RuntimeError ? error.code : undefined); return; }
    if (run.endReason) return;
    const port = this.port();
    this.current = { ...this.current, installationId: installation.id, profileId: profile?.id ?? null };
    this.logger(logEvent('sillytavern.starting', `[sillytavern] starting ${installation.resolvedRef} on 127.0.0.1:${port}`, { ref: installation.resolvedRef, port }));
    const args = [
      ...(this.instrumentationPath ? ['--import', this.instrumentationPath] : []),
      'server.js', '--port', port.toString(10), '--browserLaunchEnabled', 'false',
    ];
    let runtimeLayout: 'data' | 'public' = profile?.layout === 'public' ? 'public' : 'data';
    if (profile && this.profileLifecycle) runtimeLayout = await this.profileLifecycle.prepare(profile, installation.runtimePath);
    let legacyHeap = 0;
    if (runtimeLayout === 'public' && profile && this.profileLifecycle?.legacyHeapMb) {
      legacyHeap = await this.profileLifecycle.legacyHeapMb(profile, installation.runtimePath) ?? 0;
      if (legacyHeap) this.logger(logEvent('sillytavern.legacyHeap', `[sillytavern] using ${legacyHeap} MiB heap for the legacy public/ runtime`, { heap: legacyHeap }));
    }
    // Called off while the profile was being prepared: nothing is launched.
    if (run.endReason) return;
    // Whichever is larger: a legacy runtime's own need, or what this machine gives every run.
    const givenHeap = this.heapMb() ?? 0;
    const heapMb = Math.max(legacyHeap, givenHeap);
    if (heapMb) args.unshift(`--max-old-space-size=${heapMb}`);
    if (givenHeap && givenHeap >= legacyHeap) this.logger(logEvent('sillytavern.heap', `[sillytavern] SillyTavern may use ${givenHeap} MiB of memory`, { heap: givenHeap }));
    this.runHeapMb = heapMb || defaultHeapMb();
    this.outOfMemory = false;
    if (profile?.layout === 'data' && runtimeLayout === 'data') args.push('--dataRoot', profile.dataPath, '--configPath', profile.configPath);
    run.profile = profile;
    run.layout = runtimeLayout;
    this.setStep('process.launching', { ref: installation.resolvedRef });
    const child = spawn(this.nodePath, args, {
      cwd: installation.runtimePath,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        STM_VERSION: MANAGER_VERSION,
        ...(this.metricsFile ? { STM_METRICS_FILE: this.metricsFile } : {}),
        ...(this.replyFile ? { STM_REPLY_FILE: this.replyFile } : {}),
      },
    });
    run.child = child;
    this.current = { ...this.current, pid: child.pid ?? null, startedAt: this.now().toISOString() };
    this.follow(run, child);
    run.markLaunched();
    const spawnedAt = Date.now();
    try {
      await Promise.race([this.readinessCheck(child, port, run.abort.signal), run.gone]);
    } catch (error: unknown) {
      if (run.endReason || this.run !== run) return;
      const message = error instanceof Error ? error.message : 'SillyTavern did not become ready';
      await this.end('startupFailed');
      // Not over a start somebody has pressed since.
      if (!this.run) this.fail(installation.id, message);
      return;
    }
    // Stopped, or gone by itself, in the meantime: that has already been said.
    if (run.endReason || this.run !== run) return;
    this.current = withoutStep({ ...this.current, status: 'running' });
    // Most of this is SillyTavern loading its dependency tree, which on a
    // hosted volume is thousands of small reads rather than any real work.
    // Saying how long it took makes that visible instead of inferred.
    this.logger(logEvent('sillytavern.ready', `[sillytavern] ready on 127.0.0.1:${port} after ${((Date.now() - spawnedAt) / 1000).toFixed(1)}s`, { seconds: ((Date.now() - spawnedAt) / 1000).toFixed(1), port }));
  }

  /** Read what the process says, and notice when it is gone. */
  private follow(run: Run, child: ChildProcess): void {
    let buffer = '';
    const consume = (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/u);
      buffer = lines.pop() ?? '';
      for (const line of lines) this.handleLine(line);
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', consume);
    child.stderr?.on('data', consume);
    let over = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (over) return;
      over = true;
      if (buffer.trim()) this.handleLine(buffer);
      buffer = '';
      this.recordExit(run, code, signal);
      run.markGone();
    };
    child.once('error', (error) => {
      // Raised for a kill that failed too, and that process is still there.
      if (child.pid !== undefined) return;
      over = true;
      this.logger(logEvent('sillytavern.spawnFailed', `[sillytavern] ${error.message}`, { reason: error.message }));
      if (!run.endReason && this.run === run) {
        this.run = null;
        this.current = { ...withoutStep(this.current), status: 'error', pid: null, error: error.message };
      }
      run.markGone();
    });
    child.once('close', finish);
    // Something SillyTavern started can outlive it with these pipes open, and
    // then "close" never comes; the process being gone is what counts.
    child.once('exit', (code, signal) => { setTimeout(() => { finish(code, signal); }, LAST_LINES_MS); });
  }

  private recordExit(run: Run, code: number | null, signal: NodeJS.Signals | null): void {
    const reason = run.endReason;
    const exit = describeExit(code, signal);
    // Out of memory is a crash with a cause worth naming: "signal SIGABRT"
    // told the reader nothing they could act on.
    const starved = !reason && code !== 0 && this.outOfMemory;
    if (!reason && this.run === run) {
      this.run = null;
      const crashed = code !== 0;
      // Written out rather than spread, so a code left over from an earlier
      // failure cannot survive into a state that is no longer a failure.
      this.current = {
        status: crashed ? 'error' : 'stopped',
        installationId: this.current.installationId,
        profileId: this.current.profileId,
        pid: null,
        startedAt: this.current.startedAt,
        error: starved ? `SillyTavern ran out of memory (${this.runHeapMb} MiB) and stopped` : crashed ? `SillyTavern exited on its own (${exit})` : null,
        ...(crashed ? { errorCode: starved ? 'sillytavern_out_of_memory' : 'sillytavern_exited' } : {}),
      };
    }
    // "stopped (unknown)" was the same line for a crash, a version switch and
    // the Stop button, which left nothing to act on. A stop this manager
    // asked for names what asked for it; anything else says it was not us.
    this.logger(reason
      ? logEvent(`sillytavern.${stopReasonCode(reason)}`, `[sillytavern] stopped: ${STOP_REASON_TEXT[reason]}`)
      : starved
        ? logEvent('sillytavern.outOfMemory', `[sillytavern] ran out of the ${this.runHeapMb} MiB of memory it may use and stopped (${exit})`, { heap: this.runHeapMb, detail: exit })
        : logEvent('sillytavern.exited', `[sillytavern] exited on its own (${exit})`, { detail: exit }));
  }

  /** End the run there is, and wait for it. A second ask waits for the first one's. */
  private async end(reason: StopReason): Promise<void> {
    const run = this.run;
    if (!run) { this.current = withoutStep({ ...withoutFailure(this.current), status: 'stopped', pid: null }); return; }
    run.ending ??= this.finishRun(run, reason).finally(() => { if (this.run !== run) return; run.ending = null; run.endReason = null; });
    await run.ending;
  }

  private async finishRun(run: Run, reason: StopReason): Promise<void> {
    run.endReason = reason;
    run.abort.abort();
    const child = run.child;
    if (!child) {
      // Nothing launched yet, so there is nothing to wait for before saying
      // so. What the start had begun with the profile is left to finish; the
      // next start, and anything that pauses this, waits for it.
      const { started } = run;
      this.run = null;
      this.leftover = started.then(() => { if (!this.run) this.logger(logEvent(`sillytavern.${stopReasonCode(reason)}`, `[sillytavern] stopped: ${STOP_REASON_TEXT[reason]}`)); });
      this.current = withoutStep({ ...withoutFailure(this.current), status: 'stopped', pid: null });
      return;
    }
    this.current = { ...withoutStep(this.current), status: 'stopping', stepCode: 'process.stopping' };
    if (process.platform !== 'win32') { child.kill('SIGTERM'); await within(run.gone, STOP_GRACE_MS); }
    if (child.exitCode === null && child.signalCode === null) await killProcess(child);
    if (!await within(run.gone, KILL_WAIT_MS)) {
      // Still there, and saying "stopped" over it would only have the next
      // start fail on a port that is taken. Stop can be pressed again.
      this.current = { ...withoutStep(this.current), status: 'error', error: 'SillyTavern did not stop', errorCode: 'sillytavern_not_stopped' };
      this.logger(logEvent('sillytavern.failed', '[sillytavern] SillyTavern did not stop', { reason: 'SillyTavern did not stop' }));
      return;
    }
    // Only a runtime from before data/ keeps the files somewhere of its own.
    // For every other one there is nothing to bring back, and asking anyway
    // had Stop wait for whatever backup was running.
    if (run.profile?.layout === 'data' && run.layout === 'public' && this.profileLifecycle) {
      this.setStep('process.savingData');
      await this.profileLifecycle.persist(run.profile, run.profile.runtimePath, run.layout).catch((error: unknown) => { const detail = error instanceof Error ? error.message : 'unknown error'; this.logger(logEvent('profiles.legacySyncFailed', `[profiles] legacy sync failed: ${detail}`, { reason: detail })); });
    }
    this.run = null;
    this.current = withoutStep({ ...withoutFailure(this.current), status: 'stopped', pid: null });
  }

  private failRun(run: Run, installationId: string | null, error: string, errorCode?: string): void {
    if (run.endReason || this.run !== run) return;
    this.run = null;
    this.fail(installationId, error, errorCode);
  }

  private handleLine(line: string): void {
    const clean = withoutPasswords(line.replace(/\u001b\[[0-?]*[ -\/]*[@-~]/gu, '').trim());
    if (!clean) return;
    if (OUT_OF_MEMORY.test(clean)) this.outOfMemory = true;
    this.logger(`[sillytavern] ${clean}`);
    if (this.current.status !== 'starting') return;
    const phase = startupPhase(clean);
    if (phase) this.setStep(phase.code, phase.params);
  }

  private setStep(code: string, params?: MessageParams): void {
    if (this.current.status !== 'starting' && this.current.status !== 'stopping') return;
    const next: ProcessState = withoutStep(this.current);
    this.current = { ...next, stepCode: code, ...(params ? { stepParams: params } : {}) };
  }

  private fail(installationId: string | null, error: string, errorCode?: string): void {
    this.current = { status: 'error', installationId, profileId: null, pid: null, startedAt: null, error, ...(errorCode ? { errorCode } : {}) };
    this.logger(logEvent('sillytavern.failed', `[sillytavern] ${error}`, { reason: error }));
  }
}

/** Whether something settled in the time given. */
async function within(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(false); }, ms); });
  try { return await Promise.race([work.then(() => true), late]); } finally { clearTimeout(timer); }
}

/**
 * End a process that is not ending by itself.
 *
 * On Windows with everything it started: a plugin's own process left behind
 * there keeps files in the profile open.
 */
async function killProcess(child: ChildProcess): Promise<void> {
  if (process.platform === 'win32' && child.pid !== undefined) {
    const { pid } = child;
    const killed = await new Promise<boolean>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      killer.once('error', () => { resolve(false); });
      killer.once('close', (code) => { resolve(code === 0); });
    });
    if (killed) return;
  }
  child.kill('SIGKILL');
}

/**
 * A line with the password taken out of any address that carries one.
 *
 * SillyTavern prints the proxy it was given in full on every start -
 * `Proxy URL is used: http://user:pass@host:port` - and that line lands in a
 * log the console shows, keeps on disk and offers to download.
 */
export function withoutPasswords(line: string): string {
  return line.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s:@/]+):([^\s@/]+)@/giu, '$1$2:***@');
}

/**
 * The run of SillyTavern a state describes, or null when there is no process.
 *
 * What the door tells a page apart by: a page served by one run and still open
 * after the next has started holds that run's settings, not the files'.
 * `ready` once it has answered.
 */
export function runOf(state: ProcessState): { readonly id: string; readonly ready: boolean } | null {
  if (state.pid === null || !state.startedAt) return null;
  const started = Date.parse(state.startedAt);
  if (!Number.isFinite(started)) return null;
  return { id: `${state.pid.toString(36)}-${started.toString(36)}`, ready: state.status === 'running' };
}

function withoutFailure(state: ProcessState): ProcessState {
  const { errorCode: _code, ...rest } = state;
  return { ...rest, error: null };
}

function withoutStep(state: ProcessState): ProcessState {
  const { stepCode: _code, stepParams: _params, ...rest } = state;
  return rest;
}

/**
 * The part of a start a line of SillyTavern's output announces, if any.
 *
 * Matched on the words SillyTavern prints, which are its own and not a
 * contract: a line that stops matching only means the console keeps showing
 * the step before it, never that the start is reported wrongly.
 */
export function startupPhase(line: string): { code: string; params?: MessageParams } | null {
  if (/^Node version:/u.test(line)) return { code: 'process.nodeStarted' };
  if (/^Using config path:/u.test(line)) return { code: 'process.readingConfig' };
  if (/^Using data root:/u.test(line)) return { code: 'process.openingData' };
  if (/Preparing to migrate user data|^Migrating /u.test(line)) return { code: 'process.migratingData' };
  if (/^Content file .* copied/u.test(line)) return { code: 'process.copyingContent' };
  const version = /^SillyTavern (\d[\w.-]*)$/u.exec(line);
  if (version) return { code: 'process.loadingVersion', params: { version: version[1] ?? '' } };
  if (/^Compiling frontend libraries/u.test(line)) return { code: 'process.compilingFrontend' };
  if (/^webpack .*compiled/u.test(line)) return { code: 'process.frontendCompiled' };
  if (/Auto-updating server plugins|^Initializing plugin|server plugin\(s\) are currently loaded/u.test(line)) return { code: 'process.loadingPlugins' };
  // SillyTavern names the port in the line it announces, which is the one
  // answer that is true whatever the console asked for.
  const listening = /is listening on [^:]*:(?:.*:)?(\d+)/u.exec(line);
  if (listening) return { code: 'process.listening', params: { port: listening[1] ?? '' } };
  if (/^Go to: /u.test(line)) return { code: 'process.waitingForAnswer' };
  return null;
}

async function waitForHttpReady(url: string, child: ChildProcess, timeoutMs: number, signal: AbortSignal): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (signal.aborted) return;
    if (child.exitCode !== null) throw new Error(`SillyTavern exited during startup (code ${child.exitCode ?? 'unknown'})`);
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2_000) });
      if (response.ok || response.status === 401 || response.status === 302) return;
    } catch { /* startup is still in progress */ }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
  throw new Error(`SillyTavern did not become ready on ${new URL(url).host}`);
}
