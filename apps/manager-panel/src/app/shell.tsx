/**
 * The console once somebody is in it: the four places, the pages behind them,
 * and SillyTavern itself over everything.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Blocks, Database, House, SlidersHorizontal } from 'lucide-react';
import { AccessScreen } from './access.js';
import { AdvancedScreen } from './advanced.js';
import { ChatScreen } from './chat.js';
import { DataScreen } from './data.js';
import { ExtrasScreen } from './extras.js';
import { HomeScreen } from './home.js';
import { Mark } from './kit.js';
import { LogsScreen } from './logs.js';
import { MachineScreen } from './machine.js';
import { useManager, useResource } from './manager.js';
import { CrumbContext, useSlide, type Crumb } from './parts.js';
import { SettingsScreen } from './settings.js';
import { StatsScreen } from './stats.js';
import { TuneScreen } from './tune.js';
import { WelcomeScreen } from './welcome.js';

const TABS = [
  { id: 'home', label: 'shell.home', icon: House },
  { id: 'data', label: 'shell.data', icon: Database },
  { id: 'extras', label: 'shell.extras', icon: Blocks },
  { id: 'settings', label: 'shell.settings', icon: SlidersHorizontal },
] as const;
type Tab = (typeof TABS)[number]['id'];
/** The pages behind the main places, and which one each belongs to. */
const BEHIND = { access: 'home', logs: 'home', chat: 'home', stats: 'extras', tune: 'settings', machine: 'settings', advanced: 'settings' } as const satisfies Record<string, Tab>;
type Behind = keyof typeof BEHIND;
export type Place = Tab | Behind;

function isTab(place: Place): place is Tab { return TABS.some((tab) => tab.id === place); }
/** How long an installed SillyTavern gets to begin starting before the console opens without it. */
const STARTS_WITHIN_MS = 6000;

function placeFromHash(): Place {
  const name = window.location.hash.slice(1);
  return TABS.find((tab) => tab.id === name)?.id ?? (name in BEHIND ? name as Behind : 'home');
}

/** Where we are, held in the address so the phone's back button works. */
export function usePlace(): readonly [Place, (place: Place) => void] {
  const [place, setPlace] = useState(placeFromHash);
  useEffect(() => {
    const changed = (): void => setPlace(placeFromHash());
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const go = useCallback((next: Place) => { if (next !== placeFromHash()) window.location.hash = next; window.scrollTo(0, 0); }, []);
  return [place, go];
}

export function Shell() {
  const { t, status } = useManager();
  const installed = useResource('installations');
  const [place, go] = usePlace();
  const ready = installed ? installed.installations.some((item) => item.status === 'ready') : null;
  const process = status?.process.status ?? null;
  const working = Boolean(status?.install);

  // A page behind the main places goes back to the one it was opened from.
  const [tab, setTab] = useState<Tab>(() => isTab(place) ? place : BEHIND[place]);
  useEffect(() => { if (isTab(place)) setTab(place); }, [place]);
  const crumb = useMemo<Crumb | null>(() => isTab(place) ? null : { label: t(`shell.${tab}`), back: () => go(tab) }, [go, place, t, tab]);

  // The first screens stay until the reader leaves them: the last one opens
  // SillyTavern and offers a place to back up to. They step aside by themselves
  // only when there is something to see here instead.
  const [welcoming, setWelcoming] = useState(false);
  const nav = useSlide<HTMLElement>('[aria-current=page]', `${isTab(place) ? place : tab}:${place === 'chat'}:${Boolean(status)}:${ready}:${welcoming}`);
  useEffect(() => {
    if (ready === false) { setWelcoming(true); return undefined; }
    if (!welcoming || ready === null || working || process === 'starting') return undefined;
    if (process === 'running') return undefined;
    if (process === 'error') { setWelcoming(false); return undefined; }
    const timer = window.setTimeout(() => setWelcoming(false), STARTS_WITHIN_MS);
    return () => window.clearTimeout(timer);
  }, [process, ready, welcoming, working]);

  // SillyTavern stays loaded behind the console, so coming back to it is not a
  // reload and does not lose what was being typed.
  const [chatKept, setChatKept] = useState(false);
  useEffect(() => {
    if (place === 'chat') setChatKept(true);
    else if (process !== 'running') setChatKept(false);
  }, [place, process]);

  // Until the manager has said what is installed there is nothing true to draw.
  if (!installed || !status) return null;
  // Nothing to run yet: the only things to do are to begin, or to bring data in.
  if (!ready || welcoming) return <WelcomeScreen onDone={() => setWelcoming(false)} />;

  const at = isTab(place) ? place : tab;
  return <>
    {place === 'chat' || chatKept ? <ChatScreen active={place === 'chat'} onLeave={() => go('home')} /> : null}
    {place === 'chat' ? null : <>
      <nav className="nav slide" aria-label={t('shell.main')} ref={nav}>
        <span className="nav-brand"><Mark />STM</span>
        {TABS.map(({ id, label, icon: Glyph }) => <button key={id} type="button" aria-current={at === id ? 'page' : undefined} onClick={() => go(id)}><Glyph size={22} aria-hidden="true" />{t(label)}</button>)}
        <span className="nav-foot sm mu">STM {__STM_VERSION__}</span>
      </nav>
      <main className="screen"><CrumbContext.Provider value={crumb}>
        {place === 'data' ? <DataScreen />
          : place === 'access' ? <AccessScreen />
          : place === 'logs' ? <LogsScreen />
          : place === 'extras' ? <ExtrasScreen go={go} />
          : place === 'stats' ? <StatsScreen />
          : place === 'settings' ? <SettingsScreen go={go} />
          : place === 'tune' ? <TuneScreen />
          : place === 'machine' ? <MachineScreen />
          : place === 'advanced' ? <AdvancedScreen />
          : <HomeScreen go={go} />}
      </CrumbContext.Provider></main>
    </>}
  </>;
}
