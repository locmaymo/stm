import type { ConfigSettings, ConfigSettingsInput } from '../../../packages/contracts/src/index.js';
import { savedProxy } from './proxy-address.js';

const EDITABLE_KEYS = [
  'lazyLoadCharacters',
  'useDiskCache',
  'memoryCacheCapacity',
  'requestCompression',
  'extensions',
  'extensionAutoUpdate',
  'allowKeysExposure',
  'chatBackups',
  'chatBackupCount',
  'requestProxyEnabled',
  'requestProxyUrl',
] as const satisfies readonly (keyof ConfigSettingsInput)[];

/** Extract the editable subset of SillyTavern settings from a full ConfigSettings record. */
export function offeredConfigSettings(settings: ConfigSettings): ConfigSettingsInput {
  return {
    lazyLoadCharacters: settings.lazyLoadCharacters,
    useDiskCache: settings.useDiskCache,
    memoryCacheCapacity: settings.memoryCacheCapacity,
    requestCompression: settings.requestCompression,
    extensions: settings.extensions,
    extensionAutoUpdate: settings.extensionAutoUpdate,
    allowKeysExposure: settings.allowKeysExposure,
    chatBackups: settings.chatBackups,
    chatBackupCount: settings.chatBackupCount,
    requestProxyEnabled: settings.requestProxyEnabled,
    requestProxyUrl: savedProxy(settings.requestProxyUrl),
  };
}

/** Return only the settings that differ from what is currently saved, or null when nothing changed. */
export function changedSettings(next: ConfigSettingsInput, saved: ConfigSettingsInput): ConfigSettingsInput | null {
  const diff: { -readonly [K in keyof ConfigSettingsInput]?: ConfigSettingsInput[K] } = {};
  let count = 0;
  for (const key of EDITABLE_KEYS) {
    const candidate = next[key];
    if (candidate !== undefined && candidate !== saved[key]) {
      (diff as Record<string, unknown>)[key] = candidate;
      count += 1;
    }
  }
  return count > 0 ? diff : null;
}

/**
 * Why this text is not a configuration file, or null when it could be one.
 *
 * The same two checks the manager makes before it writes - it parses, and it
 * is a mapping at the top - made here first, so a typo is pointed out in the
 * editor it was made in instead of after the editor has closed. The parser is
 * fetched the first time it is needed; nobody who never opens the editor
 * downloads it.
 *
 * `detail` is the parser's own account, with the line and column, and empty
 * where it has none to give.
 */
export async function yamlProblem(raw: string): Promise<{ readonly detail: string } | null> {
  const { parseDocument, isMap } = await import('yaml');
  const document = parseDocument(raw, { prettyErrors: true });
  const [first] = document.errors;
  if (first) return { detail: first.message };
  if (!isMap(document.contents)) return { detail: '' };
  return null;
}
