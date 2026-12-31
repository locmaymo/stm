/**
 * Sheets opened from the Data screen: connecting a store, importing, exporting,
 * inspecting one backup copy, and adjusting storage settings.
 */
import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight, Check, ChevronDown, ChevronUp, Cloud, CloudOff, Download,
  FileArchive, HardDrive, Pencil, Pin, QrCode, Server, SlidersHorizontal,
  Smartphone, Terminal, Trash2, Wifi,
} from 'lucide-react';
import { Bar, Button, Field, Sheet, useTalk } from '../src/app/kit.js';
import { Badge, Choice, Done, Line, Meter, Places, SwitchLine, t } from './ui.js';
import { agoText, dayOf, STORES, useWorld, type Copy, type StoreKind } from './world.js';

export type BackupInterval = '15m' | '1h' | '1d';
export type KeepCount = '5' | '10' | '20';

export interface StorePrefs {
  readonly interval: BackupInterval;
  readonly keepCount: KeepCount;
  readonly wifiOnly: boolean;
  readonly bucket: string;
  readonly folder: string;
}

export function formatGb(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace('.', ',');
}

export function whyText(why: Copy['why']): string | null {
  switch (why) {
    case 'hand': return 'Bạn tự lưu';
    case 'before': return 'Trước khi thay dữ liệu';
    case 'file': return 'Nhập từ tệp';
    case 'auto': return null;
  }
}

export function placesText(copy: Copy, store: StoreKind | null): string {
  const cloudName = store ? STORES[store].name : 'đám mây';
  if (copy.cloud && copy.here) return `${cloudName} và máy này`;
  if (copy.cloud) return cloudName;
  return 'máy này';
}

function defaultBucket(kind: StoreKind): string {
  if (kind === 'drive') return 'drive/appDataFolder';
  if (kind === 'r2') return 'stm-r2-backups';
  return 'stm-backups';
}

