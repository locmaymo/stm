/**
 * The larger pieces a screen is put together from: rows, squares, groups and
 * the page itself. Everything visual lives here, in kit.tsx or in look.css; a
 * screen only composes.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Check, ChevronRight, Database, MoreHorizontal, Smartphone, type LucideProps } from 'lucide-react';
import type { R2ConnectionMode } from '../../../../packages/contracts/src/index.js';
import { Logo, type BrandId } from './brands.js';
import { Hint, Icon, Switch, useWords, openLayer } from './kit.js';

export type Glyph = ComponentType<LucideProps>;
export type Mark = Glyph | BrandId;
export type Tint = 'blue' | 'green' | 'amber' | 'red';

/** How large each maker's mark sits in the square; one that is a square itself fills it. */
const FIT: Partial<Record<BrandId, number>> = { tailscale: 40, stm: 38, sillytavern: 34, termux: 40, cloudflare: 28 };

/**
 * The square at the start of a row; one per row, never two. A brand keeps its
 * own colours and everything else is plain, so colour here always means
 * either whose it is or how it is doing.
 */
export function Badge({ icon: Icon, tint, ok }: { icon: Mark; tint?: Tint; ok?: boolean }) {
  return <span className="badge" data-tint={tint} data-of={typeof Icon === 'string' ? Icon : undefined}>
    {typeof Icon === 'string' ? <Logo id={Icon} size={FIT[Icon] ?? 24} /> : <Icon size={20} strokeWidth={2} aria-hidden="true" />}
    {ok ? <i className="badge-ok"><Check size={11} strokeWidth={3.5} aria-hidden="true" /></i> : null}
  </span>;
}

/** Whose store the copies go to. Any other S3 store has no single maker. */
export function storeMark(mode: R2ConnectionMode | null | undefined): Mark {
  return mode === 'google' ? 'drive' : mode === 'cloudflare' ? 'cloudflare' : Database;
}

/**
 * The one kind of list line: drawing, words, and what sits at the end. A name
 * says it by itself; `note` is for what is so right now, `hint` for the few
 * names that need a sentence.
 */
export function Line({ icon, tint, title, note, hint, end, onPress, danger, value, soon, disabled }: {
  icon?: Mark; tint?: Tint; title: string; note?: ReactNode; hint?: string; end?: ReactNode; onPress?: () => void; danger?: boolean; value?: ReactNode; soon?: boolean; disabled?: boolean;
}) {
  const t = useWords();
  return <div className="row line2" data-soon={soon || undefined}>
    {icon ? <Badge icon={icon} {...(danger ? { tint: 'red' as const } : tint ? { tint } : {})} /> : null}
    <span className="line2-words">
      {onPress ? <button type="button" className={`row-press line2-title${danger ? ' tone-bad' : ''}`} disabled={disabled} onClick={onPress}>{title}</button> : <span className="line2-title">{title}</span>}
      {note ? <span className="sm mu line2-note">{note}</span> : null}
    </span>
    {hint ? <Hint text={hint} t={t} /> : null}
    <span className="grow" />
    {value ? <span className="mu sm">{value}</span> : null}
    {end}
    {onPress && !end ? <ChevronRight className="mu" size={18} aria-hidden="true" /> : null}
  </div>;
}

