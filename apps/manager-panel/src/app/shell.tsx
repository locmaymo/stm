/**
 * The console once somebody is in it: the three places, the pages behind them,
 * and SillyTavern itself over everything.
 */
import { useCallback, useEffect, useState } from 'react';
import { AccessScreen } from './access.js';
import { ChatScreen } from './chat.js';
import { DataScreen } from './data.js';
import { HomeScreen } from './home.js';
import { Icon, Mark } from './kit.js';
import { LogsScreen } from './logs.js';
import { useManager, useResource } from './manager.js';
import { SettingsScreen } from './settings.js';
import { WelcomeScreen } from './welcome.js';

export type Place = 'home' | 'data' | 'access' | 'settings' | 'logs' | 'chat';
const PLACES: readonly Place[] = ['home', 'data', 'access', 'settings', 'logs', 'chat'];
const TABS = [{ id: 'home', label: 'shell.home' }, { id: 'data', label: 'shell.data' }, { id: 'settings', label: 'shell.settings' }] as const;

function placeFromHash(): Place {
  const name = window.location.hash.slice(1);
  return PLACES.find((place) => place === name) ?? 'home';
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

  // Until the manager has said what is installed there is nothing true to draw.
  if (!installed || !status) return <div className="stm" role="status" aria-busy="true" />;
  // Nothing to run yet: the only things to do are to begin, or to bring data in.
  if (!installed.installations.some((item) => item.status === 'ready')) return <div className="stm"><WelcomeScreen /></div>;

  const at = place === 'access' ? 'home' : place === 'logs' ? 'settings' : place;
  return <div className="stm" data-place={place}>
    {place === 'chat' ? <ChatScreen onLeave={() => go('home')} /> : <>
      <nav className="nav" aria-label={t('shell.main')}>
        <div className="nav-brand"><Mark />STM</div>
        {TABS.map((tab) => <button key={tab.id} type="button" aria-current={at === tab.id ? 'page' : undefined} onClick={() => go(tab.id)}><Icon name={tab.id} />{t(tab.label)}</button>)}
      </nav>
      <main className="screen">
        {place === 'home' ? <HomeScreen go={go} /> : null}
        {place === 'data' ? <DataScreen /> : null}
        {place === 'access' ? <AccessScreen back={() => go('home')} /> : null}
        {place === 'settings' ? <SettingsScreen go={go} /> : null}
        {place === 'logs' ? <LogsScreen back={() => go('settings')} /> : null}
      </main>
    </>}
  </div>;
}