/** Connect Google Drive, Cloudflare R2 (showing the existing-data choice), or S3. */
export function ConnectSheet({ initial, onClose, onBucket }: {
  initial: StoreKind | 'pick';
  onClose: () => void;
  onBucket: (bucket: string) => void;
}) {
  const { store, copies, set, bring } = useWorld();
  const { say } = useTalk();
  const [kind, setKind] = useState<StoreKind | null>(initial === 'pick' ? null : initial);
  const [step, setStep] = useState<'pick' | 'auth' | 's3' | 'linking' | 'conflict' | 'done'>(
    initial === 'pick' ? 'pick' : initial === 's3' ? 's3' : 'auth',
  );
  const [endpoint, setEndpoint] = useState('');
  const [bucket, setBucket] = useState('');
  const [accessKey, setAccessKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [s3Error, setS3Error] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const pickKind = (next: StoreKind): void => {
    setKind(next);
    setS3Error(null);
    setStep(next === 's3' ? 's3' : 'auth');
  };

  const finishDrive = (): void => {
    onBucket(defaultBucket('drive'));
    set({
      store: 'drive',
      account: 'ban@example.com',
      usedGb: 1.2,
      limitGb: 15,
      autoBackup: true,
      copies: copies.map((item, index) => (index < 3 ? { ...item, cloud: true } : item)),
    });
    setStep('done');
  };

  const startOauth = (): void => {
    if (!kind) return;
    setStep('linking');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (kind === 'drive') finishDrive();
      else setStep('conflict');
    }, 900);
  };

  const submitS3 = (): void => {
    if (!endpoint.trim() || !bucket.trim() || !accessKey.trim() || !secretKey.trim()) {
      setS3Error('Hãy nhập đủ thông tin kho S3.');
      return;
    }
    setS3Error(null);
    setStep('linking');
    const cleanHost = endpoint.trim().replace(/^https?:\/\//u, '').replace(/\/.*$/u, '') || 's3.example.com';
    const cleanBucket = bucket.trim();
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      onBucket(cleanBucket);
      set({
        store: 's3',
        account: cleanHost,
        usedGb: 0.8,
        limitGb: 50,
        autoBackup: true,
        copies: copies.map((item, index) => (index < 2 ? { ...item, cloud: true } : item)),
      });
      setStep('done');
    }, 900);
  };

  const fillS3Demo = (): void => {
    setEndpoint('https://s3.example.com');
    setBucket('stm-backups');
    setAccessKey('demo-access-key');
    setSecretKey('demo-secret-key');
    setS3Error(null);
  };

  const resolveR2 = (choice: 'cloud' | 'local'): void => {
    const cloudCopy: Copy = {
      id: `c-r2-${Date.now()}`,
      ago: choice === 'cloud' ? 0 : 780,
      name: 'Từ máy khác',
      chats: 142,
      characters: 26,
      sizeMb: 438,
      here: choice === 'cloud',
      cloud: true,
      why: choice === 'cloud' ? 'file' : 'auto',
    };
    onBucket(defaultBucket('r2'));
    if (choice === 'cloud') {
      const localLatest = copies[0];
      const nextCopies: Copy[] = localLatest
        ? [
          cloudCopy,
          {
            id: `c-before-${Date.now()}`,
            ago: 1,
            chats: localLatest.chats,
            characters: localLatest.characters,
            sizeMb: localLatest.sizeMb,
            here: true,
            cloud: false,
            why: 'before',
          },
          ...copies,
        ]
        : [cloudCopy];
      set({
        store: 'r2',
        account: 'ban@example.com',
        usedGb: 1.4,
        limitGb: 10,
        autoBackup: true,
        copies: nextCopies,
      });
      bring('Trước khi lấy dữ liệu từ Cloudflare R2');
      say('Đã nối Cloudflare R2 và dùng dữ liệu trong kho');
    } else {
      set({
        store: 'r2',
        account: 'ban@example.com',
        usedGb: 1.2,
        limitGb: 10,
        autoBackup: true,
        copies: [
          ...copies.map((item, index) => (index === 0 ? { ...item, cloud: true } : item)),
          cloudCopy,
        ].sort((a, b) => a.ago - b.ago),
      });
      say('Đã nối Cloudflare R2 và giữ dữ liệu máy này');
    }
    onClose();
  };

  const latestLocal = copies[0];
  const title = step === 'pick'
    ? 'Chọn kho lưu trữ'
    : step === 'conflict'
      ? 'Kho này đã có dữ liệu'
      : kind ? STORES[kind].name : 'Nối kho lưu trữ';

  return <Sheet t={t} title={title} onClose={onClose}>
    {step === 'pick' ? <div className="card rows">
      <Line icon={Cloud} tint="blue" title="Google Drive" note="Miễn phí 15 GB, đăng nhập là xong" {...(store === 'drive' ? { value: 'Đang dùng' } : {})} onPress={() => pickKind('drive')} />
      <Line icon={HardDrive} tint="amber" title="Cloudflare R2" note="Miễn phí 10 GB" {...(store === 'r2' ? { value: 'Đang dùng' } : {})} onPress={() => pickKind('r2')} />
      <Line icon={Server} tint="grey" title="Kho S3 khác" note="Nhập khoá truy cập" {...(store === 's3' ? { value: 'Đang dùng' } : {})} onPress={() => pickKind('s3')} />
    </div> : null}

    {step === 'auth' && kind ? <>
      <p className="mu">
        {kind === 'drive'
          ? 'Đăng nhập tài khoản Google của bạn. STM chỉ đọc và ghi trong thư mục sao lưu riêng, không đụng tới tệp khác trên Drive.'
          : 'Đăng nhập tài khoản Cloudflare để tự sao lưu lên kho R2 miễn phí 10 GB.'}
      </p>
      <div className="well">
        <b>{STORES[kind].name}</b>
        <br />
        <span className="mu">{kind === 'drive' ? 'Tài khoản: ban@example.com' : 'Miễn phí 10 GB mỗi tháng'}</span>
      </div>
      <Button tone="go" size="big" full onClick={startOauth}>
        {kind === 'drive' ? 'Tiếp tục với Google' : 'Tiếp tục với Cloudflare'}
      </Button>
      {initial === 'pick' ? <Button tone="text" full onClick={() => setStep('pick')}>Chọn kho khác</Button> : null}
    </> : null}

    {step === 's3' ? <>
      <Field label="Địa chỉ kho" placeholder="https://s3.example.com" value={endpoint} onChange={(event) => setEndpoint(event.target.value)} />
      <Field label="Tên kho" placeholder="stm-backups" value={bucket} onChange={(event) => setBucket(event.target.value)} />
      <Field label="Access key" placeholder="Nhập access key" value={accessKey} onChange={(event) => setAccessKey(event.target.value)} />
      <Field label="Secret key" type="password" placeholder="Nhập secret key" value={secretKey} onChange={(event) => setSecretKey(event.target.value)} {...(s3Error ? { error: s3Error } : {})} />
      <Button tone="go" full onClick={submitS3}>Lưu và kiểm tra</Button>
      <Button tone="text" full onClick={fillS3Demo}>Điền sẵn ví dụ để thử</Button>
    </> : null}

    {step === 'linking' ? <div className="data-work" role="status">
      <b>{kind === 'r2' ? 'Đang nối Cloudflare R2 và kiểm tra dữ liệu...' : kind === 's3' ? 'Đang kiểm tra kết nối kho S3...' : 'Đang kết nối Google Drive...'}</b>
      <Bar percent={null} />
      <span className="sm mu">Chỉ mất vài giây.</span>
    </div> : null}

    {step === 'conflict' ? <>
      <p className="mu">Kho Cloudflare R2 này đang có bản sao lưu của một máy khác. Bạn muốn dùng bên nào? Bên còn lại vẫn còn trong danh sách bản sao lưu.</p>
      <div className="data-compare">
        <div className="data-side">
          <b>Dữ liệu trong kho</b>
          <span className="sm">142 chat, 26 nhân vật</span>
          <span className="sm mu">Lưu gần nhất: Hôm qua, 21:15</span>
        </div>
        <div className="data-side">
          <b>Dữ liệu máy này</b>
          <span className="sm">{latestLocal ? `${latestLocal.chats} chat, ${latestLocal.characters} nhân vật` : 'Chưa có chat nào'}</span>
          <span className="sm mu">{latestLocal ? `Lưu gần nhất: ${agoText(latestLocal.ago)}` : 'Chưa sao lưu lần nào'}</span>
        </div>
      </div>
      <Button tone="go" size="big" full onClick={() => resolveR2('cloud')}>Dùng dữ liệu trong kho</Button>
      <Button full onClick={() => resolveR2('local')}>Dùng dữ liệu máy này</Button>
    </> : null}

    {step === 'done' && kind ? <>
      <Done>Đã nối {STORES[kind].name}</Done>
      <p className="mu">Tự sao lưu đã bật. Các bản sao lưu mới sẽ được gửi lên {STORES[kind].name} để bạn không mất chat khi đổi máy.</p>
      <Button tone="go" full onClick={() => { say(`Đã nối ${STORES[kind].name}`); onClose(); }}>Xong</Button>
    </> : null}
  </Sheet>;
}

