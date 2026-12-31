/**
 * STM update row inside Settings: checks `/api/v1/manager-update` on demand
 * and installs directly via `updateApp` when running inside the Android or
 * Windows app.
 */
import { useEffect, useRef, useState } from 'react';
import { formatBytes, type ManagerRelease, type ManagerUpdateStatus } from '../../../../packages/contracts/src/index.js';
import { appFeatures, updateApp, type AppUpdateEvent } from '../app-bridge.js';
import { Bar, Button, useTalk } from './kit.js';
import { Refusal, useManager, useResource } from './manager.js';
import { Line } from './parts.js';

export function StmUpdateRow() {
  const { t, call, refresh } = useManager();
  const { say } = useTalk();
  const resourceUpdate = useResource('update');
  const [checked, setChecked] = useState<ManagerUpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [canAppUpdate, setCanAppUpdate] = useState(false);
  const [updateEvent, setUpdateEvent] = useState<AppUpdateEvent | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    void appFeatures().then((features) => { if (live) setCanAppUpdate(features.appUpdate === true); });
    return () => {
      live = false;
      abortRef.current?.abort();
    };
  }, []);

  const current = checked ?? resourceUpdate;
  const version = current?.version ?? __STM_VERSION__;
  const release = current?.update ?? null;
  const downloading = updateEvent !== null && updateEvent.state !== 'failed' && updateEvent.state !== 'canceled';

  const checkNow = () => {
    if (checking) return;
    setChecking(true);
    void call<ManagerUpdateStatus>('GET', '/api/v1/manager-update')
      .then((result) => {
        setChecked(result);
        refresh('update');
        if (result.update) {
          say(t('settingsview.stmUpdateAvailable', { version: result.update.version }));
        } else {
          say(t('settingsview.stmUpToDate', { version: result.version }));
        }
      })
      .catch((error: unknown) => {
        say(error instanceof Refusal ? error.message : t('kit.failed'));
      })
      .finally(() => setChecking(false));
  };

  const startUpdate = (target: ManagerRelease) => {
    if (!canAppUpdate) {
      window.open(target.url, '_blank', 'noopener,noreferrer');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setUpdateEvent({ state: 'progress', received: 0, total: -1 });
    void updateApp(target.version, setUpdateEvent, controller.signal)
      .then((ended) => {
        if (abortRef.current === controller) abortRef.current = null;
        if (ended?.state === 'failed') {
          setUpdateEvent(null);
          say(t('homeview.stmUpdateFailed'));
          return;
        }
        setUpdateEvent(ended?.state === 'canceled' ? null : ended);
      })
      .catch((error: unknown) => {
        setUpdateEvent(null);
        say(error instanceof Refusal ? error.message : t('homeview.stmUpdateFailed'));
      });
  };

  if (downloading && updateEvent && release) {
    const known = updateEvent.state === 'progress' && updateEvent.total > 0;
    const percent = known ? Math.min(100, Math.round((updateEvent.received / updateEvent.total) * 100)) : null;
    const statusText = updateEvent.state === 'permission'
      ? t('homeview.stmUpdatePermission')
      : updateEvent.state === 'installing'
        ? t('homeview.stmUpdateInstalling')
        : known
          ? t('homeview.stmUpdateDownloading', { done: formatBytes(updateEvent.received), total: formatBytes(updateEvent.total) })
          : t('homeview.stmUpdateStarting');
    return <div>
      <Line
        icon="stm"
        title={t('settingsview.stmUpdate')}
        value={<span className="tag tag-go">{release.version}</span>}
        {...(updateEvent.state === 'progress' ? {
          end: <Button size="small" onClick={() => abortRef.current?.abort()}>{t('homeview.cancel')}</Button>,
        } : {})}
      />
      <div className="set-sub" role="status">
        <Bar percent={percent} />
        <p className="sm mu">{statusText}</p>
      </div>
    </div>;
  }

  if (release) {
    return <Line
      icon="stm"
      title={t('settingsview.stmUpdate')}
      note={version}
      value={<span className="tag tag-go">{release.version}</span>}
      end={<Button size="small" tone="go" onClick={() => startUpdate(release)}>{t('settingsview.stmUpdateNow')}</Button>}
    />;
  }

  return <Line
    icon="stm"
    title={t('settingsview.stmUpdate')}
    value={checking ? t('settingsview.stmChecking') : version}
    end={<Button size="small" disabled={checking} onClick={checkNow}>{t('settingsview.stmCheck')}</Button>}
  />;
}
