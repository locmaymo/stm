import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, Cloud, Languages, LifeBuoy, LogOut, Maximize2, Palette, Pencil, Power, RefreshCw, ScrollText, Search, Zap } from 'lucide-react';
import { Bar, Button, Field, Icon, Mark as StmMark, useTalk } from '../src/app/kit.js';
import seraphina from './assets/seraphina.webp';
import tavern from './assets/tavern.webp';
import { LogLines } from './logs.js';
import { Logo } from './brands.js';
import { Line, storeMark, SwitchLine, type Glyph, type Mark } from './ui.js';
import { useWorld } from './world.js';

const SIZE = 48;
const MARGIN = 8;
/** Moved less than this, a press is a tap. */
const DRAG = 6;
/** Left alone this long, the button slips into the edge. */
const IDLE_MS = 4000;
interface Spot { readonly side: 'left' | 'right'; readonly y: number }

/** STM's mark over SillyTavern: drag it anywhere, it holds to the nearest side. */
function Fab({ open, onTap }: { open: boolean; onTap: () => void }) {
  const [spot, setSpot] = useState<Spot>({ side: 'right', y: 0.62 });
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
  const [tucked, setTucked] = useState(false);
  const [touched, setTouched] = useState(0);
  const press = useRef<{ dx: number; dy: number; x: number; y: number; moved: boolean } | null>(null);
  const swallow = useRef(false);
  useEffect(() => {
    const fit = (): void => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  useEffect(() => {
    setTucked(false);
    if (open || drag) return undefined;
    const timer = window.setTimeout(() => setTucked(true), IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [open, drag, touched]);
  const within = (value: number, room: number): number => Math.min(room - SIZE - MARGIN, Math.max(MARGIN, value));
  const rest = { left: spot.side === 'left' ? MARGIN : size.width - SIZE - MARGIN, top: within(spot.y * size.height - SIZE / 2, size.height) };
  const at = drag ?? rest;
  const down = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    press.current = { dx: event.clientX - at.left, dy: event.clientY - at.top, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const now = press.current;
    if (!now || (!now.moved && Math.hypot(event.clientX - now.x, event.clientY - now.y) < DRAG)) return;
    now.moved = true;
    setDrag({ left: within(event.clientX - now.dx, size.width), top: within(event.clientY - now.dy, size.height) });
  };
  const up = (): void => {
    const now = press.current;
    press.current = null;
    if (!now?.moved || !drag) return;
    swallow.current = true;
    window.setTimeout(() => { swallow.current = false; }, 0);
    setSpot({ side: drag.left + SIZE / 2 < size.width / 2 ? 'left' : 'right', y: (drag.top + SIZE / 2) / size.height });
    setDrag(null);
  };
  return <button type="button" className="fab" data-side={spot.side} data-tucked={tucked} data-drag={drag !== null} style={{ left: at.left, top: at.top } as CSSProperties} aria-label="Mở bảng điều khiển STM"
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerEnter={(event) => { if (event.pointerType === 'mouse') setTouched((count) => count + 1); }} onFocus={() => setTouched((count) => count + 1)}
    onClick={() => { if (!swallow.current) onTap(); }}><img src="./brand-mark.png" alt="" draggable={false} /></button>;
}

const PROMPTS = [
  { id: 'p1', name: 'Main Prompt', vi: 'Prompt chính', text: 'Write {{char}}’s next reply in a fictional chat between {{char}} and {{user}}.', textVi: 'Viết câu trả lời tiếp theo của {{char}} trong đoạn chat hư cấu giữa {{char}} và {{user}}.', on: true },
  { id: 'p2', name: '文风：细腻描写', vi: 'Văn phong: miêu tả tinh tế', text: '注重感官细节，避免重复的句式。', textVi: 'Chú trọng chi tiết giác quan, tránh lặp lại kiểu câu.', on: true },
  { id: 'p3', name: '防止抢话', vi: 'Không nói thay người dùng', text: '不要替 {{user}} 说话或行动。', textVi: 'Không nói hay hành động thay {{user}}.', on: true },
  { id: 'p4', name: 'Post-History Instructions', vi: 'Chỉ dẫn sau lịch sử chat', text: 'Keep replies under 300 words.', textVi: 'Giữ câu trả lời dưới 300 từ.', on: false },
];

/** A prompt read in one's own language, and changed in it too. */
function PromptBody({ text, textVi, done }: { text: string; textVi: string; done: boolean }) {
  const { say } = useTalk();
  const [words, setWords] = useState(textVi);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = (): void => {
    if (draft === null) return;
    setSaving(true);
    window.setTimeout(() => { setWords(draft); setDraft(null); setSaving(false); say('Đã dịch câu bạn sửa và lưu vào preset', { undo: () => setWords(words) }); }, 900);
  };
  if (!done) return <div className="prompt-body"><p className="well mu">{text}</p></div>;
  return <div className="prompt-body">
    {draft === null ? <p className="well" style={{ fontSize: 15 }}>{words}</p> : <textarea className="prompt-edit" aria-label="Sửa bằng tiếng Việt" rows={4} value={draft} onChange={(event) => setDraft(event.target.value)} />}
    <p className="well mu">{text}</p>
    {draft === null ? <Button size="small" onClick={() => setDraft(words)}><Pencil size={16} aria-hidden="true" />Sửa bằng tiếng Việt</Button> : <div className="line">
      <Button size="small" grow onClick={() => setDraft(null)}>Bỏ</Button><Button size="small" tone="go" grow disabled={saving || draft === words} onClick={save}>{saving ? 'Đang dịch lại...' : 'Lưu vào preset'}</Button>
    </div>}
  </div>;
}

/** The prompt translator (already in STM): search a preset, read and translate it. */
function PromptsTab() {
  const [find, setFind] = useState('');
  const [state, setState] = useState<'raw' | 'busy' | 'done'>('raw');
  const [open, setOpen] = useState<string | null>(null);
  const shown = PROMPTS.filter((prompt) => `${prompt.name} ${prompt.vi} ${prompt.text} ${prompt.textVi}`.toLowerCase().includes(find.toLowerCase()));
  return <>
    <Field label="Tìm trong preset" type="search" placeholder="Tên hoặc nội dung" value={find} onChange={(event) => setFind(event.target.value)} />
    <Button tone={state === 'done' ? 'plain' : 'go'} full disabled={state === 'busy'} onClick={() => { if (state === 'done') { setState('raw'); return; } setState('busy'); window.setTimeout(() => setState('done'), 1100); }}><Languages size={19} aria-hidden="true" />{state === 'raw' ? 'Dịch sang tiếng Việt' : state === 'busy' ? 'Đang dịch...' : 'Xem lại bản gốc'}</Button>
    {state === 'busy' ? <Bar percent={null} /> : null}
    <div className="card rows">{shown.map((prompt) => <div key={prompt.id}>
      <Line title={state === 'done' ? prompt.vi : prompt.name} {...(state === 'done' ? { note: prompt.name } : prompt.on ? {} : { value: 'Đang tắt' })} onPress={() => setOpen((now) => now === prompt.id ? null : prompt.id)} />
      {open === prompt.id ? <PromptBody text={prompt.text} textVi={prompt.textVi} done={state === 'done'} /> : null}
    </div>)}</div>
    {shown.length === 0 ? <p className="center mu">Không thấy prompt nào</p> : null}
  </>;
}

function QuickTab({ onReload }: { onReload: () => void }) {
  const { closeTavern, backup, backingUp, store, extras, setExtra, pin } = useWorld();
  const { say } = useTalk();
  const full = (): void => { void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => say('Máy này không cho toàn màn hình')); };
  const acts: readonly { icon: Mark; label: string; run: () => void; disabled?: boolean }[] = [
    { icon: ArrowLeft, label: 'Về STM', run: closeTavern },
    { icon: storeMark(store ?? 's3'), label: backingUp ? 'Đang lưu...' : 'Sao lưu ngay', run: () => { backup(); say(store ? 'Đang gửi lên kho của bạn' : 'Đang lưu trên máy này'); }, disabled: backingUp },
    { icon: RefreshCw, label: 'Tải lại', run: onReload },
    { icon: Maximize2, label: 'Toàn màn hình', run: full },
    { icon: Power, label: 'Chạy lại', run: () => { say('Đang chạy lại SillyTavern'); onReload(); } },
    { icon: LifeBuoy, label: 'Mở không tiện ích', run: () => { say('Đã mở lại, tạm tắt mọi tiện ích của SillyTavern'); onReload(); } },
  ];
  return <>
    <div className="quick">{acts.map(({ icon: Glyph, label, run, disabled }) => <button key={label} type="button" disabled={disabled} onClick={run}>{typeof Glyph === 'string' ? <Logo id={Glyph} size={26} /> : <Glyph size={24} aria-hidden="true" />}{label}</button>)}</div>
    <div className="card rows">
      <SwitchLine title="Thông báo đẩy" on={extras.replies} onChange={(on) => setExtra('replies', on)} />
      <SwitchLine title="Nút nổi" hint="Bật lại trong STM, mục Tiện ích." on={extras.button} onChange={(on) => setExtra('button', on)} />
      {pin ? <Line title="Đăng xuất máy này" end={<Button size="small" onClick={() => say('Đã đăng xuất máy này')}><LogOut size={16} aria-hidden="true" />Đăng xuất</Button>} /> : null}
    </div>
  </>;
}

function SoonTab({ text }: { text: string }) {
  return <div className="card card-pad center"><b>Sắp có</b><p className="mu">{text}</p></div>;
}

/** What the mark opens. Every extra that is on brings its own tab. */
function Deck({ onClose, onReload }: { onClose: () => void; onReload: () => void }) {
  const { extras } = useWorld();
  const tabs: readonly { id: string; label: string; icon: Glyph }[] = [
    { id: 'quick', label: 'Nhanh', icon: Zap },
    ...(extras.prompts ? [{ id: 'prompts', label: 'Dịch prompt', icon: Languages }] : []),
    { id: 'theme', label: 'Giao diện', icon: Palette },
    { id: 'logs', label: 'Nhật ký', icon: ScrollText },
  ];
  const [tab, setTab] = useState('quick');
  useEffect(() => {
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return <aside className="deck" role="dialog" aria-label="Bảng điều khiển STM">
    <div className="deck-head"><StmMark size={30} /><b className="grow" style={{ fontSize: 17 }}>STM</b><button type="button" className="btn-icon" aria-label="Đóng" onClick={onClose}><Icon name="close" /></button></div>
    <div className="deck-tabs" role="tablist">{tabs.map(({ id, label, icon: Glyph }) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}><Glyph size={21} aria-hidden="true" />{label}</button>)}</div>
    <div className="deck-body">
      {tab === 'quick' ? <QuickTab onReload={onReload} /> : null}
      {tab === 'prompts' ? <PromptsTab /> : null}
      {tab === 'theme' ? <SoonTab text="Đổi màu, phông chữ, ảnh nền và bố cục khung chat ngay tại đây." /> : null}
      {tab === 'logs' ? <LogLines /> : null}
    </div>
  </aside>;
}

/** SillyTavern, full screen, with nothing of STM on it but the mark. */
export function Inside() {
  const { extras, closeTavern } = useWorld();
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  return <div className="inside">
    <img src={tavern} alt="" />
    <div className="inside-chat" key={round}>
      <div className="inside-bar" aria-hidden="true"><Zap size={20} /><Palette size={20} /><Search size={20} /><Languages size={20} /><Cloud size={20} /></div>
      <div className="inside-talk" onPointerDown={() => setOpen(false)}>
        <div><img src={seraphina} alt="" /><p><b>Seraphina</b><br /><i>Cô khẽ đặt tay lên trán bạn, hơi ấm lan ra như nắng sớm.</i> <q>Bạn tỉnh rồi. Mình đã lo lắm đấy, lúc tìm thấy bạn thì bạn đã ngất đi.</q></p></div>
        <div style={{ paddingLeft: 58 }}><p><b>Bạn</b><br />Đây là đâu vậy?</p></div>
        <div><img src={seraphina} alt="" /><p><b>Seraphina</b><br /><q>Khu rừng của mình. Ở đây bạn an toàn.</q> <i>Cô mỉm cười, đẩy về phía bạn một tách trà còn bốc khói.</i></p></div>
      </div>
      <div className="inside-send">Nhập tin nhắn...</div>
    </div>
    {extras.button ? <Fab open={open} onTap={() => setOpen((now) => !now)} /> : <div style={{ position: 'fixed', top: 60, left: 12, zIndex: 18 }}><Button size="small" onClick={closeTavern}><ArrowLeft size={17} aria-hidden="true" />Về STM</Button></div>}
    {open ? <Deck onClose={() => setOpen(false)} onReload={() => { setOpen(false); setRound((now) => now + 1); }} /> : null}
  </div>;
}