type ImportParts = {
  chats: boolean;
  characters: boolean;
  presets: boolean;
  extras: boolean;
  wallpapers: boolean;
  apiKeys: boolean;
};

/** Bring data in from a ZIP archive, Termux on this phone, or another STM host. */
export function ImportSheet({ onClose }: { onClose: () => void }) {
  const { copies, set, bring } = useWorld();
  const { say } = useTalk();
  const [step, setStep] = useState<'source' | 'zip' | 'termux' | 'remote' | 'reading' | 'preview'>('source');
  const [sourceLabel, setSourceLabel] = useState('sillytavern-backup.zip');
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [mode, setMode] = useState<'all' | 'parts'>('all');
  const [parts, setParts] = useState<ImportParts>({
    chats: true,
    characters: true,
    presets: true,
    extras: true,
    wallpapers: true,
    apiKeys: true,
  });
  const interval = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearInterval(interval.current), []);

  const startReading = (label: string): void => {
    setSourceLabel(label);
    setProgress(8);
    setStep('reading');
    window.clearInterval(interval.current);
    let current = 8;
    interval.current = window.setInterval(() => {
      current = Math.min(100, current + 16);
      setProgress(current);
      if (current >= 100) {
        window.clearInterval(interval.current);
        setStep('preview');
      }
    }, 170);
  };

  const startRemote = (): void => {
    const clean = address.trim();
    if (!clean) {
      setAddressError('Hãy nhập địa chỉ máy kia hoặc quét mã QR.');
      return;
    }
    setAddressError(null);
    startReading(clean.replace(/^https?:\/\//u, ''));
  };

  const anyPart = Object.values(parts).some(Boolean);
  const togglePart = (key: keyof ImportParts) => (on: boolean) => setParts((now) => ({ ...now, [key]: on }));

  const applyImport = (): void => {
    const latest = copies[0];
    const nextCopy: Copy = latest
      ? {
        id: `c-before-${Date.now()}`,
        ago: 0,
        chats: latest.chats,
        characters: latest.characters,
        sizeMb: latest.sizeMb,
        here: true,
        cloud: false,
        why: 'before',
      }
      : {
        id: `c-file-${Date.now()}`,
        ago: 0,
        name: sourceLabel,
        chats: 128,
        characters: 24,
        sizeMb: 412,
        here: true,
        cloud: false,
        why: 'file',
      };
    set({ copies: [nextCopy, ...copies] });
    bring(`Trước khi nhập từ ${sourceLabel}`);
    say(`Đã dùng dữ liệu từ ${sourceLabel}`);
    onClose();
  };

  const title = step === 'preview' ? 'Xem trước dữ liệu' : 'Nhập dữ liệu';

  return <Sheet t={t} title={title} onClose={onClose}>
    {step === 'source' ? <>
      <p className="mu">Chọn nơi đang giữ dữ liệu SillyTavern của bạn.</p>
      <div className="card rows">
        <Line icon={FileArchive} tint="blue" title="Tệp ZIP" note="Từ STM hoặc SillyTavern" onPress={() => setStep('zip')} />
        <Line icon={Terminal} tint="green" title="Termux trên máy này" note="Chép từ SillyTavern trong Termux" onPress={() => setStep('termux')} />
        <Line icon={Smartphone} tint="amber" title="Máy khác đang chạy STM" note="Nhập địa chỉ hoặc quét mã QR" onPress={() => setStep('remote')} />
      </div>
    </> : null}

    {step === 'zip' ? <>
      <p className="mu">Chọn tệp ZIP sao lưu trên máy để STM kiểm tra nội dung trước khi đưa vào.</p>
      <Button tone="go" size="big" full onClick={() => startReading('sillytavern-backup.zip')}>
        <FileArchive size={19} aria-hidden="true" />Chọn tệp ZIP
      </Button>
      <div className="card rows">
        <Line icon={FileArchive} tint="grey" title="sillytavern-backup.zip" note="412 MB, chọn nhanh tệp mẫu" onPress={() => startReading('sillytavern-backup.zip')} />
      </div>
      <Button tone="text" full onClick={() => setStep('source')}>Chọn nguồn khác</Button>
    </> : null}

    {step === 'termux' ? <>
      <p className="mu">Chép dữ liệu SillyTavern đang có trong Termux sang STM. Bản trong Termux giữ nguyên, không bị thay đổi.</p>
      <Button tone="go" size="big" full onClick={() => startReading('Termux')}>Đọc dữ liệu trong Termux</Button>
      <Button tone="text" full onClick={() => setStep('source')}>Chọn nguồn khác</Button>
    </> : null}

    {step === 'remote' ? <>
      <p className="mu">Mở STM trên máy kia để xem địa chỉ hoặc mã QR, rồi nhập vào đây.</p>
      <Field
        label="Địa chỉ máy kia"
        placeholder="http://192.168.1.20:3000 hoặc stm.example.com"
        value={address}
        onChange={(event) => { setAddress(event.target.value); setAddressError(null); }}
        {...(addressError ? { error: addressError } : {})}
      />
      <Button full onClick={() => { setAddress('http://192.168.1.20:3000'); setAddressError(null); say('Đã quét mã QR từ máy kia'); }}>
        <QrCode size={18} aria-hidden="true" />Quét mã QR
      </Button>
      <Button tone="go" full onClick={startRemote}>Đọc dữ liệu từ máy này</Button>
      <Button tone="text" full onClick={() => setStep('source')}>Chọn nguồn khác</Button>
    </> : null}

    {step === 'reading' ? <div className="data-work" role="status">
      <div className="line"><b className="grow">Đang đọc {sourceLabel}...</b><span className="mu nums">{progress}%</span></div>
      <Bar percent={progress} />
      <span className="sm mu">Chưa thay đổi gì trên máy này.</span>
    </div> : null}

    {step === 'preview' ? <>
      <span className="sm mu">Nguồn: <b>{sourceLabel}</b></span>
      <div className="data-stats">
        <div className="data-stat"><b className="nums">128</b><span className="sm mu">Chat</span></div>
        <div className="data-stat"><b className="nums">24</b><span className="sm mu">Nhân vật</span></div>
        <div className="data-stat"><b className="nums">6</b><span className="sm mu">Tiện ích</span></div>
        <div className="data-stat"><b className="nums">3</b><span className="sm mu">Preset</span></div>
      </div>
      <Choice
        label="Cách nhập dữ liệu"
        value={mode}
        options={[{ id: 'all', label: 'Thay toàn bộ' }, { id: 'parts', label: 'Chọn từng phần' }]}
        onPick={setMode}
      />
      {mode === 'parts' ? <div className="card rows">
        <SwitchLine title="Chat" note="128 cuộc trò chuyện" on={parts.chats} onChange={togglePart('chats')} />
        <SwitchLine title="Nhân vật" note="24 nhân vật và ảnh đại diện" on={parts.characters} onChange={togglePart('characters')} />
        <SwitchLine title="Preset và cài đặt" note="3 preset và thiết lập chung" on={parts.presets} onChange={togglePart('presets')} />
        <SwitchLine title="Tiện ích" note="6 tiện ích đã cài" on={parts.extras} onChange={togglePart('extras')} />
        <SwitchLine title="Ảnh nền" note="Ảnh nền và giao diện chat" on={parts.wallpapers} onChange={togglePart('wallpapers')} />
        <SwitchLine title="Khoá API" hint="Bỏ chọn nếu bạn muốn giữ nguyên các khoá kết nối AI đang dùng trên máy này." on={parts.apiKeys} onChange={togglePart('apiKeys')} />
      </div> : null}
      {mode === 'parts' && !anyPart ? <span className="sm tone-bad center">Hãy bật ít nhất một mục để nhập.</span> : null}
      <Button tone="go" size="big" full disabled={mode === 'parts' && !anyPart} onClick={applyImport}>Dùng dữ liệu này</Button>
      <p className="sm mu center">Dữ liệu cũ được giữ lại, bấm Hoàn tác là về như trước</p>
    </> : null}
  </Sheet>;
}

/** Pack current data into one ZIP file, optionally stripping API keys. */
export function ExportSheet({ onClose }: { onClose: () => void }) {
  const { copies } = useWorld();
  const { say } = useTalk();
  const [scope, setScope] = useState<'all' | 'no-keys'>('all');
  const [state, setState] = useState<'idle' | 'packing' | 'done'>('idle');
  const [progress, setProgress] = useState(0);
  const interval = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearInterval(interval.current), []);

  const latest = copies[0];
  const fileName = scope === 'all' ? 'sillytavern-tat-ca.zip' : 'sillytavern-khong-khoa-api.zip';

  const startExport = (): void => {
    setState('packing');
    setProgress(10);
    window.clearInterval(interval.current);
    let current = 10;
    interval.current = window.setInterval(() => {
      current = Math.min(100, current + 15);
      setProgress(current);
      if (current >= 100) {
        window.clearInterval(interval.current);
        setState('done');
        say('Đã tạo và tải tệp ZIP về máy');
      }
    }, 180);
  };

  return <Sheet t={t} title="Xuất dữ liệu" onClose={onClose}>
    <p className="mu">
      Đóng gói {latest ? `${latest.chats} chat, ${latest.characters} nhân vật (khoảng ${latest.sizeMb} MB)` : 'toàn bộ dữ liệu SillyTavern'} thành một tệp ZIP duy nhất.
    </p>
    <div className="card rows">
      <Line
        title="Tất cả"
        note="Gồm chat, nhân vật, cài đặt và khoá API"
        end={scope === 'all' ? <Check size={18} className="tone-go" aria-hidden="true" /> : <span className="data-check-empty" aria-hidden="true" />}
        onPress={() => { if (state !== 'packing') { setScope('all'); setState('idle'); } }}
      />
      <Line
        title="Không kèm khoá API"
        note="Giữ chat, nhân vật và cài đặt, bỏ khoá kết nối AI"
        hint="Gửi cho người khác thì nên bỏ khoá API để tránh lộ tài khoản AI của bạn."
        end={scope === 'no-keys' ? <Check size={18} className="tone-go" aria-hidden="true" /> : <span className="data-check-empty" aria-hidden="true" />}
        onPress={() => { if (state !== 'packing') { setScope('no-keys'); setState('idle'); } }}
      />
    </div>
    {state === 'packing' ? <div className="data-work" role="status">
      <div className="line"><b className="grow">Đang đóng gói tệp ZIP...</b><span className="mu nums">{progress}%</span></div>
      <Bar percent={progress} />
    </div> : null}
    {state === 'done' ? <>
      <Done>Đã tải {fileName}</Done>
      <Button tone="go" full onClick={onClose}>Xong</Button>
    </> : <Button tone="go" size="big" full disabled={state === 'packing'} onClick={startExport}>
      <Download size={19} aria-hidden="true" />Tải ZIP
    </Button>}
  </Sheet>;
}

