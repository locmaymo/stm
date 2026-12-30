import { useEffect, useRef, useState } from 'react';
import { yamlProblem } from '../config-settings.js';
import { maskProxy, readProxy, savedProxy } from '../proxy-address.js';
import { Button, Field, LinkRow, Row, Sheet, useTalk } from './kit.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';
import { proxyProblemKey } from './settings-model.js';

const REPO_URL = 'https://github.com/locmaymo/stm';
const YAML_CHECK_DELAY_MS = 200;

/** Single-field sheet that parses any pasted proxy format and enables it. */
export function ProxySheet({ initialUrl, onClose }: { initialUrl: string; onClose: () => void }) {
  const { t, call, refresh } = useManager();
  const { say } = useTalk();
  const [draft, setDraft] = useState(() => savedProxy(initialUrl));
  const [error, setError] = useState<string | null>(null);
  const [busy, act] = useAct();

  const trimmed = draft.trim();
  const preview = trimmed !== '' ? readProxy(trimmed) : null;

  const save = () => {
    if (!trimmed) {
      setError(t(proxyProblemKey('host')));
      return;
    }
    const parsed = readProxy(trimmed);
    if (!parsed.ok) {
      setError(t(proxyProblemKey(parsed.problem)));
      return;
    }
    setError(null);
    act(async () => {
      await call('PUT', '/api/v1/config', { settings: { requestProxyUrl: parsed.url, requestProxyEnabled: true } });
      refresh('config');
      say(t('settingsview.proxyOn'));
      onClose();
    });
  };

  return <Sheet t={t} title={t('settingsview.proxy')} onClose={onClose}>
    <form className="stack" onSubmit={(event) => { event.preventDefault(); save(); }}>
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
export function YamlSheet({ fileName, initial, onClose }: { fileName: string; initial: string; onClose: () => void }) {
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
      await call('PUT', '/api/v1/config', { rawYaml: draft });
      refresh('config');
      say(t('settingsview.yamlSaved'));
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

/** Version, author, source repository, and entry point to legal notices. */
export function AboutSheet({ onClose, onOpenLegal }: { onClose: () => void; onOpenLegal: () => void }) {
  const { t } = useManager();
  const update = useResource('update');
  const version = update?.version ?? __STM_VERSION__;

  return <Sheet t={t} title={t('settingsview.aboutTitle')} onClose={onClose}>
    <div className="card rows">
      <Row t={t} label={t('settingsview.stmVersion')} end={<span className="mu nums">v{version}</span>} />
      <Row t={t} label={t('settingsview.author')} end={<span className="mu">STVN</span>} />
      <Row t={t} label={t('settingsview.sourceCode')} end={<a className="sm" href={REPO_URL} target="_blank" rel="noopener noreferrer">locmaymo/stm</a>} />
      <LinkRow label={t('settingsview.terms')} onPress={onOpenLegal} />
    </div>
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

  return <Sheet t={t} title={t('settingsview.resetTitle')} onClose={() => { if (!busy) onClose(); }}>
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
