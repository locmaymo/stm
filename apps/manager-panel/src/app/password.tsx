/**
 * Setting or changing STM's password, and setting the 6-digit PIN that opens
 * SillyTavern from another device.
 */
import { useId, useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { Button, Field, Sheet, useTalk } from './kit.js';
import { Refusal, useManager, useResource } from './manager.js';

export const MIN_MANAGER_PASSWORD = 6;
export const MAX_MANAGER_PASSWORD = 256;
export const PIN_DIGITS = 6;

const WEAK_PINS: ReadonlySet<string> = new Set([
  '000001', '000123', '100000', '102030', '112358', '123000',
  '135790', '147258', '159753', '246802', '258369', '369258',
  '420420', '696969',
]);

export function isValidPasswordLength(password: string): boolean {
  return password.length >= MIN_MANAGER_PASSWORD && password.length <= MAX_MANAGER_PASSWORD;
}

/** Whether a 6-digit PIN is trivially guessable (repeated, stepped, or mirrored runs). */
export function isWeakPin(pin: string): boolean {
  if (!/^[0-9]{6}$/u.test(pin)) return false;
  if (WEAK_PINS.has(pin)) return true;
  // All identical digits, or a 2- or 3-digit cycle (111111, 121212, 123123).
  if (/^(\d)\1{5}$/u.test(pin) || /^(\d{2})\1{2}$/u.test(pin) || /^(\d{3})\1$/u.test(pin)) return true;
  // Two identical triples or three identical pairs (111222, 112233).
  if (/^(\d)\1\1(\d)\2\2$/u.test(pin) || /^(\d)\1(\d)\2(\d)\3$/u.test(pin)) return true;
  const digits = [...pin].map(Number);
  const step = (a: number, b: number) => (b - a + 10) % 10;
  // Straight ascending or descending run across all six digits (123456, 654321, 567890).
  const firstStep = step(digits[0]!, digits[1]!);
  if ((firstStep === 1 || firstStep === 9) && digits.every((d, i) => i === 0 || step(digits[i - 1]!, d) === firstStep)) {
    return true;
  }
  // Mirrored 3-digit run (123321, 654456, 321123).
  const mirrored = digits[0] === digits[5] && digits[1] === digits[4] && digits[2] === digits[3];
  if (mirrored && (firstStep === 1 || firstStep === 9) && step(digits[1]!, digits[2]!) === firstStep) {
    return true;
  }
  return false;
}

/** Generate a cryptographically random 6-digit PIN that is not trivially guessable. */
export function generatePin(fill?: (out: Uint32Array) => void): string {
  const random = fill ?? ((out: Uint32Array) => { globalThis.crypto.getRandomValues(out); });
  const range = 1_000_000;
  // Rejection-sample to avoid modulo bias on 32-bit unsigned integers.
  const limit = 0x100000000 - (0x100000000 % range);
  const buf = new Uint32Array(1);
  let last = '482915';
  for (let attempt = 0; attempt < 64; attempt += 1) {
    random(buf);
    const value = buf[0]!;
    if (value >= limit) continue;
    const candidate = String(value % range).padStart(PIN_DIGITS, '0');
    last = candidate;
    if (!isWeakPin(candidate)) return candidate;
  }
  return last;
}

/** Request payload for `POST /api/v1/auth/password`. */
export function buildManagerPasswordBody(options: {
  readonly password: string;
  readonly currentPassword?: string;
  readonly needsCurrent: boolean;
}): Record<string, string> {
  return {
    password: options.password,
    confirmPassword: options.password,
    ...(options.needsCurrent && options.currentPassword !== undefined ? { currentPassword: options.currentPassword } : {}),
  };
}

/** Request payload for `POST /api/v1/access/password`. */
export function buildPinBody(pin: string): { readonly password: string; readonly confirmPassword: string } {
  return { password: pin, confirmPassword: pin };
}

export interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly label: string;
  readonly revealLabel: string;
  readonly hideLabel: string;
  readonly error?: string | null;
}

/** A password field with an inline show/hide control, built on `app.css` `.field`. */
export function PasswordField({ label, revealLabel, hideLabel, error, ...input }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const errorId = useId();
  return <label className="field">
    {label}
    <span className="pw-wrap">
      <input
        {...input}
        type={visible ? 'text' : 'password'}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      <button
        type="button"
        className="pw-eye"
        tabIndex={-1}
        aria-label={visible ? hideLabel : revealLabel}
        aria-pressed={visible}
        onClick={() => setVisible((shown) => !shown)}
      >
        <EyeIcon open={visible} />
      </button>
    </span>
    {error ? <span id={errorId} className="sm tone-bad" role="alert">{error}</span> : null}
  </label>;
}

function EyeIcon({ open }: { open: boolean }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {open
      ? <>
        <path d="M10.7 5.1A10.7 10.7 0 0 1 12 5c6 0 10 7 10 7a17.6 17.6 0 0 1-2.2 3.2" />
        <path d="M6.6 6.6A17.7 17.7 0 0 0 2 12s4 7 10 7a10.4 10.4 0 0 0 5.4-1.6" />
        <path d="M14.1 14.1a3 3 0 0 1-4.2-4.2" />
        <path d="M3 3l18 18" />
      </>
      : <>
        <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z" />
        <circle cx="12" cy="12" r="3" />
      </>}
  </svg>;
}

