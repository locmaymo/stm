import { ACCOUNTS_HANDLE, OTHER_USERS_PREFIX } from './contents.js';

const DEFAULT_USER_HANDLE = 'default-user';
const THIRD_PARTY_EXTENSIONS_PREFIX = 'scripts/extensions/third-party/';

/**
 * What a SillyTavern user directory holds, as SillyTavern itself names them.
 *
 * Used to decide whether an archive is a profile at all, and where inside it
 * the profile starts. The list is SillyTavern's own directory template plus
 * the files it keeps beside it, so a backup of any version lands on several of
 * these however old it is - and a zip of holiday photos lands on none.
 */
export const RECOGNIZED_DATA_NAMES: ReadonlySet<string> = new Set([
  'settings.json', 'secrets.json', 'content.log', 'stats.json',
  'characters', 'chats', 'groups', 'group chats', 'worlds', 'backgrounds', 'themes', 'movingUI',
  'User Avatars', 'user', 'thumbnails', 'extensions', 'assets', 'vectors', 'backups',
  'instruct', 'context', 'sysprompt', 'reasoning', 'QuickReplies',
  'NovelAI Settings', 'KoboldAI Settings', 'OpenAI Settings', 'TextGen Settings',
]);

/**
 * How many directories an archive may be wrapped in before it is not a profile.
 *
 * People hand the manager the folder they had rather than its contents:
 * `data/default-user/`, `SillyTavern/data/default-user/`, a `public/` from
 * before the data directory existed. Each of those is one honest layer.
 */
export const MAX_ARCHIVE_WRAPPER_DEPTH = 4;

/**
 * Files and folders SillyTavern keeps directly in `data/` for its own running
 * state rather than as a user handle. `_storage` is handled separately because
 * it holds multi-user accounts and is kept only when other users are present.
 */
const IGNORED_DATA_ROOT_NAMES = new Set(['_cache', '_uploads', '_webpack', 'cookie-secret.txt']);
const DATA_SYSTEM_NAMES = new Set([DEFAULT_USER_HANDLE, ACCOUNTS_HANDLE, ...IGNORED_DATA_ROOT_NAMES]);

/**
 * SillyTavern's own web assets inside a legacy `public/` tree.
 *
 * Matches `LEGACY_RUNTIME_STATIC_NAMES` in `packages/profiles/src/index.ts`,
 * except `assets` which holds character assets and is user data, plus `locales`
 * and code file extensions that never belong in a user directory.
 */
const LEGACY_PUBLIC_STATIC_DIRS = new Set([
  'css', 'img', 'lib', 'locales', 'scripts', 'sounds', 'webfonts',
]);
const LEGACY_PUBLIC_STATIC_FILES = new Set([
  'favicon.ico', 'i18n.json', 'index.html', 'jsconfig.json', 'robots.txt',
  'script.js', 'st-launcher.ico', 'style.css',
]);
const LEGACY_PUBLIC_STATIC_EXTENSIONS = ['.html', '.js', '.mjs', '.cjs', '.css', '.ico'];

/** Files legacy SillyTavern kept beside `public/` rather than inside it. */
const LEGACY_ROOT_USER_FILES = new Set(['secrets.json', 'stats.json']);

/** OS metadata files that appear in user-made ZIPs at any level and never belong in a profile. */
const OS_JUNK_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export interface ArchiveShapeEntry {
  readonly name: string;
  readonly directory: boolean;
}

export interface ArchiveShape {
  readonly prefix: string;
  readonly recognized: boolean;
  /**
   * Map a raw archive entry name to its backup-relative path (relative to
   * `default-user`, or `config.yaml`/`config.yml`, or `_users/<handle>/...`),
   * or `null` when the entry does not belong to the backup.
   */
  readonly place: (name: string) => string | null;
}

/** Archive names use forward slashes; a zip written on Windows may not have. */
export function normalizeSeparators(name: string): string {
  return name.split('\\').join('/');
}

/** Whether this name is the manager's own config rather than one of the user's files. */
export function isConfigName(name: string): boolean {
  return name === 'config.yaml' || name === 'config.yml';
}

/** Whether an archive path is OS metadata (`__MACOSX/`, `.DS_Store`, `Thumbs.db`, `desktop.ini`). */
export function isOsJunk(name: string): boolean {
  const segments = cleanPath(name).split('/').filter(Boolean);
  if (segments.length === 0) return true;
  if (segments.some((segment) => segment === '__MACOSX')) return true;
  const last = segments[segments.length - 1]!;
  return OS_JUNK_FILES.has(last.toLowerCase());
}

/** Whether the host filesystem treats names differing only in case as the same file. */
export function isCaseInsensitivePlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'darwin';
}

