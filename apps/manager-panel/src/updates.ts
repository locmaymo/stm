import type { ManagerRelease } from '../../../packages/contracts/src/index.js';
/** The same, for the manager's own releases, which are a different question. */
const MANAGER_SEEN_KEY = 'stm-manager-update-seen';
const TAVERN_SEEN_KEY = 'stm-update-seen';

type UpdateStorage = Pick<Storage, 'getItem' | 'setItem'>;

export { availableUpdate, type AvailableUpdate } from '../../../packages/contracts/src/index.js';
/**
 * Whether to show what the server found out about the manager's own version.
 *
 * The same rule as above and for the same reason, remembered under a key of
 * its own: the two are different programs on different release cycles, and
 * putting SillyTavern's newest version off should not also silence the notice
 * that the console itself has been replaced.
 *
 * The server has already decided whether there is anything to say - it reports
 * a release only when it is newer than the one running - so all that is left
 * here is whether this reader has already been told about this one.
 */
export function shouldShowManagerRelease(release: ManagerRelease | null, dismissed: string | null): boolean {
  if (!release) return false;
  return release.version !== dismissed;
}

export function readDismissedManagerRelease(storage?: UpdateStorage): string | null {
  try {
    return storage?.getItem(MANAGER_SEEN_KEY) ?? null;
  } catch {
    return null;
  }
}

export function saveDismissedManagerRelease(version: string, storage?: UpdateStorage): void {
  try {
    storage?.setItem(MANAGER_SEEN_KEY, version);
  } catch {
    // As above: the notice comes back, which is the harmless way to fail.
  }
}

/** The SillyTavern version the reader has put off, and only that one. */
export function readDismissedTavern(storage?: UpdateStorage): string | null {
  try { return storage?.getItem(TAVERN_SEEN_KEY) ?? null; } catch { return null; }
}

export function saveDismissedTavern(version: string, storage?: UpdateStorage): void {
  try { storage?.setItem(TAVERN_SEEN_KEY, version); } catch { /* It is offered again, which is the harmless way to fail. */ }
}
