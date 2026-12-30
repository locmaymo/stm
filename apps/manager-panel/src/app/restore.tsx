import { createContext, useContext, type ReactNode } from 'react';
import type { BackupManifest, OtherDevice, R2SnapshotSummary } from '../../../../packages/contracts/src/index.js';

/** Something that can take the place of the data in use. */
export type RestoreSource =
  | { readonly kind: 'snapshot'; readonly snapshot: R2SnapshotSummary }
  | { readonly kind: 'archive'; readonly archive: BackupManifest }
  | { readonly kind: 'device'; readonly device: OtherDevice };

export interface Restore {
  /** Open the sheet that compares it with what is here and puts it in place. */
  readonly open: (source: RestoreSource) => void;
  /** Ask for a ZIP and bring it in the same way. */
  readonly pickZip: () => void;
  /** Bring SillyTavern over from Termux; null where there is no Termux to read. */
  readonly pickTermux: (() => void) | null;
}

const nothing: Restore = { open: () => undefined, pickZip: () => undefined, pickTermux: null };
const RestoreContext = createContext<Restore>(nothing);

export function useRestore(): Restore {
  return useContext(RestoreContext);
}

/** Every way of putting other data in place, from whichever screen asked. */
export function RestoreHost({ children }: { children: ReactNode }) {
  return <RestoreContext.Provider value={nothing}>{children}</RestoreContext.Provider>;
}
