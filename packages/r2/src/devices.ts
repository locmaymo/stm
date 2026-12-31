import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { BackupContents, DeviceRelation } from '../../contracts/src/index.js';
import { parseOtherUserName } from '../../backup/src/contents.js';
import { R2HttpError, type ObjectStore } from './store.js';
import { parseContents, parseHashedFile, type HashedFile } from './sync.js';

/**
 * Per-device cards on storage and what this device remembers locally.
 *
 * Each device writes only its own card at `devices/<deviceId>.json`, after its
 * recovery point is already in storage. Order comes from per-device edit counts
 * (`edits`), never from clocks: a device bumps its own count only when
 * meaningful data changed (`contentKey`).
 */

export const DEVICES_PREFIX = 'devices/';
export const SWEEP_OBJECT = 'sync/sweep.json';
export const LEGACY_LINE_OBJECT = 'sync/line.json';
export const DEVICE_STATE_FILE = 'devices.json';
export const LEGACY_SYNC_STATE_FILE = 'device-sync.json.gz';

const SCHEMA_VERSION = 1 as const;
const MAX_REMEMBERED_NONCES = 50;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9._-]{1,120}$/u;
const PROFILE_ID_PATTERN = /^[A-Za-z0-9._-]{1,120}$/u;
const SNAPSHOT_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/u;

/** Files SillyTavern rewrites just by starting up. `settings.json` counts through `settingsDigest` instead. */
const IGNORED_ROOT_FILES = new Set(['settings.json', 'image-metadata.json', 'stats.json', 'content.log', 'config.yaml']);

export type EditCounts = Readonly<Record<string, number>>;

export interface DeviceCard {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly label: string;
  readonly at: string;
  readonly profileId: string;
  readonly snapshotId: string;
  readonly sillyTavernVersion: string | null;
  readonly fileCount: number;
  readonly contents?: BackupContents;
  readonly contentKey: string;
  readonly edits: EditCounts;
  readonly nonce: string;
}

export interface CachedDevice {
  readonly lastModified: string | null;
  readonly etag: string | null;
  readonly card: DeviceCard;
}

export interface LocalDevicesState {
  readonly schemaVersion: 1;
  readonly deviceId: string;
  readonly target: string | null;
  readonly edits: EditCounts;
  readonly contentKey: string | null;
  readonly nonce: string | null;
  /** Written before putting the card so a power loss after PUT still recognises it as ours. */
  readonly pendingNonce: string | null;
  /** Recent nonces written by this device (up to 50), kept across target switches and disconnects. */
  readonly nonces: readonly string[];
  readonly ownLastModified: string | null;
  readonly ownEtag: string | null;
  readonly cardSnapshotId: string | null;
  readonly checkedAt: string | null;
  readonly others: Readonly<Record<string, CachedDevice>>;
  readonly putOff: Readonly<Record<string, EditCounts>>;
  readonly unheld: readonly HashedFile[];
  /** What the data put aside for an undo stood for, before another device's data took its place. */
  readonly aside: PutAside | null;
  readonly sweep: string | null;
  readonly legacyLineMarked: boolean;
}

export interface PutAside {
  /** Names the data put aside; an undo of anything else leaves this alone. */
  readonly keptAt: string;
  readonly edits: EditCounts;
  readonly contentKey: string | null;
  readonly unheld: readonly HashedFile[];
}

export interface DeviceVersion {
  readonly edits: EditCounts;
  readonly contentKey?: string | null;
}

function splitUserPath(name: string): { readonly userPrefix: string; readonly relative: string } {
  const other = parseOtherUserName(name);
  return other ? { userPrefix: `_users/${other.handle}/`, relative: other.inner } : { userPrefix: '', relative: name };
}

function extensionDir(name: string): { readonly dir: string; readonly underGit: boolean } | null {
  const { userPrefix, relative } = splitUserPath(name);
  const parts = relative.split('/');
  if (parts[0] !== 'extensions' || parts.length < 3 || !parts[1]) return null;
  return { dir: `${userPrefix}extensions/${parts[1]}`, underGit: parts.slice(2, -1).includes('.git') };
}

