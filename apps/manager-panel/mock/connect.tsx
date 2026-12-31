import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, Link2, RefreshCw, Wifi } from 'lucide-react';
import { AddressLine, Bar, Button, Field, Hint, Sheet, Switch, useTalk, copyText } from '../src/app/kit.js';
import { QrCode } from '../src/qr-code.js';
import { Page, Badge, Group, Line, SwitchLine, t } from './ui.js';
import { STORES, useWorld } from './world.js';
import './settings.css';

const WIFI_URL = 'http://192.168.1.20:7860';
const TAILSCALE_URL = 'http://100.64.12.5:8001';
const TEMP_PUBLIC_URL = 'https://chat-nhanh.stm.example.com';

const MY_DEVICES = [
  { id: 'd0', name: 'Máy này', kind: 'laptop' as const, seen: 'Đang dùng' },
  { id: 'd1', name: 'Laptop', kind: 'laptop' as const, seen: '12 phút trước' },
  { id: 'd2', name: 'Điện thoại', kind: 'phone' as const, seen: '3 giờ trước' },
];

/** Persisted across page visits in the mock session. */
let savedDomain = '';

function randomPin(): string {
  const value = 100_000 + Math.floor(Math.random() * 899_999);
  return String(value);
}

function PinRequiredSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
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
    say('Đã đặt mã PIN');
    onSaved();
  };

  return <Sheet t={t} title="Đặt mã PIN trước" onClose={onClose}>
    <p className="mu">Link công khai mở được từ mọi trình duyệt, nên cần mã PIN 6 số để chỉ bạn vào được SillyTavern.</p>
    <form className="stack" onSubmit={submit}>
      <Field
        label="Mã PIN gồm 6 số"
        pin
        placeholder="482915"
        value={pinText}
        error={error}
        onChange={(event) => {
          setPinText(event.target.value.replace(/[^0-9]/gu, '').slice(0, 6));
          setError(null);
        }}
      />
      <Button type="submit" tone="go" full disabled={pinText.length === 0}>Lưu mã PIN và mở link</Button>
      <Button tone="text" full onClick={() => { setPinText(randomPin()); setError(null); }}>Tạo mã ngẫu nhiên</Button>
    </form>
  </Sheet>;
}

function FixedDomainSheet({ initial, onClose, onSave }: { initial: string; onClose: () => void; onSave: (domain: string) => void }) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const cleaned = draft.trim().replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '');
    if (cleaned !== '' && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/iu.test(cleaned)) {
      setError('Hãy nhập domain hợp lệ, ví dụ stm.example.com.');
      return;
    }
    onSave(cleaned);
  };

  return <Sheet t={t} title="Domain riêng" onClose={onClose}>
    <p className="mu">Nhập domain của bạn để link không đổi mỗi lần bật lại.</p>
    <form className="stack" onSubmit={submit}>
      <Field
        label="Domain của bạn"
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder="stm.example.com"
        value={draft}
        error={error}
        onChange={(event) => { setDraft(event.target.value); setError(null); }}
      />
      <Button type="submit" tone="go" full>Lưu domain</Button>
      {initial ? <Button tone="text" full onClick={() => onSave('')}>Dùng lại link tự động</Button> : null}
    </form>
  </Sheet>;
}

