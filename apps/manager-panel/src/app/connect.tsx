import { createContext, useContext, type ReactNode } from 'react';
import type { CloudConnectPurpose, CloudProvider } from '../cloud-connect.js';

export interface Connect {
  /** Send the reader to the provider's page. `backup` turns backups on when they come back. */
  readonly connect: (provider: CloudProvider, purpose?: CloudConnectPurpose) => void;
  /** Which provider is being waited on. */
  readonly waiting: CloudProvider | null;
}

const ConnectContext = createContext<Connect>({ connect: () => undefined, waiting: null });

export function useConnect(): Connect {
  return useContext(ConnectContext);
}

/** Every trip to a provider, from whichever screen started it, ends here. */
export function ConnectHost({ children }: { children: ReactNode }) {
  return <ConnectContext.Provider value={{ connect: () => undefined, waiting: null }}>{children}</ConnectContext.Provider>;
}
