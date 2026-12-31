/**
 * First-run setup: greet, optionally bring existing data in, install with live
 * stages, then hand straight over to SillyTavern once the lamps light up.
 */
import { useEffect, useRef, useState } from 'react';
import {
  Check, ChevronRight, CircleDot, Cloud, DatabaseBackup, FileArchive,
  Loader2, MessageCircle, MonitorSmartphone, Smartphone, Terminal, Wifi, WifiOff,
} from 'lucide-react';
import { Bar, Button, Field, Icon, Mark, Notice, Sheet, useTalk } from '../src/app/kit.js';
import { translator } from '../src/i18n.js';
import { Badge, Choice, Done, Group, Line, t as viT, TavernPicture, type Glyph } from './ui.js';
import { useWorld, type Copy, type RunState } from './world.js';
import './welcome.css';

type Step = 'greet' | 'sources' | 'source' | 'installing' | 'done';
type SourceKind = 'drive' | 'zip' | 'termux' | 'machine';
type Lang = 'vi' | 'en';
type TermsTab = 'terms' | 'privacy' | 'disclaimer';

interface StageSpec {
  readonly id: string;
  readonly labelVi: string;
  readonly labelEn: string;
  readonly start: number;
  readonly end: number;
}

const FRESH_STAGES: readonly StageSpec[] = [
  { id: 'download', labelVi: 'Tải SillyTavern', labelEn: 'Download SillyTavern', start: 0, end: 40 },
  { id: 'deps', labelVi: 'Cài các phần cần thiết', labelEn: 'Install required parts', start: 40, end: 82 },
  { id: 'light', labelVi: 'Bật đèn', labelEn: 'Turn on the lights', start: 82, end: 100 },
];

const IMPORT_STAGES: readonly StageSpec[] = [
  { id: 'download', labelVi: 'Tải SillyTavern', labelEn: 'Download SillyTavern', start: 0, end: 30 },
  { id: 'deps', labelVi: 'Cài các phần cần thiết', labelEn: 'Install required parts', start: 30, end: 60 },
  { id: 'import', labelVi: 'Đưa dữ liệu vào', labelEn: 'Bring your data in', start: 60, end: 82 },
  { id: 'light', labelVi: 'Bật đèn', labelEn: 'Turn on the lights', start: 82, end: 100 },
];

const TIPS: readonly { readonly icon: Glyph; readonly vi: string; readonly en: string }[] = [
  {
    icon: CircleDot,
    vi: 'Trong SillyTavern có nút tròn STM ở cạnh màn hình để sao lưu nhanh và dịch prompt.',
    en: 'Tap the floating STM button inside SillyTavern for quick backups and prompt translation.',
  },
  {
    icon: Cloud,
    vi: 'Bật tự sao lưu để đổi máy hay mất điện thoại cũng không mất chat.',
    en: 'Turn on automatic backup so switching or losing a device never loses your chats.',
  },
  {
    icon: Smartphone,
    vi: 'Bạn có thể mở SillyTavern trên điện thoại hoặc máy tính bảng khác cùng mạng Wi-Fi.',
    en: 'You can open SillyTavern from another phone or tablet on the same Wi-Fi network.',
  },
];

/** 50 ticks of +2% every 180 ms finishes in 9 seconds without jumping back. */
const TICK_MS = 180;
const TICK_STEP = 2;
const TIP_MS = 3000;
const DONE_HOLD_MS = 550;

const enT = translator('en');

