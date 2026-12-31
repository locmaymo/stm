import { randomInt, timingSafeEqual } from 'node:crypto';

/** No 0/O or 1/I/L: the code is read off one screen and typed into another. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const LENGTH = 12;

export const RECOVERY_CODE_MS = 15 * 60 * 1000;
/** How soon the same code is printed again, so asking cannot flood the log. */
const REPRINT_MS = 10 * 1000;

function normalize(value: string): string {
  return value.toUpperCase().replace(/[^0-9A-Z]/gu, '');
}

/**
 * The one-time code that lets somebody who forgot the password set a new one.
 *
 * It goes to the process output and nowhere else, so holding it means being
 * able to read the host's log, which is the host owner. Anybody may ask for
 * one: asking again while it lives prints the same code, and wrong guesses do
 * not use it up, so a stranger can neither guess it (31^12) nor take it away
 * from the owner. It never goes through the console's own log, which is kept,
 * shown in the panel and put into reports.
 */
export class RecoveryCode {
  private live: { readonly code: string; readonly expiresAt: number; printedAt: number } | null = null;
  private readonly print: (line: string) => void;
  private readonly now: () => number;

  public constructor(options: { readonly print: (line: string) => void; readonly now?: () => number }) {
    this.print = options.print;
    this.now = options.now ?? Date.now;
  }

  public ask(): void {
    const now = this.now();
    if (!this.live || this.live.expiresAt <= now) {
      const code = Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]!).join('');
      this.live = { code, expiresAt: now + RECOVERY_CODE_MS, printedAt: Number.NEGATIVE_INFINITY };
    }
    if (now - this.live.printedAt < REPRINT_MS) return;
    this.live.printedAt = now;
    const minutes = Math.max(1, Math.round((this.live.expiresAt - now) / 60_000));
    this.print(`[setup] STM password reset code: ${this.live.code.match(/.{4}/gu)!.join('-')} (works once, for ${minutes} minutes)`);
  }

  public matches(supplied: string): boolean {
    if (!this.live || this.live.expiresAt <= this.now()) return false;
    const given = Buffer.from(normalize(supplied));
    const wanted = Buffer.from(this.live.code);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  /** Take the code. False when somebody else used it a moment earlier. */
  public use(supplied: string): boolean {
    if (!this.matches(supplied)) return false;
    this.live = null;
    return true;
  }
}
