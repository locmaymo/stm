import type { IncomingMessage, ServerResponse } from 'node:http';
import { createGunzip } from 'node:zlib';

/**
 * The requests SillyTavern's page makes to have a reply written.
 *
 * SillyTavern sends nothing back, not even a status, until the provider's
 * first byte has reached it. A reasoning model can take minutes over that,
 * while a hosted reverse proxy in front of this gateway gives up after about
 * two minutes of silence: the reader gets an error page, SillyTavern drops the
 * request, and the provider bills the reply nobody saw.
 */
const GENERATION_PATHS: ReadonlySet<string> = new Set([
  '/api/backends/chat-completions/generate',
  '/api/backends/text-completions/generate',
  '/api/backends/kobold/generate',
  '/api/novelai/generate',
]);

/** A comment, which every event-stream reader skips. */
const STREAM_FRAME = ':\n\n';
/** White space in front of a JSON document, which every JSON reader skips. */
const JSON_FRAME = '\n';
/** An error answer is a sentence or two; anything far larger is not one. */
const MAX_ERROR_BYTES = 256 * 1024;

export function isGenerationRequest(request: IncomingMessage): boolean {
  if ((request.method ?? 'GET').toUpperCase() !== 'POST') return false;
  return GENERATION_PATHS.has((request.url ?? '').split('?', 1)[0] ?? '');
}

export interface GenerationHoldOptions {
  readonly intervalMs: number;
  /** Added to the answer when this has to start it, such as the frame policy. */
  readonly headers: (own: Record<string, string>) => Record<string, string | string[]>;
  /** Sends an event stream on, keeping it alive through its own quiet spells. */
  readonly pipeStream: (upstream: IncomingMessage, response: ServerResponse) => void;
}

/**
 * Keeps a reply's connection alive until SillyTavern has something to say.
 *
 * Nothing happens while SillyTavern answers within one interval: the request
 * is proxied exactly as any other. Past that the answer is started here, as
 * the kind the page asked for, and a byte or two that its reader ignores is
 * sent every interval. The status is already spent by then, so a failure that
 * comes later is told the way a provider tells one halfway through a reply:
 * as an error inside the answer, which the page shows in the same place.
 */
export class GenerationHold {
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private over = false;
  private streaming = false;

  public constructor(request: IncomingMessage, private readonly response: ServerResponse, private readonly options: GenerationHoldOptions) {
    response.once('close', () => this.stop());
    const encoding = (request.headers['content-encoding'] ?? 'identity').toString().trim().toLowerCase();
    if (encoding !== 'identity' && encoding !== 'gzip') return;
    const scan = new StreamFlag();
    const read = (chunk: Buffer): void => scan.feed(chunk);
    // The silence that matters starts once the whole question has been asked.
    const ready = (): void => { this.streaming = scan.streaming; this.schedule(); };
    if (encoding === 'identity') {
      request.on('data', read);
      request.once('end', ready);
      return;
    }
    const plain = createGunzip();
    plain.on('data', read);
    plain.once('end', ready);
    // SillyTavern is sent the same bytes and says what is wrong with them.
    plain.once('error', () => undefined);
    request.on('data', (chunk: Buffer) => { plain.write(chunk); });
    request.once('end', () => { plain.end(); });
  }

  /** Whether the answer was started here, so what SillyTavern says has to fit into it. */
  public get holding(): boolean { return this.started; }

  /** SillyTavern answered. False when nothing was started and the answer can go out as it came. */
  public take(upstream: IncomingMessage): boolean {
    this.stop();
    if (!this.started) return false;
    const status = upstream.statusCode ?? 502;
    const json = (upstream.headers['content-type'] ?? '').toString().toLowerCase().includes('json');
    if (status >= 200 && status < 300 && !(this.streaming && json)) {
      if (this.streaming) this.options.pipeStream(upstream, this.response);
      else {
        upstream.once('error', () => this.response.destroy());
        upstream.once('close', () => { if (!upstream.complete) this.response.destroy(); });
        upstream.pipe(this.response);
      }
      return true;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    upstream.on('data', (chunk: Buffer) => { if (size < MAX_ERROR_BYTES) chunks.push(chunk); size += chunk.length; });
    const finish = (): void => this.tell(Buffer.concat(chunks).toString('utf8'), status);
    upstream.once('end', finish);
    upstream.once('error', finish);
    upstream.once('close', finish);
    return true;
  }

  /** SillyTavern never answered. False when nothing was started here. */
  public fail(message: string): boolean {
    this.stop();
    if (!this.started) return false;
    this.tell(message, 502);
    return true;
  }

  private tell(text: string, status: number): void {
    if (this.response.writableEnded || this.response.destroyed) return;
    const body = JSON.stringify(errorBody(text, status));
    this.response.end(this.streaming ? `data: ${body}\n\n` : body);
  }

  private stop(): void {
    this.over = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.over) return;
    this.timer = setTimeout(() => {
      if (this.over || this.response.destroyed || this.response.writableEnded) return;
      if (!this.started) {
        if (this.response.headersSent) return;
        this.started = true;
        this.response.writeHead(200, this.options.headers({
          'content-type': this.streaming ? 'text/event-stream; charset=utf-8' : 'application/json; charset=utf-8',
          // Left as they are by whatever is in between: a proxy that gathers
          // bytes to compress them would gather these too.
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
        }));
      }
      this.response.write(this.streaming ? STREAM_FRAME : JSON_FRAME);
      this.schedule();
    }, this.options.intervalMs);
    this.timer.unref();
  }
}

/** The error SillyTavern gave, in a shape its page knows how to show. */
function errorBody(text: string, status: number): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && (parsed as { error?: unknown }).error) return parsed;
  } catch { /* not JSON: the words themselves */ }
  return { error: { message: text.trim().slice(0, 2_000) || `HTTP ${status}`, code: status } };
}

/**
 * Whether a request body asks for a stream, read as it goes by.
 *
 * Only the flag is looked for, and nothing but the last few bytes is kept, so
 * a conversation of any length costs no memory. The same words inside a
 * message are escaped in JSON and do not match.
 */
class StreamFlag {
  public streaming = false;
  private tail = '';

  public feed(chunk: Buffer): void {
    if (this.streaming) return;
    const text = this.tail + chunk.toString('latin1');
    this.streaming = /"stream(?:ing)?"\s{0,8}:\s{0,8}true/u.test(text);
    this.tail = text.slice(-48);
  }
}
