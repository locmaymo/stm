import en from '../../../packages/ui/locales/en.json' with { type: 'json' };
import vi from '../../../packages/ui/locales/vi.json' with { type: 'json' };
import { formatLogMessage, translateLogEntry, translateStep, type Job, type LogEntry, type LogPage, type R2ConnectionMode } from '../../../packages/contracts/src/index.js';

/**
 * SillyTavern with STM's floating mark and control deck laid over it.
 *
 * Served by the access gateway so SillyTavern inside the iframe is same-origin
 * with this page: the session cookie stays first-party, and `/__stm/prompts.js`
 * can share `window.stmPrompts` with the deck directly. Used everywhere
 * SillyTavern opens — embedded in the panel, in the Android app, or in a tab.
 *
 * Plain HTML + CSS + one nonce-gated script, no framework.
 */

export type WindowLocale = 'en' | 'vi';
export type WindowStore = R2ConnectionMode | null;

export interface WindowOptions {
  readonly button?: boolean;
  readonly promptTools?: boolean;
  readonly store?: WindowStore;
  readonly hasTools?: boolean;
  readonly canRestart?: boolean;
  readonly canToggleButton?: boolean;
  readonly canLocalBackup?: boolean;
  readonly remote?: boolean;
  readonly consolePort?: number | null;
  readonly hasStmMark?: boolean;
  readonly hasStLogo?: boolean;
}

export const STM_MARK_PATH = '/__stm/mark.png';

const TEXT_EN = {
  lang: 'en' as WindowLocale, title: 'SillyTavern', fabLabel: 'Open STM controls', deckLabel: 'STM controls', close: 'Close',
  tabQuick: 'Quick', tabPrompts: 'Prompts', tabTheme: 'Theme', tabLogs: 'Logs',
  backToStm: 'Back to STM', backupNow: 'Back up now', backingUp: 'Backing up…', backupLocal: 'Back up on this machine',
  backupSendingCloud: 'Sending to your cloud store', backupSendingLocal: 'Saving on this machine',
  reload: 'Reload', fullscreen: 'Full screen', fullscreenDenied: 'Full screen is not available on this device',
  restart: 'Restart', restarting: 'Restarting SillyTavern…', restarted: 'SillyTavern restarted', restartFailed: 'Could not restart SillyTavern',
  replies: 'Push notifications', repliesFailed: 'Could not change notifications',
  fabSwitch: 'Floating button', fabHint: 'Turn it back on in STM, under Extras.', fabHidden: 'Floating button hidden. Turn it back on in STM, under Extras.',
  explain: 'What is this?', plain: 'Open without tools',
  signOut: 'Sign this device out', signOutBtn: 'Sign out', signOutConfirm: 'Sign this device out? The PIN will be asked for again next time.',
  soonTitle: 'Coming soon', soonTheme: 'Change colours, fonts, background and chat layout right here.',
  started: 'Backing up…', done: 'Backup finished', unchanged: 'Nothing has changed since the last backup', failed: 'The backup did not finish',
  busy: 'Another task is running. Try again when it finishes.',
  refusals: {
    saver_mode: 'Saver mode is on, so nothing is backed up on this machine.',
    profile_required: 'There is no data profile to back up yet.',
    r2_not_configured: 'The cloud is not connected yet. Connect it in STM.',
  } as Readonly<Record<string, string>>,
  pSearch: 'Search in preset', pPlaceholder: 'Name or content', pAll: 'All', pOn: 'On', pOff: 'Off',
  pLang: 'Into', pTranslate: 'Translate preset', pTranslateOne: 'Translate this prompt', pTranslating: 'Translating {n}%',
  pStop: 'Stop', pShowOrig: 'Show original', pShowTr: 'Show translation', pDisabled: 'Off',
  pEdit: 'Edit in {lang}', pWriteIn: 'Write back in', pCancel: 'Cancel', pPreview: 'Preview', pPreviewing: 'Translating changes…',
  pApply: 'Put into prompt', pApplied: 'Put into SillyTavern’s box. Press Save in SillyTavern to keep it.', pUndo: 'Undo', pUndone: 'Restored previous text',
  pChanges: '{n} changed, {k} kept', pRemoved: 'removed', pEmpty: 'No prompts found',
  pNotReadyTitle: 'Prompts not ready yet', pNotReadyNote: 'SillyTavern is still loading its preset, or this version does not expose the prompt list.', pRetry: 'Retry',
  pUnavailable: 'Could not open SillyTavern’s prompt editor.', pPrivacy: 'Prompts go to Google only when you press translate.',
  lSearch: 'Search logs', lPlaceholder: 'Example: 401, Google Drive, chat', lLevel: 'Filter by type', lAll: 'All', lErrors: 'Errors',
  lSource: 'Choose source', lBoth: 'Both', lFollowing: 'Following', lPaused: 'Paused', lPause: 'Pause', lFollow: 'Follow',
  lCopy: 'Copy', lCopied: 'Copied {n} log lines', lCopyFailed: 'Could not copy logs', lEmpty: 'Nothing logged yet.', lNoMatch: 'No lines match.',
  lAdvice401Title: 'Your API key was rejected', lAdvice401Note: 'Open API connections in SillyTavern to enter a valid key.',
  lAdvice429Title: 'Too many requests or rate limit hit', lAdvice429Note: 'Wait half a minute and retry, or switch model in SillyTavern.',
  lAdviceNetTitle: 'Could not reach the AI server', lAdviceNetNote: 'Check the network on this machine or your proxy settings in STM.',
};

type WindowText = typeof TEXT_EN;

const TEXT: Readonly<Record<WindowLocale, WindowText>> = {
  en: TEXT_EN,
  vi: {
    lang: 'vi', title: 'SillyTavern', fabLabel: 'Mở bảng điều khiển STM', deckLabel: 'Bảng điều khiển STM', close: 'Đóng',
    tabQuick: 'Nhanh', tabPrompts: 'Dịch prompt', tabTheme: 'Giao diện', tabLogs: 'Logs',
    backToStm: 'Về STM', backupNow: 'Sao lưu ngay', backingUp: 'Đang lưu…', backupLocal: 'Sao lưu trên máy này',
    backupSendingCloud: 'Đang gửi lên kho của bạn', backupSendingLocal: 'Đang lưu trên máy này',
    reload: 'Tải lại', fullscreen: 'Toàn màn hình', fullscreenDenied: 'Máy này không cho toàn màn hình',
    restart: 'Chạy lại', restarting: 'Đang chạy lại SillyTavern…', restarted: 'SillyTavern đã chạy lại', restartFailed: 'Không chạy lại được SillyTavern',
    replies: 'Thông báo đẩy', repliesFailed: 'Không đổi được thông báo đẩy',
    fabSwitch: 'Nút nổi', fabHint: 'Bật lại trong STM, mục Tiện ích.', fabHidden: 'Đã ẩn nút nổi. Bật lại trong STM, mục Tiện ích.',
    explain: 'Cái này là gì?', plain: 'Mở không kèm tiện ích',
    signOut: 'Đăng xuất máy này', signOutBtn: 'Đăng xuất', signOutConfirm: 'Đăng xuất thiết bị này? Lần sau sẽ phải nhập lại mã PIN.',
    soonTitle: 'Sắp có', soonTheme: 'Đổi màu, phông chữ, ảnh nền và bố cục khung chat ngay tại đây.',
    started: 'Đang sao lưu…', done: 'Sao lưu xong', unchanged: 'Không có gì thay đổi kể từ bản sao lưu gần nhất', failed: 'Sao lưu không hoàn tất',
    busy: 'Đang có một tác vụ khác chạy. Thử lại khi nó xong nhé.',
    refusals: {
      saver_mode: 'Đang bật chế độ tiết kiệm nên không sao lưu trên máy này.',
      profile_required: 'Chưa có dữ liệu nào để sao lưu.',
      r2_not_configured: 'Chưa kết nối kho đám mây. Hãy kết nối trong STM.',
    },
    pSearch: 'Tìm trong preset', pPlaceholder: 'Tên hoặc nội dung', pAll: 'Tất cả', pOn: 'Bật', pOff: 'Tắt',
    pLang: 'Sang', pTranslate: 'Dịch preset', pTranslateOne: 'Dịch prompt này', pTranslating: 'Đang dịch {n}%',
    pStop: 'Dừng', pShowOrig: 'Xem bản gốc', pShowTr: 'Xem bản dịch', pDisabled: 'Đang tắt',
    pEdit: 'Sửa bằng {lang}', pWriteIn: 'Viết lại bằng', pCancel: 'Bỏ', pPreview: 'Xem trước', pPreviewing: 'Đang dịch lại…',
    pApply: 'Đưa vào prompt', pApplied: 'Đã đưa vào ô sửa của SillyTavern. Bấm Lưu trong SillyTavern để giữ lại.', pUndo: 'Hoàn tác', pUndone: 'Đã trả lại nội dung cũ',
    pChanges: 'Đổi {n} dòng, giữ nguyên {k} dòng', pRemoved: 'đã xoá', pEmpty: 'Không thấy prompt nào',
    pNotReadyTitle: 'Chưa tải được danh sách prompt', pNotReadyNote: 'SillyTavern chưa tải xong preset, hoặc phiên bản này chưa hỗ trợ.', pRetry: 'Thử lại',
    pUnavailable: 'Không mở được ô sửa prompt của SillyTavern.', pPrivacy: 'Prompt chỉ gửi tới Google khi bạn bấm dịch.',
    lSearch: 'Tìm trong logs', lPlaceholder: 'Ví dụ: 401, Google Drive, chat', lLevel: 'Lọc theo loại', lAll: 'Tất cả', lErrors: 'Lỗi',
    lSource: 'Chọn nguồn', lBoth: 'Cả hai', lFollowing: 'Đang theo dõi', lPaused: 'Đang tạm dừng', lPause: 'Tạm dừng', lFollow: 'Theo dõi',
    lCopy: 'Chép', lCopied: 'Đã chép {n} dòng logs', lCopyFailed: 'Không chép được logs', lEmpty: 'Chưa có dòng nào.', lNoMatch: 'Không có dòng nào khớp bộ lọc.',
    lAdvice401Title: 'API key của bạn bị từ chối', lAdvice401Note: 'Vào phần kết nối API trong SillyTavern để nhập lại khoá đúng.',
    lAdvice429Title: 'Bạn gửi tin hơi nhanh hoặc đã hết lượt gọi AI', lAdvice429Note: 'Chờ khoảng nửa phút rồi gửi lại, hoặc đổi sang model khác trong SillyTavern.',
    lAdviceNetTitle: 'Không gọi được tới server AI', lAdviceNetNote: 'Kiểm tra lại mạng trên máy này hoặc cài đặt proxy trong STM.',
  },
};

