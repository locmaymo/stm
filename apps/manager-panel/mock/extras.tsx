import { useState, type ReactNode } from 'react';
import { BarChart3, Bell, ExternalLink, Trash2 } from 'lucide-react';
import { Button, Page, Switch, useTalk } from '../src/app/kit.js';
import seraphina from './assets/seraphina.webp';
import './extras.css';
import { Choice, Group, Line, Meter, t } from './ui.js';
import { useWorld, type ExtraId } from './world.js';

interface ExtraItem {
  readonly id: ExtraId;
  readonly title: string;
  readonly note: string;
  readonly art: () => ReactNode;
}

function PromptsArt() {
  return <div className="art-prompts">
    <div className="art-line">
      <span className="art-lang">ZH</span>
      <span className="art-line-text mu">文风：细腻描写</span>
    </div>
    <div className="art-line">
      <span className="art-lang">EN</span>
      <span className="art-line-text mu">Write vivid sensory details</span>
    </div>
    <div className="art-line art-line-vi">
      <span className="art-lang art-lang-vi">VI</span>
      <span className="art-line-text">Văn phong: miêu tả tinh tế</span>
    </div>
  </div>;
}

function ButtonArt() {
  return <div className="art-corner">
    <span className="art-skel art-skel-short" />
    <span className="art-skel art-skel-mid" />
    <span className="art-skel art-skel-short" />
    <span className="art-dock" />
    <span className="art-fab"><img src="./brand-mark.png" alt="" /></span>
  </div>;
}

function RepliesArt() {
  return <div className="art-reply">
    <img className="art-reply-avatar" src={seraphina} alt="" />
    <div className="art-reply-body">
      <div className="art-reply-top">
        <b>Seraphina</b>
        <span className="mu">vừa xong</span>
      </div>
      <span className="art-reply-msg">“Bạn tỉnh rồi. Mình đã lo lắm đấy.”</span>
    </div>
    <span className="art-dot-ok" />
  </div>;
}

function BubblesArt() {
  return <div className="art-bubble-stage">
    <span className="art-skel art-skel-short" />
    <span className="art-skel art-skel-mid" />
    <span className="art-skel art-skel-short" />
    <div className="art-bubble-float">
      <span className="art-bubble-pill">Đang chờ bạn</span>
      <span className="art-bubble-head">
        <img src={seraphina} alt="" />
        <span className="art-bubble-badge" />
      </span>
    </div>
  </div>;
}

const MINI_BARS = [38, 56, 44, 82, 65, 96, 72] as const;

function StatsArt() {
  return <div className="art-bars">
    <div className="art-bars-head nums">
      <span>7 ngày qua</span>
      <b>168 lượt</b>
    </div>
    <div className="art-bars-cols">
      {MINI_BARS.map((height, index) => (
        <i key={index} style={{ height: `${height}%` }} data-peak={index === 5 ? 'true' : undefined} />
      ))}
    </div>
  </div>;
}

function SmoothArt() {
  return <div className="art-smooth">
    <div className="art-smooth-list">
      <div className="art-smooth-row"><span className="art-smooth-dot" /><span className="art-skel art-skel-mid" /></div>
      <div className="art-smooth-row"><span className="art-smooth-dot" /><span className="art-skel art-skel-short" /></div>
    </div>
    <svg className="art-smooth-wave" width="38" height="44" viewBox="0 0 38 44" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M4 34c8-18 14-18 22 0" />
      <path d="M10 18c5-10 9-10 14 0" opacity=".45" />
    </svg>
  </div>;
}

function ThemeArt() {
  return <div className="art-theme">
    <div className="art-theme-card">
      <div className="art-theme-row">
        <span className="art-theme-aa">Aa</span>
        <span className="art-skel art-skel-mid" />
      </div>
      <span className="art-skel art-skel-short" />
    </div>
    <div className="art-swatches">
      <span className="art-swatch art-swatch-a" />
      <span className="art-swatch art-swatch-b" />
      <span className="art-swatch art-swatch-c" />
    </div>
  </div>;
}

