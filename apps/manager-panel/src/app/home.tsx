import type { Place } from './shell.js';
import { Page } from './kit.js';
import { useManager } from './manager.js';

export function HomeScreen({ go: _go }: { go: (place: Place) => void }) {
  const { t } = useManager();
  return <Page t={t} title={t('shell.home')}>{null}</Page>;
}
