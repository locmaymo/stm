import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import type { PlatformKind, StorageAssurance, StorageMedium } from '../../contracts/src/index.js';

export {
  isJsonStateSidecarName,
  quarantineFileName,
  readJsonState,
  removeJsonState,
  removeJsonStateSidecars,
  writeJsonState,
  type ReadJsonStateOptions,
  type WriteJsonStateOptions,
} from './json-state.js';

const DEFAULT_IO_CONCURRENCY = 8;
const MAX_IO_CONCURRENCY = 64;

/**
 * How many file operations to keep in flight.
 *
 * Hosted studios put the profile on a network volume where one file operation
 * costs milliseconds of round trip rather than microseconds of disk time. One
 * file at a time leaves that volume almost idle, so writing 11,000 small chat
 * files takes minutes instead of seconds. Overlapping a handful of operations
 * hides the latency without flooding a local disk.
 */
export function ioConcurrency(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.STM_IO_CONCURRENCY);
  if (Number.isSafeInteger(configured) && configured >= 1 && configured <= MAX_IO_CONCURRENCY) return configured;
  return DEFAULT_IO_CONCURRENCY;
}

/**
 * Run `worker` over `items` with a bounded pool, preserving the first failure.
 *
 * `slot` identifies the worker, so a caller can give each one its own resource
 * (a file handle, a buffer) instead of sharing one.
 */
export async function runPooled<T>(items: readonly T[], limit: number, worker: (item: T, slot: number) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  const size = Math.max(1, Math.min(limit, items.length));
  let next = 0;
  let failed = false;
  let failure: unknown;
  const run = async (slot: number): Promise<void> => {
    while (!failed) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        await worker(items[index]!, slot);
      } catch (error: unknown) {
        if (!failed) { failed = true; failure = error; }
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: size }, (_, slot) => run(slot)));
  if (failed) throw failure;
}

export interface IoLimiter {
  /** Run `operation` once a slot is free. */
  run: <R>(operation: () => Promise<R>) => Promise<R>;
}

/**
 * A shared gate for recursive walks.
 *
 * Nesting `runPooled` inside a recursion multiplies the limit at every level,
 * so a four-deep tree would put hundreds of operations in flight. One limiter
 * shared by the whole walk keeps the real ceiling where it was asked to be.
 */
