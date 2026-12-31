import { useState } from 'react';
import { Bell, CircleArrowUp, CloudOff, Download, ExternalLink, FolderInput, MonitorSmartphone, Play, RefreshCw, ScrollText, Square, Trash2 } from 'lucide-react';
import { Bar, Button, Mark, Notice, Sheet, useTalk } from '../src/app/kit.js';
import { ImportSheet } from './data-sheets.js';
import { Badge, Line, More, Page, storeMark, t, TavernPicture, Tile } from './ui.js';
import { agoText, useWorld, type RunState } from './world.js';
import { VersionSheet } from './version.js';

const WORDS: Readonly<Record<RunState, string>> = {
  missing: 'Chưa cài', installing: 'Đang cài', stopped: 'Đã dừng', starting: 'Đang khởi động', running: 'Đang chạy', stopping: 'Đang dừng',
};

/** SillyTavern itself: its picture, and the two buttons people come here for. */
function Hero({ onVersion }: { onVersion: () => void }) {
  const { run, version, progress, start, stop, openTavern, go, set } = useWorld();
  const { ask, say } = useTalk();
  const busy = run === 'starting' || run === 'stopping' || run === 'installing';
  const up = run === 'running';
  return <section className="card hero" aria-label="SillyTavern">
    <button type="button" className="hero-window" disabled={busy} aria-label={up ? 'Mở SillyTavern' : 'Chạy SillyTavern'} onClick={up ? openTavern : start}>
      <TavernPicture run={run} version={version} />
    </button>
    <div className="hero-side">
    <div className="hero-state">
      <span className="dot" data-pulse={busy || undefined} style={{ color: up ? 'var(--success)' : busy ? 'var(--amber)' : 'var(--muted-foreground)' }} />
      <b className="grow" role="status">{WORDS[run]}</b>
      <span className="tag">{version}</span>
    </div>
    {progress !== null ? <div className="hero-work" role="status">
      <div className="line"><b className="grow">Đang chuẩn bị bản mới</b><span className="mu nums">{progress}%</span></div>
      <Bar percent={progress} />
      <span className="sm mu">{up ? 'Bạn vẫn chat được' : 'Xong thì tự chạy'}</span>
    </div> : null}
    {up ? <Button tone="go" size="big" full onClick={openTavern}>Mở SillyTavern</Button> : <Button tone="go" size="big" full disabled={busy} onClick={start}><Play size={20} fill="currentColor" aria-hidden="true" />{busy ? 'Chờ một chút' : 'Chạy SillyTavern'}</Button>}
    <div className="hero-acts">
      <Button grow disabled={!up} aria-label="Dừng SillyTavern" onClick={stop}><Square size={15} fill="currentColor" aria-hidden="true" />Dừng</Button>
      <Button grow disabled={!up} onClick={start}><RefreshCw size={17} aria-hidden="true" />Khởi động lại</Button>
      <More label="Việc khác với SillyTavern" items={[
        { icon: ExternalLink, label: 'Mở trong tab mới', onPick: () => say('Bản thật sẽ mở tab mới') },
        { icon: CircleArrowUp, label: 'Đổi phiên bản SillyTavern', onPick: onVersion },
        { icon: ScrollText, label: 'Logs', onPick: () => go('home', 'logs') },
        { icon: Download, label: 'Cài lại', onPick: () => ask({ title: 'Cài lại SillyTavern?', text: 'Tải lại đúng bản đang dùng. Chat và nhân vật giữ nguyên.', act: 'Cài lại', tone: 'go', onYes: () => set({ run: 'running' }) }) },
        { icon: Trash2, label: 'Gỡ SillyTavern', danger: true, onPick: () => ask({ title: 'Gỡ SillyTavern?', text: 'Chỉ gỡ chương trình. Chat, nhân vật và bản sao lưu vẫn còn.', act: 'Gỡ', tone: 'bad', onYes: () => set({ run: 'missing' }) }) },
      ]} />
    </div>
    <Safety />
    </div>
  </section>;
}

