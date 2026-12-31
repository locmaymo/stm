/**
 * Optional features layered over SillyTavern: prompt translation, floating
 * return button, device reply notifications, Android chat bubbles, and stats.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { ExtrasSettings } from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import { Logo } from './brands.js';
import { openSillyTavern } from './chat-open.js';
import { pushHintKey, useReplyPush } from './extras-push.js';
import { Button, Hint, Switch, useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { Page } from './parts.js';
import type { Place } from './shell.js';

const MINI_BARS = [38, 56, 44, 82, 65, 96, 72] as const;

function PromptsArt({ t }: { t: Translate }) {
  return <div className="art-prompts">
    <div className="art-line">
      <span className="art-lang">{t('extrasview.artPromptSrc1')}</span>
      <span className="art-line-text mu">{t('extrasview.artPromptText1')}</span>
    </div>
    <div className="art-line">
      <span className="art-lang">{t('extrasview.artPromptSrc2')}</span>
      <span className="art-line-text mu">{t('extrasview.artPromptText2')}</span>
    </div>
    <div className="art-line art-line-vi">
      <span className="art-lang art-lang-vi">{t('extrasview.artPromptDst')}</span>
      <span className="art-line-text">{t('extrasview.artPromptOut')}</span>
    </div>
  </div>;
}

function ButtonArt() {
  return <div className="art-corner">
    <span className="art-skel art-skel-short" />
    <span className="art-skel art-skel-mid" />
    <span className="art-skel art-skel-short" />
    <span className="art-dock" />
    <span className="art-fab"><img src="/brand-mark.png" alt="" /></span>
  </div>;
}

function RepliesArt({ t }: { t: Translate }) {
  return <div className="art-reply">
    <img className="art-reply-avatar" src="/tavern/seraphina.webp" alt="" />
    <div className="art-reply-body">
      <div className="art-reply-top">
        <b>Seraphina</b>
        <span className="mu">{t('extrasview.artJustNow')}</span>
      </div>
      <span className="art-reply-msg">{t('extrasview.artReplySample')}</span>
    </div>
    <span className="art-dot-ok" />
  </div>;
}

function BubblesArt({ t }: { t: Translate }) {
  return <div className="art-bubble-stage">
    <span className="art-skel art-skel-short" />
    <span className="art-skel art-skel-mid" />
    <span className="art-skel art-skel-short" />
    <div className="art-bubble-float">
      <span className="art-bubble-pill">{t('extrasview.artBubblePill')}</span>
      <span className="art-bubble-head">
        <img src="/tavern/seraphina.webp" alt="" />
        <span className="art-bubble-badge" />
      </span>
    </div>
  </div>;
}

function StatsArt({ t }: { t: Translate }) {
  return <div className="art-bars">
    <div className="art-bars-head nums">
      <span>{t('extrasview.artStatsPeriod')}</span>
    </div>
    <div className="art-bars-cols">
      {MINI_BARS.map((height, index) => (
        <i key={index} style={{ height: `${height}%` }} data-peak={index === 5 ? 'true' : undefined} />
      ))}
    </div>
  </div>;
}

function SmoothArt() {
  return <div className="art-smooth">
    <div className="art-smooth-list">
      <div className="art-smooth-row"><span className="art-smooth-dot" /><span className="art-skel art-skel-mid" /></div>
      <div className="art-smooth-row"><span className="art-smooth-dot" /><span className="art-skel art-skel-short" /></div>
    </div>
    <svg className="art-smooth-wave" width="38" height="44" viewBox="0 0 38 44" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M4 34c8-18 14-18 22 0" />
      <path d="M10 18c5-10 9-10 14 0" opacity=".45" />
    </svg>
  </div>;
}

function ThemeArt() {
  return <div className="art-theme">
    <div className="art-theme-card">
      <div className="art-theme-row">
        <span className="art-theme-aa">Aa</span>
        <span className="art-skel art-skel-mid" />
      </div>
      <span className="art-skel art-skel-short" />
    </div>
    <div className="art-swatches">
      <span className="art-swatch art-swatch-a" />
      <span className="art-swatch art-swatch-b" />
      <span className="art-swatch art-swatch-c" />
    </div>
  </div>;
}

function ExtraCard({ art, off, soon, head, note }: {
  art: ReactNode;
  off?: boolean;
  soon?: boolean;
  head: ReactNode;
  note?: ReactNode;
}) {
  return <section className="card extra-card" data-off={off || undefined} data-soon={soon || undefined}>
    <div className="extra-art" aria-hidden="true">{art}</div>
    <div className="extra-head">{head}</div>
    {note}
  </section>;
}

export function ExtrasScreen({ go }: { go: (place: Place) => void }) {
  const { t, status, preferences, call, refresh } = useManager();
  const { say } = useTalk();
  const extrasResource = useResource('extras');
  const [localExtras, setLocalExtras] = useState<ExtrasSettings | null>(() => extrasResource?.extras ?? null);
  const [promptBusy, actPrompt] = useAct();
  const [buttonBusy, actButton] = useAct();
  const [openingChat, setOpeningChat] = useState(false);
  const push = useReplyPush();

  useEffect(() => {
    if (extrasResource?.extras) setLocalExtras(extrasResource.extras);
  }, [extrasResource]);

  const setServerExtra = (field: 'promptTools' | 'button', next: boolean): void => {
    const title = t(field === 'promptTools' ? 'extrasview.prompts' : 'extrasview.button');
    const act = field === 'promptTools' ? actPrompt : actButton;
    act(async () => {
      setLocalExtras((held) => held && { ...held, [field]: next });
      try { setLocalExtras((await call<{ readonly extras: ExtrasSettings }>('PUT', '/api/v1/extras', { [field]: next })).extras); }
      catch (error: unknown) { setLocalExtras((held) => held && { ...held, [field]: !next }); throw error; }
      refresh('extras');
      if (next) say(t('extrasview.turnedOn', { name: title }));
      else say(t('extrasview.turnedOff', { name: title }), { undo: () => setServerExtra(field, true) });
    });
  };

  const handleOpenChat = (): void => {
    if (!status || openingChat) return;
    setOpeningChat(true);
    void openSillyTavern({ status, call, go, say, t, locale: preferences.locale }).finally(() => setOpeningChat(false));
  };

  const handleReplies = (next: boolean): void => {
    const title = t('extrasview.replies');
    void push.setReplies(next).then((outcome) => {
      if (outcome === 'on') say(t('extrasview.turnedOn', { name: title }));
      else if (outcome === 'off') say(t('extrasview.turnedOff', { name: title }), { undo: () => handleReplies(true) });
      else if (outcome === 'blocked') say(t('extrasview.pushBlockedShort'));
      else say(t('kit.failed'));
    });
  };

  const handleBubbles = (next: boolean): void => {
    const title = t('extrasview.bubbles');
    void push.setBubbles(next).then((ok) => {
      if (!ok) { say(t('kit.failed')); return; }
      if (next) say(t('extrasview.turnedOn', { name: title }));
      else say(t('extrasview.turnedOff', { name: title }), { undo: () => handleBubbles(true) });
    });
  };

  const hiddenHint = push.mode === 'hidden' ? pushHintKey(push.support) : null;
  const repliesOff = push.mode === 'hidden' || push.mode === 'blocked' || (push.ready && !push.repliesOn);
  const activeCount = push.showBubbles ? 5 : 4;

  return <Page title={t('extrasview.title')}>
    <div className="extra-grid" data-count={activeCount}>
      <ExtraCard
        art={<PromptsArt t={t} />}
        off={localExtras !== null && !localExtras.promptTools}
        head={<>
          <span className="extra-title">{t('extrasview.prompts')}</span>
          <Logo id="google" size={18} />
          <span className="grow" />
          {localExtras?.promptTools && status ? (
            <Button size="small" disabled={openingChat} onClick={handleOpenChat}>{t('extrasview.open')}</Button>
          ) : null}
          {localExtras ? (
            <Switch
              label={t('extrasview.prompts')}
              on={localExtras.promptTools}
              disabled={promptBusy}
              onChange={(next) => setServerExtra('promptTools', next)}
            />
          ) : null}
        </>}
      />

      <ExtraCard
        art={<ButtonArt />}
        off={localExtras !== null && !localExtras.button}
        head={<>
          <span className="extra-title">{t('extrasview.button')}</span>
          <span className="grow" />
          {localExtras ? (
            <Switch
              label={t('extrasview.button')}
              on={localExtras.button}
              disabled={buttonBusy}
              onChange={(next) => setServerExtra('button', next)}
            />
          ) : null}
        </>}
      />

      <ExtraCard
        art={<RepliesArt t={t} />}
        off={repliesOff}
        head={<>
          <span className="extra-title">{t('extrasview.replies')}</span>
          {hiddenHint ? <Hint text={t(hiddenHint)} t={t} /> : null}
          <span className="grow" />
          {push.mode === 'hidden' || push.mode === 'blocked' ? (
            <Switch label={t('extrasview.replies')} on={false} disabled onChange={() => undefined} />
          ) : push.ready ? (
            <Switch
              label={t('extrasview.replies')}
              on={push.repliesOn}
              disabled={push.repliesBusy}
              onChange={handleReplies}
            />
          ) : null}
        </>}
        note={push.mode === 'blocked' ? (
          <p className="sm tone-bad extra-note">{t('extrasview.pushBlocked')}</p>
        ) : null}
      />

      {push.showBubbles ? (
        <ExtraCard
          art={<BubblesArt t={t} />}
          off={!push.bubblesOn}
          head={<>
            <span className="extra-title">{t('extrasview.bubbles')}</span>
            <Logo id="android" size={20} />
            <span className="grow" />
            <Switch
              label={t('extrasview.bubbles')}
              on={push.bubblesOn}
              disabled={push.bubblesBusy}
              onChange={handleBubbles}
            />
          </>}
          note={push.bubblesBlocked ? (
            <div className="extra-note-row">
              <p className="sm tone-bad grow">{t('extrasview.bubblesBlocked')}</p>
              <Button size="small" disabled={push.bubblesBusy} onClick={() => { void push.openBubbleSettings(); }}>
                {t('extrasview.openAndroidSettings')}
              </Button>
            </div>
          ) : null}
        />
      ) : null}

      <ExtraCard
        art={<StatsArt t={t} />}
        head={<>
          <span className="extra-title">{t('extrasview.stats')}</span>
          <span className="grow" />
          <Button size="small" onClick={() => go('stats')}>{t('extrasview.view')}</Button>
        </>}
      />
    </div>

    <section className="group">
      <div className="line group-head"><h2 className="grow">{t('extrasview.comingSoon')}</h2></div>
      <div className="extra-grid">
        <ExtraCard
          art={<SmoothArt />}
          soon
          head={<>
            <span className="extra-title grow">{t('extrasview.smooth')}</span>
            <span className="tag">{t('extrasview.comingSoon')}</span>
          </>}
        />
        <ExtraCard
          art={<ThemeArt />}
          soon
          head={<>
            <span className="extra-title grow">{t('extrasview.theme')}</span>
            <span className="tag">{t('extrasview.comingSoon')}</span>
          </>}
        />
      </div>
    </section>
  </Page>;
}
