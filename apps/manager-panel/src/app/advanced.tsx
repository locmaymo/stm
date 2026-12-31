import { useManager } from './manager.js';
import { Page } from './parts.js';

export function AdvancedScreen() {
  const { t } = useManager();
  return <Page title={t('advancedview.title')}>{null}</Page>;
}