const CATALOG: Readonly<Record<WindowLocale, Record<string, unknown>>> = {
  en: (en as { logs: Record<string, unknown> }).logs,
  vi: (vi as { logs: Record<string, unknown> }).logs,
};

/** One log line as the window shows it: already in the reader's language. */
export interface WindowLogLine {
  readonly id: number;
  readonly time: string;
  readonly source: LogEntry['source'];
  readonly level: LogEntry['level'];
  readonly text: string;
  /** The English the server wrote, so a search in either language finds the line. */
  readonly english: string;
}

export function windowLogs(page: LogPage, locale: WindowLocale): { readonly lines: readonly WindowLogLine[]; readonly next: number } {
  return {
    lines: page.entries.map((entry) => ({
      id: entry.id, time: entry.timestamp, source: entry.source, level: entry.level,
      text: translateLogEntry(entry, CATALOG[locale]), english: formatLogMessage(entry.message),
    })),
    next: page.nextCursor,
  };
}

/** A job as the window follows it: where it is and, at the end, how it went. */
export function windowJob(job: Job, locale: WindowLocale): { readonly state: Job['state']; readonly progress: number; readonly step: string; readonly error: string | null } {
  return { state: job.state, progress: job.progress, step: translateStep(job.step, CATALOG[locale], job.stepCode, job.stepParams), error: job.error ?? null };
}

const ICONS = {
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  lang: '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
  palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
  logs: '<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
  reload: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  full: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  db: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  device: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  out: '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
} as const;

const DRIVE_SVG = '<svg width="26" height="26" viewBox="0 0 192 192" aria-hidden="true"><path d="M128.33,122l7.59,26.17l19.89,21.42c2.69-1.55,4.98-3.8,6.59-6.59l18.48-32c1.61-2.78,2.41-5.89,2.41-9l-28.38-5.5L128.33,122z" fill="#EA4335"/><path d="M123.48,18.41c-2.69-1.55-5.78-2.41-9-2.41H77.53c-3.2,0-6.32,0.88-9,2.41l7.96,26.81l19.44,20.64L96,66l19.58-20.89L123.48,18.41z" fill="#188038"/><path d="M63.67,122l-28.33-6.5L8.72,122c0,3.1,0.8,6.2,2.4,8.99L29.6,163c1.61,2.78,3.9,5.03,6.59,6.59l19.59-20.18L63.67,122z" fill="#1967D2"/><path d="M155.47,69l-25.4-44c-1.61-2.79-3.9-5.04-6.59-6.59L96,66l32.33,56h54.95c0-3.11-0.8-6.21-2.41-9L155.47,69z" fill="#FBBC04"/><path d="M128.33,122H63.67l-27.48,47.59c2.69,1.55,5.78,2.41,9,2.41h101.61c3.22,0,6.31-0.86,9-2.41L128.33,122z" fill="#4285F4"/><path d="M96,66L68.53,18.41c-2.69,1.55-4.97,3.79-6.58,6.57l-50.83,88.05c-1.6,2.78-2.4,5.88-2.4,8.97h54.95L96,66z" fill="#34A853"/></svg>';
const CLOUDFLARE_SVG = '<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M16.493 17.4c.135-.52.08-.983-.161-1.338-.215-.328-.592-.519-1.05-.519l-8.663-.109a.148.148 0 01-.135-.082c-.027-.054-.027-.109-.027-.163.027-.082.108-.164.189-.164l8.744-.11c1.05-.054 2.153-.9 2.556-1.937l.511-1.31c.027-.055.027-.11.027-.164C17.92 8.91 15.66 7 12.942 7c-2.503 0-4.628 1.638-5.381 3.903a2.432 2.432 0 00-1.803-.491c-1.21.109-2.153 1.092-2.287 2.32-.027.328 0 .628.054.9C1.56 13.688 0 15.326 0 17.319c0 .19.027.355.027.545 0 .082.08.137.161.137h15.983c.08 0 .188-.055.215-.164l.107-.437" fill="#F38020"/><path d="M19.238 11.75h-.242c-.054 0-.108.054-.135.109l-.35 1.2c-.134.52-.08.983.162 1.338.215.328.592.518 1.05.518l1.855.11c.054 0 .108.027.135.082.027.054.027.109.027.163-.027.082-.108.164-.188.164l-1.91.11c-1.05.054-2.153.9-2.557 1.937l-.134.355c-.027.055.026.137.107.137h6.592c.081 0 .162-.055.162-.137.107-.41.188-.846.188-1.31-.027-2.62-2.153-4.777-4.762-4.777" fill="#FCAD32"/></svg>';

function icon(name: keyof typeof ICONS, size = 22): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

