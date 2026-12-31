/**
 * Modal sheets launched from Settings and Tune: Proxy, config.yaml, About, and
 * data-wipe confirmations.
 */
import { useEffect, useRef, useState } from 'react';
import type { ConfigDocument, ProcessState } from '../../../../packages/contracts/src/index.js';
import { LEGAL_META, legalBundle, type LegalDocumentId } from '../../../../packages/legal/src/index.js';
import { yamlProblem } from '../config-settings.js';
import { maskProxy, PROXY_SCHEMES, proxySchemeOf, readProxy, savedProxy, type ProxyScheme } from '../proxy-address.js';
import { Bar, Button, Field, Sheet, useTalk } from './kit.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';
import { Choice, Line } from './parts.js';
import { isResetConfirmationReady, proxyProblemKey } from './settings-model.js';

const YAML_CHECK_DELAY_MS = 200;
const RESET_HOLD_MS = 1500;

export interface ConfigSaveResponse {
  readonly config?: ConfigDocument;
  readonly process?: ProcessState;
}

/** Single-field sheet that parses any pasted proxy format and enables it. */
export function ProxySheet({
  initialUrl,
  onClose,
  onSaved,
}: {
  initialUrl: string;
  onClose: () => void;
  onSaved?: (payload: ConfigSaveResponse) => void;
}) {
  const { t, call, refresh } = useManager();
  const { say } = useTalk();
  const cleanInitial = savedProxy(initialUrl);
  const [scheme, setScheme] = useState<ProxyScheme>(() => proxySchemeOf(cleanInitial) ?? PROXY_SCHEMES[0]);
  const [draft, setDraft] = useState(cleanInitial);
  const [error, setError] = useState<string | null>(null);
  const [busy, act] = useAct();

  const trimmed = draft.trim();
  const preview = trimmed !== '' ? readProxy(trimmed, scheme) : null;

  const save = () => {
    if (!trimmed) {
      setError(t(proxyProblemKey('host')));
      return;
    }
    const parsed = readProxy(trimmed, scheme);
    if (!parsed.ok) {
      setError(t(proxyProblemKey(parsed.problem)));
      return;
    }
    setError(null);
    act(async () => {
      const payload = await call<ConfigSaveResponse>('PUT', '/api/v1/config', {
        settings: { requestProxyUrl: parsed.url, requestProxyEnabled: true },
      });
      refresh('config');
      say(t('settingsview.proxyOn'));
      onSaved?.(payload);
      onClose();
    });
  };

  return <Sheet t={t} title={t('settingsview.proxy')} onClose={onClose}>
    <form className="stack" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <Choice<ProxyScheme>
        small
        label={t('settingsview.proxyScheme')}
        value={scheme}
        disabled={busy}
        options={PROXY_SCHEMES.map((id) => ({ id, label: id.toUpperCase() }))}
        onPick={(next) => { setScheme(next); setError(null); }}
      />
      <Field
        label={t('settingsview.proxyAddress')}
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder={t('settingsview.proxyPlaceholder')}
        value={draft}
        error={error}
        disabled={busy}
        onChange={(event) => { setDraft(event.target.value); setError(null); }}
      />
      {preview?.ok && preview.url !== trimmed
        ? <p className="sm mu">{t('settingsview.proxyWillUse', { url: maskProxy(preview.url) })}</p>
        : null}
      <Button type="submit" full tone="go" disabled={busy}>{t('settingsview.saveAndEnable')}</Button>
    </form>
  </Sheet>;
}

