/**
 * Inspect, restore, rename, download as ZIP, or delete one backup copy.
 */
import { useMemo, useState } from 'react';
import { Download, Pencil, Trash2 } from 'lucide-react';
import type { R2ConnectionMode } from '../../../../packages/contracts/src/index.js';
import { formatRelativeTime } from '../backup-health.js';
import { formatSize, localeTagFor, type SavedPoint } from './data-logic.js';
import { Bar, Button, Field, Sheet, useTalk } from './kit.js';
import { Refusal, useAct, useManager } from './manager.js';
import { Done, Line, Places } from './parts.js';
import { useRestore } from './restore.js';

const MAX_SHOWN_MISSING = 5;

export function CopySheet({
  point,
  storeMode,
  storeName,
  saving,
  onClose,
}: {
  readonly point: SavedPoint;
  readonly storeMode: R2ConnectionMode | null;
  readonly storeName: string;
  readonly saving: boolean;
  readonly onClose: () => void;
}) {
  const { t, preferences, call, refresh, follow, stepText } = useManager();
  const { ask, say } = useTalk();
  const { open: openRestore } = useRestore();
  const locale = preferences.locale;

  const [view, setView] = useState<'main' | 'rename'>('main');
  const [draftName, setDraftName] = useState(point.customName ?? '');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [zipState, setZipState] = useState<'idle' | 'fetching' | 'done'>('idle');
  const [zipProgress, setZipProgress] = useState<number | null>(null);
  const [zipStep, setZipStep] = useState<string | null>(null);
  const [busy, act] = useAct();

  const nf = useMemo(() => new Intl.NumberFormat(localeTagFor(locale)), [locale]);
  const title = view === 'rename'
    ? t('dataview.copyRenameTitle')
    : point.customName ?? point.when;
  const relative = formatRelativeTime(point.createdAt, locale);
  const timeDetail = point.customName ? `${point.when}, ${relative}` : relative;
  const dataSizeText = point.dataBytes !== null ? formatSize(point.dataBytes, locale) : null;
  const zipSizeText = point.zipBytes !== null ? formatSize(point.zipBytes, locale) : null;
  const canDownloadZip = point.archive !== null || (point.snapshot !== null && !saving);

  const saveName = () => {
    if (!point.archive) return;
    const trimmed = draftName.trim();
    if (!trimmed) return;
    setRenameError(null);
    act(async () => {
      try {
        await call('PUT', `/api/v1/backups/${encodeURIComponent(point.archive!.id)}`, { name: trimmed });
        refresh('health', 'snapshots');
        setView('main');
        say(t('dataview.copyRenamed'));
      } catch (caught: unknown) {
        setRenameError(caught instanceof Refusal ? caught.message : t('kit.failed'));
      }
    });
  };

  const downloadZip = () => {
    if (zipState === 'fetching') return;
    if (point.archive) {
      window.location.assign(`/api/v1/backups/${encodeURIComponent(point.archive.id)}/download`);
      setZipState('done');
      say(t('dataview.copyZipDone'));
      return;
    }
    if (!point.snapshot || saving) return;
    setZipState('fetching');
    setZipProgress(null);
    setZipStep(t('dataview.copyFetchingZip'));
    act(async () => {
      try {
        const started = await call<{ jobId?: string }>(
          'POST',
          `/api/v1/r2/snapshots/${encodeURIComponent(point.snapshot!.id)}/fetch`,
          { profileId: point.snapshot!.profileId },
        );
        if (!started.jobId) {
          setZipState('idle');
          say(t('kit.failed'));
          return;
        }
        const finished = await follow(started.jobId, (job) => {
          setZipProgress(Number.isFinite(job.progress) ? Math.round(job.progress) : null);
          setZipStep(stepText(job));
        });
        if (finished.state === 'canceled' || !finished.resultBackupId) {
          setZipState('idle');
          return;
        }
        window.location.assign(`/api/v1/backups/${encodeURIComponent(finished.resultBackupId)}/download`);
        setZipState('done');
        say(t('dataview.copyZipDone'));
      } catch (caught: unknown) {
        setZipState('idle');
        throw caught;
      }
    });
  };

  const confirmDelete = () => {
    if (!point.archive) return;
    const archiveId = point.archive.id;
    ask({
      title: t('dataview.copyDeleteTitle'),
      text: <p className="mu">
        {point.cloud
          ? t('dataview.copyDeleteBothBody', { place: storeName || t('dataview.cloudCopy') })
          : t('dataview.copyDeleteLocalBody')}
      </p>,
      act: t('dataview.copyDelete'),
      tone: 'bad',
      onYes: () => {
        act(async () => {
          await call('DELETE', `/api/v1/backups/${encodeURIComponent(archiveId)}`);
          refresh('health');
          say(t('dataview.copyDeleted'));
          onClose();
        });
      },
    });
  };

  const missingShown = point.missingNames.slice(0, MAX_SHOWN_MISSING);
  const missingOverflow = Math.max(0, point.missingCount - missingShown.length);

  return <Sheet t={t} title={title} onClose={() => { if (!busy && zipState !== 'fetching') onClose(); }}>
    {view === 'rename' ? (
      <form className="stack" onSubmit={(event) => { event.preventDefault(); saveName(); }}>
        <Field
          label={t('dataview.copyNameLabel')}
          placeholder={t('dataview.copyNamePlaceholder')}
          value={draftName}
          disabled={busy}
          autoFocus
          autoComplete="off"
          error={renameError}
          onChange={(event) => { setDraftName(event.target.value); setRenameError(null); }}
        />
        <Button type="submit" tone="go" full disabled={busy || !draftName.trim()}>{t('dataview.copySaveName')}</Button>
        <Button tone="text" full disabled={busy} onClick={() => setView('main')}>{t('dataview.cancel')}</Button>
      </form>
    ) : <>
      <div className="stack-s">
        <div className="line" style={{ flexWrap: 'wrap' }}>
          <span className="sm mu">{timeDetail}</span>
          {point.ownerName ? <span className="tag">{point.ownerName}</span> : null}
          {point.why ? <span className="tag">{point.why}</span> : null}
        </div>

        <div className="data-stats">
          {point.chats !== null ? (
            <div className="data-stat">
              <b className="nums">{nf.format(point.chats)}</b>
              <span className="sm mu">{t('dataview.chats')}</span>
            </div>
          ) : null}
          {point.characters !== null ? (
            <div className="data-stat">
              <b className="nums">{nf.format(point.characters)}</b>
              <span className="sm mu">{t('dataview.characters')}</span>
            </div>
          ) : null}
          {point.worlds !== null && point.worlds > 0 ? (
            <div className="data-stat">
              <b className="nums">{nf.format(point.worlds)}</b>
              <span className="sm mu">{t('dataview.copyWorlds')}</span>
            </div>
          ) : null}
          {point.extensions !== null && point.extensions > 0 ? (
            <div className="data-stat">
              <b className="nums">{nf.format(point.extensions)}</b>
              <span className="sm mu">{t('dataview.copyExtensions')}</span>
            </div>
          ) : null}
          {point.chats === null && point.fileCount !== null ? (
            <div className="data-stat">
              <b className="nums">{nf.format(point.fileCount)}</b>
              <span className="sm mu">{t('dataview.copyFiles')}</span>
            </div>
          ) : null}
        </div>

        {point.missingCount > 0 ? (
          <div className="well well-bad stack-s" role="status">
            <b className="tone-bad">
              {point.missingCount === 1
                ? t('dataview.missingFilesOne')
                : t('dataview.missingFiles', { count: point.missingCount })}
            </b>
            {missingShown.map((name) => <div key={name}>{name}</div>)}
            {missingOverflow > 0 ? <div className="sm mu">{t('dataview.missingMore', { count: missingOverflow })}</div> : null}
          </div>
        ) : null}

        <div className="data-place-line">
          <Places here={point.here} cloud={point.cloud} store={storeMode} words={point.placesAria} />
          <span className="sm grow">
            {t('dataview.savedInLabel')} <b>{point.placesText}</b>
            {dataSizeText ? <> · <span className="nums">{t('dataview.copyDataSize', { size: dataSizeText })}</span></> : null}
          </span>
        </div>
      </div>

      <Button
        tone="go"
        size="big"
        full
        disabled={busy || zipState === 'fetching'}
        onClick={() => { onClose(); openRestore(point.source); }}
      >
        {t('dataview.copyRestore')}
      </Button>

      {zipState === 'fetching' ? (
        <div className="data-work" role="status">
          <div className="line">
            <span className="sm grow">{zipStep ?? t('dataview.copyFetchingZip')}</span>
            {zipProgress !== null ? <span className="sm mu nums">{zipProgress}%</span> : null}
          </div>
          <Bar percent={zipProgress} />
        </div>
      ) : null}
      {zipState === 'done' ? <Done>{t('dataview.copyZipDone')}</Done> : null}

      {point.archive || canDownloadZip ? (
        <div className="card rows">
          {point.archive ? (
            <Line
              icon={Pencil}
              title={t('dataview.copyRename')}
              {...(point.customName ? { value: point.customName } : {})}
              disabled={busy || zipState === 'fetching'}
              onPress={() => { setDraftName(point.customName ?? ''); setRenameError(null); setView('rename'); }}
            />
          ) : null}
          {canDownloadZip ? (
            <Line
              icon={Download}
              title={t('dataview.copyDownloadZip')}
              {...(zipSizeText ? { value: zipSizeText } : {})}
              disabled={busy || zipState === 'fetching'}
              onPress={downloadZip}
            />
          ) : null}
          {point.archive ? (
            <Line
              icon={Trash2}
              danger
              title={t('dataview.copyDelete')}
              disabled={busy || zipState === 'fetching'}
              onPress={confirmDelete}
            />
          ) : null}
        </div>
      ) : null}
    </>}
  </Sheet>;
}