/** Whether a profile file is rewritten by SillyTavern merely opening and ignored by `contentKey`. */
export function ignoredForContentKey(name: string): boolean {
  if (/(?:^|\/)\.git\//u.test(name)) return true;
  const { relative } = splitUserPath(name);
  if (relative.startsWith('backups/')) return true;
  return IGNORED_ROOT_FILES.has(relative);
}

/**
 * Digest of meaningful profile contents.
 *
 * Ignores startup noise, `backups/`, and `.git/` for every user in the profile.
 * Any `extensions/<name>/` directory that contains files under `.git/` is
 * collapsed to a single entry (its directory name), because opening SillyTavern
 * auto-pulls git extensions and rewrites hundreds of files inside them; adding
 * or removing the extension still changes the digest. Non-git extensions are
 * hashed file-by-file as usual.
 *
 * `settings` is what `settingsDigest` made of the user's `settings.json`.
 */
export function contentKeyOf(files: readonly HashedFile[], settings: string | null = null): string {
  const gitExtensions = new Set<string>();
  for (const file of files) {
    const ext = extensionDir(file.name);
    if (ext?.underGit) gitExtensions.add(ext.dir);
  }

  const hash = createHash('sha256');
  const included = files
    .filter((file) => {
      const ext = extensionDir(file.name);
      if (ext && gitExtensions.has(ext.dir)) return false;
      return !ignoredForContentKey(file.name);
    })
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  for (const file of included) {
    hash.update(file.name);
    hash.update('\0');
    for (const chunk of file.chunks) {
      hash.update(chunk.hash);
      hash.update(':');
      hash.update(String(chunk.length));
      hash.update(',');
    }
    hash.update('\n');
  }
  for (const dir of [...gitExtensions].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))) {
    hash.update('ext\0');
    hash.update(dir);
    hash.update('\n');
  }
  if (settings !== null) hash.update(`settings\0${settings}\n`);
  return hash.digest('hex');
}

/** Branches of `settings.json` that say where somebody is, not what they chose. */
const SETTINGS_PLACE = new Set(['currentVersion', 'active_character', 'active_group', 'accountStorage']);
/** Names of settings that count or date things rather than hold a choice. */
const SETTINGS_STAMP = /^last(?:$|[A-Z_])|(?:^|_)(?:version|timestamp|time|date|at)$|(?:Version|Timestamp|Time|Date|At|Checked|Seen)$/u;

/**
 * What somebody chose in `settings.json`: theme, connection, personas, and all
 * that extensions keep there.
 *
 * SillyTavern rewrites the file without anybody choosing anything, so its
 * bytes say nothing. Merely opening it adds the settings a newer version knows,
 * at their defaults, which is why an empty, false or zero setting reads the
 * same as one that is not there. Null when nothing is chosen or the file cannot be read.
 */
export function settingsDigest(bytes: Buffer | null): string | null {
  if (!bytes) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { return null; }
  const chosen: string[] = [];
  const walk = (value: unknown, path: string, depth: number): void => {
    if (!value) return;
    if (typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if ((depth === 0 && SETTINGS_PLACE.has(key)) || SETTINGS_STAMP.test(key)) continue;
        walk(inner, `${path}\0${key}`, depth + 1);
      }
      return;
    }
    if (typeof value === 'number' && value > 1e12) return;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/u.test(value)) return;
    chosen.push(`${path}\0${typeof value}\0${String(value)}`);
  };
  walk(parsed, '', 0);
  if (chosen.length === 0) return null;
  return createHash('sha256').update(chosen.sort().join('\n')).digest('hex');
}

/**
 * The background folders somebody made, from `image-metadata.json`.
 *
 * The rest of that file is what SillyTavern measured about each picture, new
 * on every machine that opens it. Null when there are no folders.
 */
export function pictureFoldersDigest(bytes: Buffer | null): string | null {
  if (!bytes) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { return null; }
  if (!isRecord(parsed)) return null;
  const pictures = Object.fromEntries(Object.entries(isRecord(parsed.images) ? parsed.images : {})
    .map(([name, about]) => [name, isRecord(about) ? about.folderIds : null]));
  return settingsDigest(Buffer.from(JSON.stringify({ folders: parsed.folders, pictures }), 'utf8'));
}