export function createIoLimiter(limit: number): IoLimiter {
  const size = Math.max(1, limit);
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = (): void => {
    active -= 1;
    waiting.shift()?.();
  };
  return {
    run: async <R>(operation: () => Promise<R>): Promise<R> => {
      if (active >= size) await new Promise<void>((resolvePromise) => { waiting.push(resolvePromise); });
      active += 1;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

export interface PlatformPaths {
  readonly platform: PlatformKind;
  readonly root: string;
  readonly state: string;
  readonly profiles: string;
  readonly archives: string;
  readonly logs: string;
  readonly metrics: string;
  readonly outbox: string;
  readonly tmp: string;
  readonly bin: string;
  /**
   * Where the SillyTavern checkout lives: beside the profiles, unless the data
   * directory is on network storage. See `runtimeRoot`.
   */
  readonly runtime: string;
  /**
   * Where the profiles' data roots live: beside the profiles, unless the data
   * directory is on network storage. See `profileDataRoot`.
   */
  readonly profileData: string;
}

export interface PlatformPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDirectory?: string;
  /** The mount table to read instead of /proc/mounts; null for a machine without one. */
  readonly mountTable?: string | null;
}

function hasTruthyEnvironmentValue(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true';
}

export function detectPlatform(options: PlatformPathOptions = {}): PlatformKind {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  // A workspace volume mounted at /mnt/workspace is how hosted providers hand
  // a container somewhere to write. Which provider it is is not asked and not
  // recorded: they are all the same machine as far as this is concerned, one
  // that may be rebuilt from a checkout between two visits.
  if (platform === 'linux' && (env.STM_DATA_DIR?.startsWith('/mnt/workspace') || existsSync('/mnt/workspace'))) {
    return 'hosted';
  }
  if (hasTruthyEnvironmentValue(env.STM_DOCKER) || env.DOCKER_CONTAINER === 'true' || env.CONTAINER === 'docker') {
    return 'docker';
  }
  // The Android app says so outright. Its Node is Termux's own build and
  // reports the same platform, so without this the two looked the same.
  if (hasTruthyEnvironmentValue(env.STM_ANDROID_APP)) {
    return 'android';
  }
  // Node built for Termux reports its own platform, which is the one signal
  // that survives a shell started without Termux's environment.
  if (platform === 'android' || (env.PREFIX && env.PREFIX.includes('com.termux'))) {
    return 'termux';
  }
  if (platform === 'win32') {
    return 'windows';
  }
  if (platform === 'linux') {
    return 'linux';
  }
  return 'unknown';
}

function defaultRoot(kind: PlatformKind, options: PlatformPathOptions, env: NodeJS.ProcessEnv): string {
  const home = options.homeDirectory ?? env.HOME ?? env.USERPROFILE ?? homedir();
  if (env.STM_DATA_DIR) {
    return resolve(env.STM_DATA_DIR);
  }
  if (kind === 'hosted') {
    return '/mnt/workspace/sillytavern-manager';
  }
  if (kind === 'docker') {
    return '/data/sillytavern-manager';
  }
  if (kind === 'termux') {
    return join(env.PREFIX ?? home, 'var', 'sillytavern-manager');
  }
  // The app always names its own storage; this is only for a start without it.
  if (kind === 'android') {
    return join(home, 'sillytavern-manager');
  }
  if (kind === 'windows') {
    return join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'SillyTavernManager');
  }
  return join(env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'sillytavern-manager');
}

/**
 * Filesystems that exist only for as long as the machine does.
 *
 * `tmpfs` and `ramfs` are memory with a directory tree drawn on it. `overlay`
 * and `aufs` are a container's own writable layer, which is created with the
 * container and thrown away with it - so a host that starts a fresh container
 * on every deploy, or after an idle period, starts it with an empty one. A
 * volume mounted into a container is a real filesystem and shows up as one
 * here, which is exactly the difference this is asking about.
 */
const EPHEMERAL_FILESYSTEMS = new Set(['overlay', 'overlayfs', 'aufs', 'tmpfs', 'ramfs']);

export interface StorageDurability {
  /** Whether what is written to the data directory is still there after a restart. */
  readonly durable: boolean;
  /** What the data directory turned out to be on, or null when it could not be read. */
  readonly filesystem: string | null;
}

/**
 * Whether this machine keeps what is written to it.
 *
 * Asked of the filesystem rather than of the platform's name, because the name
 * does not answer it: the same image is durable when somebody mounted a volume
 * at the data directory and not when nobody did, and no environment variable
 * says which happened. The mount table does.
 *
 * A machine that cannot be asked - anything without /proc/mounts, which is
 * every Windows and macOS install - is taken at its word. Saying "your data may
 * be wiped" to somebody whose data is on their own disk is worse than saying
 * nothing, and those are the platforms where nothing is the right answer.
 */
export function storageDurability(dataRoot: string, mountTable?: string): StorageDurability {
  const table = mountTable ?? readMountTable();
  const mount = table === null ? null : mountOf(dataRoot, table);
  if (!mount) return { durable: true, filesystem: null };
  return { durable: !EPHEMERAL_FILESYSTEMS.has(mount.filesystem), filesystem: mount.filesystem };
}

/** Filesystems whose files are pages of memory with a directory tree drawn on them. */
const MEMORY_FILESYSTEMS = new Set(['tmpfs', 'ramfs']);

/**
 * Whether a file written to the data directory is held in memory.
 *
 * A different question from `storageDurability`, which asks whether the file
 * is still there tomorrow. A container's overlay is thrown away with it, but
 * on most hosts it is still disk while it lasts. What matters here is whether
 * writing a two-gigabyte profile takes two gigabytes of the memory SillyTavern
 * and this manager run in - which a machine with four gigabytes of memory and
 * a large disk does not, and a container with no disk at all does.
 *
 * Asked in this order:
 *
 * - STM_STORAGE_IN_MEMORY, for a host this cannot place, either way.
 * - K_SERVICE, which a serverless container host following the Knative
 *   contract sets on every service. The hosts that set it give a container no
 *   disk of its own: its filesystem is held in the instance's memory.
 * - A data directory on tmpfs or ramfs, which is memory on any host.
 *
 * Nothing else is taken as memory. How much memory the machine has is not a
 * signal at all: an old computer or a phone with four gigabytes of it writes
 * its files to disk like any other.
 */
export function storageMedium(dataRoot: string, env: NodeJS.ProcessEnv = process.env, mountTable?: string | null): StorageMedium {
  const forced = parseSwitch(env.STM_STORAGE_IN_MEMORY);
  if (forced !== null) return { inMemory: forced, signal: 'environment' };
  if (env.K_SERVICE?.trim()) return { inMemory: true, signal: 'serverless' };
  const table = mountTable === undefined ? readMountTable() : mountTable;
  const mount = table === null ? null : mountOf(dataRoot, table);
  if (mount && MEMORY_FILESYSTEMS.has(mount.filesystem)) return { inMemory: true, signal: 'memoryFilesystem' };
  return { inMemory: false, signal: null };
}

/** `1`, `true` or `on`; `0`, `false` or `off`; anything else is no answer. */
function parseSwitch(value: string | undefined): boolean | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'on') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'off') return false;
  return null;
}

