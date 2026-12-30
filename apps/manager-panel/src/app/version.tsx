import type { VersionSelector } from '../../../../packages/contracts/src/index.js';
import { Sheet } from './kit.js';
import { useManager } from './manager.js';

/** Install a version, or move to it. Resolves once the manager has taken the work on. */
export function useInstall(): (selector: VersionSelector) => Promise<void> {
  return async () => undefined;
}

/** Choosing which SillyTavern runs. */
export function VersionSheet({ onClose }: { onClose: () => void }) {
  const { t } = useManager();
  return <Sheet t={t} title={t('version.title')} onClose={onClose}>{null}</Sheet>;
}
