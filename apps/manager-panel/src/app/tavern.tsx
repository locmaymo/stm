/**
 * SillyTavern's own first page, drawn small: same places, same sizes, same
 * drawings, measured on a running copy. One `em` here is SillyTavern's 15px.
 *
 * The wallpaper, the colours and who is in Recent Chats are the reader's own.
 * The words are covered by bars: the picture says "this is your SillyTavern",
 * it does not put somebody's chats on the home screen. Nothing of a chat is
 * read to draw it; see preview.ts on the manager.
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { apiFetch } from '../session.js';
import { TAVERN_ICONS, type TavernIcon } from './tavern-icons.js';

export type TavernRun = 'missing' | 'installing' | 'stopped' | 'starting' | 'running' | 'stopping';

interface PreviewManifest {
  readonly background: string | null;
  readonly theme: { readonly text: string | null; readonly quote: string | null; readonly tint: string | null; readonly border: string | null; readonly chatWidth: number | null } | null;
  readonly recent: readonly { readonly name: string; readonly avatar: string | null; readonly at: string }[];
}

const NOTHING: PreviewManifest = { background: null, theme: null, recent: [] };

/** A picture out of the profile, or what SillyTavern itself starts with. */
function useImage(kind: 'background' | 'avatar', name: string | null, otherwise: string): string {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    setSource(null);
    if (name === null) return undefined;
    const controller = new AbortController();
    let made: string | null = null;
    void apiFetch(`/api/v1/preview/image?kind=${kind}&name=${encodeURIComponent(name)}`, { credentials: 'same-origin', signal: controller.signal })
      .then(async (response) => response.ok ? await response.blob() : null)
      .then((bytes) => {
        if (!bytes || controller.signal.aborted) return;
        made = URL.createObjectURL(bytes);
        setSource(made);
      })
      .catch(() => undefined);
    // Handed back, or the tab holds every wallpaper it has drawn until reload.
    return () => { controller.abort(); if (made) URL.revokeObjectURL(made); };
  }, [kind, name]);
  return source ?? otherwise;
}

function Fa({ id }: { id: TavernIcon }) {
  const [width, path] = TAVERN_ICONS[id];
  return <svg className="tv-fa" viewBox={`0 0 ${width} 512`} style={{ width: `${width / 512}em` }} aria-hidden="true"><path fill="currentColor" d={path} /></svg>;
}

/** Words of the page; the picture covers exactly these. */
function T({ children }: { children: ReactNode }) {
  return <span className="tv-t">{children}</span>;
}

const TOP: readonly TavernIcon[] = ['sliders', 'plug', 'font', 'book-atlas', 'user-gear', 'panorama', 'cubes', 'face-smile', 'address-card'];

function Chip({ icon, children, dim }: { icon: TavernIcon; children?: ReactNode; dim?: boolean }) {
  return <span className="tv-chip" data-dim={dim || undefined}><Fa id={icon} />{children ? <span className="tv-chip-words"><T>{children}</T></span> : null}</span>;
}



function Recent({ name, avatar, at }: { name: string; avatar: string | null; at: string }) {
  const face = useImage('avatar', avatar, '/tavern/assistant.png');
  const day = new Date(at);
  return <div className="tv-recent">
    <img className="tv-avatar" src={face} alt="" />
    <span className="tv-info">
      <span className="tv-info-top"><span className="tv-cut"><T><b>{name}</b> – {name} - 2026-12-31 @11h 14m</T></span><small><T>{Number.isNaN(day.getTime()) ? '' : day.toLocaleDateString('en-US')}</T></small><span className="tv-mini"><Chip icon="thumbtack" /><Chip icon="pen-to-square" /><Chip icon="trash" /></span></span>
      <span className="tv-info-text"><span className="tv-two"><T>The last lines of a chat stand here, two rows of them at the most, and nothing that was really said is ever read for it.</T></span><small><Fa id="comment" /> <T>128</T></small></span>
    </span>
  </div>;
}

function Start({ version, recent }: { version: string; recent: PreviewManifest['recent'] }) {
  return <>
    <div className="tv-welcome">
      <div className="tv-title"><img src="/brands/sillytavern.webp" alt="" /><span><T>SillyTavern {version} &apos;release&apos;</T></span><Fa id="gear" /><Fa id="circle-xmark" /></div>
      <div className="tv-head"><b><T>Recent Chats</T></b><span><Chip icon="circle-question">Docs</Chip><Chip icon="github">GitHub</Chip><Chip icon="discord">Discord</Chip><i /><Chip icon="comment-dots">Temporary Chat</Chip></span></div>
      {recent.map((chat) => <Recent key={chat.name} {...chat} />)}
    </div>
    <div className="tv-mes">
      <img className="tv-avatar" src="/tavern/assistant.png" alt="" />
      <div className="tv-block">
        <div className="tv-name"><b><T>Assistant</T></b><small><T>December 31, 2026 11:16 AM</T></small></div>
        <div className="tv-text">
          <p><T>If you&apos;re connected to an API, try asking me something!</T></p>
          <hr />
          <p><T><b>Hint:</b> Set any character as your welcome page assistant from their </T><q><T>&quot;More...&quot;</T></q><T> menu.</T></p>
        </div>
      </div>
    </div>
    <div className="tv-more"><Chip icon="plug" dim>API Connections</Chip><Chip icon="address-card" dim>Character Management</Chip><Chip icon="cubes" dim>Extensions</Chip></div>
  </>;
}

/**
 * The picture: clear while SillyTavern runs, dim when it does not.
 *
 * `own` names the run of SillyTavern it is of, so the reader's own wallpaper
 * and characters are read again when that changes and at no other time.
 * Without it the picture is of a SillyTavern nobody has used yet.
 */
export function TavernPicture({ run, version = '', own, tall }: { run: TavernRun; version?: string; own?: string; tall?: boolean }) {
  const [manifest, setManifest] = useState<PreviewManifest | null>(null);
  useEffect(() => {
    if (own === undefined) return undefined;
    const controller = new AbortController();
    void apiFetch('/api/v1/preview', { credentials: 'same-origin', signal: controller.signal })
      .then(async (response) => response.ok ? await response.json() as PreviewManifest : null)
      .catch(() => null)
      .then((found) => { if (!controller.signal.aborted) setManifest(found ?? NOTHING); });
    return () => controller.abort();
  }, [own]);
  const wall = useImage('background', manifest?.background ?? null, '/tavern/tavern.webp');
  const theme = manifest?.theme ?? null;
  const style = {
    ...(theme?.text ? { '--st-text': theme.text } : {}),
    ...(theme?.quote ? { '--st-quote': theme.quote } : {}),
    ...(theme?.tint ? { '--st-tint': theme.tint } : {}),
    ...(theme?.border ? { '--st-border': theme.border } : {}),
    ...(theme?.chatWidth ? { '--st-width': String(Math.max(30, Math.min(67, theme.chatWidth))) } : {}),
  } as CSSProperties;
  return <span className="tavern" data-run={run} data-tall={tall || undefined} style={style} aria-hidden="true">
    <span className="tv">
      {own !== undefined && manifest === null ? null : <img className="tv-wall" src={wall} alt="" />}
      <span className="tv-sheld">
        <span className="tv-top">{TOP.map((id) => <Fa key={id} id={id} />)}</span>
        <span className="tv-chat"><Start version={version} recent={manifest?.recent ?? []} /></span>
        <span className="tv-form"><Fa id="bars" /><Fa id="wand-magic-sparkles" /><span><T>Type a message, or /? for help</T></span><Fa id="paper-plane" /></span>
      </span>
    </span>
  </span>;
}
