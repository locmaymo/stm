import { Sheet } from '../src/app/kit.js';
import { t } from './ui.js';

export function VersionSheet({ onClose }: { onClose: () => void }) { return <Sheet t={t} title="Version" onClose={onClose}>...</Sheet>; }
