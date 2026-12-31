import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Copy, Download, ExternalLink, Radio, ScrollText } from 'lucide-react';
import { Button, copyText, Field, Notice, Page, useTalk } from '../src/app/kit.js';
import './extras.css';
import { Choice, Group, Line, SwitchLine, t } from './ui.js';
import { useWorld } from './world.js';

type LogSource = 'sillytavern' | 'stm';
type LogLevel = 'info' | 'error';
type LevelFilter = 'all' | 'error';
type SourceFilter = 'all' | LogSource;

interface MockLog {
  readonly id: number;
  readonly time: string;
  readonly source: LogSource;
  readonly level: LogLevel;
  readonly text: string;
}

interface LogAdvice {
  readonly title: string;
  readonly note: string;
}

const LEVEL_OPTIONS: readonly { readonly id: LevelFilter; readonly label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'error', label: 'Lỗi' },
];

const SOURCE_OPTIONS: readonly { readonly id: SourceFilter; readonly label: string }[] = [
  { id: 'all', label: 'Cả hai' },
  { id: 'sillytavern', label: 'SillyTavern' },
  { id: 'stm', label: 'STM' },
];

const INITIAL_LOGS: readonly MockLog[] = [
  { id: 1, time: '10:12:04', source: 'stm', level: 'info', text: 'Đang khởi động SillyTavern 1.20.1 trên 127.0.0.1:8000' },
  { id: 2, time: '10:12:05', source: 'sillytavern', level: 'info', text: 'Node version: v22.14.0, data root: ./data' },
  { id: 3, time: '10:12:06', source: 'sillytavern', level: 'info', text: 'Reading config.yaml for default-user' },
  { id: 4, time: '10:12:07', source: 'sillytavern', level: 'info', text: 'Loaded 24 character cards and 128 chat files' },
  { id: 5, time: '10:12:07', source: 'sillytavern', level: 'info', text: 'Loaded 4 extensions: translate-prompts, quick-replies, memory, regex' },
  { id: 6, time: '10:12:08', source: 'sillytavern', level: 'info', text: 'SillyTavern is listening on http://127.0.0.1:8000' },
  { id: 7, time: '10:12:08', source: 'stm', level: 'info', text: 'SillyTavern đã sẵn sàng trên 127.0.0.1:8000 sau 4,1 giây' },
  { id: 8, time: '10:14:22', source: 'sillytavern', level: 'info', text: '[GET] /api/characters/all (200 OK, 24ms)' },
  { id: 9, time: '10:15:09', source: 'sillytavern', level: 'info', text: '[POST] /api/chats/get Seraphina (200 OK, 18ms)' },
  { id: 10, time: '10:16:31', source: 'sillytavern', level: 'info', text: '[POST] /api/backends/chat-completions/generate model=claude-sonnet-4' },
  { id: 11, time: '10:16:31', source: 'sillytavern', level: 'info', text: 'Prompt built: 4,620 tokens, max response 800 tokens' },
  { id: 12, time: '10:16:35', source: 'sillytavern', level: 'info', text: 'Stream finished: 294 tokens in 3.4s' },
  { id: 13, time: '10:16:36', source: 'sillytavern', level: 'info', text: '[POST] /api/chats/save Seraphina.jsonl (200 OK, 11ms)' },
  { id: 14, time: '10:17:02', source: 'stm', level: 'info', text: 'Tự sao lưu: gửi 2 tệp thay đổi lên Google Drive' },
  { id: 15, time: '10:17:04', source: 'stm', level: 'info', text: 'Đã sao lưu xong lên Google Drive trong 1,8 giây' },
  { id: 16, time: '10:19:45', source: 'sillytavern', level: 'info', text: '[POST] /api/backends/chat-completions/generate model=gemini-2.5-pro' },
  { id: 17, time: '10:19:49', source: 'sillytavern', level: 'info', text: 'Stream finished: 412 tokens in 3.8s' },
  { id: 18, time: '10:21:14', source: 'stm', level: 'info', text: 'Chia sẻ cùng Wi-Fi đang mở tại 192.168.1.20:8000' },
  { id: 19, time: '10:23:08', source: 'sillytavern', level: 'info', text: '[POST] /api/backends/chat-completions/generate model=claude-sonnet-4' },
  { id: 20, time: '10:23:09', source: 'sillytavern', level: 'error', text: '[ERROR] 401 Unauthorized: invalid x-api-key (authentication_error)' },
  { id: 21, time: '10:23:10', source: 'sillytavern', level: 'info', text: 'Retrying chat completion (1/2) after 1000ms...' },
  { id: 22, time: '10:23:11', source: 'sillytavern', level: 'error', text: '[ERROR] Chat completion failed: 401 Unauthorized from upstream API' },
  { id: 23, time: '10:24:01', source: 'stm', level: 'info', text: 'Kiểm tra kết nối Google Drive: bình thường' },
  { id: 24, time: '10:25:18', source: 'sillytavern', level: 'info', text: '[POST] /api/chats/save Kaelen.jsonl (200 OK, 14ms)' },
  { id: 25, time: '10:26:03', source: 'stm', level: 'info', text: 'Đã gửi 1 tệp thay đổi lên Google Drive trong 1,2 giây' },
];

