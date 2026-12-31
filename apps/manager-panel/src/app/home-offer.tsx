/**
 * The one thing Home offers unasked: being told when a character has answered.
 * Chat bubbles in the Android app, notifications on a phone that opened STM
 * from its Home Screen. offers.ts says when to ask and when to stop asking.
 */
import { useState } from 'react';
import { Bell, MessageCircle, X } from 'lucide-react';
import { BUBBLE_OFFER_KEY, offerAccepted, offerDue, offerSnoozed, PUSH_OFFER_KEY, readOffer, writeOffer } from '../offers.js';
import { standalone } from '../push.js';
import { useReplyPush, type ReplyPushState } from './extras-push.js';
import { Button, Notice, useTalk } from './kit.js';
import { useManager } from './manager.js';
import { Badge } from './parts.js';

/** Which of the two this device could turn on and has not. */
export function selectOffer(push: Pick<ReplyPushState, 'mode' | 'ready' | 'repliesOn' | 'showBubbles' | 'bubblesOn'>, fromHomeScreen: boolean, permission: NotificationPermission | null): 'bubbles' | 'push' | null {
  if (!push.ready) return null;
  if (push.mode === 'android') return push.showBubbles && !(push.repliesOn && push.bubblesOn) ? 'bubbles' : null;
  return push.mode === 'push' && fromHomeScreen && permission === 'default' && !push.repliesOn ? 'push' : null;
}

export function HomeOffer() {
  const { t } = useManager();
  const { say } = useTalk();
  const push = useReplyPush();
  const [answered, setAnswered] = useState(false);
  const offer = selectOffer(push, standalone(), typeof Notification === 'undefined' ? null : Notification.permission);
  if (offer === null || answered) return null;
  const key = offer === 'bubbles' ? BUBBLE_OFFER_KEY : PUSH_OFFER_KEY;
  if (!offerDue(readOffer(key), Date.now())) return null;

  const later = (): void => { writeOffer(key, offerSnoozed(readOffer(key), Date.now())); setAnswered(true); };
  const accept = (): void => {
    writeOffer(key, offerAccepted(Date.now()));
    // The browser only asks for permission inside the press itself, so nothing is awaited before this.
    const replies = push.setReplies(true);
    void (async () => {
      const outcome = await replies;
      if (offer === 'bubbles') await push.setBubbles(true);
      setAnswered(true);
      say(outcome === 'on' ? t('homeview.offerDone') : outcome === 'blocked' ? t('extrasview.pushBlockedShort') : t('kit.failed'));
    })();
  };

  return <Notice
    lead={<Badge icon={offer === 'bubbles' ? MessageCircle : Bell} />}
    title={t(offer === 'bubbles' ? 'homeview.offerBubbles' : 'homeview.offerPush')}
    action={<>
      <Button size="small" tone="go" disabled={push.repliesBusy || push.bubblesBusy} onClick={accept}>{t('homeview.turnOn')}</Button>
      <button type="button" className="btn-icon" aria-label={t('kit.close')} onClick={later}><X size={19} aria-hidden="true" /></button>
    </>}
  />;
}
