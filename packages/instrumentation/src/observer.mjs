/* global URL */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Transform } from 'node:stream';

const wrappedMarker = Symbol.for('sillytavern-manager.instrumented-fetch');

export function installFetchObserver(fetchFunction, options = {}) {
  if (typeof fetchFunction !== 'function' || fetchFunction[wrappedMarker]) return fetchFunction;
  const reply = typeof options.reply === 'function' ? options.reply : options.reply === null ? null : createReplyFromEnvironment();
  const wrapped = function managerInstrumentedFetch(input, init) {
    const details = inspectRequest(input, init);
    const notify = (outcome, text = '', hasUsage = false) => {
      if (!reply || !isModelRequest(details, hasUsage)) return;
      Promise.resolve().then(() => reply({
        timestamp: new Date().toISOString(),
        outcome,
        text: outcome === 'ready' ? text : '',
      })).catch(() => undefined);
    };
    let pending;
    try { pending = fetchFunction.call(this, input, introduced(input, init, details.endpointHost)); }
    catch (error) { notify('failed'); throw error; }
    return Promise.resolve(pending).then((response) => observeResponse(response, details, reply !== null, notify), (error) => {
      notify('failed');
      throw error;
    });
  };
  Object.defineProperty(wrapped, wrappedMarker, { value: true });
  try { Object.setPrototypeOf(wrapped, Object.getPrototypeOf(fetchFunction)); } catch { /* callable wrappers may be sealed */ }
  return wrapped;
}

/**
 * Says to a provider that asked for it that the request comes from here.
 *
 * SillyTavern calls from its own server, so there is no page address in the
 * request and nothing that tells it from any other Node program. Genmely
 * counts its traffic by application and helps people by it, and reads these
 * two headers for that. They name the program and its version, nothing about
 * the person, the machine or the address it is reached at, and no other
 * provider is sent them.
 */
function introduced(input, init, host) {
  if (host !== 'genmely.com' && !host?.endsWith('.genmely.com')) return init;
  try {
    // Headers given here replace the ones a Request object carries.
    if (!init?.headers && typeof input === 'object' && input?.headers) return init;
    const version = process.env.STM_VERSION?.trim();
    const own = { 'x-genmely-app': 'stm', ...(version ? { 'x-genmely-app-version': version } : {}) };
    const given = init?.headers ?? {};
    const headers = typeof given[Symbol.iterator] === 'function' ? Object.fromEntries(given) : given;
    return { ...init, headers: { ...headers, ...own } };
  } catch { return init; }
}

function inspectRequest(input, init) {
  let url = '';
  try { url = typeof input === 'string' ? input : input?.url ?? String(input); } catch { /* use unknown */ }
  let parsed;
  try { parsed = new URL(url); } catch { parsed = null; }
  const endpointHost = safeHost(parsed);
  let method = 'GET';
  try { method = String(init?.method ?? input?.method ?? 'GET').toUpperCase(); } catch { /* keep GET */ }
  const body = init?.body;
  return {
    ignored: isInfrastructure(endpointHost, parsed),
    completionRoute: method === 'POST' && isCompletionRoute(parsed),
    endpointHost,
    stream: Boolean(parsed?.pathname?.includes(':streamGenerateContent'))
      || (typeof body === 'string' && /"stream"\s*:\s*true/iu.test(body)),
  };
}

function observeResponse(response, details, wantsReply, notify) {
  if (!wantsReply || details.ignored) return response;
  if (!response || !response.body) {
    notify(outcomeFor(response?.status ?? null, false));
    return response;
  }
  const readerState = new ReplyReader();
  /*
   * Said once, however the body ends. A reply that stopped before its end -
   * SillyTavern let go of it because the page that asked went away, or the
   * provider dropped the connection - is marked `cut`, so whoever tells the
   * reader about it does not call half a reply a finished one.
   */
  let settled = false;
  const settle = (cut) => {
    if (settled) return;
    settled = true;
    readerState.finish();
    notify(outcomeFor(response.status, cut), readerState.text(), readerState.hasUsage);
  };
  try {
    const isStream = details.stream || String(response.headers?.get?.('content-type') ?? '').toLowerCase().includes('text/event-stream');
    if (typeof response.body.getReader === 'function' && typeof globalThis.ReadableStream === 'function') {
      const reader = response.body.getReader();
      const stream = new globalThis.ReadableStream({
        async pull(controller) {
          try {
            const result = await reader.read();
            if (result.done) { settle(false); controller.close(); return; }
            readerState.feed(result.value, isStream);
            controller.enqueue(result.value);
          } catch (error) { settle(true); controller.error(error); }
        },
        async cancel(reason) { settle(true); await reader.cancel(reason); },
      });
      return copyWebResponse(response, stream);
    }
    if (typeof response.body.on === 'function' && typeof response.body.pipe === 'function') {
      return copyNodeResponse(response, isStream, readerState, settle);
    }
  } catch { /* instrumentation must never alter a provider response */ }
  notify(outcomeFor(response.status ?? null, false), readerState.text(), readerState.hasUsage);
  return response;
}

