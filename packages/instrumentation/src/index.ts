import { fileURLToPath, pathToFileURL } from 'node:url';
import type { UsageEvent } from '../../contracts/src/index.js';

export type { UsageEvent };

export const instrumentationLoaderPath = pathToFileURL(fileURLToPath(new URL('./loader.mjs', import.meta.url))).href;

export type ReplyOutcome = 'ready' | 'cut' | 'failed';

/** Minimal completion event written by the SillyTavern fetch observer for reply notifications. */
export interface ReplyEvent {
  readonly timestamp: string;
  readonly outcome: ReplyOutcome;
  readonly text: string;
}

export function isReplyEvent(value: unknown): value is ReplyEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return typeof event.timestamp === 'string'
    && event.timestamp.length > 0
    && (event.outcome === 'ready' || event.outcome === 'cut' || event.outcome === 'failed')
    && typeof event.text === 'string';
}

/** Kept minimal for packages/telemetry until telemetry is removed. */
export function isUsageEvent(value: unknown): value is UsageEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return event.schemaVersion === 1
    && typeof event.timestamp === 'string'
    && typeof event.provider === 'string'
    && (typeof event.completionSource === 'string' || event.completionSource === null || event.completionSource === undefined)
    && (typeof event.model === 'string' || event.model === null)
    && (typeof event.endpointHost === 'string' || event.endpointHost === null)
    && typeof event.stream === 'boolean'
    && (typeof event.maxTokens === 'number' || event.maxTokens === null)
    && (typeof event.inputTokens === 'number' || event.inputTokens === null)
    && (typeof event.outputTokens === 'number' || event.outputTokens === null)
    && (typeof event.totalTokens === 'number' || event.totalTokens === null)
    && (typeof event.cacheReadTokens === 'number' || event.cacheReadTokens === null || event.cacheReadTokens === undefined)
    && (typeof event.cacheWriteTokens === 'number' || event.cacheWriteTokens === null || event.cacheWriteTokens === undefined)
    && (typeof event.reasoningTokens === 'number' || event.reasoningTokens === null || event.reasoningTokens === undefined)
    && (typeof event.status === 'number' || event.status === null)
    && (event.cut === undefined || typeof event.cut === 'boolean')
    && typeof event.durationMs === 'number'
    && Number.isFinite(event.durationMs);
}
