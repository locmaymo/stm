import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight, Cloud, CloudOff, DatabaseBackup, Download, HardDrive, Pin,
  Search, Server, Upload, X,
} from 'lucide-react';
import { Bar, Button, Hint, Notice, Page, Switch, useTalk } from '../src/app/kit.js';
import { Badge, Choice, Group, Line, Meter, Places, t } from './ui.js';
import { agoText, dayOf, STORES, useWorld, type Copy, type StoreKind } from './world.js';
import {
  ConnectSheet, CopySheet, ExportSheet, formatGb, ImportSheet, StoreSheet,
  whyText, type StorePrefs,
} from './data-sheets.js';
import './data.css';

type SheetState =
  | { readonly kind: 'connect'; readonly initial: StoreKind | 'pick' }
  | { readonly kind: 'import' }
  | { readonly kind: 'export' }
  | { readonly kind: 'store' }
  | { readonly kind: 'copy'; readonly id: string }
  | null;

type CopyFilter = 'all' | 'kept' | 'here';

function groupByDay(list: readonly Copy[]): readonly { readonly day: string; readonly items: readonly Copy[] }[] {
  const groups: { readonly day: string; readonly items: Copy[] }[] = [];
  for (const copy of list) {
    const { day } = dayOf(copy.ago);
    const existing = groups.find((entry) => entry.day === day);
    if (existing) existing.items.push(copy);
    else groups.push({ day, items: [copy] });
  }
  return groups;
}

/** Auto-backup card at the top: status + meter when connected, three store choices when not. */
function AutoBackupCard({ onConnect, onOpenStore, onBackup }: {
  onConnect: (kind: StoreKind) => void;
  onOpenStore: () => void;
  onBackup: () => void;
}) {
  const { store, account, usedGb, limitGb, autoBackup, backingUp, copies, set } = useWorld();
  const { say } = useTalk();
  const latest = copies[0];

  if (!store) {
    return <section className="card data-card-body" aria-label="Tự sao lưu">
      <div className="line">
        <Badge icon={CloudOff} tint="amber" />
        <div className="grow">
          <b>Bật tự sao lưu</b>
          <br />
          <span className="sm mu">Lưu chat ra ngoài để hỏng hay đổi máy không bị mất</span>
        </div>
      </div>

      <button type="button" className="data-pick-main" onClick={() => onConnect('drive')}>
        <Badge icon={Cloud} tint="blue" />
        <span className="grow">
          <span className="data-pick-title">Google Drive<span className="tag tag-go">Nên dùng</span></span>
          <span className="sm mu">Miễn phí 15 GB, đăng nhập là xong</span>
        </span>
        <ChevronRight size={18} className="mu" aria-hidden="true" />
      </button>

      <div className="data-pick-sub">
        <button type="button" className="data-pick-tile" onClick={() => onConnect('r2')}>
          <b>Cloudflare R2</b>
          <span className="sm mu">Miễn phí 10 GB</span>
        </button>
        <button type="button" className="data-pick-tile" onClick={() => onConnect('s3')}>
          <b>Kho S3 khác</b>
          <span className="sm mu">Nhập khoá truy cập</span>
        </button>
      </div>
    </section>;
  }

  const percent = limitGb > 0 ? (usedGb / limitGb) * 100 : 0;
  const StoreIcon = store === 'drive' ? Cloud : store === 'r2' ? HardDrive : Server;
  const baseStatus = latest ? `${STORES[store].name}, ${agoText(latest.ago)}` : `${STORES[store].name}, chưa có bản lưu`;
  const statusLine = autoBackup ? baseStatus : `Đang tắt · ${baseStatus}`;

  return <section className="card" aria-label="Tự sao lưu">
    <div className="data-card-body">
      <div className="line">
        <Badge icon={DatabaseBackup} tint={autoBackup ? 'green' : 'grey'} />
        <div className="grow">
          <b>Tự sao lưu</b>
          <br />
          <span className="sm mu">{statusLine}</span>
        </div>
        <Switch
          label="Tự sao lưu"
          on={autoBackup}
          onChange={(on) => { set({ autoBackup: on }); say(on ? 'Đã bật tự sao lưu' : 'Đã tắt tự sao lưu'); }}
        />
      </div>

      <div className="data-meter-box">
        <div className="line">
          <span className="sm mu grow">Dung lượng</span>
          <span className="sm nums">{formatGb(usedGb)} / {formatGb(limitGb)} GB</span>
        </div>
        <Meter percent={percent} {...(percent > 85 ? { tone: 'bad' as const } : {})} />
      </div>

      {backingUp ? <div className="data-work" role="status">
        <span className="sm mu">Đang gửi phần mới</span>
        <Bar percent={null} />
      </div> : <Button tone="go" full onClick={onBackup}>Sao lưu ngay</Button>}
    </div>

    <div className="data-card-foot">
      <Line icon={StoreIcon} tint="grey" title="Kho lưu trữ" note={account} onPress={onOpenStore} />
    </div>
  </section>;
}