/** The mount the directory is on, from a table in the shape of /proc/mounts. */
function mountOf(dataRoot: string, table: string): { point: string; filesystem: string } | null {
  const target = posixPath(followLinks(dataRoot));
  let best: { point: string; filesystem: string } | null = null;
  for (const line of table.split('\n')) {
    // device mountpoint fstype options dump pass, with spaces and the escape
    // character itself written in octal.
    const fields = line.split(' ');
    if (fields.length < 3) continue;
    const point = unescapeMountPath(fields[1]!);
    const filesystem = fields[2]!;
    if (!(target === point || target.startsWith(point.endsWith('/') ? point : `${point}/`))) continue;
    // The deepest mount point covering the directory is the one it is on; the
    // root covers everything and is almost never the answer.
    if (!best || point.length > best.point.length) best = { point, filesystem };
  }
  return best;
}

/**
 * Platforms where an installation writes to the reader's own computer.
 *
 * A Windows install, a Termux install and an ordinary Linux install all put
 * the data directory on a disk that belongs to whoever is running it, and the
 * mount table - where there is one - confirms it. Those are the only cases
 * this stays quiet about.
 */
const OWN_MACHINE_PLATFORMS = new Set<PlatformKind>(['windows', 'linux', 'termux', 'android']);

/**
 * How far this machine can be trusted to still hold the data tomorrow.
 *
 * Three answers rather than two, because "durable" was being read off a
 * filesystem that answers a narrower question than the one people have. A
 * hosted workspace can mount a perfectly real volume at the data directory and
 * still be rebuilt from a checkout the next time somebody opens it - the mount
 * table says ext4, the chats are gone anyway.
 *
 * So a filesystem known to be thrown away is `temporary`, an installation on
 * the reader's own computer is `durable`, and everything else - a container, a
 * hosted workspace, a machine this cannot place - is `unverified`. This
 * project has no relationship with any hosting provider and recognises none of
 * them by name, so `unverified` is the honest answer about all of them.
 */
export function storageAssurance(platform: PlatformKind, durability: StorageDurability): StorageAssurance {
  if (!durability.durable) return 'temporary';
  return OWN_MACHINE_PLATFORMS.has(platform) ? 'durable' : 'unverified';
}

