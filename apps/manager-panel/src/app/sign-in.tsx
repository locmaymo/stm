/**
 * In front of the console: the password, setting the first one, what to do when
 * a reset or the app is needed, or the console's own link when framed.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { OwnLinkState } from '../../../../packages/contracts/src/index.js';
import type { EntryScreen } from '../auth-entry.js';
import { authErrorKey } from '../auth-error.js';
import { mustLeaveFrame, ownLinkView, type OwnLinkView } from '../hosting.js';
import { failures, type Fail, type MessageKey, type Translate } from '../i18n.js';
import { framed } from '../oauth.js';
import type { Preferences } from '../preferences.js';
import { setSessionToken } from '../session.js';
import { Logo } from './brands.js';
import { Bar, Button, copyText, Field, Notice } from './kit.js';
import { LegalSheet } from './legal-sheet.js';
import { isValidPasswordLength, MAX_MANAGER_PASSWORD, MIN_MANAGER_PASSWORD, PasswordField } from './password.js';

const SIGNIN_ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  invalid_credentials: 'signin.authError',
  invalid_password: 'signin.passwordRejected',
  notice_acceptance_required: 'signin.termsRequired',
  already_configured: 'signin.alreadyConfigured',
  setup_required: 'signin.setupNeeded',
  rate_limited: 'signin.rateLimited',
  invalid_code: 'signin.codeWrong',
};

/** Endpoint and JSON body for signing in or setting the first manager password. */
export function buildAuthRequest(mode: 'login' | 'setup', password: string): {
  readonly path: string;
  readonly body: Record<string, unknown>;
} {
  if (mode === 'setup') {
    return {
      path: '/api/v1/setup/password',
      body: { password, confirmPassword: password, termsAccepted: true, telemetryAccepted: true },
    };
  }
  return { path: '/api/v1/auth/login', body: { password } };
}

/** Turn a sign-in or first-password refusal (including 429) into a sentence. */
export function resolveAuthError(status: number, payload: unknown, t: Translate, fail: Fail): string {
  const code = typeof payload === 'object' && payload !== null && 'error' in payload
    ? (payload as { error?: { code?: unknown } }).error?.code
    : undefined;
  if (status === 429 || code === 'rate_limited') return t('signin.rateLimited');
  if (typeof code === 'string' && code in SIGNIN_ERROR_KEYS) return t(SIGNIN_ERROR_KEYS[code]!);
  const legacy = authErrorKey(code);
  if (legacy) return t(legacy);
  return fail.body(payload, t('signin.authError'));
}

/** Split a terms sentence around `{terms}` so the document name is a button. */
export function splitTermsLine(template: string): { readonly before: string; readonly after: string } {
  const token = '{terms}';
  const at = template.indexOf(token);
  if (at < 0) return { before: template, after: '' };
  return { before: template.slice(0, at), after: template.slice(at + token.length) };
}

/** A forgotten password: a code goes to the host's log, and comes back here with the new password. */
function RecoverForm({ t, fail, onSignedIn, onBack }: { t: Translate; fail: Fail; onSignedIn: (csrfToken: string) => void; onBack?: () => void }) {
  const [asked, setAsked] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (method: 'POST' | 'PUT', body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/auth/recovery', {
        method,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => null) as { session?: { csrfToken?: string }; token?: string } | null;
      if (!response.ok) setError(resolveAuthError(response.status, payload, t, fail));
      else if (method === 'POST') setAsked(true);
      else if (payload?.session?.csrfToken) {
        if (payload.token) setSessionToken(payload.token);
        onSignedIn(payload.session.csrfToken);
      }
    } catch {
      setError(t('kit.offline'));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!asked) void send('POST', {});
    else if (!isValidPasswordLength(password)) setError(t('signin.passwordRejected'));
    else void send('PUT', { code, password });
  };

  return <form className="stack" onSubmit={submit}>
    <p className="mu">{t(asked ? 'signin.codeSent' : 'signin.codeHow')}</p>
    {asked ? <>
      <Field label={t('signin.code')} value={code} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={20} autoFocus required disabled={busy}
        onChange={(event) => { setCode(event.target.value); setError(null); }} />
      <PasswordField label={t('signin.newPassword')} revealLabel={t('signin.reveal')} hideLabel={t('signin.hide')} autoComplete="new-password"
        minLength={MIN_MANAGER_PASSWORD} maxLength={MAX_MANAGER_PASSWORD} value={password} required disabled={busy}
        onChange={(event) => { setPassword(event.target.value); setError(null); }} />
    </> : null}
    {error ? <p className="well well-bad tone-bad" role="alert">{error}</p> : null}
    <Button type="submit" tone="go" size="big" full disabled={busy || (asked && (code.trim() === '' || password === ''))}>{t(asked ? 'signin.savePassword' : 'signin.getCode')}</Button>
    {asked ? <Button tone="text" full disabled={busy} onClick={() => { void send('POST', {}); }}>{t('signin.codeAgain')}</Button> : null}
    {onBack ? <Button tone="text" full onClick={onBack}>{t('kit.back')}</Button> : null}
  </form>;
}