/**
 * How another device's version stands against ours.
 *
 * Identical non-empty `contentKey` always reads as `same`, even when edit
 * counts differ; otherwise component-wise comparison of `edits` decides.
 */
export function relationOf(mine: DeviceVersion, theirs: DeviceVersion): DeviceRelation {
  if (mine.contentKey && theirs.contentKey && mine.contentKey === theirs.contentKey) return 'same';
  let mineAhead = false;
  let theirsAhead = false;
  const keys = new Set([...Object.keys(mine.edits), ...Object.keys(theirs.edits)]);
  for (const key of keys) {
    const a = mine.edits[key] ?? 0;
    const b = theirs.edits[key] ?? 0;
    if (a > b) mineAhead = true;
    else if (b > a) theirsAhead = true;
  }
  if (mineAhead && theirsAhead) return 'both';
  if (theirsAhead) return 'newer';
  if (mineAhead) return 'older';
  return 'same';
}

/** Component-wise maximum of two edit count maps. */
export function mergeEdits(left: EditCounts, right: EditCounts): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const [key, value] of Object.entries(left)) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) merged[key] = value;
  }
  for (const [key, value] of Object.entries(right)) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
      const existing = merged[key];
      if (existing === undefined || value > existing) merged[key] = value;
    }
  }
  return merged;
}

/** Whether `current` has not advanced past `dismissed` on any device counter. */
export function editsAtOrBelow(current: EditCounts, dismissed: EditCounts): boolean {
  for (const [key, value] of Object.entries(current)) {
    if (value > (dismissed[key] ?? 0)) return false;
  }
  return true;
}

export function sameEdits(left: EditCounts, right: EditCounts): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if ((left[key] ?? 0) !== (right[key] ?? 0)) return false;
  }
  return true;
}

export function isValidDeviceId(id: string): boolean {
  return DEVICE_ID_PATTERN.test(id) && id !== '.' && id !== '..';
}

export function deviceCardKey(prefix: string, deviceId: string): string {
  return `${prefix}${DEVICES_PREFIX}${deviceId}.json`;
}

export function parseDeviceKeyId(key: string, prefix: string): string | null {
  const base = `${prefix}${DEVICES_PREFIX}`;
  if (!key.startsWith(base) || !key.endsWith('.json')) return null;
  const id = key.slice(base.length, -'.json'.length);
  if (id.includes('/') || !isValidDeviceId(id)) return null;
  return id;
}

export function generateNonce(): string {
  return randomBytes(8).toString('hex');
}

/** Append `nonce` to the bounded history of this device's own nonces (at most 50). */
export function rememberNonce(nonces: readonly string[], nonce: string): string[] {
  const filtered = nonces.filter((entry) => entry !== nonce);
  filtered.push(nonce);
  return filtered.length > MAX_REMEMBERED_NONCES ? filtered.slice(-MAX_REMEMBERED_NONCES) : filtered;
}

/** Whether `nonce` belongs to a card written by this device. */
export function isOwnNonce(state: Pick<LocalDevicesState, 'nonce' | 'pendingNonce' | 'nonces'>, nonce: string): boolean {
  return nonce === state.nonce || nonce === state.pendingNonce || state.nonces.includes(nonce);
}

export function generateDeviceId(avoid?: ReadonlySet<string>): string {
  for (;;) {
    const id = randomBytes(16).toString('hex');
    if (!avoid?.has(id)) return id;
  }
}

