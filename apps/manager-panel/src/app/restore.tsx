/**
 * RestoreHost owns the single restore sheet across all screens: previewing
 * cloud points, local archives, other devices, ZIP uploads, and Termux moves,
 * then running the restore safely without ever double-submitting.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { BackupManifest, Job, KeptData, OtherDevice, R2SnapshotSummary, RestoreMode, RestorePreview } from '../../../../packages/contracts/src/index.js';
import { answerTermuxOffer, appFeatures, importZipFromApp, type AppFeatures, type ImportSource } from '../app-bridge.js';
import termuxGuideEn from '../assets/termux-guide-en.webp';
import termuxGuideVi from '../assets/termux-guide-vi.webp';
import type { MessageKey } from '../i18n.js';
import { parseKeptResponse } from '../kept-data.js';
import { useTalk } from './kit.js';
import { Refusal, useManager, useResource } from './manager.js';
import {
  buildPreviewRequest, buildRestoreRequest, defaultMergeFor, formatSize, isRestorePreview,
  restoreTitle, selectRestoreView, selectUndoConfirm, validateZipFile, type ResolvedRestoreSource,
} from './restore-model.js';
import { RestoreCompareSheet, RestoreProgressSheet, TermuxGuideSheet, type ProgressView } from './restore-sheets.js';
import { apiErrorFromText, cancelStreamPreview, inspectStreamZip, StoppedError, streamZipChunks, uploadZipChunked } from './restore-upload.js';

/** Something that can take the place of the data in use. */
export type RestoreSource =
  | { readonly kind: 'snapshot'; readonly snapshot: R2SnapshotSummary }
  | { readonly kind: 'archive'; readonly archive: BackupManifest }
  | { readonly kind: 'device'; readonly device: OtherDevice };

export interface ReplacedSummary {
  readonly keptAt: string | null;
  readonly from: string;
}

export interface Restore {
  /** Open the sheet that compares it with what is here and puts it in place. */
  readonly open: (source: RestoreSource) => void;
  /** Swap back to the data the last change set aside, confirming when newer chats exist. */
  readonly undo: (kept?: KeptData | null) => void;
  /** Ask for a ZIP and bring it in the same way. */
  readonly pickZip: () => void;
  /** Bring SillyTavern over from Termux; null where there is no Termux to read. */
  readonly pickTermux: (() => void) | null;
  /** Source name of the most recent replace, for the one-line Undo notice. */
  readonly lastReplaced: ReplacedSummary | null;
}

const nothing: Restore = {
  open: () => undefined,
  undo: () => undefined,
  pickZip: () => undefined,
  pickTermux: null,
  lastReplaced: null,
};
const RestoreContext = createContext<Restore>(nothing);

const LAST_REPLACED_KEY = 'stm-last-replaced';

function readLastReplaced(): ReplacedSummary | null {
  try {
    const raw = window.sessionStorage.getItem(LAST_REPLACED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { keptAt?: unknown; from?: unknown };
    if (typeof parsed.from !== 'string' || !parsed.from) return null;
    return { keptAt: typeof parsed.keptAt === 'string' ? parsed.keptAt : null, from: parsed.from };
  } catch {
    return null;
  }
}

function writeLastReplaced(value: ReplacedSummary | null): void {
  try {
    if (value) window.sessionStorage.setItem(LAST_REPLACED_KEY, JSON.stringify(value));
    else window.sessionStorage.removeItem(LAST_REPLACED_KEY);
  } catch {
    // Storage unavailable; in-memory state still works for this session.
  }
}

export function useRestore(): Restore {
  return useContext(RestoreContext);
}

const IMPORT_OPEN_SLOW_MS = 10_000;

const TERMUX_FAILURES: Partial<Record<string, MessageKey>> = {
  termux_not_found: 'restoring.termuxNotFound',
  termux_too_old: 'restoring.termuxTooOld',
  termux_missing: 'restoring.termuxMissing',
};

type SheetState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'termuxGuide' }
  | { readonly kind: 'loading'; readonly title: string }
  | { readonly kind: 'uploading'; readonly progress: ProgressView }
  | { readonly kind: 'ready'; readonly source: ResolvedRestoreSource; readonly preview: RestorePreview; readonly hereVersion: string | null }
  | { readonly kind: 'running'; readonly progress: ProgressView };