function TermsSheet({ lang, onClose }: { lang: Lang; onClose: () => void }) {
  const [tab, setTab] = useState<TermsTab>('terms');
  const activeT = lang === 'vi' ? viT : enT;
  const vi = lang === 'vi';
  return <Sheet t={activeT} title={vi ? 'Điều khoản sử dụng' : 'Terms and notices'} onClose={onClose}>
    <Choice
      label={vi ? 'Mục điều khoản' : 'Legal section'}
      value={tab}
      options={[
        { id: 'terms', label: vi ? 'Điều khoản' : 'Terms' },
        { id: 'privacy', label: vi ? 'Riêng tư' : 'Privacy' },
        { id: 'disclaimer', label: vi ? 'Miễn trừ' : 'Notice' },
      ]}
      onPick={setTab}
    />
    {tab === 'terms' ? <div className="w-sheet-copy sm">
      <p>{vi
        ? 'STM là công cụ mã nguồn mở giúp bạn cài đặt, chạy và sao lưu SillyTavern ngay trên máy của mình.'
        : 'STM is an open-source tool that helps you install, run, and back up SillyTavern on your own device.'}</p>
      <p>{vi
        ? 'Bạn tự chịu trách nhiệm với nội dung trò chuyện và dịch vụ AI mà bạn kết nối trong SillyTavern.'
        : 'You stay responsible for your chat content and any AI service you connect in SillyTavern.'}</p>
      <p className="mu">{vi
        ? 'Bạn có thể gỡ bỏ STM hoặc mang toàn bộ dữ liệu đi bất cứ lúc nào.'
        : 'You can uninstall STM or export all your data at any time.'}</p>
    </div> : null}
    {tab === 'privacy' ? <div className="w-sheet-copy sm">
      <p>{vi
        ? 'Chat, nhân vật và cài đặt nằm trực tiếp trên máy này. STM không có máy chủ thu thập cuộc trò chuyện của bạn.'
        : 'Your chats, characters, and settings stay on this device. STM runs no server that collects your chats.'}</p>
      <p>{vi
        ? 'Khi bạn bật sao lưu, dữ liệu được gửi thẳng tới kho lưu trữ riêng mà bạn chọn (như Google Drive hoặc Cloudflare R2).'
        : 'When you enable backups, data goes straight to the storage you connect, such as Google Drive or Cloudflare R2.'}</p>
    </div> : null}
    {tab === 'disclaimer' ? <div className="w-sheet-copy sm">
      <p>{vi
        ? 'STM là dự án độc lập, không trực thuộc đội ngũ SillyTavern hay các nhà cung cấp mô hình AI.'
        : 'STM is an independent project and is not affiliated with SillyTavern or any AI model provider.'}</p>
      <p className="mu">{vi
        ? 'Phần mềm được cung cấp nguyên trạng; hãy bật tự sao lưu để giữ an toàn cho dữ liệu quan trọng.'
        : 'The software is provided as is. Turn on automatic backup to keep important chats safe.'}</p>
    </div> : null}
    <Button tone="go" full onClick={onClose}>{vi ? 'Đã hiểu' : 'Got it'}</Button>
  </Sheet>;
}

