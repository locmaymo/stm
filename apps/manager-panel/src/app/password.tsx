import { Sheet } from './kit.js';
import { useManager } from './manager.js';

/** Setting the password that opens STM from other machines, or changing it. */
export function PasswordSheet({ onClose, onSaved: _onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const { t } = useManager();
  return <Sheet t={t} title={t('password.title')} onClose={onClose}>{null}</Sheet>;
}

/** The PIN that opens SillyTavern from other machines. */
export function PinSheet({ onClose, onSaved: _onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const { t } = useManager();
  return <Sheet t={t} title={t('password.pinTitle')} onClose={onClose}>{null}</Sheet>;
}
