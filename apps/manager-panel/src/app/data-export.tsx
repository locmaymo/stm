/**
 * Pack current SillyTavern data into one ZIP file and download it.
 */
import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type { BackupManifest } from '../../../../packages/contracts/src/index.js';
import { downloadFile, formatSize, localeTagFor, newestCreatedBackup } from './data-logic.js';
import { Bar, Button, Field, Sheet, useTalk } from './kit.js';
import { Refusal, useManager, useResource } from './manager.js';
import { Done } from './parts.js';

export function ExportSheet({ saving, onClose }: { readonly saving: boolean; readonly onClose: () => void }) {
  const { t, preferences, call, follow, stepText } = useManager();
  const { say } = useTalk();
  const summary = useResource('summary')?.summary ?? null;
  const locale = preferences.locale;

  const [name, setName] = useState('');
  const [state, setState] = useState<'idle' | 'packing' | 'done'>('idle');
  const [progress, setProgress] = useState<number | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const nf = useMemo(() => new Intl.NumberFormat(localeTagFor(locale)), [locale]);

  const startExport = async () => {
    if (saving || state === 'packing') return;
    setState('packing');
    setProgress(null);
    setStep(t('dataview.exportPacking'));
    setError(null);
    const trimmed = name.trim();
    try {
      const body = trimmed ? { kind: 'manual', name: trimmed } : { kind: 'scheduled' };
      const started = await call<{ jobId?: string; unchanged?: boolean; backup?: BackupManifest }>(
        'POST',
        '/api/v1/backups',
        body,
      );
      let backupId: string | null = null;
      if (started.unchanged && started.backup) {
        backupId = started.backup.id;
      } else if (started.jobId) {
        const finished = await follow(started.jobId, (job) => {
          setProgress(Number.isFinite(job.progress) ? Math.round(job.progress) : null);
          setStep(stepText(job));
        });
        if (finished.state === 'canceled') {
          setState('idle');
          return;
        }
        backupId = finished.resultBackupId ?? null;
        if (!backupId) {
          const listed = await call<{ backups: BackupManifest[] }>('GET', '/api/v1/backups');
          backupId = newestCreatedBackup(listed.backups)?.id ?? null;
        }
      }
      if (!backupId) {
        setState('idle');
        setError(t('kit.failed'));
        return;
      }
      downloadFile(`/api/v1/backups/${encodeURIComponent(backupId)}/download`);
      setState('done');
      say(t('dataview.exportDone'));
    } catch (caught: unknown) {
      setState('idle');
      setError(caught instanceof Refusal ? caught.message : t('kit.failed'));
    }
  };

  return <Sheet t={t} title={t('dataview.exportData')} onClose={() => { if (state !== 'packing') onClose(); }}>
    <p className="mu">
      {summary
        ? t('dataview.exportSummary', {
          chats: nf.format(summary.chats),
          characters: nf.format(summary.characters),
          size: formatSize(summary.sizeBytes, locale),
        })
        : t('dataview.exportAll')}
    </p>

    {saving ? (
      <p className="well">{t('dataview.exportSaverOff')}</p>
    ) : (
      <Field
        label={t('dataview.exportNameLabel')}
        placeholder={t('dataview.exportNamePlaceholder')}
        value={name}
        disabled={state === 'packing'}
        autoComplete="off"
        onChange={(event) => setName(event.target.value)}
      />
    )}

    {error ? <p className="well well-bad tone-bad" role="alert">{error}</p> : null}

    {state === 'packing' ? (
      <div className="data-work" role="status">
        <div className="line">
          <b className="grow">{step ?? t('dataview.exportPacking')}</b>
          {progress !== null ? <span className="mu nums">{progress}%</span> : null}
        </div>
        <Bar percent={progress} />
      </div>
    ) : null}

    {state === 'done' ? <>
      <Done>{t('dataview.exportDone')}</Done>
      <Button tone="go" full onClick={onClose}>{t('dataview.done')}</Button>
    </> : (
      <Button tone="go" size="big" full disabled={saving || state === 'packing'} onClick={() => { void startExport(); }}>
        <Download size={19} aria-hidden="true" />
        {t('dataview.exportDownload')}
      </Button>
    )}
  </Sheet>;
}
