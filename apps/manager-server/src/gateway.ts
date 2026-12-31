import { Agent, createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { logEvent, logLineText, type AccessGatewayState, type Job, type LogPage, type LogSink, type TailscaleAccess } from '../../../packages/contracts/src/index.js';
import { STM_MARK_PATH, windowJob, windowLogs, windowPage, type WindowLocale, type WindowStore } from './gateway-window.js';
import { GenerationHold, isGenerationRequest } from './generation-hold.js';
import { DOWN_HEADER, INSTANCE_PATH, NOTIFY_PREFIX, NOTIFY_SCRIPT, NOTIFY_SCRIPT_PATH, NOTIFY_WORKER, NOTIFY_WORKER_PATH, PAGE_INSTANCE_HEADER, STALE_HEADER, withNotifyScript, type GatewayReplies } from './gateway-notify.js';
import { PROMPTS_SCRIPT, PROMPTS_SCRIPT_ETAG, PROMPTS_SCRIPT_PATH, withPromptsScript } from './gateway-prompts.js';
import { isPageState, parseReplyReport } from './replies.js';
import { validSubscription } from './web-push.js';
import { verifyPassword } from './password.js';
import { ACCESS_GATEWAY_PORT, SILLYTAVERN_PORT } from './ports.js';
import { RateLimiter, rateLimitTarget, type RequestLike } from './rate-limit.js';

export const ACCESS_COOKIE_NAME = 'stm_access';
/** Scoped to the sign-in path, so SillyTavern never receives it either. */
const LOGIN_COOKIE_NAME = 'stm_login';
export { ACCESS_GATEWAY_PORT } from './ports.js';
const LOGIN_PATH = '/__stm/login';
const LOGOUT_PATH = '/__stm/logout';
/** SillyTavern with the manager's tools over it; see gateway-window.ts. */
export const WINDOW_PATH = '/__stm/window';
const TOOLS_PREFIX = '/__stm/tools/';
/**
 * What a tools request has to carry.
 *
 * A header a form cannot set and a cross-site script cannot send without a
 * preflight this door never answers, so only the window's own script - on
 * this origin - can start a backup with somebody's session cookie.
 */
const TOOLS_HEADER = 'x-stm-tools';
/**
 * SillyTavern's own mark, served from the installation rather than kept here.
 *
 * It is their artwork, so the copy that is shown is the copy they shipped -
 * nothing to fall out of date, and nothing of theirs vendored into this
 * repository. The door works without it; the page simply has no picture.
 */
const LOGO_PATH = '/__stm/logo.png';
const LOGO_TTL_MS = 60_000;
const MAX_LOGO_BYTES = 512 * 1024;
/** Sliding lifetime of an HMAC-signed gateway session cookie. */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Re-sign the cookie once a day of use has passed to extend the sliding window. */
const SESSION_RENEW_MS = 24 * 60 * 60 * 1000;
const MAX_LOGIN_BODY_BYTES = 4 * 1024;
/** What SillyTavern is asked about an extension carries at most an address and a name. */
const MAX_EXTENSION_BODY_BYTES = 64 * 1024;
const EXTENSION_PATH = /^\/api\/extensions\/(?:install|update|delete|version|branches|switch)$/u;
/** A reply a page reports, with up to a thousand characters of it; or a push subscription. */
const MAX_NOTIFY_BODY_BYTES = 16 * 1024;
/** A SillyTavern page larger than this is passed through as it is, without the reply script. */
const MAX_INJECTED_PAGE_BYTES = 4 * 1024 * 1024;
/**
 * How often an idle SSE stream sends a comment line so an upstream reverse
 * proxy with a shorter idle timeout does not drop a slow reply mid-thought.
 */
const SSE_KEEP_ALIVE_MS = 15_000;
/** Standard empty SSE comment, ignored by EventSource and SillyTavern's stream parser. */
const SSE_KEEP_ALIVE_FRAME = Buffer.from(':\n\n');
const MAX_SSE_SNIFF_BYTES = 16;
/** Per-key lockout after consecutive wrong PINs so one bad caller never locks out the owner. */
const LOCKOUT_STEPS_MS = [30_000, 60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
const LOCKOUT_AFTER = 5;
/** Distributed brute-force ceiling across all keys: 200 wrong tries/hour pauses for 60s. */
const GLOBAL_FAILURE_LIMIT = 200;
const GLOBAL_FAILURE_WINDOW_MS = 60 * 60 * 1000;
const GLOBAL_LOCKOUT_MS = 60_000;
/**
 * Headers that describe one hop and must not be forwarded to the next one.
 *
 * Passing `connection` or `transfer-encoding` through makes Node encode a body
 * twice, and passing `upgrade` through on an ordinary request makes SillyTavern
 * answer a handshake nobody started.
 */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

interface GatewayText {
  readonly lang: 'en' | 'vi';
  readonly signIn: string;
  readonly subtitle: string;
  readonly password: string;
  readonly passcode: string;
  readonly digit: string;
  readonly clear: string;
  readonly backspace: string;
  readonly submit: string;
  readonly invalid: string;
  readonly invalidPasscode: string;
  readonly throttled: string;
  readonly unconfigured: string;
  readonly offline: string;
  readonly startingTitle: string;
  readonly stoppedTitle: string;
  readonly stopped: string;
  readonly signedOut: string;
  readonly expired: string;
}

const TEXT: Readonly<Record<'en' | 'vi', GatewayText>> = {
  en: {
    lang: 'en',
    signIn: 'Sign in',
    subtitle: 'This SillyTavern is protected by SillyTavern Manager.',
    password: 'Password',
    passcode: 'Passcode',
    digit: 'Digit {n}',
    clear: 'Clear',
    backspace: 'Delete the last digit',
    submit: 'Sign in',
    invalid: 'That password is not right.',
    invalidPasscode: 'That passcode is not right.',
    throttled: 'Too many attempts. Try again in {seconds} seconds.',
    unconfigured: 'No access password has been set yet. Open SillyTavern Manager on the host machine and set one.',
    offline: 'SillyTavern is not answering yet. It may still be starting.',
    startingTitle: 'Starting',
    stoppedTitle: 'Stopped',
    stopped: 'SillyTavern is stopped. Open SillyTavern Manager to start it again. This page loads again by itself once it is running.',
    signedOut: 'You are signed out.',
    expired: 'This sign-in page is no longer current. Here is a fresh one - try again.',
  },
  vi: {
    lang: 'vi',
    signIn: 'Đăng nhập',
    subtitle: 'SillyTavern này được SillyTavern Manager bảo vệ.',
    password: 'Mật khẩu',
    passcode: 'Mã số',
    digit: 'Số {n}',
    clear: 'Xoá hết',
    backspace: 'Xoá số cuối',
    submit: 'Đăng nhập',
    invalid: 'Mật khẩu không đúng.',
    invalidPasscode: 'Mã không đúng.',
    throttled: 'Thử quá nhiều lần. Hãy thử lại sau {seconds} giây.',
    unconfigured: 'Chưa đặt mật khẩu truy cập. Hãy mở SillyTavern Manager trên máy chủ và đặt một mật khẩu.',
    offline: 'SillyTavern chưa trả lời. Có thể nó vẫn đang khởi động.',
    startingTitle: 'Đang khởi động',
    stoppedTitle: 'Đã dừng',
    stopped: 'SillyTavern đang dừng. Mở SillyTavern Manager để chạy lại. Trang này sẽ tự tải lại khi SillyTavern chạy.',
    signedOut: 'Bạn đã đăng xuất.',
    expired: 'Trang đăng nhập này không còn hiệu lực. Đây là trang mới - hãy thử lại.',
  },
};

/**
 * What the tools window may ask the manager for.
 *
 * Whoever holds the PIN can already read every chat SillyTavern keeps, so
 * starting a backup of that same data, reading the manager's log, restarting
 * SillyTavern, or hiding the floating button asks nothing more dangerous than
 * what the door already grants. Destructive, config-editing, or credential
 * actions are never exposed here.
 *
 * Every `/__stm/tools/*` route requires BOTH a signed-in gateway session cookie
 * (`stm_access`) AND the `x-stm-tools: 1` header.
 */
export interface GatewayTools {
  backup(target: 'local' | 'cloud'): Promise<{ readonly jobId: string } | { readonly unchanged: true } | { readonly error: { readonly status: number; readonly code: string; readonly message: string } }>;
  job(id: string): Job | null;
  logs(after: number): LogPage;
  /** Restart SillyTavern; the only process action allowed from another device. */
  restart?(): Promise<{ readonly ok: true } | { readonly error: { readonly status: number; readonly code: string; readonly message: string } }>;
  /** Persist whether STM's floating button shows over SillyTavern (`extras.button`). */
  setButton?(enabled: boolean): Promise<boolean>;
  /** Active cloud backup store mode, or null when only local backups apply. */
  store?(): Promise<WindowStore>;
  /** Whether local backups are allowed (false in saver mode). */
  localBackup?(): boolean;
  /** Console port on this machine, so the Android app WebView can return to the console. */
  consolePort?(): number;
  /** Path to STM's own `brand-mark.png` from the panel assets. */
  stmMark?(): Promise<string | null>;
}

export interface AccessGatewayOptions {
  readonly logger?: LogSink;
  /** Where SillyTavern's own logo is on disk, if there is an installation. */
  readonly brandLogo?: () => Promise<string | null>;
  readonly port?: number;
  readonly targetHost?: string;
  readonly targetPort?: number;
  readonly now?: () => number;
  readonly sessionTtlMs?: number;
  /** File storing the 32-byte HMAC key (mode 0600) so sessions outlive restarts. */
  readonly keyFile?: string;
  /**
   * Interval between SSE keep-alive comments while a proxied stream is quiet.
   * Set to 0 to disable keep-alive comments.
   */
  readonly sseKeepAliveMs?: number;
  readonly rateLimiter?: RateLimiter;
  /**
   * Origins allowed to hold this gateway in a frame, beyond its own.
   *
   * The manager's own console goes here and nothing else. SillyTavern sends
   * `X-Frame-Options: SAMEORIGIN`, which is decided on origin rather than
   * site, so the console on port 7860 cannot show a page served on 8001 -
   * the frame comes up blank with nothing in the console to say why. Naming
   * the one origin that may do it is narrower than the header it replaces:
   * `SAMEORIGIN` also permits any other page this gateway itself serves.
   */
  readonly frameAncestors?: readonly string[];
  /** Backups and the log, for the tools window. Without them it has none of those. */
  readonly tools?: GatewayTools;
  /** Reply notifications; see gateway-notify.ts. Without them SillyTavern's pages are passed through untouched. */
  readonly replies?: GatewayReplies;
  /** The helper over SillyTavern's list of prompts; see gateway-prompts.ts. */
  readonly promptTools?: () => boolean;
  /** Whether STM's own button floats over SillyTavern in its window; it does unless this says no. */
  readonly button?: () => boolean;
  /**
   * Whether "for all users" means the only user there is, for this request
   * about an extension; see `meansOwnFolder` in shared-extensions.ts. The name
   * is null for one being installed. Without it such requests pass untouched.
   */
  readonly ownExtension?: (name: string | null) => Promise<boolean>;
  /**
   * The manager's current run of SillyTavern, or null when there is none;
   * `ready` once it has answered. A page remembers the run that served it, and
   * a write from a page an older run served is refused; see `FRESH_SCRIPT` in
   * gateway-notify.ts.
   */
  readonly instance?: () => { readonly id: string; readonly ready: boolean } | null;
  /**
   * Why SillyTavern is not answering, asked only when it is not: on its way
   * up or stopped. It decides the words a browser gets in SillyTavern's place.
   */
  readonly whyDown?: () => Promise<GatewayDown>;
}

export type GatewayDown =
  | { readonly state: 'starting' }
  | { readonly state: 'stopped' };

/** What the door says while SillyTavern is not answering, as a heading and a sentence. */
function downWords(down: GatewayDown, text: GatewayText): { readonly title: string; readonly body: string } {
  if (down.state === 'stopped') return { title: text.stoppedTitle, body: text.stopped };
  return { title: text.startingTitle, body: text.offline };
}

/**
 * The only door into SillyTavern that is not the loopback address.
 *
 * SillyTavern is kept bound to 127.0.0.1, so a phone on the same network or a
 * Cloudflare tunnel cannot reach it directly at all. They reach this instead: a
 * listener that asks for the manager's SillyTavern password once, keeps a
 * session cookie, and passes everything else straight through.
 *
 * The manager drives this rather than SillyTavern's own protection because the
 * two mechanisms SillyTavern offers are not usable here. Basic Auth is a
 * browser dialog with no sign-out, no session, and nothing the manager can
 * present or reset, and user accounts only exist from 1.12 on, which left every
 * older version with no password at all. One door works on every version.
 */
export class AccessGateway {
  private readonly logger: LogSink;
  private readonly port: number;
  private readonly targetHost: string;
  /**
   * Not readonly: SillyTavern can be moved to another port while the manager
   * runs, and the door has to follow it to the new one on the next request.
   */
  private targetPort: number;
  private readonly now: () => number;
  private readonly sessionTtlMs: number;
  private readonly sseKeepAliveMs: number;
  private readonly brandLogo: (() => Promise<string | null>) | null;
  private readonly framePolicy: string;
  private readonly tools: GatewayTools | null;
  private readonly replies: GatewayReplies | null;
  private readonly promptTools: () => boolean;
  private readonly button: () => boolean;
  private readonly ownExtension: AccessGatewayOptions['ownExtension'];
  private readonly instance: () => { readonly id: string; readonly ready: boolean } | null;
  private readonly whyDown: () => Promise<GatewayDown>;
  /** Whether the access link has ever been turned on; see `AccessGatewayState.opened`. */
  private opened = false;
  private readonly attempts: RateLimiter;
  private readonly keyFile: string | null;
  private sessionKey: Buffer;
  /**
   * The socket pairs taken over by a protocol upgrade.
   *
   * Once a socket has been upgraded the HTTP server no longer counts it, so
   * closing the server neither closes it nor waits for it. Holding them here is
   * what lets a shutdown actually finish while a page has a socket open.
   */
  private readonly upgraded = new Set<Duplex>();
  /** Upgraded sockets belonging to the secondary Tailscale listener, closed separately from the primary. */
  private readonly secondaryUpgraded = new Set<Duplex>();
  /**
   * How many connections to SillyTavern may be open at once.
   *
   * One page load is hundreds of requests, and a browser asks for them all at
   * the same time. Without a limit that many sockets opened at once, and one
   * of them would be refused - which reached the page as a 502 on a random
   * file and left it loading forever.
   *
   * They are not kept alive, because SillyTavern does not keep them alive: it
   * closes an idle connection out from under a proxy that tries to reuse it,
   * and every request that lands on one of those dies with ECONNRESET.
   */
  private readonly upstreamAgent = new Agent({ keepAlive: false, maxSockets: 64 });
  private server: Server | null = null;
  private secondaryServer: Server | null = null;
  private secondaryHost: string | null = null;
  private lastSecondaryError: string | null = null;
  private listenerQueue: Promise<void> = Promise.resolve();
  private passwordHash: string | null = null;
  private passcode = false;
  /** Per-key consecutive failures and cooldown, so one bad caller never locks out the owner. */
  private readonly lockouts = new Map<string, { failures: number; lockedUntil: number }>();
  /** Distributed failure timestamps across all keys for the 200/hour ceiling. */
  private readonly globalFailures: number[] = [];
  private globalLockedUntil = 0;
  private lan = false;
  private tailscaleEnabled = false;
  private tailscaleHost: string | null = null;
  /**
   * The logo, kept in memory and re-checked on a timer.
   *
   * A timer rather than a subscription because the interesting transition is
   * "nothing installed yet" to "installed", which happens once on a new
   * machine and does not need wiring through three objects to notice.
   */
  private logo: Buffer | null = null;
  private logoCheckedAt = 0;
  /** STM's own mark (`brand-mark.png`), separate from SillyTavern's `logo`. */
  private stmMark: Buffer | null = null;
  private stmMarkCheckedAt = 0;
  private state: Omit<AccessGatewayState, 'sessions' | 'opened'>;

  public constructor(options: AccessGatewayOptions = {}) {
    this.logger = options.logger ?? ((line) => console.log(logLineText(line)));
    this.port = options.port ?? ACCESS_GATEWAY_PORT;
    this.targetHost = options.targetHost ?? '127.0.0.1';
    this.targetPort = options.targetPort ?? SILLYTAVERN_PORT;
    this.now = options.now ?? Date.now;
    this.sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;
    this.sseKeepAliveMs = options.sseKeepAliveMs ?? SSE_KEEP_ALIVE_MS;
    this.brandLogo = options.brandLogo ?? null;
    this.tools = options.tools ?? null;
    this.replies = options.replies ?? null;
    this.promptTools = options.promptTools ?? (() => false);
    this.button = options.button ?? (() => true);
    this.ownExtension = options.ownExtension;
    this.instance = options.instance ?? (() => null);
    this.whyDown = options.whyDown ?? (() => Promise.resolve({ state: 'starting' }));
    // `'self'` so the sign-in page can still be reached inside whatever frame
    // the console put the gateway in; without it, signing in from the embedded
    // view would blank the frame at the one moment it has something to say.
    const ancestors = (options.frameAncestors ?? []).filter((origin) => origin.length > 0);
    // Always `'self'` now: the tools window frames SillyTavern from this very
    // origin, which is what SillyTavern's own `SAMEORIGIN` always allowed.
    this.framePolicy = `frame-ancestors 'self'${ancestors.length > 0 ? ` ${ancestors.join(' ')}` : ''}`;
    // Ten tries per quarter hour per address. The surface behind this is a
    // public tunnel, so the limit guards a password rather than a form.
    this.attempts = options.rateLimiter ?? new RateLimiter({ limit: 10, windowMs: 15 * 60 * 1000, now: this.now });
    this.keyFile = options.keyFile ?? null;
    this.sessionKey = this.loadOrCreateKey();
    this.state = { status: 'stopped', host: null, port: this.port, lan: false, passwordConfigured: false, passcode: false, error: null };
  }

  public getState(): AccessGatewayState { return { ...this.state, opened: this.opened }; }

  public getTailscale(): TailscaleAccess {
    const ready = this.tailscaleHost !== null;
    return {
      status: ready ? 'ready' : 'off',
      enabled: this.tailscaleEnabled,
      url: ready ? `http://${this.tailscaleHost}:${this.state.port}` : null,
    };
  }

  /** The address the secondary Tailscale listener is bound to right now, or null. */
  public getSecondaryHost(): string | null { return this.secondaryHost; }

  /** What the manager remembers about the access link having been turned on. */
  public setOpened(opened: boolean): void { this.opened = opened; }

  /**
   * Follow SillyTavern to another port.
   *
   * Nothing is restarted: the next request opens its connection to the new
   * port, and the sessions already signed in stay signed in, because the door
   * has not changed - only what is behind it.
   */
  public setTargetPort(port: number): void {
    if (this.targetPort === port) return;
    this.targetPort = port;
    this.logger(logEvent('gateway.targetPort', `[gateway] now serving SillyTavern on port ${port}`, { port }));
  }

  public getTargetPort(): number { return this.targetPort; }

  /** Adopts a new password, and rotates the signing key when the credential actually changes. */
  public setPassword(passwordHash: string | null, passcode = false): void {
    // A PIN that changed - not the one read back at start, nor the same one
    // restored - rotates the HMAC key so every signed-in device must re-enter it.
    if (this.passwordHash !== null && this.passwordHash !== passwordHash) {
      this.replies?.revoked();
      this.rotateKey();
    }
    this.passwordHash = passwordHash;
    this.passcode = passcode;
    // A credential that has just been changed is a fresh start for whoever is
    // allowed through it.
    this.lockouts.clear();
    this.globalFailures.length = 0;
    this.globalLockedUntil = 0;
    this.state = { ...this.state, passwordConfigured: passwordHash !== null, passcode };
  }

  public start(lan = this.lan, tailscale?: { readonly enabled: boolean; readonly host: string | null }): Promise<AccessGatewayState> {
    return this.enqueue(() => this.startUnlocked(lan, tailscale));
  }

  public stop(): Promise<AccessGatewayState> {
    return this.enqueue(() => this.stopUnlocked());
  }

  /** Rebinds between this machine only and the whole local network. */
  public setLan(lan: boolean): Promise<AccessGatewayState> {
    return this.enqueue(() => this.setLanUnlocked(lan));
  }

  /** Toggle Tailscale access and reconcile the secondary listener without disturbing the primary. */
  public setTailscale(enabled: boolean, host?: string | null): Promise<AccessGatewayState> {
    return this.enqueue(async () => {
      this.tailscaleEnabled = enabled;
      if (host !== undefined) this.tailscaleHost = host;
      await this.reconcileSecondaryUnlocked();
      return this.getState();
    });
  }

  /** Update the detected Tailscale address and open, rebind, or close only the secondary listener. */
  public setTailscaleHost(host: string | null): Promise<void> {
    return this.enqueue(async () => {
      const previous = this.tailscaleHost;
      this.tailscaleHost = host;
      if (previous === host && this.secondaryHost === this.desiredSecondaryHost()) return;
      await this.reconcileSecondaryUnlocked();
    });
  }

  public async close(): Promise<void> { await this.stop(); }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.listenerQueue.then(operation, operation);
    this.listenerQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private createHttpServer(upgraded: Set<Duplex>): Server {
    const server = createServer((request, response) => { this.handle(request, response); });
    server.on('upgrade', (request, socket, head) => { this.handleUpgrade(request, socket as Duplex, head, upgraded); });
    // A malformed request line from a scanner on an open port must not be able
    // to end the manager process.
    server.on('clientError', (_error, socket) => { (socket as Duplex).destroy(); });
    server.requestTimeout = 0;
    server.timeout = 0;
    server.headersTimeout = 120_000;
    server.keepAliveTimeout = 120_000;
    return server;
  }

  private desiredSecondaryHost(): string | null {
    if (!this.server || this.lan || !this.tailscaleEnabled || !this.tailscaleHost) return null;
    return this.tailscaleHost;
  }

  private async startUnlocked(lan = this.lan, tailscale?: { readonly enabled: boolean; readonly host: string | null }): Promise<AccessGatewayState> {
    if (tailscale !== undefined) {
      this.tailscaleEnabled = tailscale.enabled;
      this.tailscaleHost = tailscale.host;
    }
    if (this.server) return this.setLanUnlocked(lan);
    this.lan = lan;
    const host = lan ? '0.0.0.0' : '127.0.0.1';
    const server = this.createHttpServer(this.upgraded);
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => { server.removeListener('listening', onListening); reject(error); };
        const onListening = (): void => { server.removeListener('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(this.port, host);
      });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : 'the access gateway could not start';
      this.state = { status: 'error', host: null, port: this.port, lan, passwordConfigured: this.passwordHash !== null, passcode: this.passcode, error: reason };
      this.logger(logEvent('gateway.failed', `[gateway] ${reason}`, { reason }));
      return this.getState();
    }
    this.server = server;
    await Promise.all([this.refreshLogo(), this.refreshStmMark()]);
    const address = server.address();
    const port = address && typeof address !== 'string' ? address.port : this.port;
    this.state = { status: 'running', host, port, lan, passwordConfigured: this.passwordHash !== null, passcode: this.passcode, error: null };
    this.logger(lan
      ? logEvent('gateway.startedLan', `[gateway] SillyTavern access is open to this network on port ${port}`, { port })
      : logEvent('gateway.startedLocal', `[gateway] SillyTavern access is listening on 127.0.0.1:${port}`, { port }));
    await this.reconcileSecondaryUnlocked();
    return this.getState();
  }

  private async stopUnlocked(): Promise<AccessGatewayState> {
    await this.closeSecondaryUnlocked(false);
    const server = this.server;
    this.server = null;
    if (server) {
      for (const socket of this.upgraded) socket.destroy();
      this.upgraded.clear();
      this.upstreamAgent.destroy();
      await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
      this.logger(logEvent('gateway.stopped', '[gateway] SillyTavern access is closed'));
    }
    this.state = { ...this.state, status: 'stopped', host: null };
    return this.getState();
  }

  private async setLanUnlocked(lan: boolean): Promise<AccessGatewayState> {
    if (this.server && lan === this.lan) {
      await this.reconcileSecondaryUnlocked();
      return this.getState();
    }
    this.lan = lan;
    if (!this.server) { this.state = { ...this.state, lan }; return this.getState(); }
    await this.stopUnlocked();
    return this.startUnlocked(lan);
  }

  private async closeSecondaryUnlocked(logClose: boolean): Promise<void> {
    const secondary = this.secondaryServer;
    const previousHost = this.secondaryHost;
    this.secondaryServer = null;
    this.secondaryHost = null;
    this.lastSecondaryError = null;
    if (!secondary) return;
    for (const socket of this.secondaryUpgraded) socket.destroy();
    this.secondaryUpgraded.clear();
    await new Promise<void>((resolve) => { secondary.close(() => resolve()); secondary.closeAllConnections(); });
    if (logClose && previousHost) {
      this.logger(logEvent('gateway.stoppedTailscale', `[gateway] SillyTavern Tailscale access on ${previousHost}:${this.state.port} is closed`, { host: previousHost, port: this.state.port }));
    }
  }

  /** Open, rebind, or close the Tailscale-only listener while keeping the primary untouched. */
  private async reconcileSecondaryUnlocked(): Promise<void> {
    const wanted = this.desiredSecondaryHost();
    if (this.secondaryServer && this.secondaryHost === wanted) return;
    if (this.secondaryServer) await this.closeSecondaryUnlocked(true);
    if (!wanted) return;
    const port = this.state.port;
    const secondary = this.createHttpServer(this.secondaryUpgraded);
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => { secondary.removeListener('listening', onListening); reject(error); };
        const onListening = (): void => { secondary.removeListener('error', onError); resolve(); };
        secondary.once('error', onError);
        secondary.once('listening', onListening);
        secondary.listen(port, wanted);
      });
      this.secondaryServer = secondary;
      this.secondaryHost = wanted;
      this.lastSecondaryError = null;
      this.logger(logEvent('gateway.startedTailscale', `[gateway] SillyTavern access is open over Tailscale on ${wanted}:${port}`, { host: wanted, port }));
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : 'the Tailscale listener could not start';
      const key = `${wanted}:${port}|${reason}`;
      if (this.lastSecondaryError !== key) {
        this.lastSecondaryError = key;
        this.logger(logEvent('gateway.tailscaleFailed', `[gateway] SillyTavern Tailscale access could not listen on ${wanted}:${port}: ${reason}`, { host: wanted, port, reason }));
      }
    }
  }

  /**
   * Ends every session at once by rotating the HMAC signing key, without
   * changing the passcode.
   */
  public signOutEveryone(): void {
    this.rotateKey();
    this.replies?.revoked();
    this.logger(logEvent('gateway.signedOutAll', '[gateway] signed every device out of SillyTavern'));
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const pathname = requestPath(request);
    const text = TEXT[localeOf(request)];
    if (pathname === LOGOUT_PATH) {
      response.setHeader('Set-Cookie', this.cookie(request, '', 0));
      this.sendLogin(request, response, 200, text, text.signedOut);
      return;
    }
    if (pathname === LOGO_PATH) { this.sendLogo(response); return; }
    if (pathname === STM_MARK_PATH) { void this.sendStmMark(response); return; }
    if (pathname === LOGIN_PATH && (request.method ?? 'GET') === 'POST') { void this.handleLogin(request, response, text); return; }
    const session = this.verifySession(cookieValue(request.headers.cookie, ACCESS_COOKIE_NAME));
    if (session) {
      if (pathname === LOGIN_PATH) { redirect(response, '/'); return; }
      this.attachRenewedCookie(request, response, session);
      if (pathname === WINDOW_PATH) { void this.sendWindow(request, response); return; }
      if (pathname.startsWith(TOOLS_PREFIX)) { void this.handleTools(request, response, pathname); return; }
      if (this.replies && (pathname === NOTIFY_SCRIPT_PATH || pathname === NOTIFY_WORKER_PATH || pathname.startsWith(NOTIFY_PREFIX))) { void this.handleNotify(request, response, pathname, this.replies); return; }
      if (this.promptTools() && pathname === PROMPTS_SCRIPT_PATH) { this.sendPromptsScript(request, response); return; }
      if (pathname === INSTANCE_PATH) { void this.sendInstance(request, response, text); return; }
      if (this.staleWrite(request)) {
        response.writeHead(409, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', [STALE_HEADER]: '1' });
        response.end(JSON.stringify({ error: { code: 'stale_page', message: 'SillyTavern was started again since this page was loaded; load it again' } }));
        return;
      }
      if (this.ownExtension && request.method === 'POST' && EXTENSION_PATH.test(pathname)) { void this.proxyExtension(request, response, text, this.ownExtension); return; }
      this.proxy(request, response, text);
      return;
    }
    if (pathname === LOGIN_PATH) { this.sendLogin(request, response, 200, text, null); return; }
    // A browser opening a page gets the door. Anything else - an asset, an API
    // call from a page that was open before the session expired - gets a status
    // it can act on rather than a login page parsed as JSON.
    if (wantsDocument(request)) { this.sendLogin(request, response, 401, text, null, pathname); return; }
    sendJson(response, 401, { error: { code: 'login_required', message: 'Sign in to SillyTavern first' } });
  }

  private async handleLogin(request: IncomingMessage, response: ServerResponse, text: GatewayText): Promise<void> {
    if (!this.passwordHash) { this.sendLogin(request, response, 503, text, text.unconfigured); return; }
    let body: string;
    try { body = await readBody(request, MAX_LOGIN_BODY_BYTES); }
    catch { this.sendLogin(request, response, 413, text, this.wrongCredential(text)); return; }
    const form = new URLSearchParams(body);
    // Every sign-in page carries a token that is also set as a cookie, and a
    // submission has to return both. That is what makes this a sign-in from
    // this page rather than from somewhere else, and unlike the Origin header
    // it is not something an embedded or sandboxed browser can strip: one of
    // those sends `Origin: null`, which would leave the person holding the
    // right password told it was wrong, with nothing to do about it.
    if (!matchingToken(form.get('token'), cookieValue(request.headers.cookie, LOGIN_COOKIE_NAME))) {
      this.sendLogin(request, response, 403, text, text.expired, form.get('next') ?? undefined);
      return;
    }
    const key = rateLimitTarget(request).key;
    const globalLocked = this.globalLockedFor();
    if (globalLocked > 0) {
      response.setHeader('Retry-After', String(globalLocked));
      this.sendLogin(request, response, 429, text, text.throttled.replace('{seconds}', String(globalLocked)), form.get('next') ?? undefined);
      return;
    }
    const locked = this.lockedFor(key);
    if (locked > 0) {
      response.setHeader('Retry-After', String(locked));
      this.sendLogin(request, response, 429, text, text.throttled.replace('{seconds}', String(locked)), form.get('next') ?? undefined);
      return;
    }
    const limit = this.attempts.checkRequest(request);
    if (!limit.allowed) {
      response.setHeader('Retry-After', String(limit.retryAfterSeconds));
      this.sendLogin(request, response, 429, text, text.throttled.replace('{seconds}', String(limit.retryAfterSeconds)));
      return;
    }
    const password = form.get('password') ?? '';
    if (!password || !verifyPassword(password, this.passwordHash)) {
      const wait = this.recordFailure(key);
      this.logger(logEvent('gateway.rejected', `[gateway] rejected a sign-in from ${key}`, { address: key }));
      this.sendLogin(request, response, 401, text, wait > 0 ? text.throttled.replace('{seconds}', String(wait)) : this.wrongCredential(text), form.get('next') ?? undefined);
      return;
    }
    this.attempts.clearRequest(request);
    this.lockouts.delete(key);
    const token = this.signSession();
    response.setHeader('Set-Cookie', this.cookie(request, token, Math.floor(this.sessionTtlMs / 1000)));
    this.logger(logEvent('gateway.signedIn', `[gateway] signed in from ${key}`, { address: key }));
    redirect(response, safeNext(form.get('next')));
  }

  /** A passcode is not a password, and being told the wrong one is not is worse. */
  private wrongCredential(text: GatewayText): string {
    return this.passcode ? text.invalidPasscode : text.invalid;
  }

  private lockedFor(key: string): number {
    const entry = this.lockouts.get(key);
    if (!entry) return 0;
    const now = this.now();
    if (entry.lockedUntil <= now) return 0;
    return Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000));
  }

  private globalLockedFor(): number {
    const now = this.now();
    if (this.globalLockedUntil <= now) return 0;
    return Math.max(1, Math.ceil((this.globalLockedUntil - now) / 1000));
  }

  private recordFailure(key: string): number {
    const now = this.now();
    if (this.lockouts.size > 1000) {
      for (const [candidate, state] of this.lockouts) {
        if (state.lockedUntil <= now) this.lockouts.delete(candidate);
      }
    }
    const entry = this.lockouts.get(key) ?? { failures: 0, lockedUntil: 0 };
    entry.failures += 1;
    let keyWait = 0;
    if (entry.failures >= LOCKOUT_AFTER) {
      const step = Math.min(entry.failures - LOCKOUT_AFTER, LOCKOUT_STEPS_MS.length - 1);
      const waitMs = LOCKOUT_STEPS_MS[step] ?? 0;
      entry.lockedUntil = Math.max(entry.lockedUntil, now + waitMs);
      keyWait = Math.max(0, Math.ceil((entry.lockedUntil - now) / 1000));
    }
    this.lockouts.set(key, entry);

    // Distributed brute-force ceiling across all addresses.
    while (this.globalFailures[0] !== undefined && this.globalFailures[0] <= now - GLOBAL_FAILURE_WINDOW_MS) {
      this.globalFailures.shift();
    }
    this.globalFailures.push(now);
    let globalWait = 0;
    if (this.globalFailures.length >= GLOBAL_FAILURE_LIMIT) {
      this.globalLockedUntil = Math.max(this.globalLockedUntil, now + GLOBAL_LOCKOUT_MS);
      globalWait = Math.max(0, Math.ceil((this.globalLockedUntil - now) / 1000));
    }
    return Math.max(keyWait, globalWait);
  }

  /**
   * Which run of SillyTavern is answering, for a page deciding whether it is
   * out of date. Null until a run has answered: a page told to load again
   * while SillyTavern is still starting would load a page saying so.
   *
   * With no run answering, also what to tell the reader instead (`down`), so
   * the page can cover itself with that rather than fail request by request.
   */
  private async sendInstance(request: IncomingMessage, response: ServerResponse, text: GatewayText): Promise<void> {
    if (request.headers[TOOLS_HEADER] !== '1') { sendJson(response, 403, { error: { code: 'forbidden', message: 'Only for SillyTavern pages served here' } }); return; }
    const run = this.instance();
    const instance = run?.ready ? run.id : null;
    const down = instance === null ? downWords(await this.downState(), text) : null;
    response.setHeader('cache-control', 'no-store');
    sendJson(response, 200, { instance, down });
  }

  /** Never fails: a question that cannot be answered is taken to mean it is on its way up. */
  private async downState(): Promise<GatewayDown> {
    try { return await this.whyDown(); } catch { return { state: 'starting' }; }
  }

  /**
   * A write from a page that an earlier run of SillyTavern served.
   *
   * Only a page carrying the script says which run it came from, so anything
   * else - another client, a page from before this existed - is let through as
   * it always was. Reads go through too: what they return is current. And so
   * does everything until a run has answered, which leaves SillyTavern's own
   * error to say that it is not up yet.
   */
  private staleWrite(request: IncomingMessage): boolean {
    const method = (request.method ?? 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
    const page = request.headers[PAGE_INSTANCE_HEADER];
    if (typeof page !== 'string' || page.length === 0) return false;
    const run = this.instance();
    return run !== null && run.ready && page !== run.id;
  }

  /**
   * Pass on a request about an extension, saying whose folder it is really in.
   *
   * SillyTavern asks "just for me" or "for all users", and most people press
   * the second without knowing what it is. On a SillyTavern with one user it
   * means the same thing, except that the extension lands where no backup
   * looks. So it is installed in the user's folder from the start, and a page
   * that still believes one of these to be everybody's can update or remove it.
   */
  private async proxyExtension(request: IncomingMessage, response: ServerResponse, text: GatewayText, own: NonNullable<AccessGatewayOptions['ownExtension']>): Promise<void> {
    let body: string;
    try { body = await readBody(request, MAX_EXTENSION_BODY_BYTES); }
    catch { response.destroy(); return; }
    try {
      const asked: unknown = JSON.parse(body);
      if (typeof asked === 'object' && asked !== null && 'global' in asked && asked.global === true) {
        const name = 'extensionName' in asked && typeof asked.extensionName === 'string' ? asked.extensionName : null;
        if (await own(requestPath(request).endsWith('/install') ? null : name ?? '')) body = JSON.stringify({ ...asked, global: false });
      }
    } catch { /* not ours to judge: SillyTavern answers it as it is */ }
    this.proxy(request, response, text, 0, body);
  }

  private proxy(request: IncomingMessage, response: ServerResponse, text: GatewayText, attempt = 0, body: string | null = null): void {
    const method = (request.method ?? 'GET').toUpperCase();
    const bodyless = method === 'GET' || method === 'HEAD';
    // A page opened in the browser gets scripts of this door's, so it is asked for
    // whole and unzipped: there is nothing to add to a compressed one, and an
    // answer that it has not changed would keep a copy without the script.
    const page = (this.replies !== null || this.promptTools()) && method === 'GET' && opensDocument(request);
    const headers = forwardedHeaders(request);
    if (body !== null) headers['content-length'] = String(Buffer.byteLength(body));
    if (page) for (const name of ['accept-encoding', 'if-none-match', 'if-modified-since']) delete headers[name];
    let answered = false;
    const hold = this.sseKeepAliveMs > 0 && isGenerationRequest(request)
      ? new GenerationHold(request, response, {
        intervalMs: this.sseKeepAliveMs,
        headers: (own) => this.framed(own),
        pipeStream: (from, to) => this.pipeSseStream(from, to, true),
      })
      : null;
    // What was started as plain text cannot go on compressed.
    if (hold) delete headers['accept-encoding'];
    const upstream = httpRequest({
      host: this.targetHost,
      port: this.targetPort,
      method,
      path: request.url ?? '/',
      headers,
      agent: this.upstreamAgent,
    }, (upstreamResponse) => {
      answered = true;
      if (hold?.take(upstreamResponse)) return;
      if (page && (upstreamResponse.statusCode ?? 0) === 200 && isPlainHtml(upstreamResponse)) { this.injectNotify(upstreamResponse, response); return; }
      const candidate = this.sseKeepAliveMs > 0 ? sseCandidate(upstreamResponse) : 'no';
      const responseHdrs = mergeSetCookie(response, this.framed(responseHeaders(upstreamResponse)));
      if (candidate === 'confirmed' && !hasHeader(responseHdrs, 'x-accel-buffering')) {
        responseHdrs['x-accel-buffering'] = 'no';
      }
      response.writeHead(upstreamResponse.statusCode ?? 502, responseHdrs);
      if (candidate === 'no') {
        // No compression, no buffering: a token stream has to arrive as it is
        // produced or generation looks frozen until it finishes.
        upstreamResponse.pipe(response);
        return;
      }
      this.pipeSseStream(upstreamResponse, response, candidate === 'confirmed');
    });
    upstream.setTimeout(0);
    upstream.on('error', (error: Error) => {
      if (hold?.holding && !answered) {
        this.logger(logEvent('gateway.upstreamFailed', `[gateway] ${request.url ?? '/'} did not reach SillyTavern: ${error.message}`, { path: request.url ?? '/', reason: error.message }));
        hold.fail('SillyTavern stopped before it answered');
        return;
      }
      if (response.headersSent) { response.destroy(); return; }
      // A connection closed before it answered is not an answer. Asking once
      // more costs nothing when the request carried no body, and it is the
      // difference between a page that loads and one that sits on a spinner
      // because a single file of hundreds happened to lose the race.
      if (bodyless && attempt === 0) { this.proxy(request, response, text, 1); return; }
      this.logger(logEvent('gateway.upstreamFailed', `[gateway] ${request.url ?? '/'} did not reach SillyTavern: ${error.message}`, { path: request.url ?? '/', reason: error.message }));
      void this.downState().then((down) => {
        if (response.headersSent || response.destroyed) return;
        // Marked, so a page still open asks why at once and covers itself
        // with the answer instead of failing request by request.
        response.writeHead(502, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', [DOWN_HEADER]: '1' });
        // A browser that opened a page here is shown SillyTavern as soon as
        // it answers again, sooner while it is on its way up.
        response.end(errorPage(downWords(down, text).body, down.state === 'starting' ? 5 : 15));
      });
    });
    response.on('close', () => { if (!response.writableEnded) upstream.destroy(); });
    if (bodyless) upstream.end();
    else if (body !== null) upstream.end(body);
    else request.pipe(upstream);
  }

  /**
   * Forwards an SSE (or candidate SSE) stream without buffering while emitting
   * empty SSE comments (`:\n\n`) whenever upstream goes quiet between events.
   *
   * Some hosted reverse proxies close a connection that carries no bytes for a
   * couple of minutes, even while a reasoning model is still working. SillyTavern
   * also streams replies through `forwardFetchResponse` without copying the
   * upstream `Content-Type`, so a chunked 200 without a content type is sniffed
   * on its opening bytes and only treated as SSE if those bytes start an SSE
   * frame. Comments are written strictly at event boundaries (`\n\n` / `\r\n\r\n`
   * / `\r\r`), never in the middle of a split chunk.
   */
  private pipeSseStream(upstreamResponse: IncomingMessage, response: ServerResponse, initiallyConfirmed: boolean): void {
    response.flushHeaders();
    let confirmed = initiallyConfirmed;
    let sniffing = !initiallyConfirmed;
    let sniffChunks: Buffer[] = [];
    let sniffSize = 0;
    let sawBytes = false;
    let tail: Buffer = Buffer.alloc(0);
    let backpressured = false;
    let ended = false;
    let timer: NodeJS.Timeout | null = null;

    const stopTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleKeepAlive = (): void => {
      stopTimer();
      if (!confirmed || ended || backpressured || response.writableEnded || response.destroyed) return;
      timer = setTimeout(() => {
        timer = null;
        if (ended || backpressured || response.writableEnded || response.destroyed) return;
        if (!atSseEventBoundary(sawBytes, tail)) return;
        if (!response.write(SSE_KEEP_ALIVE_FRAME)) {
          backpressured = true;
          upstreamResponse.pause();
          response.once('drain', () => {
            backpressured = false;
            if (!ended && !response.destroyed) {
              upstreamResponse.resume();
              scheduleKeepAlive();
            }
          });
          return;
        }
        scheduleKeepAlive();
      }, this.sseKeepAliveMs);
      timer.unref();
    };

    if (confirmed) scheduleKeepAlive();

    upstreamResponse.on('data', (chunk: Buffer) => {
      if (ended || response.writableEnded || response.destroyed) return;
      stopTimer();
      if (chunk.length > 0) {
        sawBytes = true;
        tail = updateTail(tail, chunk);
        if (sniffing) {
          sniffChunks.push(chunk);
          sniffSize += chunk.length;
          const prefix = Buffer.concat(sniffChunks, Math.min(sniffSize, MAX_SSE_SNIFF_BYTES)).toString('utf8');
          const verdict = looksLikeSseStart(prefix);
          if (verdict === 'yes') {
            confirmed = true;
            sniffing = false;
            sniffChunks = [];
          } else if (verdict === 'no' || sniffSize >= MAX_SSE_SNIFF_BYTES) {
            sniffing = false;
            sniffChunks = [];
          }
        }
      }
      if (!response.write(chunk)) {
        backpressured = true;
        upstreamResponse.pause();
        response.once('drain', () => {
          backpressured = false;
          if (!ended && !response.destroyed) {
            upstreamResponse.resume();
            scheduleKeepAlive();
          }
        });
        return;
      }
      scheduleKeepAlive();
    });

    upstreamResponse.on('end', () => {
      ended = true;
      stopTimer();
      if (!response.writableEnded && !response.destroyed) response.end();
    });

    upstreamResponse.on('error', () => {
      ended = true;
      stopTimer();
      if (!response.destroyed) response.destroy();
    });

    upstreamResponse.on('close', () => {
      if (!ended) {
        ended = true;
        stopTimer();
        if (!response.writableEnded && !response.destroyed) response.destroy();
      }
    });

    response.once('close', () => {
      ended = true;
      stopTimer();
    });
  }

  /**
   * SillyTavern's page with this door's scripts in it: the one for reply
   * notifications and the prompt helper, whichever of them it has.
   *
   * The page is a hundred-odd kilobytes and is read whole before it is sent,
   * which it can be: nothing in it streams. One that is not a whole document,
   * or is far larger than any SillyTavern page, is sent on as it came.
   */
  private injectNotify(upstreamResponse: IncomingMessage, response: ServerResponse): void {
    const chunks: Buffer[] = [];
    let size = 0;
    const headers = mergeSetCookie(response, this.framed(responseHeaders(upstreamResponse)));
    const collect = (chunk: Buffer): void => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= MAX_INJECTED_PAGE_BYTES) return;
      upstreamResponse.off('data', collect);
      upstreamResponse.off('end', finish);
      response.writeHead(200, headers);
      for (const held of chunks) response.write(held);
      chunks.length = 0;
      upstreamResponse.pipe(response);
    };
    const finish = (): void => {
      const original = Buffer.concat(chunks);
      const html = original.toString('utf8');
      let changed = html;
      if (this.replies) changed = withNotifyScript(changed, this.instance()?.id ?? null) ?? changed;
      if (this.promptTools()) changed = withPromptsScript(changed) ?? changed;
      const body = changed === html ? original : Buffer.from(changed, 'utf8');
      for (const name of Object.keys(headers)) {
        if (['content-length', 'etag', 'last-modified'].includes(name.toLowerCase())) delete headers[name];
      }
      headers['content-length'] = String(body.length);
      // Asked for again each time, so a copy kept from before the script was
      // added, or after it changed, is never the one shown.
      headers['cache-control'] = 'no-cache';
      response.writeHead(200, headers);
      response.end(body);
    };
    upstreamResponse.on('data', collect);
    upstreamResponse.on('end', finish);
    upstreamResponse.on('error', () => response.destroy());
  }

  /** The prompt helper's script. It asks nothing of the manager, so this is all there is of it here. */
  private sendPromptsScript(request: IncomingMessage, response: ServerResponse): void {
    if ((request.method ?? 'GET').toUpperCase() !== 'GET') { sendJson(response, 405, { error: { code: 'method_not_allowed', message: 'Only GET' } }); return; }
    // Asked about with every page, sent again only after an update: it is too
    // long to go through a tunnel to a phone each time.
    if (request.headers['if-none-match'] === PROMPTS_SCRIPT_ETAG) { response.writeHead(304, { etag: PROMPTS_SCRIPT_ETAG, 'cache-control': 'private, no-cache' }); response.end(); return; }
    response.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': Buffer.byteLength(PROMPTS_SCRIPT),
      'cache-control': 'private, no-cache',
      etag: PROMPTS_SCRIPT_ETAG,
      'x-content-type-options': 'nosniff',
    });
    response.end(PROMPTS_SCRIPT);
  }

  /** The reply script, its service worker, and the requests the script makes. */
  private async handleNotify(request: IncomingMessage, response: ServerResponse, pathname: string, replies: GatewayReplies): Promise<void> {
    const method = (request.method ?? 'GET').toUpperCase();
    if (pathname === NOTIFY_SCRIPT_PATH || pathname === NOTIFY_WORKER_PATH) {
      if (method !== 'GET') { sendJson(response, 405, { error: { code: 'method_not_allowed', message: 'Only GET' } }); return; }
      const body = pathname === NOTIFY_SCRIPT_PATH ? NOTIFY_SCRIPT : NOTIFY_WORKER;
      response.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        // The worker lives under /__stm/ and looks after SillyTavern's pages at /.
        ...(pathname === NOTIFY_WORKER_PATH ? { 'service-worker-allowed': '/' } : {}),
      });
      response.end(body);
      return;
    }
    // The same rule as the tools: a header a form cannot set, so only a
    // script on this origin can act with somebody's session cookie.
    if (request.headers[TOOLS_HEADER] !== '1') { sendJson(response, 403, { error: { code: 'forbidden', message: 'Only for SillyTavern pages served here' } }); return; }
    const url = new URL(request.url ?? '/', 'http://gateway.invalid');
    const read = async (): Promise<Record<string, unknown> | null> => {
      try {
        const parsed: unknown = JSON.parse(await readBody(request, MAX_NOTIFY_BODY_BYTES) || '{}');
        return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : null;
      } catch { return null; }
    };
    try {
      if (pathname === `${NOTIFY_PREFIX}presence` && method === 'POST') {
        const body = await read();
        const page = typeof body?.page === 'string' ? body.page.slice(0, 64) : '';
        const state = body?.state;
        if (!page || !isPageState(state)) { sendJson(response, 400, { error: { code: 'invalid_input', message: 'A page and its state are required' } }); return; }
        replies.presence(page, state);
        sendJson(response, 200, { anyone: await replies.anyone() });
        return;
      }
      if (pathname === `${NOTIFY_PREFIX}reply` && method === 'POST') {
        const report = parseReplyReport(await read());
        if (!report) { sendJson(response, 400, { error: { code: 'invalid_input', message: 'That is not a reply' } }); return; }
        void replies.reply(report).catch(() => undefined);
        sendJson(response, 202, { told: true });
        return;
      }
      if (pathname === `${NOTIFY_PREFIX}expect` && method === 'POST') {
        const report = parseReplyReport(await read());
        if (!report) { sendJson(response, 400, { error: { code: 'invalid_input', message: 'That is not a conversation' } }); return; }
        replies.expect(report);
        sendJson(response, 202, { expected: true });
        return;
      }
      if (pathname === `${NOTIFY_PREFIX}push` && method === 'GET') {
        const endpoint = url.searchParams.get('endpoint');
        const preview = endpoint ? await replies.preview(endpoint) : null;
        sendJson(response, 200, { publicKey: await replies.publicKey(), subscribed: preview !== null, preview: preview ?? true });
        return;
      }
      if (pathname === `${NOTIFY_PREFIX}push` && method === 'PUT') {
        const body = await read();
        if (typeof body?.endpoint !== 'string' || typeof body.preview !== 'boolean') { sendJson(response, 400, { error: { code: 'invalid_input', message: 'An endpoint and whether to show what was said are required' } }); return; }
        if (!await replies.setPreview(body.endpoint, body.preview)) { sendJson(response, 404, { error: { code: 'not_subscribed', message: 'This browser is not subscribed' } }); return; }
        sendJson(response, 200, { subscribed: true, preview: body.preview });
        return;
      }
      if (pathname === `${NOTIFY_PREFIX}push` && method === 'POST') {
        const body = await read();
        const subscription = body?.subscription;
        if (!validSubscription(subscription)) { sendJson(response, 400, { error: { code: 'invalid_input', message: 'That is not a push subscription' } }); return; }
        await replies.subscribe({ endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, auth: subscription.keys.auth, locale: body?.locale === 'vi' ? 'vi' : 'en' });
        sendJson(response, 201, { subscribed: true });
        return;
      }
      if (pathname === `${NOTIFY_PREFIX}push` && method === 'DELETE') {
        const body = await read();
        if (typeof body?.endpoint !== 'string') { sendJson(response, 400, { error: { code: 'invalid_input', message: 'An endpoint is required' } }); return; }
        await replies.unsubscribe(body.endpoint);
        sendJson(response, 200, { subscribed: false });
        return;
      }
      sendJson(response, 404, { error: { code: 'not_found', message: 'Nothing here' } });
    } catch (error: unknown) {
      sendJson(response, 500, { error: { code: 'notify_failed', message: error instanceof Error ? error.message : 'That did not work' } });
    }
  }

  private handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, upgraded: Set<Duplex> = this.upgraded): void {
    if (!this.authenticated(request)) { socket.destroy(); return; }
    // Bytes the client already sent after its request line belong to the
    // conversation, so put them back where the pipe below will find them.
    if (head.length > 0) socket.unshift(head);
    const upstream = httpRequest({
      host: this.targetHost,
      port: this.targetPort,
      method: request.method ?? 'GET',
      path: request.url ?? '/',
      headers: forwardedHeaders(request, true),
      // An upgraded connection belongs to one conversation for its whole life,
      // so it must not come from, or return to, a pool.
      agent: false,
    });
    upstream.on('upgrade', (upstreamResponse, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 ${upstreamResponse.statusCode ?? 101} ${upstreamResponse.statusMessage ?? 'Switching Protocols'}`];
      for (const [name, value] of Object.entries(upstreamResponse.headers)) {
        for (const single of Array.isArray(value) ? value : [value]) if (single !== undefined) lines.push(`${name}: ${single}`);
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead.length > 0) upstreamSocket.unshift(upstreamHead);
      // An upgraded socket is no longer the HTTP server's to close, so one half
      // going away has to take the other with it. Without this a closed tab
      // leaves a pair of sockets held open against SillyTavern for good.
      const tearDown = (): void => {
        upgraded.delete(socket);
        upgraded.delete(upstreamSocket);
        socket.destroy();
        upstreamSocket.destroy();
      };
      upgraded.add(socket);
      upgraded.add(upstreamSocket);
      for (const event of ['error', 'close'] as const) {
        socket.on(event, tearDown);
        upstreamSocket.on(event, tearDown);
      }
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    upstream.on('error', () => socket.destroy());
    upstream.end();
  }

  /**
   * Who may frame what SillyTavern just answered with.
   *
   * `X-Frame-Options` goes, because it is the header saying no and it cannot
   * express "this one other origin". What replaces it is stricter, not looser.
   * It is added as a second policy rather than merged into any policy
   * SillyTavern sent: two Content-Security-Policy headers are both enforced,
   * so whatever it asked for still holds and this only narrows it further.
   */
  private framed(headers: Record<string, string | string[]>): Record<string, string | string[]> {
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'x-frame-options') delete headers[name];
    }
    const existing = headers['content-security-policy'];
    headers['content-security-policy'] = existing === undefined
      ? this.framePolicy
      : [...(Array.isArray(existing) ? existing : [existing]), this.framePolicy];
    return headers;
  }

  /**
   * A session for somebody the manager has already let in.
   *
   * The console's own password is the stronger door: whoever is through it can
   * stop SillyTavern, read its data directory, and change this PIN. Asking
   * them for the PIN as well, to look at the thing they are already
   * administering, guards nothing - so the console mints a session here and
   * the embedded view opens straight into it.
   *
   * It is the same kind of session a correct PIN produces, with the same
   * expiry, and "sign every device out" ends it like any other. That is why
   * this is the only other way one can be created.
   */
  public issueSession(): { token: string; maxAgeSeconds: number } {
    const token = this.signSession();
    this.logger(logEvent('gateway.consoleSession', '[gateway] opened SillyTavern for the signed-in console', {}));
    return { token, maxAgeSeconds: Math.floor(this.sessionTtlMs / 1000) };
  }

  /** The cookie for a token, so the console can set the one this gateway reads. */
  public sessionCookie(request: IncomingMessage, token: string, maxAgeSeconds: number): string {
    return this.cookie(request, token, maxAgeSeconds);
  }

  private authenticated(request: IncomingMessage): boolean {
    return this.verifySession(cookieValue(request.headers.cookie, ACCESS_COOKIE_NAME)) !== null;
  }

  private signSession(now = this.now()): string {
    const expiresAt = now + this.sessionTtlMs;
    const payload = `v1.${expiresAt.toString(10)}.${randomBytes(8).toString('base64url')}`;
    const signature = createHmac('sha256', this.sessionKey).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  private verifySession(token: string | undefined): { readonly expiresAt: number } | null {
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const expiresAt = Number(parts[1]);
    const id = parts[2];
    const signature = parts[3];
    if (!Number.isSafeInteger(expiresAt) || !id || !signature) return null;
    if (expiresAt <= this.now()) return null;
    const payload = `${parts[0]}.${parts[1]}.${id}`;
    const expected = createHmac('sha256', this.sessionKey).update(payload).digest('base64url');
    if (!matchingToken(signature, expected)) return null;
    return { expiresAt };
  }

  private attachRenewedCookie(request: IncomingMessage, response: ServerResponse, session: { readonly expiresAt: number }): void {
    const renewAfter = Math.min(SESSION_RENEW_MS, Math.floor(this.sessionTtlMs / 2));
    if (this.sessionTtlMs - (session.expiresAt - this.now()) < renewAfter) return;
    const fresh = this.signSession();
    response.appendHeader('Set-Cookie', this.cookie(request, fresh, Math.floor(this.sessionTtlMs / 1000)));
  }

  private loadOrCreateKey(): Buffer {
    if (this.keyFile) {
      try {
        const raw = readFileSync(this.keyFile, 'utf8').trim();
        if (/^[0-9a-f]{64}$/iu.test(raw)) return Buffer.from(raw, 'hex');
      } catch {
        // Missing or unreadable key file: create a fresh key below.
      }
    }
    const fresh = randomBytes(32);
    this.saveKey(fresh);
    return fresh;
  }

  private rotateKey(): void {
    this.sessionKey = randomBytes(32);
    this.saveKey(this.sessionKey);
  }

  private saveKey(key: Buffer): void {
    if (!this.keyFile) return;
    const temporary = `${this.keyFile}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      mkdirSync(dirname(this.keyFile), { recursive: true });
      writeFileSync(temporary, `${key.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, this.keyFile);
    } catch {
      // Keep the key in memory for this process if disk is unavailable.
    }
  }

  /**
   * Reads SillyTavern's logo, or forgets it if there is no installation.
   *
   * Anything unreadable, oversized or simply absent leaves the door with no
   * picture, which is a page that looks plainer and works exactly the same.
   */
  private async refreshLogo(): Promise<void> {
    this.logoCheckedAt = this.now();
    if (!this.brandLogo) return;
    try {
      const path = await this.brandLogo();
      if (!path) { this.logo = null; return; }
      const bytes = await readFile(path);
      this.logo = bytes.byteLength > MAX_LOGO_BYTES ? null : bytes;
    } catch { this.logo = null; }
  }

  private sendLogo(response: ServerResponse): void {
    const bytes = this.logo;
    if (!bytes) { response.writeHead(404, { 'cache-control': 'no-store' }); response.end(); return; }
    // An <img> never runs script in an SVG or anything else, and this says so
    // a second time in case something ever links to it directly.
    response.writeHead(200, {
      'content-type': 'image/png',
      'content-length': bytes.byteLength,
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    });
    response.end(bytes);
  }

  private async refreshStmMark(): Promise<void> {
    this.stmMarkCheckedAt = this.now();
    const candidates: string[] = [];
    if (this.tools?.stmMark) {
      try {
        const custom = await this.tools.stmMark();
        if (custom) candidates.push(custom);
      } catch { /* fall through to bundled panel public asset */ }
    }
    candidates.push(fileURLToPath(new URL('../../manager-panel/public/brand-mark.png', import.meta.url)));
    for (const candidate of candidates) {
      try {
        const bytes = await readFile(candidate);
        if (bytes.byteLength <= MAX_LOGO_BYTES) { this.stmMark = bytes; return; }
      } catch { /* try next candidate */ }
    }
    this.stmMark = null;
  }

  private async sendStmMark(response: ServerResponse): Promise<void> {
    if (this.stmMark === null && this.now() - this.stmMarkCheckedAt > LOGO_TTL_MS) await this.refreshStmMark();
    const bytes = this.stmMark;
    if (!bytes) { response.writeHead(404, { 'cache-control': 'no-store' }); response.end(); return; }
    response.writeHead(200, {
      'content-type': 'image/png',
      'content-length': bytes.byteLength,
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    });
    response.end(bytes);
  }

  private async sendWindow(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.stmMark === null && this.now() - this.stmMarkCheckedAt > LOGO_TTL_MS) await this.refreshStmMark();
    const store: WindowStore = this.tools?.store ? await this.tools.store().catch(() => null) : null;
    const nonce = randomBytes(16).toString('base64');
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-src 'self'; form-action 'self'; ${this.framePolicy}`,
    });
    response.end(windowPage(localeOf(request), nonce, {
      button: this.button(),
      promptTools: this.promptTools(),
      store,
      hasTools: this.tools !== null,
      canRestart: typeof this.tools?.restart === 'function',
      canToggleButton: typeof this.tools?.setButton === 'function',
      canLocalBackup: this.tools?.localBackup ? this.tools.localBackup() : true,
      remote: isRemoteRequest(request),
      consolePort: this.tools?.consolePort ? this.tools.consolePort() : null,
      hasStmMark: this.stmMark !== null,
      hasStLogo: this.logo !== null,
    }));
  }

  /**
   * The window's tool routes. Every call requires a signed-in gateway session
   * cookie (checked before entering here) AND the `x-stm-tools: 1` header.
   */
  private async handleTools(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    const tools = this.tools;
    if (!tools) { sendJson(response, 404, { error: { code: 'not_found', message: 'No tools here' } }); return; }
    if (request.headers[TOOLS_HEADER] !== '1') { sendJson(response, 403, { error: { code: 'forbidden', message: 'Tools are only for the tools window' } }); return; }
    const locale: WindowLocale = localeOf(request);
    const method = (request.method ?? 'GET').toUpperCase();
    const url = new URL(request.url ?? '/', 'http://gateway.invalid');
    try {
      if (pathname === `${TOOLS_PREFIX}backup` && method === 'POST') {
        let target: 'local' | 'cloud' = 'local';
        try {
          const parsed: unknown = JSON.parse(await readBody(request, MAX_LOGIN_BODY_BYTES) || '{}');
          if (typeof parsed === 'object' && parsed !== null && (parsed as Record<string, unknown>).target === 'cloud') target = 'cloud';
        } catch { sendJson(response, 400, { error: { code: 'invalid_input', message: 'A JSON body is required' } }); return; }
        const started = await tools.backup(target);
        if ('error' in started) { sendJson(response, started.error.status, { error: { code: started.error.code, message: started.error.message } }); return; }
        this.logger(logEvent('gateway.toolBackup', `[gateway] a backup (${target}) was started from SillyTavern's tools window`, { target }));
        sendJson(response, 202, started);
        return;
      }
      if (pathname === `${TOOLS_PREFIX}restart` && method === 'POST') {
        if (!tools.restart) { sendJson(response, 404, { error: { code: 'not_found', message: 'Restart is not available' } }); return; }
        const result = await tools.restart();
        if ('error' in result) { sendJson(response, result.error.status, { error: { code: result.error.code, message: result.error.message } }); return; }
        this.logger(logEvent('gateway.toolRestart', "[gateway] SillyTavern was restarted from SillyTavern's tools window", {}));
        sendJson(response, 200, result);
        return;
      }
      if (pathname === `${TOOLS_PREFIX}button` && method === 'GET') {
        sendJson(response, 200, { button: this.button() });
        return;
      }
      if (pathname === `${TOOLS_PREFIX}button` && method === 'PUT') {
        if (!tools.setButton) { sendJson(response, 404, { error: { code: 'not_found', message: 'Button preference cannot be changed here' } }); return; }
        let enabled: boolean;
        try {
          const parsed: unknown = JSON.parse(await readBody(request, MAX_LOGIN_BODY_BYTES) || '{}');
          if (typeof parsed !== 'object' || parsed === null || typeof (parsed as Record<string, unknown>).button !== 'boolean') {
            sendJson(response, 400, { error: { code: 'invalid_input', message: 'button must be true or false' } });
            return;
          }
          enabled = (parsed as { button: boolean }).button;
        } catch { sendJson(response, 400, { error: { code: 'invalid_input', message: 'A JSON body is required' } }); return; }
        const next = await tools.setButton(enabled);
        sendJson(response, 200, { button: next });
        return;
      }
      if (pathname === `${TOOLS_PREFIX}store` && method === 'GET') {
        const store: WindowStore = tools.store ? await tools.store() : null;
        sendJson(response, 200, { store, localBackup: tools.localBackup ? tools.localBackup() : true });
        return;
      }
      if (pathname === `${TOOLS_PREFIX}job` && method === 'GET') {
        const job = tools.job(url.searchParams.get('id') ?? '');
        if (!job) { sendJson(response, 404, { error: { code: 'job_not_found', message: 'No such job' } }); return; }
        sendJson(response, 200, windowJob(job, locale));
        return;
      }
      if (pathname === `${TOOLS_PREFIX}logs` && method === 'GET') {
        const after = Number(url.searchParams.get('after') ?? 0);
        sendJson(response, 200, windowLogs(tools.logs(Number.isSafeInteger(after) && after >= 0 ? after : 0), locale));
        return;
      }
      sendJson(response, 404, { error: { code: 'not_found', message: 'No such tool' } });
    } catch (error: unknown) {
      sendJson(response, 500, { error: { code: 'tool_failed', message: error instanceof Error ? error.message : 'The tool failed' } });
    }
  }

  private cookie(request: IncomingMessage, token: string, maxAgeSeconds: number): string {
    return `${ACCESS_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureConnection(request) ? '; Secure' : ''}`;
  }

  private sendLogin(request: IncomingMessage, response: ServerResponse, status: number, text: GatewayText, message: string | null, next?: string): void {
    const formToken = randomBytes(18).toString('base64url');
    // The keypad is one inline script, and this page is a public door: it gets
    // a nonce rather than `unsafe-inline`, so the policy still refuses every
    // other script including any that an upstream response could inject.
    const nonce = randomBytes(16).toString('base64');
    // Whether there is an installation to take a logo from can change while
    // the manager runs, so the answer is re-checked on a timer rather than
    // decided once at startup. The current answer is used for this page.
    if (this.now() - this.logoCheckedAt > LOGO_TTL_MS) void this.refreshLogo();
    // Appended rather than set, because signing out is already clearing the
    // session cookie on this same response.
    response.appendHeader('Set-Cookie', `${LOGIN_COOKIE_NAME}=${formToken}; Path=${LOGIN_PATH}; HttpOnly; SameSite=Lax; Max-Age=600${secureConnection(request) ? '; Secure' : ''}`);
    response.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'self'; ${this.framePolicy}`,
    });
    response.end(loginPage(text, message, this.passwordHash === null ? text.unconfigured : null, safeNext(next ?? requestPath(request)), formToken, this.passcode, nonce, this.logo !== null));
  }
}

function requestPath(request: IncomingMessage): string {
  const url = request.url ?? '/';
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}

function localeOf(request: IncomingMessage): 'en' | 'vi' {
  // The console says which language it is in when it opens the window.
  const asked = /[?&]lang=(en|vi)(?:&|$)/u.exec(request.url ?? '')?.[1];
  if (asked === 'en' || asked === 'vi') return asked;
  return (request.headers['accept-language'] ?? '').toString().toLowerCase().includes('vi') ? 'vi' : 'en';
}

/** Whether the request arrived via a non-loopback host (LAN, Tailscale, or tunnel). */
function isRemoteRequest(request: IncomingMessage): boolean {
  const forwarded = request.headers['x-forwarded-host'];
  const raw = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? request.headers.host ?? '';
  const first = raw.split(',')[0]?.trim() ?? '';
  if (!first) return false;
  const host = first.startsWith('[') ? first.slice(1, first.indexOf(']')) : (first.split(':')[0] ?? '');
  const lower = host.toLowerCase();
  return lower !== '127.0.0.1' && lower !== 'localhost' && lower !== '::1';
}

/**
 * A page being opened, in a tab or a frame, as opposed to a file a page asks
 * for. A browser that does not say which is believed when it asks for HTML
 * before anything else, the way a navigation does.
 */
function opensDocument(request: IncomingMessage): boolean {
  const destination = request.headers['sec-fetch-dest'];
  if (typeof destination === 'string') return destination === 'document' || destination === 'iframe';
  return (request.headers.accept ?? '').toString().startsWith('text/html');
}

/** HTML that arrived as it is, not compressed. */
function isPlainHtml(response: IncomingMessage): boolean {
  const encoding = (response.headers['content-encoding'] ?? '').toString().toLowerCase();
  return (response.headers['content-type'] ?? '').toString().toLowerCase().includes('text/html') && (encoding === '' || encoding === 'identity');
}

function hasHeader(headers: Record<string, string | string[]>, target: string): boolean {
  const lower = target.toLowerCase();
  return Object.keys(headers).some((name) => name.toLowerCase() === lower);
}

/**
 * Whether a proxied response may be an uncompressed SSE stream.
 *
 * Known `text/event-stream` answers are confirmed immediately; a chunked 200
 * with no content type (as produced when SillyTavern pipes a streamed reply)
 * is sniffed on its opening bytes before any keep-alive frame is sent.
 */
function sseCandidate(response: IncomingMessage): 'confirmed' | 'sniff' | 'no' {
  if ((response.statusCode ?? 0) !== 200) return 'no';
  if (response.headers['content-length'] !== undefined) return 'no';
  const encoding = (response.headers['content-encoding'] ?? '').toString().toLowerCase().trim();
  if (encoding !== '' && encoding !== 'identity') return 'no';
  const contentType = (response.headers['content-type'] ?? '').toString().toLowerCase().trim();
  if (contentType.includes('text/event-stream')) return 'confirmed';
  if (contentType === '') return 'sniff';
  return 'no';
}

const SSE_FIELD_PREFIXES = ['data:', 'event:', 'id:', 'retry:', ':'] as const;

function looksLikeSseStart(text: string): 'yes' | 'no' | 'more' {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (clean.length === 0) return 'more';
  for (const prefix of SSE_FIELD_PREFIXES) {
    if (clean.startsWith(prefix)) return 'yes';
  }
  for (const prefix of SSE_FIELD_PREFIXES) {
    if (prefix.startsWith(clean)) return 'more';
  }
  return 'no';
}

function updateTail(previous: Buffer, chunk: Buffer): Buffer {
  if (chunk.length >= 4) return chunk.subarray(chunk.length - 4);
  const combined = previous.length === 0 ? chunk : Buffer.concat([previous, chunk]);
  return combined.length <= 4 ? combined : combined.subarray(combined.length - 4);
}

function atSseEventBoundary(sawBytes: boolean, tail: Buffer): boolean {
  if (!sawBytes) return true;
  const n = tail.length;
  if (n >= 2 && tail[n - 2] === 0x0a && tail[n - 1] === 0x0a) return true;
  if (n >= 4 && tail[n - 4] === 0x0d && tail[n - 3] === 0x0a && tail[n - 2] === 0x0d && tail[n - 1] === 0x0a) return true;
  if (n >= 2 && tail[n - 2] === 0x0d && tail[n - 1] === 0x0d) return true;
  return false;
}

function wantsDocument(request: IncomingMessage): boolean {
  if ((request.headers['sec-fetch-mode'] ?? '') === 'navigate') return true;
  return (request.headers.accept ?? '').toString().includes('text/html');
}

/** Whether this hop arrived over HTTPS, which through a tunnel it does. */
function secureConnection(request: IncomingMessage): boolean {
  return (request.headers['x-forwarded-proto'] ?? '').toString().split(',')[0]?.trim() === 'https';
}

function matchingToken(submitted: string | null, expected: string | undefined): boolean {
  if (!submitted || !expected) return false;
  const left = Buffer.from(submitted, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** A redirect target that can only be a path on this same gateway. */
function safeNext(value: string | null | undefined): string {
  if (value === WINDOW_PATH) return value;
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/__stm')) return '/';
  return value;
}

/**
 * Who this request is from, for the log and for the attempt limit.
 * Shared with server.ts via rate-limit.ts.
 */
export function clientAddress(request: RequestLike): string {
  return rateLimitTarget(request).key;
}

/** Preserve any sliding-renewal Set-Cookie already appended when proxying upstream headers. */
function mergeSetCookie(response: ServerResponse, headers: Record<string, string | string[]>): Record<string, string | string[]> {
  const existing = response.getHeader('set-cookie');
  if (existing === undefined) return headers;
  const own = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  const key = Object.keys(headers).find((name) => name.toLowerCase() === 'set-cookie');
  if (!key) {
    headers['set-cookie'] = own;
    return headers;
  }
  const upstream = headers[key];
  const combined = [...(Array.isArray(upstream) ? upstream : [upstream ?? '']), ...own].filter(Boolean);
  headers[key] = combined;
  return headers;
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}

function forwardedHeaders(request: IncomingMessage, keepUpgrade = false): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(name) && !(keepUpgrade && (name === 'upgrade' || name === 'connection'))) continue;
    headers[name] = value;
  }
  // SillyTavern never sees the gateway's own cookie, so it cannot collide with
  // one of its own and cannot be read by anything it serves.
  const cookie = request.headers.cookie;
  if (cookie) {
    const kept = cookie.split(';').map((part) => part.trim()).filter((part) => !part.startsWith(`${ACCESS_COOKIE_NAME}=`));
    if (kept.length > 0) headers.cookie = kept.join('; ');
    else delete headers.cookie;
  }
  // Tell SillyTavern nothing about who is on the other end of this.
  //
  // It decides whether to answer at all from these: with a whitelist on - its
  // own default - and `enableForwardedWhitelist` on, it reads the address a
  // proxy claims and refuses anything not on the list. Handing it the real
  // address therefore blocked every single person who had just signed in, with
  // "Forbidden" and nothing to do about it. It has no business making that
  // decision any more: it is on the loopback address, the only way to it is
  // this gateway, and the password was already asked for. What it sees now is
  // what is actually true - a local connection from the manager.
  //
  // The address is not lost, it just belongs in the manager's log rather than
  // in a header the upstream might act on.
  for (const name of ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded']) delete headers[name];
  // The scheme does have to survive: through a tunnel the browser is on HTTPS,
  // and SillyTavern builds links and sets cookies from this.
  headers['x-forwarded-proto'] = secureConnection(request) ? 'https' : 'http';
  return headers;
}

function responseHeaders(upstream: IncomingMessage): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(upstream.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue;
    headers[name] = value;
  }
  return headers;
}

function redirect(response: ServerResponse, location: string): void {
  response.writeHead(303, { location, 'cache-control': 'no-store' });
  response.end();
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(payload) });
  response.end(payload);
}

async function readBody(request: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limit) { request.destroy(); throw new Error('The sign-in form was too large'); }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);
}

const PAGE_STYLE = `*{box-sizing:border-box}[hidden]{display:none!important}html{-webkit-text-size-adjust:100%}:root{color-scheme:dark;--bg:#080b11;--glow:rgba(59,130,246,.16);--panel:#0f1622;--line:#1d2635;--ink:#e9eff7;--muted:#8a9bb0;--brand:#3b82f6;--key:#141d2a;--key-line:#25313f;--key-press:#1d2836;--danger:#fb7185;--shadow:0 1.5rem 3rem -1.75rem rgba(0,0,0,.85)}@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#eef2f9;--glow:rgba(59,130,246,.2);--panel:#fff;--line:#e2e8f2;--ink:#0f172a;--muted:#5a6b82;--key:#f6f8fc;--key-line:#e2e8f2;--key-press:#e6ecf6;--danger:#dc2626;--shadow:0 1.5rem 3rem -1.75rem rgba(15,23,42,.28)}}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:clamp(1rem,5vw,2rem);background:radial-gradient(70rem 36rem at 50% -14%,var(--glow),transparent 72%),var(--bg);color:var(--ink);font:16px/1.55 system-ui,"Segoe UI",Roboto,"Noto Sans",sans-serif;touch-action:manipulation}main{width:min(21.5rem,100%);display:grid;gap:1.25rem}.brand{display:grid;justify-items:center;gap:.375rem;text-align:center}.mark{display:grid;place-items:center;width:5rem;height:5rem;border-radius:1.125rem;background:#242425;border:1px solid rgba(255,255,255,.08);box-shadow:0 1rem 2rem -.75rem rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.06)}.mark img{width:3.25rem;height:auto}h1{margin:.5rem 0 0;font-size:1.5rem;font-weight:650;letter-spacing:-.01em}.sub{margin:0;color:var(--muted);font-size:.875rem;text-wrap:balance}form{display:grid;gap:.875rem;padding:1.25rem;border:1px solid var(--line);border-radius:1.125rem;background:var(--panel);box-shadow:var(--shadow)}label{display:block;text-align:center;font-size:.8125rem;color:var(--muted)}input{width:100%;padding:.75rem;border:1px solid var(--key-line);border-radius:.75rem;background:var(--key);color:inherit;font:inherit}input:focus{outline:2px solid var(--brand);outline-offset:1px}button{padding:.75rem;border:0;border-radius:.75rem;background:var(--brand);color:#fff;font:inherit;font-weight:600;cursor:pointer}button:disabled{opacity:.55;cursor:not-allowed}.field{position:relative}.code{text-align:center;letter-spacing:.6em;font-size:1.25rem;padding-left:.6em}.veil{position:absolute;inset:0;z-index:1;width:100%;height:100%;padding:0;border:1px solid transparent;border-radius:.75rem;background:transparent;color:transparent;caret-color:transparent;letter-spacing:normal;cursor:pointer}.veil::selection{background:transparent}.veil:focus{outline:2px solid var(--brand);outline-offset:2px}.dots{display:flex;align-items:center;justify-content:center;gap:.875rem;min-height:3rem;pointer-events:none}.dots i{width:.9rem;height:.9rem;border-radius:50%;border:1.5px solid var(--key-line);transition:background .12s ease,transform .12s ease,border-color .12s ease}.dots i.on{background:var(--brand);border-color:var(--brand);transform:scale(1.15)}.pad{display:grid;grid-template-columns:repeat(3,1fr);gap:.625rem}.pad button{height:3.25rem;padding:0;border:1px solid var(--key-line);border-radius:.875rem;background:var(--key);color:var(--ink);font-size:1.375rem;font-weight:500;transition:background .1s ease,transform .1s ease}.pad button:active{background:var(--key-press);transform:scale(.97)}.pad .wide{background:transparent;border-color:transparent;color:var(--muted);font-size:1.125rem}.note,.muted{margin:0;text-align:center;font-size:.875rem;text-wrap:balance}.note{color:var(--danger)}.muted{color:var(--muted)}.sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}@media (max-height:680px){main{gap:1rem}.mark{width:3.75rem;height:3.75rem;border-radius:.8375rem}.mark img{width:2.5rem}h1{font-size:1.25rem}.pad button{height:2.875rem}form{padding:1rem}}@media (prefers-reduced-motion:reduce){.dots i,.pad button{transition:none}.pad button:active{transform:none}}`;

/**
 * The door, as a page.
 *
 * A passcode is asked for with a keypad and no password field at all. That is
 * not decoration: this page is reached through a `trycloudflare.com` address,
 * and a browser that sees a password typed into a random subdomain it does not
 * recognise warns the reader, in red, that they may have just handed their
 * password to a phishing site. The warning is reasonable in general and wrong
 * here, and the way to stop it is to stop asking for a password.
 *
 * Without JavaScript the same form is a plain numeric field that submits
 * normally, because a door that needs a working script to open is not a door.
 * The keypad and the dots are added on top of it when there is a script to add
 * them with; the field stays focusable either way, so a physical keyboard and
 * a screen reader both still work.
 *
 * With the script, the field is laid over the dots rather than hidden, with
 * its text and caret made transparent, and it stops asking for an on-screen
 * keyboard (`inputmode="none"`): the keypad drawn here is the keyboard, and a
 * device keypad sliding up over it is two keyboards for six digits. A
 * hardware keyboard ignores the hint and still types. The submit button goes
 * away with the script too - six digits sends the form, the way a lock screen
 * does - and comes back the moment there is no script to send it. Its id is
 * `send` and not `submit` on purpose: a control named `submit` inside a form
 * replaces the form's own `submit()` method with itself, and the script that
 * sends the form then calls a button instead of sending anything.
 *
 * Nothing here zooms. A lock screen is one card that already fits, and a
 * pinch or a double tap on it only ever left the reader looking at a corner
 * of a keypad. The meta tag says so, and because iOS stops reading that tag
 * the moment it decides accessibility is at stake, a handful of lines refuse
 * Safari's own gesture events as well.
 *
 * It is one column at every width, because it is one short thing to do and a
 * second column next to it would only be decoration that has to be designed
 * twice. What changes with the viewport is breathing room, and on a short
 * screen the logo and the keys give some of it back so the keypad still fits
 * above the fold.
 *
 * A door set up before passcodes existed keeps its password field.
 */
function loginPage(text: GatewayText, message: string | null, blocked: string | null, next: string, formToken: string, passcode: boolean, nonce: string, logo: boolean): string {
  const disabled = blocked ? ' disabled' : '';
  const field = passcode
    ? `<label for="password">${escapeHtml(text.passcode)}</label><div class="field"><input id="password" name="password" class="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required${disabled}><div class="dots" id="dots" hidden>${'<i></i>'.repeat(PASSCODE_DIGITS)}</div></div>${keypad(text, blocked !== null)}`
    : `<label for="password">${escapeHtml(text.password)}</label><input id="password" name="password" type="password" autocomplete="current-password" autofocus required${disabled}>`;
  /*
   * The mark sits on a dark plate with the corner radius of an app icon.
   *
   * The radius is a fixed share of the plate - a little over a fifth of its
   * width, which is the proportion a home screen uses. It was half again as
   * round before, and at that radius the plate reads as a button or a coin
   * rather than as the icon of an app somebody is about to sign in to.
   *
   * SillyTavern's logo is a dark red outline around white letters, drawn for
   * the dark theme it ships. On a light page the white disappeared into the
   * background and what was left was unreadable. The plate gives it the
   * background it was drawn for, in either theme, and reads as an icon rather
   * than as a picture that happens to be there.
   *
   * `alt` is empty on purpose: the heading under it already says SillyTavern,
   * and a screen reader reading the name twice is worse than not seeing it.
   */
  const mark = logo ? `<span class="mark"><img src="${LOGO_PATH}" alt="" width="96" height="90"></span>` : '';
  return `<!doctype html><html lang="${text.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover"><meta name="color-scheme" content="dark light"><meta name="robots" content="noindex,nofollow">${logo ? `<link rel="icon" href="${LOGO_PATH}" type="image/png">` : ''}<title>${escapeHtml(text.signIn)} · SillyTavern</title><style>${PAGE_STYLE}</style></head><body><main><header class="brand">${mark}<h1>SillyTavern</h1><p class="sub">${escapeHtml(text.subtitle)}</p></header><form method="post" action="${LOGIN_PATH}" id="form"><input type="hidden" name="next" value="${escapeHtml(next)}"><input type="hidden" name="token" value="${escapeHtml(formToken)}">${field}<button type="submit" id="send"${disabled}>${escapeHtml(text.submit)}</button></form>${message ?? blocked ? `<p class="${blocked ? 'muted' : 'note'}" role="alert">${escapeHtml(message ?? blocked ?? '')}</p>` : ''}</main><script nonce="${escapeHtml(nonce)}">${NO_ZOOM_SCRIPT}${passcode && !blocked ? PASSCODE_SCRIPT : ''}</script></body></html>`;
}

const PASSCODE_DIGITS = 6;

/*
 * Refuse the pinch.
 *
 * `user-scalable=no` is enough for every other browser and is ignored by iOS
 * Safari, which offers these three gesture events instead. Preventing them
 * leaves scrolling, tapping and the browser's own text-size control alone -
 * it only stops the page being scaled by a pinch or a double tap.
 */
const NO_ZOOM_SCRIPT = `for(var z=0,g=['gesturestart','gesturechange','gestureend'];z<3;z++)document.addEventListener(g[z],function(e){e.preventDefault()},{passive:false});`;

/** Three rows of digits, then clear, zero and backspace. */
function keypad(text: GatewayText, blocked: boolean): string {
  const key = (label: string, value: string, aria: string, wide = false) =>
    `<button type="button" class="${wide ? 'wide' : ''}" data-key="${escapeHtml(value)}" aria-label="${escapeHtml(aria)}"${blocked ? ' disabled' : ''}>${escapeHtml(label)}</button>`;
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
    .map((digit) => key(digit, digit, text.digit.replace('{n}', digit)))
    .join('');
  return `<div class="pad" id="pad" hidden>${digits}${key('✕', 'clear', text.clear, true)}${key('0', '0', text.digit.replace('{n}', '0'))}${key('⌫', 'back', text.backspace, true)}</div>`;
}

/*
 * Progressive enhancement, in the smallest form that does the job: reveal the
 * keypad and the dots, lay the field over them, keep them in step, and submit
 * as soon as the sixth digit lands - which is what a phone's lock screen does
 * and what anybody who has used one expects.
 */
const PASSCODE_SCRIPT = `(function(){var i=document.getElementById('password'),p=document.getElementById('pad'),d=document.getElementById('dots'),f=document.getElementById('form'),b=document.getElementById('send');if(!i||!p||!d||!f)return;p.hidden=false;d.hidden=false;if(b)b.hidden=true;i.classList.remove('code');i.classList.add('veil');i.setAttribute('inputmode','none');var s=false;function draw(){var n=i.value.length;var c=d.children;for(var k=0;k<c.length;k++){c[k].className=k<n?'on':''}if(n===6&&!s){s=true;f.submit()}}function set(v){i.value=v.slice(0,6);draw()}i.addEventListener('input',function(){set(i.value.replace(/[^0-9]/g,''))});p.addEventListener('mousedown',function(e){e.preventDefault()});p.addEventListener('click',function(e){var t=e.target.closest('button');if(!t)return;var k=t.getAttribute('data-key');if(k==='clear')set('');else if(k==='back')set(i.value.slice(0,-1));else set(i.value+k)});if(window.matchMedia&&window.matchMedia('(pointer: fine)').matches)i.focus();draw()})();`;

/** The same page with nothing to sign into - SillyTavern is not answering. */
function errorPage(message: string, refreshSeconds?: number): string {
  const refresh = refreshSeconds ? `<meta http-equiv="refresh" content="${String(refreshSeconds)}">` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="dark light">${refresh}<title>SillyTavern</title><style>${PAGE_STYLE}</style></head><body><main><header class="brand"><h1>SillyTavern</h1><p class="sub">${escapeHtml(message)}</p></header></main></body></html>`;
}
