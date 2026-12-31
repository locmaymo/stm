import { useManager } from './manager.js';
import { Page } from './parts.js';
import type { Place } from './shell.js';

export function ExtrasScreen({ go: _go }: { go: (place: Place) => void }) {
  const { t } = useManager();
  return <Page title={t('shell.extras')}>{null}</Page>;
}