function storeIcon(store: WindowStore): string {
  if (store === 'google') return DRIVE_SVG;
  if (store === 'cloudflare') return CLOUDFLARE_SVG;
  if (store === 'keys') return icon('db', 24);
  return icon('device', 24);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

/** JSON for a `<script type="application/json">`, which must not be able to close its own tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</gu, '\\u003c');
}

export function windowPage(locale: WindowLocale, nonce: string, options: WindowOptions = {}): string {
  const t = TEXT[locale];
  const e = escapeHtml;
  const button = options.button !== false;
  const promptTools = options.promptTools === true;
  const store = options.store ?? null;
  const hasTools = options.hasTools !== false;
  const canRestart = hasTools && options.canRestart !== false;
  const canToggleButton = hasTools && options.canToggleButton !== false;
  const canLocalBackup = hasTools && options.canLocalBackup !== false;
  const remote = options.remote === true;
  const consolePort = options.consolePort ?? null;
  const hasStmMark = options.hasStmMark !== false;
  const hasStLogo = options.hasStLogo === true;
  const markImg = (size: number) => hasStmMark ? `<img src="${STM_MARK_PATH}" width="${size}" height="${size}" alt="" draggable="false">` : `<span class="mark-fb" aria-hidden="true">STM</span>`;

  const tabsHtml = [
    `<button type="button" role="tab" data-tab="quick" aria-selected="true">${icon('grid', 21)}${e(t.tabQuick)}</button>`,
    ...(promptTools ? [`<button type="button" role="tab" data-tab="prompts" aria-selected="false">${icon('lang', 21)}${e(t.tabPrompts)}</button>`] : []),
    `<button type="button" role="tab" data-tab="theme" aria-selected="false">${icon('palette', 21)}${e(t.tabTheme)}</button>`,
    `<button type="button" role="tab" data-tab="logs" aria-selected="false">${icon('logs', 21)}${e(t.tabLogs)}</button>`,
  ].join('');

  const quickTiles = [
    `<button type="button" id="act-leave" data-act="leave" hidden>${icon('back', 24)}<span>${e(t.backToStm)}</span></button>`,
    ...(hasTools ? [`<button type="button" id="act-backup" data-act="backup">${storeIcon(store)}<span id="act-backup-label">${e(t.backupNow)}</span></button>`] : []),
    `<button type="button" data-act="reload">${icon('reload', 24)}<span>${e(t.reload)}</span></button>`,
    `<button type="button" data-act="fullscreen">${icon('full', 24)}<span>${e(t.fullscreen)}</span></button>`,
    ...(canRestart ? [`<button type="button" id="act-restart" data-act="restart">${icon('power', 24)}<span>${e(t.restart)}</span></button>`] : []),
  ].join('');

  const quickRows = [
    `<div class="row line2" id="row-replies" hidden><span class="line2-words"><span class="line2-title">${e(t.replies)}</span></span><span class="grow"></span><button type="button" class="switch" id="sw-replies" role="switch" aria-label="${e(t.replies)}" aria-checked="false"><i></i></button></div>`,
    ...(canToggleButton ? [`<div class="row line2" id="row-fab"><span class="line2-words"><span class="line2-title">${e(t.fabSwitch)}</span></span><button type="button" class="ask" id="btn-fab-hint" aria-label="${e(t.explain)}" aria-expanded="false">${icon('help', 18)}</button><div class="pop" id="pop-fab-hint" role="note" hidden>${e(t.fabHint)}</div><span class="grow"></span><button type="button" class="switch" id="sw-fab" role="switch" aria-label="${e(t.fabSwitch)}" aria-checked="true"><i></i></button></div>`] : []),
    ...(hasTools && store !== null && canLocalBackup ? [`<div class="row line2"><span class="line2-words"><span class="line2-title">${e(t.backupLocal)}</span></span><span class="grow"></span><button type="button" class="btn btn-small" id="act-backup-local" data-act="backup-local">${icon('device', 16)}${e(t.backupNow)}</button></div>`] : []),
    `<div class="row line2" id="row-plain" hidden><span class="line2-words"><span class="line2-title">${e(t.plain)}</span></span><span class="grow"></span><button type="button" class="btn btn-small" data-act="plain">${icon('out', 16)}${e(t.plain)}</button></div>`,
    ...(remote ? [`<div class="row line2" id="row-signout"><span class="line2-words"><span class="line2-title">${e(t.signOut)}</span></span><span class="grow"></span><button type="button" class="btn btn-small btn-bad" data-act="signout">${icon('logout', 16)}${e(t.signOutBtn)}</button></div>`] : []),
  ].join('');

  const deckHtml = button ? `
<div class="scrim" id="scrim" hidden></div>
<button type="button" class="fab" id="fab" data-side="right" data-tucked="false" data-drag="false" aria-label="${e(t.fabLabel)}" aria-expanded="false" aria-controls="deck">${markImg(38)}</button>
<aside class="deck" id="deck" role="dialog" aria-label="${e(t.deckLabel)}" hidden>
<div class="deck-head">${markImg(30)}<b class="grow" style="font-size:17px">STM</b><button type="button" class="btn-icon" data-act="close-deck" aria-label="${e(t.close)}">${icon('x', 22)}</button></div>
<div class="deck-tabs slide" id="deck-tabs" role="tablist">${tabsHtml}</div>
<div class="deck-body" id="tab-quick">
<div class="quick">${quickTiles}</div>
<div class="card rows" id="quick-card">${quickRows}</div>
</div>
${promptTools ? `<div class="deck-body" id="tab-prompts" hidden></div>` : ''}
<div class="deck-body" id="tab-theme" hidden><div class="card card-pad center"><b>${e(t.soonTitle)}</b><p class="mu">${e(t.soonTheme)}</p></div></div>
<div class="deck-body" id="tab-logs" hidden>
<div class="log-stack">
<div class="card notice notice-bad" id="log-advice" role="status" hidden><div class="grow"><b class="tone-bad" id="log-advice-title"></b><br><span class="sm mu" id="log-advice-note"></span></div></div>
<label class="field">${e(t.lSearch)}<input id="log-query" type="search" placeholder="${e(t.lPlaceholder)}"></label>
<div class="log-filters">
<div class="choice slide" id="log-level" role="radiogroup" aria-label="${e(t.lLevel)}"><button type="button" role="radio" data-level="all" aria-checked="true">${e(t.lAll)}</button><button type="button" role="radio" data-level="error" aria-checked="false">${e(t.lErrors)}</button></div>
<div class="choice slide" id="log-source" role="radiogroup" aria-label="${e(t.lSource)}"><button type="button" role="radio" data-src="all" aria-checked="true">${e(t.lBoth)}</button><button type="button" role="radio" data-src="sillytavern" aria-checked="false">SillyTavern</button><button type="button" role="radio" data-src="stm" aria-checked="false">STM</button></div>
</div>
<div class="log-bar">
<span class="log-live"><span class="log-live-dot" id="log-dot" data-on="true" aria-hidden="true"></span><span id="log-live-label">${e(t.lFollowing)}</span></span>
<span class="line" style="gap:6px"><button type="button" class="btn btn-small" id="log-follow" data-act="log-follow">${e(t.lPause)}</button><button type="button" class="btn btn-small" id="log-copy" data-act="log-copy" disabled>${icon('copy', 17)}${e(t.lCopy)}</button></span>
</div>
<div class="card log-box" id="log-box" role="log" aria-label="Logs"><p class="sm mu log-empty" id="log-empty">${e(t.lEmpty)}</p></div>
</div>
</div>
</aside>` : '';

  const cfg = { button, promptTools, store, hasTools, canRestart, canToggleButton, canLocalBackup, remote, consolePort, hasStmMark, hasStLogo };

  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="referrer" content="no-referrer">
<title>${e(t.title)}</title>
<style>${WINDOW_STYLE}</style>
</head>
<body class="stm">
<iframe id="frame" class="frame" src="/" title="SillyTavern" allow="clipboard-write; fullscreen; microphone"></iframe>
<div class="leave-pill" id="leave-pill" hidden><button type="button" class="btn btn-small" data-act="leave">${icon('back', 17)}${e(t.backToStm)}</button></div>
${deckHtml}
<div class="toast" id="toast" role="status" aria-live="polite" hidden><span id="toast-msg"></span><button type="button" id="toast-undo" hidden>${e(t.pUndo)}</button></div>
<script type="application/json" id="stm-cfg">${scriptJson({ text: t, cfg })}</script>
<script nonce="${nonce}">${WINDOW_SCRIPT}</script>
</body>
</html>`;
}

const WINDOW_STYLE = String.raw`*{box-sizing:border-box}[hidden]{display:none!important}
:root{color-scheme:light;--background:#f7f9fc;--card:#fff;--foreground:#101828;--muted:#eef1f6;--muted-foreground:#5a6678;--border:#dfe5ee;--primary:#2563eb;--primary-foreground:#fff;--destructive:#d92d20;--success:#067647;--switch-off:#aeb9c8;--round:22px;--spring:cubic-bezier(.3,1.45,.5,1);--bounce:cubic-bezier(.3,1.8,.5,1);--glide:cubic-bezier(.25,1.05,.45,1)}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--background:#0f141b;--card:#171d26;--foreground:#e8edf4;--muted:#1f2732;--muted-foreground:#94a2b6;--border:#2a3442;--primary:#5b8def;--primary-foreground:#0b1220;--destructive:#f97066;--success:#4ec48b;--switch-off:#445166}}
@supports (transition-timing-function:linear(0,1)){:root{--spring:linear(0,.069,.233,.437,.641,.818,.955,1.049,1.103,1.125,1.123,1.105,1.081,1.055,1.031,1.011,.998,.989,.985,.984,.986,.989,.992,.995,1);--bounce:linear(0,.105,.361,.676,.971,1.193,1.317,1.345,1.296,1.201,1.091,.993,.922,.886,.882,.903,.938,.976,1.008,1.03,1.041,1.04,1.031,1.019,1.006,.995,.988,.986,.987,.99,.994,.999,1.002,1.004,1);--glide:linear(0,.075,.237,.421,.59,.73,.836,.911,.96,.99,1.006,1.013,1.015,1.014,1.012,1.009,1.006,1.004,1.002,1.001,1)}}
html,body{height:100%;margin:0;overflow:hidden;background:#111;color:var(--foreground);font:15px/1.45 system-ui,"Segoe UI",Roboto,"Noto Sans",sans-serif}
button,input,textarea,select{font:inherit;color:inherit}button{cursor:pointer;background:none;border:0;padding:0;text-align:left}button:disabled{cursor:default;opacity:.5}
html{-webkit-tap-highlight-color:transparent}button{-webkit-user-select:none;user-select:none}button:focus{outline:none}
:root[data-keys] button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid var(--primary);outline-offset:2px}
svg,img{display:block;flex:none}p{margin:0}b{font-weight:600}
.mu{color:var(--muted-foreground)}.sm{font-size:13px}.grow{flex:1;min-width:0}.center{text-align:center}.nums{font-variant-numeric:tabular-nums}.tone-bad{color:var(--destructive)}
.line{display:flex;align-items:center;gap:10px}.frame{position:fixed;inset:0;width:100%;height:100%;border:0;background:#111}body[data-dragging] .frame{pointer-events:none}
.scrim{position:fixed;inset:0;z-index:17;background:rgb(0 0 0/.38);will-change:opacity;animation:stm-dim .2s backwards}@keyframes stm-dim{from{opacity:0}}
.leave-pill{position:fixed;top:calc(60px + env(safe-area-inset-top));left:12px;z-index:18}.leave-pill .btn{box-shadow:0 4px 14px rgb(0 0 0/.35);background:var(--card);border:1px solid var(--border)}
.fab{position:fixed;z-index:18;width:48px;height:48px;border-radius:50%;display:grid;place-items:center;background:var(--card);border:1px solid var(--border);box-shadow:0 6px 20px rgb(0 0 0/.38);touch-action:none;-webkit-tap-highlight-color:transparent;user-select:none;transition:transform .5s var(--spring),left .5s var(--spring),top .5s var(--spring),background .2s,box-shadow .2s}
.fab img{width:38px;height:38px;pointer-events:none;transition:opacity .2s}.mark-fb{font-size:11px;font-weight:700;letter-spacing:-.02em}
.fab::after{content:"";position:absolute;top:1px;left:21px;width:4px;height:44px;border-radius:999px;background:rgb(128 128 128/.58);opacity:0;transition:opacity .2s}
.fab[data-side=left]::after{left:auto;right:21px}.fab[data-tucked=true]{background:transparent;border-color:transparent;box-shadow:none}.fab[data-tucked=true] img,.fab[data-tucked=true] .mark-fb{opacity:0}.fab[data-tucked=true]::after{opacity:1}
.fab[data-tucked=true][data-side=right]{transform:translateX(26px)}.fab[data-tucked=true][data-side=left]{transform:translateX(-26px)}
.fab:active{transform:scale(.88);transition-duration:.1s}.fab:active::before{content:"";position:absolute;inset:calc(-7% - 2px)}.fab[data-drag=true]{transition:none;cursor:grabbing;transform:scale(1.08)}.fab[data-busy=true] img{animation:stm-pulse .9s ease-in-out infinite alternate}
@keyframes stm-pulse{from{opacity:.4;transform:scale(.88)}to{opacity:1;transform:none}}
.deck{position:fixed;z-index:19;inset:0 0 0 auto;width:100%;display:flex;flex-direction:column;background:var(--background);color:var(--foreground);box-shadow:-16px 0 50px rgb(0 0 0/.4);animation:stm-deck .5s var(--glide);transform-origin:right center}
@media (min-width:600px){.deck{width:440px}}@keyframes stm-deck{from{transform:translateX(100%)}to{transform:none}}
.deck-head{display:flex;align-items:center;gap:10px;padding:calc(12px + env(safe-area-inset-top)) 10px 12px 16px}
.deck-tabs{position:relative;display:flex;gap:4px;padding:0 12px 10px;overflow-x:auto;scrollbar-width:none;border-bottom:1px solid var(--border);flex:none}
.deck-tabs button{position:relative;display:flex;flex:1 0 auto;flex-direction:column;align-items:center;gap:4px;min-width:74px;padding:9px 10px;border-radius:14px;font-size:12px;font-weight:600;color:var(--muted-foreground);transition:transform .5s var(--bounce),color .15s}
.deck-tabs button:active:not(:disabled){transform:scale(.93);transition-duration:.09s}.deck-tabs button:active:not(:disabled)::after{content:"";position:absolute;inset:calc(-4% - 2px)}.deck-tabs [aria-selected=true]{color:var(--primary)}
.slide::before{content:"";position:absolute;top:0;left:0;width:var(--slide-w,0);height:var(--slide-h,0);transform:translate(var(--slide-x,0),var(--slide-y,0));opacity:var(--slide-on,0);pointer-events:none}
.slide[data-ready]::before{transition:transform .48s var(--glide),width .48s var(--glide)}
.deck-tabs.slide::before{border-radius:14px;background:color-mix(in srgb,var(--primary) 13%,transparent)}
.deck-body{flex:1;overflow:auto;padding:16px 16px calc(16px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:16px;min-width:0}
.deck-body>*{animation:stm-in .4s var(--glide) backwards}.deck-body>:nth-child(2){animation-delay:35ms}.deck-body>:nth-child(n+3){animation-delay:70ms}
@keyframes stm-in{from{transform:translateY(12px);opacity:0}to{transform:none}}
.quick{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.quick button{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;min-height:96px;padding:10px 6px;border-radius:18px;border:1px solid var(--border);background:var(--card);text-align:center;font-weight:600;font-size:13px;transition:transform .5s var(--bounce),border-color .15s}
.quick button:hover:not(:disabled){border-color:color-mix(in srgb,var(--primary) 45%,var(--border))}.quick button:active:not(:disabled){transform:scale(.965);transition-duration:.09s}.quick button:active:not(:disabled)::after{content:"";position:absolute;inset:calc(-2% - 2px)}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--round)}.card-pad{padding:18px;display:flex;flex-direction:column;gap:12px}
.rows>:not([hidden])~*{border-top:1px solid var(--border)}.rows>:first-child{border-radius:var(--round) var(--round) 0 0}.rows>:last-child{border-radius:0 0 var(--round) var(--round)}.rows>:only-child{border-radius:var(--round)}
.row{position:relative;display:flex;align-items:center;gap:10px;width:100%;min-height:56px;padding:8px 16px}.line2{min-height:60px;padding:10px 16px;gap:12px}
.line2-words{display:flex;flex-direction:column;gap:1px;min-width:0;flex:0 1 auto}.line2-title{font-weight:600;overflow-wrap:anywhere}.line2-note{overflow-wrap:anywhere}
.row-press{font-weight:600;text-align:left}.row-press::after{content:"";position:absolute;inset:0}.line2:has(.row-press){transition:background-color .15s}.line2:has(.row-press:not(:disabled)):hover{background-color:color-mix(in srgb,var(--primary) 5%,transparent)}.line2:has(.row-press:active:not(:disabled)){background-color:color-mix(in srgb,var(--foreground) 6%,transparent)}
.btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:0 16px;border-radius:14px;font-weight:600;background:var(--muted);white-space:nowrap;transition:transform .5s var(--bounce),filter .15s}
.btn:hover:not(:disabled){filter:brightness(.97)}.btn:active:not(:disabled){transform:scale(.95);transition-duration:.09s}.btn:active:not(:disabled)::after{content:"";position:absolute;inset:calc(-3% - 2px)}
.btn-go{background:var(--primary);color:var(--primary-foreground)}.btn-bad{color:var(--destructive)}.btn-small{min-height:38px;padding:0 12px;font-size:13px}.btn-full{width:100%}
.btn-icon{position:relative;width:44px;height:44px;display:grid;place-items:center;flex:none;border-radius:12px;transition:transform .5s var(--bounce)}.btn-icon:active:not(:disabled){transform:scale(.86);transition-duration:.09s}.btn-icon:active:not(:disabled)::after{content:"";position:absolute;inset:calc(-9% - 2px)}
.switch{position:relative;width:50px;height:30px;border-radius:15px;background:var(--switch-off);transition:background .2s;flex:none;z-index:1}
.switch i{position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;transition:transform .5s var(--spring),width .22s var(--glide)}
.switch[aria-checked=true]{background:var(--primary)}.switch[aria-checked=true] i{transform:translateX(20px);background:var(--primary-foreground)}
.switch:active:not(:disabled) i{width:30px}.switch[aria-checked=true]:active:not(:disabled) i{transform:translateX(14px)}
.ask{position:relative;width:18px;height:18px;color:var(--muted-foreground);flex:none;z-index:1}.ask::after{content:"";position:absolute;inset:-12px}
.pop{position:absolute;z-index:6;top:calc(100% - 4px);left:16px;right:16px;padding:12px 14px;border-radius:14px;background:var(--foreground);color:var(--background);font-size:13.5px;box-shadow:0 12px 30px rgb(0 0 0/.4)}
.field{display:flex;flex-direction:column;gap:6px;font-weight:500;font-size:14px}
.field input,.field select{width:100%;height:46px;border-radius:14px;border:1px solid var(--border);background:var(--muted);padding:0 14px;font-weight:400;font-size:16px}
@media (min-width:600px){.field input,.field select{font-size:14px}}
.choice{position:relative;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;padding:4px;border-radius:14px;background:var(--muted)}
.choice button{position:relative;min-height:38px;padding:0 10px;border-radius:11px;text-align:center;font-weight:600;font-size:13.5px;color:var(--muted-foreground);white-space:nowrap;transition:transform .5s var(--bounce),color .15s}
.choice button:active:not(:disabled){transform:scale(.95);transition-duration:.09s}.choice button:active:not(:disabled)::after{content:"";position:absolute;inset:calc(-3% - 2px)}.choice [aria-checked=true]{color:var(--foreground)}
.choice.slide::before{border-radius:11px;background:var(--card);box-shadow:0 1px 3px rgb(16 24 40/.16)}
@media (prefers-color-scheme:dark){.choice.slide::before{background:#3a4452}}
.well{padding:12px 14px;border-radius:14px;background:var(--muted);font-size:13.5px;white-space:pre-wrap;overflow-wrap:anywhere}
.bar{height:6px;border-radius:3px;background:var(--border);overflow:hidden}.bar i{display:block;height:100%;background:var(--primary);transition:width .25s}
.bar[data-unknown=true] i{width:40%;animation:stm-sweep 1.4s ease-in-out infinite}@keyframes stm-sweep{from{transform:translateX(-100%)}to{transform:translateX(250%)}}
.prompt-body{padding:0 16px 16px;display:grid;gap:8px;animation:stm-pop .38s var(--spring) backwards;transform-origin:top}@keyframes stm-pop{from{transform:scale(.94);opacity:0}to{transform:none}}
.prompt-edit{width:100%;min-height:112px;padding:12px;border-radius:12px;border:1.5px solid var(--primary);background:var(--card);font-size:16px;line-height:1.5;resize:vertical}
.prompt-diff{display:grid;gap:6px;padding:10px 12px;border-radius:12px;border:1px solid var(--border);background:var(--muted);font-size:13px;max-height:180px;overflow:auto}
.prompt-diff p{white-space:pre-wrap;overflow-wrap:anywhere}.prompt-diff s{opacity:.6}.p-row-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.p-lang{flex:1;min-width:120px;height:40px;border-radius:12px;border:1px solid var(--border);background:var(--muted);padding:0 10px}
.p-hit{padding:0 16px 10px;font-size:12.5px;color:var(--muted-foreground);overflow-wrap:anywhere}.p-hit mark{background:color-mix(in srgb,var(--primary) 22%,transparent);color:var(--foreground);border-radius:3px;padding:0 2px}
.notice{display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:18px}.notice-bad{background:color-mix(in srgb,var(--destructive) 12%,var(--card));border-color:var(--destructive)}
.log-stack{display:flex;flex-direction:column;gap:12px;min-width:0}.log-filters{display:flex;flex-direction:column;gap:8px}.log-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.log-live{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:500;color:var(--muted-foreground)}
.log-live-dot{width:8px;height:8px;border-radius:50%;background:var(--muted-foreground);flex:none}.log-live-dot[data-on=true]{background:var(--success)}
.log-box{max-height:46dvh;overflow:auto;padding:6px 0;font:12px/1.48 Consolas,"SFMono-Regular",ui-monospace,monospace}
.log-line{display:flex;align-items:baseline;gap:8px;padding:6px 12px}.log-line+.log-line{border-top:1px solid color-mix(in srgb,var(--border) 55%,transparent)}
.log-line[data-level=error]{color:var(--destructive);background:color-mix(in srgb,var(--destructive) 10%,transparent)}.log-line[data-level=warn]{color:#b45309}
.log-time{flex:none;color:var(--muted-foreground);font-size:11.5px}.log-line[data-level=error] .log-time{color:var(--destructive)}
.log-src{flex:none;align-self:flex-start;display:inline-flex;align-items:center}.log-src img{width:18px;height:18px;border-radius:4px;object-fit:contain}.log-src .st-img{background:#1d1413;padding:1px}.log-src-tag{font-size:10px;font-weight:700;padding:1px 4px;border-radius:4px;background:var(--muted);color:var(--muted-foreground)}
.log-msg{flex:1;min-width:0;overflow-wrap:anywhere}.log-empty{padding:24px 16px;text-align:center;font-family:system-ui,sans-serif}
.toast{position:fixed;z-index:30;left:50%;bottom:calc(20px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;align-items:center;gap:12px;max-width:calc(100vw - 32px);padding:12px 16px;border-radius:16px;background:var(--foreground);color:var(--background);font-size:14px;font-weight:500;box-shadow:0 12px 30px rgb(0 0 0/.4);animation:stm-toast .5s var(--spring)}
.toast[data-tone=bad]{background:var(--destructive);color:#fff}.toast button{min-height:28px;font-weight:700;text-decoration:underline;color:inherit}
@keyframes stm-toast{from{transform:translate(-50%,36px) scale(.92);opacity:0}to{transform:translate(-50%,0);opacity:1}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}`;

const WINDOW_SCRIPT = String.raw`(function(){
'use strict';
window.addEventListener('keydown',function(ev){if(ev.key==='Tab'||ev.key.indexOf('Arrow')===0)document.documentElement.dataset.keys=''},true);window.addEventListener('pointerdown',function(){delete document.documentElement.dataset.keys},true);
var D=JSON.parse(document.getElementById('stm-cfg').textContent);
var T=D.text,C=D.cfg;
var body=document.body,frame=document.getElementById('frame'),fab=document.getElementById('fab'),deck=document.getElementById('deck'),scrim=document.getElementById('scrim'),leavePill=document.getElementById('leave-pill'),toast=document.getElementById('toast'),toastMsg=document.getElementById('toast-msg'),toastUndo=document.getElementById('toast-undo');
var inPanel=window.parent!==window;
var inApp=(typeof window.STMApp!=='undefined'||/STMAndroid\//.test(navigator.userAgent))&&!!C.consolePort;
var canLeave=inPanel||inApp||!!window.opener;
function leave(){if(inPanel){window.parent.postMessage({stm:'leave'},'*');return}if(inApp){location.href='http://'+location.hostname+':'+C.consolePort+'/';return}if(window.opener)window.close()}
function syncQuickCard(){var card=document.getElementById('quick-card');if(!card)return;var any=false;Array.prototype.forEach.call(card.children,function(c){if(!c.hidden)any=true});card.hidden=!any}
function syncLeave(){var b=document.getElementById('act-leave');if(b)b.hidden=!canLeave;var rp=document.getElementById('row-plain');if(rp)rp.hidden=inPanel||inApp;leavePill.hidden=C.button||!(inPanel||inApp);syncQuickCard()}
syncLeave();
var toastTimer=0,undoFn=null;
function say(msg,tone,opts){opts=opts||{};toastMsg.textContent=msg;toast.setAttribute('data-tone',tone||'');undoFn=opts.undo||null;toastUndo.hidden=!undoFn;toast.hidden=false;clearTimeout(toastTimer);if(!opts.stay)toastTimer=setTimeout(function(){toast.hidden=true;undoFn=null},undoFn?8000:4000)}
toastUndo.addEventListener('click',function(){var fn=undoFn;undoFn=null;toast.hidden=true;if(fn)fn()});
function api(path,opts){opts=opts||{};opts.credentials='same-origin';opts.headers={'x-stm-tools':'1','content-type':'application/json','accept-language':T.lang};return fetch(path,opts).then(function(r){return r.json().catch(function(){return{}}).then(function(b){b.__ok=r.ok;b.__status=r.status;return b})})}
function fill(s,v){return s.replace(/\{([a-z]+)\}/g,function(w,k){return v[k]===undefined?w:String(v[k])})}
function store(k,v){try{if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){}}
function load(k){try{return localStorage.getItem(k)}catch(e){return null}}
function el(tag,cls,txt){var x=document.createElement(tag);if(cls)x.className=cls;if(txt!==undefined)x.textContent=txt;return x}
function copyText(txt){if(navigator.clipboard&&navigator.clipboard.writeText)return navigator.clipboard.writeText(txt).then(function(){return true},function(){return fallbackCopy(txt)});return Promise.resolve(fallbackCopy(txt))}
function fallbackCopy(txt){try{var a=document.createElement('textarea');a.value=txt;a.style.cssText='position:fixed;opacity:0';document.body.appendChild(a);a.select();var ok=document.execCommand('copy');a.remove();return ok}catch(e){return false}}
function slideFit(box,sel){if(!box)return;var on=box.querySelector(sel);box.style.setProperty('--slide-on',on?'1':'0');if(!on)return;box.style.setProperty('--slide-x',on.offsetLeft+'px');box.style.setProperty('--slide-y',on.offsetTop+'px');box.style.setProperty('--slide-w',on.offsetWidth+'px');box.style.setProperty('--slide-h',on.offsetHeight+'px');setTimeout(function(){box.setAttribute('data-ready','true')},60)}
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-act=leave]');if(b){e.preventDefault();leave()}});
if(!fab||!deck)return;

/* ---- floating button ---------------------------------------------------- */
var SIZE=48,MARGIN=8,DRAG=6,IDLE_MS=4000,KEY='stm-window-handle';
function within(v,room){return Math.min(Math.max(MARGIN,room-SIZE-MARGIN),Math.max(MARGIN,v))}
var spot=(function(){try{var p=JSON.parse(load(KEY)||'null');var y=p&&(typeof p.y==='number'?p.y:typeof p.top==='number'?p.top:NaN);if(p&&(p.side==='left'||p.side==='right')&&isFinite(y))return{side:p.side,y:Math.min(.92,Math.max(.08,y))}}catch(e){}return{side:'right',y:.62}})();
var dragging=false,press=null,swallow=false,idleTimer=0,deckOpen=false;
function rest(){var w=innerWidth,h=innerHeight;fab.style.left=(spot.side==='left'?MARGIN:Math.max(MARGIN,w-SIZE-MARGIN))+'px';fab.style.top=within(spot.y*h-SIZE/2,h)+'px';fab.setAttribute('data-side',spot.side)}
function wake(){clearTimeout(idleTimer);fab.setAttribute('data-tucked','false');if(deckOpen||dragging)return;idleTimer=setTimeout(function(){if(!deckOpen&&!dragging)fab.setAttribute('data-tucked','true')},IDLE_MS)}
rest();wake();
addEventListener('resize',function(){if(!dragging)rest();if(deckOpen){slideFit(tabsBar,'[aria-selected=true]');if(curTab==='logs'){slideFit(levelBox,'[aria-checked=true]');slideFit(sourceBox,'[aria-checked=true]')}}});
fab.addEventListener('pointerdown',function(e){if(e.pointerType==='mouse'&&e.button!==0)return;var r=fab.getBoundingClientRect();press={dx:e.clientX-r.left,dy:e.clientY-r.top,x:e.clientX,y:e.clientY,moved:false,left:r.left,top:r.top};fab.setPointerCapture(e.pointerId);wake()});
fab.addEventListener('pointermove',function(e){if(!press)return;if(!press.moved&&Math.hypot(e.clientX-press.x,e.clientY-press.y)<DRAG)return;if(!press.moved){press.moved=true;dragging=true;fab.setAttribute('data-drag','true');body.setAttribute('data-dragging','');clearTimeout(idleTimer)}press.left=within(e.clientX-press.dx,innerWidth);press.top=within(e.clientY-press.dy,innerHeight);fab.style.left=press.left+'px';fab.style.top=press.top+'px'});
function endDrag(){var p=press;press=null;if(!p||!p.moved)return;dragging=false;swallow=true;setTimeout(function(){swallow=false},0);fab.setAttribute('data-drag','false');body.removeAttribute('data-dragging');spot={side:p.left+SIZE/2<innerWidth/2?'left':'right',y:Math.min(.92,Math.max(.08,(p.top+SIZE/2)/innerHeight))};store(KEY,JSON.stringify(spot));rest();wake()}
fab.addEventListener('pointerup',endDrag);fab.addEventListener('pointercancel',endDrag);
fab.addEventListener('pointerenter',function(e){if(e.pointerType==='mouse')wake()});fab.addEventListener('focus',wake);
fab.addEventListener('click',function(){if(!swallow)setDeck(!deckOpen)});

/* ---- deck & tabs -------------------------------------------------------- */
var tabsBar=document.getElementById('deck-tabs'),curTab='quick';
function setDeck(open){deckOpen=open;deck.hidden=!open;scrim.hidden=!open;fab.setAttribute('aria-expanded',open?'true':'false');if(open){wake();slideFit(tabsBar,'[aria-selected=true]');syncReplies();if(curTab==='logs')startLogs();if(curTab==='prompts')renderPrompts()}else{stopLogs();wake()}}
function setTab(id){curTab=id;Array.prototype.forEach.call(tabsBar.children,function(b){b.setAttribute('aria-selected',b.getAttribute('data-tab')===id?'true':'false')});['quick','prompts','theme','logs'].forEach(function(n){var p=document.getElementById('tab-'+n);if(p)p.hidden=n!==id});slideFit(tabsBar,'[aria-selected=true]');if(id==='logs'){startLogs();slideFit(levelBox,'[aria-checked=true]');slideFit(sourceBox,'[aria-checked=true]')}else stopLogs();if(id==='prompts')renderPrompts()}
tabsBar.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-tab]');if(b)setTab(b.getAttribute('data-tab'))});
scrim.addEventListener('click',function(){setDeck(false)});
addEventListener('keydown',function(e){if(e.key==='Escape'&&deckOpen)setDeck(false)});
window.stmBack=function(){if(!deckOpen)return false;setDeck(false);return true};

