import { useManager } from './manager.js';
import { Page } from './parts.js';

export function StatsScreen() {
  const { t } = useManager();
  return <Page title={t('statsview.title')}>{null}</Page>;
}