/** The whole answer, in the shape the console is given it. */
export function storageReport(paths: Pick<PlatformPaths, 'platform' | 'root'>, mountTable?: string): StorageDurability & { readonly assurance: StorageAssurance } {
  const durability = mountTable === undefined ? storageDurability(paths.root) : storageDurability(paths.root, mountTable);
  return { ...durability, assurance: storageAssurance(paths.platform, durability) };
}

/**
 * `dataRoot` as a path the mount table can be compared against.
 *
 * A mount table is a POSIX idea, so the paths in it are POSIX paths, and the
 * platform's own `resolve` is the wrong tool for meeting them: on Windows it
 * turns `/data` into `\\data`, which matches no mount point ever written. That
 * cost nothing in production - a machine with no /proc/mounts has already
 * returned above - but it did mean this could only be tested on the one
 * platform it runs on, and the test that caught it was a Windows CI run.
 *
 * A path that is already absolute is taken as written. Anything else is
 * resolved against the working directory first, which is a question only the
 * platform can answer.
 */
/**
 * `path` with the symbolic links on the way to it followed.
 *
 * The mount table names where filesystems are attached, and a directory
 * reached through a link is on whatever the link points at, not on the disk
 * the link itself sits on. A host that hands out its network storage as a
 * link to the mount, rather than as the mount itself, otherwise reads as the
 * local disk under the link - and SillyTavern and the profiles were then
 * looked for there. Only the part of the path that exists can be followed;
 * the rest is kept as written. Not on Windows, whose paths are not in a
 * mount table.
 */
function followLinks(path: string): string {
  if (process.platform === 'win32' || !path.startsWith('/')) return path;
  let existing = path;
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return path;
    rest.unshift(basename(existing));
    existing = parent;
  }
  try { return posix.join(realpathSync.native(existing), ...rest); } catch { return path; }
}

function posixPath(dataRoot: string): string {
  if (dataRoot.startsWith('/')) return posix.normalize(dataRoot);
  return posix.normalize(resolve(dataRoot).replace(/\\/gu, '/'));
}

function readMountTable(): string | null {
  try {
    return readFileSync('/proc/mounts', 'utf8');
  } catch {
    return null;
  }
}

