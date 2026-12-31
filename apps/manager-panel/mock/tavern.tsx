/**
 * SillyTavern's own first page, rebuilt from a running copy: same places, same
 * sizes, same colours and drawings. One `em` here is SillyTavern's 15px, so the
 * whole page can be shown small on the home screen and full size when opened.
 *
 * Small, the words are covered by bars: a preview says "this is SillyTavern",
 * it does not put somebody's chats on the home screen.
 */
import { useState, type ReactNode } from 'react';
import assistant from './assets/assistant.png';
import seraphina from './assets/seraphina-card.jpg';
import wallpaper from './assets/tavern.webp';
import logo from './brands/sillytavern.webp';
import { TAVERN_ICONS, type TavernIcon } from './tavern-icons.js';
import type { RunState } from './world.js';

function Fa({ id }: { id: TavernIcon }) {
  const [width, path] = TAVERN_ICONS[id];
  return <svg className="tv-fa" viewBox={`0 0 ${width} 512`} style={{ width: `${width / 512}em` }} aria-hidden="true"><path fill="currentColor" d={path} /></svg>;
}

/** Words of the page; the preview covers exactly these. */
function T({ children }: { children: ReactNode }) {
  return <span className="tv-t">{children}</span>;
}

const TOP: readonly TavernIcon[] = ['sliders', 'plug', 'font', 'book-atlas', 'user-gear', 'panorama', 'cubes', 'face-smile', 'address-card'];

function Chip({ icon, children, dim }: { icon: TavernIcon; children?: ReactNode; dim?: boolean }) {
  return <span className="tv-chip" data-dim={dim || undefined}><Fa id={icon} />{children ? <span className="tv-chip-words"><T>{children}</T></span> : null}</span>;
}

function Message({ name, avatar, time, children, tools }: { name: string; avatar: string; time: string; children: ReactNode; tools?: boolean }) {
  return <div className="tv-mes">
    <img className="tv-avatar" src={avatar} alt="" />
    <div className="tv-block">
      <div className="tv-name"><b><T>{name}</T></b><small><T>{time}</T></small>{tools ? <span className="tv-tools"><Fa id="ellipsis" /><Fa id="pencil" /></span> : null}</div>
      <div className="tv-text">{children}</div>
    </div>
  </div>;
}

function Start({ version, onChat }: { version: string; onChat?: () => void }) {
  const recent = <>
    <img className="tv-avatar" src={seraphina} alt="" />
    <span className="tv-info">
      <span className="tv-info-top"><span className="tv-cut"><T><b>Seraphina</b> – Seraphina - 2026-12-31 @11h 14m</T></span><small><T>12/31/2026</T></small><span className="tv-mini"><Chip icon="thumbtack" /><Chip icon="pen-to-square" /><Chip icon="trash" /></span></span>
      <span className="tv-info-text"><span className="tv-two"><T>*You wake with a start, recalling the events that led you deep into the forest and the beasts that assailed you. The memories fade as your eyes adjust to the soft glow.</T></span><small><Fa id="comment" /> <T>128</T></small></span>
    </span>
  </>;
  return <>
    <div className="tv-welcome">
      <div className="tv-title"><img src={logo} alt="" /><span><T>SillyTavern {version} &apos;release&apos;</T></span><Fa id="gear" /><Fa id="circle-xmark" /></div>
      <div className="tv-head"><b><T>Recent Chats</T></b><span><Chip icon="circle-question">Docs</Chip><Chip icon="github">GitHub</Chip><Chip icon="discord">Discord</Chip><i /><Chip icon="comment-dots">Temporary Chat</Chip></span></div>
      {onChat ? <button type="button" className="tv-recent" onClick={onChat}>{recent}</button> : <div className="tv-recent">{recent}</div>}
    </div>
    <Message name="Assistant" avatar={assistant} time="December 31, 2026 11:16 AM">
      <p><T>If you&apos;re connected to an API, try asking me something!</T></p>
      <hr />
      <p><T><b>Hint:</b> Set any character as your welcome page assistant from their </T><q><T>&quot;More...&quot;</T></q><T> menu.</T></p>
    </Message>
    <div className="tv-more"><Chip icon="plug" dim>API Connections</Chip><Chip icon="address-card" dim>Character Management</Chip><Chip icon="cubes" dim>Extensions</Chip></div>
  </>;
}

function Chat() {
  return <>
    <Message name="Seraphina" avatar={seraphina} time="December 31, 2026 11:14 AM" tools>
      <p><em>You wake with a start, recalling the events that led you deep into the forest and the beasts that assailed you. The memories fade as your eyes adjust to the soft glow emanating around the room.</em> <q>&quot;Ah, you&apos;re awake at last. I was so worried, I found you bloodied and unconscious.&quot;</q> <em>She walks over, clasping your hands in hers, warmth and comfort radiating from her touch as her lips form a soft, caring smile.</em></p>
    </Message>
    <div className="tv-swipe"><Fa id="chevron-left" /><span><Fa id="chevron-right" /><small>1/1</small></span></div>
  </>;
}

/** The page itself. `small` is the picture on the home screen. */
export function TavernPage({ version, small }: { version: string; small?: boolean }) {
  const [chat, setChat] = useState(false);
  return <div className="tv" data-small={small || undefined}>
    <img className="tv-wall" src={wallpaper} alt="" />
    <div className="tv-sheld">
      <div className="tv-top">{TOP.map((id) => <Fa key={id} id={id} />)}</div>
      <div className="tv-chat">{chat ? <Chat /> : <Start version={version} {...(small ? {} : { onChat: () => setChat(true) })} />}</div>
      <div className="tv-form"><Fa id="bars" /><Fa id="wand-magic-sparkles" /><span><T>Type a message, or /? for help</T></span><Fa id="paper-plane" /></div>
    </div>
  </div>;
}

/** The picture: lamps lit while SillyTavern runs, out when it stops. */
export function TavernPicture({ run, version = '1.20.2', tall }: { run: RunState; version?: string; tall?: boolean }) {
  return <span className="tavern" data-run={run} data-tall={tall || undefined} aria-hidden="true"><TavernPage version={version} small /></span>;
}