/** Inspect, restore, rename, pin, download, or delete a single backup copy. */
export function CopySheet({ copyId, onClose }: { copyId: string; onClose: () => void }) {
  const { copies, store, set, bring } = useWorld();
  const { ask, say } = useTalk();
  const copy = copies.find((item) => item.id === copyId);
  const [view, setView] = useState<'main' | 'rename' | 'delete-both'>('main');
  const [draftName, setDraftName] = useState(copy?.name ?? '');
  const [zipState, setZipState] = useState<'idle' | 'packing' | 'done'>('idle');
  const [zipProgress, setZipProgress] = useState(0);
  const interval = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearInterval(interval.current), []);

  if (!copy) return null;

  const { day, time } = dayOf(copy.ago);
  const why = whyText(copy.why);
  const cloudName = store ? STORES[store].name : 'đám mây';
  const label = copy.name ?? `${day}, ${time}`;

  const saveName = (): void => {
    const trimmed = draftName.trim();
    const updated = copies.map((item) => {
      if (item.id !== copy.id) return item;
      const { name: _old, ...rest } = item;
      return trimmed ? { ...rest, name: trimmed } : rest;
    });
    set({ copies: updated });
    setView('main');
    say(trimmed ? 'Đã đặt tên cho bản sao lưu' : 'Đã bỏ tên bản sao lưu');
  };

  const toggleKept = (on: boolean): void => {
    set({
      copies: copies.map((item) => {
        if (item.id !== copy.id) return item;
        const { kept: _old, ...rest } = item;
        return on ? { ...rest, kept: true } : rest;
      }),
    });
    say(on ? 'Đã bật giữ mãi bản này' : 'Đã tắt giữ mãi');
  };

  const startCopyZip = (): void => {
    if (zipState === 'packing') return;
    setZipState('packing');
    setZipProgress(14);
    window.clearInterval(interval.current);
    let current = 14;
    interval.current = window.setInterval(() => {
      current = Math.min(100, current + 22);
      setZipProgress(current);
      if (current >= 100) {
        window.clearInterval(interval.current);
        setZipState('done');
        say('Đã tải tệp ZIP của bản sao lưu');
      }
    }, 180);
  };

  const restoreThis = (): void => {
    ask({
      title: 'Dùng lại bản sao lưu này?',
      text: 'Dữ liệu hiện tại trên máy sẽ được giữ lại. Đổi ý bạn chỉ cần bấm Hoàn tác là về như trước.',
      act: 'Dùng lại bản này',
      tone: 'go',
      onYes: () => {
        const latest = copies[0];
        const beforeCopy: Copy = {
          id: `c-before-${Date.now()}`,
          ago: 0,
          chats: latest?.chats ?? 128,
          characters: latest?.characters ?? 24,
          sizeMb: latest?.sizeMb ?? 412,
          here: true,
          cloud: false,
          why: 'before',
        };
        set({ copies: [beforeCopy, ...copies] });
        bring(`Trước khi dùng lại bản ${label}`);
        say(`Đã chuyển sang bản ${label}`);
        onClose();
      },
    });
  };

  const deleteLocalOnly = (): void => {
    const previous = copies;
    set({ copies: copies.map((item) => (item.id === copy.id ? { ...item, here: false } : item)) });
    onClose();
    say('Đã xoá bản trên máy này', { undo: () => set({ copies: previous }) });
  };

  const deleteEverywhere = (): void => {
    const previous = copies;
    set({ copies: copies.filter((item) => item.id !== copy.id) });
    onClose();
    say('Đã xoá bản sao lưu', { undo: () => set({ copies: previous }) });
  };

  const pressDelete = (): void => {
    if (copy.here && copy.cloud) {
      setView('delete-both');
      return;
    }
    ask({
      title: 'Xoá bản sao lưu này?',
      text: copy.cloud
        ? `Bản sao lưu này trên ${cloudName} sẽ bị xoá.`
        : 'Bản sao lưu này trên máy sẽ bị xoá.',
      act: 'Xoá',
      tone: 'bad',
      onYes: deleteEverywhere,
    });
  };

  return <Sheet t={t} title={view === 'rename' ? 'Đặt tên bản sao lưu' : view === 'delete-both' ? 'Xoá ở đâu?' : label} onClose={onClose}>
    {view === 'rename' ? <>
      <Field
        label="Tên bản sao lưu"
        placeholder="Ví dụ: Trước khi đổi preset"
        value={draftName}
        onChange={(event) => setDraftName(event.target.value)}
        autoFocus
      />
      <span className="sm mu">Để trống để hiện lại giờ sao lưu như cũ.</span>
      <Button tone="go" full onClick={saveName}>Lưu tên</Button>
      <Button tone="text" full onClick={() => setView('main')}>Huỷ</Button>
    </> : null}

    {view === 'delete-both' ? <>
      <p className="mu">Bản sao lưu này đang có ở cả {cloudName} và máy này. Bạn muốn xoá ở đâu?</p>
      <Button full onClick={deleteLocalOnly}>Chỉ xoá trên máy này</Button>
      <Button tone="bad" full onClick={deleteEverywhere}>Xoá ở cả hai nơi</Button>
      <Button tone="text" full onClick={() => setView('main')}>Huỷ</Button>
    </> : null}

    {view === 'main' ? <>
      <div className="stack-s">
        <div className="line">
          <span className="sm mu">{day}, {time} ({agoText(copy.ago)})</span>
          {why ? <span className="tag">{why}</span> : null}
        </div>
        <div className="data-stats">
          <div className="data-stat"><b className="nums">{copy.chats}</b><span className="sm mu">Chat</span></div>
          <div className="data-stat"><b className="nums">{copy.characters}</b><span className="sm mu">Nhân vật</span></div>
        </div>
        <div className="data-place-line">
          <Places here={copy.here} cloud={copy.cloud} />
          <span className="sm grow">Có ở: <b>{placesText(copy, store)}</b> · <span className="nums">{copy.sizeMb} MB</span></span>
        </div>
      </div>

      <Button tone="go" size="big" full onClick={restoreThis}>Dùng lại bản này</Button>

      {zipState === 'packing' ? <div className="data-work" role="status">
        <div className="line"><span className="sm grow">Đang tạo tệp ZIP...</span><span className="sm mu nums">{zipProgress}%</span></div>
        <Bar percent={zipProgress} />
      </div> : null}
      {zipState === 'done' ? <Done>Đã tải tệp ZIP của bản này</Done> : null}

      <div className="card rows">
        <Line icon={Pencil} tint="blue" title="Đặt tên" note={copy.name ?? 'Chưa đặt'} onPress={() => { setDraftName(copy.name ?? ''); setView('rename'); }} />
        <SwitchLine icon={Pin} tint="amber" title="Giữ mãi" note="Không tự dọn khi có bản mới hơn" on={Boolean(copy.kept)} onChange={toggleKept} />
        <Line icon={Download} tint="green" title="Tải thành ZIP" note={`${copy.sizeMb} MB`} onPress={startCopyZip} />
        <Line icon={Trash2} danger title="Xoá" onPress={pressDelete} />
      </div>
    </> : null}
  </Sheet>;
}