/** Parse a stored device card, returning null for damaged or unfamiliar shapes. */
export function parseDeviceCard(value: unknown): DeviceCard | null {
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION) return null;
  if (typeof value.id !== 'string' || !isValidDeviceId(value.id)) return null;
  if (typeof value.label !== 'string' || !value.label.trim()) return null;
  if (typeof value.at !== 'string' || Number.isNaN(Date.parse(value.at))) return null;
  if (typeof value.profileId !== 'string' || !PROFILE_ID_PATTERN.test(value.profileId) || value.profileId === '.' || value.profileId === '..') return null;
  if (typeof value.snapshotId !== 'string' || !SNAPSHOT_ID_PATTERN.test(value.snapshotId) || value.snapshotId === '.' || value.snapshotId === '..') return null;
  if (typeof value.fileCount !== 'number' || !Number.isInteger(value.fileCount) || value.fileCount < 0) return null;
  if (typeof value.contentKey !== 'string') return null;
  if (typeof value.nonce !== 'string' || !value.nonce) return null;
  const edits = parseEditCounts(value.edits);
  if (edits === null) return null;
  const sillyTavernVersion = typeof value.sillyTavernVersion === 'string' && value.sillyTavernVersion.trim()
    ? value.sillyTavernVersion.slice(0, 120)
    : null;
  const contents = parseContents(value.contents);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: value.id,
    label: value.label.slice(0, 120),
    at: value.at,
    profileId: value.profileId,
    snapshotId: value.snapshotId,
    sillyTavernVersion,
    fileCount: value.fileCount,
    ...(contents ? { contents } : {}),
    contentKey: value.contentKey,
    edits,
    nonce: value.nonce.slice(0, 120),
  };
}

/** Read one device card from storage; missing or damaged cards return null. */
export async function readDeviceCard(store: ObjectStore, key: string): Promise<DeviceCard | null> {
  let body: Buffer;
  try {
    body = await store.getObject(key);
  } catch (error: unknown) {
    if (error instanceof R2HttpError && error.status === 404) return null;
    throw error;
  }
  try {
    return parseDeviceCard(JSON.parse(body.toString('utf8')));
  } catch {
    return null;
  }
}

export async function writeDeviceCard(store: ObjectStore, key: string, card: DeviceCard): Promise<void> {
  await store.putObject(key, Buffer.from(JSON.stringify(card), 'utf8'), 'application/json');
}

/** Read the last sweep mark from storage, or null when none has been written. */
export async function readSweepMark(store: ObjectStore, key: string): Promise<string | null> {
  let body: Buffer;
  try {
    body = await store.getObject(key);
  } catch (error: unknown) {
    if (error instanceof R2HttpError && error.status === 404) return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(body.toString('utf8')) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id ? parsed.id : null;
  } catch {
    return null;
  }
}

/** Write a fresh sweep mark before deleting the first chunk in a reconcile. */
export async function writeSweepMark(store: ObjectStore, key: string, now: Date): Promise<string> {
  const id = generateNonce();
  await store.putObject(key, Buffer.from(JSON.stringify({ schemaVersion: SCHEMA_VERSION, id, at: now.toISOString() }), 'utf8'), 'application/json');
  return id;
}

/**
 * Ensure `sync/line.json` exists in the legacy format so older managers
 * (1.3.0-1.3.6) sharing this storage do not claim `owner.json` or sweep
 * without waiting 24 hours.
 */
export async function ensureLegacyLine(store: ObjectStore, key: string, profileId: string, label: string, now: Date): Promise<void> {
  try {
    await store.getObject(key);
    return;
  } catch (error: unknown) {
    if (!(error instanceof R2HttpError) || error.status !== 404) throw error;
  }
  const lineId = profileId.replace(/[^A-Za-z0-9_-]/gu, '-').slice(0, 80) || 'default';
  const body = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    lineId,
    createdAt: now.toISOString(),
    createdBy: label.slice(0, 120),
  });
  await store.putObject(key, Buffer.from(body, 'utf8'), 'application/json');
}

export class DeviceStateStore {
  private readonly directory: string;
  private cached: LocalDevicesState | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  public constructor(directory: string) {
    this.directory = directory;
  }

  /** Hold nothing, for when the file has been erased from under it. */
  public async forget(): Promise<void> {
    await this.writeQueue;
    this.cached = null;
  }

  public async load(defaultDeviceId: string | null): Promise<LocalDevicesState> {
    return await this.update(null, defaultDeviceId, (latest) => latest);
  }

  /**
   * Load state scoped to `target`. Switching to a different storage target
   * keeps `deviceId`, `edits`, `contentKey` and `nonces` and forgets
   * everything that belonged to the previous target.
   */
  public async forTarget(target: string | null, defaultDeviceId: string | null): Promise<LocalDevicesState> {
    return await this.update(target, defaultDeviceId, (latest) => latest);
  }

