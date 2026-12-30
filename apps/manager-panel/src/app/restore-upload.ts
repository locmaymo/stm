/**
 * Chunked and streamed ZIP upload primitives with retry, server-side cancel,
 * and resume after a dropped network connection.
 */
import type { BackupManifest, Job, RestorePreview } from '../../../../packages/contracts/src/index.js';
import type { Fail } from '../i18n.js';
import { apiFetch } from '../session.js';
import { centralDirectoryOffset, ZIP_TAIL_SEARCH_BYTES } from '../zip-tail.js';

export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
export const UPLOAD_RETRIES = 5;
export const UPLOAD_RETRY_FIRST_MS = 1000;

/** Thrown when the user cancels the upload themselves (not an error to report). */
export class StoppedError extends Error {
  public constructor() {
    super('stopped');
    this.name = 'StoppedError';
  }
}

/** What a failed chunk should say, in the reader's language. */
export interface UploadMessages {
  readonly fail: Fail;
  readonly failed: string;
  readonly proxyPage: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type SleepLike = (ms: number, signal?: AbortSignal) => Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Turn a non-OK response body (JSON refusal, proxy JSON, or HTML error page) into a sentence. */
export function apiErrorFromText(text: string, status: number, fallback: string, fail: Fail, proxyHtml: string): string {
  try {
    const payload: unknown = JSON.parse(text);
    const proxyMessage = isRecord(payload) && typeof payload.Message === 'string' ? payload.Message : null;
    return fail.body(payload, proxyMessage ?? `${fallback} (HTTP ${status})`);
  } catch {
    return /<!doctype\s+html|<html[\s>]/iu.test(text) ? proxyHtml : `${fallback} (HTTP ${status})`;
  }
}

/** Abortable delay so Cancel wakes a retry backoff immediately. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * Send one chunk with exponential backoff on transient failures or network drops.
 * Stops immediately when `signal` aborts.
 */
export async function uploadChunkWithRetry(
  url: string,
  body: Blob,
  headers: HeadersInit,
  messages: UploadMessages,
  options: {
    readonly signal?: AbortSignal;
    readonly fetchImpl?: FetchLike;
    readonly sleep?: SleepLike;
    readonly retries?: number;
    readonly firstDelayMs?: number;
  } = {},
): Promise<unknown> {
  const {
    signal,
    fetchImpl = apiFetch,
    sleep = abortableSleep,
    retries = UPLOAD_RETRIES,
    firstDelayMs = UPLOAD_RETRY_FIRST_MS,
  } = options;
  let lastError = messages.failed;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (signal?.aborted) throw new StoppedError();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body,
        ...(signal ? { signal } : {}),
      });
    } catch (error: unknown) {
      if (signal?.aborted) throw new StoppedError();
      lastError = error instanceof Error && error.message ? error.message : lastError;
      if (attempt === retries) throw new Error(lastError);
      await sleep(firstDelayMs * 2 ** attempt, signal);
      continue;
    }
    if (response.ok) return await response.json().catch(() => null) as unknown;
    const text = await response.text();
    lastError = apiErrorFromText(text, response.status, messages.failed, messages.fail, messages.proxyPage);
    if (!isRetryableStatus(response.status) || attempt === retries) throw new Error(lastError);
    await sleep(firstDelayMs * 2 ** attempt, signal);
  }
  throw new Error(lastError);
}

/** Fingerprint of a browser File used to resume a dropped chunked upload. */
export function uploadFileKey(file: { readonly name: string; readonly size: number; readonly lastModified?: number }): string {
  return `${file.name}:${file.size}:${file.lastModified ?? 0}`;
}

export type StreamInspectOutcome =
  | { readonly kind: 'ready'; readonly uploadId: string; readonly preview: RestorePreview }
  | { readonly kind: 'invalid_zip' }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'error'; readonly message: string };

/**
 * Inspect a local ZIP before uploading it by sending only its central directory
 * to `POST /api/v1/backups/stream`.
 */
