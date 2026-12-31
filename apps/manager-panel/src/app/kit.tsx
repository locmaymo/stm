/**
 * Every piece a screen is built from. A screen that needs a colour, a size or
 * an icon that is not here adds it here, so there is one of each.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { bareHost } from '../addresses.js';
import { hasAppChannel, openInApp } from '../app-bridge.js';
import { QrCode } from '../qr-code.js';
import type { Translate } from '../i18n.js';
import { watchPull } from './sheet-drag.js';

export type Tone = 'ok' | 'bad' | 'go' | 'mu';

const PATHS = {
  home: 'M4 11.5L12 5l8 6.5M6.5 10v9h11v-9',
  data: 'M5 6.5C5 5 8.1 4 12 4s7 1 7 2.5S15.9 9 12 9 5 8 5 6.500zM5 6.5V17.500C5 19 8.1 20 12 20s7-1 7-2.500V6.500M5 12c0 1.5 3.1 2.5 7 2.500s7-1 7-2.5',
  settings: 'M4 7h9M18 7h2M4 17h2M11 17h9M15.5 4.500a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8.5 14.500a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  next: 'M9 5l7 7-7 7',
  back: 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M18 6L6 18',
  tick: 'M5 12.5l4.5 4.500L19 7',
} as const;

export function Icon({ name, size = 22 }: { name: keyof typeof PATHS; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}

export function Mark({ size = 34, state = 'running' }: { size?: number; state?: 'running' | 'stopped' | 'busy' }) {
  return <img className="star" data-state={state} src="/brand-mark.png" alt="" width={size} height={size} />;
}

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  readonly tone?: 'plain' | 'go' | 'stop' | 'text' | 'bad';
  readonly size?: 'normal' | 'big' | 'small';
  readonly full?: boolean;
  readonly grow?: boolean;
}

export function Button({ tone = 'plain', size = 'normal', full, grow, ...rest }: ButtonProps) {
  const classes = ['btn', tone !== 'plain' && `btn-${tone}`, size !== 'normal' && `btn-${size}`, full && 'btn-full', grow && 'grow'].filter(Boolean).join(' ');
  return <button type="button" className={classes} {...rest} />;
}

/** The question mark after a label, for the few words that need a sentence. */
/** What is open over the page - sheets, menus, hints - the one on top last. */
const layers: { readonly close: () => void }[] = [];

/** Count something as open until the returned function is called. */
export function openLayer(close: () => void): () => void {
  const mine = { close };
  layers.push(mine);
  return () => { layers.splice(layers.indexOf(mine), 1); };
}

/** Close what is on top. The Android app asks this before its Back button leaves the page. */
export function closeTopLayer(): boolean {
  const top = layers.at(-1);
  top?.close();
  return top !== undefined;
}

export function Hint({ text, t }: { text: string; t: Translate }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return undefined;
    const away = (event: Event): void => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !button.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    const gone = openLayer(() => setOpen(false));
    document.addEventListener('keydown', away);
    return () => { gone(); document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', away); };
  }, [open]);
  return <>
    <button ref={button} type="button" className="ask" aria-label={t('kit.explain')} aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="9" r="8.25" strokeWidth="1.2" /><path d="M6.9 7.100a2.2 2.2 0 1 1 3.2 2c-.7.4-1.1.8-1.1 1.6" strokeWidth="1.5" /><circle cx="9" cy="13" r=".5" fill="currentColor" /></svg>
    </button>
    {open ? <div id={id} className="pop" role="note">{text}</div> : null}
  </>;
}

/** How soon after a press the switch has to be busy for that press to be why. */
const PRESS_COUNTS_MS = 500;

/**
 * On or off.
 *
 * It moves the moment it is pressed: while the work it started has it disabled
 * it shows what was asked for, and afterwards what is really so.
 */