  /**
   * Atomically read, mutate and persist `state/devices.json` inside the write
   * queue so concurrent callers never clobber each other's updates.
   */
  public async update(
    target: string | null,
    defaultDeviceId: string | null,
    mutate: (latest: LocalDevicesState) => LocalDevicesState,
  ): Promise<LocalDevicesState> {
    const operation = async (): Promise<LocalDevicesState> => {
      const base = await this.loadUnlocked(defaultDeviceId);
      const scoped = applyTarget(base, target);
      const next = mutate(scoped);
      if (next === base) return base;
      await this.writeFileUnlocked(next);
      return next;
    };
    const run = this.writeQueue.then(operation, operation);
    this.writeQueue = run.then(() => undefined, () => undefined);
    return await run;
  }

  private async loadUnlocked(defaultDeviceId: string | null): Promise<LocalDevicesState> {
    if (this.cached) return this.cached;
    const statePath = join(this.directory, DEVICE_STATE_FILE);
    try {
      const parsed: unknown = JSON.parse(await readFile(statePath, 'utf8'));
      const loaded = parseLocalState(parsed);
      if (loaded) {
        this.cached = loaded;
        return loaded;
      }
    } catch (error: unknown) {
      if (!isMissing(error)) throw error;
    }

    const deviceId = sanitizeDeviceId(defaultDeviceId) ?? generateDeviceId();
    const migrated = await this.migrateLegacySync(deviceId);
    if (migrated) {
      await this.writeFileUnlocked(migrated);
      await rm(join(this.directory, LEGACY_SYNC_STATE_FILE), { force: true }).catch(() => undefined);
      return migrated;
    }

    const fresh = defaultLocalState(deviceId);
    this.cached = fresh;
    return fresh;
  }

  /** Written whole to a temporary file and renamed over. */
  private async writeFileUnlocked(next: LocalDevicesState): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const target = join(this.directory, DEVICE_STATE_FILE);
    const temporary = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, target);
    } catch (error: unknown) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    this.cached = next;
  }

  private async migrateLegacySync(deviceId: string): Promise<LocalDevicesState | null> {
    const legacyPath = join(this.directory, LEGACY_SYNC_STATE_FILE);
    let raw: Buffer;
    try {
      raw = await readFile(legacyPath);
    } catch (error: unknown) {
      if (isMissing(error)) return null;
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(gunzipSync(raw).toString('utf8'));
      if (!isRecord(parsed) || typeof parsed.lineId !== 'string' || !parsed.lineId || typeof parsed.seq !== 'number' || !Number.isSafeInteger(parsed.seq) || parsed.seq < 0) {
        await rm(legacyPath, { force: true }).catch(() => undefined);
        return null;
      }
      const files = Array.isArray(parsed.files) ? parseHashedFiles(parsed.files) : null;
      const contentKey = files === null ? '' : contentKeyOf(files);
      const unheldNames = Array.isArray(parsed.unheld)
        ? new Set(parsed.unheld.filter((name): name is string => typeof name === 'string'))
        : new Set<string>();
      const unheld = files ? files.filter((file) => unheldNames.has(file.name)) : [];
      const sweep = typeof parsed.sweep === 'string' && parsed.sweep ? parsed.sweep : null;
      return {
        ...defaultLocalState(deviceId),
        edits: { [`line-${parsed.lineId}`]: parsed.seq },
        contentKey,
        unheld,
        sweep,
      };
    } catch {
      await rm(legacyPath, { force: true }).catch(() => undefined);
      return null;
    }
  }
}

function applyTarget(state: LocalDevicesState, target: string | null): LocalDevicesState {
  if (target === null || state.target === target) return state;
  if (state.target === null) return { ...state, target };
  return {
    ...state,
    target,
    nonce: null,
    pendingNonce: null,
    ownLastModified: null,
    ownEtag: null,
    cardSnapshotId: null,
    checkedAt: null,
    others: {},
    putOff: {},
    unheld: [],
    aside: null,
    sweep: null,
    legacyLineMarked: false,
  };
}

