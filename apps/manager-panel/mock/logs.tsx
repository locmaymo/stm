import { Page } from '../src/app/kit.js';
import { t } from './ui.js';

/** The log itself, for the page and for the panel inside SillyTavern. */
export function LogLines() { return <p>...</p>; }
export function Logs() { return <Page t={t} title="Logs"><LogLines /></Page>; }