/* ---- quick actions ------------------------------------------------------ */
var working=false;
function refusal(b){var c=b&&b.error&&b.error.code;return(c&&T.refusals[c])||(c==='operation_running'?T.busy:null)||(b&&b.error&&b.error.message)||T.failed}
function setBackupBusy(on){working=on;fab.setAttribute('data-busy',on?'true':'false');var btn=document.getElementById('act-backup'),lbl=document.getElementById('act-backup-label'),lb=document.getElementById('act-backup-local');if(btn)btn.disabled=on;if(lbl)lbl.textContent=on?T.backingUp:T.backupNow;if(lb)lb.disabled=on}
function followJob(id){api('/__stm/tools/job?id='+encodeURIComponent(id)).then(function(j){if(!j.__ok){setBackupBusy(false);say(T.failed,'bad');return}if(j.state==='succeeded'){setBackupBusy(false);say(T.done);return}if(j.state==='failed'||j.state==='canceled'){setBackupBusy(false);say(j.error||T.failed,'bad');return}say(T.started+' '+Math.round(j.progress||0)+'%'+(j.step?' · '+j.step:''),'',{stay:true});setTimeout(function(){followJob(id)},1500)}).catch(function(){setTimeout(function(){followJob(id)},3000)})}
function runBackup(target){if(working)return;setBackupBusy(true);say(target==='cloud'?T.backupSendingCloud:T.backupSendingLocal,'',{stay:true});api('/__stm/tools/backup',{method:'POST',body:JSON.stringify({target:target})}).then(function(b){if(!b.__ok){setBackupBusy(false);say(refusal(b),'bad');return}if(b.unchanged){setBackupBusy(false);say(T.unchanged);return}if(b.jobId)followJob(b.jobId);else{setBackupBusy(false);say(T.done)}}).catch(function(){setBackupBusy(false);say(T.failed,'bad')})}
function runRestart(){var btn=document.getElementById('act-restart');if(btn&&btn.disabled)return;if(btn)btn.disabled=true;setDeck(false);say(T.restarting,'',{stay:true});api('/__stm/tools/restart',{method:'POST',body:'{}'}).then(function(b){if(btn)btn.disabled=false;if(!b.__ok){say((b&&b.error&&b.error.message)||T.restartFailed,'bad');return}say(T.restarted);try{frame.contentWindow.location.reload()}catch(e){frame.src='/'}}).catch(function(){if(btn)btn.disabled=false;say(T.restartFailed,'bad')})}
var swFab=document.getElementById('sw-fab'),btnHint=document.getElementById('btn-fab-hint'),popHint=document.getElementById('pop-fab-hint');
if(btnHint&&popHint){btnHint.addEventListener('click',function(){var on=popHint.hidden;popHint.hidden=!on;btnHint.setAttribute('aria-expanded',on?'true':'false')});document.addEventListener('pointerdown',function(e){if(!popHint.hidden&&e.target!==btnHint&&!btnHint.contains(e.target)&&!popHint.contains(e.target)){popHint.hidden=true;btnHint.setAttribute('aria-expanded','false')}})}
if(swFab)swFab.addEventListener('click',function(){var next=swFab.getAttribute('aria-checked')!=='true';swFab.disabled=true;swFab.setAttribute('aria-checked',next?'true':'false');api('/__stm/tools/button',{method:'PUT',body:JSON.stringify({button:next})}).then(function(b){swFab.disabled=false;if(!b.__ok){swFab.setAttribute('aria-checked',next?'false':'true');say((b&&b.error&&b.error.message)||T.failed,'bad');return}C.button=!!b.button;if(!C.button){setDeck(false);fab.hidden=true;syncLeave();say(T.fabHidden)}}).catch(function(){swFab.disabled=false;swFab.setAttribute('aria-checked',next?'false':'true');say(T.failed,'bad')})});
var rowRep=document.getElementById('row-replies'),swRep=document.getElementById('sw-replies');
function notifyApi(){try{return frame.contentWindow&&frame.contentWindow.STMNotify||null}catch(e){return null}}
function syncReplies(){var n=notifyApi();if(!n||!rowRep||!swRep){if(rowRep)rowRep.hidden=true;syncQuickCard();return}n.status().then(function(s){if(s!=='on'&&s!=='off'){rowRep.hidden=true;syncQuickCard();return}rowRep.hidden=false;swRep.setAttribute('aria-checked',s==='on'?'true':'false');syncQuickCard()},function(){rowRep.hidden=true;syncQuickCard()})}
if(swRep)swRep.addEventListener('click',function(){var n=notifyApi();if(!n)return;var on=swRep.getAttribute('aria-checked')!=='true';swRep.disabled=true;swRep.setAttribute('aria-checked',on?'true':'false');(on?n.enable():n.disable()).then(function(r){swRep.disabled=false;var ok=on?r==='on':r==='off';if(!ok){swRep.setAttribute('aria-checked',on?'false':'true');say(T.repliesFailed,'bad')}},function(){swRep.disabled=false;swRep.setAttribute('aria-checked',on?'false':'true');say(T.repliesFailed,'bad')})});