/**
 * Disambiguate archive entries that differ only in letter case on case-insensitive
 * filesystems (Windows, macOS) so neither file silently overwrites the other.
 */
export class CaseNameTracker {
  private readonly exact = new Set<string>();
  private readonly claimed = new Set<string>();

  public constructor(private readonly caseInsensitive: boolean) {}

  /**
   * Return the target name to use, or `null` when an identical name was already
   * claimed (an exact duplicate entry in the archive).
   */
  public claim(name: string): string | null {
    if (this.exact.has(name)) return null;
    this.exact.add(name);
    if (!this.caseInsensitive) {
      this.claimed.add(name);
      return name;
    }
    const lower = name.toLowerCase();
    if (!this.claimed.has(lower)) {
      this.claimed.add(lower);
      return name;
    }
    const slash = name.lastIndexOf('/');
    const dir = slash >= 0 ? name.slice(0, slash + 1) : '';
    const base = slash >= 0 ? name.slice(slash + 1) : name;
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : '';
    for (let suffix = 2; ; suffix += 1) {
      const candidate = `${dir}${stem} (${suffix})${ext}`;
      const candidateLower = candidate.toLowerCase();
      if (!this.claimed.has(candidateLower)) {
        this.claimed.add(candidateLower);
        return candidate;
      }
    }
  }
}

/**
 * Identify where inside an archive the SillyTavern profile lives and build a
 * `place` mapper used by both preview and restore planning.
 */
export function readArchiveShape(entries: readonly ArchiveShapeEntry[]): ArchiveShape {
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.directory) continue;
    const cleaned = cleanPath(entry.name);
    if (!cleaned || isOsJunk(cleaned)) continue;
    files.push(cleaned);
  }
  if (files.length === 0) {
    return { prefix: '', recognized: false, place: () => null };
  }

  let wrapper = '';
  for (let depth = 0; depth <= MAX_ARCHIVE_WRAPPER_DEPTH; depth += 1) {
    const under = underPrefix(files, wrapper);
    if (under.length === 0) break;

    const topDirs = topDirectories(under);

    // Chats, characters or settings right here: this is the user directory,
    // whatever else is lying in it. A restore by an older manager could leave a
    // stray `default-user/` or `public/` inside, and that is not the profile.
    if (topDirs.has('chats') || topDirs.has('characters') || under.includes('settings.json')) return buildUserRootShape(files, wrapper);

    // 1. Modern SillyTavern root containing `data/default-user/` (optionally
    // beside `public/`, source code, `node_modules/`, and `config.yaml`).
    if (depth + 2 <= MAX_ARCHIVE_WRAPPER_DEPTH && topDirs.has('data')) {
      const dataPrefix = `${wrapper}data/`;
      const dataUnder = underPrefix(files, dataPrefix);
      const dataMatch = matchDataRoot(files, dataPrefix, dataUnder, wrapper);
      if (dataMatch) return dataMatch;
    }

    // 2. The contents of `data/` itself: `default-user/` directly at this level,
    // optionally beside other user handles and SillyTavern's `_storage/`.
    if (depth + 1 <= MAX_ARCHIVE_WRAPPER_DEPTH && topDirs.has(DEFAULT_USER_HANDLE)) {
      const dataMatch = matchDataRoot(files, wrapper, under, wrapper);
      if (dataMatch) return dataMatch;
    }

    // 3. Legacy SillyTavern `public/` layout, optionally beside root
    // `secrets.json`, `stats.json`, `config.yaml`, and runtime code.
    if (depth + 1 <= MAX_ARCHIVE_WRAPPER_DEPTH && topDirs.has('public')) {
      const publicPrefix = `${wrapper}public/`;
      const publicUnder = underPrefix(files, publicPrefix);
      if (looksLikeLegacyPublic(publicUnder)) {
        return buildLegacyPublicShape(files, wrapper, publicPrefix, publicUnder);
      }
    }

    // 4. User directory contents directly at this level (including STM's own
    // `_users/<handle>/...` archives).
    if (looksLikeUserRoot(under)) {
      return buildUserRootShape(files, wrapper);
    }

    // Step through a single wrapper folder (ignoring config beside it).
    const unwrapDirs = topDirectories(under.filter((name) => !isConfigName(name)));
    if (unwrapDirs.size !== 1) break;
    const [only] = unwrapDirs;
    wrapper = `${wrapper}${only}/`;
  }

  // Unrecognized: keep everything (except OS junk) as it lies for `force: true`.
  return {
    prefix: '',
    recognized: false,
    place: (raw) => {
      const cleaned = cleanPath(raw);
      return !cleaned || isOsJunk(cleaned) ? null : cleaned;
    },
  };
}

