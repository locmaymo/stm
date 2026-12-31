import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  Archive, BarChart3, BatteryCharging, Cpu, Download, Eye, FileCode2, FolderClock, Globe,
  HardDrive, History, Image, Info, KeyRound, Languages, Leaf, Lock, MemoryStick,
  MessagesSquare, Monitor, Palette, Play, Puzzle, RefreshCw, RotateCcw, ScrollText, Search,
  ServerCog, SlidersHorizontal, Smartphone, Sparkles, Trash2, Wrench, X, Zap,
} from 'lucide-react';
import { Bar, Button, Field, Hint, Page, Sheet, Switch, useTalk } from '../src/app/kit.js';
import { Badge, Choice, Done, Group, Line, Meter, SwitchLine, t } from './ui.js';
import { useWorld } from './world.js';
import { VersionSheet } from './version.js';
import './settings.css';

type Lang = 'vi' | 'en';
type ThemeMode = 'auto' | 'light' | 'dark';
type MemLimit = 'auto' | '2gb' | '4gb';

interface TuneState {
  readonly diskCache: boolean;
  readonly compressThumbs: boolean;
  readonly chatBackups: boolean;
  readonly extensions: boolean;
  readonly extensionAutoUpdate: boolean;
  readonly serverPlugins: boolean;
  readonly allowKeysExposure: boolean;
  readonly proxyEnabled: boolean;
  readonly proxyUrl: string;
}

interface SignedDevice {
  readonly id: string;
  readonly name: string;
  readonly kind: 'desktop' | 'phone';
  readonly detail: string;
}

interface MockSettingsStore {
  readonly autoStart: boolean;
  readonly lang: Lang;
  readonly theme: ThemeMode;
  readonly keepAwake: boolean;
  readonly tune: TuneState;
  readonly rawYamlOverride: string | null;
  readonly backupsCleared: boolean;
  readonly cacheCleared: boolean;
  readonly saverMode: boolean;
  readonly memLimit: MemLimit;
  readonly stmPort: number;
  readonly stPort: number;
  readonly adminPasswordSet: boolean;
  readonly signedDevices: readonly SignedDevice[];
  readonly telemetry: boolean;
}

const DEFAULT_TUNE: TuneState = {
  diskCache: true,
  compressThumbs: true,
  chatBackups: true,
  extensions: true,
  extensionAutoUpdate: true,
  serverPlugins: false,
  allowKeysExposure: false,
  proxyEnabled: false,
  proxyUrl: '',
};

const INITIAL_DEVICES: readonly SignedDevice[] = [
  { id: 's1', name: 'Chrome trên Windows', kind: 'desktop', detail: '192.168.1.14, 8 phút trước' },
  { id: 's2', name: 'Safari trên iPhone', kind: 'phone', detail: '192.168.1.25, 2 giờ trước' },
];

const INITIAL_STORE: MockSettingsStore = {
  autoStart: true,
  lang: 'vi',
  theme: 'light',
  keepAwake: true,
  tune: DEFAULT_TUNE,
  rawYamlOverride: null,
  backupsCleared: false,
  cacheCleared: false,
  saverMode: false,
  memLimit: 'auto',
  stmPort: 7860,
  stPort: 8002,
  adminPasswordSet: true,
  signedDevices: INITIAL_DEVICES,
  telemetry: false,
};

let storeState: MockSettingsStore = INITIAL_STORE;
const listeners = new Set<() => void>();

function updateStore(patch: Partial<MockSettingsStore>): void {
  storeState = { ...storeState, ...patch };
  for (const listener of listeners) listener();
}

function useMockSettings(): readonly [MockSettingsStore, (patch: Partial<MockSettingsStore>) => void] {
  const snapshot = useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    () => storeState,
  );
  return [snapshot, updateStore];
}

function generatePin(): string {
  return String(100_000 + Math.floor(Math.random() * 899_999));
}

function buildConfigYaml(tune: TuneState, stPort: number): string {
  return [
    '# Cấu hình SillyTavern do STM quản lý',
    `port: ${stPort}`,
    'performance:',
    '  lazyLoadCharacters: false',
    `  useDiskCache: ${tune.diskCache}`,
    '  memoryCacheCapacity: 100mb',
    'thumbnails:',
    `  enabled: ${tune.compressThumbs}`,
    '  quality: 85',
    'backups:',
    '  chat:',
    `    enabled: ${tune.chatBackups}`,
    '  common:',
    '    numberOfBackups: 50',
    'extensions:',
    `  enabled: ${tune.extensions}`,
    `  autoUpdate: ${tune.extensionAutoUpdate}`,
    `enableServerPlugins: ${tune.serverPlugins}`,
    `allowKeysExposure: ${tune.allowKeysExposure}`,
    'requestProxy:',
    `  enabled: ${tune.proxyEnabled}`,
    `  url: "${tune.proxyUrl}"`,
  ].join('\n');
}

function PinEditSheet({ onClose }: { onClose: () => void }) {
  const { set } = useWorld();
  const { say } = useTalk();
  const [pinText, setPinText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (pinText.length !== 6) {
      setError('Hãy nhập đủ 6 chữ số.');
      return;
    }
    if (/^(\d)\1{5}$/u.test(pinText) || pinText === '123456' || pinText === '654321') {
      setError('Mã này quá dễ đoán. Hãy chọn 6 số khác.');
      return;
    }
    set({ pin: true });
    say('Đã lưu mã PIN mới');
    onClose();
  };

  return <Sheet t={t} title="Đổi mã PIN" onClose={onClose}>
    <p className="mu">Máy khác nhập mã này để mở SillyTavern. Mở ngay trên máy này không bao giờ hỏi.</p>
    <form className="stack" onSubmit={submit}>
      <Field
        label="Mã PIN 6 số"
        pin
        placeholder="482915"
        value={pinText}
        error={error}
        onChange={(event) => {
          setPinText(event.target.value.replace(/[^0-9]/gu, '').slice(0, 6));
          setError(null);
        }}
      />
      <Button type="submit" tone="go" full disabled={pinText.length === 0}>Lưu mã PIN</Button>
      <Button tone="text" full onClick={() => { setPinText(generatePin()); setError(null); }}>Tạo mã ngẫu nhiên</Button>
    </form>
  </Sheet>;
}