/** One chronological backup list across both cloud and this device. */
function CopiesColumn({ onPick, onBackup }: { onPick: (id: string) => void; onBackup: () => void }) {
  const { copies, undo, backingUp, set } = useWorld();
  const { say } = useTalk();
  const [showAll, setShowAll] = useState(false);
  const [filter, setFilter] = useState<CopyFilter>('all');
  const [query, setQuery] = useState('');
  const undoTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(undoTimer.current), []);

  const ordered = useMemo(() => [...copies].sort((a, b) => a.ago - b.ago), [copies]);

  const visible = useMemo(() => {
    if (!showAll) return ordered.slice(0, 5);
    const needle = query.trim().toLowerCase();
    return ordered.filter((copy) => {
      if (filter === 'kept' && !copy.kept) return false;
      if (filter === 'here' && !copy.here) return false;
      if (!needle) return true;
      const { day, time } = dayOf(copy.ago);
      const why = whyText(copy.why) ?? '';
      return `${copy.name ?? ''} ${day} ${time} ${why}`.toLowerCase().includes(needle);
    });
  }, [ordered, showAll, filter, query]);

  const groups = useMemo(() => groupByDay(visible), [visible]);

  const runUndo = (): void => {
    set({ undo: null, run: 'starting' });
    window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => set({ run: 'running' }), 1100);
    say('Đã trả dữ liệu về như trước');
  };

  return <div className="col">
    {undo !== null ? <Notice title="Dữ liệu trước khi đổi vẫn còn" note={undo}>
      <div className="data-undo-acts">
        <Button size="small" tone="go" onClick={runUndo}>Hoàn tác</Button>
        <Button size="small" tone="text" onClick={() => { set({ undo: null }); say('Đã bỏ bản lưu tạm trước khi đổi'); }}>Bỏ đi</Button>
      </div>
    </Notice> : null}

    <div className="data-list">
      <div className="data-section-head">
        <h2>Bản sao lưu</h2><Hint t={t} text="Mỗi dòng là một lần lưu. Hình đám mây: có trên kho lưu trữ của bạn. Hình điện thoại: có trên máy này. Có cả hai là an toàn nhất." /><span className="grow" />
        {showAll && ordered.length > 5 ? <Button size="small" tone="text" onClick={() => { setShowAll(false); setFilter('all'); setQuery(''); }}>Thu gọn</Button> : null}
      </div>

      {showAll && ordered.length > 0 ? <div className="data-tools">
        <div className="data-search">
          <Search size={18} className="data-search-icon" aria-hidden="true" />
          <input
            type="search"
            aria-label="Tìm bản sao lưu"
            placeholder="Tìm theo tên hoặc ngày..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? <button type="button" className="data-search-clear" aria-label="Xoá tìm kiếm" onClick={() => setQuery('')}><X size={18} aria-hidden="true" /></button> : null}
        </div>
        <Choice
          label="Lọc bản sao lưu"
          value={filter}
          options={[
            { id: 'all', label: 'Tất cả' },
            { id: 'kept', label: 'Đã giữ lại' },
            { id: 'here', label: 'Trên máy này' },
          ]}
          onPick={setFilter}
        />
      </div> : null}

      {ordered.length === 0 ? <div className="card data-empty">
        <p className="mu">Chưa có bản sao lưu nào trên máy hoặc kho.</p>
        <Button tone="go" disabled={backingUp} onClick={onBackup}>Sao lưu ngay</Button>
      </div> : groups.length === 0 ? <div className="card data-empty">
        <p className="mu">Không có bản sao lưu nào khớp bộ lọc.</p>
        <Button onClick={() => { setFilter('all'); setQuery(''); }}>Hiện tất cả</Button>
      </div> : <>
        {groups.map(({ day, items }) => <Group key={day} title={day}>
          {items.map((copy) => {
            const { time } = dayOf(copy.ago);
            const why = whyText(copy.why);
            const sub = `${copy.chats} chat, ${copy.sizeMb} MB${why ? ` · ${why}` : ''}`;
            return <Line
              key={copy.id}
              title={copy.name ?? time}
              note={sub}
              end={<span className="data-end">
                {copy.kept ? <Pin size={18} className="data-pin" aria-hidden="true" /> : null}
                <Places here={copy.here} cloud={copy.cloud} />
                <ChevronRight size={18} className="mu" aria-hidden="true" />
              </span>}
              onPress={() => onPick(copy.id)}
            />;
          })}
        </Group>)}
        {!showAll && ordered.length > 5 ? <Button full onClick={() => setShowAll(true)}>Xem tất cả ({ordered.length})</Button> : null}
      </>}
    </div>
  </div>;
}

