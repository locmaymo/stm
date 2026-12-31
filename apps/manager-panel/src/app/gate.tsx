/**
 * The screen in front of the console, and the one place that owns the session,
 * the language and the theme.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetupStatus } from '../../../../packages/contracts/src/index.js';
import { appToken, chooseEntryScreen, createAppReauth, exchangeAppToken, takeAppTokenFromLocation, type EntryScreen } from '../auth-entry.js';
import { translator } from '../i18n.js';
import { browserEnvironment, browserStorage, isDark, readPreferences, savePreferences, type Preferences } from '../preferences.js';
import { apiFetch, onSessionActive, onSessionExpired, resetSessionWatch, sessionToken, setSessionToken } from '../session.js';
import { ConnectHost } from './connect.js';
import { TalkHost } from './kit.js';
import { ManagerHost } from './manager.js';
import { RestoreHost } from './restore.js';
import { Shell } from './shell.js';
import { SignInScreen } from './sign-in.js';
import './app.css';
import './look.css';
import './tavern.css';
import './data.css';
import './settings.css';
import './extras.css';
import './welcome.css';
import './connect.css';
import './motion.css';

type AuthMode = 'checking' | EntryScreen | 'ready';

export function Gate() {
  const [mode, setMode] = useState<AuthMode>('checking');
  const [fromApp, setFromApp] = useState(false);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [preferences, setPreferences] = useState(() => readPreferences(browserStorage(), browserEnvironment()));
  const t = translator(preferences.locale);
  const changePreferences = useCallback((update: Partial<Preferences>) => setPreferences((current) => ({ ...current, ...update })), []);
  const reauth = useRef(createAppReauth());
  const lastStatus = useRef<Pick<SetupStatus, 'setupRequired' | 'app' | 'needsReset'>>({ setupRequired: false });

  useEffect(() => {
    const paint = (): void => {
      const dark = isDark(preferences.theme, browserEnvironment());
      document.documentElement.classList.toggle('dark', dark);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    paint();
    document.documentElement.lang = preferences.locale;
    savePreferences(preferences, browserStorage());
    if (preferences.theme !== 'auto') return undefined;
    const device = window.matchMedia('(prefers-color-scheme: light)');
    device.addEventListener('change', paint);
    return () => device.removeEventListener('change', paint);
  }, [preferences]);

  const readSetupStatus = async (): Promise<Pick<SetupStatus, 'setupRequired' | 'app' | 'needsReset'>> => {
    try {
      const response = await fetch('/api/v1/setup/status', { credentials: 'same-origin' });
      if (response.ok) {
        const status = await response.json() as SetupStatus;
        lastStatus.current = status;
        return status;
      }
    } catch {
      // Fall back to the last known status.
    }
    return lastStatus.current;
  };

  useEffect(() => {
    if (mode !== 'ready') return undefined;
    return onSessionActive(() => { reauth.current.markHealthy(); });
  }, [mode]);

  // When the session ends, an app session tries exchanging its held token once
  // before showing the login screen.
  useEffect(() => onSessionExpired(() => {
    void (async () => {
      const recovered = await reauth.current.tryRecover();
      if (recovered) {
        if (recovered.token) setSessionToken(recovered.token);
        resetSessionWatch();
        setFromApp(true);
        setCsrfToken(recovered.csrfToken);
        setSignedOut(false);
        return;
      }
      const status = await readSetupStatus();
      setCsrfToken(null);
      setSignedOut(true);
      setMode(chooseEntryScreen(status));
    })();
  }), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Take `#app=<token>` off the address bar immediately and try `/auth/app`
      // before drawing any login screen.
      const hashToken = takeAppTokenFromLocation(window.location, window.history);
      if (hashToken) {
        const opened = await exchangeAppToken(hashToken);
        if (cancelled) return;
        if (opened) {
          if (opened.token) setSessionToken(opened.token);
          resetSessionWatch();
          reauth.current.markHealthy();
          setFromApp(true);
          setCsrfToken(opened.csrfToken);
          setMode('ready');
          return;
        }
      }

      const status = await readSetupStatus();
      if (cancelled) return;

      // The session probe goes straight to `fetch` so an unauthenticated visit
      // does not trip the session-expired notice.
      const held = sessionToken();
      try {
        const response = await fetch('/api/v1/auth/session', {
          credentials: 'same-origin',
          ...(held ? { headers: { authorization: `Bearer ${held}` } } : {}),
        });
        if (response.ok) {
          const payload = await response.json() as {
            session: { csrfToken: string; fromApp?: boolean };
            token?: string;
            managerPassword?: boolean;
            fromApp?: boolean;
          };
          if (payload.token) setSessionToken(payload.token);
          if (!cancelled) {
            reauth.current.markHealthy();
            setFromApp(payload.fromApp === true || payload.session.fromApp === true);
            setCsrfToken(payload.session.csrfToken);
            setMode('ready');
          }
          return;
        }
      } catch {
        // Fall through to app-token retry or entry screen.
      }

      setSessionToken(null);
      if (!hashToken && appToken()) {
        const recovered = await reauth.current.tryRecover();
        if (cancelled) return;
        if (recovered) {
          if (recovered.token) setSessionToken(recovered.token);
          resetSessionWatch();
          setFromApp(true);
          setCsrfToken(recovered.csrfToken);
          setMode('ready');
          return;
        }
      }
      if (!cancelled) setMode(chooseEntryScreen(status));
    })();
    return () => { cancelled = true; };
  }, []);

  /**
   * Leave, deliberately.
   *
   * Without this the only way out was to wait for the session to expire, and
   * the notice that follows an expiry - "you were signed out, sign in again" -
   * is the wrong thing to say to somebody who just pressed Sign out.
   */
  const signOut = async () => {
    await apiFetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin', headers: csrfToken ? { 'x-csrf-token': csrfToken } : {} }).catch(() => undefined);
    setSessionToken(null);
    resetSessionWatch();
    setSignedOut(false);
    setCsrfToken(null);
    setFromApp(false);
    const status = await readSetupStatus();
    setMode(chooseEntryScreen(status));
  };

  const signedIn = (token: string) => {
    // Arm the watch again: the session that expired is not the session now held.
    resetSessionWatch();
    reauth.current.markHealthy();
    setSignedOut(false);
    setFromApp(false);
    setCsrfToken(token);
    setMode('ready');
  };

  // Nothing is drawn until the session check answers; a sign-in form that
  // flashes up on every reload is worse than an empty moment.
  if (mode === 'checking' || (mode === 'ready' && !csrfToken)) return <div className="stm" role="status" aria-busy="true" />;
  if (mode !== 'ready') return <SignInScreen t={t} mode={mode} signedOut={signedOut} preferences={preferences} onPreferencesChange={changePreferences} onSignedIn={signedIn} />;
  // One frame around everything, so the sheets the hosts draw are dressed too.
  return <div className="stm"><TalkHost t={t}>
    <ManagerHost csrfToken={csrfToken!} fromApp={fromApp} preferences={preferences} changePreferences={changePreferences} signOut={() => { void signOut(); }}>
      <ConnectHost><RestoreHost><Shell /></RestoreHost></ConnectHost>
    </ManagerHost>
  </TalkHost></div>;
}