const LIVE_POOL: readonly Omit<MockLog, 'id' | 'time'>[] = [
  { source: 'sillytavern', level: 'info', text: '[POST] /api/backends/chat-completions/generate model=gemini-2.5-pro' },
  { source: 'sillytavern', level: 'info', text: 'Stream finished: 318 tokens in 3.1s' },
  { source: 'sillytavern', level: 'info', text: '[POST] /api/chats/save Seraphina.jsonl (200 OK, 12ms)' },
  { source: 'stm', level: 'info', text: 'Đã kiểm tra sức khoẻ SillyTavern: phản hồi trong 9ms' },
  { source: 'sillytavern', level: 'info', text: '[GET] /api/extensions/status (200 OK, 7ms)' },
  { source: 'stm', level: 'info', text: 'Tự sao lưu: gửi 1 tệp thay đổi lên Google Drive' },
  { source: 'sillytavern', level: 'error', text: '[ERROR] 429 Too Many Requests: rate_limit_exceeded, retry after 15s' },
  { source: 'sillytavern', level: 'info', text: '[POST] /api/chats/get Mina (200 OK, 15ms)' },
];

function nowStamp(): string {
  const at = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

/** Translate the latest familiar error into plain Vietnamese so users know what to fix. */
function explainError(entries: readonly MockLog[]): LogAdvice | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry || entry.level !== 'error') continue;
    const text = entry.text.toLowerCase();
    if (text.includes('401') || text.includes('api-key') || text.includes('unauthorized')) {
      return {
        title: 'Khoá API của bạn bị từ chối',
        note: 'Vào phần kết nối API trong SillyTavern để nhập lại khoá đúng.',
      };
    }
    if (text.includes('429') || text.includes('rate_limit')) {
      return {
        title: 'Bạn gửi tin hơi nhanh hoặc đã hết lượt gọi AI',
        note: 'Chờ khoảng nửa phút rồi gửi lại, hoặc đổi sang model khác trong SillyTavern.',
      };
    }
    if (text.includes('econnrefused') || text.includes('etimedout')) {
      return {
        title: 'Không gọi được tới máy chủ AI',
        note: 'Kiểm tra lại mạng trên máy này hoặc cài đặt proxy trong STM.',
      };
    }
  }
  return null;
}

interface LogStream {
  readonly entries: readonly MockLog[];
  readonly filtered: readonly MockLog[];
  readonly query: string;
  readonly setQuery: (value: string) => void;
  readonly level: LevelFilter;
  readonly setLevel: (value: LevelFilter) => void;
  readonly source: SourceFilter;
  readonly setSource: (value: SourceFilter) => void;
  readonly follow: boolean;
  readonly setFollow: (value: boolean) => void;
  readonly advice: LogAdvice | null;
  readonly errorCount: number;
  readonly copyAll: () => void;
  readonly downloadAll: () => void;
}

function useLogStream(): LogStream {
  const { say } = useTalk();
  const [entries, setEntries] = useState<readonly MockLog[]>(INITIAL_LOGS);
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<LevelFilter>('all');
  const [source, setSource] = useState<SourceFilter>('all');
  const [follow, setFollow] = useState(true);
  const nextId = useRef(INITIAL_LOGS.length + 1);
  const poolIndex = useRef(0);

  useEffect(() => {
    if (!follow) return undefined;
    const timer = window.setInterval(() => {
      const sample = LIVE_POOL[poolIndex.current % LIVE_POOL.length];
      poolIndex.current += 1;
      if (!sample) return;
      const line: MockLog = { id: nextId.current, time: nowStamp(), ...sample };
      nextId.current += 1;
      setEntries((now) => [...now.slice(-79), line]);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [follow]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (level === 'error' && entry.level !== 'error') return false;
      if (source !== 'all' && entry.source !== source) return false;
      if (!needle) return true;
      return entry.text.toLowerCase().includes(needle) || entry.time.includes(needle);
    });
  }, [entries, level, source, query]);

  const advice = useMemo(() => explainError(filtered), [filtered]);
  const errorCount = useMemo(() => entries.filter((entry) => entry.level === 'error').length, [entries]);

  const copyAll = (): void => {
    const text = filtered
      .map((entry) => `${entry.time} [${entry.source === 'sillytavern' ? 'SillyTavern' : 'STM'}] ${entry.text}`)
      .join('\n');
    void copyText(text).then((done) => say(done ? `Đã chép ${filtered.length} dòng nhật ký` : t('kit.copyFailed')));
  };

  const downloadAll = (): void => {
    say(`Đã tải về ${filtered.length} dòng nhật ký (stm-logs.txt)`);
  };

  return {
    entries, filtered, query, setQuery, level, setLevel, source, setSource,
    follow, setFollow, advice, errorCount, copyAll, downloadAll,
  };
}