/** Wide sheet for direct config.yaml editing with live YAML validation. */
export function YamlSheet({
  fileName,
  initial,
  onClose,
  onSaved,
}: {
  fileName: string;
  initial: string;
  onClose: () => void;
  onSaved?: (payload: ConfigSaveResponse) => void;
}) {
  const { t, call, refresh } = useManager();
  const { say, ask } = useTalk();
  const [draft, setDraft] = useState(initial);
  const [syntaxError, setSyntaxError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, act] = useAct();
  const checkSeq = useRef(0);
  const dirty = draft !== initial;

  useEffect(() => {
    const seq = ++checkSeq.current;
    setChecking(true);
    const timer = window.setTimeout(() => {
      void yamlProblem(draft).then(
        (problem) => {
          if (checkSeq.current !== seq) return;
          setSyntaxError(problem ? (problem.detail ? `${t('settingsview.yamlInvalid')}\n${problem.detail}` : t('settingsview.yamlInvalid')) : null);
          setChecking(false);
        },
        () => {
          // If the YAML parser chunk failed to load, let the server validate on save.
          if (checkSeq.current !== seq) return;
          setSyntaxError(null);
          setChecking(false);
        },
      );
    }, YAML_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [draft, t]);

  const requestClose = () => {
    if (busy) return;
    // Ignore Escape/backdrop events meant for a confirm sheet stacked above this one.
    if (document.querySelectorAll('.overlay').length > 1) return;
    if (!dirty) { onClose(); return; }
    ask({
      title: t('settingsview.yamlDiscardTitle'),
      text: <p>{t('settingsview.yamlDiscardBody')}</p>,
      act: t('settingsview.yamlDiscardAct'),
      tone: 'bad',
      onYes: onClose,
    });
  };

  const save = () => {
    act(async () => {
      let problem: { readonly detail: string } | null = null;
      try { problem = await yamlProblem(draft); } catch { problem = null; }
      if (problem) {
        setSyntaxError(problem.detail ? `${t('settingsview.yamlInvalid')}\n${problem.detail}` : t('settingsview.yamlInvalid'));
        return;
      }
      const payload = await call<ConfigSaveResponse>('PUT', '/api/v1/config', { rawYaml: draft });
      refresh('config');
      say(t('settingsview.yamlSaved'));
      onSaved?.(payload);
      onClose();
    });
  };

  return <Sheet t={t} title={fileName} wide onClose={requestClose}>
    <textarea
      className="code"
      value={draft}
      disabled={busy}
      spellCheck={false}
      aria-label={fileName}
      onChange={(event) => setDraft(event.target.value)}
    />
    {syntaxError ? <p className="sm tone-bad" role="alert" style={{ whiteSpace: 'pre-wrap' }}>{syntaxError}</p> : null}
    <Button full tone="go" disabled={busy || checking || syntaxError !== null || !dirty} onClick={save}>{t('settingsview.save')}</Button>
  </Sheet>;
}

/** Version, author, repository, and quick legal overview opening the full LegalSheet. */
export function AboutSheet({
  onClose,
  onOpenLegal,
}: {
  onClose: () => void;
  onOpenLegal: (docId: LegalDocumentId) => void;
}) {
  const { t, preferences } = useManager();
  const update = useResource('update');
  const version = update?.version ?? __STM_VERSION__;
  const bundle = legalBundle(preferences.locale);
  const [tab, setTab] = useState<LegalDocumentId>('terms');
  const current = bundle.documents.find((entry) => entry.id === tab) ?? bundle.documents[0];

  return <Sheet t={t} title={t('settingsview.aboutTitle')} onClose={onClose}>
    <div className="card rows">
      <Line icon="stm" title={t('settingsview.stmVersion')} value={version} />
      <Line title={t('settingsview.author')} value="STVN" />
      <Line
        icon="github"
        title={t('settingsview.sourceCode')}
        end={<a className="sm" href={LEGAL_META.repository} target="_blank" rel="noopener noreferrer">locmaymo/stm</a>}
      />
      <Line title={t('settingsview.license')} value="AGPL-3.0" />
      <Line
        title={t('settingsview.site')}
        end={<a className="sm" href={LEGAL_META.site} target="_blank" rel="noopener noreferrer">stm.locmaymo.top</a>}
      />
      <Line
        title={t('settingsview.issues')}
        end={<a className="sm" href={LEGAL_META.issues} target="_blank" rel="noopener noreferrer">GitHub</a>}
      />
    </div>
    <div className="set-choice-fit">
      <Choice<LegalDocumentId>
        small
        label={t('settingsview.legalChoice')}
        value={tab}
        options={bundle.documents.map((doc) => ({ id: doc.id, label: doc.short }))}
        onPick={setTab}
      />
    </div>
    {current ? <div className="well set-legal-box">
      <p>{current.summary}</p>
      <Button size="small" onClick={() => onOpenLegal(current.id)}>{t('settingsview.readFullLegal')}</Button>
    </div> : null}
  </Sheet>;
}

/** Password confirmation before wiping all local STM data. */
export function ResetPasswordSheet({ onClose }: { onClose: () => void }) {
  const { t, call } = useManager();
  const { say } = useTalk();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const payload = await call<{ failures?: ReadonlyArray<{ path: string }> }>('POST', '/api/v1/reset', { password });
      const failed = payload.failures?.length ?? 0;
      say(failed > 0 ? t('settingsview.resetPartial', { count: failed }) : t('settingsview.resetDone'));
      window.setTimeout(() => { window.location.reload(); }, failed > 0 ? 3500 : 1200);
    } catch (caught: unknown) {
      setError(caught instanceof Refusal ? caught.message : t('kit.failed'));
      setBusy(false);
    }
  };

  return <Sheet t={t} title={t('settingsview.resetConfirmTitle')} onClose={() => { if (!busy) onClose(); }}>
    <p className="tone-bad"><b>{t('settingsview.resetConfirmWarn')}</b></p>
    <p className="sm mu">{t('settingsview.resetConfirmCloud')}</p>
    <p className="mu">{t('settingsview.resetPasswordHint')}</p>
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Field
        label={t('settingsview.resetPasswordLabel')}
        type="password"
        autoComplete="current-password"
        value={password}
        error={error}
        disabled={busy}
        onChange={(event) => { setPassword(event.target.value); setError(null); }}
      />
      <Button type="submit" full tone="bad" disabled={busy || password.length === 0}>{t('settingsview.resetAct')}</Button>
    </form>
  </Sheet>;
}

