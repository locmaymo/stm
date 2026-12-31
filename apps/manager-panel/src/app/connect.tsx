import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CloudflareAccountRef, R2Config } from '../../../../packages/contracts/src/index.js';
import {
  resumeCloudConnects,
  startCloudConnect,
  type CloudConnectPurpose,
  type CloudProvider,
} from '../cloud-connect.js';
import { forgetSignIn, inStmApp, type CollectedResult } from '../oauth.js';
import {
  CLOUDFLARE_R2_ACTIVATE_URL,
  cleanConnectReturnUrl,
  connectErrorMessage,
  planConnectReaction,
  providerLabel,
  readConnectReturn,
} from './connect-logic.js';
import { Logo } from './brands.js';
import { Button, Options, Sheet, useTalk } from './kit.js';
import { Refusal, useManager } from './manager.js';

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

const R2_RECHECK_GAP_MS = 5000;

interface HandOverState {
  readonly provider: CloudProvider;
  readonly url: string;
}

/** Every trip to a provider, from whichever screen started it, ends here. */
export function ConnectHost({ children }: { children: ReactNode }) {
  const { t, fail, csrfToken, call, refresh } = useManager();
  const { say } = useTalk();
  const [waiting, setWaiting] = useState<CloudProvider | null>(null);
  const [handOver, setHandOver] = useState<HandOverState | null>(null);
  const [accounts, setAccounts] = useState<readonly CloudflareAccountRef[] | null>(null);
  const [activateR2, setActivateR2] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const stops = useRef<Array<() => void>>([]);
  const lastRecheck = useRef(0);

  const stopPolling = useCallback(() => {
    for (const stop of stops.current) stop();
    stops.current = [];
  }, []);

  const ensureBackupEnabled = useCallback(async (provider: CloudProvider) => {
    try {
      const payload = await call<{ config: R2Config }>('GET', '/api/v1/r2');
      if (!payload.config.enabled || payload.config.mode !== provider) {
        await call('PUT', '/api/v1/r2', { mode: provider, enabled: true });
      }
    } catch {
      // Refresh still picks up whatever the callback already persisted.
    }
  }, [call]);

  const handleResult = useCallback((
    provider: CloudProvider,
    purpose: CloudConnectPurpose,
    result: Pick<CollectedResult, 'outcome' | 'code'>,
  ) => {
    setWaiting(null);
    setHandOver(null);
    const reaction = planConnectReaction(provider, purpose, result);
    if (reaction.kind === 'connected') {
      void (async () => {
        if (reaction.enableBackup) await ensureBackupEnabled(reaction.provider);
        refresh('r2', 'health', 'snapshots');
        say(t(reaction.provider === 'google' ? 'connecting.googleConnected' : 'connecting.cloudflareConnected'));
      })();
      return;
    }
    if (reaction.kind === 'links') {
      refresh('r2');
      say(t('connecting.linksReady'));
      return;
    }
    if (reaction.kind === 'choose_account') {
      void (async () => {
        try {
          const payload = await call<{ config: R2Config }>('GET', '/api/v1/r2');
          const list = payload.config.cloudflare?.accounts ?? [];
          refresh('r2');
          if (list.length > 0) setAccounts(list);
          else say(t('connecting.failed'));
        } catch (error: unknown) {
          say(error instanceof Refusal ? error.message : t('connecting.failed'));
        }
      })();
      return;
    }
    if (reaction.kind === 'activate_r2') {
      refresh('r2');
      setActivateR2(true);
      return;
    }
    if (reaction.kind === 'canceled') {
      say(t('connecting.canceled'));
      return;
    }
    say(connectErrorMessage(t, fail, reaction.provider, reaction.code));
  }, [call, ensureBackupEnabled, fail, refresh, say, t]);

  const handleResultRef = useRef(handleResult);
  handleResultRef.current = handleResult;

  // Read any OAuth result carried on the address once and strip it while keeping the hash.
  useEffect(() => {
    const found = readConnectReturn(window.location.search);
    if (!found) return;
    window.history.replaceState(
      null,
      '',
      cleanConnectReturnUrl(window.location.pathname, window.location.search, window.location.hash),
    );
    handleResultRef.current(found.provider, found.purpose, found.returned);
  }, []);

  // Resume any in-flight handoffs started before a reload or WebView recreation.
  useEffect(() => {
    const stopResumed = resumeCloudConnects({
      match: () => true,
      onResult: (signIn, result) => {
        handleResultRef.current(signIn.provider ?? 'cloudflare', signIn.purpose ?? 'backup', result);
      },
      onLost: () => {
        setWaiting(null);
        setHandOver(null);
        say(t('connecting.expired'));
      },
    });
    return () => {
      stopResumed();
      stopPolling();
    };
  }, [say, stopPolling, t]);

  const connect = useCallback((provider: CloudProvider, purpose: CloudConnectPurpose = 'backup') => {
    setWaiting(provider);
    setHandOver(null);
    const inApp = inStmApp();
    void startCloudConnect({
      provider,
      purpose,
      setup: false,
      csrfToken,
      onResult: (result) => handleResultRef.current(provider, purpose, result),
      onLost: () => {
        setWaiting(null);
        setHandOver(null);
        say(t('connecting.expired'));
      },
      onAbandoned: () => {
        setWaiting(null);
        setHandOver(null);
        say(t('connecting.canceled'));
      },
      onHandOver: (url) => {
        setHandOver({ provider, url });
      },
      onError: (payload) => {
        setWaiting(null);
        setHandOver(null);
        say(payload ? fail.body(payload, t('connecting.failed')) : t('connecting.failed'));
      },
      ...(inApp ? {
        deps: {
          // Inside the app, keep a sheet open so the user can reopen the browser or cancel.
          assign: (url: string) => {
            setHandOver({ provider, url });
            window.location.assign(url);
          },
        },
      } : {}),
    }).then((stop) => {
      if (stop) stops.current.push(stop);
    });
  }, [csrfToken, fail, say, t]);

  const cancelHandOver = useCallback(() => {
    stopPolling();
    forgetSignIn();
    setHandOver(null);
    setWaiting(null);
    say(t('connecting.canceled'));
  }, [say, stopPolling, t]);

  const pickAccount = useCallback(async (accountId: string) => {
    if (sheetBusy) return;
    setSheetBusy(true);
    try {
      const payload = await call<{ config: R2Config }>('POST', '/api/v1/r2/cloudflare/account', { accountId });
      setAccounts(null);
      if (payload.config.cloudflare?.problem === 'r2_not_enabled') {
        refresh('r2');
        setActivateR2(true);
        return;
      }
      if (!payload.config.enabled || payload.config.mode !== 'cloudflare') {
        await call('PUT', '/api/v1/r2', { mode: 'cloudflare', enabled: true }).catch(() => undefined);
      }
      refresh('r2', 'health', 'snapshots');
      say(t('connecting.cloudflareConnected'));
    } catch (error: unknown) {
      if (error instanceof Refusal && error.code === 'cloudflare_r2_not_enabled') {
        setAccounts(null);
        refresh('r2');
        setActivateR2(true);
        return;
      }
      say(error instanceof Refusal ? error.message : t('connecting.failed'));
    } finally {
      setSheetBusy(false);
    }
  }, [call, refresh, say, sheetBusy, t]);

  const recheckR2 = useCallback(async (quiet: boolean) => {
    if (sheetBusy) return;
    setSheetBusy(true);
    try {
      const current = await call<{ config: R2Config }>('GET', '/api/v1/r2');
      const accountId = current.config.cloudflare?.account?.id;
      if (!accountId) {
        if (!quiet) say(t('connecting.failed'));
        return;
      }
      const payload = await call<{ config: R2Config }>('POST', '/api/v1/r2/cloudflare/account', { accountId });
      if (payload.config.cloudflare?.state === 'connected') {
        if (!payload.config.enabled || payload.config.mode !== 'cloudflare') {
          await call('PUT', '/api/v1/r2', { mode: 'cloudflare', enabled: true }).catch(() => undefined);
        }
        setActivateR2(false);
        refresh('r2', 'health', 'snapshots');
        say(t('connecting.cloudflareConnected'));
      } else if (!quiet) {
        say(t('connecting.r2StillOff'));
      }
    } catch (error: unknown) {
      if (!quiet) {
        if (error instanceof Refusal && error.code === 'cloudflare_r2_not_enabled') {
          say(t('connecting.r2StillOff'));
        } else {
          say(error instanceof Refusal ? error.message : t('connecting.failed'));
        }
      }
    } finally {
      setSheetBusy(false);
    }
  }, [call, refresh, say, sheetBusy, t]);

  const recheckRef = useRef(recheckR2);
  recheckRef.current = recheckR2;

  useEffect(() => {
    if (!activateR2) return undefined;
    const onReturn = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastRecheck.current < R2_RECHECK_GAP_MS) return;
      lastRecheck.current = Date.now();
      void recheckRef.current(true);
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [activateR2]);

  const value = useMemo<Connect>(() => ({ connect, waiting }), [connect, waiting]);

  return <ConnectContext.Provider value={value}>
    {children}
    {handOver ? <Sheet t={t} title={t('connecting.title')} onClose={cancelHandOver}>
      <p className="mu">{t('connecting.browserBody', { place: providerLabel(handOver.provider, t) })}</p>
      <a
        href={handOver.url}
        target="_blank"
        rel="noopener noreferrer"
        className="btn btn-big btn-full sign-in"
        style={{ textDecoration: 'none', color: 'var(--foreground)' }}
      >
        <Logo id={handOver.provider === 'google' ? 'drive' : 'cloudflare'} size={handOver.provider === 'cloudflare' ? 28 : 22} />
        {t('connecting.openPlace', { place: providerLabel(handOver.provider, t) })}
      </a>
      <Button full onClick={cancelHandOver}>{t('connecting.cancel')}</Button>
    </Sheet> : null}
    {accounts ? <Sheet t={t} title={t('connecting.chooseAccount')} onClose={() => { if (!sheetBusy) setAccounts(null); }}>
      <Options
        items={accounts.map((account) => ({
          id: account.id,
          label: account.name,
          disabled: sheetBusy,
          onPick: () => { void pickAccount(account.id); },
        }))}
      />
    </Sheet> : null}
    {activateR2 ? <Sheet t={t} title={t('connecting.r2ActivateTitle')} onClose={() => { if (!sheetBusy) setActivateR2(false); }}>
      <p className="mu">{t('connecting.r2ActivateBody')}</p>
      <a
        href={CLOUDFLARE_R2_ACTIVATE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="btn btn-big btn-full sign-in"
        style={{ textDecoration: 'none', color: 'var(--foreground)' }}
      >
        <Logo id="cloudflare" size={28} />
        {t('connecting.r2ActivateOpen')}
      </a>
      <Button full disabled={sheetBusy} onClick={() => { lastRecheck.current = Date.now(); void recheckR2(false); }}>
        {t('connecting.recheck')}
      </Button>
    </Sheet> : null}
  </ConnectContext.Provider>;
}
