/** The bell on the home screen: what happened while nobody was looking. */
import { useEffect } from 'react';
import { Bell, CloudOff, Database, HardDrive, Megaphone, TriangleAlert } from 'lucide-react';
import type { ManagerNotification, MessageParams, NotificationSummary, R2ConnectionMode } from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime } from '../backup-health.js';
import type { MessageKey, Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { Button, Sheet } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { Line, storeMark, type Mark } from './parts.js';
import type { Place } from './shell.js';

/** Parameters that are codes rather than words; the manager turns them the same way for a push. */
const WORD_PARAMS: Readonly<Record<string, string>> = { job: 'notify.jobs', what: 'notify.quota' };

export function notificationText(t: Translate, locale: LocaleCode, item: ManagerNotification): { readonly title: string; readonly body: string } {
  if (item.broadcast) return { title: item.broadcast.title[locale] || item.broadcast.title.en, body: item.broadcast.body[locale] || item.broadcast.body.en };
  const params: MessageParams | undefined = item.params ? Object.fromEntries(Object.entries(item.params).map(([key, value]) => {
    const group = WORD_PARAMS[key];
    if (!group) return [key, value];
    const word = t(`${group}.${String(value)}` as MessageKey);
    return [key, word.startsWith('notify.') ? String(value) : word];
  })) : undefined;
  return { title: t(`notify.${item.kind}.title` as MessageKey, params), body: t(`notify.${item.kind}.body` as MessageKey, params) };
}

/** Whose news it is, and where pressing it leads. */
export function notificationMark(item: Pick<ManagerNotification, 'kind' | 'level'>, store: R2ConnectionMode | null): { readonly icon: Mark; readonly to: Place | 'version' | null } {
  switch (item.kind) {
    case 'sillytavernUpdate': return { icon: 'sillytavern', to: 'version' };
    case 'sillytavernCrashed':
    case 'sillytavernOutOfMemory':
    case 'installFailed': return { icon: 'sillytavern', to: 'logs' };
    case 'installFinished': return { icon: 'sillytavern', to: null };
    case 'managerUpdate': return { icon: 'stm', to: 'settings' };
    case 'backupNowhere': return { icon: CloudOff, to: 'data' };
    case 'backupFailed':
    case 'backupRecovered':
    case 'backupIncomplete':
    case 'cloudSignedOut':
    case 'cloudQuota':
    case 'cloudBackupDone':
    case 'cloudRestoreDone': return { icon: store ? storeMark(store) : Database, to: 'data' };
    case 'backupDone':
    case 'restoreDone': return { icon: Database, to: 'data' };
    case 'tunnelDown': return { icon: 'cloudflare', to: 'access' };
    case 'diskLow': return { icon: HardDrive, to: 'machine' };
    case 'broadcast': return { icon: Megaphone, to: null };
    case 'operationFailed': return { icon: TriangleAlert, to: 'logs' };
  }
}

export function BellButton({ summary, onPress }: { summary: NotificationSummary | null; onPress: () => void }) {
  const { t, refresh } = useManager();
  const unread = (summary?.unread ?? 0) > 0;
  const latest = summary?.latestId ?? null;
  // The clock says only that there is something new; the list is read then.
  useEffect(() => { refresh('notifications'); }, [latest, refresh]);
  return <button type="button" className="btn-icon bell" aria-label={unread ? t('homeview.noticesNew') : t('notify.title')} onClick={onPress}>
    <Bell size={22} aria-hidden="true" />{unread ? <i /> : null}
  </button>;
}

export function NoticesSheet({ onClose, go, onVersion }: { onClose: () => void; go: (place: Place) => void; onVersion: () => void }) {
  const { t, preferences, call, refresh } = useManager();
  const list = useResource('notifications');
  const store = useResource('r2')?.config.mode ?? null;
  const [busy, act] = useAct();
  const items = list?.items ?? [];
  const unread = items.some((item) => item.readAt === null);
  // Told once they have been seen, so the "new" marks stay for this look at them.
  const close = (): void => {
    if (unread) void call('POST', '/api/v1/notifications/read').then(() => refresh('notifications')).catch(() => undefined);
    onClose();
  };
  return <Sheet t={t} title={t('notify.title')} onClose={close}>
    {list === null ? null : items.length === 0 ? <p className="center mu">{t('notify.empty')}</p> : <div className="card rows">{items.map((item) => {
      const { title, body } = notificationText(t, preferences.locale, item);
      const { icon, to } = notificationMark(item, store);
      const url = item.broadcast?.url ?? null;
      // Good news is its title; what went wrong needs its reason.
      const reason = (item.level === 'warning' || item.level === 'error' || item.kind === 'broadcast') && body ? body : null;
      const press = url ? () => { window.open(url, '_blank', 'noopener,noreferrer'); } : to === null ? null : () => { close(); if (to === 'version') onVersion(); else go(to); };
      return <Line
        key={item.id}
        icon={icon}
        {...(typeof icon !== 'string' && (item.level === 'warning' || item.level === 'error') ? { tint: item.level === 'error' ? 'red' as const : 'amber' as const } : {})}
        title={title}
        note={<>{reason ? <>{reason}<br /></> : null}{formatRelativeTime(item.createdAt, preferences.locale)}</>}
        {...(item.readAt === null ? { value: <span className="tag tag-go">{t('homeview.new')}</span> } : {})}
        {...(press ? { onPress: press } : {})}
      />;
    })}</div>}
    {items.length > 0 ? <Button tone="text" full disabled={busy} onClick={() => act(async () => { await call('DELETE', '/api/v1/notifications'); refresh('notifications'); })}>{t('notify.clear')}</Button> : null}
  </Sheet>;
}
