import type { ReactElement } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '../../../packages/ui/src/index.js';
import { formatBytes, type KeptData } from '../../../packages/contracts/src/index.js';
import type { Translate } from './i18n.js';
import type { LocaleCode } from './preferences.js';

export interface KeptDataView {
  readonly title: string;
  readonly meta: string;
  readonly hint: string;
  readonly actionLabel: string;
  readonly deleteLabel: string;
}

export interface RestoreDoneNotice {
  readonly title: string;
  readonly actionLabel: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Validate one `KeptData` record before showing anything from it. */
export function parseKeptData(value: unknown): KeptData | null {
  if (!isRecord(value)) return null;
  if (typeof value.profileId !== 'string' || value.profileId.length === 0) return null;
  if (typeof value.keptAt !== 'string' || value.keptAt.length === 0) return null;
  if (typeof value.fileCount !== 'number' || !Number.isFinite(value.fileCount) || value.fileCount < 0) return null;
  if (typeof value.sizeBytes !== 'number' || !Number.isFinite(value.sizeBytes) || value.sizeBytes < 0) return null;
  if (typeof value.undone !== 'boolean') return null;
  return {
    profileId: value.profileId,
    keptAt: value.keptAt,
    fileCount: value.fileCount,
    sizeBytes: value.sizeBytes,
    undone: value.undone,
  };
}

/** Extract `kept` from `GET /api/v1/backups/kept`; malformed payloads read as null. */
export function parseKeptResponse(payload: unknown): KeptData | null {
  return isRecord(payload) ? parseKeptData(payload.kept) : null;
}

/** Format `keptAt` in the reader's locale, falling back to the raw value if unparseable. */
export function formatKeptAt(iso: string, locale: LocaleCode): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' });
}

/** Choose the title, metadata line, hint and button labels for the kept-data row. */
export function selectKeptDataView(
  kept: KeptData | null,
  options: { readonly t: Translate; readonly locale: LocaleCode; readonly formatTime?: (iso: string) => string },
): KeptDataView | null {
  if (kept === null) return null;
  const { t, locale, formatTime } = options;
  const localeTag = locale === 'vi' ? 'vi-VN' : 'en-GB';
  const when = formatTime ? formatTime(kept.keptAt) : formatKeptAt(kept.keptAt, locale);
  return {
    title: t(kept.undone ? 'console.keptTitleUndone' : 'console.keptTitle'),
    meta: t('console.keptMeta', {
      when,
      size: formatBytes(kept.sizeBytes),
      files: kept.fileCount.toLocaleString(localeTag),
    }),
    hint: t('console.keptHint'),
    actionLabel: t(kept.undone ? 'console.keptUseAgain' : 'console.keptUndo'),
    deleteLabel: t('common.delete'),
  };
}

/** Choose the post-restore toast text and optional Undo button from whether kept data exists. */
export function restoreDoneNotice(t: Translate, kept: KeptData | null): RestoreDoneNotice {
  if (kept === null) {
    return { title: t('console.restoreDone'), actionLabel: null };
  }
  return { title: t('console.restoreDoneUndo'), actionLabel: t('console.keptUndo') };
}

export interface KeptDataRowProps {
  readonly view: KeptDataView | null;
  readonly disabled?: boolean | undefined;
  readonly onUndo: () => void;
  readonly onDelete: () => void;
}

/** One compact row above the backup list for undoing or deleting kept pre-restore data. */
export function KeptDataRow({ view, disabled = false, onUndo, onDelete }: KeptDataRowProps): ReactElement | null {
  if (!view) return null;
  return (
    <div
      data-slot="kept-data"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border bg-muted/40 px-3.5 py-2.5"
    >
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-2.5">
        <RotateCcw aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="grid min-w-0 gap-0.5">
          <span className="text-sm font-medium">{view.title}</span>
          <span className="text-xs text-muted-foreground">{view.meta}</span>
          <span className="text-xs text-muted-foreground">{view.hint}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" size="sm" disabled={disabled} onClick={onUndo}>
          <RotateCcw />{view.actionLabel}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onDelete}>
          <Trash2 />{view.deleteLabel}
        </Button>
      </div>
    </div>
  );
}
