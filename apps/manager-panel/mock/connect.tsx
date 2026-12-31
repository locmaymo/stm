import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Copy, Globe, Laptop, Link2, RefreshCw, Shield, Smartphone, Wifi } from 'lucide-react';
import { AddressLine, Bar, Button, Field, Hint, Page, Sheet, Switch, useTalk, copyText } from '../src/app/kit.js';
import { QrCode } from '../src/qr-code.js';
import { Badge, Done, Group, Line, SwitchLine, t } from './ui.js';
import { STORES, useWorld } from './world.js';
import './settings.css';

const WIFI_URL = 'http://192.168.1.20:7860';
const TAILSCALE_URL = 'http://100.64.12.5:8001';
const TEMP_PUBLIC_URL = 'https://chat-nhanh.stm.example.com';

const MY_DEVICES = [
  { id: 'd1', name: 'Laptop ở nhà', kind: 'laptop' as const, seen: '12 phút trước' },
  { id: 'd2', name: 'Điện thoại Android', kind: 'phone' as const, seen: '3 giờ trước' },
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
      setError('Hãy nhập tên miền hợp lệ, ví dụ stm.example.com.');
      return;
    }
    onSave(cleaned);
  };

  return <Sheet t={t} title="Giữ nguyên một link" onClose={onClose}>
    <p className="mu">Nếu bạn có tên miền riêng, nhập vào đây để link không đổi mỗi lần bật lại.</p>
    <form className="stack" onSubmit={submit}>
      <Field
        label="Tên miền của bạn"
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder="stm.example.com"
        value={draft}
        error={error}
        onChange={(event) => { setDraft(event.target.value); setError(null); }}
      />
      <Button type="submit" tone="go" full>Lưu tên miền</Button>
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

  return <Page t={t} title="Dùng trên máy khác" back={() => go('home')}>
    <div className="cols cols-even">
      <div className="col">
        <section className="card" aria-label="Mở trên điện thoại cùng Wi-Fi">
          {wifi ? <div className="set-qr-card">
            <div className="set-qr-box">
              <QrCode value={WIFI_URL} label={WIFI_URL} size={196} />
            </div>
            <div className="stack-s">
              <b>Quét bằng máy kia. Hai máy cùng Wi-Fi</b>
              <p className="sm mu">Mở camera trên điện thoại để vào thẳng SillyTavern, nhanh nhất trong nhà</p>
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
              <Badge icon={Wifi} tint="grey" />
              <div className="grow">
                <b>Mở cùng Wi-Fi đang tắt</b>
                <br />
                <span className="sm mu">Bật lại để quét mã QR từ điện thoại trong nhà</span>
              </div>
            </div>
            <Button tone="go" full onClick={() => { set({ wifi: true }); say('Đã bật mở qua Wi-Fi'); }}>Bật mở cùng Wi-Fi</Button>
          </div>}
          <div style={{ borderTop: '1px solid var(--border)' }}>
            <SwitchLine
              icon={Wifi}
              tint="blue"
              title="Cho phép máy cùng Wi-Fi"
              note={pin ? 'Cần nhập mã PIN ở lần đầu' : 'Đang mở không cần mã PIN'}
              on={wifi}
              onChange={(next) => { set({ wifi: next }); say(next ? 'Đã bật mở cùng Wi-Fi' : 'Đã tắt mở cùng Wi-Fi'); }}
            />
          </div>
        </section>
      </div>

      <div className="col">
        <Group title="Ở ngoài nhà">
          <div>
            <div className="row line2">
              <Badge icon={Shield} tint="green" />
              <span className="line2-words">
                <span className="set-inline-tag">
                  <span className="line2-title">Tailscale</span>
                  <span className="tag tag-go">Nên dùng</span>
                </span>
                <span className="sm mu line2-note">Riêng tư, chỉ máy của bạn vào được</span>
              </span>
              <Hint text="Cả hai máy cài Tailscale và đăng nhập cùng tài khoản. Địa chỉ riêng, không đổi và không mở công khai ra mạng ngoài." t={t} />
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
              <Badge icon={Globe} tint="blue" />
              <span className="line2-words">
                <span className="line2-title">Link công khai</span>
                <span className="sm mu line2-note">{pin ? 'Mở từ trình duyệt máy lạ, hỏi mã PIN' : 'Cần đặt mã PIN trước khi bật'}</span>
              </span>
              <Hint text="Ai có link và mã PIN đều vào được. Link tự động sẽ đổi mỗi lần bạn tắt rồi bật lại." t={t} />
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
                    <b>Giữ nguyên một link</b>
                    <br />
                    <span className="sm mu">{domain ? `Đang dùng: ${domain}` : 'Dành cho bạn đã có tên miền riêng'}</span>
                  </span>
                  <Hint text="Gắn tên miền của bạn để địa chỉ không đổi sau mỗi lần khởi động lại." t={t} />
                  <Button size="small" onClick={() => setDomainSheetOpen(true)}>{domain ? 'Sửa' : 'Đặt tên miền'}</Button>
                </div>
              </div>
            </> : null}
          </div>
        </Group>

        <Group
          title="Các máy của bạn"
          end={<Button size="small" tone="text" disabled={checkingDevices} onClick={checkDevices}>
            <RefreshCw size={16} aria-hidden="true" />
            {checkingDevices ? 'Đang xem...' : 'Kiểm tra'}
          </Button>}
        >
          {MY_DEVICES.map((device) => (
            <Line
              key={device.id}
              icon={device.kind === 'laptop' ? Laptop : Smartphone}
              tint="blue"
              title={device.name}
              note={`Lần cuối dùng: ${device.seen}`}
              end={<Done>Đã khớp</Done>}
            />
          ))}
          <div className="set-card-foot">
            <span className="sm mu">
              {storeName
                ? `Chat của các máy tự khớp nhau qua ${storeName}`
                : 'Chat của các máy tự khớp nhau qua Google Drive khi bạn bật sao lưu'}
            </span>
          </div>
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