export function Switch({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const pressed = useRef<{ readonly to: boolean; readonly at: number } | null>(null);
  const [asked, setAsked] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    if (!disabled) { setAsked(null); return; }
    if (pressed.current && Date.now() - pressed.current.at < PRESS_COUNTS_MS) setAsked(pressed.current.to);
    pressed.current = null;
  }, [disabled]);
  return <button type="button" className="switch" role="switch" aria-label={label} aria-checked={asked ?? on} aria-busy={asked !== null || undefined} disabled={disabled} onClick={() => { pressed.current = { to: !on, at: Date.now() }; onChange(!on); }}><i /></button>;
}

/** A labelled line in a card, with whatever sits at its right-hand end. */
export function Row({ t, label, note, tone, hint, end, tall }: { t: Translate; label: string; note?: ReactNode; tone?: Tone; hint?: string; end?: ReactNode; tall?: boolean }) {
  return <div className={`row${tall ? ' row-tall' : ''}`}>
    <span><b>{label}</b>{note ? <><br /><span className={`sm tone-${tone ?? 'mu'}`}>{note}</span></> : null}</span>
    {hint ? <Hint text={hint} t={t} /> : null}
    <span className="grow" />
    {end}
  </div>;
}

export function SwitchRow({ on, onChange, disabled, ...row }: { t: Translate; label: string; note?: ReactNode; tone?: Tone; hint?: string; tall?: boolean; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return <Row {...row} end={<Switch label={row.label} on={on} onChange={onChange} {...(disabled ? { disabled } : {})} />} />;
}

export interface Option { readonly id: string; readonly label: string; readonly note?: string; readonly on?: boolean; readonly disabled?: boolean; readonly onPick: () => void }

export function Options({ items }: { items: readonly Option[] }) {
  return <div className="card rows">{items.map((item) => (
    <button key={item.id} type="button" className="row row-tall" aria-pressed={item.on ?? false} disabled={item.disabled} onClick={item.onPick}>
      <span className="grow"><b>{item.label}</b>{item.note ? <><br /><span className="sm mu">{item.note}</span></> : null}</span>
      {item.on ? <span className="tone-go"><Icon name="tick" /></span> : null}
    </button>
  ))}</div>;
}

/** The points an install reports at; between two of them it can be quiet for a minute. */
const INSTALL_STEPS = [15, 45, 70, 90, 99];

/** Where a quiet install is drawn: towards its next point, slower and slower, never reaching it first. */
export function easedPercent(reported: number, quietMs: number): number {
  const next = INSTALL_STEPS.find((step) => step > reported) ?? 100;
  return reported + (next - reported) * 0.9 * (1 - Math.exp(-quietMs / 40_000));
}

export function useEasedPercent(percent: number | null): number | null {
  const [quiet, setQuiet] = useState<{ readonly at: number | null; readonly ms: number }>({ at: percent, ms: 0 });
  useEffect(() => {
    if (percent === null || percent >= 100) return undefined;
    const since = Date.now();
    const timer = window.setInterval(() => setQuiet({ at: percent, ms: Date.now() - since }), 1000);
    return () => window.clearInterval(timer);
  }, [percent]);
  return percent === null || percent >= 100 ? percent : easedPercent(percent, quiet.at === percent ? quiet.ms : 0);
}

/** How far along something is; `null` when the work cannot say. */
export function Bar({ percent }: { percent: number | null }) {
  const known = percent !== null && Number.isFinite(percent);
  const width = known ? Math.min(100, Math.max(0, percent)) : 0;
  return <div className="bar" role="progressbar" data-unknown={!known} {...(known ? { 'aria-valuenow': Math.round(width), 'aria-valuemin': 0, 'aria-valuemax': 100 } : {})}><i {...(known ? { style: { width: `${width}%` } } : {})} /></div>;
}

/** One thing worth saying at the top of a page, with the one button that answers it; `lead` says whose it is. */
export function Notice({ tone, lead, title, note, action, children }: { tone?: 'bad'; lead?: ReactNode; title: string; note?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return <div className={`card notice${tone ? ' notice-bad' : ''}`} role="status">
    {lead}
    <div className="grow"><b className={tone ? 'tone-bad' : undefined}>{title}</b>{note ? <><br /><span className="sm mu">{note}</span></> : null}{children}</div>
    {action}
  </div>;
}

export function Field({ label, error, pin, ...input }: { label: string; error?: string | null; pin?: boolean } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return <label className="field">{label}
    <input {...input} {...(pin ? { className: 'pin', inputMode: 'numeric' as const, maxLength: 6, autoComplete: 'off' } : {})} aria-invalid={error ? true : undefined} aria-describedby={error ? id : undefined} />
    {error ? <span id={id} className="sm tone-bad" role="alert">{error}</span> : null}
  </label>;
}

export function Page({ title, back, end, children, t }: { t: Translate; title: string; back?: () => void; end?: ReactNode; children: ReactNode }) {
  return <div className="page">
    <div className="line">
      {back ? <button type="button" className="btn-icon" style={{ marginLeft: -10 }} aria-label={t('kit.back')} onClick={back}><Icon name="back" size={24} /></button> : null}
      <h1 className="grow">{title}</h1>
      {end}
    </div>
    {children}
  </div>;
}

/** The panel that rises from the bottom of a phone and sits in the middle of a desktop. */
/** As long as the leaving transition in motion.css. */
const LEAVE_MS = 200;

export function Sheet({ t, title, onClose, wide, children }: { t: Translate; title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  const over = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Where a press began: letting go outside after selecting text inside is not "close".
  const pressedOutside = useRef(false);
  /*
   * It slides away first and is taken off the page after, so it still covers
   * the page while it leaves and no press falls through to what is under it.
   */
  const leave = useRef(() => {
    const shade = over.current;
    if (!shade || shade.dataset.leaving) return;
    shade.dataset.leaving = 'true';
    if (box.current) box.current.style.transform = '';
    window.setTimeout(() => {
      close.current();
      // Whoever opened it may refuse, in the middle of a job: then it comes back.
      window.setTimeout(() => { delete shade.dataset.leaving; }, 60);
    }, LEAVE_MS);
  });
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    box.current?.focus();
    const mine = { close: () => leave.current() };
    const letPull = box.current ? watchPull(box.current, mine.close) : undefined;
    layers.push(mine);
    const key = (event: KeyboardEvent): void => {
      if (layers.at(-1) !== mine) return;
      if (event.key === 'Escape') { event.stopImmediatePropagation(); mine.close(); return; }
      if (event.key !== 'Tab' || !box.current) return;
      const inside = [...box.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea, a[href]')];
      const first = inside[0];
      const last = inside.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { letPull?.(); layers.splice(layers.indexOf(mine), 1); document.removeEventListener('keydown', key); document.body.style.overflow = overflow; before?.focus(); };
  }, []);
  return <div ref={over} className="overlay"
    onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
    onClick={(event) => { if (pressedOutside.current && event.target === event.currentTarget) leave.current(); }}>
    <div ref={box} tabIndex={-1} className={`sheet${wide ? ' sheet-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
      <div className="line sheet-head"><h1 className="grow h-small">{title}</h1><button type="button" className="btn-icon" style={{ margin: '-8px -8px -8px 0' }} aria-label={t('kit.close')} onClick={() => leave.current()}><Icon name="close" /></button></div>
      {children}
    </div>
  </div>;
}

/** What `useSay` takes: a sentence, and the way back when there is one. */
export interface SayOptions { readonly undo?: () => void }
export interface Ask { readonly title: string; readonly text: ReactNode; readonly act: string; readonly tone?: 'go' | 'bad'; readonly onYes: () => void }

interface Talk { readonly say: (text: string, options?: SayOptions) => void; readonly ask: (question: Ask) => void; readonly showQr: (url: string) => void }
const TalkContext = createContext<Talk | null>(null);
const WordsContext = createContext<Translate | null>(null);

/** The words of the language in use, for a piece that is not handed them. */
export function useWords(): Translate {
  const words = useContext(WordsContext);
  if (!words) throw new Error('useWords outside of TalkHost');
  return words;
}

/** One line at the bottom, one question at a time, and the QR of an address. */
export function useTalk(): Talk {
  const talk = useContext(TalkContext);
  if (!talk) throw new Error('useTalk outside of TalkHost');
  return talk;
}

export function TalkHost({ t, children }: { t: Translate; children: ReactNode }) {
  const [line, setLine] = useState<{ text: string; undo?: () => void } | null>(null);
  const [question, setQuestion] = useState<Ask | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const say = useCallback((text: string, options: SayOptions = {}) => {
    window.clearTimeout(timer.current);
    setLine({ text, ...(options.undo ? { undo: options.undo } : {}) });
    timer.current = window.setTimeout(() => setLine(null), options.undo ? 9000 : 3500);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const talk = useMemo<Talk>(() => ({ say, ask: setQuestion, showQr: setQr }), [say]);
  return <WordsContext.Provider value={t}><TalkContext.Provider value={talk}>
    {children}
    {qr ? <Sheet t={t} title={t('kit.scan')} onClose={() => setQr(null)}><div style={{ alignSelf: 'center', background: '#fff', borderRadius: 20, padding: 22 }}><QrCode value={qr} label={qr} size={216} /></div><p className="center" style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{qr}</p></Sheet> : null}
    {question ? <Sheet t={t} title={question.title} onClose={() => setQuestion(null)}>
      <div>{question.text}</div>
      <Button full tone={question.tone ?? 'plain'} onClick={() => { const { onYes } = question; setQuestion(null); onYes(); }}>{question.act}</Button>
    </Sheet> : null}
    {line ? <div className="toast" role="status" aria-live="polite"><span>{line.text}</span>{line.undo ? <button type="button" onClick={() => { line.undo?.(); setLine(null); }}>{t('kit.undo')}</button> : null}</div> : null}
  </TalkContext.Provider></WordsContext.Provider>;
}

/** Puts text on the clipboard, including where the page is not on https. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    return done;
  }
}

/** An address, with the two ways of getting it onto another machine. */
export function AddressLine({
  t,
  url,
  disabled,
  onOpen,
}: {
  t: Translate;
  url: string;
  disabled?: boolean;
  onOpen?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
}) {
  const { say, showQr } = useTalk();
  const display = bareHost(url);
  const safeHref = /^https?:\/\//iu.test(url) ? url : null;
  const interactive = !disabled && safeHref !== null;
  return <div className="line" style={{ padding: '0 12px 14px 16px' }}>
    {interactive ? (
      <a
        className="url"
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        title={url}
        onClick={(event) => {
          if (onOpen) {
            onOpen(event, safeHref);
            return;
          }
          if (hasAppChannel()) {
            try {
              const parsed = new URL(safeHref);
              const host = parsed.hostname.toLowerCase();
              const local = parsed.protocol === 'http:'
                && (host === '127.0.0.1' || host === 'localhost' || host === '[::1]')
                && parsed.port !== window.location.port;
              if (local) {
                event.preventDefault();
                openInApp(safeHref);
              }
            } catch {
              // Let the anchor navigate normally if URL parsing fails.
            }
          }
        }}
      >
        {display}
      </a>
    ) : (
      <span className="url" aria-disabled="true" title={url}>{display}</span>
    )}
    <Button size="small" {...(disabled ? { disabled: true } : {})} onClick={() => { void copyText(url).then((done) => say(done ? t('kit.copied') : t('kit.copyFailed'))); }}>{t('kit.copy')}</Button>
    <Button size="small" {...(disabled ? { disabled: true } : {})} onClick={() => showQr(url)}>QR</Button>
  </div>;
}
