/**
 * What the new screens need beyond kit.tsx. Everything visual lives here or in
 * mock.css; a screen only composes.
 */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Check, ChevronRight, Database, MoreHorizontal, Smartphone, type LucideProps } from 'lucide-react';
import { translator } from '../src/i18n.js';
import { Hint, Switch } from '../src/app/kit.js';
import seraphina from './assets/seraphina.webp';
import tavern from './assets/tavern.webp';
import { Logo, type BrandId } from './brands.js';
import { STORES, useWorld, type RunState, type StoreKind } from './world.js';

export const t = translator('vi');
export type Glyph = ComponentType<LucideProps>;
export type Mark = Glyph | BrandId;
export type Tint = 'blue' | 'green' | 'amber' | 'red';

/** How large each maker's mark sits in the square; one that is a square itself fills it. */
const FIT: Partial<Record<BrandId, number>> = { tailscale: 40, stm: 38, sillytavern: 34, termux: 36, cloudflare: 28 };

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
export function storeMark(store: StoreKind): Mark {
  return store === 'drive' ? 'drive' : store === 'r2' ? 'cloudflare' : Database;
}

/** The one kind of list line: drawing, words, and what sits at the end. */
export function Line({ icon, tint, title, note, hint, end, onPress, danger, value, soon }: {
  icon?: Mark; tint?: Tint; title: string; note?: ReactNode; hint?: string; end?: ReactNode; onPress?: () => void; danger?: boolean; value?: ReactNode; soon?: boolean;
}) {
  return <div className="row line2" data-soon={soon || undefined}>
    {icon ? <Badge icon={icon} {...(danger ? { tint: 'red' as const } : tint ? { tint } : {})} /> : null}
    <span className="line2-words">
      {onPress ? <button type="button" className={`row-press line2-title${danger ? ' tone-bad' : ''}`} onClick={onPress}>{title}</button> : <span className="line2-title">{title}</span>}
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

/** Rows under one plain heading. */
export function Group({ title, hint, end, children }: { title?: string; hint?: string; end?: ReactNode; children: ReactNode }) {
  return <section className="group">
    {title ? <div className="line group-head"><h2>{title}</h2>{hint ? <Hint text={hint} t={t} /> : null}<span className="grow" />{end}</div> : null}
    <div className="card rows">{children}</div>
  </section>;
}

export function Choice<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: readonly { readonly id: T; readonly label: string }[]; onPick: (id: T) => void }) {
  return <div className="choice" role="radiogroup" aria-label={label}>{options.map((option) => (
    <button key={option.id} type="button" role="radio" aria-checked={option.id === value} onClick={() => onPick(option.id)}>{option.label}</button>
  ))}</div>;
}

export interface MenuItem { readonly icon: Glyph; readonly label: string; readonly danger?: boolean; readonly onPick: () => void }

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
    document.addEventListener('keydown', away);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', away); };
  }, [open]);
  return <span className="more" ref={box}>
    <button type="button" className="btn-icon more-button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((now) => !now)}><MoreHorizontal size={22} aria-hidden="true" /></button>
    {open ? <span className="menu card" role="menu">{items.map(({ icon: Icon, ...item }) => (
      <button key={item.label} type="button" role="menuitem" className={item.danger ? 'tone-bad' : undefined} onClick={() => { setOpen(false); item.onPick(); }}><Icon size={18} aria-hidden="true" />{item.label}</button>
    ))}</span> : null}
  </span>;
}

/** Where a copy is kept. One copy in two places is still one line. */
export function Places({ here, cloud }: { here: boolean; cloud: boolean }) {
  const { store } = useWorld();
  const words = [cloud && (store ? STORES[store].name : 'kho lưu trữ'), here && 'máy này'].filter(Boolean).join(' và ');
  const mark = storeMark(store ?? 'drive');
  const Shape = typeof mark === 'string' ? null : mark;
  return <span className="places" role="img" aria-label={`Có ở ${words}`} title={`Có ở ${words}`}>
    {cloud ? typeof mark === 'string' ? <Logo id={mark} size={18} /> : Shape ? <Shape size={16} aria-hidden="true" /> : null : null}{here ? <Smartphone size={16} aria-hidden="true" /> : null}
  </span>;
}

/** Signing in somewhere else: their name, their mark, on a plain button. */
export function SignInButton({ brand, children, onClick }: { brand: BrandId; children: ReactNode; onClick: () => void }) {
  return <button type="button" className="btn btn-big btn-full sign-in" onClick={onClick}><Logo id={brand} size={brand === 'cloudflare' ? 28 : 22} />{children}</button>;
}

export function Meter({ percent, tone }: { percent: number; tone?: 'bad' }) {
  return <div className="meter" data-tone={tone}><i style={{ width: `${Math.min(100, Math.max(2, percent))}%` }} /></div>;
}

export function Done({ children }: { children: ReactNode }) {
  return <span className="done tone-ok"><Check size={16} aria-hidden="true" />{children}</span>;
}

/**
 * SillyTavern as it looks now: its own wallpaper and the last chat. The lamps
 * are lit while it runs and go out when it stops.
 */
export function TavernPicture({ run, tall }: { run: RunState; tall?: boolean }) {
  return <span className="tavern" data-run={run} data-tall={tall || undefined} aria-hidden="true">
    <img className="tavern-wall" src={tavern} alt="" />
    <span className="tavern-chat">
      <span className="tavern-bar">{Array.from({ length: 8 }, (_, index) => <i key={index} />)}</span>
      <span className="tavern-line"><img src={seraphina} alt="" /><span><b>Seraphina</b><em>Cô khẽ đặt tay lên trán bạn.</em> “Bạn tỉnh rồi. Mình đã lo lắm đấy.”</span></span>
      <span className="tavern-line tavern-me"><span><b>Bạn</b>Đây là đâu vậy?</span></span>
      <span className="tavern-line"><img src={seraphina} alt="" /><span><b>Seraphina</b>“Khu rừng của mình. Ở đây bạn an toàn.”</span></span>
      <span className="tavern-input" />
    </span>
    <span className="tavern-glow" />
  </span>;
}