function matchDataRoot(
  allFiles: readonly string[],
  dataPrefix: string,
  dataUnder: readonly string[],
  wrapperPrefix: string,
): ArchiveShape | null {
  const defaultPrefix = `${dataPrefix}${DEFAULT_USER_HANDLE}/`;
  const defaultUnder = underPrefix(allFiles, defaultPrefix);
  if (defaultUnder.length === 0) return null;

  const dataTopDirs = topDirectories(dataUnder);
  const otherUsers = new Set<string>();
  for (const dir of dataTopDirs) {
    // SillyTavern's handles never start with either; a `.git` beside them is not a user.
    if (!DATA_SYSTEM_NAMES.has(dir) && !/^[._]/u.test(dir)) otherUsers.add(dir);
  }
  const hasOtherUsers = otherUsers.size > 0;

  const recognizedInDefault = looksLikeUserRoot(defaultUnder);
  const recognizedInOther = !recognizedInDefault && [...otherUsers].some((handle) => looksLikeUserRoot(underPrefix(allFiles, `${dataPrefix}${handle}/`)));
  if (!recognizedInDefault && !recognizedInOther) return null;

  // Extensions already present in `default-user/extensions/` win over any
  // same-named third-party extension sitting in a sibling `public/`.
  const existingExtensions = extensionNamesIn(defaultUnder);
  const siblingPublicPrefix = dataPrefix === `${wrapperPrefix}data/` ? `${wrapperPrefix}public/` : null;
  const configSource = pickConfigSource(allFiles, [wrapperPrefix, '', defaultPrefix]);

  return {
    prefix: defaultPrefix,
    recognized: true,
    place: (raw) => {
      const cleaned = cleanPath(raw);
      if (!cleaned || isOsJunk(cleaned)) return null;
      if (configSource !== null && cleaned === configSource) return basename(cleaned);
      if (cleaned.startsWith(defaultPrefix)) {
        const rel = cleaned.slice(defaultPrefix.length);
        if (!rel || isConfigName(rel)) return null;
        return rel;
      }
      if (cleaned.startsWith(dataPrefix)) {
        const rel = cleaned.slice(dataPrefix.length);
        const slash = rel.indexOf('/');
        if (slash < 1) return null;
        const first = rel.slice(0, slash);
        const rest = rel.slice(slash + 1);
        if (!rest) return null;
        if (first === ACCOUNTS_HANDLE) return hasOtherUsers ? `${OTHER_USERS_PREFIX}${ACCOUNTS_HANDLE}/${rest}` : null;
        if (otherUsers.has(first)) return `${OTHER_USERS_PREFIX}${first}/${rest}`;
        return null;
      }
      if (siblingPublicPrefix && cleaned.startsWith(siblingPublicPrefix)) {
        return mapThirdPartyExtension(cleaned.slice(siblingPublicPrefix.length), existingExtensions);
      }
      return null;
    },
  };
}

function buildLegacyPublicShape(
  allFiles: readonly string[],
  wrapperPrefix: string,
  publicPrefix: string,
  publicUnder: readonly string[],
): ArchiveShape {
  const existingExtensions = extensionNamesIn(publicUnder);
  const configSource = pickConfigSource(allFiles, [wrapperPrefix, '', publicPrefix]);
  const rootUserFiles = new Set<string>();
  for (const name of LEGACY_ROOT_USER_FILES) {
    if (allFiles.includes(`${wrapperPrefix}${name}`)) rootUserFiles.add(name);
  }

  return {
    prefix: publicPrefix,
    recognized: true,
    place: (raw) => {
      const cleaned = cleanPath(raw);
      if (!cleaned || isOsJunk(cleaned)) return null;
      if (configSource !== null && cleaned === configSource) return basename(cleaned);
      if (cleaned.startsWith(publicPrefix)) {
        const rel = cleaned.slice(publicPrefix.length);
        if (!rel || isConfigName(rel)) return null;
        if (rootUserFiles.has(rel)) return null;
        const thirdParty = mapThirdPartyExtension(rel, existingExtensions);
        if (thirdParty !== null) return thirdParty;
        if (isLegacyPublicStatic(rel)) return null;
        return rel;
      }
      if (cleaned.startsWith(wrapperPrefix)) {
        const rel = cleaned.slice(wrapperPrefix.length);
        if (rootUserFiles.has(rel)) return rel;
      }
      return null;
    },
  };
}

