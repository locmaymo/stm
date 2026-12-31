import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Bell, Blocks, Database, House, SlidersHorizontal } from 'lucide-react';
import { Mark, TalkHost } from '../src/app/kit.js';
import '../src/styles.css';
import '../src/app/app.css';
import './mock.css';
import './tavern.css';
import './motion.css';
import { Home } from './home.js';
import { Data } from './data.js';
import { Extras, Stats } from './extras.js';
import { Settings, Advanced, Machine, Tune } from './settings.js';
import { Connect } from './connect.js';
import { Logs } from './logs.js';
import { Inside } from './inside.js';
import { Welcome } from './welcome.js';
import { t, useSlide } from './ui.js';
import { TAB_NAMES, useWorld, WorldHost, type Tab } from './world.js';

const TABS = [
  { id: 'home', icon: House },
  { id: 'data', icon: Database },
  { id: 'extras', icon: Blocks },
  { id: 'settings', icon: SlidersHorizontal },
] as const satisfies readonly { id: Tab; icon: typeof Bell }[];

function Screen() {
  const { place } = useWorld();
  switch (place.page) {
    case 'logs': return <Logs />;
    case 'stats': return <Stats />;
    case 'connect': return <Connect />;
    case 'tune': return <Tune />;
    case 'advanced': return <Advanced />;
    case 'machine': return <Machine />;
    default:
  }
  switch (place.tab) {
    case 'data': return <Data />;
    case 'extras': return <Extras />;
    case 'settings': return <Settings />;
    default: return <Home />;
  }
}

/** States of the mock-up that would take a while to reach by hand. */
function Demo() {
  const world = useWorld();
  const [open, setOpen] = useState(false);
  const pick = (run: () => void) => () => { setOpen(false); run(); };
  return <div className="demo" data-over={world.place.welcome || undefined}>
    {open ? <div className="card demo-list">
      <button type="button" onClick={pick(() => world.welcome())}>Người mới, chưa cài gì</button>
      <button type="button" onClick={pick(() => { world.go('home'); world.set({ run: 'running', version: '1.20.1', progress: null, store: 'drive', autoBackup: true }); })}>Đang chạy bình thường</button>
      <button type="button" onClick={pick(() => { world.go('home'); world.set({ run: 'stopped' }); })}>SillyTavern đã dừng</button>
      <button type="button" onClick={pick(() => { world.go('home'); world.set({ store: null, copies: world.copies.map((copy) => ({ ...copy, cloud: false, here: true })) }); })}>Chưa nối kho lưu trữ</button>
      <button type="button" onClick={pick(() => world.set({ dark: !world.dark }))}>{world.dark ? 'Giao diện sáng' : 'Giao diện tối'}</button>
    </div> : null}
    <button type="button" aria-expanded={open} onClick={() => setOpen((now) => !now)}>Bản xem thử, đổi tình huống</button>
  </div>;
}

function App() {
  const { place, go, dark } = useWorld();
  useEffect(() => { document.documentElement.classList.toggle('dark', dark); }, [dark]);
  const nav = useSlide<HTMLElement>('[aria-current=page]', `${place.tab}${place.welcome}`);
  if (place.welcome) return <><Welcome /><Demo /></>;
  return <>
    <nav className="nav slide" aria-label="STM" ref={nav}>
      <span className="nav-brand"><Mark size={34} />STM</span>
      {TABS.map(({ id, icon: Icon }) => <button key={id} type="button" aria-current={place.tab === id ? 'page' : undefined} onClick={() => go(id)}><Icon size={22} aria-hidden="true" />{TAB_NAMES[id]}</button>)}
      <span className="nav-foot sm mu">Phiên bản {__STM_VERSION__}</span>
    </nav>
    <main className="screen"><Demo /><Screen /></main>
    {place.tavern ? <Inside /> : null}
  </>;
}

const root = document.getElementById('root');
if (!root) throw new Error('The mock-up has no root');
createRoot(root).render(<StrictMode><WorldHost><div className="stm"><TalkHost t={t}><App /></TalkHost></div></WorldHost></StrictMode>);