/* ---- prompts tab (via frame.contentWindow.stmPrompts) ------------------- */
var pTab=document.getElementById('tab-prompts'),pState={q:'',filter:'all',open:null,showTr:true,busy:false,pct:0,job:null,editing:null,draft:'',writeLang:'',preview:null,previewBusy:false},pBuilt=false,pNodes={};
function promptsApi(){try{return frame.contentWindow&&frame.contentWindow.stmPrompts||null}catch(e){return null}}
function renderPrompts(){if(!pTab)return;var api_=promptsApi();if(!api_||!api_.ready()){pBuilt=false;pTab.textContent='';var c=el('div','card card-pad center');c.appendChild(el('b','',T.pNotReadyTitle));c.appendChild(el('p','mu sm',T.pNotReadyNote));var rb=el('button','btn btn-small',T.pRetry);rb.type='button';rb.addEventListener('click',renderPrompts);c.appendChild(rb);pTab.appendChild(c);return}
api_.open().then(function(){if(!pBuilt)buildPromptsShell(api_);drawPrompts(api_)})}
function buildPromptsShell(api_){pBuilt=true;pTab.textContent='';
var fl=el('label','field',T.pSearch),inp=el('input');inp.type='search';inp.placeholder=T.pPlaceholder;inp.value=pState.q;inp.addEventListener('input',function(){pState.q=inp.value;drawPrompts(api_)});fl.appendChild(inp);pTab.appendChild(fl);
var tools=el('div','p-row-tools');var sel=el('select','p-lang');sel.setAttribute('aria-label',T.pLang);api_.langs().forEach(function(l){var o=el('option','',l.name);o.value=l.code;sel.appendChild(o)});sel.value=api_.lang();sel.addEventListener('change',function(){api_.setLang(sel.value);pState.preview=null;drawPrompts(api_)});
var ch=el('div','choice');var chips={};[['all',T.pAll],['on',T.pOn],['off',T.pOff]].forEach(function(pair){var b=chips[pair[0]]=el('button','',pair[1]);b.type='button';b.setAttribute('role','radio');b.addEventListener('click',function(){pState.filter=pair[0];drawPrompts(api_)});ch.appendChild(b)});
tools.appendChild(sel);tools.appendChild(ch);pTab.appendChild(tools);
var bodyBox=el('div');bodyBox.style.cssText='display:flex;flex-direction:column;gap:12px';pTab.appendChild(bodyBox);
pNodes={inp:inp,sel:sel,chips:chips,body:bodyBox}}
function drawPrompts(api_){if(!pBuilt)buildPromptsShell(api_);pNodes.sel.value=api_.lang();pNodes.sel.disabled=pState.busy;['all','on','off'].forEach(function(k){pNodes.chips[k].setAttribute('aria-checked',pState.filter===k?'true':'false')});
var out=pNodes.body;out.textContent='';var items=api_.list({query:pState.q,filter:pState.filter}),anyTr=items.some(function(x){return x.translated||x.nameTr});
var mainRow=el('div','line');var go=el('button','btn btn-full'+(pState.busy?'':' btn-go'),pState.busy?T.pStop:T.pTranslate);go.type='button';go.addEventListener('click',function(){if(pState.busy&&pState.job){pState.job.stop();return}startTranslate(api_,'both')});mainRow.appendChild(go);
if(anyTr&&!pState.busy){var tog=el('button','btn btn-small',pState.showTr?T.pShowOrig:T.pShowTr);tog.type='button';tog.addEventListener('click',function(){pState.showTr=!pState.showTr;drawPrompts(api_)});mainRow.appendChild(tog)}
out.appendChild(mainRow);
if(pState.busy){var bar=el('div','bar');bar.setAttribute('role','progressbar');bar.setAttribute('data-unknown',pState.pct<=0?'true':'false');var bi=el('i');if(pState.pct>0)bi.style.width=pState.pct+'%';bar.appendChild(bi);out.appendChild(bar);var pt=el('p','sm mu center',fill(T.pTranslating,{n:pState.pct}));out.appendChild(pt);pNodes.progBar=bar;pNodes.progFill=bi;pNodes.progText=pt}else{pNodes.progBar=null;pNodes.progFill=null;pNodes.progText=null}
if(!items.length){out.appendChild(el('p','center mu',T.pEmpty));return}
var card=el('div','card rows');
items.forEach(function(item){var wrap=el('div');var r=el('div','row line2');var w=el('span','line2-words');var title=pState.showTr&&item.nameTr?item.nameTr:item.name;var btn=el('button','row-press line2-title',title||item.id);btn.type='button';btn.addEventListener('click',function(){pState.open=pState.open===item.id?null:item.id;pState.editing=null;pState.preview=null;drawPrompts(api_)});w.appendChild(btn);if(pState.showTr&&item.nameTr&&item.nameTr!==item.name)w.appendChild(el('span','sm mu line2-note',item.name));r.appendChild(w);r.appendChild(el('span','grow'));if(!item.on)r.appendChild(el('span','mu sm',T.pDisabled));wrap.appendChild(r);
if(item.hit){var hit=el('div','p-hit');item.hit.forEach(function(part){hit.appendChild(part.hit?el('mark','',part.v):document.createTextNode(part.v))});wrap.appendChild(hit)}
if(pState.open===item.id)wrap.appendChild(buildPromptBody(api_,item.id));
card.appendChild(wrap)});
out.appendChild(card);out.appendChild(el('p','sm mu center',T.pPrivacy))}
function updatePromptProgress(){if(!pNodes.progBar)return;pNodes.progBar.setAttribute('data-unknown',pState.pct<=0?'true':'false');pNodes.progFill.style.width=pState.pct>0?pState.pct+'%':'';pNodes.progText.textContent=fill(T.pTranslating,{n:pState.pct})}
function startTranslate(api_,what,id){if(pState.busy)return;pState.busy=true;pState.pct=0;drawPrompts(api_);var j=pState.job=api_.translate(what,{id:id,onProgress:function(n){pState.pct=n;if(curTab==='prompts')updatePromptProgress()}});j.done.then(function(r){pState.busy=false;pState.job=null;if(r&&r.error)say(r.error,'bad');else pState.showTr=true;if(curTab==='prompts')drawPrompts(api_)})}
function buildPromptBody(api_,id){var info=api_.read(id),box=el('div','prompt-body');if(!info)return box;
if(!info.content){box.appendChild(el('p','well mu',T.pEmpty));return box}
if(!info.translated){box.appendChild(el('p','well mu',info.content));var tb=el('button','btn btn-small btn-go',T.pTranslateOne);tb.type='button';tb.disabled=pState.busy;tb.addEventListener('click',function(){startTranslate(api_,'one',id)});box.appendChild(tb);return box}
if(pState.editing===id){var ta=el('textarea','prompt-edit'),pvBtn=null;ta.rows=5;ta.value=pState.draft;ta.addEventListener('input',function(){pState.draft=ta.value;if(pState.preview){pState.preview=null;drawPrompts(api_);return}if(pvBtn)pvBtn.disabled=pState.previewBusy||pState.draft===info.contentTr});box.appendChild(ta);
var wr=el('div','p-row-tools');wr.appendChild(el('span','sm mu',T.pWriteIn));var ws=el('select','p-lang');api_.langs().forEach(function(l){var o=el('option','',l.name);o.value=l.code;ws.appendChild(o)});ws.value=pState.writeLang||info.targetLang;ws.addEventListener('change',function(){pState.writeLang=ws.value;pState.preview=null;drawPrompts(api_)});wr.appendChild(ws);box.appendChild(wr);
if(pState.preview){var df=el('div','prompt-diff');df.appendChild(el('small','mu',fill(T.pChanges,{n:pState.preview.steps.length,k:pState.preview.kept})));pState.preview.steps.forEach(function(s){var d=el('div');if(s.gone!==undefined){var p=el('p');p.appendChild(el('s','',s.gone));p.appendChild(document.createTextNode(' ('+T.pRemoved+')'));d.appendChild(p)}else{d.appendChild(el('p','mu',s.typed));d.appendChild(el('p','',s.text))}df.appendChild(d)});box.appendChild(df)}
var acts=el('div','line');var cancel=el('button','btn btn-small grow',T.pCancel);cancel.type='button';cancel.addEventListener('click',function(){pState.editing=null;pState.preview=null;drawPrompts(api_)});acts.appendChild(cancel);
if(!pState.preview){pvBtn=el('button','btn btn-small btn-go grow',pState.previewBusy?T.pPreviewing:T.pPreview);pvBtn.type='button';pvBtn.disabled=pState.previewBusy||pState.draft===info.contentTr;pvBtn.addEventListener('click',function(){pState.previewBusy=true;drawPrompts(api_);api_.previewEdit(id,{base:info.content,shown:info.contentTr,edited:pState.draft,targetLang:pState.writeLang||info.targetLang}).done.then(function(r){pState.previewBusy=false;if(!r||!r.ok){say((r&&r.error)||T.failed,'bad')}else pState.preview=r;drawPrompts(api_)})});acts.appendChild(pvBtn)}
else{var ap=el('button','btn btn-small btn-go grow',T.pApply);ap.type='button';ap.addEventListener('click',function(){var res=api_.applyEdit(id,{base:info.content,text:pState.preview.text});if(!res||!res.ok){say((res&&res.error)||T.pUnavailable,'bad');return}pState.editing=null;pState.preview=null;setDeck(false);say(T.pApplied,'',{undo:function(){api_.restoreEdit(id,res.previous);say(T.pUndone)}})});acts.appendChild(ap)}
box.appendChild(acts);return box}
if(pState.showTr)box.appendChild(el('p','well',info.contentTr));
box.appendChild(el('p','well mu',info.content));
if(info.editable){var ln=(api_.langs().filter(function(l){return l.code===info.lang})[0]||{name:info.lang}).name;var eb=el('button','btn btn-small',fill(T.pEdit,{lang:ln}));eb.type='button';eb.addEventListener('click',function(){pState.editing=id;pState.draft=info.contentTr;pState.writeLang=info.targetLang;pState.preview=null;drawPrompts(api_)});box.appendChild(eb)}
return box}

