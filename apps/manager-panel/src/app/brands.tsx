/**
 * Other people's names always come with their own mark, drawn as they drew it:
 * their colours, their shape, never tinted to match ours. The files are the
 * makers' own (or an exact copy of them); each mark belongs to its owner.
 *
 * STM and SillyTavern are two programs somebody looks after here, side by
 * side, so each is always shown with its own mark and never with the other's.
 */
const FILES = {
  android: '/brands/android.svg',
  apple: '/brands/apple.svg',
  chrome: '/brands/chrome.svg',
  claude: '/brands/claude.svg',
  cloudflare: '/brands/cloudflare.svg',
  deepseek: '/brands/deepseek.svg',
  drive: '/brands/drive.svg',
  gemini: '/brands/gemini.svg',
  github: '/brands/github.svg',
  google: '/brands/google.svg',
  openai: '/brands/openai.svg',
  safari: '/brands/safari.svg',
  sillytavern: '/brands/sillytavern.webp',
  stm: '/brand-mark.png',
  tailscale: '/brands/tailscale.svg',
  termux: '/brands/termux.png',
  windows: '/brands/windows.svg',
} as const;
export type BrandId = keyof typeof FILES;

/** Black on the makers' own pages, so white on a dark one. */
const MONO: ReadonlySet<BrandId> = new Set<BrandId>(['apple', 'github', 'openai']);

export function Logo({ id, size = 20 }: { id: BrandId; size?: number }) {
  return <img className="logo" data-brand={id} data-mono={MONO.has(id) || undefined} src={FILES[id]} alt="" width={size} height={size} draggable={false} />;
}