const ACTIVE_EXTRAS: readonly ExtraItem[] = [
  { id: 'prompts', title: 'Dịch prompt', note: 'Đọc preset tiếng Trung, tiếng Anh bằng tiếng Việt', art: PromptsArt },
  { id: 'button', title: 'Nút STM trong SillyTavern', note: 'Kéo đi đâu cũng được, để yên thì nép vào cạnh', art: ButtonArt },
  { id: 'replies', title: 'Báo khi nhân vật trả lời', note: 'Hiện thông báo khi nhân vật viết xong, kể cả lúc sang app khác', art: RepliesArt },
  { id: 'bubbles', title: 'Bong bóng chat', note: 'Chat nổi trên app khác, chỉ có trên Android', art: BubblesArt },
  { id: 'stats', title: 'Số liệu', note: 'Xem lượt trả lời, token và thời gian chờ theo ngày', art: StatsArt },
];

const SOON_EXTRAS: readonly { readonly id: string; readonly title: string; readonly note: string; readonly art: () => ReactNode }[] = [
  { id: 'smooth', title: 'Chế độ mượt', note: 'SillyTavern cuộn và gõ nhẹ hơn trên máy yếu', art: SmoothArt },
  { id: 'theme', title: 'Thiết kế giao diện', note: 'Đổi màu, phông, ảnh nền và bố cục chat', art: ThemeArt },
];

export function Extras() {
  const { extras, setExtra, openTavern, go } = useWorld();
  const { say } = useTalk();

  const toggle = (item: ExtraItem, next: boolean): void => {
    setExtra(item.id, next);
    if (next) say(`Đã bật ${item.title}`);
    else say(`Đã tắt ${item.title}`, { undo: () => setExtra(item.id, true) });
  };

  const secondaryAction = (id: ExtraId): ReactNode => {
    if (!extras[id]) return null;
    if (id === 'prompts') {
      return <Button size="small" onClick={openTavern}><ExternalLink size={18} aria-hidden="true" />Mở trong SillyTavern</Button>;
    }
    if (id === 'replies') {
      return <Button size="small" onClick={() => say('Seraphina đã trả lời: “Bạn tỉnh rồi. Mình đã lo lắm đấy.”')}><Bell size={18} aria-hidden="true" />Thử</Button>;
    }
    if (id === 'stats') {
      return <Button size="small" onClick={() => go('extras', 'stats')}><BarChart3 size={18} aria-hidden="true" />Xem số liệu</Button>;
    }
    return null;
  };

  return <Page t={t} title="Tiện ích">
    <p className="mu">Bật thứ bạn cần. Tắt thì app gọn lại, bật lại lúc nào cũng được</p>

    <div className="extra-grid">
      {ACTIVE_EXTRAS.map((item) => {
        const on = extras[item.id];
        const action = secondaryAction(item.id);
        return <section key={item.id} className="card extra-card" data-off={!on || undefined}>
          <div className="extra-art" aria-hidden="true">{item.art()}</div>
          <div className="extra-head">
            <span className="extra-title grow">{item.title}</span>
            <Switch label={item.title} on={on} onChange={(next) => toggle(item, next)} />
          </div>
          <p className="sm mu extra-note">{item.note}</p>
          {action ? <div className="extra-foot">{action}</div> : null}
        </section>;
      })}
    </div>

    <section className="group">
      <div className="line group-head"><h2 className="grow">Sắp có</h2></div>
      <div className="extra-grid">
        {SOON_EXTRAS.map((item) => (
          <section key={item.id} className="card extra-card" data-soon="true">
            <div className="extra-art" aria-hidden="true">{item.art()}</div>
            <div className="extra-head">
              <span className="extra-title grow">{item.title}</span>
              <span className="tag">Sắp có</span>
            </div>
            <p className="sm mu extra-note">{item.note}</p>
          </section>
        ))}
      </div>
    </section>
  </Page>;
}

type StatRange = 'today' | 'week' | 'month';

interface ChartPoint {
  readonly id: string;
  readonly axis: string;
  readonly full: string;
  readonly replies: number;
  readonly tokensK: number;
}

interface BreakdownRow {
  readonly name: string;
  readonly replies: number;
  readonly tokensK: number;
}

