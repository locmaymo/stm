/**
 * Everything the mock-up pretends is true, in one place.
 *
 * Screens read it with `useWorld()` and change it with `set` or the actions.
 * Nothing here talks to a manager.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

export type RunState = 'missing' | 'installing' | 'stopped' | 'starting' | 'running' | 'stopping';
export type Tab = 'home' | 'data' | 'extras' | 'settings';
/** Pages opened over a tab; `null` is the tab itself. */
export type PageId = 'logs' | 'stats' | 'connect' | 'tune' | 'advanced' | 'machine' | null;
export type StoreKind = 'drive' | 'r2' | 's3';
export type ExtraId = 'prompts' | 'replies' | 'bubbles' | 'stats' | 'button';

export interface Copy {
  readonly id: string;
  /** How long ago, in minutes. */
  readonly ago: number;
  readonly name?: string;
  readonly chats: number;
  readonly characters: number;
  readonly sizeMb: number;
  readonly here: boolean;
  readonly cloud: boolean;
  /** Kept on purpose, never tidied away. */
  readonly kept?: boolean;
  readonly why: 'auto' | 'hand' | 'before' | 'file';
}

export interface NoticeItem { readonly id: string; readonly ago: number; readonly title: string; readonly text: string; readonly read: boolean; readonly tone: 'ok' | 'bad' | 'go' }

export interface World {
  readonly run: RunState;
  readonly version: string;
  readonly newest: string;
  /** 0-100 while a version is being installed or prepared. */
  readonly progress: number | null;
  readonly store: StoreKind | null;
  readonly account: string;
  readonly usedGb: number;
  readonly limitGb: number;
  readonly autoBackup: boolean;
  readonly backingUp: boolean;
  readonly copies: readonly Copy[];
  /** Where the data in use was just brought in from; the earlier data can be put back while this is set. */
  readonly undo: string | null;
  readonly wifi: boolean;
  readonly tailscale: boolean;
  readonly publicLink: boolean;
  readonly pin: boolean;
  readonly extras: Readonly<Record<ExtraId, boolean>>;
  readonly notices: readonly NoticeItem[];
  readonly dark: boolean;
}

const FIRST: World = {
  run: 'running', version: '1.20.1', newest: '1.20.2', progress: null,
  store: 'drive', account: 'ban@example.com', usedGb: 1.2, limitGb: 15, autoBackup: true, backingUp: false,
  copies: [
    { id: 'c1', ago: 4, chats: 128, characters: 24, sizeMb: 412, here: true, cloud: true, why: 'auto' },
    { id: 'c2', ago: 34, chats: 128, characters: 24, sizeMb: 411, here: false, cloud: true, why: 'auto' },
    { id: 'c3', ago: 190, name: 'Trước khi đổi preset', chats: 127, characters: 24, sizeMb: 410, here: true, cloud: true, kept: true, why: 'hand' },
    { id: 'c4', ago: 1500, chats: 126, characters: 23, sizeMb: 405, here: true, cloud: true, why: 'auto' },
    { id: 'c5', ago: 1700, chats: 124, characters: 23, sizeMb: 402, here: true, cloud: false, why: 'before' },
    { id: 'c6', ago: 4400, name: 'may-cu.zip', chats: 96, characters: 19, sizeMb: 356, here: true, cloud: false, why: 'file' },
    { id: 'c7', ago: 7300, chats: 118, characters: 22, sizeMb: 388, here: false, cloud: true, why: 'auto' },
    { id: 'c8', ago: 14500, chats: 102, characters: 20, sizeMb: 361, here: false, cloud: true, why: 'auto' },
  ],
  undo: null, wifi: true, tailscale: false, publicLink: false, pin: true,
  extras: { prompts: true, replies: true, bubbles: false, stats: true, button: true },
  notices: [
    { id: 'n1', ago: 3, title: 'Seraphina đã trả lời', text: 'Ah, bạn tỉnh rồi. Mình lo quá...', read: false, tone: 'go' },
    { id: 'n2', ago: 60, title: 'Có SillyTavern 1.20.2', text: '', read: false, tone: 'go' },
    { id: 'n3', ago: 1500, title: 'Đã sao lưu xong', text: '126 chat lên Google Drive.', read: true, tone: 'ok' },
    { id: 'n4', ago: 4300, title: 'Mất kết nối Google Drive', text: 'Đã tự nối lại sau 2 phút.', read: true, tone: 'bad' },
  ],
  dark: false,
};