function NoticesSheet({ onClose }: { onClose: () => void }) {
  const { notices, set } = useWorld();
  return <Sheet t={t} title="Thông báo" onClose={() => { set({ notices: notices.map((item) => ({ ...item, read: true })) }); onClose(); }}>
    {notices.length === 0 ? <p className="center mu">Chưa có gì mới</p> : <div className="card rows">{notices.map((item) => (
      <Line key={item.id} icon={item.id === 'n1' ? Bell : item.id === 'n2' ? 'sillytavern' : item.tone === 'bad' ? CloudOff : 'drive'} {...(item.tone === 'bad' ? { tint: 'amber' as const } : {})} title={item.title} note={<>{item.text ? <>{item.text}<br /></> : null}{agoText(item.ago)}</>} {...(item.read ? {} : { end: <span className="tag tag-go">Mới</span> })} />
    ))}</div>}
    {notices.length > 0 ? <Button tone="text" full onClick={() => set({ notices: [] })}>Xoá hết</Button> : null}
  </Sheet>;
}

/** Are my chats safe? One line under the buttons, with the one press that helps. */
function Safety() {
  const { store, copies, backingUp, backup, go, run } = useWorld();
  const last = copies[0];
  if (!store) return <div className="hero-safety">
    <Badge icon={CloudOff} tint="amber" /><b className="grow">Chưa sao lưu</b>
    <Button size="small" onClick={() => go('data')}>Bật</Button>
  </div>;
  return <div className="hero-safety">
    <Badge icon={storeMark(store)} ok={!backingUp} />
    <span className="grow"><b>{backingUp ? 'Đang sao lưu' : 'Đã sao lưu'}</b><br />{backingUp ? <Bar percent={null} /> : <span className="sm mu">{agoText(last?.ago ?? 0)}</span>}</span>
    <Button size="small" disabled={backingUp || run === 'missing'} onClick={backup}>Sao lưu ngay</Button>
  </div>;
}

export function Home() {
  const { version, newest, install, progress, notices, wifi, tailscale, publicLink, go } = useWorld();
  const [sheet, setSheet] = useState<'version' | 'notices' | 'import' | null>(null);
  const [later, setLater] = useState(false);
  const unread = notices.some((item) => !item.read);
  const ways = [wifi && 'Wi-Fi', tailscale && 'Tailscale', publicLink && 'Online'].filter(Boolean).join(', ');
  const fresh = version !== newest;
  return <Page title="Trang chủ" lead={<span className="only-phone"><Mark size={34} /></span>} end={<button type="button" className="btn-icon bell" aria-label={unread ? 'Thông báo, có tin mới' : 'Thông báo'} onClick={() => setSheet('notices')}><Bell size={22} aria-hidden="true" />{unread ? <i /> : null}</button>}>
    {fresh && progress === null && !later ? <Notice title={`Có SillyTavern ${newest}`} action={<span className="line" style={{ gap: 4 }}><Button size="small" tone="text" onClick={() => setLater(true)}>Để sau</Button><Button size="small" tone="go" onClick={() => install(newest)}><CircleArrowUp size={17} aria-hidden="true" />Cập nhật</Button></span>} /> : null}
    <Hero onVersion={() => setSheet('version')} />
    <div className="tiles">
      <Tile icon={MonitorSmartphone} title="Dùng trên máy khác" value={ways || 'Đang tắt'} onPress={() => go('home', 'connect')} />
      <Tile icon={FolderInput} title="Nhập dữ liệu" value="ZIP, Termux" onPress={() => setSheet('import')} />
      <Tile icon="sillytavern" title="Phiên bản SillyTavern" value={fresh ? 'Có bản mới' : version} onPress={() => setSheet('version')} />
      <Tile icon={ScrollText} title="Logs" value="1 lỗi" onPress={() => go('home', 'logs')} />
    </div>
    {sheet === 'version' ? <VersionSheet onClose={() => setSheet(null)} /> : null}
    {sheet === 'notices' ? <NoticesSheet onClose={() => setSheet(null)} /> : null}
    {sheet === 'import' ? <ImportSheet onClose={() => setSheet(null)} /> : null}
  </Page>;
}