interface RangeData {
  readonly chartTitle: string;
  readonly replies: number;
  readonly tokensK: number;
  readonly avgWait: string;
  readonly bars: readonly ChartPoint[];
  readonly models: readonly BreakdownRow[];
  readonly characters: readonly BreakdownRow[];
}

const RANGES: readonly { readonly id: StatRange; readonly label: string }[] = [
  { id: 'today', label: 'Hôm nay' },
  { id: 'week', label: '7 ngày' },
  { id: 'month', label: '30 ngày' },
];

const STATS_DATA: Readonly<Record<StatRange, RangeData>> = {
  today: {
    chartTitle: 'Theo khung giờ hôm nay',
    replies: 24,
    tokensK: 186,
    avgWait: '3,4',
    bars: [
      { id: 'h0', axis: '0h', full: '0h đến 4h', replies: 2, tokensK: 14 },
      { id: 'h4', axis: '4h', full: '4h đến 8h', replies: 0, tokensK: 0 },
      { id: 'h8', axis: '8h', full: '8h đến 12h', replies: 5, tokensK: 38 },
      { id: 'h12', axis: '12h', full: '12h đến 16h', replies: 4, tokensK: 31 },
      { id: 'h16', axis: '16h', full: '16h đến 20h', replies: 4, tokensK: 32 },
      { id: 'h20', axis: '20h', full: '20h đến 24h', replies: 9, tokensK: 71 },
    ],
    models: [
      { name: 'Claude Sonnet 4', replies: 11, tokensK: 94 },
      { name: 'Gemini 2.5 Pro', replies: 7, tokensK: 52 },
      { name: 'DeepSeek V3', replies: 4, tokensK: 26 },
      { name: 'GPT-4o', replies: 2, tokensK: 14 },
    ],
    characters: [
      { name: 'Seraphina', replies: 14, tokensK: 112 },
      { name: 'Kaelen', replies: 6, tokensK: 46 },
      { name: 'Mina', replies: 4, tokensK: 28 },
    ],
  },
  week: {
    chartTitle: 'Lượt trả lời theo ngày',
    replies: 168,
    tokensK: 1320,
    avgWait: '3,8',
    bars: [
      { id: 'd1', axis: 'T6', full: '25 tháng 12', replies: 18, tokensK: 136 },
      { id: 'd2', axis: 'T7', full: '26 tháng 12', replies: 26, tokensK: 204 },
      { id: 'd3', axis: 'CN', full: '27 tháng 12', replies: 21, tokensK: 168 },
      { id: 'd4', axis: 'T2', full: '28 tháng 12', replies: 32, tokensK: 256 },
      { id: 'd5', axis: 'T3', full: '29 tháng 12', replies: 19, tokensK: 148 },
      { id: 'd6', axis: 'T4', full: '30 tháng 12', replies: 28, tokensK: 222 },
      { id: 'd7', axis: 'T5', full: 'Hôm nay', replies: 24, tokensK: 186 },
    ],
    models: [
      { name: 'Claude Sonnet 4', replies: 74, tokensK: 612 },
      { name: 'Gemini 2.5 Pro', replies: 48, tokensK: 378 },
      { name: 'DeepSeek V3', replies: 31, tokensK: 224 },
      { name: 'GPT-4o', replies: 15, tokensK: 106 },
    ],
    characters: [
      { name: 'Seraphina', replies: 92, tokensK: 738 },
      { name: 'Kaelen', replies: 46, tokensK: 356 },
      { name: 'Mina', replies: 30, tokensK: 226 },
    ],
  },
  month: {
    chartTitle: 'Lượt trả lời 30 ngày qua',
    replies: 642,
    tokensK: 4840,
    avgWait: '4,1',
    bars: [
      { id: 'm1', axis: '2/12', full: '2 đến 4 tháng 12', replies: 54, tokensK: 402 },
      { id: 'm2', axis: '', full: '5 đến 7 tháng 12', replies: 62, tokensK: 468 },
      { id: 'm3', axis: '', full: '8 đến 10 tháng 12', replies: 48, tokensK: 356 },
      { id: 'm4', axis: '11/12', full: '11 đến 13 tháng 12', replies: 71, tokensK: 538 },
      { id: 'm5', axis: '', full: '14 đến 16 tháng 12', replies: 66, tokensK: 496 },
      { id: 'm6', axis: '', full: '17 đến 19 tháng 12', replies: 58, tokensK: 432 },
      { id: 'm7', axis: '20/12', full: '20 đến 22 tháng 12', replies: 79, tokensK: 604 },
      { id: 'm8', axis: '', full: '23 đến 25 tháng 12', replies: 64, tokensK: 482 },
      { id: 'm9', axis: '', full: '26 đến 28 tháng 12', replies: 76, tokensK: 576 },
      { id: 'm10', axis: '31/12', full: '29 đến 31 tháng 12', replies: 64, tokensK: 486 },
    ],
    models: [
      { name: 'Claude Sonnet 4', replies: 286, tokensK: 2290 },
      { name: 'Gemini 2.5 Pro', replies: 174, tokensK: 1310 },
      { name: 'DeepSeek V3', replies: 122, tokensK: 820 },
      { name: 'GPT-4o', replies: 60, tokensK: 420 },
    ],
    characters: [
      { name: 'Seraphina', replies: 348, tokensK: 2680 },
      { name: 'Kaelen', replies: 178, tokensK: 1310 },
      { name: 'Mina', replies: 116, tokensK: 850 },
    ],
  },
};

