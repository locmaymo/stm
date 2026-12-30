import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { Sheet } from './kit.js';

/** Placeholder for the terms sheet implemented in a sibling batch. */
export function LegalSheet({ onClose, t }: { onClose: () => void; t: Translate; locale: LocaleCode }) {
  return <Sheet t={t} title={t('legal.title')} onClose={onClose}>{null}</Sheet>;
}