export function SignInScreen({
  t,
  mode,
  signedOut,
  preferences,
  onPreferencesChange,
  onSignedIn,
}: {
  t: Translate;
  mode: EntryScreen;
  signedOut: boolean;
  preferences: Preferences;
  onPreferencesChange: (update: Partial<Preferences>) => void;
  onSignedIn: (csrfToken: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  const [legalOpen, setLegalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(() => mustLeaveFrame({ hostname: window.location.hostname, framed: framed() }));

  useEffect(() => {
    setError(null);
    setForgot(false);
  }, [mode]);

  const setup = mode === 'setup';
  const showOwnLink = leaving && (mode === 'setup' || mode === 'login');
  const fail = failures(preferences.locale);
  const termsParts = splitTermsLine(t('signin.termsLine'));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || (mode !== 'login' && mode !== 'setup')) return;
    setError(null);
    if (setup && !isValidPasswordLength(password)) {
      setError(t('signin.passwordRejected'));
      return;
    }
    setBusy(true);
    try {
      const request = buildAuthRequest(mode, password);
      // Direct `fetch`, not `apiFetch`: an unauthenticated failure must not trip session-expired.
      const response = await fetch(request.path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request.body),
      });
      const payload = await response.json().catch(() => null) as {
        session?: { csrfToken?: string };
        token?: string;
        error?: { code?: string; message?: string };
      } | null;
      if (!response.ok || !payload?.session?.csrfToken) {
        setError(resolveAuthError(response.status, payload, t, fail));
        return;
      }
      if (payload.token) setSessionToken(payload.token);
      onSignedIn(payload.session.csrfToken);
    } catch {
      setError(t('kit.offline'));
    } finally {
      setBusy(false);
    }
  };

  const recovering = mode === 'needsReset' || (mode === 'login' && forgot);
  const title = showOwnLink
    ? t('signin.ownLinkTitle')
    : recovering
      ? t('signin.resetTitle')
      : setup
        ? t('signin.setupTitle')
        : t('signin.title');

  return <div className="stm">
    <div className="signin-shell">
      <header className="w-top">
        <span className="w-brand">
          <Logo id="stm" size={34} />
          <span>STM</span>
        </span>
        <div className="w-lang" role="radiogroup" aria-label={t('signin.switchLanguage')}>
          <button
            type="button"
            role="radio"
            aria-checked={preferences.locale === 'vi'}
            onClick={() => onPreferencesChange({ locale: 'vi' })}
          >
            Tiếng Việt
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={preferences.locale === 'en'}
            onClick={() => onPreferencesChange({ locale: 'en' })}
          >
            English
          </button>
        </div>
      </header>

      <div className="signin-wrap">
        <div className="card signin-card">
          <h1 className="signin-title">{title}</h1>

          {showOwnLink ? (
            <OwnLinkStage t={t} setup={setup} onStay={() => setLeaving(false)} />
          ) : mode === 'app' ? (
            <p className="mu">{t('signin.appOnly')}</p>
          ) : recovering ? (
            <RecoverForm t={t} fail={fail} onSignedIn={onSignedIn} {...(mode === 'login' ? { onBack: () => setForgot(false) } : {})} />
          ) : (
            <form className="stack" onSubmit={(event) => { void submit(event); }}>
              {signedOut ? <Notice title={t('signin.expired')} /> : null}
              <PasswordField
                label={t('signin.password')}
                revealLabel={t('signin.reveal')}
                hideLabel={t('signin.hide')}
                autoComplete={setup ? 'new-password' : 'current-password'}
                minLength={setup ? MIN_MANAGER_PASSWORD : 1}
                maxLength={MAX_MANAGER_PASSWORD}
                value={password}
                disabled={busy}
                autoFocus
                onChange={(event) => { setPassword(event.target.value); setError(null); }}
                required
              />
              {error ? <p className="well well-bad tone-bad" role="alert">{error}</p> : null}
              <Button type="submit" tone="go" size="big" full disabled={busy || password.length === 0}>
                {setup ? t('signin.continue') : t('signin.enter')}
              </Button>
              {setup ? (
                <p className="w-terms">
                  {termsParts.before}
                  <button type="button" className="link-inline" aria-haspopup="dialog" onClick={() => setLegalOpen(true)}>
                    {t('signin.terms')}
                  </button>
                  {termsParts.after}
                </p>
              ) : (
                <Button tone="text" full onClick={() => { setError(null); setForgot(true); }}>{t('signin.forgot')}</Button>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
    {legalOpen ? <LegalSheet t={t} locale={preferences.locale} onClose={() => setLegalOpen(false)} /> : null}
  </div>;
}

/** When opened inside another site's frame, ask the manager for its own link. */
function OwnLinkStage({ t, setup, onStay }: { t: Translate; setup: boolean; onStay: () => void }) {
  const [view, setView] = useState<OwnLinkView>({ kind: 'opening' });
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);
  const addressRef = useRef<HTMLSpanElement | null>(null);
  const stayRef = useRef(onStay);
  stayRef.current = onStay;

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const ask = async (method: 'GET' | 'POST'): Promise<void> => {
      let next: OwnLinkView | null = null;
      try {
        const response = await fetch('/api/v1/setup/own-link', { method, credentials: 'same-origin' });
        if (response.ok) next = ownLinkView(await response.json() as OwnLinkState);
        else if (method === 'POST') next = { kind: 'failed', error: null };
      } catch {
        if (method === 'POST') next = { kind: 'failed', error: null };
      }
      if (cancelled) return;
      if (next?.kind === 'stay') { stayRef.current(); return; }
      if (next) setView(next);
      if (!next || next.kind === 'opening') {
        timer = window.setTimeout(() => { void ask('GET'); }, 1500);
      }
    };
    setView({ kind: 'opening' });
    void ask('POST');
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [attempt]);

  const copyAddress = async (address: string) => {
    if (await copyText(address)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      return;
    }
    const node = addressRef.current;
    if (!node) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  return <div className="stack">
    <p className="sm mu">{t('signin.ownLinkBody')}</p>
    {view.kind === 'failed' ? (
      <>
        <p className="well well-bad tone-bad" role="alert">{view.error ?? t('signin.ownLinkFailed')}</p>
        <div className="w-actions">
          <Button tone="go" size="big" full onClick={() => setAttempt((count) => count + 1)}>{t('signin.ownLinkRetry')}</Button>
          <Button tone="text" full onClick={onStay}>{t('signin.ownLinkStay')}</Button>
        </div>
      </>
    ) : view.kind === 'link' ? (
      <>
        <p className="well"><span ref={addressRef}>{view.address}</span></p>
        <div className="w-actions">
          <a className="btn btn-go btn-big btn-full signin-link" href={view.address} target="_blank" rel="noopener noreferrer">
            {t('signin.ownLinkOpen')}
          </a>
          <Button full onClick={() => { void copyAddress(view.address); }}>
            {copied ? t('kit.copied') : t('kit.copy')}
          </Button>
        </div>
        <p className="sm mu">{setup ? t('signin.ownLinkNextSetup') : t('signin.ownLinkNextLogin')}</p>
      </>
    ) : (
      <div className="stack-s" role="status">
        <p className="sm mu">{t('signin.ownLinkOpening')}</p>
        <Bar percent={null} />
      </div>
    )}
  </div>;
}