export async function inspectStreamZip(
  file: Blob & { readonly size: number },
  csrfToken: string,
  messages: UploadMessages,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: FetchLike } = {},
): Promise<StreamInspectOutcome> {
  const fetchImpl = options.fetchImpl ?? apiFetch;
  const tailBytes = new Uint8Array(await file.slice(Math.max(0, file.size - ZIP_TAIL_SEARCH_BYTES)).arrayBuffer());
  const offset = centralDirectoryOffset(tailBytes, file.size);
  if (offset === null) return { kind: 'invalid_zip' };
  let response: Response;
  try {
    response = await fetchImpl('/api/v1/backups/stream', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/octet-stream',
        'x-archive-size': String(file.size),
        'x-csrf-token': csrfToken,
      },
      body: file.slice(offset),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error: unknown) {
    if (options.signal?.aborted) throw new StoppedError();
    return { kind: 'error', message: error instanceof Error && error.message ? error.message : messages.failed };
  }
  if (response.status === 404 || response.status === 405 || response.status === 501) {
    return { kind: 'unsupported' };
  }
  const text = await response.text();
  if (!response.ok) {
    return { kind: 'error', message: apiErrorFromText(text, response.status, messages.failed, messages.fail, messages.proxyPage) };
  }
  try {
    const payload = JSON.parse(text) as RestorePreview & { readonly uploadId?: string };
    if (typeof payload.uploadId !== 'string' || !Array.isArray(payload.files)) {
      return { kind: 'error', message: messages.failed };
    }
    return { kind: 'ready', uploadId: payload.uploadId, preview: payload };
  } catch {
    return { kind: 'error', message: messages.failed };
  }
}

