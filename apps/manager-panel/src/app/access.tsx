import { Page } from './kit.js';
import { useManager } from './manager.js';

export function AccessScreen({ back }: { back: () => void }) {
  const { t } = useManager();
  return <Page t={t} title={t('access.title')} back={back}>{null}</Page>;
}
