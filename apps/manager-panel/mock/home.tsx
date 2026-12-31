import { useState } from 'react';
import { Bell, Cloud, CloudOff, DatabaseBackup, Download, ExternalLink, MonitorSmartphone, Play, RefreshCw, ScrollText, Sparkles, Square, Trash2 } from 'lucide-react';
import { Bar, Button, Mark, Notice, Sheet, useTalk } from '../src/app/kit.js';
import { Badge, Group, Line, More, t, TavernPicture } from './ui.js';
import { agoText, STORES, useWorld, type RunState } from './world.js';
import { VersionSheet } from './version.js';

const WORDS: Readonly<Record<RunState, string>> = {
  missing: 'Chưa cài', installing: 'Đang cài', stopped: 'Đã dừng', starting: 'Đang mở đèn...', running: 'Đang chạy', stopping: 'Đang dừng',
};

/** SillyTavern itself: its picture, and the two buttons people come here for. */
function Hero({ onVersion }: { onVersion: () => void }) {
  const { run, version, progress, start, stop, openTavern, go, set } = useWorld();
  const { ask, say } = useTalk();
  const busy = run === 'starting' || run === 'stopping' || run === 'installing';
  const up = run === 'running';
  return <section className="card hero" style={{ overflow: 'visible' }} aria-label="SillyTavern">
    <button type="button" className="hero-window" style={{ borderRadius: 'var(--round) var(--round) 0 0' }} disabled={busy} aria-label={up ? 'Mở SillyTavern' : 'Chạy SillyTavern'} onClick={up ? openTavern : start}>
      <TavernPicture run={run} />
      <span className="hero-words">
        <span className="hero-state"><span className="dot" style={{ color: up ? '#4ade80' : busy ? '#fbbf24' : '#a8a29e' }} />{WORDS[run]}</span>
        <span className="hero-version">{version}</span>
      </span>
    </button>
    {progress !== null ? <div className="hero-work" role="status">
      <div className="line"><b className="grow">Đang chuẩn bị bản mới</b><span className="mu nums">{progress}%</span></div>
      <Bar percent={progress} />
      <span className="sm mu">{up ? 'Bạn cứ chat tiếp. Lúc đổi bản chỉ dừng vài giây.' : 'Xong thì bản mới tự chạy.'}</span>
    </div> : null}
    <div className="hero-acts">
      {up ? <Button tone="go" size="big" grow onClick={openTavern}>Mở SillyTavern</Button> : <Button tone="go" size="big" grow disabled={busy} onClick={start}><Play size={20} fill="currentColor" aria-hidden="true" />{busy ? 'Chờ một chút' : 'Chạy SillyTavern'}</Button>}
      {up ? <Button size="big" aria-label="Dừng SillyTavern" onClick={stop}><Square size={16} fill="currentColor" aria-hidden="true" />Dừng</Button> : null}
      <More label="Việc khác với SillyTavern" items={[
        { icon: RefreshCw, label: 'Khởi động lại', onPick: start },
        { icon: ExternalLink, label: 'Mở trong tab mới', onPick: () => say('Bản thật sẽ mở tab mới') },
        { icon: Sparkles, label: 'Đổi phiên bản', onPick: onVersion },
        { icon: ScrollText, label: 'Nhật ký', onPick: () => go('home', 'logs') },
        { icon: Download, label: 'Cài lại', onPick: () => ask({ title: 'Cài lại SillyTavern?', text: 'Tải lại đúng bản đang dùng. Chat và nhân vật giữ nguyên.', act: 'Cài lại', tone: 'go', onYes: () => set({ run: 'running' }) }) },
        { icon: Trash2, label: 'Gỡ SillyTavern', danger: true, onPick: () => ask({ title: 'Gỡ SillyTavern?', text: 'Chỉ gỡ chương trình. Chat, nhân vật và bản sao lưu vẫn còn.', act: 'Gỡ', tone: 'bad', onYes: () => set({ run: 'missing' }) }) },
      ]} />
    </div>
  </section>;
}

