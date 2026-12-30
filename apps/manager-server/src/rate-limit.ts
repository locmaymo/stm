import type { IncomingMessage } from 'node:http';

interface AttemptWindow {
  readonly timestamps: number[];
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

export interface RateLimitTarget {
  /** Per-client bucket key. */
  readonly key: string;
  /** Broader proxy/source key checked when a private address supplied X-Forwarded-For. */
  readonly broadKey: string | null;
}

export type RequestLike = Pick<IncomingMessage, 'headers'> & {
  readonly socket: { readonly remoteAddress?: string | undefined };
};

/** Broader ceiling on a private proxy address so a spoofed header cannot multiply guesses forever. */
export const BROAD_RATE_LIMIT = 100;
export const BROAD_RATE_WINDOW_MS = 15 * 60 * 1000;

function normalizeIp(address: string | undefined): string {
  if (!address) return '';
  return address.trim().replace(/^\[|\]$/gu, '').replace(/^::ffff:/iu, '').toLowerCase();
}

export function isLoopbackAddress(address: string | undefined): boolean {
  const ip = normalizeIp(address);
  return ip === '::1' || /^127\./u.test(ip);
}

/** RFC 1918 IPv4 (10/8, 172.16/12, 192.168/16) and IPv6 ULA (fc00::/7). */
export function isPrivateAddress(address: string | undefined): boolean {
  const ip = normalizeIp(address);
  if (!ip) return false;
  const parts = ip.split('.');
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255)) {
    const first = Number(parts[0]);
    const second = Number(parts[1]);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
  }
  return /^f[cd][0-9a-f]{2}:/iu.test(ip);
}

function headerFirst(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function lastForwardedFor(request: RequestLike): string {
  const raw = headerFirst(request.headers['x-forwarded-for']);
  return raw.split(',').at(-1)?.trim() ?? '';
}

/**
 * Whether the request was made to an address that is not this machine, which
 * is what one that came through a tunnel or a proxy here looks like. A browser
 * on the machine itself asks for `localhost`, so it cannot put a header on a
 * request and be counted as somebody else.
 */
function addressedElsewhere(request: RequestLike): boolean {
  const addressed = headerFirst(request.headers['x-forwarded-host']) || (request.headers.host ?? '');
  if (!addressed) return false;
  try {
    const { hostname } = new URL(`http://${addressed.split(',')[0]!.trim()}`);
    return hostname !== 'localhost' && !isLoopbackAddress(hostname);
  } catch {
    return false;
  }
}

/**
 * Resolve the rate-limit keys for an HTTP request, shared by server and gateway.
 *
 * - Loopback, asked for by an address that is not this machine, is a tunnel or
 *   a proxy here speaking for a visitor: CF-Connecting-IP, else the last
 *   X-Forwarded-For entry, else the socket address.
 * - Private addresses (reverse proxy in a container or LAN) carrying
 *   X-Forwarded-For key by `remoteAddress|<last XFF>` plus a broad ceiling on
 *   `remoteAddress` alone so one bad client behind a proxy never locks out the
 *   owner while a LAN host cannot spoof unlimited addresses.
 * - Public addresses ignore forwarding headers and key on themselves.
 */
export function rateLimitTarget(request: RequestLike): RateLimitTarget {
  const peer = request.socket.remoteAddress ?? 'unknown';
  if (isLoopbackAddress(peer)) {
    if (!addressedElsewhere(request)) return { key: peer, broadKey: null };
    const connecting = headerFirst(request.headers['cf-connecting-ip']).trim();
    if (connecting) return { key: connecting, broadKey: null };
    const nearest = lastForwardedFor(request);
    if (nearest) return { key: nearest, broadKey: null };
    return { key: peer, broadKey: null };
  }
  if (isPrivateAddress(peer)) {
    const nearest = lastForwardedFor(request);
    if (nearest) return { key: `${peer}|${nearest}`, broadKey: peer };
  }
  return { key: peer, broadKey: null };
}

export class RateLimiter {
  private readonly windows = new Map<string, AttemptWindow>();
  private readonly broadWindows = new Map<string, AttemptWindow>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly broadLimit: number;
  private readonly broadWindowMs: number;
  private readonly now: () => number;

  public constructor(options: { limit?: number; windowMs?: number; broadLimit?: number; broadWindowMs?: number; now?: () => number } = {}) {
    this.limit = options.limit ?? 10;
    this.windowMs = options.windowMs ?? 15 * 60 * 1000;
    this.broadLimit = options.broadLimit ?? BROAD_RATE_LIMIT;
    this.broadWindowMs = options.broadWindowMs ?? BROAD_RATE_WINDOW_MS;
    this.now = options.now ?? Date.now;
  }

  public check(key: string): RateLimitResult {
    return this.checkBucket(this.windows, key, this.limit, this.windowMs);
  }

  public clear(key: string): void {
    this.windows.delete(key);
  }

  public checkRequest(request: RequestLike): RateLimitResult {
    const { key, broadKey } = rateLimitTarget(request);
    if (broadKey !== null) {
      const broadPeek = this.peekBucket(this.broadWindows, broadKey, this.broadLimit, this.broadWindowMs);
      if (!broadPeek.allowed) return broadPeek;
    }
    const primary = this.checkBucket(this.windows, key, this.limit, this.windowMs);
    if (!primary.allowed) return primary;
    if (broadKey !== null) {
      this.recordBucket(this.broadWindows, broadKey, this.broadWindowMs);
    }
    return primary;
  }

  public clearRequest(request: RequestLike): void {
    const { key, broadKey } = rateLimitTarget(request);
    this.windows.delete(key);
    if (broadKey !== null) {
      // Refund only this successful attempt so a valid login does not wipe out
      // another client's attack attempts on the same proxy address.
      const window = this.broadWindows.get(broadKey);
      if (window && window.timestamps.length > 0) window.timestamps.pop();
    }
  }

  private peekBucket(map: Map<string, AttemptWindow>, key: string, limit: number, windowMs: number): RateLimitResult {
    const now = this.now();
    const window = map.get(key);
    if (!window) return { allowed: true, retryAfterSeconds: 0 };
    while (window.timestamps[0] !== undefined && window.timestamps[0] <= now - windowMs) {
      window.timestamps.shift();
    }
    if (window.timestamps.length >= limit) {
      const oldest = window.timestamps[0] ?? now;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private recordBucket(map: Map<string, AttemptWindow>, key: string, windowMs: number): void {
    const now = this.now();
    const window = map.get(key) ?? { timestamps: [] };
    while (window.timestamps[0] !== undefined && window.timestamps[0] <= now - windowMs) {
      window.timestamps.shift();
    }
    window.timestamps.push(now);
    map.set(key, window);
  }

  private checkBucket(map: Map<string, AttemptWindow>, key: string, limit: number, windowMs: number): RateLimitResult {
    const verdict = this.peekBucket(map, key, limit, windowMs);
    if (!verdict.allowed) return verdict;
    this.recordBucket(map, key, windowMs);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