/** Storage settings: schedule, retention, Wi-Fi-only, collapsed advanced details, switch/disconnect. */
export function StoreSheet({ prefs, onPrefs, onChangeStore, onClose }: {
  prefs: StorePrefs;
  onPrefs: (change: Partial<StorePrefs>) => void;
  onChangeStore: () => void;
  onClose: () => void;
}) {
  const { store, account, usedGb, limitGb, copies, set } = useWorld();
  const { ask, say } = useTalk();
  const [advanced, setAdvanced] = useState(false);

  if (!store) return null;

  const percent = limitGb > 0 ? (usedGb / limitGb) * 100 : 0;
  const bucketLabel = store === 's3' ? prefs.bucket : defaultBucket(store);
  const usageNote = store === 'r2'
    ? '342 / 1.000.000 lượt ghi miễn phí'
    : store === 'drive'
      ? '128 lượt gửi, trong mức miễn phí'
      : '342 lượt ghi trong tháng';

  const confirmDisconnect = (): void => {
    ask({
      title: `Ngắt kết nối ${STORES[store].name}?`,
      text: 'Tự sao lưu sẽ dừng. Các bản sao lưu đã có trên kho vẫn còn nguyên ở đó.',
      act: 'Ngắt kết nối',
      tone: 'bad',
      onYes: () => {
        set({
          store: null,
          autoBackup: false,
          copies: copies.filter((item) => item.here).map((item) => ({ ...item, cloud: false })),
        });
        say(`Đã ngắt kết nối ${STORES[store].name}`);
        onClose();
      },
    });
  };

  return <Sheet t={t} title="Kho lưu trữ" onClose={onClose}>
    <div className="card card-pad">
      <div className="line">
        <Badge icon={store === 'drive' ? Cloud : store === 'r2' ? HardDrive : Server} tint="blue" />
        <div className="grow">
          <b>{STORES[store].name}</b>
          <br />
          <span className="sm mu">{account}</span>
        </div>
      </div>
      <div className="data-meter-box">
        <div className="line">
          <span className="sm mu grow">Dung lượng đã dùng</span>
          <span className="sm nums">{formatGb(usedGb)} / {formatGb(limitGb)} GB</span>
        </div>
        <Meter percent={percent} {...(percent > 85 ? { tone: 'bad' as const } : {})} />
      </div>
    </div>

    <div className="card card-pad">
      <div className="data-choice-block">
        <b>Lưu mỗi</b>
        <Choice
          label="Lưu mỗi"
          value={prefs.interval}
          options={[
            { id: '15m', label: '15 phút' },
            { id: '1h', label: '1 giờ' },
            { id: '1d', label: '1 ngày' },
          ]}
          onPick={(interval) => { onPrefs({ interval }); say('Đã cập nhật lịch tự sao lưu'); }}
        />
      </div>
      <div className="data-choice-block">
        <b>Giữ lại bao nhiêu bản tự động</b>
        <Choice
          label="Giữ lại bao nhiêu bản tự động"
          value={prefs.keepCount}
          options={[
            { id: '5', label: '5 bản' },
            { id: '10', label: '10 bản' },
            { id: '20', label: '20 bản' },
          ]}
          onPick={(keepCount) => { onPrefs({ keepCount }); say(`Sẽ giữ lại ${keepCount} bản tự động gần nhất`); }}
        />
        <span className="sm mu">Các bản bạn bật Giữ mãi sẽ không bị dọn.</span>
      </div>
    </div>

    <div className="card rows">
      <SwitchLine
        icon={Wifi}
        tint="blue"
        title="Chỉ gửi khi có Wi-Fi"
        note="Tiết kiệm dữ liệu di động khi sao lưu"
        on={prefs.wifiOnly}
        onChange={(wifiOnly) => { onPrefs({ wifiOnly }); say(wifiOnly ? 'Chỉ gửi sao lưu khi có Wi-Fi' : 'Cho phép gửi sao lưu qua mọi mạng'); }}
      />
      <Line
        icon={SlidersHorizontal}
        tint="grey"
        title="Nâng cao"
        note="Thông tin kho và lượt dùng tháng này"
        end={advanced ? <ChevronUp size={18} className="mu" aria-hidden="true" /> : <ChevronDown size={18} className="mu" aria-hidden="true" />}
        onPress={() => setAdvanced((now) => !now)}
      />
    </div>

    {advanced ? <div className="data-adv">
      <div className="data-adv-row"><span className="sm mu">Bucket</span><span className="sm data-adv-val">{bucketLabel}</span></div>
      <div className="data-adv-row"><span className="sm mu">Thư mục</span><span className="sm data-adv-val">{prefs.folder}</span></div>
      <div className="data-adv-row"><span className="sm mu">Lượt dùng tháng này</span><span className="sm data-adv-val nums">{usageNote}</span></div>
    </div> : null}

    <div className="card rows">
      <Line icon={ArrowLeftRight} tint="grey" title="Đổi sang kho khác" note="Google Drive, Cloudflare R2 hoặc kho S3" onPress={onChangeStore} />
      <Line icon={CloudOff} danger title="Ngắt kết nối" onPress={confirmDisconnect} />
    </div>
  </Sheet>;
}
