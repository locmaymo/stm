import { useState } from 'react';
import { Download, Moon, RotateCcw, Sparkles } from 'lucide-react';
import { Button, Hint, Sheet, useTalk } from '../src/app/kit.js';
import { Badge, Choice, Done, Group, Line, SwitchLine, t } from './ui.js';
import { useWorld } from './world.js';
import './settings.css';

type Channel = 'stable' | 'testing';

interface ReleaseInfo {
  readonly version: string;
  readonly date: string;
  readonly channel: Channel;
}

const STABLE_RELEASES: readonly ReleaseInfo[] = [
  { version: '1.20.2', date: 'Bản mới nhất', channel: 'stable' },
  { version: '1.20.1', date: 'Ổn định', channel: 'stable' },
  { version: '1.20.0', date: 'Ổn định', channel: 'stable' },
  { version: '1.19.4', date: 'Ổn định cũ', channel: 'stable' },
];

const TESTING_RELEASES: readonly ReleaseInfo[] = [
  { version: '1.20.3-beta.1', date: 'Thử nghiệm mới nhất', channel: 'testing' },
  ...STABLE_RELEASES,
];

const NEW_HIGHLIGHTS: readonly string[] = [
  'Mở danh sách nhân vật nhanh hơn trên điện thoại',
  'Sửa lỗi ngắt giữa chừng khi AI trả lời dài',
  'Tương thích tốt hơn với các tiện ích mới',
];

const BETA_HIGHLIGHTS: readonly string[] = [
  'Thử giao diện tìm kiếm chat mới',
  'Cải thiện tốc độ tải ảnh nền trong phòng chat',
  'Có thể còn lỗi nhỏ, nên sao lưu trước khi dùng',
];

/** Kept across reopenings during a mock session so choices feel real. */
let savedChannel: Channel = 'stable';
let savedAutoNight = true;
let savedPrevious: string | null = '1.20.0';

export function VersionSheet({ onClose }: { onClose: () => void }) {
  const { version, newest, progress, install } = useWorld();
  const { say } = useTalk();
  const [channel, setChannel] = useState<Channel>(savedChannel);
  const [autoNight, setAutoNight] = useState<boolean>(savedAutoNight);
  const [previous, setPrevious] = useState<string | null>(savedPrevious);

  const busy = progress !== null;
  const featured = channel === 'testing' ? '1.20.3-beta.1' : newest;
  const hasUpdate = version !== featured;
  const highlights = channel === 'testing' ? BETA_HIGHLIGHTS : NEW_HIGHLIGHTS;
  const list = (channel === 'testing' ? TESTING_RELEASES : STABLE_RELEASES).filter((item) => !hasUpdate || item.version !== featured);

  const switchVersion = (target: string, message: string): void => {
    savedPrevious = version;
    setPrevious(version);
    install(target);
    say(message);
    onClose();
  };

  return <Sheet t={t} title="Phiên bản SillyTavern" onClose={onClose}>
    <div className="card rows">
      <Line
        icon={Sparkles}
        tint="blue"
        title={`Đang dùng ${version}`}
        note={busy ? `Đang tải bản mới (${progress}%)` : hasUpdate ? `Đã có bản ${featured}` : 'Bạn đang ở bản mới nhất'}
      />
    </div>

    {hasUpdate ? <section className="card set-ver-card" aria-label={`Bản mới ${featured}`}>
      <div className="line">
        <Badge icon={Download} tint="green" />
        <div className="grow">
          <div className="set-inline-tag">
            <b>{featured}</b>
            <span className="tag tag-go">{channel === 'testing' ? 'Thử nghiệm' : 'Bản mới'}</span>
          </div>
          <span className="sm mu">Vẫn chat được trong lúc tải</span>
        </div>
      </div>
      <ul className="set-bullets">
        {highlights.map((item) => <li key={item}>{item}</li>)}
      </ul>
      <Button tone="go" full disabled={busy} onClick={() => switchVersion(featured, `Đang cập nhật lên ${featured}`)}>
        Cập nhật lên {featured}
      </Button>
    </section> : null}

    <Group title="Các bản khác">
      {list.map((item) => {
        const current = item.version === version;
        return <Line
          key={item.version}
          title={item.version}
          note={current ? `${item.date}, đang dùng` : item.date}
          end={current
            ? <Done>Đang dùng</Done>
            : <Button size="small" disabled={busy} onClick={() => switchVersion(item.version, `Đang chuyển sang ${item.version}`)}>Dùng bản này</Button>}
        />;
      })}
    </Group>

    <Group title="Cách cập nhật">
      <div>
        <div className="row line2">
          <span className="line2-words"><span className="line2-title">Nhánh cập nhật</span></span>
          <Hint text="Bản ổn định ít lỗi, hợp để dùng hằng ngày. Bản thử nghiệm có tính năng sớm hơn nhưng đôi khi chưa ổn định." t={t} />
          <span className="grow" />
        </div>
        <div className="set-choice-row">
          <Choice<Channel>
            label="Nhánh cập nhật"
            value={channel}
            options={[
              { id: 'stable', label: 'Bản ổn định' },
              { id: 'testing', label: 'Bản thử nghiệm' },
            ]}
            onPick={(next) => {
              savedChannel = next;
              setChannel(next);
              say(next === 'stable' ? 'Đã chọn bản ổn định' : 'Đã chọn bản thử nghiệm');
            }}
          />
        </div>
      </div>
      <SwitchLine
        icon={Moon}
        tint="blue"
        title="Tự cập nhật ban đêm"
        note="Chỉ tải khi có Wi-Fi và không ảnh hưởng lúc chat"
        on={autoNight}
        onChange={(next) => {
          savedAutoNight = next;
          setAutoNight(next);
          say(next ? 'Đã bật tự cập nhật ban đêm' : 'Đã tắt tự cập nhật ban đêm');
        }}
      />
      {previous && previous !== version ? <Line
        icon={RotateCcw}
        tint="amber"
        title="Quay về bản trước"
        note={`Bản ${previous} dùng ngay trước đó`}
        end={<Button size="small" disabled={busy} onClick={() => switchVersion(previous, `Đang quay về ${previous}`)}>Quay về</Button>}
      /> : null}
    </Group>
  </Sheet>;
}