/** Setting the password that opens STM from other machines, or changing it. */
export function PasswordSheet({ onClose, onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const { t, fromApp, call, refresh } = useManager();
  const { say, ask } = useTalk();
  const session = useResource('session');
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!session) return <Sheet t={t} title={t('password.title')} onClose={onClose}>{null}</Sheet>;

  const hasPassword = session.managerPassword === true;
  const needsCurrent = !fromApp && hasPassword;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setCurrentError(null);
    setPasswordError(null);
    if (needsCurrent && currentPassword.length === 0) {
      setCurrentError(t('password.currentRequired'));
      return;
    }
    if (!isValidPasswordLength(password)) {
      setPasswordError(t('password.tooShort'));
      return;
    }
    setBusy(true);
    try {
      await call('POST', '/api/v1/auth/password', buildManagerPasswordBody({ password, currentPassword, needsCurrent }));
      refresh('session');
      say(hasPassword ? t('password.changed') : t('password.saved'));
      onSaved?.();
      onClose();
    } catch (error: unknown) {
      const message = error instanceof Refusal ? error.message : t('kit.failed');
      if (error instanceof Refusal && error.status === 403 && needsCurrent) setCurrentError(message);
      else setPasswordError(message);
      say(message);
    } finally {
      setBusy(false);
    }
  };

  const removePassword = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await call('POST', '/api/v1/auth/password', { password: null });
      refresh('session');
      say(t('password.removed'));
      onSaved?.();
      onClose();
    } catch (error: unknown) {
      say(error instanceof Refusal ? error.message : t('kit.failed'));
    } finally {
      setBusy(false);
    }
  };

  const askRemove = () => {
    ask({
      title: t('password.removeTitle'),
      text: t('password.removeBody'),
      act: t('password.remove'),
      tone: 'bad',
      onYes: () => { void removePassword(); },
    });
  };

  return <Sheet t={t} title={hasPassword ? t('password.changeTitle') : t('password.setTitle')} onClose={onClose}>
    {!hasPassword ? <p className="mu">{t('password.why')}</p> : null}
    <form className="stack" onSubmit={(event) => { void submit(event); }}>
      {needsCurrent ? (
        <PasswordField
          label={t('password.current')}
          revealLabel={t('signin.reveal')}
          hideLabel={t('signin.hide')}
          autoComplete="current-password"
          value={currentPassword}
          error={currentError}
          disabled={busy}
          onChange={(event) => { setCurrentPassword(event.target.value); setCurrentError(null); }}
        />
      ) : null}
      <PasswordField
        label={t('password.new')}
        revealLabel={t('signin.reveal')}
        hideLabel={t('signin.hide')}
        autoComplete="new-password"
        minLength={MIN_MANAGER_PASSWORD}
        maxLength={MAX_MANAGER_PASSWORD}
        value={password}
        error={passwordError}
        disabled={busy}
        onChange={(event) => { setPassword(event.target.value); setPasswordError(null); }}
      />
      <Button type="submit" tone="go" full disabled={busy || password.length === 0}>{t('password.save')}</Button>
      {fromApp && hasPassword ? (
        <Button tone="text" full disabled={busy} onClick={askRemove}>{t('password.remove')}</Button>
      ) : null}
    </form>
  </Sheet>;
}

/** The PIN that opens SillyTavern from other machines. */
export function PinSheet({ onClose, onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const { t, call, refresh } = useManager();
  const { say } = useTalk();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (pin.length !== PIN_DIGITS) {
      setError(t('password.pinNeedSix'));
      return;
    }
    if (isWeakPin(pin)) {
      setError(t('password.pinWeak'));
      return;
    }
    setBusy(true);
    try {
      await call('POST', '/api/v1/access/password', buildPinBody(pin));
      refresh('session');
      say(t('password.pinSaved'));
      onSaved?.();
      onClose();
    } catch (error: unknown) {
      const message = error instanceof Refusal ? error.message : t('kit.failed');
      setError(message);
      say(message);
    } finally {
      setBusy(false);
    }
  };

  return <Sheet t={t} title={t('password.pinTitle')} onClose={onClose}>
    <p className="mu">{t('password.pinNote')}</p>
    <form className="stack" onSubmit={(event) => { void submit(event); }}>
      <Field
        label={t('password.pinLabel')}
        pin
        value={pin}
        error={error}
        disabled={busy}
        onChange={(event) => {
          setPin(event.target.value.replace(/[^0-9]/gu, '').slice(0, PIN_DIGITS));
          setError(null);
        }}
      />
      <Button type="submit" tone="go" full disabled={busy || pin.length === 0}>{t('password.save')}</Button>
      <Button
        tone="text"
        full
        disabled={busy}
        onClick={() => { setPin(generatePin()); setError(null); }}
      >
        {t('password.pinRandom')}
      </Button>
    </form>
  </Sheet>;
}