/* ---- logs tab ----------------------------------------------------------- */
var logBox=document.getElementById('log-box'),logEmpty=document.getElementById('log-empty'),logQuery=document.getElementById('log-query'),levelBox=document.getElementById('log-level'),sourceBox=document.getElementById('log-source'),logDot=document.getElementById('log-dot'),logLiveLbl=document.getElementById('log-live-label'),logFollowBtn=document.getElementById('log-follow'),logCopyBtn=document.getElementById('log-copy'),logAdv=document.getElementById('log-advice'),logAdvT=document.getElementById('log-advice-title'),logAdvN=document.getElementById('log-advice-note');
var logs=[],logCursor=0,logTimer=0,logFollow=true,logLevel='all',logSrc='all';
function fold(v){return String(v||'').normalize('NFD').replace(/[\u0300-\u036f]+/g,'').replace(/\u0111/g,'d').replace(/\u0110/g,'D').toLowerCase()}
function pad(n){return(n<10?'0':'')+n}
function fmtTime(iso){var d=new Date(iso);return isNaN(d.getTime())?'':pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds())}
function filteredLogs(){var q=fold(logQuery.value.trim());return logs.filter(function(l){if(logLevel==='error'&&l.level!=='error')return false;if(logSrc==='sillytavern'&&l.source!=='sillytavern')return false;if(logSrc==='stm'&&l.source==='sillytavern')return false;return!q||l.search.indexOf(q)!==-1})}
function adviceOf(list){for(var i=list.length-1;i>=0;i--){if(list[i].level!=='error')continue;var s=list[i].search;if(s.indexOf('401')!==-1||s.indexOf('api-key')!==-1||s.indexOf('unauthorized')!==-1)return[T.lAdvice401Title,T.lAdvice401Note];if(s.indexOf('429')!==-1||s.indexOf('rate_limit')!==-1)return[T.lAdvice429Title,T.lAdvice429Note];if(s.indexOf('econnrefused')!==-1||s.indexOf('etimedout')!==-1)return[T.lAdviceNetTitle,T.lAdviceNetNote]}return null}
function renderLogs(){var list=filteredLogs(),adv=adviceOf(list);logCopyBtn.disabled=list.length===0;if(adv){logAdvT.textContent=adv[0];logAdvN.textContent=adv[1];logAdv.hidden=false}else logAdv.hidden=true;
logBox.textContent='';if(!list.length){logEmpty.textContent=logs.length?T.lNoMatch:T.lEmpty;logBox.appendChild(logEmpty);return}
var frag=document.createDocumentFragment();list.forEach(function(l){var row=el('div','log-line');row.setAttribute('data-level',l.level);row.appendChild(el('span','log-time nums',l.hms));
var src=el('span','log-src');src.title=l.source==='sillytavern'?'SillyTavern':'STM';
if(l.source==='sillytavern'&&C.hasStLogo){var i1=el('img','st-img');i1.src='/__stm/logo.png';i1.alt='';src.appendChild(i1)}
else if(l.source!=='sillytavern'&&C.hasStmMark){var i2=el('img');i2.src='/__stm/mark.png';i2.alt='';src.appendChild(i2)}
else src.appendChild(el('span','log-src-tag',l.source==='sillytavern'?'ST':'STM'));
row.appendChild(src);row.appendChild(el('span','log-msg',l.text));frag.appendChild(row)});logBox.appendChild(frag);if(logFollow)logBox.scrollTop=logBox.scrollHeight}
function pullLogs(){return api('/__stm/tools/logs?after='+logCursor).then(function(b){if(!b.__ok)return;var add=b.lines||[];if(add.length){add.forEach(function(l){logs.push({id:l.id,hms:fmtTime(l.time),source:l.source,level:l.level,text:l.text,search:fold(l.source+' '+l.text+' '+(l.english||''))})});if(logs.length>600)logs=logs.slice(-600);renderLogs()}if(typeof b.next==='number')logCursor=b.next})}
function tickLogs(){clearTimeout(logTimer);if(!deckOpen||curTab!=='logs'||!logFollow||document.hidden)return;pullLogs().then(function(){logTimer=setTimeout(tickLogs,3000)},function(){logTimer=setTimeout(tickLogs,6000)})}
function startLogs(){if(!C.hasTools)return;pullLogs().then(function(){if(logFollow)tickLogs()})}
function stopLogs(){clearTimeout(logTimer)}
logQuery.addEventListener('input',renderLogs);
levelBox.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-level]');if(!b)return;logLevel=b.getAttribute('data-level');Array.prototype.forEach.call(levelBox.children,function(c){c.setAttribute('aria-checked',c===b?'true':'false')});slideFit(levelBox,'[aria-checked=true]');renderLogs()});
sourceBox.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-src]');if(!b)return;logSrc=b.getAttribute('data-src');Array.prototype.forEach.call(sourceBox.children,function(c){c.setAttribute('aria-checked',c===b?'true':'false')});slideFit(sourceBox,'[aria-checked=true]');renderLogs()});
document.addEventListener('visibilitychange',function(){if(!document.hidden&&deckOpen&&curTab==='logs'&&logFollow)tickLogs()});
frame.addEventListener('load',function(){if(deckOpen&&curTab==='prompts')renderPrompts();if(deckOpen)syncReplies()});