export function SwitchLine({ on, onChange, disabled, ...line }: { icon?: Mark; tint?: Tint; title: string; note?: ReactNode; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return <Line {...line} end={<Switch label={line.title} on={on} onChange={onChange} {...(disabled ? { disabled } : {})} />} />;
}

/** The place a page was opened from: its name, and the way back to it. */
export interface Crumb { readonly label: string; readonly back: () => void }
export const CrumbContext = createContext<Crumb | null>(null);

/**
 * A page and the way back out of it. Opened from one of the main places, it
 * says from which: that place is a crumb to press, given by the shell.
 */
export function Page({ title, lead, end, children }: { title: string; lead?: ReactNode; end?: ReactNode; children: ReactNode }) {
  const t = useWords();
  const crumb = useContext(CrumbContext);
  return <div className="page">
    <div className="line crumbs-line">
      {crumb ? <nav className="crumbs" aria-label={t('shell.where')}>
        <button type="button" className="crumb" onClick={crumb.back}><Icon name="back" size={20} />{crumb.label}</button>
        <ChevronRight className="mu" size={18} aria-hidden="true" />
      </nav> : lead}
      <h1 className="grow">{title}</h1>
      {end}
    </div>
    {children}
  </div>;
}

/** A square to press: what it is, and what it is set to now. */
export function Tile({ icon, tint, title, value, onPress }: { icon: Mark; tint?: Tint; title: string; value?: ReactNode; onPress: () => void }) {
  return <button type="button" className="card tile" onClick={onPress}>
    <Badge icon={icon} {...(tint ? { tint } : {})} />
    <span className="tile-words"><b>{title}</b>{value ? <span className="sm mu">{value}</span> : null}</span>
  </button>;
}

/** Puts one moving mark behind whichever child matches; it slides, not jumps. */
export function useSlide<E extends HTMLElement>(selector: string, at: unknown) {
  const box = useRef<E | null>(null);
  useLayoutEffect(() => {
    const host = box.current;
    if (!host) return undefined;
    const fit = (): void => {
      const on = host.querySelector<HTMLElement>(selector);
      host.style.setProperty('--slide-on', on ? '1' : '0');
      if (!on) return;
      host.style.setProperty('--slide-x', `${on.offsetLeft}px`);
      host.style.setProperty('--slide-y', `${on.offsetTop}px`);
      host.style.setProperty('--slide-w', `${on.offsetWidth}px`);
      host.style.setProperty('--slide-h', `${on.offsetHeight}px`);
    };
    fit();
    // It is simply there at first; only a change makes it slide.
    const timer = window.setTimeout(() => { host.dataset.ready = 'true'; }, 60);
    const watch = new ResizeObserver(fit);
    watch.observe(host);
    return () => { window.clearTimeout(timer); watch.disconnect(); };
  }, [selector, at]);
  return box;
}

/** Rows under one plain heading. `span` takes the whole width; `two` also pairs its rows there. */
export function Group({ title, hint, end, span, two, children }: { title?: string; hint?: string; end?: ReactNode; span?: boolean; two?: boolean; children: ReactNode }) {
  const t = useWords();
  return <section className="group" data-span={span || two || undefined} data-two={two || undefined}>
    {title ? <div className="line group-head"><h2>{title}</h2>{hint ? <Hint text={hint} t={t} /> : null}<span className="grow" />{end}</div> : null}
    <div className="card rows">{children}</div>
  </section>;
}

/** A few answers of which one holds; the mark slides to it. */
export function Choice<T extends string>({ label, value, options, onPick, small, disabled }: { label: string; value: T; options: readonly { readonly id: T; readonly label: string; readonly icon?: Glyph }[]; onPick: (id: T) => void; small?: boolean; disabled?: boolean }) {
  const box = useSlide<HTMLDivElement>('[aria-checked=true]', value);
  return <div className="choice slide" data-small={small || undefined} role="radiogroup" aria-label={label} ref={box}>{options.map(({ icon: Icon, ...option }) => (
    <button key={option.id} type="button" role="radio" disabled={disabled} aria-checked={option.id === value} {...(Icon ? { 'aria-label': option.label, title: option.label } : {})} onClick={() => onPick(option.id)}>{Icon ? <Icon size={18} aria-hidden="true" /> : option.label}</button>
  ))}</div>;
}

export interface MenuItem { readonly icon: Glyph; readonly label: string; readonly danger?: boolean; readonly disabled?: boolean; readonly onPick: () => void }

/** The "..." button: what is needed now and then, out of the way until then. */
export function More({ label, items }: { label: string; items: readonly MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (event: Event): void => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    const gone = openLayer(() => setOpen(false));
    document.addEventListener('keydown', away);
    return () => { gone(); document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', away); };
  }, [open]);
  return <span className="more" ref={box}>
    <button type="button" className="btn-icon more-button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((now) => !now)}><MoreHorizontal size={22} aria-hidden="true" /></button>
    {open ? <span className="menu card" role="menu">{items.map(({ icon: Icon, ...item }) => (
      <button key={item.label} type="button" role="menuitem" disabled={item.disabled} className={item.danger ? 'tone-bad' : undefined} onClick={() => { setOpen(false); item.onPick(); }}><Icon size={18} aria-hidden="true" />{item.label}</button>
    ))}</span> : null}
  </span>;
}

/** Where a copy is kept. One copy in two places is still one line; `words` says where aloud. */
export function Places({ here, cloud, store, words }: { here: boolean; cloud: boolean; store: R2ConnectionMode | null; words: string }) {
  const mark = storeMark(store);
  const Shape = typeof mark === 'string' ? null : mark;
  return <span className="places" role="img" aria-label={words} title={words}>
    {cloud ? typeof mark === 'string' ? <Logo id={mark} size={18} /> : Shape ? <Shape size={16} aria-hidden="true" /> : null : null}{here ? <Smartphone size={16} aria-hidden="true" /> : null}
  </span>;
}

/** Signing in somewhere else: their name, their mark, on a plain button. */
export function SignInButton({ brand, children, onClick, disabled }: { brand: BrandId; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="btn btn-big btn-full sign-in" disabled={disabled} onClick={onClick}><Logo id={brand} size={brand === 'cloudflare' ? 28 : 22} />{children}</button>;
}

export function Meter({ percent, tone }: { percent: number; tone?: 'bad' }) {
  return <div className="meter" data-tone={tone}><i style={{ width: `${Math.min(100, Math.max(2, percent))}%` }} /></div>;
}

export function Done({ children }: { children: ReactNode }) {
  return <span className="done tone-ok"><Check size={16} aria-hidden="true" />{children}</span>;
}

