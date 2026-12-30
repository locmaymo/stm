/**
 * SillyTavern over the whole window, with one draggable 52px STM button that
 * returns to the console.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { hasAppChannel, openInApp } from '../app-bridge.js';
import { handleOffset, readHandle, saveHandle, snapHandle, type HandlePlacement } from '../embed-handle.js';
import { framed } from '../oauth.js';
import { browserStorage } from '../preferences.js';
import { bestOpenUrl, canEmbedInFrame, gatewayEmbedUrl } from './chat-open.js';
import { Button, Mark } from './kit.js';
import { Refusal, useManager } from './manager.js';

export { bestOpenUrl, canEmbedInFrame, gatewayEmbedUrl, openSillyTavern, type OpenSillyTavernOptions } from './chat-open.js';

const HANDLE_SIZE = 52;
const TAP_SLOP = 6;

type EmbedPhase = 'idle' | 'preparing' | 'ready' | 'failed';

/** SillyTavern over the whole window, with the one button that comes back. */
export function ChatScreen({ onLeave, active = true }: { onLeave: () => void; active?: boolean }) {
  const { t, fail, status, call, stepText } = useManager();
  const [embedPhase, setEmbedPhase] = useState<EmbedPhase>('idle');
  const [embedError, setEmbedError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  /** A start was asked for from here and the manager has not shown it yet. */
  const [asked, setAsked] = useState(true);
  const [dragging, setDragging] = useState(false);
  const autoStartTried = useRef(false);
  const preparedRun = useRef<string | null>(null);
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;

  const process = status?.process ?? null;
  const processStatus = process?.status ?? null;
  const running = process?.status === 'running';
  const embedUrl = status ? gatewayEmbedUrl(window.location.hostname, status.security.port) : '';
  const openUrl = status ? bestOpenUrl(status, window.location) : null;
  const inApp = hasAppChannel();
  const allowFrame = inApp || canEmbedInFrame(window.location, framed());
  const runKey = running ? `${process.startedAt ?? 'up'}:${status?.security.port ?? 0}` : null;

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
        src={embedUrl}
        title="SillyTavern"
        allow="clipboard-write; fullscreen; microphone"
        style={{ flex: 1, width: '100%', minHeight: 0, border: 0, pointerEvents: dragging ? 'none' : undefined }}
      />
      {active ? <ChatReturnHandle label={t('homeview.backToStm')} onLeave={onLeave} onDragging={setDragging} /> : null}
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

/**
 * Draggable 52px circular STM mark button over SillyTavern.
 * Dragging snaps it to the nearer horizontal edge and remembers the spot;
 * tapping returns to STM.
 */
function ChatReturnHandle({ label, onLeave, onDragging }: { label: string; onLeave: () => void; onDragging: (dragging: boolean) => void }) {
  const [placement, setPlacement] = useState<HandlePlacement>(() => readHandle(browserStorage()));
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { x: event.clientX, y: event.clientY, moved: false };
  };

  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = press.current;
    if (!current) return;
    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < TAP_SLOP) return;
    if (!current.moved) {
      current.moved = true;
      onDragging(true);
    }
    const half = HANDLE_SIZE / 2;
    setPoint({
      x: Math.min(window.innerWidth - half, Math.max(half, event.clientX)),
      y: Math.min(window.innerHeight - half, Math.max(half, event.clientY)),
    });
  };

  const up = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = press.current;
    press.current = null;
    if (!current) return;
    if (!current.moved) {
      onLeave();
      return;
    }
    const next = snapHandle(event.clientX, event.clientY, window.innerWidth, window.innerHeight);
    setPlacement(next);
    saveHandle(next, browserStorage());
    setPoint(null);
    onDragging(false);
  };

  const cancel = () => {
    press.current = null;
    setPoint(null);
    onDragging(false);
  };

  const offset = point
    ? { left: point.x - HANDLE_SIZE / 2, top: point.y - HANDLE_SIZE / 2 }
    : handleOffset(placement, viewport.width, viewport.height, HANDLE_SIZE);

  return <button
    type="button"
    aria-label={label}
    onPointerDown={down}
    onPointerMove={move}
    onPointerUp={up}
    onPointerCancel={cancel}
    onKeyDown={(event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onLeave();
      }
    }}
    style={{
      position: 'fixed',
      left: offset.left,
      top: offset.top,
      zIndex: 16,
      width: HANDLE_SIZE,
      height: HANDLE_SIZE,
      borderRadius: '50%',
      display: 'grid',
      placeItems: 'center',
      boxShadow: '0 6px 18px rgb(0 0 0 / .5)',
      touchAction: 'none',
      cursor: point ? 'grabbing' : 'grab',
      transition: point ? 'none' : 'left 0.24s cubic-bezier(0.22, 1, 0.36, 1), top 0.24s cubic-bezier(0.22, 1, 0.36, 1)',
    }}
  >
    <img src="/brand-mark.png" alt="" width={HANDLE_SIZE} height={HANDLE_SIZE} draggable={false} style={{ pointerEvents: 'none', borderRadius: '50%' }} />
  </button>;
}
