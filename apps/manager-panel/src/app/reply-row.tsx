/**
 * Push notification switch for AI replies, shared with the Extras screen.
 * Handles both the Android app channel (notifications + chat bubbles) and
 * browser Web Push subscriptions.
 */
import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { bubbleRequest, hasAppChannel, type BubbleState } from '../app-bridge.js';
import { currentPush, disablePush, enablePush, pushSupport, type PushSupport } from '../push.js';
import { Button, useTalk } from './kit.js';
import { useManager } from './manager.js';
import { Line, SwitchLine } from './parts.js';
import { replyNotificationMode } from './settings-model.js';

export function ReplyNotificationRow() {
  const { t, csrfToken, preferences } = useManager();
  const { say } = useTalk();
  const [appBridge] = useState(() => hasAppChannel());
  const [support, setSupport] = useState<PushSupport>(() => pushSupport());
  const [bubble, setBubble] = useState<BubbleState | null>(null);
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const mode = replyNotificationMode(appBridge, support);

  useEffect(() => {
    if (mode !== 'android') return undefined;
    let cancelled = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      void bubbleRequest().then((state) => { if (!cancelled && state) setBubble(state); });
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', load); };
  }, [mode]);

  useEffect(() => {
    if (mode !== 'push') return undefined;
    let cancelled = false;
    void currentPush()
      .then((found) => { if (!cancelled) { setSubscription(found); setChecked(true); } })
      .catch(() => { if (!cancelled) setChecked(true); });
    return () => { cancelled = true; };
  }, [mode]);

  if (mode === 'hidden') return null;
  if (mode === 'blocked') {
    return <Line
      icon={Bell}
      title={t('settingsview.notifyReply')}
      note={<span className="tone-bad">{t('settingsview.notifyBlocked')}</span>}
    />;
  }
  if (mode === 'android') {
    if (!bubble) return null;
    const change = async (request: { replies?: boolean; settings?: boolean }) => {
      setBusy(true);
      try {
        const next = await bubbleRequest(request);
        if (next) setBubble(next);
      } finally { setBusy(false); }
    };
    const bubblesBlocked = bubble.replies && bubble.enabled && bubble.bubbles && !bubble.allowed;
    return <div>
      <SwitchLine
        icon={Bell}
        title={t('settingsview.notifyReply')}
        on={bubble.replies}
        disabled={busy}
        onChange={(next) => { void change({ replies: next }); }}
      />
      {bubblesBlocked ? <div className="set-sub">
        <div className="line">
          <p className="sm tone-bad grow">{t('settingsview.bubblesBlocked')}</p>
          <Button size="small" disabled={busy} onClick={() => { void change({ settings: true }); }}>
            {t('settingsview.openAndroidSettings')}
          </Button>
        </div>
      </div> : null}
    </div>;
  }

  // Wait for the browser subscription lookup before drawing the switch state.
  if (!checked) return null;
  const togglePush = async (next: boolean) => {
    setBusy(true);
    try {
      if (next) {
        const outcome = await enablePush(csrfToken, preferences.locale);
        if (outcome === 'blocked') { setSupport('blocked'); say(t('settingsview.notifyBlocked')); return; }
        if (outcome === 'failed') { say(t('kit.failed')); return; }
        setSubscription(await currentPush());
      } else if (subscription) {
        await disablePush(csrfToken, subscription);
        setSubscription(null);
      }
    } finally { setBusy(false); }
  };

  return <SwitchLine
    icon={Bell}
    title={t('settingsview.notifyReply')}
    on={subscription !== null}
    disabled={busy}
    onChange={(next) => { void togglePush(next); }}
  />;
}