function LogListBody({ stream, compact }: { stream: LogStream; compact: boolean }) {
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!stream.follow || !boxRef.current) return;
    boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [stream.entries.length, stream.follow]);

  return <div className="log-stack" data-compact={compact || undefined}>
    {compact && stream.advice ? (
      <Notice tone="bad" title={stream.advice.title} note={stream.advice.note} />
    ) : null}

    <Field
      label="Tìm trong nhật ký"
      type="search"
      placeholder="Ví dụ: 401, Google Drive, Seraphina"
      value={stream.query}
      onChange={(event) => stream.setQuery(event.target.value)}
    />

    <div className="log-filters">
      <Choice label="Lọc theo loại" value={stream.level} options={LEVEL_OPTIONS} onPick={stream.setLevel} />
      <Choice label="Chọn nguồn" value={stream.source} options={SOURCE_OPTIONS} onPick={stream.setSource} />
    </div>

    {compact ? (
      <div className="log-bar">
        <span className="log-live">
          <span className="log-live-dot" data-on={stream.follow || undefined} aria-hidden="true" />
          {stream.follow ? 'Đang theo dõi' : 'Đang tạm dừng'}
        </span>
        <span className="line" style={{ gap: 6 }}>
          <Button size="small" onClick={() => stream.setFollow(!stream.follow)}>
            {stream.follow ? 'Tạm dừng' : 'Theo dõi'}
          </Button>
          <Button size="small" disabled={stream.filtered.length === 0} onClick={stream.copyAll}>
            <Copy size={18} aria-hidden="true" />Chép
          </Button>
        </span>
      </div>
    ) : null}

    <div
      ref={boxRef}
      className="card log-box"
      role="log"
      aria-label="Danh sách nhật ký"
      data-compact={compact || undefined}
    >
      {stream.filtered.length === 0 ? (
        <p className="sm mu log-empty">Không có dòng nào khớp bộ lọc</p>
      ) : stream.filtered.map((entry) => (
        <div key={entry.id} className="log-line" data-level={entry.level}>
          <span className="log-time nums">{entry.time}</span>
          <span className="log-src">{entry.source === 'sillytavern' ? 'ST' : 'STM'}</span>
          <span className="log-msg">{entry.text}</span>
        </div>
      ))}
    </div>
  </div>;
}

/** The log itself, for the page and for the panel inside SillyTavern. */
export function LogLines() {
  const stream = useLogStream();
  return <LogListBody stream={stream} compact />;
}

export function Logs() {
  const { go, place, openTavern } = useWorld();
  const stream = useLogStream();

  return <Page
    t={t}
    title="Nhật ký"
    back={() => (place.tab === 'home' ? go('home') : go('settings'))}
  >
    {stream.advice ? (
      <Notice tone="bad" title={stream.advice.title} note={stream.advice.note}>
        <div style={{ marginTop: 10 }}>
          <Button size="small" onClick={openTavern}><ExternalLink size={18} aria-hidden="true" />Mở SillyTavern</Button>
        </div>
      </Notice>
    ) : null}

    <div className="cols">
      <div className="col">
        <LogListBody stream={stream} compact={false} />
      </div>

      <div className="col">
        <Group title="Điều khiển">
          <SwitchLine
            icon={Radio}
            tint={stream.follow ? 'green' : 'grey'}
            title="Theo dõi"
            note={stream.follow ? 'Tự thêm dòng mới mỗi 3 giây' : 'Đang giữ nguyên danh sách'}
            on={stream.follow}
            onChange={stream.setFollow}
          />
          <Line
            icon={Copy}
            title="Chép tất cả"
            note={`${stream.filtered.length} dòng đang hiển thị`}
            onPress={stream.copyAll}
          />
          <Line
            icon={Download}
            title="Tải về"
            note="Lưu nhật ký thành tệp văn bản"
            onPress={stream.downloadAll}
          />
        </Group>

        <Group title="Tóm tắt">
          <Line
            icon={ScrollText}
            title="Đang hiển thị"
            value={`${stream.filtered.length} / ${stream.entries.length} dòng`}
          />
          <Line
            icon={AlertCircle}
            tint={stream.errorCount > 0 ? 'red' : 'green'}
            title="Lỗi đã ghi nhận"
            note={stream.errorCount > 0 ? 'Bấm để chỉ xem các dòng lỗi' : 'Chưa thấy lỗi nào'}
            value={`${stream.errorCount} lỗi`}
            {...(stream.errorCount > 0 ? { onPress: () => stream.setLevel(stream.level === 'error' ? 'all' : 'error') } : {})}
          />
        </Group>
      </div>
    </div>
  </Page>;
}