function formatTokens(tokensK: number): { readonly num: string; readonly unit: string } {
  if (tokensK === 0) return { num: '0', unit: '' };
  if (tokensK >= 1000) return { num: (tokensK / 1000).toFixed(1).replace('.', ','), unit: 'triệu' };
  return { num: String(tokensK), unit: 'nghìn' };
}

function formatTokensInline(tokensK: number): string {
  const parts = formatTokens(tokensK);
  return parts.unit ? `${parts.num} ${parts.unit} token` : '0 token';
}

export function Stats() {
  const { go } = useWorld();
  const { ask, say } = useTalk();
  const [range, setRange] = useState<StatRange>('today');
  const [picked, setPicked] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);

  const raw = STATS_DATA[range];
  const bars = cleared ? raw.bars.map((bar) => ({ ...bar, replies: 0, tokensK: 0 })) : raw.bars;
  const models = cleared ? [] : raw.models;
  const characters = cleared ? [] : raw.characters;
  const maxBar = Math.max(1, ...bars.map((bar) => bar.replies));
  const axisTop = cleared ? 10 : Math.ceil(maxBar / 5) * 5;
  const axisMid = Math.round(axisTop / 2);

  // Default the readout to the latest non-empty bar so mobile readers see a concrete value right away.
  const fallbackBar = [...bars].reverse().find((bar) => bar.replies > 0) ?? bars.at(-1);
  const activeBar = bars.find((bar) => bar.id === picked) ?? fallbackBar;
  const tokenSummary = formatTokens(cleared ? 0 : raw.tokensK);
  const topModel = Math.max(1, ...models.map((item) => item.tokensK));
  const topCharacter = Math.max(1, ...characters.map((item) => item.replies));

  const switchRange = (next: StatRange): void => {
    setRange(next);
    setPicked(null);
  };

  const confirmClear = (): void => {
    if (cleared) {
      say('Không còn số liệu nào trên máy này');
      return;
    }
    ask({
      title: 'Xoá số liệu trên máy này?',
      text: 'Mọi con số lượt trả lời và token đã ghi sẽ về 0. Chat và nhân vật của bạn giữ nguyên.',
      act: 'Xoá số liệu',
      tone: 'bad',
      onYes: () => {
        setCleared(true);
        say('Đã xoá số liệu trên máy này', { undo: () => setCleared(false) });
      },
    });
  };

  return <Page t={t} title="Số liệu" back={() => go('extras')}>
    <Choice label="Khoảng thời gian" value={range} options={RANGES} onPick={switchRange} />

    <div className="cols cols-even">
      <div className="col">
        <div className="stat-kpis" aria-label="Tổng quan">
          <div className="card stat-kpi">
            <span className="stat-num nums">{cleared ? 0 : raw.replies}</span>
            <span className="stat-label">Lượt trả lời</span>
          </div>
          <div className="card stat-kpi">
            <span className="stat-num nums">
              {tokenSummary.num}
              {tokenSummary.unit ? <span className="stat-unit">{tokenSummary.unit}</span> : null}
            </span>
            <span className="stat-label">Token</span>
          </div>
          <div className="card stat-kpi">
            <span className="stat-num nums">
              {cleared ? '0' : raw.avgWait}
              <span className="stat-unit">giây</span>
            </span>
            <span className="stat-label">Chờ trung bình</span>
          </div>
        </div>

        <section className="card card-pad" aria-label={raw.chartTitle}>
          <div className="chart-head">
            <h2>{raw.chartTitle}</h2>
            {activeBar ? (
              <span className="chart-readout nums">
                {activeBar.full}: <b>{activeBar.replies} lượt</b>, {formatTokensInline(activeBar.tokensK)}
              </span>
            ) : null}
          </div>

          <div className="chart-wrap">
            <div className="chart-yaxis nums" aria-hidden="true">
              <span>{axisTop}</span>
              <span>{axisMid}</span>
              <span>0</span>
            </div>
            <div className="chart-plot">
              <div className="chart-bars" style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}>
                <span className="chart-gridline" style={{ top: '6px' }} aria-hidden="true" />
                <span className="chart-gridline" style={{ top: '50%' }} aria-hidden="true" />
                {bars.map((bar) => {
                  const pct = bar.replies === 0 ? 0 : Math.max(6, Math.round((bar.replies / axisTop) * 100));
                  const isActive = activeBar?.id === bar.id;
                  return <button
                    key={bar.id}
                    type="button"
                    className="chart-col"
                    aria-pressed={isActive}
                    aria-label={`${bar.full}: ${bar.replies} lượt trả lời, ${formatTokensInline(bar.tokensK)}`}
                    onMouseEnter={() => setPicked(bar.id)}
                    onFocus={() => setPicked(bar.id)}
                    onClick={() => setPicked(bar.id)}
                  >
                    <span className="chart-bar" style={{ height: `${pct}%` }} />
                  </button>;
                })}
              </div>
              <div className="chart-xlabels nums" style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }} aria-hidden="true">
                {bars.map((bar) => (
                  <span key={bar.id} className="chart-xlabel" data-active={activeBar?.id === bar.id || undefined}>
                    {bar.axis}
                  </span>
                ))}
              </div>
            </div>
          </div>
          <p className="sm mu">Chạm hoặc rê chuột vào từng cột để xem chi tiết</p>
        </section>
      </div>

      <div className="col">
        <Group title="Theo model">
          {models.length === 0 ? (
            <p className="sm mu center" style={{ padding: '20px 16px' }}>Chưa có số liệu nào</p>
          ) : models.map((item) => (
            <div key={item.name} className="stat-row">
              <div className="stat-row-top">
                <span className="stat-row-name">{item.name}</span>
                <span className="stat-row-meta nums">{item.replies} lượt · {formatTokensInline(item.tokensK)}</span>
              </div>
              <Meter percent={(item.tokensK / topModel) * 100} />
            </div>
          ))}
        </Group>

        <Group title="Theo nhân vật">
          {characters.length === 0 ? (
            <p className="sm mu center" style={{ padding: '20px 16px' }}>Chưa có số liệu nào</p>
          ) : characters.map((item) => (
            <div key={item.name} className="stat-row">
              <div className="stat-row-top">
                <span className="stat-row-name">{item.name}</span>
                <span className="stat-row-meta nums">{item.replies} lượt · {formatTokensInline(item.tokensK)}</span>
              </div>
              <Meter percent={(item.replies / topCharacter) * 100} />
            </div>
          ))}
        </Group>
      </div>
    </div>

    <Group>
      <Line
        icon={Trash2}
        danger
        title="Xoá số liệu"
        note="Số liệu chỉ nằm trên máy này, không gửi lên mạng"
        onPress={confirmClear}
      />
    </Group>
  </Page>;
}