export function Data() {
  const { backingUp, backup } = useWorld();
  const { say } = useTalk();
  const [sheet, setSheet] = useState<SheetState>(null);
  const [prefs, setPrefs] = useState<StorePrefs>({
    interval: '1h',
    keepCount: '10',
    wifiOnly: true,
    bucket: 'drive/appDataFolder',
    folder: '/sillytavern/mac-dinh',
  });
  const wasBackingUp = useRef(false);

  useEffect(() => {
    if (wasBackingUp.current && !backingUp) say('Đã sao lưu xong');
    wasBackingUp.current = backingUp;
  }, [backingUp, say]);

  const updatePrefs = (change: Partial<StorePrefs>): void => setPrefs((now) => ({ ...now, ...change }));

  return <Page t={t} title="Dữ liệu">
    <div className="cols cols-even">
      <div className="col">
        <AutoBackupCard
          onConnect={(initial) => setSheet({ kind: 'connect', initial })}
          onOpenStore={() => setSheet({ kind: 'store' })}
          onBackup={backup}
        />

        <div className="duo">
          <button type="button" className="card big-act" onClick={() => setSheet({ kind: 'import' })}>
            <Badge icon={Download} tint="blue" />
            <span><b>Nhập dữ liệu</b><br /><span className="sm mu">Từ máy khác hoặc tệp ZIP</span></span>
          </button>
          <button type="button" className="card big-act" onClick={() => setSheet({ kind: 'export' })}>
            <Badge icon={Upload} tint="green" />
            <span><b>Xuất dữ liệu</b><br /><span className="sm mu">Lưu thành một tệp ZIP</span></span>
          </button>
        </div>
      </div>

      <CopiesColumn onPick={(id) => setSheet({ kind: 'copy', id })} onBackup={backup} />
    </div>

    {sheet?.kind === 'connect' ? <ConnectSheet
      initial={sheet.initial}
      onClose={() => setSheet(null)}
      onBucket={(bucket) => updatePrefs({ bucket })}
    /> : null}
    {sheet?.kind === 'import' ? <ImportSheet onClose={() => setSheet(null)} /> : null}
    {sheet?.kind === 'export' ? <ExportSheet onClose={() => setSheet(null)} /> : null}
    {sheet?.kind === 'copy' ? <CopySheet copyId={sheet.id} onClose={() => setSheet(null)} /> : null}
    {sheet?.kind === 'store' ? <StoreSheet
      prefs={prefs}
      onPrefs={updatePrefs}
      onChangeStore={() => setSheet({ kind: 'connect', initial: 'pick' })}
      onClose={() => setSheet(null)}
    /> : null}
  </Page>;
}