/** Type-or-hold second confirmation step when no STM password is configured. */
export function ResetConfirmSheet({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useManager();
  const [typed, setTyped] = useState('');
  const [holdPercent, setHoldPercent] = useState(0);
  const holdTimer = useRef<number | null>(null);
  const holdStart = useRef<number>(0);

  const stopHold = (): void => {
    if (holdTimer.current !== null) {
      window.clearInterval(holdTimer.current);
      holdTimer.current = null;
    }
    setHoldPercent(0);
  };

  useEffect(() => () => {
    if (holdTimer.current !== null) window.clearInterval(holdTimer.current);
  }, []);

  const startHold = (): void => {
    stopHold();
    holdStart.current = Date.now();
    holdTimer.current = window.setInterval(() => {
      const elapsed = Date.now() - holdStart.current;
      const pct = Math.min(100, Math.round((elapsed / RESET_HOLD_MS) * 100));
      setHoldPercent(pct);
      if (pct >= 100) {
        stopHold();
        onConfirm();
      }
    }, 40);
  };

  const ready = isResetConfirmationReady(typed);

  return <Sheet t={t} title={t('settingsview.resetConfirmTitle')} onClose={onClose}>
    <p className="tone-bad"><b>{t('settingsview.resetConfirmWarn')}</b></p>
    <p className="sm mu">{t('settingsview.resetConfirmCloud')}</p>
    <Field
      label={t('settingsview.resetTypeLabel')}
      placeholder={t('settingsview.resetTypePlaceholder')}
      autoComplete="off"
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
    />
    <Button tone="bad" full disabled={!ready} onClick={onConfirm}>{t('settingsview.resetAct')}</Button>
    <span className="sm mu center">{t('settingsview.resetOr')}</span>
    <div className="set-hold-wrap">
      <Button
        tone="bad"
        full
        onPointerDown={startHold}
        onPointerUp={stopHold}
        onPointerLeave={stopHold}
        onPointerCancel={stopHold}
      >
        <span className="set-hold-btn">
          {holdPercent > 0 ? t('settingsview.resetHolding', { percent: holdPercent }) : t('settingsview.resetHoldPrompt')}
        </span>
      </Button>
      {holdPercent > 0 ? <Bar percent={holdPercent} /> : null}
    </div>
  </Sheet>;
}
