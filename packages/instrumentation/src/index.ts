import { fileURLToPath, pathToFileURL } from 'node:url';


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