export interface Actions {
  readonly set: (change: Partial<World>) => void;
  readonly start: () => void;
  readonly stop: () => void;
  readonly install: (version: string) => void;
  readonly backup: () => void;
  /** Use a copy or a file; the earlier data can be brought back with `undo`. */
  readonly bring: (label: string) => void;
  readonly setExtra: (id: ExtraId, on: boolean) => void;
  readonly go: (tab: Tab, page?: PageId) => void;
  readonly openTavern: () => void;
  readonly closeTavern: () => void;
  readonly welcome: () => void;
}

export interface Place { readonly tab: Tab; readonly page: PageId; readonly tavern: boolean; readonly welcome: boolean }

const Context = createContext<(World & Actions & { readonly place: Place }) | null>(null);

export function useWorld(): World & Actions & { readonly place: Place } {
  const world = useContext(Context);
  if (!world) throw new Error('useWorld outside of WorldHost');
  return world;
}

export function WorldHost({ children }: { children: ReactNode }) {
  const [world, setWorld] = useState<World>(FIRST);
  const [place, setPlace] = useState<Place>({ tab: 'home', page: null, tavern: false, welcome: false });
  const timers = useRef<number[]>([]);
  const set = useCallback((change: Partial<World>) => setWorld((now) => ({ ...now, ...change })), []);
  const later = useCallback((ms: number, run: () => void) => { timers.current.push(window.setTimeout(run, ms)); }, []);
  const actions = useMemo<Actions>(() => {
    const steps = (from: number, done: () => void): void => {
      set({ progress: from });
      if (from >= 100) { done(); return; }
      later(260, () => steps(Math.min(100, from + 7), done));
    };
    const backup = (): void => {
      set({ backingUp: true });
      later(1800, () => setWorld((now) => ({
        ...now, backingUp: false,
        copies: [{ id: `c${Date.now()}`, ago: 0, chats: 128, characters: 24, sizeMb: 412, here: true, cloud: now.store !== null, why: 'hand' }, ...now.copies],
      })));
    };
    return {
      set, backup,
      start: () => { set({ run: 'starting' }); later(1600, () => set({ run: 'running' })); },
      stop: () => { set({ run: 'stopping' }); later(500, () => set({ run: 'stopped' })); },
      install: (version) => setWorld((now) => {
        const fresh = now.run === 'missing';
        window.setTimeout(() => steps(4, () => {
          set({ progress: null, version, run: 'starting' });
          later(1200, () => set({ run: 'running' }));
        }), 0);
        return { ...now, progress: 0, run: fresh ? 'installing' : now.run };
      }),
      bring: (label) => {
        set({ run: 'starting', undo: label });
        later(1500, () => set({ run: 'running' }));
      },
      setExtra: (id, on) => setWorld((now) => ({ ...now, extras: { ...now.extras, [id]: on } })),
      go: (tab, page = null) => { setPlace({ tab, page, tavern: false, welcome: false }); window.scrollTo({ top: 0 }); },
      openTavern: () => setPlace((now) => ({ ...now, tavern: true })),
      closeTavern: () => setPlace((now) => ({ ...now, tavern: false })),
      welcome: () => { set({ run: 'missing', progress: null, store: null, copies: [], undo: null }); setPlace({ tab: 'home', page: null, tavern: false, welcome: true }); },
    };
  }, [later, set]);
  const value = useMemo(() => ({ ...world, ...actions, place }), [world, actions, place]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const TAB_NAMES: Readonly<Record<Tab, string>> = { home: 'Trang chủ', data: 'Dữ liệu', extras: 'Tiện ích', settings: 'Cài đặt' };

export const STORES: Readonly<Record<StoreKind, { readonly name: string; readonly free: string }>> = {
  drive: { name: 'Google Drive', free: 'Miễn phí 15 GB' },
  r2: { name: 'Cloudflare R2', free: 'Miễn phí 10 GB' },
  s3: { name: 'Kho S3 khác', free: 'Nhập khoá truy cập' },
};

export function agoText(minutes: number): string {
  if (minutes < 1) return 'vừa xong';
  if (minutes < 60) return `${minutes} phút trước`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} giờ trước`;
  return `${Math.round(minutes / 1440)} ngày trước`;
}

/** The day a copy belongs under, and its hour. */
export function dayOf(ago: number): { readonly day: string; readonly time: string } {
  const at = new Date(Date.now() - ago * 60_000);
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const days = Math.ceil((midnight.getTime() - at.getTime()) / 86_400_000);
  const time = at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  return { day: days <= 0 ? 'Hôm nay' : days === 1 ? 'Hôm qua' : `${at.getDate()} tháng ${at.getMonth() + 1}`, time };
}
