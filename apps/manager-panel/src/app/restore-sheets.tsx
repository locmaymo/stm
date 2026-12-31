/**
 * Presentational sheets for restoring a copy and guiding a Termux move.
 * Built solely from `kit.tsx` primitives and existing `app.css` classes.
 */
import { Fragment } from 'react';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { Bar, Button, Sheet, SwitchRow } from './kit.js';
import { formatSize, type RestoreSheetView } from './restore-model.js';

export interface ProgressView {
  readonly title: string;
  readonly percent: number | null;
  readonly step: string | null;
  readonly slowNote?: string | null;
  readonly canCancel: boolean;
  readonly canceling: boolean;
}

/** Progress sheet shown while inspecting, sending a ZIP, or restoring. */
export function RestoreProgressSheet({
  t,
  progress,
  onClose,
  onCancel,
}: {
  readonly t: Translate;
  readonly progress: ProgressView;
  readonly onClose: () => void;
  readonly onCancel: () => void;
}) {
  return <Sheet t={t} title={progress.title} onClose={onClose}>
    <Bar percent={progress.percent} />
    {progress.step ? <p className="sm mu" role="status" aria-live="polite">{progress.step}</p> : null}
    {progress.slowNote ? <p className="well">{progress.slowNote}</p> : null}
    {progress.canCancel
      ? <Button full disabled={progress.canceling} onClick={onCancel}>
        {progress.canceling ? t('restoring.canceling') : t('restoring.cancelKeep')}
      </Button>
      : null}
  </Sheet>;
}

/** Comparison and confirmation sheet (`shRestore`) shared by every restore source. */
export function RestoreCompareSheet({
  t,
  locale,
  view,
  merge,
  onMergeChange,
  anyway,
  onAnywayChange,
  trim,
  onTrimChange,
  submitting,
  onClose,
  onConfirm,
}: {
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly view: RestoreSheetView;
  readonly merge: boolean;
  readonly onMergeChange: (next: boolean) => void;
  readonly anyway: boolean;
  readonly onAnywayChange: (next: boolean) => void;
  readonly trim: boolean;
  readonly onTrimChange: (next: boolean) => void;
  readonly submitting: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const showTrimSwitch = view.capacity !== null && view.junkOffered && view.junkSize !== null;
  return <Sheet t={t} title={view.title} onClose={onClose}>
    {view.fresh ? null : (
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: '10px 22px', alignItems: 'baseline' }}>
        <span />
        <span className="sm mu">{t('restoring.here')}</span>
        <span className="sm mu">{t('restoring.copy')}</span>
        {view.compare.map((row) => <Fragment key={row.id}>
          <span>{row.label}</span>
          <span className="mu nums" style={{ textAlign: 'right' }}>{row.here}</span>
          <b className="nums" style={{ textAlign: 'right' }}>{row.copy}</b>
        </Fragment>)}
      </div>
    )}

    {view.missing ? (
      <div className="well well-bad" role="status">
        <b className="tone-bad">
          {view.missing.count === 1 ? t('restoring.missingOne') : t('restoring.missingTitle', { count: view.missing.count })}
        </b>
        {view.missing.names.map((name) => <div key={name}>{name}</div>)}
        {view.missing.overflow > 0 ? (
          <div className="mu">
            {view.missing.overflow === 1
              ? t('restoring.missingMoreOne')
              : t('restoring.missingMore', { count: view.missing.overflow })}
          </div>
        ) : null}
      </div>
    ) : null}

    {view.unrecognized ? <>
      <p className="well well-bad" role="alert">
        <b className="tone-bad">{t('restoring.unrecognized')}</b>
      </p>
      <div style={{ margin: '0 -16px' }}>
        <SwitchRow t={t} label={t('restoring.useAnyway')} on={anyway} onChange={onAnywayChange} disabled={submitting} />
      </div>
    </> : null}

    {view.capacity && !view.capacity.fitsTrimmed ? (
      <p className="well well-bad" role="alert">
        <b className="tone-bad">
          {t('restoring.tooLarge', {
            needed: formatSize(view.capacity.trimmedNeededBytes, locale),
            available: formatSize(view.capacity.availableBytes, locale),
          })}
        </b>
      </p>
    ) : view.capacity && view.junkNeeded && !trim ? (
      <p className="well well-bad" role="alert">
        <b className="tone-bad">
          {t('restoring.needTrim', {
            needed: formatSize(view.capacity.neededBytes, locale),
            available: formatSize(view.capacity.availableBytes, locale),
          })}
        </b>
      </p>
    ) : null}

    {view.versionLine ? <p className="well">{view.versionLine}</p> : null}
    {view.chatCharLossLine ? <p className="sm tone-bad">{view.chatCharLossLine}</p> : null}
    {view.lossLine ? <p className="sm mu">{view.lossLine}</p> : null}

    {view.fresh ? null : (
      <div style={{ margin: '0 -16px' }}>
        <SwitchRow
          t={t}
          label={t('restoring.keepCurrent')}
          hint={t('restoring.keepCurrentHint')}
          on={merge}
          onChange={onMergeChange}
          disabled={submitting}
        />
      </div>
    )}

    {showTrimSwitch && view.junkSize ? (
      <div style={{ margin: '0 -16px' }}>
        <SwitchRow
          t={t}
          label={t('restoring.trim', { size: view.junkSize })}
          hint={t('restoring.trimHint')}
          on={trim}
          onChange={onTrimChange}
          disabled={submitting}
        />
      </div>
    ) : null}

    <Button tone="go" full disabled={!view.canSubmit || submitting} onClick={onConfirm}>
      {t('restoring.use')}
    </Button>
    {view.showUndoHint ? <p className="sm mu center">{t('restoring.undoHint')}</p>
      : view.showSaverNote ? <p className="sm mu center">{t('restoring.saverNote')}</p>
      : null}
  </Sheet>;
}

/** One-step Termux folder-picker guide shown on Android before invoking the app bridge. */
export function TermuxGuideSheet({
  t,
  guideSrc,
  onClose,
  onStart,
}: {
  readonly t: Translate;
  readonly guideSrc: string;
  readonly onClose: () => void;
  readonly onStart: () => void;
}) {
  return <Sheet t={t} title={t('restoring.termuxTitle')} onClose={onClose}>
    <p className="sm mu">{t('restoring.termuxBody')}</p>
    <img
      src={guideSrc}
      width={360}
      height={360}
      alt={t('restoring.termuxGuideAlt')}
      style={{
        display: 'block',
        width: '100%',
        maxWidth: 288,
        height: 'auto',
        aspectRatio: '1',
        margin: '0 auto',
        borderRadius: 14,
        border: '1px solid var(--border)',
      }}
    />
    <Button tone="go" full onClick={onStart}>{t('restoring.termuxStart')}</Button>
  </Sheet>;
}
