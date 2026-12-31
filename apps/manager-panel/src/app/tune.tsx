import { useManager } from './manager.js';
import { Page } from './parts.js';

export function TuneScreen() {
  const { t } = useManager();
  return <Page title={t('tuneview.title')}>{null}</Page>;
}