function buildUserRootShape(allFiles: readonly string[], wrapperPrefix: string): ArchiveShape {
  const configSource = pickConfigSource(allFiles, [wrapperPrefix, '']);
  return {
    prefix: wrapperPrefix,
    recognized: true,
    place: (raw) => {
      const cleaned = cleanPath(raw);
      if (!cleaned || isOsJunk(cleaned)) return null;
      if (configSource !== null && cleaned === configSource) return basename(cleaned);
      if (!cleaned.startsWith(wrapperPrefix)) return null;
      const rel = cleaned.slice(wrapperPrefix.length);
      if (!rel || isConfigName(rel)) return null;
      return rel;
    },
  };
}

function looksLikeUserRoot(under: readonly string[]): boolean {
  for (const name of under) {
    const slash = name.indexOf('/');
    const first = slash >= 0 ? name.slice(0, slash) : name;
    if (RECOGNIZED_DATA_NAMES.has(first)) return true;
    // Recognize STM's own `_users/<handle>/<data>` layout even if `default-user` is empty.
    if (first === '_users' && slash >= 0) {
      const rest = name.slice(slash + 1);
      const nextSlash = rest.indexOf('/');
      if (nextSlash > 0) {
        const handle = rest.slice(0, nextSlash);
        if (handle !== ACCOUNTS_HANDLE) {
          const inner = rest.slice(nextSlash + 1);
          const innerFirst = inner.split('/')[0] ?? '';
          if (RECOGNIZED_DATA_NAMES.has(innerFirst)) return true;
        }
      }
    }
  }
  return false;
}

function looksLikeLegacyPublic(publicUnder: readonly string[]): boolean {
  let hasStatic = false;
  let hasAssets = false;
  for (const name of publicUnder) {
    if (mapThirdPartyExtension(name, EMPTY_SET) !== null) return true;
    if (isLegacyPublicStatic(name)) {
      hasStatic = true;
      continue;
    }
    const first = name.split('/')[0] ?? '';
    if (first === 'assets') {
      hasAssets = true;
      continue;
    }
    if (RECOGNIZED_DATA_NAMES.has(first)) return true;
  }
  // `public/assets/` alone beside web-root files is ambiguous with a stock
  // installation; without static web files it is an asset backup.
  return hasAssets && !hasStatic;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

function isLegacyPublicStatic(relativeToPublic: string): boolean {
  const slash = relativeToPublic.indexOf('/');
  if (slash >= 0) {
    const dir = relativeToPublic.slice(0, slash);
    return LEGACY_PUBLIC_STATIC_DIRS.has(dir);
  }
  const lower = relativeToPublic.toLowerCase();
  if (LEGACY_PUBLIC_STATIC_FILES.has(lower)) return true;
  return LEGACY_PUBLIC_STATIC_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function mapThirdPartyExtension(relativeToPublic: string, existingExtensions: ReadonlySet<string>): string | null {
  if (!relativeToPublic.startsWith(THIRD_PARTY_EXTENSIONS_PREFIX)) return null;
  const rest = relativeToPublic.slice(THIRD_PARTY_EXTENSIONS_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash < 1 || slash === rest.length - 1) return null;
  const extName = rest.slice(0, slash);
  if (existingExtensions.has(extName.toLowerCase())) return null;
  return `extensions/${rest}`;
}

function extensionNamesIn(under: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const name of under) {
    if (!name.startsWith('extensions/')) continue;
    const rest = name.slice('extensions/'.length);
    const slash = rest.indexOf('/');
    if (slash > 0) names.add(rest.slice(0, slash).toLowerCase());
  }
  return names;
}

/** Pick at most one config entry from candidate prefixes, preferring earlier prefixes and `.yaml` over `.yml`. */
function pickConfigSource(allFiles: readonly string[], candidatePrefixes: readonly string[]): string | null {
  const fileSet = new Set(allFiles);
  for (const prefix of candidatePrefixes) {
    if (fileSet.has(`${prefix}config.yaml`)) return `${prefix}config.yaml`;
    if (fileSet.has(`${prefix}config.yml`)) return `${prefix}config.yml`;
  }
  return null;
}

function underPrefix(files: readonly string[], prefix: string): string[] {
  if (!prefix) return [...files];
  const result: string[] = [];
  for (const name of files) {
    if (name.startsWith(prefix)) {
      const rest = name.slice(prefix.length);
      if (rest) result.push(rest);
    }
  }
  return result;
}

function topDirectories(names: readonly string[]): Set<string> {
  const dirs = new Set<string>();
  for (const name of names) {
    const slash = name.indexOf('/');
    if (slash > 0) dirs.add(name.slice(0, slash));
  }
  return dirs;
}

function cleanPath(name: string): string {
  const normalized = normalizeSeparators(name);
  const parts = normalized.split('/');
  const cleaned: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    cleaned.push(part);
  }
  return cleaned.join('/');
}

function basename(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}
