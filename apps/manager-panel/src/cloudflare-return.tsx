import { useEffect } from 'react';
import { PHONE_APP_RETURN, returnWindowMode, type CloudflareOutcome } from './oauth.js';
import { translator } from './i18n.js';
import type { LocaleCode } from './preferences.js';
import { Logo } from './app/brands.js';
import './app/app.css';

/**
 * The window a Cloudflare or Google connect came back to, getting out of the way.
 *
 * Rendered instead of the console, never beside it: the reader is looking at
 * the console in the frame or app that sent them here, and a second one
 * opening in this window is the whole problem this exists to avoid.
 *
 * In the Android app's external browser, `intent:` brings the app back to the
 * front. In the Windows desktop app's external browser, no console is opened
 * here: it simply tells the user to return to STM. In a framed browser pop-up,
 * it tries to close itself and falls back to loading the console only if the
 * window was not script-opened.
 */

/** Long enough for a window that is going to close to have done it. */
const CLOSE_GRACE_MS = 1200;

export function CloudflareReturn({ outcome, locale, app = false }: { outcome: CloudflareOutcome; locale: LocaleCode; app?: boolean }) {
  const t = translator(locale);
  const mode = returnWindowMode(app);
  useEffect(() => {
    if (mode === 'androidApp') {
      window.location.href = PHONE_APP_RETURN;
      return undefined;
    }
    if (mode === 'desktopApp') {
      return undefined;
    }
    window.close();
    const settled = window.setTimeout(
      () => window.location.replace(`${window.location.pathname}${window.location.hash}`),
      CLOSE_GRACE_MS,
    );
    return () => window.clearTimeout(settled);
  }, [mode]);
  const line = outcome === 'error'
    ? t('setup.cloudSignInFailed')
    : t(mode === 'androidApp' ? 'setup.cloudReturningApp' : mode === 'desktopApp' ? 'setup.cloudDoneDesktopApp' : 'setup.cloudReturning');
  return <div className="stm"><div className="stage" role="status">
    <div className="card card-pad stage-box center" style={{ alignItems: 'center' }}>
      <Logo id="stm" size={56} />
      <p className={outcome === 'error' ? 'tone-bad' : 'mu'}>{line}</p>
      {mode === 'popup' ? <p className="sm mu">{t('setup.cloudReturningClose')}</p> : null}
      {mode === 'androidApp' ? <a className="btn btn-go btn-big btn-full signin-link" href={PHONE_APP_RETURN}>{t('setup.cloudReturnToApp')}</a> : null}
    </div>
  </div></div>;
}