function defaultLocalState(deviceId: string): LocalDevicesState {
  return {
    schemaVersion: SCHEMA_VERSION,
    deviceId,
    target: null,
    edits: {},
    contentKey: null,
    nonce: null,
    pendingNonce: null,
    nonces: [],
    ownLastModified: null,
    ownEtag: null,
    cardSnapshotId: null,
    checkedAt: null,
    others: {},
    putOff: {},
    unheld: [],
    aside: null,
    sweep: null,
    legacyLineMarked: false,
  };
}

function parseLocalState(value: unknown): LocalDevicesState | null {
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION) return null;
  if (typeof value.deviceId !== 'string' || !isValidDeviceId(value.deviceId)) return null;
  const edits = parseEditCounts(value.edits) ?? {};
  const others: Record<string, CachedDevice> = {};
  if (isRecord(value.others)) {
    for (const [id, entry] of Object.entries(value.others)) {
      if (!isValidDeviceId(id) || !isRecord(entry)) continue;
      const card = parseDeviceCard(entry.card);
      if (!card || card.id !== id) continue;
      others[id] = {
        lastModified: typeof entry.lastModified === 'string' ? entry.lastModified : null,
        etag: typeof entry.etag === 'string' ? entry.etag : null,
        card,
      };
    }
  }
  const putOff: Record<string, EditCounts> = {};
  if (isRecord(value.putOff)) {
    for (const [id, entry] of Object.entries(value.putOff)) {
      if (!isValidDeviceId(id)) continue;
      const counts = parseEditCounts(entry);
      if (counts) putOff[id] = counts;
    }
  }
  const unheld = Array.isArray(value.unheld) ? parseHashedFiles(value.unheld) : [];
  const nonce = typeof value.nonce === 'string' && value.nonce ? value.nonce : null;
  const pendingNonce = typeof value.pendingNonce === 'string' && value.pendingNonce ? value.pendingNonce : null;
  let nonces: string[] = Array.isArray(value.nonces)
    ? value.nonces.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0).slice(-MAX_REMEMBERED_NONCES)
    : [];
  if (nonce && !nonces.includes(nonce)) nonces = rememberNonce(nonces, nonce);
  if (pendingNonce && !nonces.includes(pendingNonce)) nonces = rememberNonce(nonces, pendingNonce);
  return {
    schemaVersion: SCHEMA_VERSION,
    deviceId: value.deviceId,
    target: typeof value.target === 'string' && value.target ? value.target : null,
    edits,
    contentKey: typeof value.contentKey === 'string' ? value.contentKey : null,
    nonce,
    pendingNonce,
    nonces,
    ownLastModified: typeof value.ownLastModified === 'string' ? value.ownLastModified : null,
    ownEtag: typeof value.ownEtag === 'string' ? value.ownEtag : null,
    cardSnapshotId: typeof value.cardSnapshotId === 'string' && value.cardSnapshotId ? value.cardSnapshotId : null,
    checkedAt: typeof value.checkedAt === 'string' ? value.checkedAt : null,
    others,
    putOff,
    unheld,
    aside: parseAside(value.aside),
    sweep: typeof value.sweep === 'string' && value.sweep ? value.sweep : null,
    legacyLineMarked: value.legacyLineMarked === true,
  };
}

function parseAside(value: unknown): PutAside | null {
  if (!isRecord(value) || typeof value.keptAt !== 'string') return null;
  const edits = parseEditCounts(value.edits);
  if (!edits) return null;
  return {
    keptAt: value.keptAt,
    edits,
    contentKey: typeof value.contentKey === 'string' ? value.contentKey : null,
    unheld: Array.isArray(value.unheld) ? parseHashedFiles(value.unheld) : [],
  };
}

function parseEditCounts(value: unknown): Record<string, number> | null {
  if (!isRecord(value) || Array.isArray(value)) return null;
  const counts: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!key || typeof entry !== 'number' || !Number.isSafeInteger(entry) || entry < 0) return null;
    counts[key] = entry;
  }
  return counts;
}

function parseHashedFiles(entries: readonly unknown[]): HashedFile[] {
  const files: HashedFile[] = [];
  for (const entry of entries) {
    try {
      files.push(parseHashedFile(entry));
    } catch {
      // Skip damaged entries rather than discarding the rest of the state.
    }
  }
  return files;
}

function sanitizeDeviceId(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return isValidDeviceId(trimmed) ? trimmed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT';
}
