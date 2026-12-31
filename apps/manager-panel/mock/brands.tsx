/**
 * Other people's names always come with their own mark, drawn as they drew it:
 * their colours, their shape, never tinted to match ours. The files are the
 * makers' own (or an exact copy of them); each mark belongs to its owner.
 */
import android from './brands/android.svg';
import apple from './brands/apple.svg';
import chrome from './brands/chrome.svg';
import claude from './brands/claude.svg';
import cloudflare from './brands/cloudflare.svg';
import deepseek from './brands/deepseek.svg';
import drive from './brands/drive.svg';
import gemini from './brands/gemini.svg';
import github from './brands/github.svg';
import google from './brands/google.svg';
import openai from './brands/openai.svg';
import safari from './brands/safari.svg';
import sillytavern from './brands/sillytavern.webp';
import tailscale from './brands/tailscale.svg';
import termux from './brands/termux.png';
import windows from './brands/windows.svg';

const FILES = { android, apple, chrome, claude, cloudflare, deepseek, drive, gemini, github, google, openai, safari, sillytavern, stm: './brand-mark.png', tailscale, termux, windows } as const;
export type BrandId = keyof typeof FILES;

/** Black on the makers' own pages, so white on a dark one. */
const MONO: ReadonlySet<BrandId> = new Set<BrandId>(['apple', 'github', 'openai']);

export function Logo({ id, size = 20 }: { id: BrandId; size?: number }) {
  return <img className="logo" data-brand={id} data-mono={MONO.has(id) || undefined} src={FILES[id]} alt="" width={size} height={size} draggable={false} />;
}