/** Release an unstarted server-side stream preview. */
export async function cancelStreamPreview(uploadId: string, csrfToken: string, fetchImpl: FetchLike = apiFetch): Promise<void> {
  await fetchImpl(`/api/v1/backups/stream?uploadId=${encodeURIComponent(uploadId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'x-csrf-token': csrfToken },
  }).catch(() => undefined);
}

/**
 * Push a ZIP's chunks into an active streamed restore job.
 * Waits while the server prepares (e.g. stopping SillyTavern or backing up first),
 * reporting server job progress during that wait and byte progress while streaming.
 */
export async function streamZipChunks(options: {
  readonly file: Blob & { readonly size: number };
  readonly uploadId: string;
  readonly jobId: string;
  readonly csrfToken: string;
  readonly messages: UploadMessages;
  readonly signal?: AbortSignal;
  readonly onBytes: (sent: number, total: number) => void;
  readonly onWaitJob?: (job: Job) => void;
  readonly chunkBytes?: number;
  readonly fetchImpl?: FetchLike;
  readonly sleep?: SleepLike;
}): Promise<void> {
  const {
    file,
    uploadId,
    jobId,
    csrfToken,
    messages,
    signal,
    onBytes,
    onWaitJob,
    chunkBytes = UPLOAD_CHUNK_BYTES,
    fetchImpl = apiFetch,
    sleep = abortableSleep,
  } = options;
  for (let index = 0, offset = 0; offset < file.size;) {
    if (signal?.aborted) throw new StoppedError();
    const end = Math.min(file.size, offset + chunkBytes);
    const answer = await uploadChunkWithRetry(
      `/api/v1/backups/stream/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${index}`,
      file.slice(offset, end),
      { 'content-type': 'application/octet-stream', 'x-csrf-token': csrfToken, accept: 'application/json' },
      messages,
      { ...(signal ? { signal } : {}), fetchImpl, sleep },
    ) as { readonly ready?: boolean; readonly done?: boolean } | null;
    if (!answer?.ready) {
      const jobResponse = await fetchImpl(`/api/v1/jobs/${encodeURIComponent(jobId)}`, { credentials: 'same-origin' }).catch(() => null);
      const job = jobResponse?.ok ? await jobResponse.json().catch(() => null) as Job | null : null;
      if (job) {
        onWaitJob?.(job);
        if (job.state !== 'running' && job.state !== 'queued') break;
      }
      continue;
    }
    index += 1;
    offset = end;
    onBytes(end, file.size);
    if (answer.done) break;
  }
}

export interface ChunkedUploadResult {
  readonly preview: RestorePreview;
  readonly backup: BackupManifest;
}

/**
 * Upload a ZIP in chunks to `/api/v1/backups/import/chunk` and finish it into a preview.
 *
 * When a previous upload of the same file was interrupted by a network drop,
 * queries `GET /api/v1/backups/import/chunk?uploadId=...` and resumes from the
 * next missing chunk instead of starting over. Explicit cancellation deletes
 * the partial upload on the server immediately.
 */
export async function uploadZipChunked(options: {
  readonly file: Blob & { readonly name: string; readonly size: number; readonly lastModified?: number };
  readonly csrfToken: string;
  readonly messages: UploadMessages;
  readonly signal?: AbortSignal;
  readonly onBytes: (sent: number, total: number) => void;
  readonly onFinishing?: () => void;
  readonly resumeStore?: Map<string, string>;
  readonly chunkBytes?: number;
  readonly fetchImpl?: FetchLike;
  readonly sleep?: SleepLike;
}): Promise<ChunkedUploadResult> {
  const {
    file,
    csrfToken,
    messages,
    signal,
    onBytes,
    onFinishing,
    resumeStore,
    chunkBytes = UPLOAD_CHUNK_BYTES,
    fetchImpl = apiFetch,
    sleep = abortableSleep,
  } = options;
  const key = uploadFileKey(file);
  let uploadId = resumeStore?.get(key) ?? null;
  let index = 0;
  let offset = 0;

  if (uploadId) {
    const probe = await fetchImpl(`/api/v1/backups/import/chunk?uploadId=${encodeURIComponent(uploadId)}`, {
      credentials: 'same-origin',
    }).catch(() => null);
    if (probe?.ok) {
      const progress = await probe.json().catch(() => null) as { nextIndex?: number; bytes?: number } | null;
      if (
        progress
        && typeof progress.nextIndex === 'number'
        && typeof progress.bytes === 'number'
        && progress.nextIndex >= 0
        && progress.bytes === progress.nextIndex * chunkBytes
        && progress.bytes <= file.size
      ) {
        index = progress.nextIndex;
        offset = progress.bytes;
        if (offset > 0) onBytes(offset, file.size);
      } else {
        uploadId = null;
      }
    } else {
      uploadId = null;
    }
  }

  if (!uploadId) {
    uploadId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    resumeStore?.set(key, uploadId);
  }

  try {
    while (offset < file.size) {
      if (signal?.aborted) throw new StoppedError();
      const end = Math.min(file.size, offset + chunkBytes);
      await uploadChunkWithRetry(
        `/api/v1/backups/import/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${index}`,
        file.slice(offset, end),
        { 'content-type': 'application/octet-stream', 'x-csrf-token': csrfToken, accept: 'application/json' },
        messages,
        { ...(signal ? { signal } : {}), fetchImpl, sleep },
      );
      index += 1;
      offset = end;
      onBytes(end, file.size);
    }

    onFinishing?.();
    const response = await fetchImpl('/api/v1/backups/import/finish', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ uploadId, name: file.name, expectedBytes: file.size }),
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    let payload: (RestorePreview & { readonly backup?: BackupManifest }) | { readonly error?: { readonly message?: string } };
    try {
      payload = JSON.parse(text) as (RestorePreview & { readonly backup?: BackupManifest }) | { readonly error?: { readonly message?: string } };
    } catch {
      throw new Error(apiErrorFromText(text, response.status, messages.failed, messages.fail, messages.proxyPage));
    }
    if (!response.ok || !('files' in payload) || !payload.backup) {
      throw new Error(messages.fail.body(payload, messages.failed));
    }
    resumeStore?.delete(key);
    return { preview: payload, backup: payload.backup };
  } catch (error: unknown) {
    if (error instanceof StoppedError || signal?.aborted) {
      resumeStore?.delete(key);
      await fetchImpl(`/api/v1/backups/import/chunk?uploadId=${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'x-csrf-token': csrfToken },
      }).catch(() => undefined);
      throw new StoppedError();
    }
    throw error;
  }
}