function NoticesSheet({ onClose }: { onClose: () => void }) {
  const { notices, set } = useWorld();
  return <Sheet t={t} title="Thông báo" onClose={() => { set({ notices: notices.map((item) => ({ ...item, read: true })) }); onClose(); }}>
    {notices.length === 0 ? <p className="center mu">Chưa có gì mới</p> : <div className="card rows">{notices.map((item) => (
      <Line key={item.id} icon={item.tone === 'ok' ? DatabaseBackup : item.tone === 'bad' ? CloudOff : Bell} tint={item.tone === 'ok' ? 'green' : item.tone === 'bad' ? 'red' : 'blue'} title={item.title} note={<>{item.text}<br />{agoText(item.ago)}</>} {...(item.read ? {} : { end: <span className="tag tag-go">Mới</span> })} />
    ))}</div>}
    {notices.length > 0 ? <Button tone="text" full onClick={() => set({ notices: [] })}>Xoá hết</Button> : null}
  </Sheet>;
}

/** Are my chats safe? Answered in one line, with the one button that helps. */
function Safety() {
  const { store, copies, backingUp, backup, go, run } = useWorld();
  const last = copies[0];
  if (!store) return <section className="card card-pad">
    <div className="line"><Badge icon={CloudOff} tint="amber" /><div className="grow"><b>Chat chỉ nằm trên máy này</b><br /><span className="sm mu">Hỏng hay mất máy là mất chat.</span></div></div>
    <Button tone="go" full onClick={() => go('data')}><Cloud size={19} aria-hidden="true" />Bật tự sao lưu</Button>
  </section>;
  return <section className="card card-pad">
    <div className="line"><Badge icon={DatabaseBackup} tint="green" /><div className="grow"><b>Chat đã được lưu</b><br /><span className="sm mu">{backingUp ? 'Đang gửi phần mới...' : `${STORES[store].name}, ${agoText(last?.ago ?? 0)}`}</span></div></div>
    {backingUp ? <Bar percent={null} /> : null}
    <Button full disabled={backingUp || run === 'missing'} onClick={backup}>Sao lưu ngay</Button>
  </section>;
}

export function Home() {
  const { version, newest, install, progress, notices, wifi, tailscale, publicLink, extras, go } = useWorld();
  const [sheet, setSheet] = useState<'version' | 'notices' | null>(null);
  const [later, setLater] = useState(false);
  const unread = notices.some((item) => !item.read);
  const ways = [wifi && 'Wi-Fi', tailscale && 'Tailscale', publicLink && 'link công khai'].filter(Boolean).join(', ');
  return <div className="page">
    <div className="top">
      <span className="line grow"><span className="only-phone"><Mark size={34} /></span><h1>Trang chủ</h1></span>
      <button type="button" className="btn-icon bell" aria-label={unread ? 'Thông báo, có tin mới' : 'Thông báo'} onClick={() => setSheet('notices')}><Bell size={22} aria-hidden="true" />{unread ? <i /> : null}</button>
    </div>
    {version !== newest && progress === null && !later ? <Notice title={`Có SillyTavern ${newest}`} note="Vẫn chat được trong lúc cập nhật" action={<span className="line" style={{ gap: 4 }}><Button size="small" tone="text" onClick={() => setLater(true)}>Để sau</Button><Button size="small" tone="go" onClick={() => install(newest)}>Cập nhật</Button></span>} /> : null}
    <div className="cols">
      <Hero onVersion={() => setSheet('version')} />
      <div className="col">
        <Safety />
        <Group>
          <Line icon={MonitorSmartphone} title="Dùng trên máy khác" note={ways ? `Đang mở: ${ways}` : 'Điện thoại, máy tính bảng, máy khác'} onPress={() => go('home', 'connect')} />
          <Line icon={Sparkles} title="Phiên bản" note={version === newest ? `${version}, mới nhất` : `${version}, có bản mới`} onPress={() => setSheet('version')} />
          {extras.stats ? <Line icon={ScrollText} title="Hôm nay" note="24 lượt trả lời, 186 nghìn token" onPress={() => go('extras', 'stats')} /> : null}
        </Group>
      </div>
    </div>
    {sheet === 'version' ? <VersionSheet onClose={() => setSheet(null)} /> : null}
    {sheet === 'notices' ? <NoticesSheet onClose={() => setSheet(null)} /> : null}
  </div>;
}
