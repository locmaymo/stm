import type { EntryScreen } from '../auth-entry.js';
import type { Translate } from '../i18n.js';
import type { Preferences } from '../preferences.js';

/** In front of the console: the password, setting the first one, or what to do instead. */
export function SignInScreen(_props: { t: Translate; mode: EntryScreen; signedOut: boolean; preferences: Preferences; onPreferencesChange: (update: Partial<Preferences>) => void; onSignedIn: (csrfToken: string) => void }) {
  return <div className="stm" />;
}
