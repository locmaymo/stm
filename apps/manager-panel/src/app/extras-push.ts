/**
 * Device-local reply notification and Android chat bubble state for the Extras
 * screen. Mirrors the real browser push and Android WebView bridge logic
 * without depending on Settings.
 */
import { useCallback, useEffect, useState } from 'react';
import { bubbleRequest, hasAppChannel, type BubbleState } from '../app-bridge.js';
import type { MessageKey } from '../i18n.js';
import { currentPush, disablePush, enablePush, pushSupport, type PushSupport } from '../push.js';
import { useManager } from './manager.js';

export type ReplyPushMode = 'android' | 'push' | 'blocked' | 'hidden';
export type ReplyToggleOutcome = 'on' | 'off' | 'blocked' | 'failed';

/** Decide how reply notifications behave on this device. */
export function replyPushMode(hasAppBridge: boolean, support: PushSupport): ReplyPushMode {
  if (hasAppBridge) return 'android';
  if (support === 'ready') return 'push';
  if (support === 'blocked') return 'blocked';
  return 'hidden';
}

/** What this device needs before web push can be turned on, for the hint popover. */
export function pushHintKey(support: PushSupport): MessageKey | null {
  if (support === 'needs-home-screen') return 'extrasview.pushNeedsHomeScreen';
  if (support === 'needs-https') return 'extrasview.pushNeedsHttps';
  if (support === 'app') return 'extrasview.pushInApp';
  if (support === 'unsupported') return 'extrasview.pushUnsupported';
  return null;
}

/** Show the Chat Bubbles card only inside the Android app on Android 11+. */
export function bubblesVisible(mode: ReplyPushMode, bubble: BubbleState | null): boolean {
  return mode === 'android' && bubble !== null && bubble.bubbles;
}

/** True when bubbles are enabled in STM but blocked in Android system settings. */
export function bubblesBlocked(bubble: BubbleState | null): boolean {
  return Boolean(bubble && bubble.enabled && bubble.bubbles && !bubble.allowed);
}

export interface ReplyPushState {
  readonly mode: ReplyPushMode;
  readonly support: PushSupport;
  /** False while still reading the device's current subscription or Android state. */
  readonly ready: boolean;
  readonly repliesBusy: boolean;
  readonly bubblesBusy: boolean;
  readonly repliesOn: boolean;
  readonly showBubbles: boolean;
  readonly bubblesOn: boolean;
  readonly bubblesBlocked: boolean;
  readonly setReplies: (next: boolean) => Promise<ReplyToggleOutcome>;
  readonly setBubbles: (next: boolean) => Promise<boolean>;
  readonly openBubbleSettings: () => Promise<void>;
}

/** Manage reply push notifications and Android chat bubbles for this device. */
export function useReplyPush(): ReplyPushState {
  const { csrfToken, preferences } = useManager();
  const [appBridge] = useState(() => hasAppChannel());
  const [support, setSupport] = useState<PushSupport>(() => pushSupport());
  const [bubble, setBubble] = useState<BubbleState | null>(null);
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [pushChecked, setPushChecked] = useState(false);
  const [repliesBusy, setRepliesBusy] = useState(false);
  const [bubblesBusy, setBubblesBusy] = useState(false);

  const mode = replyPushMode(appBridge, support);

  // Android bubble/notification permission can change while the user visits
  // system settings, so reload whenever the page returns to the foreground.
  useEffect(() => {
    if (mode !== 'android') return undefined;
    let cancelled = false;
    const load = (): void => {
      if (document.visibilityState !== 'visible') return;
      void bubbleRequest().then((state) => {
        if (!cancelled && state) setBubble(state);
      });
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', load);
    };
  }, [mode]);

  useEffect(() => {
    if (mode !== 'push') return undefined;
    let cancelled = false;
    void currentPush()
      .then((found) => {
        if (!cancelled) {
          setSubscription(found);
          setPushChecked(true);
        }
      })
      .catch(() => {
        if (!cancelled) setPushChecked(true);
      });
    return () => { cancelled = true; };
  }, [mode]);

  const setReplies = useCallback(async (next: boolean): Promise<ReplyToggleOutcome> => {
    if (mode === 'android') {
      setRepliesBusy(true);
      try {
        const updated = await bubbleRequest({ replies: next });
        if (!updated) return 'failed';
        setBubble(updated);
        return updated.replies === next ? (next ? 'on' : 'off') : 'failed';
      } finally {
        setRepliesBusy(false);
      }
    }
    if (mode !== 'push') return 'failed';
    setRepliesBusy(true);
    try {
      if (next) {
        const outcome = await enablePush(csrfToken, preferences.locale);
        if (outcome === 'blocked') {
          setSupport('blocked');
          return 'blocked';
        }
        if (outcome === 'failed') return 'failed';
        setSubscription(await currentPush());
        return 'on';
      }
      if (subscription) {
        await disablePush(csrfToken, subscription);
        setSubscription(null);
      }
      return 'off';
    } finally {
      setRepliesBusy(false);
    }
  }, [csrfToken, mode, preferences.locale, subscription]);

  const setBubbles = useCallback(async (next: boolean): Promise<boolean> => {
    if (mode !== 'android') return false;
    setBubblesBusy(true);
    try {
      const updated = await bubbleRequest({ enabled: next });
      if (!updated) return false;
      setBubble(updated);
      return updated.enabled === next;
    } finally {
      setBubblesBusy(false);
    }
  }, [mode]);

  const openBubbleSettings = useCallback(async (): Promise<void> => {
    if (mode !== 'android') return;
    setBubblesBusy(true);
    try {
      const updated = await bubbleRequest({ settings: true });
      if (updated) setBubble(updated);
    } finally {
      setBubblesBusy(false);
    }
  }, [mode]);

  const ready = mode === 'android' ? bubble !== null : mode === 'push' ? pushChecked : true;
  const repliesOn = mode === 'android' ? Boolean(bubble?.replies) : mode === 'push' ? subscription !== null : false;

  return {
    mode,
    support,
    ready,
    repliesBusy,
    bubblesBusy,
    repliesOn,
    showBubbles: bubblesVisible(mode, bubble),
    bubblesOn: Boolean(bubble?.enabled),
    bubblesBlocked: bubblesBlocked(bubble),
    setReplies,
    setBubbles,
    openBubbleSettings,
  };
}
