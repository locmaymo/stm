import { Page } from './kit.js';
import { useManager } from './manager.js';

export function LogsScreen({ back }: { back: () => void }) {
  const { t } = useManager();
  return <Page t={t} title={t('logview.title')} back={back}>{null}</Page>;
}
