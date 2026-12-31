/**
 * What the new screens need beyond kit.tsx. Everything visual lives here or in
 * mock.css; a screen only composes.
 */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Check, ChevronRight, Cloud, MoreHorizontal, Smartphone, type LucideProps } from 'lucide-react';
import { translator } from '../src/i18n.js';
import { Hint, Switch } from '../src/app/kit.js';
import seraphina from './assets/seraphina.webp';
import tavern from './assets/tavern.webp';
import type { RunState } from './world.js';

export const t = translator('vi');
export type Glyph = ComponentType<LucideProps>;
export type Tint = 'blue' | 'green' | 'amber' | 'red' | 'grey';

/** A small coloured square with a drawing in it; one per row, never two. */
export function Badge({ icon: Icon, tint = 'blue' }: { icon: Glyph; tint?: Tint }) {
  return <span className="badge" data-tint={tint}><Icon size={20} strokeWidth={2} aria-hidden="true" /></span>;
}

/** The one kind of list line: drawing, words, and what sits at the end. */
export function Line({ icon, tint, title, note, hint, end, onPress, danger, value, soon }: {
  icon?: Glyph; tint?: Tint; title: string; note?: ReactNode; hint?: string; end?: ReactNode; onPress?: () => void; danger?: boolean; value?: ReactNode; soon?: boolean;
}) {
  return <div className="row line2" data-soon={soon || undefined}>
    {icon ? <Badge icon={icon} tint={danger ? 'red' : tint ?? 'blue'} /> : null}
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

export function SwitchLine({ on, onChange, disabled, ...line }: { icon?: Glyph; tint?: Tint; title: string; note?: ReactNode; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return <Line {...line} end={<Switch label={line.title} on={on} onChange={onChange} {...(disabled ? { disabled } : {})} />} />;
}

/** Rows under one plain heading. */
export function Group({ title, end, children }: { title?: string; end?: ReactNode; children: ReactNode }) {
  return <section className="group">
    {title ? <div className="line group-head"><h2 className="grow">{title}</h2>{end}</div> : null}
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
  const words = [here && 'máy này', cloud && 'đám mây'].filter(Boolean).join(' và ');
  return <span className="places" role="img" aria-label={`Có ở ${words}`} title={`Có ở ${words}`}>
    {cloud ? <Cloud size={16} aria-hidden="true" /> : null}{here ? <Smartphone size={16} aria-hidden="true" /> : null}
  </span>;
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