export function Connect() {
  const { wifi, tailscale, publicLink, pin, store, set, go } = useWorld();
  const { say } = useTalk();

  const [tsStep, setTsStep] = useState<1 | 2 | null>(null);
  const [pubOpening, setPubOpening] = useState(false);
  const [pinSheetOpen, setPinSheetOpen] = useState(false);
  const [domainSheetOpen, setDomainSheetOpen] = useState(false);
  const [domain, setDomain] = useState(savedDomain);
  const [checkingDevices, setCheckingDevices] = useState(false);
  const timers = useRef<number[]>([]);

  const schedule = (ms: number, run: () => void): void => {
    timers.current.push(window.setTimeout(run, ms));
  };

  useEffect(() => () => {
    for (const id of timers.current) window.clearTimeout(id);
  }, []);

  const toggleTailscale = (next: boolean): void => {
    if (!next) {
      setTsStep(null);
      set({ tailscale: false });
      say('Đã tắt Tailscale');
      return;
    }
    setTsStep(1);
    schedule(850, () => {
      setTsStep(2);
      schedule(850, () => {
        setTsStep(null);
        set({ tailscale: true });
        say('Đã bật kết nối qua Tailscale');
      });
    });
  };

  const openPublicLink = (): void => {
    setPubOpening(true);
    schedule(800, () => {
      setPubOpening(false);
      set({ publicLink: true });
      say('Đã mở link công khai');
    });
  };

  const togglePublicLink = (next: boolean): void => {
    if (!next) {
      setPubOpening(false);
      set({ publicLink: false });
      say('Đã tắt link công khai');
      return;
    }
    if (!pin) {
      setPinSheetOpen(true);
      return;
    }
    openPublicLink();
  };

  const copyWifi = (): void => {
    void copyText(WIFI_URL).then((ok) => say(ok ? 'Đã chép địa chỉ' : 'Không chép được, hãy tự chọn địa chỉ'));
  };

  const checkDevices = (): void => {
    setCheckingDevices(true);
    schedule(700, () => {
      setCheckingDevices(false);
      say('Các máy đã khớp dữ liệu mới nhất');
    });
  };

  const publicUrl = domain ? `https://${domain}` : TEMP_PUBLIC_URL;
  const storeName = store ? STORES[store].name : null;

  return <Page title="Dùng trên máy khác" back={() => go('home')}>
    <div className="cols cols-even cols-fill">
      <div className="col">
        <section className="card" aria-label="Mở trên điện thoại cùng Wi-Fi">
          {wifi ? <div className="set-qr-card">
            <div className="set-qr-box">
              <QrCode value={WIFI_URL} label={WIFI_URL} size={196} />
            </div>
            <div className="stack-s">
              <b>Quét bằng camera của máy kia, cùng Wi-Fi</b>
            </div>
            <div className="set-addr">
              <span className="set-addr-text">{WIFI_URL}</span>
              <Button size="small" onClick={copyWifi}>
                <Copy size={16} aria-hidden="true" />
                Chép
              </Button>
            </div>
          </div> : <div className="card-pad">
            <div className="line">
              <Badge icon={Wifi} />
              <div className="grow">
                <b>Mở cùng Wi-Fi đang tắt</b>
              </div>
            </div>
            <Button tone="go" full onClick={() => { set({ wifi: true }); say('Đã bật mở qua Wi-Fi'); }}>Bật mở cùng Wi-Fi</Button>
          </div>}
          <div style={{ borderTop: '1px solid var(--border)' }}>
            <SwitchLine
              icon={Wifi}
              title="Cùng Wi-Fi"
              {...(pin ? {} : { note: <span className="tone-bad">Đang mở không cần mã PIN</span> })}
              on={wifi}
              onChange={(next) => { set({ wifi: next }); say(next ? 'Đã bật mở cùng Wi-Fi' : 'Đã tắt mở cùng Wi-Fi'); }}
            />
          </div>
        </section>
      </div>

      <div className="col">
        <Group title="Dùng online">
          <div>
            <div className="row line2">
              <Badge icon="tailscale" />
              <span className="line2-words">
                <span className="set-inline-tag">
                  <span className="line2-title">Tailscale</span>
                  <span className="tag tag-go">Nên dùng</span>
                </span>
              </span>
              <Hint text="Riêng tư, chỉ máy của bạn vào được. Cả hai máy cài Tailscale và đăng nhập cùng tài khoản." t={t} />
              <span className="grow" />
              <Switch label="Tailscale" on={tailscale || tsStep !== null} disabled={tsStep !== null} onChange={toggleTailscale} />
            </div>
            {tsStep !== null ? <div className="set-sub" role="status">
              <Bar percent={tsStep === 1 ? null : 65} />
              <span className="sm mu">{tsStep === 1 ? 'Bước 1/2: Kiểm tra Tailscale trên máy này...' : 'Bước 2/2: Mở địa chỉ riêng cho SillyTavern...'}</span>
            </div> : null}
            {tailscale && tsStep === null ? <AddressLine t={t} url={TAILSCALE_URL} /> : null}
          </div>

          <div>
            <div className="row line2">
              <Badge icon="cloudflare" />
              <span className="line2-words">
                <span className="line2-title">Link công khai</span>
                {pin ? null : <span className="sm mu line2-note">Cần đặt mã PIN trước khi bật</span>}
              </span>
              <Hint text="Đi qua Cloudflare. Ai có link và mã PIN đều vào được. Link đổi mỗi lần tắt rồi bật lại." t={t} />
              <span className="grow" />
              <Switch label="Link công khai" on={publicLink || pubOpening} disabled={pubOpening} onChange={togglePublicLink} />
            </div>
            {pubOpening ? <div className="set-sub" role="status">
              <Bar percent={null} />
              <span className="sm mu">Đang mở link công khai...</span>
            </div> : null}
            {publicLink && !pubOpening ? <>
              <AddressLine t={t} url={publicUrl} />
              <div className="set-sub-sep">
                <div className="line">
                  <Link2 size={18} className="mu" aria-hidden="true" />
                  <span className="grow">
                    <b>Domain riêng</b>
                    {domain ? <><br /><span className="sm mu">{domain}</span></> : null}
                  </span>
                  <Hint text="Dành cho bạn đã có domain riêng." t={t} />
                  <Button size="small" onClick={() => setDomainSheetOpen(true)}>{domain ? 'Sửa' : 'Đặt domain'}</Button>
                </div>
              </div>
            </> : null}
          </div>
        </Group>

        <Group
          title="Các máy của bạn"
          hint={`Chat của các máy tự khớp nhau qua ${storeName || 'Google Drive khi bạn bật sao lưu'}.`}
          end={<Button size="small" tone="text" disabled={checkingDevices} onClick={checkDevices}>
            <RefreshCw size={16} aria-hidden="true" />
            {checkingDevices ? 'Đang xem...' : 'Kiểm tra'}
          </Button>}
        >
          {MY_DEVICES.map((device) => (
            <Line
              key={device.id}
              icon={device.kind === 'laptop' ? 'windows' : 'android'}
              title={device.name}
              value={device.seen}
              end={<Check className="tone-ok" size={18} role="img" aria-label="Đã khớp" />}
            />
          ))}
        </Group>
      </div>
    </div>

    {pinSheetOpen ? <PinRequiredSheet
      onClose={() => setPinSheetOpen(false)}
      onSaved={() => {
        setPinSheetOpen(false);
        openPublicLink();
      }}
    /> : null}

    {domainSheetOpen ? <FixedDomainSheet
      initial={domain}
      onClose={() => setDomainSheetOpen(false)}
      onSave={(next) => {
        savedDomain = next;
        setDomain(next);
        setDomainSheetOpen(false);
        say(next ? `Đã giữ link cố định ${next}` : 'Đã quay lại dùng link tự động');
      }}
    /> : null}
  </Page>;
}