/** `/mnt/my\040volume` back to `/mnt/my volume`. */
function unescapeMountPath(value: string): string {
  return value.replace(/\\([0-7]{3})/gu, (_match, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

/** Filesystems whose files are fetched from another machine on every open. */
const NETWORK_FILESYSTEMS = new Set(['nfs', 'nfs4', 'cifs', 'smb3', 'smbfs', 'ceph']);

/**
 * Filesystems in userspace that are a local disk all the same: a rootless
 * container's overlay, and the one that fakes /proc for a container.
 */
const LOCAL_FUSE_FILESYSTEMS = new Set(['fuse.fuse-overlayfs', 'fuse.lxcfs']);

/** Where the profile vault keeps its packs, under the profiles directory. */
export const PROFILE_STORE_DIR = '.profile-store';
/** Where the packed copy of SillyTavern is kept, under the profiles directory. */
export const RUNTIME_PACK_DIR = '.runtime-pack';

/**
 * Whether this data directory has been worked on from a machine's own disk
 * before: its profiles are in the vault, or SillyTavern is packed beside them.
 *
 * Then that is where they live, whatever the mount table says now. The table
 * is read once, as the manager starts, and a network mount that is still
 * being attached at that moment is not in it yet: the data directory looks
 * like the local disk under it, SillyTavern is looked for where it has not
 * been for a long time, and the profiles where they no longer are.
 */
export function workedFromLocalDisk(root: string): boolean {
  return existsSync(join(root, 'profiles', PROFILE_STORE_DIR, 'head.json')) || existsSync(join(root, 'profiles', RUNTIME_PACK_DIR, 'runtime-pack.json'));
}

/**
 * Whether the data directory is on storage reached over a network.
 *
 * A filesystem in userspace is how an object store or a remote share is drawn
 * as a directory, and on one of those every file operation is a request over
 * the network: milliseconds where a disk takes microseconds. Reading a large
 * file still goes at the network's speed. What suffers is anything made of
 * thousands of small files.
 */
export function onNetworkStorage(dataRoot: string, mountTable?: string | null): boolean {
  const table = mountTable === undefined ? readMountTable() : mountTable;
  const mount = table === null ? null : mountOf(dataRoot, table);
  if (!mount) return false;
  if (NETWORK_FILESYSTEMS.has(mount.filesystem)) return true;
  return mount.filesystem.startsWith('fuse.') && !LOCAL_FUSE_FILESYSTEMS.has(mount.filesystem);
}

/**
 * Where SillyTavern itself is installed.
 *
 * Beside the profiles, so one data directory holds everything - unless that
 * directory is on network storage. SillyTavern is about twenty thousand small
 * files, most of them dependencies that Node opens one by one as it starts,
 * and on network storage each of those opens is a round trip. It is then put
 * on this machine's own disk instead, which does not outlive the machine; the
 * runtime manager keeps a packed copy of it in the data directory to put it
 * back from. `STM_RUNTIME_DIR` names the place outright.
 */
export function runtimeRoot(root: string, env: NodeJS.ProcessEnv = process.env, mountTable?: string | null): string {
  if (env.STM_RUNTIME_DIR) return resolve(env.STM_RUNTIME_DIR);
  if (onNetworkStorage(root, mountTable) || workedFromLocalDisk(root)) return join(tmpdir(), 'sillytavern-manager-runtime');
  return join(root, 'profiles', 'runtime');
}

/**
 * Where the profiles' data - characters, chats, settings - is read and written.
 *
 * Beside the profiles, unless the data directory is on network storage. A
 * profile is thousands of small files, and SillyTavern reads most of them each
 * time it is opened, which took minutes there. It is then worked on from this
 * machine's own disk, and the profile vault keeps the data directory's copy as
 * one pack plus a journal of what changed. `STM_PROFILE_DATA_DIR` names the
 * place outright.
 *
 * Not when this machine's temporary directory is kept in memory, as many
 * Linux systems keep /tmp: a profile is gigabytes, and there it would all be
 * held in RAM. The data directory is slow, but it does not run the machine out
 * of memory. Once the vault holds the profiles they come back only from its
 * packs, so from then on they go to the temporary directory whatever it is.
 */
export function profileDataRoot(root: string, env: NodeJS.ProcessEnv = process.env, mountTable?: string | null, scratch: string = tmpdir()): string {
  if (env.STM_PROFILE_DATA_DIR) return resolve(env.STM_PROFILE_DATA_DIR);
  const besideProfiles = join(root, 'profiles', '.profile-data');
  const table = mountTable === undefined ? readMountTable() : mountTable;
  const local = join(scratch, 'sillytavern-manager-profiles');
  // In the vault, the packs are the only copy: there is no tree beside the
  // profiles to fall back on, whatever the disks look like now.
  if (existsSync(join(root, 'profiles', PROFILE_STORE_DIR, 'head.json'))) return local;
  if (!onNetworkStorage(root, table)) return besideProfiles;
  const scratchMount = table === null ? null : mountOf(scratch, table);
  if (scratchMount !== null && MEMORY_FILESYSTEMS.has(scratchMount.filesystem)) return besideProfiles;
  return local;
}

export function getPlatformPaths(options: PlatformPathOptions = {}): PlatformPaths {
  const env = options.env ?? process.env;
  const platform = detectPlatform(options);
  const root = defaultRoot(platform, options, env);
  const scratchRoot = env.STM_TMP_DIR
    ? resolve(env.STM_TMP_DIR)
    : platform === 'hosted' || platform === 'docker'
      ? join(tmpdir(), 'sillytavern-manager')
      : join(root, 'tmp');
  // Read once: both questions below are asked of the same mount table.
  const mountTable = options.mountTable === undefined ? readMountTable() : options.mountTable;
  return {
    platform,
    root,
    state: join(root, 'state'),
    profiles: join(root, 'profiles'),
    archives: join(root, 'archives'),
    logs: join(root, 'logs'),
    metrics: join(root, 'metrics'),
    outbox: join(root, 'outbox'),
    tmp: scratchRoot,
    bin: join(root, 'bin'),
    runtime: runtimeRoot(root, env, mountTable),
    profileData: profileDataRoot(root, env, mountTable),
  };
}

/** Minimal shape of an entry from `os.networkInterfaces()`, easy to fake in tests. */
export interface NetworkInterfaceAddress {
  readonly family: string | number;
  readonly internal: boolean;
  readonly address: string;
}

export type NetworkInterfaceMap = Readonly<Record<string, readonly NetworkInterfaceAddress[] | undefined>>;

const TAILSCALE_IPV6_PREFIX = /^fd7a:115c:a1e0:/iu;
const ANDROID_TAILSCALE_INTERFACE = /^(?:tun|tailscale)/iu;

/** Read host network interfaces safely; some restricted Android environments refuse the syscall. */
export function readNetworkInterfaces(): NetworkInterfaceMap {
  try {
    return networkInterfaces();
  } catch {
    return {};
  }
}

/** Whether `address` is an IPv4 address in RFC 6598 CGNAT (`100.64.0.0/10`). */
export function isCgnatIpv4(address: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(address.trim());
  if (!match) return false;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  if (octets.some((part) => part > 255)) return false;
  return octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127;
}

/** Whether `address` is an IPv6 address in Tailscale's `fd7a:115c:a1e0::/48` prefix. */
export function isTailscaleIpv6(address: string): boolean {
  const clean = address.trim().split('%', 1)[0] ?? '';
  return TAILSCALE_IPV6_PREFIX.test(clean);
}

/**
 * Find this machine's Tailscale IPv4 address from `os.networkInterfaces()`.
 *
 * Identifies Tailscale by its `fd7a:115c:a1e0::/48` IPv6 prefix and takes the
 * `100.64.0.0/10` IPv4 address on that exact interface, so cellular CGNAT
 * interfaces using `100.64.0.0/10` are never misidentified. On Android, where
 * IPv6 may not be exposed on the VPN interface, falls back to `tun*` and
 * `tailscale*` interfaces that expose no IPv6 address.
 */
export function findTailscaleAddress(interfaces: NetworkInterfaceMap, options: { readonly android?: boolean } = {}): string | null {
  const isIpv4 = (entry: NetworkInterfaceAddress): boolean => entry.family === 'IPv4' || entry.family === 4;
  const isIpv6 = (entry: NetworkInterfaceAddress): boolean => entry.family === 'IPv6' || entry.family === 6;

  for (const entries of Object.values(interfaces)) {
    if (!entries || entries.length === 0) continue;
    const hasTailscaleV6 = entries.some((entry) => !entry.internal && isIpv6(entry) && isTailscaleIpv6(entry.address));
    if (!hasTailscaleV6) continue;
    const ipv4 = entries.find((entry) => !entry.internal && isIpv4(entry) && isCgnatIpv4(entry.address));
    if (ipv4) return ipv4.address;
  }

  if (options.android === true) {
    for (const [name, entries] of Object.entries(interfaces)) {
      if (!entries || entries.length === 0) continue;
      if (!ANDROID_TAILSCALE_INTERFACE.test(name)) continue;
      if (entries.some((entry) => !entry.internal && isIpv6(entry))) continue;
      const ipv4 = entries.find((entry) => !entry.internal && isIpv4(entry) && isCgnatIpv4(entry.address));
      if (ipv4) return ipv4.address;
    }
  }

  return null;
}
