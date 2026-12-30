import type { Place } from './shell.js';
import { Page } from './kit.js';
import { useManager } from './manager.js';

export function SettingsScreen({ go: _go }: { go: (place: Place) => void }) {
  const { t } = useManager();
  return <Page t={t} title={t('shell.settings')}>{null}</Page>;
}