/** Second confirmation step for wiping local data: type or press-and-hold. */
function ResetConfirmSheet({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState('');
  const [holdPercent, setHoldPercent] = useState(0);
  const holdTimer = useRef<number | null>(null);
  const holdStart = useRef<number>(0);

  const stopHold = (): void => {
    if (holdTimer.current !== null) {
      window.clearInterval(holdTimer.current);
      holdTimer.current = null;
    }
    setHoldPercent(0);
  };

  useEffect(() => () => {
    if (holdTimer.current !== null) window.clearInterval(holdTimer.current);
  }, []);

  const startHold = (): void => {
    stopHold();
    holdStart.current = Date.now();
    holdTimer.current = window.setInterval(() => {
      const elapsed = Date.now() - holdStart.current;
      const pct = Math.min(100, Math.round((elapsed / 1500) * 100));
      setHoldPercent(pct);
      if (pct >= 100) {
        stopHold();
        onConfirm();
      }
    }, 40);
  };

  const normalized = typed.trim().toUpperCase();
  const ready = normalized === 'XOÁ' || normalized === 'XOA' || normalized === 'XOÁ HẾT' || normalized === 'XOA HET';

  return <Sheet t={t} title="Xác nhận dọn dữ liệu" onClose={onClose}>
    <p className="tone-bad"><b>Hành động này xoá toàn bộ chat, nhân vật và cài đặt trên máy này.</b></p>
    <p className="sm mu">Các bản sao lưu đã gửi lên kho lưu trữ (Google Drive, Cloudflare R2) vẫn còn nguyên và có thể lấy lại sau.</p>
    <Field
      label='Gõ "XOÁ" để xác nhận'
      placeholder="XOÁ"
      autoComplete="off"
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
    />
    <Button tone="bad" full disabled={!ready} onClick={onConfirm}>Xoá hết dữ liệu trên máy này</Button>
    <span className="sm mu center">hoặc</span>
    <div className="set-hold-wrap">
      <Button
        tone="bad"
        full
        onPointerDown={startHold}
        onPointerUp={stopHold}
        onPointerLeave={stopHold}
        onPointerCancel={stopHold}
      >
        <span className="set-hold-btn">{holdPercent > 0 ? `Đang giữ... ${holdPercent}%` : 'Hoặc bấm giữ 1,5 giây để xoá'}</span>
      </Button>
      {holdPercent > 0 ? <Bar percent={holdPercent} /> : null}
    </div>
  </Sheet>;
}

type LegalTab = 'terms' | 'privacy' | 'license';

function AboutSheet({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<LegalTab>('terms');
  return <Sheet t={t} title="Giới thiệu và giấy phép" onClose={onClose}>
    <div className="card rows">
      <Line title="Phiên bản STM" value="1.4.0" />
      <Line title="Tác giả" value="STVN" />
      <Line title="Mã nguồn" end={<a className="sm" href="https://github.com/locmaymo/stm" target="_blank" rel="noopener noreferrer">locmaymo/stm</a>} />
      <Line title="Giấy phép" value="AGPL-3.0" />
    </div>
    <Choice<LegalTab>
      label="Thông tin pháp lý"
      value={tab}
      options={[
        { id: 'terms', label: 'Điều khoản' },
        { id: 'privacy', label: 'Riêng tư' },
        { id: 'license', label: 'Giấy phép' },
      ]}
      onPick={setTab}
    />
    <div className="well set-legal-box">
      {tab === 'terms' ? <>
        <p>STM giúp bạn cài, chạy và sao lưu SillyTavern ngay trên máy của bạn. STM không cung cấp mô hình AI và không đọc nội dung trò chuyện của bạn.</p>
        <p>Bạn toàn quyền giữ, di chuyển hoặc xoá dữ liệu bất cứ lúc nào.</p>
      </> : tab === 'privacy' ? <>
        <p>Mọi đoạn chat, nhân vật và khoá API nằm trên máy này và trên kho lưu trữ do chính bạn chọn (Google Drive, Cloudflare R2 hoặc kho S3 riêng).</p>
        <p>Gửi số liệu ẩn danh mặc định tắt và chỉ bật khi bạn cho phép trong mục Nâng cao.</p>
      </> : <>
        <p>STM được phát hành theo giấy phép mã nguồn mở GNU AGPL-3.0. SillyTavern thuộc quyền tác giả của cộng đồng SillyTavern.</p>
        <p>Toàn bộ mã nguồn và danh sách thư viện đi kèm có sẵn trong kho mã công khai của dự án.</p>
      </>}
    </div>
  </Sheet>;
}

/** Main Settings tab: four concise groups, one icon on every row. */
export function Settings() {
  const { version, newest, pin, dark, store, set, go, welcome } = useWorld();
  const { ask, say } = useTalk();
  const [cfg, patchCfg] = useMockSettings();

  const [versionOpen, setVersionOpen] = useState(false);
  const [pinSheetOpen, setPinSheetOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [resetStep2, setResetStep2] = useState(false);
  const [checkingStm, setCheckingStm] = useState(false);

  // Reflect dark-mode flips triggered from the demo switcher cleanly.
  const activeTheme: ThemeMode = cfg.theme === 'auto' ? 'auto' : dark ? 'dark' : 'light';

  const pickTheme = (next: ThemeMode): void => {
    patchCfg({ theme: next });
    if (next === 'dark') set({ dark: true });
    else if (next === 'light') set({ dark: false });
    else set({ dark: window.matchMedia('(prefers-color-scheme: dark)').matches });
  };

  const checkStmUpdate = (): void => {
    setCheckingStm(true);
    window.setTimeout(() => {
      setCheckingStm(false);
      say('Bạn đang dùng STM 1.4.0, mới nhất');
    }, 900);
  };

  const startReset = (): void => {
    ask({
      title: 'Dọn dữ liệu và làm lại từ đầu?',
      text: <p>Toàn bộ chat, nhân vật và cài đặt trên máy này sẽ bị xoá. {store ? 'Các bản sao lưu trên kho lưu trữ của bạn vẫn còn nguyên.' : 'Bản sao lưu trên kho lưu trữ (nếu có) vẫn còn nguyên.'}</p>,
      act: 'Tiếp tục',
      tone: 'bad',
      onYes: () => setResetStep2(true),
    });
  };

  const diskUsed = (41 - (cfg.backupsCleared ? 2 : 0) - (cfg.cacheCleared ? 0.2 : 0)).toFixed(cfg.cacheCleared ? 1 : 0).replace('.', ',');

  return <Page t={t} title="Cài đặt">
    <div className="cols cols-even">
      <div className="col">
        <Group title="SillyTavern">
          <Line
            icon={Sparkles}
            tint="blue"
            title="Phiên bản"
            note={version === newest ? `${version}, mới nhất` : `${version}, có bản mới ${newest}`}
            onPress={() => setVersionOpen(true)}
          />
          <SwitchLine
            icon={Play}
            tint="green"
            title="Tự chạy khi mở STM"
            note="Mở app là sẵn sàng vào chat ngay"
            on={cfg.autoStart}
            onChange={(next) => { patchCfg({ autoStart: next }); say(next ? 'Sẽ tự chạy SillyTavern khi mở STM' : 'Đã tắt tự chạy'); }}
          />
          <Line
            icon={SlidersHorizontal}
            tint="blue"
            title="Tuỳ chỉnh SillyTavern"
            note="Tốc độ, tiện ích, mạng và tệp cấu hình"
            onPress={() => go('settings', 'tune')}
          />
        </Group>

        <Group title="Máy này">
          <Line
            icon={Cpu}
            tint="blue"
            title="Bộ nhớ và dung lượng"
            note={`Bộ nhớ 2,1 / 7,6 GB · Ổ đĩa ${diskUsed} / 128 GB`}
            onPress={() => go('settings', 'machine')}
          />
          <SwitchLine
            icon={BatteryCharging}
            tint="amber"
            title="Giữ SillyTavern chạy khi tắt màn"
            note="Tránh bị ngắt giữa lúc AI đang viết"
            on={cfg.keepAwake}
            onChange={(next) => { patchCfg({ keepAwake: next }); say(next ? 'Sẽ giữ SillyTavern chạy khi tắt màn' : 'Đã tắt giữ chạy nền'); }}
          />
          <Line
            icon={Wrench}
            tint="grey"
            title="Nâng cao"
            note="Cổng mạng, mật khẩu, cài lại hoặc gỡ"
            onPress={() => go('settings', 'advanced')}
          />
        </Group>
      </div>

      <div className="col">
        <Group title="STM">
          <div>
            <div className="row line2">
              <Badge icon={Languages} tint="blue" />
              <span className="line2-words"><span className="line2-title">Ngôn ngữ</span></span>
              <span className="grow" />
            </div>
            <div className="set-choice-row">
              <Choice<Lang>
                label="Ngôn ngữ"
                value={cfg.lang}
                options={[
                  { id: 'vi', label: 'Tiếng Việt' },
                  { id: 'en', label: 'English' },
                ]}
                onPick={(next) => {
                  patchCfg({ lang: next });
                  say(next === 'vi' ? 'Đang dùng Tiếng Việt' : 'Đã chọn English (bản xem thử giữ tiếng Việt)');
                }}
              />
            </div>
          </div>

          <div>
            <div className="row line2">
              <Badge icon={Palette} tint="blue" />
              <span className="line2-words"><span className="line2-title">Giao diện</span></span>
              <span className="grow" />
            </div>
            <div className="set-choice-row">
              <Choice<ThemeMode>
                label="Giao diện"
                value={activeTheme}
                options={[
                  { id: 'auto', label: 'Tự động' },
                  { id: 'light', label: 'Sáng' },
                  { id: 'dark', label: 'Tối' },
                ]}
                onPick={pickTheme}
              />
            </div>
          </div>

          <div>
            <div className="row line2">
              <Badge icon={KeyRound} tint="amber" />
              <span className="line2-words">
                <span className="line2-title">Mã PIN khi vào từ máy khác</span>
                <span className="sm mu line2-note">{pin ? 'Đang bật (6 số)' : 'Đang tắt'}</span>
              </span>
              <Hint text="Mở ngay trên máy này không bao giờ hỏi mã PIN." t={t} />
              <span className="grow" />
              <Switch
                label="Mã PIN khi vào từ máy khác"
                on={pin}
                onChange={(next) => {
                  set({ pin: next });
                  say(next ? 'Đã bật mã PIN cho máy khác' : 'Đã tắt mã PIN');
                }}
              />
            </div>
            {pin ? <div className="set-sub">
              <div className="set-row-actions">
                <Button size="small" onClick={() => setPinSheetOpen(true)}>Đổi mã</Button>
              </div>
            </div> : null}
          </div>

          <Line
            icon={RefreshCw}
            tint="green"
            title="Cập nhật STM"
            note={checkingStm ? 'Đang kiểm tra bản mới...' : '1.4.0, mới nhất'}
            end={<Button size="small" disabled={checkingStm} onClick={checkStmUpdate}>Kiểm tra</Button>}
          />
        </Group>

        <Group title="Trợ giúp">
          <Line
            icon={ScrollText}
            tint="grey"
            title="Nhật ký"
            note="Xem hoạt động và lỗi gần đây"
            onPress={() => go('settings', 'logs')}
          />
          <Line
            icon={Trash2}
            danger
            title="Dọn dữ liệu và làm lại từ đầu"
            note="Chỉ xoá trên máy này, bản trên kho lưu trữ vẫn còn"
            onPress={startReset}
          />
          <Line
            icon={Info}
            tint="grey"
            title="Giới thiệu và giấy phép"
            note="STM 1.4.0, điều khoản và giấy phép"
            onPress={() => setAboutOpen(true)}
          />
        </Group>
      </div>
    </div>

    {versionOpen ? <VersionSheet onClose={() => setVersionOpen(false)} /> : null}
    {pinSheetOpen ? <PinEditSheet onClose={() => setPinSheetOpen(false)} /> : null}
    {aboutOpen ? <AboutSheet onClose={() => setAboutOpen(false)} /> : null}
    {resetStep2 ? <ResetConfirmSheet
      onClose={() => setResetStep2(false)}
      onConfirm={() => {
        setResetStep2(false);
        welcome();
        say('Đã dọn sạch dữ liệu trên máy này');
      }}
    /> : null}
  </Page>;
}

function YamlEditorSheet({ initial, onClose, onSave }: { initial: string; onClose: () => void; onSave: (text: string) => void }) {
  const [draft, setDraft] = useState(initial);
  const lines = draft.split('\n');
  const tabLine = lines.findIndex((line) => line.includes('\t'));
  const syntaxError = draft.trim().length === 0
    ? 'Tệp không được để trống.'
    : tabLine !== -1
      ? `Lỗi cú pháp YAML ở dòng ${tabLine + 1}: không dùng phím Tab, hãy thay bằng dấu cách.`
      : null;

  return <Sheet t={t} title="config.yaml" wide onClose={onClose}>
    <p className="sm mu">Sửa trực tiếp tệp cấu hình của SillyTavern. Dùng dấu cách để thụt lề, không dùng phím Tab.</p>
    <textarea
      className="code"
      value={draft}
      spellCheck={false}
      aria-label="config.yaml"
      onChange={(event) => setDraft(event.target.value)}
    />
    {syntaxError ? <p className="sm tone-bad" role="alert">{syntaxError}</p> : null}
    <Button tone="go" full disabled={syntaxError !== null || draft === initial} onClick={() => onSave(draft)}>Lưu</Button>
  </Sheet>;
}

/** SillyTavern's own configuration, grouped in plain Vietnamese with search and raw YAML editor. */
export function Tune() {
  const { go, start } = useWorld();
  const { say } = useTalk();
  const [cfg, patchCfg] = useMockSettings();

  const [draft, setDraft] = useState<TuneState>(cfg.tune);
  const [query, setQuery] = useState('');
  const [proxyTest, setProxyTest] = useState<{ readonly status: 'idle' | 'testing' | 'ok' | 'bad'; readonly text: string }>({ status: 'idle', text: '' });
  const [yamlOpen, setYamlOpen] = useState(false);

  const dirty = JSON.stringify(draft) !== JSON.stringify(cfg.tune);
  const q = query.trim().toLowerCase();
  const match = (words: string): boolean => q === '' || words.toLowerCase().includes(q);

  const showDiskCache = match('nhớ đệm nhân vật mở nhanh useDiskCache cache chat');
  const showThumbs = match('nén ảnh xem trước thumbnails chất lượng chat');
  const showChatBackups = match('tự lưu bản cũ của chat backups.chat.enabled');
  const showChatGroup = showDiskCache || showThumbs || showChatBackups;

  const showExt = match('cho phép tiện ích extensions.enabled mở rộng');
  const showExtAuto = match('tự cập nhật tiện ích extensions.autoUpdate');
  const showPlugins = match('plugin máy chủ enableServerPlugins');
  const showExtGroup = showExt || showExtAuto || showPlugins;

  const showKeys = match('hiện khoá api đã nhập allowKeysExposure riêng tư');
  const showProxy = match('đi qua proxy mạng requestProxy địa chỉ thử');
  const showYaml = match('sửa tệp config.yaml cấu hình yaml');
  const hasAny = showChatGroup || showExtGroup || showKeys || showProxy || showYaml;

  const testProxy = (): void => {
    const trimmed = draft.proxyUrl.trim();
    if (!trimmed || !/^(?:https?|socks[45]h?):\/\/[^/\s]+:\d+$/iu.test(trimmed)) {
      setProxyTest({ status: 'bad', text: 'Địa chỉ chưa đúng, ví dụ http://127.0.0.1:7890' });
      return;
    }
    setProxyTest({ status: 'testing', text: 'Đang thử kết nối...' });
    window.setTimeout(() => {
      setProxyTest({ status: 'ok', text: 'Kết nối tốt (112 ms)' });
      say('Proxy hoạt động bình thường');
    }, 750);
  };

  const saveAndRestart = (): void => {
    patchCfg({ tune: draft, rawYamlOverride: null });
    start();
    say('Đã lưu và đang khởi động lại SillyTavern');
  };

  const discard = (): void => {
    setDraft(cfg.tune);
    setProxyTest({ status: 'idle', text: '' });
    say('Đã bỏ các thay đổi');
  };

  const currentYaml = cfg.rawYamlOverride ?? buildConfigYaml(draft, cfg.stPort);

  return <Page t={t} title="Tuỳ chỉnh SillyTavern" back={() => go('settings')}>
    <div className="set-search">
      <Search size={18} className="set-search-ico" aria-hidden="true" />
      <input
        type="search"
        placeholder="Tìm cài đặt của SillyTavern..."
        aria-label="Tìm cài đặt của SillyTavern"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {query ? <button type="button" className="set-search-clear" aria-label="Xoá từ tìm kiếm" onClick={() => setQuery('')}>
        <X size={16} aria-hidden="true" />
      </button> : null}
    </div>

    {!hasAny ? <div className="card card-pad center">
      <b>Không tìm thấy cài đặt nào</b>
      <p className="sm mu">Thử từ khoá khác như proxy, tiện ích hoặc ảnh xem trước</p>
    </div> : <div className="cols cols-even">
      <div className="col">
        {showChatGroup ? <Group title="Chat">
          {showDiskCache ? <SwitchLine
            icon={Zap}
            tint="blue"
            title="Nhớ đệm nhân vật để mở nhanh"
            note="Giữ sẵn dữ liệu thẻ nhân vật trên máy"
            hint="Giảm thời gian mở khi bạn có nhiều nhân vật."
            on={draft.diskCache}
            onChange={(next) => setDraft((now) => ({ ...now, diskCache: next }))}
          /> : null}
          {showThumbs ? <SwitchLine
            icon={Image}
            tint="blue"
            title="Nén ảnh xem trước"
            note="Giảm dung lượng ảnh đại diện khi cuộn danh sách"
            hint="Tạo ảnh thu nhỏ nhẹ hơn để mượt hơn trên điện thoại."
            on={draft.compressThumbs}
            onChange={(next) => setDraft((now) => ({ ...now, compressThumbs: next }))}
          /> : null}
          {showChatBackups ? <SwitchLine
            icon={History}
            tint="green"
            title="Tự lưu bản cũ của chat"
            note="Giữ tối đa 50 bản gần nhất cho mỗi chat"
            hint="SillyTavern tự ghi bản dự phòng mỗi khi cuộc trò chuyện thay đổi."
            on={draft.chatBackups}
            onChange={(next) => setDraft((now) => ({ ...now, chatBackups: next }))}
          /> : null}
        </Group> : null}

        {showExtGroup ? <Group title="Tiện ích của SillyTavern">
          {showExt ? <SwitchLine
            icon={Puzzle}
            tint="blue"
            title="Cho phép tiện ích"
            note="Bật các tiện ích mở rộng bạn cài trong SillyTavern"
            hint="Tắt tạm mục này nếu SillyTavern bị lỗi sau khi bạn thêm tiện ích mới."
            on={draft.extensions}
            onChange={(next) => setDraft((now) => ({ ...now, extensions: next }))}
          /> : null}
          {showExtAuto ? <SwitchLine
            icon={RefreshCw}
            tint="green"
            title="Tự cập nhật tiện ích"
            note="Kiểm tra bản mới khi khởi động SillyTavern"
            hint="Tự cập nhật các tiện ích đã cài sẵn khi có bản mới."
            on={draft.extensionAutoUpdate}
            disabled={!draft.extensions}
            onChange={(next) => setDraft((now) => ({ ...now, extensionAutoUpdate: next }))}
          /> : null}
          {showPlugins ? <SwitchLine
            icon={ServerCog}
            tint="amber"
            title="Plugin máy chủ"
            note="Cho phép chạy plugin phụ bên cạnh SillyTavern"
            hint="Chỉ bật khi bạn cần tiện ích yêu cầu plugin máy chủ. Không đi kèm trong bản sao lưu."
            on={draft.serverPlugins}
            onChange={(next) => setDraft((now) => ({ ...now, serverPlugins: next }))}
          /> : null}
        </Group> : null}
      </div>

      <div className="col">
        {showKeys ? <Group title="Riêng tư">
          <SwitchLine
            icon={Eye}
            tint="amber"
            title="Hiện khoá API đã nhập"
            note="Cho phép xem lại khoá đã lưu trong SillyTavern"
            hint="Nên tắt để tránh lộ khoá API khi bạn chụp ảnh màn hình."
            on={draft.allowKeysExposure}
            onChange={(next) => setDraft((now) => ({ ...now, allowKeysExposure: next }))}
          />
        </Group> : null}

        {showProxy ? <Group title="Mạng">
          <div>
            <SwitchLine
              icon={Globe}
              tint="blue"
              title="Đi qua proxy"
              note="Gửi yêu cầu AI qua địa chỉ trung gian"
              hint="Dùng khi mạng của bạn chặn kết nối tới dịch vụ AI."
              on={draft.proxyEnabled}
              onChange={(next) => {
                setDraft((now) => ({ ...now, proxyEnabled: next }));
                setProxyTest({ status: 'idle', text: '' });
              }}
            />
            {draft.proxyEnabled ? <div className="set-sub">
              <div className="set-proxy-row">
                <Field
                  label="Địa chỉ proxy"
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="http://127.0.0.1:7890"
                  value={draft.proxyUrl}
                  error={proxyTest.status === 'bad' ? proxyTest.text : null}
                  onChange={(event) => {
                    setDraft((now) => ({ ...now, proxyUrl: event.target.value }));
                    setProxyTest({ status: 'idle', text: '' });
                  }}
                />
                <Button size="small" disabled={proxyTest.status === 'testing'} onClick={testProxy}>
                  {proxyTest.status === 'testing' ? 'Đang thử...' : 'Thử'}
                </Button>
              </div>
              {proxyTest.status === 'ok' ? <Done>{proxyTest.text}</Done> : null}
            </div> : null}
          </div>
        </Group> : null}

        {showYaml ? <Group title="Tệp cấu hình">
          <Line
            icon={FileCode2}
            tint="grey"
            title="Sửa tệp config.yaml"
            note="Mở trình soạn trực tiếp cho mọi tuỳ chọn gốc"
            onPress={() => setYamlOpen(true)}
          />
        </Group> : null}
      </div>
    </div>}

    {dirty ? <div className="set-savebar" role="region" aria-label="Lưu thay đổi">
      <span className="grow"><b>Có thay đổi chưa lưu</b></span>
      <Button size="small" onClick={discard}>Bỏ</Button>
      <Button size="small" tone="go" onClick={saveAndRestart}>Lưu và khởi động lại SillyTavern</Button>
    </div> : null}

    {yamlOpen ? <YamlEditorSheet
      initial={currentYaml}
      onClose={() => setYamlOpen(false)}
      onSave={(nextText) => {
        patchCfg({ rawYamlOverride: nextText });
        setYamlOpen(false);
        start();
        say('Đã lưu config.yaml và khởi động lại SillyTavern');
      }}
    /> : null}
  </Page>;
}

const CPU_POINTS = [14, 16, 15, 22, 26, 20, 17, 15, 19, 24, 21, 18, 16, 14, 15, 19, 28, 31, 25, 21, 18, 16, 17, 20, 19, 17, 16, 18, 19, 18] as const;
const RAM_POINTS = [24, 25, 25, 26, 26, 27, 27, 26, 27, 28, 29, 28, 28, 27, 28, 29, 30, 30, 29, 29, 28, 28, 28, 29, 29, 28, 28, 28, 28, 28] as const;
const DISK_POINTS = [30, 30, 30, 30, 31, 31, 31, 31, 31, 31, 31, 31, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32] as const;

/** A lightweight 30-point SVG line chart without gradients or external chart libraries. */
function Sparkline({ points, tone }: { points: readonly number[]; tone: 'primary' | 'success' | 'amber' }) {
  const width = 180;
  const height = 42;
  const padY = 4;
  const span = points.length > 1 ? points.length - 1 : 1;
  const path = points.map((value, index) => {
    const x = (index / span) * width;
    const clamped = Math.min(100, Math.max(0, value));
    const y = height - padY - (clamped / 100) * (height - padY * 2);
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
  return <svg className="set-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
    <line className="set-spark-base" x1="0" y1={height - 2} x2={width} y2={height - 2} />
    <path className="set-spark-line" data-tone={tone} d={path} />
  </svg>;
}

/** Machine health, disk breakdown, saver mode, and memory limit for SillyTavern. */
export function Machine() {
  const { go } = useWorld();
  const { ask, say } = useTalk();
  const [cfg, patchCfg] = useMockSettings();

  const diskUsedGb = 41 - (cfg.backupsCleared ? 2 : 0) - (cfg.cacheCleared ? 0.2 : 0);
  const diskPercent = Math.round((diskUsedGb / 128) * 100);
  const diskLabel = `${diskUsedGb % 1 === 0 ? diskUsedGb : diskUsedGb.toFixed(1).replace('.', ',')} / 128 GB`;
  const diskPoints = cfg.backupsCleared || cfg.cacheCleared
    ? [...DISK_POINTS.slice(0, 27), diskPercent, diskPercent, diskPercent]
    : DISK_POINTS;

  const stmTotalGb = 1.1 + 0.412 + (cfg.backupsCleared ? 0.412 : 2.4) + (cfg.cacheCleared ? 0 : 0.186);

  const cleanBackups = (): void => {
    ask({
      title: 'Dọn bản sao lưu cũ trên máy?',
      text: <p>Giữ lại bản mới nhất trên máy này và xoá các bản cũ để giải phóng khoảng 2,0 GB. Bản trên kho lưu trữ đám mây vẫn còn nguyên.</p>,
      act: 'Dọn bản cũ',
      tone: 'go',
      onYes: () => {
        patchCfg({ backupsCleared: true });
        say('Đã dọn 2,0 GB bản sao lưu cũ', { undo: () => patchCfg({ backupsCleared: false }) });
      },
    });
  };

  const clearCache = (): void => {
    patchCfg({ cacheCleared: true });
    say('Đã xoá 186 MB bộ nhớ đệm', { undo: () => patchCfg({ cacheCleared: false }) });
  };

  return <Page t={t} title="Bộ nhớ và dung lượng" back={() => go('settings')}>
    <div className="set-metrics">
      <section className="card set-metric" aria-label="CPU">
        <div className="set-metric-head">
          <Badge icon={Cpu} tint="blue" />
          <div className="grow">
            <b>CPU</b>
            <br />
            <span className="sm mu">30 phút gần đây</span>
          </div>
        </div>
        <div className="set-metric-val">18%</div>
        <Meter percent={18} />
        <Sparkline points={CPU_POINTS} tone="primary" />
      </section>

      <section className="card set-metric" aria-label="Bộ nhớ">
        <div className="set-metric-head">
          <Badge icon={MemoryStick} tint="green" />
          <div className="grow">
            <b>Bộ nhớ</b>
            <br />
            <span className="sm mu">28% đang dùng</span>
          </div>
        </div>
        <div className="set-metric-val">2,1 / 7,6 GB</div>
        <Meter percent={28} />
        <Sparkline points={RAM_POINTS} tone="success" />
      </section>

      <section className="card set-metric" aria-label="Ổ đĩa">
        <div className="set-metric-head">
          <Badge icon={HardDrive} tint="amber" />
          <div className="grow">
            <b>Ổ đĩa</b>
            <br />
            <span className="sm mu">{diskPercent}% đang dùng</span>
          </div>
        </div>
        <div className="set-metric-val">{diskLabel}</div>
        <Meter percent={diskPercent} />
        <Sparkline points={diskPoints} tone="amber" />
      </section>
    </div>

    <div className="cols cols-even">
      <div className="col">
        <Group title="STM đang chiếm bao nhiêu chỗ" end={<span className="sm mu nums">{stmTotalGb.toFixed(1).replace('.', ',')} GB</span>}>
          <Line icon={Sparkles} tint="blue" title="SillyTavern" note="Chương trình và thư viện chạy" value="1,1 GB" />
          <Line icon={MessagesSquare} tint="green" title="Dữ liệu của bạn" note="128 chat và 24 nhân vật" value="412 MB" />
          <Line
            icon={Archive}
            tint="amber"
            title="Bản sao lưu trên máy"
            note={cfg.backupsCleared ? '412 MB · Chỉ giữ bản gần nhất' : '2,4 GB · 6 bản lưu cũ'}
            end={cfg.backupsCleared
              ? <Done>Đã dọn</Done>
              : <Button size="small" onClick={cleanBackups}>Dọn bản cũ</Button>}
          />
          <Line
            icon={FolderClock}
            tint="grey"
            title="Bộ nhớ đệm"
            note={cfg.cacheCleared ? '0 MB · Ảnh thu nhỏ và tệp tạm' : '186 MB · Ảnh thu nhỏ và tệp tạm'}
            end={cfg.cacheCleared
              ? <Done>Đã xoá</Done>
              : <Button size="small" onClick={clearCache}>Xoá</Button>}
          />
        </Group>
      </div>

      <div className="col">
        <Group title="Tối ưu cho máy này">
          <SwitchLine
            icon={Leaf}
            tint="green"
            title="Chế độ tiết kiệm bộ nhớ"
            note="Không giữ bản sao phụ trên máy"
            hint="Dành tối đa dung lượng cho SillyTavern khi máy ít bộ nhớ. Chỉ nên bật khi bạn đã nối kho lưu trữ đám mây."
            on={cfg.saverMode}
            onChange={(next) => {
              patchCfg({ saverMode: next });
              say(next ? 'Đã bật chế độ tiết kiệm bộ nhớ' : 'Đã tắt chế độ tiết kiệm bộ nhớ');
            }}
          />
          <div>
            <div className="row line2">
              <Badge icon={MemoryStick} tint="blue" />
              <span className="line2-words">
                <span className="line2-title">Bộ nhớ dành cho SillyTavern</span>
                <span className="sm mu line2-note">Mức bộ nhớ tối đa SillyTavern được dùng</span>
              </span>
              <Hint text="Chọn Tự động để STM tự canh theo bộ nhớ của máy này. Tăng mức nếu bạn có rất nhiều nhân vật hoặc đoạn chat dài." t={t} />
              <span className="grow" />
            </div>
            <div className="set-choice-row">
              <Choice<MemLimit>
                label="Bộ nhớ dành cho SillyTavern"
                value={cfg.memLimit}
                options={[
                  { id: 'auto', label: 'Tự động' },
                  { id: '2gb', label: '2 GB' },
                  { id: '4gb', label: '4 GB' },
                ]}
                onPick={(next) => {
                  patchCfg({ memLimit: next });
                  say('Sẽ áp dụng ở lần khởi động SillyTavern tới');
                }}
              />
            </div>
          </div>
        </Group>
      </div>
    </div>
  </Page>;
}

function AdminPasswordSheet({ hasPassword, onClose, onSaved }: { hasPassword: boolean; onClose: () => void; onSaved: (setNow: boolean) => void }) {
  const { ask, say } = useTalk();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (password.length < 6) {
      setError('Hãy dùng ít nhất 6 ký tự.');
      return;
    }
    say(hasPassword ? 'Đã đổi mật khẩu quản trị' : 'Đã đặt mật khẩu quản trị');
    onSaved(true);
    onClose();
  };

  const remove = (): void => {
    ask({
      title: 'Bỏ mật khẩu quản trị?',
      text: <p>Ứng dụng trên máy này vẫn mở thẳng như cũ, nhưng trình duyệt máy khác sẽ không vào được STM cho đến khi bạn đặt lại.</p>,
      act: 'Bỏ mật khẩu',
      tone: 'bad',
      onYes: () => {
        say('Đã bỏ mật khẩu quản trị');
        onSaved(false);
        onClose();
      },
    });
  };

  return <Sheet t={t} title={hasPassword ? 'Đổi mật khẩu quản trị' : 'Đặt mật khẩu quản trị'} onClose={onClose}>
    <p className="mu">Dùng khi bạn mở trang quản lý STM từ trình duyệt ở máy khác.</p>
    <form className="stack" onSubmit={submit}>
      <Field
        label="Mật khẩu mới"
        type="password"
        autoComplete="new-password"
        placeholder="Ít nhất 6 ký tự"
        value={password}
        error={error}
        onChange={(event) => { setPassword(event.target.value); setError(null); }}
      />
      <Button type="submit" tone="go" full disabled={password.length === 0}>Lưu mật khẩu</Button>
      {hasPassword ? <Button tone="text" full onClick={remove}>Bỏ mật khẩu</Button> : null}
    </form>
  </Sheet>;
}

/** Infrequently needed system, port, session, and maintenance controls. */
export function Advanced() {
  const { version, install, set, go } = useWorld();
  const { ask, say } = useTalk();
  const [cfg, patchCfg] = useMockSettings();

  const [stmPortText, setStmPortText] = useState(String(cfg.stmPort));
  const [stPortText, setStPortText] = useState(String(cfg.stPort));
  const [portError, setPortError] = useState<string | null>(null);
  const [pwOpen, setPwOpen] = useState(false);

  const portsDirty = stmPortText !== String(cfg.stmPort) || stPortText !== String(cfg.stPort);

  const savePorts = (event: FormEvent): void => {
    event.preventDefault();
    const p1 = Number(stmPortText);
    const p2 = Number(stPortText);
    if (!Number.isInteger(p1) || p1 < 1024 || p1 > 65535 || !Number.isInteger(p2) || p2 < 1024 || p2 > 65535) {
      setPortError('Số cổng phải nằm trong khoảng 1024 đến 65535.');
      return;
    }
    if (p1 === p2) {
      setPortError('Cổng của STM và SillyTavern phải khác nhau.');
      return;
    }
    setPortError(null);
    patchCfg({ stmPort: p1, stPort: p2 });
    say('Đã lưu cổng. Khởi động lại STM để áp dụng.');
  };

  const signOutDevice = (device: SignedDevice): void => {
    ask({
      title: `Đăng xuất ${device.name}?`,
      text: <p>Máy này sẽ phải nhập lại mật khẩu hoặc mã PIN ở lần truy cập tới.</p>,
      act: 'Đăng xuất',
      tone: 'bad',
      onYes: () => {
        const previous = cfg.signedDevices;
        patchCfg({ signedDevices: previous.filter((item) => item.id !== device.id) });
        say(`Đã đăng xuất ${device.name}`, { undo: () => patchCfg({ signedDevices: previous }) });
      },
    });
  };

  const reinstallSt = (): void => {
    ask({
      title: 'Cài lại SillyTavern?',
      text: <p>Tải lại đúng bản {version} đang dùng. Chat, nhân vật và bản sao lưu giữ nguyên.</p>,
      act: 'Cài lại',
      tone: 'go',
      onYes: () => {
        install(version);
        say(`Đang cài lại SillyTavern ${version}`);
      },
    });
  };

  const removeSt = (): void => {
    ask({
      title: 'Gỡ SillyTavern?',
      text: <p>Chỉ gỡ phần chạy SillyTavern. Toàn bộ chat, nhân vật và bản sao lưu trên máy này vẫn còn nguyên.</p>,
      act: 'Gỡ SillyTavern',
      tone: 'bad',
      onYes: () => {
        set({ run: 'missing' });
        say('Đã gỡ SillyTavern', { undo: () => set({ run: 'running' }) });
      },
    });
  };

  const resetDefaults = (): void => {
    ask({
      title: 'Đưa cài đặt về mặc định?',
      text: <p>Cổng mạng, giao diện và mọi tuỳ chỉnh của STM và SillyTavern sẽ về như lúc mới cài. Chat và nhân vật giữ nguyên.</p>,
      act: 'Đưa về mặc định',
      tone: 'bad',
      onYes: () => {
        patchCfg({
          autoStart: INITIAL_STORE.autoStart,
          theme: INITIAL_STORE.theme,
          keepAwake: INITIAL_STORE.keepAwake,
          tune: DEFAULT_TUNE,
          rawYamlOverride: null,
          saverMode: false,
          memLimit: 'auto',
          stmPort: INITIAL_STORE.stmPort,
          stPort: INITIAL_STORE.stPort,
          telemetry: false,
        });
        setStmPortText(String(INITIAL_STORE.stmPort));
        setStPortText(String(INITIAL_STORE.stPort));
        setPortError(null);
        set({ dark: false });
        say('Đã đưa cài đặt về mặc định');
      },
    });
  };

  return <Page t={t} title="Nâng cao" back={() => go('settings')}>
    <div className="cols cols-even">
      <div className="col">
        <Group title="Cổng mạng">
          <form className="card-pad" onSubmit={savePorts}>
            <div className="set-port-grid">
              <Field
                label="Cổng của STM"
                type="number"
                inputMode="numeric"
                min={1024}
                max={65535}
                value={stmPortText}
                onChange={(event) => { setStmPortText(event.target.value); setPortError(null); }}
              />
              <Field
                label="Cổng của SillyTavern"
                type="number"
                inputMode="numeric"
                min={1024}
                max={65535}
                value={stPortText}
                onChange={(event) => { setStPortText(event.target.value); setPortError(null); }}
              />
            </div>
            {portError ? <p className="sm tone-bad" role="alert">{portError}</p> : null}
            <Button type="submit" tone={portsDirty ? 'go' : 'plain'} full disabled={!portsDirty}>Lưu cổng</Button>
          </form>
        </Group>

        <Group title="Bảo trì">
          <Line
            icon={Download}
            tint="blue"
            title="Cài lại SillyTavern"
            note={`Tải lại bản ${version}, giữ nguyên dữ liệu`}
            onPress={reinstallSt}
          />
          <Line
            icon={Trash2}
            danger
            title="Gỡ SillyTavern"
            note="Chỉ gỡ chương trình, chat và nhân vật vẫn còn"
            onPress={removeSt}
          />
          <Line
            icon={RotateCcw}
            tint="amber"
            title="Đưa cài đặt về mặc định"
            note="Đặt lại tuỳ chỉnh của STM và SillyTavern"
            onPress={resetDefaults}
          />
        </Group>
      </div>

      <div className="col">
        <Group title="Bảo mật">
          <Line
            icon={Lock}
            tint="amber"
            title="Mật khẩu quản trị"
            note={cfg.adminPasswordSet ? 'Đã đặt cho trình duyệt máy khác' : 'Chưa đặt mật khẩu'}
            end={<Button size="small" onClick={() => setPwOpen(true)}>{cfg.adminPasswordSet ? 'Đổi' : 'Đặt'}</Button>}
          />
        </Group>

        <Group title="Máy đã đăng nhập">
          {cfg.signedDevices.length === 0 ? <div className="card-pad center">
            <p className="sm mu">Không còn máy nào khác đang đăng nhập</p>
          </div> : cfg.signedDevices.map((device) => (
            <Line
              key={device.id}
              icon={device.kind === 'desktop' ? Monitor : Smartphone}
              tint="blue"
              title={device.name}
              note={device.detail}
              end={<Button size="small" tone="bad" onClick={() => signOutDevice(device)}>Đăng xuất</Button>}
            />
          ))}
        </Group>

        <Group title="Số liệu">
          <SwitchLine
            icon={BarChart3}
            tint="grey"
            title="Gửi số liệu ẩn danh"
            note="Giúp phát hiện sớm lỗi cài đặt và khởi chạy"
            hint="Chỉ gửi phiên bản STM, phiên bản SillyTavern, loại máy (Android hoặc Windows) và mã lỗi khi gặp sự cố. Không bao giờ gửi chat, nhân vật, địa chỉ hay khoá API."
            on={cfg.telemetry}
            onChange={(next) => {
              patchCfg({ telemetry: next });
              say(next ? 'Đã bật gửi số liệu ẩn danh' : 'Đã tắt gửi số liệu ẩn danh');
            }}
          />
        </Group>
      </div>
    </div>

    {pwOpen ? <AdminPasswordSheet
      hasPassword={cfg.adminPasswordSet}
      onClose={() => setPwOpen(false)}
      onSaved={(setNow) => patchCfg({ adminPasswordSet: setNow })}
    /> : null}
  </Page>;
}
