import { useManager } from './manager.js';
import { Page } from './parts.js';

export function MachineScreen() {
  const { t } = useManager();
  return <Page title={t('machineview.title')}>{null}</Page>;
}