function jobErrorMessage(error: unknown, stepText: (job: Job) => string, fallback: string, rollbackText: string): string {
  if (error instanceof Refusal && error.payload && typeof error.payload === 'object' && 'stepCode' in error.payload) {
    const job = error.payload as Job;
    if (job.stepCode === 'job.rollbackFailed') return rollbackText;
    if (job.stepCode === 'job.dataInUse') return stepText(job);
  }
  if (error instanceof Refusal || error instanceof Error) return error.message || fallback;
  return fallback;
}

/** Every way of putting other data in place, from whichever screen asked. */
export function RestoreHost({ children }: { children: ReactNode }) {
  const { t, fail, preferences, csrfToken, status, call, refresh, follow, stepText } = useManager();
  const { ask, say } = useTalk();
  const summaryResource = useResource('summary');
  const saverResource = useResource('saver');
  const locale = preferences.locale;
  const saving = saverResource?.saver.enabled === true;

  const [features, setFeatures] = useState<AppFeatures | null>(null);
  const [state, setState] = useState<SheetState>({ kind: 'idle' });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [merge, setMerge] = useState(false);
  const [anyway, setAnyway] = useState(false);
  const [trim, setTrim] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [browserUploading, setBrowserUploading] = useState(false);
  const [lastReplaced, setLastReplaced] = useState<ReplacedSummary | null>(() => readLastReplaced());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const resumeStoreRef = useRef(new Map<string, string>());
  // Synchronous guards so no double-click or race can start two restores at once.
  const runningRef = useRef(false);
  const checkingUndoRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const previewSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    let live = true;
    void appFeatures().then((answer) => { if (live) setFeatures(answer); });
    return () => { live = false; mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!browserUploading) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [browserUploading]);

  const uploadMessages = useMemo(
    () => ({ fail, failed: t('restoring.uploadFailed'), proxyPage: t('restoring.proxyPage') }),
    [fail, t],
  );

  const refreshAfterRestore = useCallback(() => {
    refresh('summary', 'kept', 'snapshots', 'health', 'profiles', 'r2', 'installations', 'config', 'startup', 'online');
  }, [refresh]);

  const runUndo = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setState({
      kind: 'running',
      progress: { title: t('restoring.undoing'), percent: 0, step: null, canCancel: false, canceling: false },
    });
    setSheetOpen(true);
    try {
      const started = await call<{ jobId?: string }>('POST', '/api/v1/backups/kept/restore');
      if (!started.jobId) { say(t('kit.failed')); return; }
      activeJobIdRef.current = started.jobId;
      const finished = await follow(started.jobId, (next) => {
        if (!mountedRef.current) return;
        setState((current) => current.kind === 'running'
          ? { kind: 'running', progress: { ...current.progress, percent: next.progress, step: stepText(next) } }
          : current);
      });
      refreshAfterRestore();
      if (finished.state === 'succeeded') say(t('restoring.undone'));
      else if (finished.state === 'canceled') say(t('restoring.canceled'));
    } catch (error: unknown) {
      say(jobErrorMessage(error, stepText, t('kit.failed'), t('restoring.rollbackFailed')));
    } finally {
      activeJobIdRef.current = null;
      runningRef.current = false;
      if (mountedRef.current) { setState({ kind: 'idle' }); setSheetOpen(false); }
    }
  }, [call, follow, refreshAfterRestore, say, stepText, t]);

  const requestUndo = useCallback((known?: KeptData | null) => {
    if (runningRef.current || checkingUndoRef.current) return;
    const askOrRun = (kept: KeptData | null): void => {
      const confirm = selectUndoConfirm(kept, t);
      if (confirm) {
        ask({
          title: confirm.title,
          text: confirm.body,
          act: confirm.act,
          onYes: () => { void runUndo(); },
        });
        return;
      }
      void runUndo();
    };
    if (known?.changedSince === true) {
      askOrRun(known);
      return;
    }
    checkingUndoRef.current = true;
    void call<{ kept: KeptData | null }>('GET', '/api/v1/backups/kept')
      .then((payload) => parseKeptResponse(payload))
      .catch(() => known ?? null)
      .then((fresh) => {
        if (!mountedRef.current) return;
        askOrRun(fresh);
      })
      .finally(() => { checkingUndoRef.current = false; });
  }, [ask, call, runUndo, t]);

  const openReadySheet = useCallback((source: ResolvedRestoreSource, preview: RestorePreview, hereVersion: string | null = null) => {
    setMerge(defaultMergeFor(source));
    setAnyway(false);
    setTrim(false);
    setState({ kind: 'ready', source, preview, hereVersion });
    setSheetOpen(true);
  }, []);

  /** Follow a restore job that is already running on the server (e.g. after reload). */
  const attachToRunningJob = useCallback((job: Job) => {
    if (runningRef.current) { setSheetOpen(true); return; }
    runningRef.current = true;
    activeJobIdRef.current = job.id;
    const title = t('restoring.use');
    setState({
      kind: 'running',
      progress: { title, percent: job.progress, step: stepText(job), canCancel: true, canceling: false },
    });
    setSheetOpen(true);
    void (async () => {
      try {
        const finished = await follow(job.id, (next) => {
          if (!mountedRef.current) return;
          setState((current) => current.kind === 'running'
            ? { kind: 'running', progress: { ...current.progress, percent: next.progress, step: stepText(next) } }
            : current);
        });
        refreshAfterRestore();
        if (finished.state === 'canceled') say(t('restoring.canceled'));
        else if (finished.state === 'succeeded') {
          const kept = parseKeptResponse(await call<{ kept: KeptData | null }>('GET', '/api/v1/backups/kept').catch(() => null));
          say(t('restoring.done', { name: title }), kept ? { undo: () => requestUndo(kept) } : undefined);
        }
      } catch (error: unknown) {
        say(jobErrorMessage(error, stepText, t('kit.failed'), t('restoring.rollbackFailed')));
      } finally {
        activeJobIdRef.current = null;
        runningRef.current = false;
        if (mountedRef.current) { setState({ kind: 'idle' }); setSheetOpen(false); }
      }
    })();
  }, [call, follow, refreshAfterRestore, requestUndo, say, stepText, t]);

  /** Guard entry points against concurrent operations; re-open sheet if we own the active one. */
  const ensureIdleOrReopen = useCallback((): boolean => {
    if (runningRef.current || state.kind === 'running' || state.kind === 'uploading') {
      setSheetOpen(true);
      return false;
    }
    if (status?.operation) {
      if (status.operation.kind === 'restore') attachToRunningJob(status.operation);
      else say(t('restoring.busy'));
      return false;
    }
    return true;
  }, [attachToRunningJob, say, state.kind, status?.operation, t]);

  const open = useCallback((source: RestoreSource) => {
    if (!ensureIdleOrReopen()) return;
    const seq = ++previewSeqRef.current;
    const title = restoreTitle(source, t, locale);
    setState({ kind: 'loading', title });
    setSheetOpen(true);
    const request = buildPreviewRequest(source);
    void (async () => {
      try {
        const payload = await call<RestorePreview & { readonly hereVersion?: string | null }>('POST', request.path, request.body);
        if (!mountedRef.current || previewSeqRef.current !== seq) return;
        if (!isRestorePreview(payload)) {
          setState({ kind: 'idle' }); setSheetOpen(false); say(t('kit.failed')); return;
        }
        openReadySheet(source, payload, typeof payload.hereVersion === 'string' ? payload.hereVersion : null);
      } catch (error: unknown) {
        if (!mountedRef.current || previewSeqRef.current !== seq) return;
        setState({ kind: 'idle' });
        setSheetOpen(false);
        say(error instanceof Refusal ? error.message : t('kit.failed'));
      }
    })();
  }, [call, ensureIdleOrReopen, locale, openReadySheet, say, t]);

  const runAppImport = useCallback(async (source: ImportSource) => {
    if (runningRef.current) { setSheetOpen(true); return; }
    runningRef.current = true;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const title = source === 'termux' ? t('restoring.fromTermux') : t('restoring.use');
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    setState({
      kind: 'uploading',
      progress: { title, percent: null, step: t('restoring.reading'), slowNote: null, canCancel: true, canceling: false },
    });
    setSheetOpen(true);
    try {
      const ended = await importZipFromApp(csrfToken, (event) => {
        if (!mountedRef.current) return;
        if (event.state === 'picked') {
          const pickedTitle = source === 'termux' ? title : (event.name || title);
          const step = t('restoring.opening', { name: event.name || title });
          setState({
            kind: 'uploading',
            progress: { title: pickedTitle, percent: null, step, slowNote: null, canCancel: true, canceling: false },
          });
          clearTimeout(slowTimer);
          slowTimer = setTimeout(() => {
            if (!mountedRef.current) return;
            setState((current) => current.kind === 'uploading'
              ? { kind: 'uploading', progress: { ...current.progress, slowNote: t('restoring.openSlow') } }
              : current);
          }, IMPORT_OPEN_SLOW_MS);
          return;
        }
        if (event.state !== 'progress') return;
        clearTimeout(slowTimer);
        if (event.total > 0 && event.sent >= event.total) {
          setState((current) => current.kind === 'uploading'
            ? { kind: 'uploading', progress: { ...current.progress, percent: 100, step: t('restoring.checkingFile'), slowNote: null } }
            : current);
          return;
        }
        const total = Math.max(event.total, event.sent, 1);
        const percent = event.total > 0 ? Math.round((event.sent / total) * 100) : null;
        const step = event.total > 0
          ? t('restoring.uploading', { sent: formatSize(event.sent, locale), total: formatSize(total, locale) })
          : t('restoring.reading');
        setState((current) => current.kind === 'uploading'
          ? { kind: 'uploading', progress: { ...current.progress, percent, step, slowNote: null } }
          : current);
      }, controller.signal, source);
      if (!mountedRef.current) return;
      if (!ended || ended.state === 'canceled' || ended.state === 'picked' || ended.state === 'progress') {
        setState({ kind: 'idle' }); setSheetOpen(false); return;
      }
      if (ended.state === 'failed') {
        setState({ kind: 'idle' }); setSheetOpen(false);
        const known = ended.code ? TERMUX_FAILURES[ended.code] : undefined;
        say(known
          ? t(known)
          : ended.status !== undefined && ended.body !== undefined
            ? apiErrorFromText(ended.body, ended.status, t('restoring.uploadFailed'), fail, t('restoring.proxyPage'))
            : t('restoring.uploadFailed'));
        return;
      }
      let payload: (RestorePreview & { readonly backup?: BackupManifest }) | { readonly error?: { readonly message?: string } };
      try {
        payload = JSON.parse(ended.body) as (RestorePreview & { readonly backup?: BackupManifest }) | { readonly error?: { readonly message?: string } };
      } catch {
        setState({ kind: 'idle' }); setSheetOpen(false);
        say(apiErrorFromText(ended.body, ended.status, t('restoring.uploadFailed'), fail, t('restoring.proxyPage')));
        return;
      }
      if (ended.status < 200 || ended.status >= 300 || !isRestorePreview(payload) || !payload.backup) {
        setState({ kind: 'idle' }); setSheetOpen(false);
        say(fail.body(payload, t('kit.failed')));
        return;
      }
      if (source === 'termux') answerTermuxOffer(false);
      openReadySheet({ kind: 'uploaded', archive: payload.backup, fromTermux: source === 'termux' }, payload);
    } catch (error: unknown) {
      if (!mountedRef.current) return;
      setState({ kind: 'idle' }); setSheetOpen(false);
      if (!(error instanceof StoppedError)) say(error instanceof Error ? error.message : t('restoring.uploadFailed'));
    } finally {
      clearTimeout(slowTimer);
      uploadAbortRef.current = null;
      runningRef.current = false;
    }
  }, [csrfToken, fail, locale, openReadySheet, say, t]);

  const handleFileChosen = useCallback(async (file: File) => {
    const problem = validateZipFile(file);
    if (problem) {
      say(t(problem === 'empty' ? 'restoring.emptyFile' : 'restoring.notZip'));
      return;
    }
    if (!ensureIdleOrReopen()) return;
    const seq = ++previewSeqRef.current;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setState({ kind: 'loading', title: file.name });
    setSheetOpen(true);

    // Try stream inspection first so the user sees the comparison before uploading gigabytes.
    try {
      const outcome = await inspectStreamZip(file, csrfToken, uploadMessages, { signal: controller.signal });
      if (!mountedRef.current || previewSeqRef.current !== seq) {
        if (outcome.kind === 'ready') void cancelStreamPreview(outcome.uploadId, csrfToken);
        return;
      }
      if (outcome.kind === 'ready') {
        uploadAbortRef.current = null;
        openReadySheet({ kind: 'stream', file, uploadId: outcome.uploadId }, outcome.preview);
        return;
      }
      if (outcome.kind === 'invalid_zip') {
        uploadAbortRef.current = null;
        setState({ kind: 'idle' }); setSheetOpen(false);
        say(fail.of('invalid_archive', null, t('restoring.notZip')));
        return;
      }
      if (outcome.kind === 'error') {
        uploadAbortRef.current = null;
        setState({ kind: 'idle' }); setSheetOpen(false);
        say(outcome.message);
        return;
      }
      // Stream route unavailable on an older server: fall back to resumable chunked upload.
      if (saving) {
        uploadAbortRef.current = null;
        setState({ kind: 'idle' }); setSheetOpen(false);
        say(t('restoring.uploadFailed'));
        return;
      }
    } catch (error: unknown) {
      uploadAbortRef.current = null;
      if (!mountedRef.current || previewSeqRef.current !== seq) return;
      setState({ kind: 'idle' }); setSheetOpen(false);
      if (!(error instanceof StoppedError)) say(error instanceof Error ? error.message : t('kit.failed'));
      return;
    }

    runningRef.current = true;
    setBrowserUploading(true);
    setState({
      kind: 'uploading',
      progress: { title: file.name, percent: 0, step: t('restoring.reading'), canCancel: true, canceling: false },
    });
    try {
      const result = await uploadZipChunked({
        file,
        csrfToken,
        messages: uploadMessages,
        signal: controller.signal,
        resumeStore: resumeStoreRef.current,
        onBytes: (sent, total) => {
          if (!mountedRef.current) return;
          setState((current) => current.kind === 'uploading'
            ? {
              kind: 'uploading',
              progress: {
                ...current.progress,
                percent: Math.round((sent / Math.max(total, 1)) * 100),
                step: t('restoring.uploading', { sent: formatSize(sent, locale), total: formatSize(total, locale) }),
              },
            }
            : current);
        },
        onFinishing: () => {
          if (!mountedRef.current) return;
          setBrowserUploading(false);
          setState((current) => current.kind === 'uploading'
            ? { kind: 'uploading', progress: { ...current.progress, percent: 100, step: t('restoring.checkingFile') } }
            : current);
        },
      });
      if (!mountedRef.current) return;
      openReadySheet({ kind: 'uploaded', archive: result.backup, fromTermux: false }, result.preview);
    } catch (error: unknown) {
      if (!mountedRef.current) return;
      setState({ kind: 'idle' }); setSheetOpen(false);
      if (error instanceof StoppedError) say(t('restoring.canceled'));
      else say(error instanceof Error ? error.message : t('restoring.uploadFailed'));
    } finally {
      uploadAbortRef.current = null;
      runningRef.current = false;
      setBrowserUploading(false);
    }
  }, [csrfToken, ensureIdleOrReopen, fail, locale, openReadySheet, saving, say, t, uploadMessages]);

  const onFileInputChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void handleFileChosen(file);
  }, [handleFileChosen]);

  const pickZip = useCallback(() => {
    if (!ensureIdleOrReopen()) return;
    if (features?.importZip === true && !saving) {
      void runAppImport('zip');
      return;
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  }, [ensureIdleOrReopen, features?.importZip, runAppImport, saving]);

  const openTermuxGuide = useCallback(() => {
    if (!ensureIdleOrReopen()) return;
    setState({ kind: 'termuxGuide' });
    setSheetOpen(true);
  }, [ensureIdleOrReopen]);

  const pickTermux = useMemo(
    () => (features?.termux === true && !saving ? openTermuxGuide : null),
    [features?.termux, openTermuxGuide, saving],
  );

  const readyView = useMemo(() => {
    if (state.kind !== 'ready') return null;
    return selectRestoreView({
      source: state.source,
      preview: state.preview,
      hereVersion: state.hereVersion,
      summary: summaryResource?.summary ?? null,
      merge,
      anyway,
      trim,
      saving,
      settingsOffer: status?.settingsOffer ?? null,
      t,
      locale,
    });
  }, [anyway, locale, merge, saving, state, status?.settingsOffer, summaryResource?.summary, t, trim]);

  const confirmRestore = useCallback(async () => {
    if (runningRef.current || state.kind !== 'ready' || !readyView || !readyView.canSubmit) return;
    runningRef.current = true;
    setSubmitting(true);
    const { source } = state;
    const mode: RestoreMode = readyView.fresh ? 'replace' : (merge ? 'merge' : 'replace');
    const request = buildRestoreRequest(source, { mode, force: anyway, trim });
    const title = readyView.title;
    const doneMessage = readyView.doneMessage;
    const restoreSettingsAfter = readyView.shouldRestoreSettings;

    setState({
      kind: 'running',
      progress: { title, percent: null, step: t('restoring.reading'), canCancel: true, canceling: false },
    });
    let jobId: string | null = null;
    try {
      const started = await call<{ jobId?: string; job?: Job }>('POST', request.path, request.body);
      if (!started.jobId) throw new Refusal(t('kit.failed'), null, 0, started);
      jobId = started.jobId;
      activeJobIdRef.current = jobId;
      if (started.job && mountedRef.current) {
        setState({
          kind: 'running',
          progress: { title, percent: started.job.progress, step: stepText(started.job), canCancel: true, canceling: false },
        });
      }

      let streamError: unknown = null;
      if (source.kind === 'stream') {
        const controller = new AbortController();
        uploadAbortRef.current = controller;
        setBrowserUploading(true);
        try {
          await streamZipChunks({
            file: source.file,
            uploadId: source.uploadId,
            jobId,
            csrfToken,
            messages: uploadMessages,
            signal: controller.signal,
            onBytes: (sent, total) => {
              if (!mountedRef.current) return;
              setState((current) => current.kind === 'running'
                ? {
                  kind: 'running',
                  progress: {
                    ...current.progress,
                    percent: Math.round((sent / Math.max(total, 1)) * 100),
                    step: t('restoring.uploading', { sent: formatSize(sent, locale), total: formatSize(total, locale) }),
                  },
                }
                : current);
            },
            onWaitJob: (job) => {
              if (!mountedRef.current) return;
              setState((current) => current.kind === 'running'
                ? { kind: 'running', progress: { ...current.progress, percent: job.progress, step: stepText(job) } }
                : current);
            },
          });
        } catch (error: unknown) {
          streamError = error;
          await call('POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`).catch(() => undefined);
        } finally {
          uploadAbortRef.current = null;
          setBrowserUploading(false);
        }
      }

      const finished = await follow(jobId, (job) => {
        if (!mountedRef.current || streamError !== null) return;
        setState((current) => current.kind === 'running'
          ? { kind: 'running', progress: { ...current.progress, percent: job.progress, step: stepText(job) } }
          : current);
      });
      if (streamError) throw streamError;

      if (finished.state === 'canceled') {
        refreshAfterRestore();
        say(t('restoring.canceled'));
        return;
      }

      // Only report done after the restore job actually succeeded.
      if (restoreSettingsAfter) {
        await call('POST', '/api/v1/r2/settings/restore', { passwords: true, schedules: true }).catch(() => null);
      }
      const kept = parseKeptResponse(await call<{ kept: KeptData | null }>('GET', '/api/v1/backups/kept').catch(() => null));
      const nextReplaced: ReplacedSummary = { keptAt: kept?.keptAt ?? null, from: title };
      setLastReplaced(nextReplaced);
      writeLastReplaced(nextReplaced);
      refreshAfterRestore();
      say(doneMessage, kept ? { undo: () => requestUndo(kept) } : undefined);
    } catch (error: unknown) {
      if (source.kind === 'stream' && !jobId) void cancelStreamPreview(source.uploadId, csrfToken);
      refreshAfterRestore();
      if (error instanceof StoppedError) say(t('restoring.canceled'));
      else say(jobErrorMessage(error, stepText, t('kit.failed'), t('restoring.rollbackFailed')));
    } finally {
      activeJobIdRef.current = null;
      uploadAbortRef.current = null;
      runningRef.current = false;
      setBrowserUploading(false);
      setSubmitting(false);
      if (mountedRef.current) { setState({ kind: 'idle' }); setSheetOpen(false); }
    }
  }, [anyway, call, csrfToken, follow, locale, merge, readyView, refreshAfterRestore, requestUndo, say, state, stepText, t, trim, uploadMessages]);

  const cancelRunning = useCallback(() => {
    setState((current) => {
      if (current.kind === 'running') return { kind: 'running', progress: { ...current.progress, canceling: true } };
      if (current.kind === 'uploading') return { kind: 'uploading', progress: { ...current.progress, canceling: true } };
      return current;
    });
    uploadAbortRef.current?.abort();
    const jobId = activeJobIdRef.current;
    if (jobId) {
      void call('POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`).catch((error: unknown) => {
        // 409 means it already finished or passed the point of cancellation.
        if (error instanceof Refusal && error.status === 409) return;
        if (!mountedRef.current) return;
        setState((current) => current.kind === 'running'
          ? { kind: 'running', progress: { ...current.progress, canceling: false } }
          : current);
      });
    }
  }, [call]);

  const closeSheet = useCallback(() => {
    // Closing the sheet never cancels running work; it keeps running in RestoreHost.
    if (state.kind === 'running' || state.kind === 'uploading') {
      setSheetOpen(false);
      return;
    }
    if (state.kind === 'ready' && state.source.kind === 'stream') {
      void cancelStreamPreview(state.source.uploadId, csrfToken);
    }
    if (state.kind === 'loading') {
      previewSeqRef.current += 1;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    }
    setState({ kind: 'idle' });
    setSheetOpen(false);
  }, [csrfToken, state]);

  const api = useMemo<Restore>(
    () => ({ open, undo: requestUndo, pickZip, pickTermux, lastReplaced }),
    [lastReplaced, open, requestUndo, pickZip, pickTermux],
  );

  return <RestoreContext.Provider value={api}>
    {children}
    <input
      ref={fileInputRef}
      type="file"
      accept=".zip,application/zip"
      style={{ display: 'none' }}
      tabIndex={-1}
      aria-hidden="true"
      onChange={onFileInputChange}
    />
    {sheetOpen && state.kind === 'termuxGuide' ? (
      <TermuxGuideSheet
        t={t}
        guideSrc={locale === 'vi' ? termuxGuideVi : termuxGuideEn}
        onClose={closeSheet}
        onStart={() => { setState({ kind: 'idle' }); void runAppImport('termux'); }}
      />
    ) : null}
    {sheetOpen && state.kind === 'loading' ? (
      <RestoreProgressSheet
        t={t}
        progress={{ title: state.title, percent: null, step: t('restoring.reading'), canCancel: false, canceling: false }}
        onClose={closeSheet}
        onCancel={closeSheet}
      />
    ) : null}
    {sheetOpen && (state.kind === 'uploading' || state.kind === 'running') ? (
      <RestoreProgressSheet
        t={t}
        progress={state.progress}
        onClose={closeSheet}
        onCancel={cancelRunning}
      />
    ) : null}
    {sheetOpen && state.kind === 'ready' && readyView ? (
      <RestoreCompareSheet
        t={t}
        locale={locale}
        view={readyView}
        merge={merge}
        onMergeChange={setMerge}
        anyway={anyway}
        onAnywayChange={setAnyway}
        trim={trim}
        onTrimChange={setTrim}
        submitting={submitting}
        onClose={closeSheet}
        onConfirm={() => { void confirmRestore(); }}
      />
    ) : null}
  </RestoreContext.Provider>;
}