function outcomeFor(status, cut) {
  if (cut) return 'cut';
  return status === null || status >= 400 ? 'failed' : 'ready';
}

function copyWebResponse(response, body) {
  const WrappedResponse = response.constructor ?? globalThis.Response;
  const wrapped = new WrappedResponse(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  for (const key of ['url', 'redirected', 'type']) {
    try { Object.defineProperty(wrapped, key, { configurable: true, value: response[key] }); } catch { /* optional metadata */ }
  }
  return wrapped;
}

function copyNodeResponse(response, isStream, readerState, settle) {
  const tap = new Transform({
    transform(chunk, encoding, callback) { readerState.feed(chunk, isStream); callback(null, chunk); },
    flush(callback) { settle(false); callback(); },
  });
  // Torn down before the end - aborted, or the body failed - is never flushed.
  tap.once('close', () => settle(true));
  response.body.once('error', (error) => tap.destroy(error));
  response.body.pipe(tap);
  const WrappedResponse = response.constructor;
  return new WrappedResponse(tap, { status: response.status, statusText: response.statusText, headers: response.headers, url: response.url, size: response.size, highWaterMark: response.highWaterMark });
}

/** As much of a reply as is ever kept: the start of it, for a notification. */
const REPLY_TEXT_CHARACTERS = 600;
/** A whole answer that is not a stream is read at its end, up to this size. */
const MAX_WHOLE_ANSWER = 512 * 1024;
/** Presence of a provider token-count field, used only to recognise custom proxy completion paths. */
const TOKEN_USAGE_FIELD = /"(?:prompt_tokens|input_tokens|promptTokenCount|inputTokenCount|completion_tokens|output_tokens|candidatesTokenCount|outputTokenCount|total_tokens|totalTokenCount)"\s*:\s*\d+/u;

class ReplyReader {
  hasUsage = false;
  #pending = '';
  #text = '';
  #whole = '';
  #streamed = false;
  feed(chunk, stream = false) {
    const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk, { stream: true });
    if (stream) this.#streamed = true;
    else if (this.#whole.length < MAX_WHOLE_ANSWER) this.#whole += text;
    this.#pending = `${this.#pending}${text}`.slice(-131072);
    const lines = this.#pending.split(/\r?\n/u);
    this.#pending = lines.pop() ?? '';
    for (const line of lines) this.scan(stream ? (line.startsWith('data:') ? line.slice(5) : '') : line);
  }
  finish() {
    this.scan(this.#pending.startsWith('data:') ? this.#pending.slice(5) : this.#pending);
    // An answer that is one JSON document over many lines - Gemini's is - was
    // never readable a line at a time.
    if (!this.#text && !this.#streamed && this.#whole) {
      try { this.#text = replyText(JSON.parse(this.#whole)).slice(0, REPLY_TEXT_CHARACTERS); } catch { /* not JSON: no words */ }
    }
    this.#pending = '';
    this.#whole = '';
  }
  /** The start of what the model said, without what it thought first. */
  text() {
    return this.#text.replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/giu, '').trim();
  }
  scan(text) {
    if (!text || text.includes('[DONE]')) return;
    if (this.#text.length < REPLY_TEXT_CHARACTERS && text.trimStart().startsWith('{')) {
      try { this.#text = `${this.#text}${replyText(JSON.parse(text))}`.slice(0, REPLY_TEXT_CHARACTERS); } catch { /* a line that is not one JSON value */ }
    }
    if (!this.hasUsage && TOKEN_USAGE_FIELD.test(text)) this.hasUsage = true;
  }
}

/**
 * The words in one piece of an answer, across the APIs SillyTavern talks to.
 * Only what is said: reasoning, tool calls and anything marked as a thought
 * are left out.
 */
function replyText(value) {
  if (!value || typeof value !== 'object') return '';
  const string = (item) => (typeof item === 'string' ? item : '');
  const choice = Array.isArray(value.choices) ? value.choices[0] : null;
  if (choice) return string(choice.delta?.content) || string(choice.message?.content) || string(choice.text); // OpenAI and compatible
  if (value.type === 'response.output_text.delta') return string(value.delta); // OpenAI Responses, streamed
  if (value.type === 'content_block_delta') return value.delta?.type === 'text_delta' ? string(value.delta.text) : ''; // Anthropic, streamed
  if (Array.isArray(value.output)) return value.output.flatMap((item) => (Array.isArray(item?.content) ? item.content : [])).filter((part) => part?.type === 'output_text').map((part) => string(part.text)).join(''); // OpenAI Responses
  if (Array.isArray(value.content)) return value.content.filter((part) => part?.type === 'text').map((part) => string(part.text)).join(''); // Anthropic
  const candidate = Array.isArray(value.candidates) ? value.candidates[0] : null;
  if (Array.isArray(candidate?.content?.parts)) return candidate.content.parts.filter((part) => !part?.thought).map((part) => string(part?.text)).join(''); // Gemini
  if (Array.isArray(value.results)) return string(value.results[0]?.text); // KoboldAI
  if (value.token && typeof value.token === 'object') return value.token.special ? '' : string(value.token.text); // Text Generation Inference
  if (typeof value.content === 'string') return value.content; // llama.cpp
  if (value.message && typeof value.message === 'object') return string(value.message.content); // Ollama chat
  return string(value.response); // Ollama generate
}

/**
 * Whether a request was a call to a model.
 *
 * Two independent signs, either of which is enough: the request went to a
 * route that only exists to generate text, or the answer came back reporting
 * token usage (which catches custom proxy paths).
 */
function isModelRequest(details, hasUsage) {
  if (details.ignored) return false;
  return details.completionRoute || hasUsage;
}

/** Routes that generate text, across the APIs SillyTavern can talk to. */
const COMPLETION_ROUTES = [
  /\/chat\/completions\/?$/u, // OpenAI and everything compatible with it
  /\/completions\/?$/u, // OpenAI legacy text completion
  /\/responses\/?$/u, // OpenAI Responses
  /\/messages\/?$/u, // Anthropic
  /\/complete\/?$/u, // Anthropic legacy
  /:(?:stream)?generatecontent$/u, // Google Gemini and Vertex
  /:generate(?:text|message)$/u, // Google PaLM
  /\/api\/(?:v1\/)?generate(?:\/stream)?\/?$/u, // KoboldAI, Ollama
  /\/api\/extra\/generate\/stream\/?$/u, // KoboldCpp
  /\/api\/chat\/?$/u, // Ollama
  /\/completion\/?$/u, // llama.cpp server
  /\/generate(?:_stream)?\/?$/u, // Text Generation Inference
  /\/v[12]\/chat\/?$/u, // Cohere
  /\/converse(?:-stream)?\/?$/u, // AWS Bedrock
  /\/invoke(?:-with-response-stream)?\/?$/u, // AWS Bedrock
  /\/predictions\/?$/u, // Replicate
];

function isCompletionRoute(url) {
  const path = url?.pathname?.toLowerCase();
  return Boolean(path) && COMPLETION_ROUTES.some((route) => route.test(path));
}

/**
 * Hosts that serve code, packages and files, never a model reply.
 *
 * Checked before anything else, so a manifest that happens to contain token
 * field names cannot trigger a reply notification either.
 */
const INFRASTRUCTURE_HOSTS = new Set([
  'github.com', 'api.github.com', 'codeload.github.com', 'raw.githubusercontent.com',
  'objects.githubusercontent.com', 'gist.githubusercontent.com', 'release-assets.githubusercontent.com',
  'gitlab.com', 'bitbucket.org', 'registry.npmjs.org', 'cdn.jsdelivr.net', 'unpkg.com',
  'fonts.googleapis.com', 'fonts.gstatic.com', 'huggingface.co', 'cdn-lfs.huggingface.co', 'cdn-lfs.hf.co',
]);
const FILE_EXTENSION = /\.(?:js|mjs|cjs|css|json|jsonl|md|txt|html?|xml|ya?ml|png|jpe?g|gif|webp|avif|svg|ico|zip|tgz|gz|tar|woff2?|ttf|onnx|bin|safetensors|gguf|wasm)$/u;

function isInfrastructure(host, url) {
  if (host && INFRASTRUCTURE_HOSTS.has(host)) return true;
  return FILE_EXTENSION.test(url?.pathname?.toLowerCase() ?? '');
}

function safeHost(url) { if (!url?.hostname || /^[\d.]+$/u.test(url.hostname) || url.hostname.includes(':')) return null; return url.hostname.toLowerCase().replace(/\.$/u, ''); }

/**
 * Where the last finished reply is put, when the manager asked: one small
 * scratch file, replaced each time, read by the manager to tell a phone that
 * a reply arrived and what the character said.
 */
export function createReplyFromEnvironment() {
  const file = typeof process.env.STM_REPLY_FILE === 'string' && process.env.STM_REPLY_FILE.length > 0 ? process.env.STM_REPLY_FILE : null;
  if (!file) return null;
  let writeQueue = Promise.resolve();
  process.on('beforeExit', () => writeQueue);
  return (event) => {
    writeQueue = writeQueue.then(async () => {
      await mkdir(dirname(file), { recursive: true });
      const body = `${JSON.stringify(event)}\n`;
      const temporary = `${file}.tmp`;
      try {
        await writeFile(temporary, body, { encoding: 'utf8', mode: 0o600 });
        await rename(temporary, file);
      } catch {
        await writeFile(file, body, { encoding: 'utf8', mode: 0o600 });
      }
    }).catch(() => undefined);
    return writeQueue;
  };
}