/* ---- action dispatch ---------------------------------------------------- */
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-act]');if(!b)return;var a=b.getAttribute('data-act');if(a==='leave')return;e.preventDefault();
if(a==='close-deck'){setDeck(false);return}
if(a==='backup'){runBackup(C.store?'cloud':'local');return}
if(a==='backup-local'){runBackup('local');return}
if(a==='reload'){setDeck(false);try{frame.contentWindow.location.reload()}catch(err){frame.src='/'}return}
if(a==='fullscreen'){var p=document.fullscreenElement?document.exitFullscreen():(document.documentElement.requestFullscreen&&document.documentElement.requestFullscreen());if(p&&p.catch)p.catch(function(){say(T.fullscreenDenied,'bad')});else if(!p)say(T.fullscreenDenied,'bad');return}
if(a==='restart'){runRestart();return}
if(a==='plain'){location.href='/';return}
if(a==='signout'){if(confirm(T.signOutConfirm))location.href='/__stm/logout';return}
if(a==='log-follow'){logFollow=!logFollow;logDot.setAttribute('data-on',logFollow?'true':'false');logLiveLbl.textContent=logFollow?T.lFollowing:T.lPaused;logFollowBtn.textContent=logFollow?T.lPause:T.lFollow;if(logFollow)tickLogs();else stopLogs();return}
if(a==='log-copy'){var list=filteredLogs();var txt=list.map(function(l){return(l.hms?l.hms+' ':'')+'['+(l.source==='sillytavern'?'SillyTavern':'STM')+'] '+l.text}).join('\n');copyText(txt).then(function(ok){say(ok?fill(T.lCopied,{n:list.length}):T.lCopyFailed,ok?'':'bad')});return}
});
})();`;
