/**
 * Data screen: auto-backup card + stacked Import/Export tiles at the top,
 * one-line Undo notice after a replace, and one unified backup list below.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  CloudOff,
  Database,
  FolderInput,
  FolderOutput,
  Search,
  Settings2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  DataSummary,
  DevicesStatus,
  R2Config,
  R2SnapshotSummary,
} from '../../../../packages/contracts/src/index.js';
import type { MissingFilesView } from '../backup-health.js';
import { POLL_TRANSFER_MS } from '../polling.js';
import { usePoll } from '../use-poll.js';
import { useConnect } from './connect.js';
import { CopySheet } from './data-copy-sheet.js';
import { ExportSheet } from './data-export.js';
import { ImportSheet } from './data-import.js';
import {
  SAVED_PAGE_SIZE,
  backupCompleteText,
  cloudAccountLabel,
  cloudPlaceName,
  filterSavedPoints,
  formatKeptTime,
  groupPointsByDay,
  isCloudLinked,
  mergeSavedPoints,
  selectCloudMeter,
  selectCloudStatus,
  transferPercent,
  type CopyFilter,
  type SavedPoint,
} from './data-logic.js';
import { ConnectSheet, MissingFilesSheet, type ConnectInitial } from './data-sheets.js';
import { StoreSheet } from './data-store-sheet.js';
import { Bar, Button, Hint, Notice, Switch, useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { Badge, Choice, Group, Line, Meter, Page, Places, storeMark } from './parts.js';
import { useRestore } from './restore.js';

type SheetState =
  | { readonly kind: 'connect'; readonly initial: ConnectInitial }
  | { readonly kind: 'import' }
  | { readonly kind: 'export' }
  | { readonly kind: 'store' }
  | { readonly kind: 'copy'; readonly key: string }
  | { readonly kind: 'missing'; readonly missing: MissingFilesView }
  | null;

export function DataScreen() {
  const { t, fail, preferences, status, archives, call, refresh, follow } = useManager();
  const { connect, waiting } = useConnect();
  const { undo, lastReplaced } = useRestore();
  const { ask, say } = useTalk();

  const r2Data = useResource('r2');
  const summaryData = useResource('summary');
  const healthData = useResource('health');
  const snapshotsData = useResource('snapshots');
  const keptData = useResource('kept');
  // Kept silently so machines with pre-existing profiles still recognize their own snapshots.
  const profilesData = useResource('profiles');
  const saving = useResource('saver')?.saver.enabled === true;

  const [checkedDevices, setCheckedDevices] = useState<DevicesStatus | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [showAll, setShowAll] = useState(false);
  const [filter, setFilter] = useState<CopyFilter>('all');
  const [query, setQuery] = useState('');
  const [syncProgress, setSyncProgress] = useState<number | null>(null);

  const [autoBusy, runAuto] = useAct();
  const [syncBusy, runSync] = useAct();
  const [keptBusy, runKept] = useAct();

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

  const config = r2Data?.config ?? null;
  const linked = config ? isCloudLinked(config) : null;

  // Populate Google Drive quota once so the storage meter shows real numbers.
  const refreshedDrive = useRef(false);
  useEffect(() => {
    if (refreshedDrive.current || config?.mode !== 'google' || !config.configured || config.google?.storage) return;
    refreshedDrive.current = true;
    void call('GET', '/api/v1/r2/google').then(() => refresh('r2')).catch(() => undefined);
  }, [call, config?.configured, config?.google?.storage, config?.mode, refresh]);

  const devices = useMemo<DevicesStatus | null>(() => {
    const live = status?.devices ?? null;
    if (!checkedDevices) return live;
    if (!live) return checkedDevices;
    const liveAt = live.checkedAt ? Date.parse(live.checkedAt) : 0;
    const checkedAt = checkedDevices.checkedAt ? Date.parse(checkedDevices.checkedAt) : 0;
    return liveAt > checkedAt ? live : checkedDevices;
  }, [checkedDevices, status?.devices]);

  const activeUpload = Boolean(config?.transfer) || syncBusy || status?.operation?.kind === 'r2Upload';
  usePoll(() => { refresh('r2'); }, { intervalMs: POLL_TRANSFER_MS, enabled: activeUpload });

  const sawTransfer = useRef(false);
  useEffect(() => {
    const inFlight = Boolean(config?.transfer);
    if (sawTransfer.current && !inFlight) refresh('snapshots', 'health', 'summary');
    sawTransfer.current = inFlight;
  }, [config?.transfer, refresh]);

  const ownProfileIds = useMemo(() => (profilesData?.profiles ?? []).map((profile) => profile.id), [profilesData?.profiles]);
  const snapshots = snapshotsData?.snapshots ?? [];
  const summary = summaryData?.summary ?? null;
  const kept = keptData?.kept ?? null;
  const locale = preferences.locale;

  const destinationName = config ? cloudPlaceName(config, t) : '';
  const accountLabel = config ? cloudAccountLabel(config) : null;
  const cloudStatus = config
    ? selectCloudStatus(config, healthData, snapshots, archives, { t, fail, locale })
    : null;
  const meter = config && linked ? selectCloudMeter(config, locale, t) : null;
  const expired = cloudStatus?.kind === 'expired';
  const progress = transferPercent(
    config?.transfer ?? null,
    syncProgress ?? (status?.operation?.kind === 'r2Upload' ? status.operation.progress : null),
  );

  const points = useMemo(() => mergeSavedPoints({
    snapshots,
    archives,
    devices,
    ownProfileIds,
    place: destinationName,
    locale,
    t,
  }), [archives, destinationName, devices, locale, ownProfileIds, snapshots, t]);

  const visiblePoints = useMemo(() => {
    if (!showAll) return points.slice(0, SAVED_PAGE_SIZE);
    return filterSavedPoints(points, filter, query);
  }, [filter, points, query, showAll]);

  const groups = useMemo(() => groupPointsByDay(visiblePoints), [visiblePoints]);
  const selectedPoint: SavedPoint | null = sheet?.kind === 'copy'
    ? points.find((item) => item.key === sheet.key) ?? null
    : null;

  const toggleAuto = (next: boolean) => {
    runAuto(async () => {
      await call('PUT', '/api/v1/r2', { enabled: next });
      refresh('r2', 'health');
      say(t(next ? 'dataview.autoBackupOnToast' : 'dataview.autoBackupOffToast'));
    });
  };

  const backupNow = () => {
    if (!config) return;
    const beforeUploadAt = config.lastUploadAt ?? null;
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

  const dropKept = () => {
    ask({
      title: t('dataview.dropKeptTitle'),
      text: <p className="mu">{t('dataview.dropKeptBody')}</p>,
      act: t('dataview.dropKeptAct'),
      tone: 'bad',
      onYes: () => {
        runKept(async () => {
          await call('DELETE', '/api/v1/backups/kept');
          refresh('kept');
          say(t('dataview.dropKeptDone'));
        });
      },
    });
  };

  const keptNoticeTitle = kept
    ? kept.undone
      ? t('dataview.undoneAt', { when: formatKeptTime(kept.keptAt, locale, t) })
      : lastReplaced && (lastReplaced.keptAt === null || lastReplaced.keptAt === kept.keptAt)
        ? t('dataview.replacedFrom', { from: lastReplaced.from })
        : t('dataview.replacedAt', { when: formatKeptTime(kept.keptAt, locale, t) })
    : null;

  const tempWarning = Boolean(r2Data?.storage && r2Data.storage.assurance !== 'durable' && linked === false);
  const storeMode = linked && config ? config.mode : null;
  const hasGoogle = config?.google !== null;
  const hasCloudflare = config?.cloudflare !== null;
  const cardOk = Boolean(config?.enabled && !expired && cloudStatus?.kind !== 'failing' && cloudStatus?.kind !== 'incomplete');

  return <Page title={t('shell.data')}>
    <div className={`data-top${saving ? ' data-top-single' : ''}`}>
      {config === null ? (
        <section className="card data-card-body" aria-busy="true" />
      ) : linked === false ? (
        <section className="card data-card-body" aria-label={t('dataview.autoBackup')}>
          <div className="line">
            <Badge icon={CloudOff} tint="amber" />
            <div className="grow">
              <b>{t('dataview.turnOnAutoBackup')}</b>
            </div>
          </div>

          {tempWarning ? <p className="sm tone-bad">{t('dataview.temporaryWarning')}</p> : null}

          {hasGoogle ? (
            <button
              type="button"
              className="data-pick-main"
              disabled={waiting !== null}
              onClick={() => setSheet({ kind: 'connect', initial: 'google' })}
            >
              <Badge icon="drive" />
              <span className="grow">
                <span className="data-pick-title">
                  {t('dataview.googleDrive')}
                  <span className="tag tag-go">{t('dataview.recommended')}</span>
                </span>
                <span className="sm mu">{t('dataview.driveNote')}</span>
              </span>
              <ChevronRight size={18} className="mu" aria-hidden="true" />
            </button>
          ) : hasCloudflare ? (
            <button
              type="button"
              className="data-pick-main"
              disabled={waiting !== null}
              onClick={() => setSheet({ kind: 'connect', initial: 'cloudflare' })}
            >
              <Badge icon="cloudflare" />
              <span className="grow">
                <span className="data-pick-title">{t('dataview.cloudflareR2')}</span>
                <span className="sm mu">{t('dataview.cloudflareNote')}</span>
              </span>
              <ChevronRight size={18} className="mu" aria-hidden="true" />
            </button>
          ) : null}

          <div className={`data-pick-sub${!hasGoogle || !hasCloudflare ? ' data-pick-sub-one' : ''}`}>
            {hasGoogle && hasCloudflare ? (
              <button
                type="button"
                className="data-pick-tile"
                disabled={waiting !== null}
                onClick={() => setSheet({ kind: 'connect', initial: 'cloudflare' })}
              >
                <Badge icon="cloudflare" />
                <b>{t('dataview.cloudflareR2')}</b>
                <span className="sm mu">{t('dataview.cloudflareNote')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="data-pick-tile"
              disabled={waiting !== null}
              onClick={() => setSheet({ kind: 'connect', initial: 'keys' })}
            >
              <Badge icon={Database} />
              <b>{t('dataview.s3Other')}</b>
              <span className="sm mu">{t('dataview.s3Note')}</span>
            </button>
          </div>
        </section>
      ) : (
        <section className="card" aria-label={t('dataview.autoBackup')}>
          <div className="data-card-body">
            <div className="line">
              <Badge icon={storeMark(config.mode)} {...(cardOk ? { ok: true } : {})} />
              <div className="grow data-card-head">
                <b>{t('dataview.autoBackup')}</b>
                <span className="sm mu data-card-meta">
                  {destinationName}
                  {accountLabel ? ` · ${accountLabel}` : ''}
                </span>
              </div>
              <Switch
                label={t('dataview.autoBackupLabel', { place: destinationName })}
                on={config.enabled && !expired}
                disabled={autoBusy || expired}
                onChange={toggleAuto}
              />
            </div>

            {cloudStatus ? (
              cloudStatus.kind === 'incomplete' ? (
                <button
                  type="button"
                  className="sm tone-bad data-status-btn"
                  onClick={() => setSheet({ kind: 'missing', missing: cloudStatus.missing })}
                >
                  {cloudStatus.text}
                </button>
              ) : (
                <span
                  className={`sm ${
                    cloudStatus.kind === 'expired' || cloudStatus.kind === 'failing'
                      ? 'tone-bad'
                      : 'mu'
                  }`}
                >
                  {cloudStatus.text}
                </span>
              )
            ) : null}

            {meter ? (
              <div className="data-meter-box">
                <div className="line">
                  <span className="sm mu grow">{t('dataview.storageUsed')}</span>
                  <span className="sm nums">
                    {meter.limitText
                      ? t('dataview.storageSpace', { used: meter.usedText, limit: meter.limitText })
                      : meter.usedText}
                  </span>
                </div>
                {meter.percent !== null ? (
                  <Meter percent={meter.percent} {...(meter.warn ? { tone: 'bad' as const } : {})} />
                ) : null}
              </div>
            ) : null}

            {activeUpload ? (
              <div className="data-work" role="status">
                <div className="line">
                  <span className="sm mu grow">{t('dataview.sendingChanges')}</span>
                  {progress !== null ? <span className="sm mu nums">{progress}%</span> : null}
                </div>
                <Bar percent={progress} />
              </div>
            ) : expired && cloudStatus?.kind === 'expired' && cloudStatus.provider ? (
              <Button
                tone="go"
                full
                disabled={waiting !== null}
                onClick={() => connect(cloudStatus.provider!, 'backup')}
              >
                {t('dataview.reconnect', { place: destinationName })}
              </Button>
            ) : (
              <Button tone="go" full disabled={syncBusy || !config.configured} onClick={backupNow}>
                {t('dataview.backup')}
              </Button>
            )}
          </div>

          <div className="data-card-foot">
            <Line icon={Settings2} title={t('dataview.storage')} onPress={() => setSheet({ kind: 'store' })} />
          </div>
        </section>
      )}

      <button type="button" className="card big-act" onClick={() => setSheet({ kind: 'import' })}>
        <Badge icon={FolderInput} />
        <b>{t('dataview.importData')}</b>
      </button>

      {saving ? null : (
        <button type="button" className="card big-act" onClick={() => setSheet({ kind: 'export' })}>
          <Badge icon={FolderOutput} />
          <b>{t('dataview.exportData')}</b>
        </button>
      )}
    </div>

    <div className="col">
      {kept && keptNoticeTitle ? (
        <div className="data-undo">
          <Notice
            title={keptNoticeTitle}
            action={
              <span className="line" style={{ gap: 2 }}>
                <Button size="small" disabled={keptBusy} onClick={undo}>
                  <Undo2 size={17} aria-hidden="true" />
                  {kept.undone ? t('dataview.useAgain') : t('kit.undo')}
                </Button>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={t('kit.close')}
                  disabled={keptBusy}
                  onClick={dropKept}
                >
                  <X size={19} aria-hidden="true" />
                </button>
              </span>
            }
          />
        </div>
      ) : null}

      <div className="data-list">
        <div className="data-section-head">
          <h2>{t('dataview.backupsHeading')}</h2>
          <Hint t={t} text={t('dataview.placesHint')} />
          <span className="grow" />
          {showAll && points.length > SAVED_PAGE_SIZE ? (
            <Button
              size="small"
              tone="text"
              onClick={() => { setShowAll(false); setFilter('all'); setQuery(''); }}
            >
              {t('dataview.collapse')}
            </Button>
          ) : null}
        </div>

        {showAll && points.length > 0 ? (
          <div className="data-tools">
            <div className="data-search">
              <Search size={18} className="data-search-icon" aria-hidden="true" />
              <input
                type="search"
                aria-label={t('dataview.searchLabel')}
                placeholder={t('dataview.searchPlaceholder')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query ? (
                <button
                  type="button"
                  className="data-search-clear"
                  aria-label={t('dataview.clearSearch')}
                  onClick={() => setQuery('')}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <Choice
              label={t('dataview.filterLabel')}
              value={filter}
              options={[
                { id: 'all', label: t('dataview.filterAll') },
                { id: 'here', label: t('dataview.filterHere') },
                { id: 'cloud', label: t('dataview.filterCloud') },
              ]}
              onPick={setFilter}
            />
          </div>
        ) : null}

        {points.length === 0 ? (
          r2Data !== null && snapshotsData !== null ? (
            <div className="card data-empty">
              <p className="mu">{t('dataview.emptyBackups')}</p>
              {linked && config?.configured ? (
                <Button tone="go" disabled={activeUpload} onClick={backupNow}>{t('dataview.backup')}</Button>
              ) : null}
            </div>
          ) : null
        ) : groups.length === 0 ? (
          <div className="card data-empty">
            <p className="mu">{t('dataview.emptyFiltered')}</p>
            <Button onClick={() => { setFilter('all'); setQuery(''); }}>{t('dataview.showAllReset')}</Button>
          </div>
        ) : <>
          {groups.map(({ dayKey, day, items }) => (
            <Group key={dayKey} title={day}>
              {items.map((point) => (
                <Line
                  key={point.key}
                  title={point.rowTitle}
                  {...(point.rowSub ? { note: point.rowSub } : {})}
                  end={
                    <span className="data-end">
                      <Places here={point.here} cloud={point.cloud} store={storeMode} words={point.placesAria} />
                      <ChevronRight size={18} className="mu" aria-hidden="true" />
                    </span>
                  }
                  onPress={() => setSheet({ kind: 'copy', key: point.key })}
                />
              ))}
            </Group>
          ))}
          {!showAll && points.length > SAVED_PAGE_SIZE ? (
            <Button full onClick={() => setShowAll(true)}>
              {t('dataview.showAll', { count: points.length })}
            </Button>
          ) : null}
        </>}
      </div>
    </div>

    {sheet?.kind === 'connect' && config ? (
      <ConnectSheet config={config} initial={sheet.initial} onClose={() => setSheet(null)} />
    ) : null}
    {sheet?.kind === 'import' ? <ImportSheet onClose={() => setSheet(null)} /> : null}
    {sheet?.kind === 'export' ? <ExportSheet saving={saving} onClose={() => setSheet(null)} /> : null}
    {sheet?.kind === 'copy' && selectedPoint ? (
      <CopySheet
        point={selectedPoint}
        storeMode={storeMode}
        storeName={destinationName}
        saving={saving}
        onClose={() => setSheet(null)}
      />
    ) : null}
    {sheet?.kind === 'store' && config ? (
      <StoreSheet
        config={config}
        devices={devices}
        saving={saving}
        onDevicesChecked={setCheckedDevices}
        onChangeStore={() => setSheet({ kind: 'connect', initial: 'pick' })}
        onEditS3={() => setSheet({ kind: 'connect', initial: 'keys' })}
        onClose={() => setSheet(null)}
      />
    ) : null}
    {sheet?.kind === 'missing' ? (
      <MissingFilesSheet missing={sheet.missing} onClose={() => setSheet(null)} />
    ) : null}
  </Page>;
}
