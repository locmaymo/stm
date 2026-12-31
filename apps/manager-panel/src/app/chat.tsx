/**
 * SillyTavern over the whole window, hosted via the gateway's `/__stm/window`
 * page which owns the floating STM button and control deck.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { hasAppChannel, openInApp } from '../app-bridge.js';
import { isWindowLeaveEvent } from '../embed-handle.js';
import { framed } from '../oauth.js';
import { bestOpenUrl, canEmbedInFrame, gatewayEmbedUrl, inLanguage } from './chat-open.js';
import { Button, Mark } from './kit.js';
import { Refusal, useManager } from './manager.js';

export { bestOpenUrl, canEmbedInFrame, gatewayEmbedUrl, openSillyTavern, type OpenSillyTavernOptions } from './chat-open.js';

type EmbedPhase = 'idle' | 'preparing' | 'ready' | 'failed';

/** SillyTavern over the whole window; `/__stm/window` sends `{ stm: "leave" }` to return. */
export function ChatScreen({ onLeave, active = true }: { onLeave: () => void; active?: boolean }) {
  const { t, fail, status, call, stepText, preferences } = useManager();
  // Kept from the first look: changing it would load SillyTavern again under a chat.
  const [locale] = useState(preferences.locale);
  const [embedPhase, setEmbedPhase] = useState<EmbedPhase>('idle');
  const [embedError, setEmbedError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  /** A start was asked for from here and the manager has not shown it yet. */
  const [asked, setAsked] = useState(true);
  const autoStartTried = useRef(false);
  const preparedRun = useRef<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;

  const process = status?.process ?? null;
  const processStatus = process?.status ?? null;
  const running = process?.status === 'running';
  const embedUrl = status ? inLanguage(gatewayEmbedUrl(window.location.hostname, status.security.port), locale) : '';
  const openAt = status ? bestOpenUrl(status, window.location) : null;
  const openUrl = openAt ? inLanguage(openAt, locale) : null;
  const inApp = hasAppChannel();
  const allowFrame = inApp || canEmbedInFrame(window.location, framed());
  const runKey = running ? `${process.startedAt ?? 'up'}:${status?.security.port ?? 0}` : null;

  // Listen for "Back to STM" messages posted by our own `/__stm/window` iframe.
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (isWindowLeaveEvent(event, frameRef.current?.contentWindow)) {
        onLeaveRef.current();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Drop the frame whenever SillyTavern stops so returning later never shows a dead page.
  useEffect(() => {
    if (!running) {
      preparedRun.current = null;
      setEmbedPhase('idle');
      setEmbedError(null);
    }
  }, [running]);

  // Opening this screen starts SillyTavern when it is stopped, once. A Stop
  // pressed later, here or on another device, stays a Stop.
  const triggerStart = useCallback(() => {
    setStartError(null);
    setAsked(true);
    void call('POST', '/api/v1/process/start').catch((error: unknown) => {
      setAsked(false);
      setStartError(error instanceof Refusal ? error.message : t('homeview.processFailed'));
    });
  }, [call, t]);

  useEffect(() => {
    if (!active) { autoStartTried.current = false; setAsked(false); return; }
    if (!processStatus) return;
    if (processStatus === 'running' || processStatus === 'starting') {
      autoStartTried.current = true;
      setAsked(false);
      setStartError(null);
      return;
    }
    if (processStatus === 'stopped' && !autoStartTried.current) {
      autoStartTried.current = true;
      triggerStart();
    }
  }, [active, processStatus, triggerStart]);

  // Acquire the gateway embed session once per running instance.
  const prepareEmbed = useCallback(async () => {
    if (!status || !runKey) return;
    preparedRun.current = runKey;
    setEmbedPhase('preparing');
    setEmbedError(null);
    try {
      await call('POST', '/api/v1/access/embed-session');
      if (hasAppChannel() && openInApp(embedUrl)) {
        // Handed off, not kept: coming here again is asking for it again.
        preparedRun.current = null;
        setEmbedPhase('idle');
        onLeaveRef.current();
        return;
      }
      setEmbedPhase('ready');
    } catch (error: unknown) {
      preparedRun.current = null;
      setEmbedPhase('failed');
      setEmbedError(error instanceof Refusal ? error.message : t('homeview.embedFailed'));
    }
  }, [call, embedUrl, runKey, status, t]);

  useEffect(() => {
    if (!active || !running || !allowFrame || !runKey) return;
    if (preparedRun.current === runKey) return;
    void prepareEmbed();
  }, [active, allowFrame, prepareEmbed, runKey, running]);

  if (!status || !process) return null;

  // Keep the iframe mounted while hidden when Shell preserves ChatScreen across tabs.
  if (embedPhase === 'ready' && running && allowFrame) {
    return <div
      hidden={!active}
      aria-hidden={!active}
      style={{ position: 'fixed', inset: 0, zIndex: 15, display: active ? 'flex' : 'none', flexDirection: 'column', background: 'var(--background)' }}
    >
      <iframe
        ref={frameRef}
        src={embedUrl}
        title="SillyTavern"
        allow="clipboard-write; fullscreen; microphone"
        style={{ flex: 1, width: '100%', minHeight: 0, border: 0 }}
      />
    </div>;
  }

  if (!active) return null;

  // Process error or failed auto-start.
  if (process.status === 'error' || (process.status === 'stopped' && startError)) {
    const reason = startError ?? fail.of(process.errorCode, process.error, t('homeview.processFailed'));
    return <div className="stage">
      <Mark size={112} state="stopped" />
      <div className="stage-box center">
        <h1>{t('homeview.stateError')}</h1>
        <p className="sm tone-bad">{reason}</p>
        <div className="half" style={{ marginTop: 8 }}>
          <Button tone="go" onClick={triggerStart}>{t('homeview.retry')}</Button>
          <Button onClick={onLeave}>{t('homeview.backToStm')}</Button>
        </div>
      </div>
    </div>;
  }

  // Stopped on purpose while this screen was open.
  if (process.status === 'stopped' && !asked) {
    return <div className="stage">
      <Mark size={112} state="stopped" />
      <div className="stage-box center">
        <h1>{t('homeview.stateStopped')}</h1>
        <div className="half" style={{ marginTop: 8 }}>
          <Button tone="go" onClick={triggerStart}>{t('homeview.start')}</Button>
          <Button onClick={onLeave}>{t('homeview.backToStm')}</Button>
        </div>
      </div>
    </div>;
  }

  // Starting up (or waiting for auto-start to take hold).
  if (!running) {
    const step = process.stepCode
      ? stepText({ step: '', stepCode: process.stepCode, ...(process.stepParams ? { stepParams: process.stepParams } : {}) })
      : '';
    return <div className="stage">
      <Mark size={112} state="busy" />
      <div className="stage-box center">
        <h1>{t('homeview.stateStarting')}</h1>
        {step ? <p className="sm mu">{step}</p> : null}
        <Button full onClick={onLeave} style={{ marginTop: 8 }}>{t('homeview.backToStm')}</Button>
      </div>
    </div>;
  }

  // Browser blocks framing (remote host, https->http mixed content, or outer frame).
  if (!allowFrame) {
    return <div className="stage">
      <Mark size={96} state="running" />
      <div className="stage-box center">
        <h1>{t('homeview.frameBlockedTitle')}</h1>
        <p className="sm mu">{openUrl ? t('homeview.frameBlockedNote') : t('homeview.noAddress')}</p>
        {openUrl ? (
          <Button tone="go" size="big" full onClick={() => window.open(openUrl, '_blank', 'noopener,noreferrer')}>
            {t('homeview.openInNewTab')}
          </Button>
        ) : null}
        <Button full onClick={onLeave}>{t('homeview.backToStm')}</Button>
      </div>
    </div>;
  }

  // Embed session request failed.
  if (embedPhase === 'failed') {
    return <div className="stage">
      <Mark size={96} state="running" />
      <div className="stage-box center">
        <h1>{t('homeview.stateError')}</h1>
        <p className="sm tone-bad">{embedError ?? t('homeview.embedFailed')}</p>
        <Button tone="go" full onClick={() => void prepareEmbed()}>{t('homeview.retry')}</Button>
        {openUrl ? (
          <Button full onClick={() => window.open(openUrl, '_blank', 'noopener,noreferrer')}>
            {t('homeview.openInNewTab')}
          </Button>
        ) : null}
        <Button full onClick={onLeave}>{t('homeview.backToStm')}</Button>
      </div>
    </div>;
  }

  // Preparing embed session.
  return <div className="stage">
    <Mark size={112} state="busy" />
    <div className="stage-box center">
      <h1>{t('homeview.openingChat')}</h1>
      <Button full onClick={onLeave} style={{ marginTop: 8 }}>{t('homeview.backToStm')}</Button>
    </div>
  </div>;
}
