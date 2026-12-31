import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Gate } from './app/gate.js';
import { closeTopSheet } from './app/kit.js';
import { CloudflareReturn } from './cloudflare-return.js';
import { cloudflareReturn, isReturnWindow } from './oauth.js';
import { browserEnvironment, browserStorage, isDark, readPreferences } from './preferences.js';
import './styles.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Panel root is missing');
}

/*
 * A window opened to take a Cloudflare sign-in and bring it back.
 *
 * Decided here rather than inside the console, because the console is what it
 * must not become: Cloudflare returns to this manager, and left alone this
 * window would load a second signed-in console while the one the reader is
 * looking at - in a frame somewhere, which is why a window was needed at all -
 * carried on showing the sign-in screen. See oauth.ts.
 */
const returned = cloudflareReturn(window.location.search);
const returning = isReturnWindow(returned, window) ? returned : null;

// That window is not the console, which is what usually settles the theme and
// the language, so it settles them here instead.
const chrome = returning ? readPreferences(browserStorage(), browserEnvironment()) : null;
if (chrome) {
  document.documentElement.classList.toggle('dark', isDark(chrome.theme, browserEnvironment()));
  document.documentElement.lang = chrome.locale;
}

// The Android app's Back button: what is open here closes before the page is left.
(window as Window & { stmBack?: () => boolean }).stmBack = closeTopSheet;

// Whether the person is moving about with keys, which is when a focus ring helps.
window.addEventListener('keydown', (event) => {
  if (event.key === 'Tab' || event.key.startsWith('Arrow')) document.documentElement.dataset.keys = '';
}, true);
window.addEventListener('pointerdown', () => { delete document.documentElement.dataset.keys; }, true);

createRoot(root).render(
  <StrictMode>
    {returning
      ? <CloudflareReturn outcome={returning.outcome} locale={chrome?.locale ?? 'en'} app={returning.app} />
      : <Gate />}
  </StrictMode>,
);

/*
 * Take the boot screen away once there is something behind it.
 *
 * Two frames, not one: the first is the frame this render is committed in, and
 * the second is the one it is painted in. Removing the screen any earlier
 * shows the empty page it was put there to cover.
 */
const boot = document.getElementById('boot');
if (boot) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    boot.dataset.done = 'true';
    window.setTimeout(() => boot.remove(), 220);
  }));
}