/** First-run screen: greet, optional data pickup, live install, ready hand-off. */
export function Welcome() {
  const { newest, account, set, go, openTavern } = useWorld();
  const { ask, say } = useTalk();

  const [lang, setLang] = useState<Lang>('vi');
  const [step, setStep] = useState<Step>('greet');
  const [source, setSource] = useState<SourceKind | null>(null);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [sourceReady, setSourceReady] = useState(false);
  const [driveAccount, setDriveAccount] = useState(account);
  const [zipFileName, setZipFileName] = useState('sillytavern-backup.zip');
  const [machineAddress, setMachineAddress] = useState('');
  const [machineError, setMachineError] = useState<string | null>(null);
  const [machineLabel, setMachineLabel] = useState('192.168.1.20');

  const [percent, setPercent] = useState(0);
  const [netError, setNetError] = useState(false);
  const [tipIndex, setTipIndex] = useState(0);

  const [driveLinked, setDriveLinked] = useState(false);
  const [linkingDrive, setLinkingDrive] = useState(false);
  const [inviteDismissed, setInviteDismissed] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);

  const actionTimer = useRef<number | undefined>(undefined);
  const vi = lang === 'vi';
  const stages = source ? IMPORT_STAGES : FRESH_STAGES;
  const lightStage = stages[stages.length - 1];
  const lightStart = lightStage ? lightStage.start : 82;

  const clearActionTimer = (): void => {
    window.clearTimeout(actionTimer.current);
    actionTimer.current = undefined;
  };

  useEffect(() => () => window.clearTimeout(actionTimer.current), []);

  // Advance install progress smoothly and pause in place when network drops.
  useEffect(() => {
    if (step !== 'installing' || netError || percent >= 100) return undefined;
    const timer = window.setInterval(() => {
      setPercent((now) => Math.min(100, now + TICK_STEP));
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [step, netError, percent >= 100]);

  // Hold briefly at 100% so the lit lamps and final check mark register cleanly.
  useEffect(() => {
    if (step !== 'installing' || percent < 100) return undefined;
    const timer = window.setTimeout(() => setStep('done'), DONE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [step, percent]);

  // Rotate short tips every 3 seconds while the installer works.
  useEffect(() => {
    if (step !== 'installing') return undefined;
    const timer = window.setInterval(() => {
      setTipIndex((now) => (now + 1) % TIPS.length);
    }, TIP_MS);
    return () => window.clearInterval(timer);
  }, [step]);

  const scheduleAction = (ms: number, run: () => void): void => {
    clearActionTimer();
    actionTimer.current = window.setTimeout(() => {
      actionTimer.current = undefined;
      run();
    }, ms);
  };

  const startInstall = (pickedSource: SourceKind | null): void => {
    clearActionTimer();
    setSource(pickedSource);
    setPercent(0);
    setNetError(false);
    setTipIndex(0);
    setDriveLinked(pickedSource === 'drive');
    setLinkingDrive(false);
    setInviteDismissed(false);
    setStep('installing');
  };

  const openSource = (picked: SourceKind): void => {
    clearActionTimer();
    setSource(picked);
    setSourceReady(false);
    setMachineError(null);
    setStep('source');
    // Termux is local to this device, so scan right away to save a tap.
    if (picked === 'termux') {
      setSourceBusy(true);
      scheduleAction(650, () => {
        setSourceBusy(false);
        setSourceReady(true);
      });
    } else {
      setSourceBusy(false);
    }
  };

  const simulateDriveSignIn = (nextAccount?: string): void => {
    setSourceBusy(true);
    setSourceReady(false);
    scheduleAction(650, () => {
      if (nextAccount) setDriveAccount(nextAccount);
      setSourceBusy(false);
      setSourceReady(true);
    });
  };

  const simulateZipPick = (fileName: string): void => {
    setSourceBusy(true);
    setSourceReady(false);
    scheduleAction(550, () => {
      setZipFileName(fileName);
      setSourceBusy(false);
      setSourceReady(true);
    });
  };

  const simulateTermuxScan = (): void => {
    setSourceBusy(true);
    setSourceReady(false);
    scheduleAction(600, () => {
      setSourceBusy(false);
      setSourceReady(true);
    });
  };

  const connectMachine = (rawAddress: string): void => {
    const clean = rawAddress.trim().replace(/^https?:\/\//u, '').replace(/\/$/u, '');
    if (!clean) {
      setMachineError(vi ? 'Hãy nhập địa chỉ STM hoặc chọn máy tìm thấy bên trên.' : 'Enter an STM address or pick a found device above.');
      return;
    }
    setMachineError(null);
    setSourceBusy(true);
    setSourceReady(false);
    scheduleAction(650, () => {
      setMachineLabel(clean);
      setSourceBusy(false);
      setSourceReady(true);
    });
  };

  const confirmCancel = (): void => {
    ask({
      title: vi ? 'Huỷ cài đặt?' : 'Cancel setup?',
      text: vi
        ? 'Quá trình cài sẽ dừng lại. Bạn có thể bắt đầu lại bất cứ lúc nào.'
        : 'Setup will stop here. You can start again whenever you are ready.',
      act: vi ? 'Huỷ cài đặt' : 'Cancel setup',
      tone: 'bad',
      onYes: () => {
        clearActionTimer();
        setPercent(0);
        setNetError(false);
        setStep('greet');
        say(vi ? 'Đã huỷ cài đặt' : 'Setup cancelled');
      },
    });
  };

  const linkDriveNow = (): void => {
    setLinkingDrive(true);
    scheduleAction(650, () => {
      setLinkingDrive(false);
      setDriveLinked(true);
      set({ store: 'drive', autoBackup: true });
      say(vi ? 'Đã nối Google Drive' : 'Google Drive connected');
    });
  };

  const buildCopies = (hasDrive: boolean): readonly Copy[] => {
    if (source === 'drive') {
      return [
        { id: 'c1', ago: 4, chats: 128, characters: 24, sizeMb: 412, here: true, cloud: true, why: 'auto' },
        { id: 'c2', ago: 34, chats: 128, characters: 24, sizeMb: 411, here: false, cloud: true, why: 'auto' },
        { id: 'c3', ago: 190, name: 'Trước khi đổi preset', chats: 127, characters: 24, sizeMb: 410, here: false, cloud: true, kept: true, why: 'hand' },
      ];
    }
    if (source === 'zip') {
      return [{ id: 'c1', ago: 4, name: zipFileName, chats: 128, characters: 24, sizeMb: 412, here: true, cloud: hasDrive, why: 'file' }];
    }
    if (source === 'termux') {
      return [{ id: 'c1', ago: 4, name: 'Từ Termux', chats: 128, characters: 24, sizeMb: 412, here: true, cloud: hasDrive, why: 'hand' }];
    }
    if (source === 'machine') {
      return [{ id: 'c1', ago: 4, name: `Từ ${machineLabel}`, chats: 128, characters: 24, sizeMb: 412, here: true, cloud: hasDrive, why: 'hand' }];
    }
    if (hasDrive) {
      return [{ id: 'c1', ago: 0, chats: 0, characters: 1, sizeMb: 12, here: true, cloud: true, why: 'auto' }];
    }
    return [];
  };

  const enterChat = (): void => {
    clearActionTimer();
    const hasDrive = source === 'drive' || driveLinked;
    set({
      run: 'running',
      version: newest,
      progress: null,
      store: hasDrive ? 'drive' : null,
      account: driveAccount,
      autoBackup: hasDrive,
      copies: buildCopies(hasDrive),
    });
    go('home');
    openTavern();
  };

  // Drive the tavern lamps from the setup phase: dark -> flicker -> lit.
  const pictureRun: RunState = step === 'done'
    ? 'running'
    : step === 'installing'
      ? percent >= 100
        ? 'running'
        : percent >= lightStart
          ? 'starting'
          : 'installing'
      : 'missing';

  const activeStage = stages.find((item) => percent < item.end) ?? lightStage;
  const activeTip = TIPS[tipIndex % TIPS.length] ?? TIPS[0];
  const TipIcon = activeTip ? activeTip.icon : Cloud;
  const compactVisual = step === 'sources' || step === 'source';

  return <div className="w-shell" data-compact={compactVisual || undefined}>
    <div className="w-visual">
      <TavernPicture run={pictureRun} tall />
    </div>

    <div className="w-main">
      <header className="w-top">
        <span className="w-brand">
          <Mark size={34} state={step === 'installing' ? 'busy' : 'running'} />
          <span>STM</span>
        </span>
        <div className="w-lang" role="radiogroup" aria-label={vi ? 'Ngôn ngữ' : 'Language'}>
          <button type="button" role="radio" aria-checked={lang === 'vi'} onClick={() => setLang('vi')}>Tiếng Việt</button>
          <button type="button" role="radio" aria-checked={lang === 'en'} onClick={() => setLang('en')}>English</button>
        </div>
      </header>

      <div className="w-body">
        {step === 'greet' ? <>
          <div className="w-head">
            <h1 className="w-title">{vi ? 'Cài SillyTavern trên máy này' : 'Install SillyTavern on this device'}</h1>
            <p className="w-sub">{vi
              ? 'STM lo tải, cài và giữ an toàn cho mọi cuộc chat của bạn.'
              : 'STM downloads, sets up, and keeps all your chats safe.'}</p>
          </div>
          <div className="w-actions">
            <Button tone="go" size="big" full onClick={() => startInstall(null)}>
              {vi ? 'Bắt đầu mới' : 'Start fresh'}
            </Button>
            <Button size="big" full onClick={() => setStep('sources')}>
              {vi ? 'Mình đã có dữ liệu' : 'I already have data'}
            </Button>
            <p className="w-terms">
              {vi ? 'Bắt đầu là bạn đồng ý với ' : 'By starting, you agree to the '}
              <button type="button" className="link-inline" aria-haspopup="dialog" onClick={() => setTermsOpen(true)}>
                {vi ? 'Điều khoản' : 'Terms'}
              </button>
              .
            </p>
          </div>
        </> : null}

        {step === 'sources' ? <>
          <div className="w-head">
            <div className="w-back-row">
              <button type="button" className="btn-icon" aria-label={vi ? 'Quay lại' : 'Back'} onClick={() => setStep('greet')}>
                <Icon name="back" size={24} />
              </button>
              <h1 className="w-title">{vi ? 'Dữ liệu đang ở đâu?' : 'Where is your data?'}</h1>
            </div>
            <p className="w-sub">{vi
              ? 'Chọn nơi lưu cũ, STM sẽ cài SillyTavern rồi đưa chat và nhân vật vào.'
              : 'Pick where your backup lives. STM will install SillyTavern and bring your chats in.'}</p>
          </div>

          <div className="w-sources">
            <Group>
              <Line
                icon={Cloud}
                tint="blue"
                title={vi ? 'Từ Google Drive' : 'From Google Drive'}
                note={vi ? 'Đã dùng STM trước đây' : 'Used STM before'}
                end={<span className="w-source-end">
                  <span className="tag tag-go">{vi ? 'Nhanh nhất' : 'Fastest'}</span>
                  <ChevronRight className="mu" size={18} aria-hidden="true" />
                </span>}
                onPress={() => openSource('drive')}
              />
              <Line
                icon={FileArchive}
                tint="amber"
                title={vi ? 'Tệp ZIP' : 'ZIP file'}
                note={vi ? 'Bản sao lưu từ STM hoặc SillyTavern' : 'Backup from STM or SillyTavern'}
                onPress={() => openSource('zip')}
              />
              <Line
                icon={Terminal}
                tint="green"
                title={vi ? 'Termux trên máy này' : 'Termux on this device'}
                note={vi ? 'SillyTavern đang cài sẵn trong Termux' : 'Existing SillyTavern in Termux'}
                onPress={() => openSource('termux')}
              />
              <Line
                icon={MonitorSmartphone}
                tint="grey"
                title={vi ? 'Máy khác đang chạy STM' : 'Another device running STM'}
                note={vi ? 'Chép qua Wi-Fi hoặc địa chỉ STM' : 'Transfer over Wi-Fi or STM address'}
                onPress={() => openSource('machine')}
              />
            </Group>
          </div>
        </> : null}

        {step === 'source' && source ? <>
          <div className="w-head">
            <div className="w-back-row">
              <button type="button" className="btn-icon" aria-label={vi ? 'Quay lại' : 'Back'} onClick={() => { clearActionTimer(); setSourceBusy(false); setStep('sources'); }}>
                <Icon name="back" size={24} />
              </button>
              <h1 className="w-title">
                {source === 'drive' ? (vi ? 'Từ Google Drive' : 'From Google Drive') : null}
                {source === 'zip' ? (vi ? 'Chọn tệp ZIP' : 'Pick a ZIP file') : null}
                {source === 'termux' ? (vi ? 'Termux trên máy này' : 'Termux on this device') : null}
                {source === 'machine' ? (vi ? 'Máy khác đang chạy STM' : 'Another device running STM') : null}
              </h1>
            </div>
          </div>

          {source === 'drive' ? (
            sourceBusy ? <section className="card card-pad" role="status">
              <div className="line"><Badge icon={Cloud} tint="blue" /><div className="grow"><b>{vi ? 'Đang kết nối Google Drive' : 'Connecting to Google Drive'}</b><br /><span className="sm mu">{vi ? 'Tìm bản sao lưu gần nhất của bạn...' : 'Looking for your latest backup...'}</span></div></div>
              <Bar percent={null} />
            </section> : sourceReady ? <>
              <section className="card card-pad">
                <div className="line">
                  <Badge icon={Cloud} tint="green" />
                  <div className="grow">
                    <b>{driveAccount}</b><br />
                    <span className="sm mu">Google Drive · 412 MB</span>
                  </div>
                  <Done>{vi ? 'Đã tìm thấy' : 'Found'}</Done>
                </div>
                <div className="well w-preview-meta">
                  <span className="w-preview-main">{vi ? '128 chat, 24 nhân vật, lưu 4 phút trước' : '128 chats, 24 characters, saved 4 minutes ago'}</span>
                  <span className="sm mu">{vi ? 'Tự sao lưu lên Google Drive sẽ được bật sẵn.' : 'Automatic backup to Google Drive will stay on.'}</span>
                </div>
              </section>
              <div className="w-actions">
                <Button tone="go" size="big" full onClick={() => startInstall('drive')}>{vi ? 'Dùng dữ liệu này' : 'Use this data'}</Button>
                <Button tone="text" full onClick={() => simulateDriveSignIn(driveAccount === 'ban@example.com' ? 'chat@example.com' : 'ban@example.com')}>
                  {vi ? 'Đổi tài khoản Google khác' : 'Use another Google account'}
                </Button>
              </div>
            </> : <section className="card card-pad">
              <div className="line">
                <Badge icon={Cloud} tint="blue" />
                <div className="grow">
                  <b>{vi ? 'Đăng nhập Google' : 'Sign in with Google'}</b><br />
                  <span className="sm mu">{vi ? 'STM chỉ đọc thư mục sao lưu của chính STM.' : 'STM only reads its own backup folder.'}</span>
                </div>
              </div>
              <Button tone="go" size="big" full onClick={() => simulateDriveSignIn()}>{vi ? 'Đăng nhập Google' : 'Sign in with Google'}</Button>
            </section>
          ) : null}

          {source === 'zip' ? (
            sourceBusy ? <section className="card card-pad" role="status">
              <div className="line"><Badge icon={FileArchive} tint="amber" /><div className="grow"><b>{vi ? 'Đang kiểm tra tệp ZIP' : 'Checking ZIP file'}</b><br /><span className="sm mu">{vi ? 'Đọc số lượng chat và nhân vật...' : 'Reading chats and characters...'}</span></div></div>
              <Bar percent={null} />
            </section> : sourceReady ? <>
              <section className="card card-pad">
                <div className="line">
                  <Badge icon={FileArchive} tint="green" />
                  <div className="grow">
                    <b>{zipFileName}</b><br />
                    <span className="sm mu">412 MB</span>
                  </div>
                  <Done>{vi ? 'Hợp lệ' : 'Valid'}</Done>
                </div>
                <div className="well w-preview-meta">
                  <span className="w-preview-main">{vi ? '128 chat, 24 nhân vật, lưu 4 phút trước' : '128 chats, 24 characters, saved 4 minutes ago'}</span>
                  <span className="sm mu">{vi ? 'Tệp gốc trên máy bạn vẫn được giữ nguyên.' : 'Your original file stays untouched.'}</span>
                </div>
              </section>
              <div className="w-actions">
                <Button tone="go" size="big" full onClick={() => startInstall('zip')}>{vi ? 'Dùng dữ liệu này' : 'Use this data'}</Button>
                <Button tone="text" full onClick={() => simulateZipPick(zipFileName === 'sillytavern-backup.zip' ? 'may-cu.zip' : 'sillytavern-backup.zip')}>
                  {vi ? 'Chọn tệp ZIP khác' : 'Choose another ZIP file'}
                </Button>
              </div>
            </> : <section className="card card-pad">
              <div className="line">
                <Badge icon={FileArchive} tint="amber" />
                <div className="grow">
                  <b>{vi ? 'Chọn tệp sao lưu trên máy' : 'Pick a backup file on this device'}</b><br />
                  <span className="sm mu">{vi ? 'Hỗ trợ tệp ZIP tải từ STM hoặc nén từ SillyTavern.' : 'Works with ZIP files from STM or SillyTavern.'}</span>
                </div>
              </div>
              <Button tone="go" size="big" full onClick={() => simulateZipPick('sillytavern-backup.zip')}>
                {vi ? 'Chọn tệp ZIP' : 'Choose ZIP file'}
              </Button>
            </section>
          ) : null}

          {source === 'termux' ? (
            sourceBusy ? <section className="card card-pad" role="status">
              <div className="line"><Badge icon={Terminal} tint="green" /><div className="grow"><b>{vi ? 'Đang tìm trong Termux' : 'Scanning Termux'}</b><br /><span className="sm mu">{vi ? 'Kiểm tra thư mục dữ liệu SillyTavern...' : 'Checking your SillyTavern data folder...'}</span></div></div>
              <Bar percent={null} />
            </section> : <>
              <section className="card card-pad">
                <div className="line">
                  <Badge icon={Terminal} tint="green" />
                  <div className="grow">
                    <b>{vi ? 'SillyTavern trong Termux' : 'SillyTavern in Termux'}</b><br />
                    <span className="sm mu">Termux · 412 MB</span>
                  </div>
                  <Done>{vi ? 'Đã tìm thấy' : 'Found'}</Done>
                </div>
                <div className="well w-preview-meta">
                  <span className="w-preview-main">{vi ? '128 chat, 24 nhân vật, lưu 4 phút trước' : '128 chats, 24 characters, saved 4 minutes ago'}</span>
                  <span className="sm mu">{vi ? 'STM chỉ chép dữ liệu sang, không xoá gì trong Termux.' : 'STM copies your data over and leaves Termux untouched.'}</span>
                </div>
              </section>
              <div className="w-actions">
                <Button tone="go" size="big" full onClick={() => startInstall('termux')}>{vi ? 'Dùng dữ liệu này' : 'Use this data'}</Button>
                <Button tone="text" full onClick={simulateTermuxScan}>{vi ? 'Quét lại' : 'Scan again'}</Button>
              </div>
            </>
          ) : null}

          {source === 'machine' ? (
            sourceBusy ? <section className="card card-pad" role="status">
              <div className="line"><Badge icon={MonitorSmartphone} tint="blue" /><div className="grow"><b>{vi ? 'Đang kết nối máy kia' : 'Connecting to the other device'}</b><br /><span className="sm mu">{vi ? 'Kiểm tra dữ liệu sẵn sàng để chép...' : 'Checking data ready to transfer...'}</span></div></div>
              <Bar percent={null} />
            </section> : sourceReady ? <>
              <section className="card card-pad">
                <div className="line">
                  <Badge icon={MonitorSmartphone} tint="green" />
                  <div className="grow">
                    <b>{machineLabel}</b><br />
                    <span className="sm mu">{vi ? 'STM đang chạy · 412 MB' : 'STM running · 412 MB'}</span>
                  </div>
                  <Done>{vi ? 'Đã nối' : 'Connected'}</Done>
                </div>
                <div className="well w-preview-meta">
                  <span className="w-preview-main">{vi ? '128 chat, 24 nhân vật, lưu 4 phút trước' : '128 chats, 24 characters, saved 4 minutes ago'}</span>
                  <span className="sm mu">{vi ? 'Giữ cả hai máy cùng Wi-Fi trong lúc chép.' : 'Keep both devices on the same Wi-Fi while copying.'}</span>
                </div>
              </section>
              <div className="w-actions">
                <Button tone="go" size="big" full onClick={() => startInstall('machine')}>{vi ? 'Dùng dữ liệu này' : 'Use this data'}</Button>
                <Button tone="text" full onClick={() => setSourceReady(false)}>{vi ? 'Chọn máy khác' : 'Choose another device'}</Button>
              </div>
            </> : <>
              <Group title={vi ? 'Tìm thấy trên Wi-Fi này' : 'Found on this Wi-Fi'}>
                <Line
                  icon={Wifi}
                  tint="blue"
                  title={vi ? 'Máy tính bàn' : 'Desktop PC'}
                  note="192.168.1.20"
                  onPress={() => connectMachine('192.168.1.20')}
                />
              </Group>
              <section className="card card-pad">
                <Field
                  label={vi ? 'Hoặc nhập địa chỉ STM' : 'Or enter an STM address'}
                  placeholder={vi ? '192.168.1.20 hoặc stm.example.com' : '192.168.1.20 or stm.example.com'}
                  value={machineAddress}
                  onChange={(event) => { setMachineAddress(event.target.value); setMachineError(null); }}
                  {...(machineError ? { error: machineError } : {})}
                />
                <Button tone="go" full onClick={() => connectMachine(machineAddress)}>{vi ? 'Kết nối' : 'Connect'}</Button>
              </section>
            </>
          ) : null}
        </> : null}

        {step === 'installing' ? <>
          <div className="w-progress-head">
            <div>
              <h1 className="w-title">{vi ? 'Đang cài đặt' : 'Setting up'}</h1>
              <p className="w-sub">
                {activeStage ? (vi ? activeStage.labelVi : activeStage.labelEn) : null}
              </p>
            </div>
            <span className="w-percent" aria-live="polite">{percent}%</span>
          </div>

          <Bar percent={percent} />

          {netError ? <Notice
            tone="bad"
            title={vi ? 'Mạng bị ngắt. Phần đã tải vẫn còn' : 'Connection lost. Downloaded files are still here'}
            note={vi ? `Chạm Thử tiếp để chạy tiếp từ ${percent}%.` : `Tap Resume to continue from ${percent}%.`}
            action={<Button tone="go" size="small" onClick={() => setNetError(false)}>{vi ? 'Thử tiếp' : 'Resume'}</Button>}
          /> : null}

          <section className="card card-pad">
            <ol className="w-stages">
              {stages.map((stage) => {
                const state = percent >= stage.end
                  ? 'done'
                  : percent >= stage.start
                    ? (netError ? 'paused' : 'active')
                    : 'pending';
                return <li key={stage.id} className="w-stage" data-state={state}>
                  <span className="w-stage-mark" aria-hidden="true">
                    {state === 'done' ? <Check size={18} strokeWidth={2.5} aria-hidden="true" />
                      : state === 'paused' ? <WifiOff size={18} aria-hidden="true" />
                        : state === 'active' ? <Loader2 size={18} className="w-spin" aria-hidden="true" /> : null}
                  </span>
                  <span>{vi ? stage.labelVi : stage.labelEn}</span>
                </li>;
              })}
            </ol>
          </section>

          {activeTip ? <div className="w-tip" role="status" aria-live="polite">
            <TipIcon size={20} aria-hidden="true" />
            <span>{vi ? activeTip.vi : activeTip.en}</span>
          </div> : null}

          <p className="w-phone-note only-phone">
            <Smartphone size={18} aria-hidden="true" />
            <span>{vi ? 'Bạn có thể tắt màn, STM vẫn cài tiếp' : 'You can turn off the screen; STM keeps installing'}</span>
          </p>

          <div className="w-foot-row">
            <Button tone="text" disabled={percent >= 100} onClick={confirmCancel}>
              {vi ? 'Huỷ' : 'Cancel'}
            </Button>
            {!netError && percent < 100 ? (
              <button type="button" className="w-demo-link" onClick={() => setNetError(true)}>
                {vi ? 'Thử lỗi mạng' : 'Simulate network drop'}
              </button>
            ) : null}
          </div>
        </> : null}

        {step === 'done' ? <>
          <div className="w-head">
            <Done>{vi ? `Đang chạy · ${newest}` : `Running · ${newest}`}</Done>
            <h1 className="w-title">{vi ? 'SillyTavern đã sẵn sàng' : 'SillyTavern is ready'}</h1>
            <p className="w-sub">
              {source === 'drive'
                ? (vi ? '128 chat và 24 nhân vật đã về máy, tự sao lưu Google Drive đang bật.' : '128 chats and 24 characters are here, with Google Drive auto-backup on.')
                : source
                  ? (vi ? '128 chat và 24 nhân vật của bạn đã được đưa vào xong.' : 'Your 128 chats and 24 characters are ready to use.')
                  : (vi ? 'Đèn đã sáng. Bạn có thể bắt đầu cuộc trò chuyện đầu tiên ngay bây giờ.' : 'The lights are on. You can start your first chat right now.')}
            </p>
          </div>

          <Button tone="go" size="big" full onClick={enterChat}>
            <MessageCircle size={20} aria-hidden="true" />
            {vi ? 'Vào chat' : 'Open chat'}
          </Button>

          {source !== 'drive' && !inviteDismissed ? (
            driveLinked ? <section className="card card-pad">
              <div className="line">
                <Badge icon={DatabaseBackup} tint="green" />
                <div className="grow">
                  <b>{vi ? 'Đã nối Google Drive' : 'Google Drive connected'}</b><br />
                  <span className="sm mu">{vi ? `${driveAccount} · Tự sao lưu đang bật` : `${driveAccount} · Auto-backup is on`}</span>
                </div>
                <Done>{vi ? 'An toàn' : 'Safe'}</Done>
              </div>
            </section> : <section className="card card-pad">
              <div className="line">
                <Badge icon={Cloud} tint="blue" />
                <div className="grow">
                  <b>{vi ? 'Giữ chat an toàn' : 'Keep your chats safe'}</b><br />
                  <span className="sm mu">{vi
                    ? 'Tự sao lưu lên Google Drive (miễn phí 15 GB) để đổi máy hay hỏng máy không mất chat.'
                    : 'Auto-back up to Google Drive (15 GB free) so a lost or new device never loses chats.'}</span>
                </div>
              </div>
              {linkingDrive ? <Bar percent={null} /> : null}
              <div className="w-invite-acts">
                <Button grow disabled={linkingDrive} onClick={linkDriveNow}>
                  <Cloud size={18} aria-hidden="true" />
                  {linkingDrive ? (vi ? 'Đang nối...' : 'Connecting...') : (vi ? 'Nối Google Drive' : 'Connect Google Drive')}
                </Button>
                <Button tone="text" disabled={linkingDrive} onClick={() => {
                  setInviteDismissed(true);
                  say(vi ? 'Bạn có thể bật sao lưu sau trong mục Dữ liệu' : 'You can enable backup later in Data');
                }}>
                  {vi ? 'Để sau' : 'Later'}
                </Button>
              </div>
            </section>
          ) : null}
        </> : null}
      </div>
    </div>

    {termsOpen ? <TermsSheet lang={lang} onClose={() => setTermsOpen(false)} /> : null}
  </div>;
}
