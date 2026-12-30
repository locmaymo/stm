import { Page } from './kit.js';
import { useManager } from './manager.js';

export function DataScreen() {
  const { t } = useManager();
  return <Page t={t} title={t('shell.data')}>{null}</Page>;
}
