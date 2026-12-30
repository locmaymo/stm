import { useEffect, useMemo, useRef, useState } from 'react';
import type { BackupManifest, DataSummary, DevicesStatus, R2Config, R2SnapshotSummary } from '../../../../packages/contracts/src/index.js';
import type { MissingFilesView } from '../backup-health.js';
import { POLL_TRANSFER_MS } from '../polling.js';
import { usePoll } from '../use-poll.js';
import { useConnect } from './connect.js';
import {
  SAVED_PAGE_SIZE,
  backupCompleteText,
  cloudPlaceName,
  formatKeptTime,
  formatSize,
  isCloudLinked,
  mergeSavedPoints,
  newestCreatedBackup,
  selectCloudStatus,
  transferPercent,
} from './data-logic.js';
import { ProfileSheet } from './data-profiles.js';
import { DestinationSheet, MissingFilesSheet, StorageSheet } from './data-sheets.js';
import { Bar, Button, Page, Switch, useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { useRestore } from './restore.js';

export function DataScreen() {
  const { t, fail, preferences, status, archives, call, refresh, follow } = useManager();
  const { connect, waiting } = useConnect();
  const { open: openRestore, pickZip } = useRestore();
  const { say } = useTalk();

  const r2Data = useResource('r2');
  const summaryData = useResource('summary');
  const healthData = useResource('health');
  const snapshotsData = useResource('snapshots');
  const keptData = useResource('kept');
  const profilesData = useResource('profiles');
  // A ZIP is made on this machine's disk, which saver mode is there to spare.
  const saving = useResource('saver')?.saver.enabled === true;

  const [checkedDevices, setCheckedDevices] = useState<DevicesStatus | null>(null);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  const [missingOpen, setMissingOpen] = useState<MissingFilesView | null>(null);
  const [shownCount, setShownCount] = useState(SAVED_PAGE_SIZE);
  const [syncProgress, setSyncProgress] = useState<number | null>(null);

  const [autoBusy, runAuto] = useAct();
  const [syncBusy, runSync] = useAct();
  const [zipBusy, runZip] = useAct();
  const [undoBusy, runUndo] = useAct();

  // Check other devices once when opening the Data screen.
  useEffect(() => {
    let cancelled = false;
    void call<{ devices?: DevicesStatus | null }>('GET', '/api/v1/devices?check=1')
      .then((payload) => {
        if (cancelled) return;
        setCheckedDevices(payload.devices ?? null);
        if ((payload.devices?.others.length ?? 0) > 0) refresh('snapshots');
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [call, refresh]);

  const devices = useMemo<DevicesStatus | null>(() => {
    const live = status?.devices ?? null;
    if (!checkedDevices) return live;
    if (!live) return checkedDevices;
    const liveAt = live.checkedAt ? Date.parse(live.checkedAt) : 0;
    const checkedAt = checkedDevices.checkedAt ? Date.parse(checkedDevices.checkedAt) : 0;
    return liveAt > checkedAt ? live : checkedDevices;
  }, [checkedDevices, status?.devices]);

  const config = r2Data?.config ?? null;
  const linked = config ? isCloudLinked(config) : null;
  const activeUpload = Boolean(config?.transfer) || syncBusy || status?.operation?.kind === 'r2Upload';

  // Poll `/api/v1/r2` every 3s while changes are being sent so the bar stays live.
  usePoll(() => { refresh('r2'); }, { intervalMs: POLL_TRANSFER_MS, enabled: activeUpload });

  // Refresh the saved list and health once a background transfer finishes.
  const sawTransfer = useRef(false);
  useEffect(() => {
    const inFlight = Boolean(config?.transfer);
    if (sawTransfer.current && !inFlight) refresh('snapshots', 'health', 'summary');
    sawTransfer.current = inFlight;
  }, [config?.transfer, refresh]);

  const profiles = profilesData?.profiles ?? [];
  const activeProfile = profiles.find((profile) => profile.id === profilesData?.activeProfileId) ?? profiles[0] ?? null;
  const ownProfileIds = useMemo(() => profiles.map((profile) => profile.id), [profiles]);
  const snapshots = snapshotsData?.snapshots ?? [];
  const summary = summaryData?.summary ?? null;
  const kept = keptData?.kept ?? null;
  const locale = preferences.locale;

  const points = useMemo(() => mergeSavedPoints({
    snapshots,
    archives,
    devices,
    ownProfileIds,
    place: config ? cloudPlaceName(config, t) : '',
    locale,
    t,
  }), [archives, config, devices, locale, ownProfileIds, snapshots, t]);

  const cloudStatus = config
    ? selectCloudStatus(config, healthData, snapshots, archives, { t, fail, locale })
    : null;
  const destinationName = config ? cloudPlaceName(config, t) : '';
  const expired = cloudStatus?.kind === 'expired';
  const progress = transferPercent(
    config?.transfer ?? null,
    syncProgress ?? (status?.operation?.kind === 'r2Upload' ? status.operation.progress : null),
  );

  const toggleAuto = (next: boolean) => {
    runAuto(async () => {
      await call('PUT', '/api/v1/r2', { enabled: next });
      refresh('r2', 'health');
    });
  };

  const backupNow = () => {
    const beforeUploadAt = config?.lastUploadAt ?? null;
    runSync(async () => {
      setSyncProgress(null);
      try {
        const started = await call<{ jobId?: string; unchanged?: boolean }>('POST', '/api/v1/r2/sync');
        if (started.unchanged) {
          say(t('dataview.nothingNew'));
          return;
        }
        if (started.jobId) {
          const done = await follow(started.jobId, (job) => setSyncProgress(job.progress));
          if (done.state === 'canceled') return;
        }
        const [nextR2, nextSummary, nextSnaps] = await Promise.all([
          call<{ config: R2Config }>('GET', '/api/v1/r2').catch(() => null),
          call<{ summary: DataSummary }>('GET', '/api/v1/data/summary').catch(() => null),
          call<{ snapshots: R2SnapshotSummary[] }>('GET', '/api/v1/r2/snapshots').catch(() => null),
        ]);
        refresh('r2', 'health', 'snapshots', 'summary');
        say(backupCompleteText({
          beforeUploadAt,
          afterUploadAt: nextR2?.config.lastUploadAt ?? null,
          summary: nextSummary?.summary ?? summary,
          snapshots: nextSnaps?.snapshots ?? snapshots,
          locale,
          t,
        }));
      } finally {
        setSyncProgress(null);
      }
    });
  };

  const downloadZip = () => {
    runZip(async () => {
      const started = await call<{ jobId?: string; unchanged?: boolean; backup?: BackupManifest }>(
        'POST',
        '/api/v1/backups',
        { kind: 'scheduled' },
      );
      if (started.unchanged && started.backup) {
        window.location.assign(`/api/v1/backups/${encodeURIComponent(started.backup.id)}/download`);
        return;
      }
      if (!started.jobId) return;
      say(t('dataview.creatingZip'));
      const finished = await follow(started.jobId);
      if (finished.state === 'canceled') return;
      let backupId = finished.resultBackupId ?? null;
      if (!backupId) {
        const listed = await call<{ backups: BackupManifest[] }>('GET', '/api/v1/backups');
        backupId = newestCreatedBackup(listed.backups)?.id ?? null;
      }
      if (backupId) {
        window.location.assign(`/api/v1/backups/${encodeURIComponent(backupId)}/download`);
      }
    });
  };

  const undoKept = () => {
    runUndo(async () => {
      const started = await call<{ jobId?: string }>('POST', '/api/v1/backups/kept/restore');
      if (started.jobId) {
        const finished = await follow(started.jobId);
        if (finished.state === 'canceled') return;
      }
      refresh('kept', 'summary', 'health', 'profiles');
      say(t('dataview.undone'));
    });
  };

  const nf = useMemo(() => new Intl.NumberFormat(locale === 'vi' ? 'vi-VN' : 'en-GB'), [locale]);
  const visiblePoints = points.slice(0, shownCount);
  const showSavedSection = Boolean(kept) || points.length > 0;
  const profileEnd = activeProfile ? (
    <Button size="small" onClick={() => setProfilesOpen(true)}>
      {t('dataview.profileButton', { name: activeProfile.name })}
    </Button>
  ) : null;

  return <Page t={t} title={t('shell.data')} end={profileEnd}>
    <div className="two">
      <div className="stack">
        {config !== null && linked === true ? <section className="card card-pad">
          <div className="line">
            <button type="button" className="grow" onClick={() => setStorageOpen(true)}>
              <b>{destinationName}</b><br />
              <span className="sm mu">{t('dataview.autoBackup')}</span>
            </button>
            <Switch
              label={t('dataview.autoBackupLabel', { place: destinationName })}
              on={config.enabled && !expired}
              disabled={autoBusy || expired}
              onChange={toggleAuto}
            />
          </div>

          <div className="thirds nums">
            <p style={{ minWidth: 0 }}>
              <b style={{ fontSize: 'clamp(18px, 5vw, 24px)' }}>{summary ? nf.format(summary.chats) : '\u00a0'}</b><br />
              <span className="sm mu">{t('dataview.chats')}</span>
            </p>
            <p style={{ minWidth: 0 }}>
              <b style={{ fontSize: 'clamp(18px, 5vw, 24px)' }}>{summary ? nf.format(summary.characters) : '\u00a0'}</b><br />
              <span className="sm mu">{t('dataview.characters')}</span>
            </p>
            <p style={{ minWidth: 0 }}>
              <b style={{ fontSize: 'clamp(18px, 5vw, 24px)' }}>{summary ? formatSize(summary.sizeBytes, locale) : '\u00a0'}</b><br />
              <span className="sm mu">{t('dataview.totalSize')}</span>
            </p>
          </div>

          {activeUpload ? <div className="stack-s">
            <Bar percent={progress} />
            <p className="sm mu">{t('dataview.sendingChanges')}</p>
          </div> : cloudStatus ? (
            cloudStatus.kind === 'incomplete'
              ? <button type="button" className="tone-bad" style={{ fontWeight: 600 }} onClick={() => setMissingOpen(cloudStatus.missing)}>
                {cloudStatus.text}
              </button>
              : <p
                className={
                  cloudStatus.kind === 'saved' ? 'tone-ok'
                    : cloudStatus.kind === 'expired' || cloudStatus.kind === 'failing' ? 'tone-bad'
                    : 'mu'
                }
                style={{ fontWeight: 600 }}
              >
                {cloudStatus.text}
              </p>
          ) : null}

          {expired && cloudStatus?.kind === 'expired' && cloudStatus.provider ? (
            <Button
              tone="go"
              full
              disabled={waiting !== null}
              onClick={() => connect(cloudStatus.provider!, 'backup')}
            >
              {t('dataview.reconnect', { place: destinationName })}
            </Button>
          ) : !activeUpload ? (
            <Button full disabled={syncBusy || !config.configured} onClick={backupNow}>
              {t('dataview.backup')}
            </Button>
          ) : null}
        </section> : null}

        {config !== null && linked === false ? <section className="card card-pad">
          <h1 className="h-small">{t('dataview.noCopiesTitle')}</h1>
          <p className="mu">{t('dataview.noCopiesBody')}</p>
          {config.google !== null ? <>
            <Button tone="go" full disabled={waiting !== null} onClick={() => connect('google', 'backup')}>
              {t('dataview.connectDrive')}
            </Button>
            <Button tone="text" full disabled={waiting !== null} onClick={() => setOtherOpen(true)}>
              {t('dataview.otherPlaces')}
            </Button>
          </> : config.cloudflare !== null ? <>
            <Button tone="go" full disabled={waiting !== null} onClick={() => connect('cloudflare', 'backup')}>
              {t('dataview.connectCloudflare')}
            </Button>
            <Button tone="text" full disabled={waiting !== null} onClick={() => setOtherOpen(true)}>
              {t('dataview.otherPlaces')}
            </Button>
          </> : <Button tone="go" full onClick={() => setOtherOpen(true)}>
            {t('dataview.otherPlaces')}
          </Button>}
        </section> : null}

        <div className="half">
          <Button onClick={pickZip}>{t('dataview.importZip')}</Button>
          {saving ? null : <Button disabled={zipBusy} onClick={downloadZip}>{t('dataview.downloadZip')}</Button>}
        </div>
      </div>

      {showSavedSection ? <section className="stack-s">
        <h2>{t('dataview.savedCopies')}</h2>
        {kept || visiblePoints.length > 0 ? <div className="card rows">
          {kept ? <div className="row row-tall">
            <span className="grow">
              <b>{t(kept.undone ? 'dataview.keptAfterUndo' : 'dataview.keptBefore', {
                when: formatKeptTime(kept.keptAt, locale, t),
              })}</b>
            </span>
            <Button size="small" disabled={undoBusy} onClick={undoKept}>
              {kept.undone ? t('dataview.useAgain') : t('kit.undo')}
            </Button>
          </div> : null}
          {visiblePoints.map((point) => (
            <button key={point.key} type="button" className="row row-tall" onClick={() => openRestore(point.source)}>
              <span className="grow">
                <b>{point.when}</b><br />
                <span className="sm mu">{point.meta}</span>
              </span>
              {point.state
                ? <span className={`sm tone-${point.stateTone}`} style={{ fontWeight: 600 }}>{point.state}</span>
                : null}
            </button>
          ))}
        </div> : null}
        {points.length > shownCount ? (
          <Button full onClick={() => setShownCount((count) => count + SAVED_PAGE_SIZE)}>
            {t('dataview.showMore')}
          </Button>
        ) : null}
      </section> : null}
    </div>

    {profilesOpen ? (
      <ProfileSheet
        profiles={profiles}
        activeProfileId={profilesData?.activeProfileId ?? null}
        onClose={() => setProfilesOpen(false)}
      />
    ) : null}
    {storageOpen && config ? (
      <StorageSheet config={config} devices={devices} onClose={() => setStorageOpen(false)} />
    ) : null}
    {otherOpen && config ? (
      <DestinationSheet config={config} onConnect={(provider) => connect(provider, 'backup')} onClose={() => setOtherOpen(false)} />
    ) : null}
    {missingOpen ? (
      <MissingFilesSheet missing={missingOpen} onClose={() => setMissingOpen(null)} />
    ) : null}
  </Page>;
}
