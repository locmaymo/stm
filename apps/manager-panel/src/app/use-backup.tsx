/**
 * Backing up now, and what is known about the last time: one answer for the
 * home screen and the data screen, so the two can never disagree.
 */
import { useCallback, useState } from 'react';
import type { DataSummary, R2Config, R2SnapshotSummary } from '../../../../packages/contracts/src/index.js';
import { backupCompleteText, transferPercent } from './data-logic.js';
import { useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';

export interface BackupNow {
  /** Something is being sent, by this press or by the manager on its own. */
  readonly busy: boolean;
  readonly percent: number | null;
  readonly start: () => void;
}

export function useBackupNow(): BackupNow {
  const { t, preferences, status, call, refresh, follow } = useManager();
  const { say } = useTalk();
  const r2 = useResource('r2');
  const [pressed, act] = useAct();
  const [progress, setProgress] = useState<number | null>(null);
  const locale = preferences.locale;
  const config = r2?.config ?? null;
  const own = status?.operation?.kind === 'r2Upload' && (status.operation.state === 'running' || status.operation.state === 'queued') ? status.operation : null;

  const start = useCallback(() => {
    const beforeUploadAt = config?.lastUploadAt ?? null;
    act(async () => {
      setProgress(null);
      try {
        const started = await call<{ jobId?: string; unchanged?: boolean }>('POST', '/api/v1/r2/sync');
        if (started.unchanged) { say(t('dataview.nothingNew')); return; }
        if (started.jobId) {
          const done = await follow(started.jobId, (job) => setProgress(job.progress));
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
          summary: nextSummary?.summary ?? null,
          snapshots: nextSnaps?.snapshots ?? [],
          locale,
          t,
        }));
      } catch (error: unknown) {
        refresh('r2', 'health');
        throw error;
      } finally { setProgress(null); }
    });
  }, [act, call, config, follow, locale, refresh, say, t]);

  return { busy: pressed || own !== null || Boolean(config?.transfer), percent: transferPercent(config?.transfer ?? null, progress ?? own?.progress ?? null), start };
}
