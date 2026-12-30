import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { mkdtemp, readFile, mkdir, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { instrumentationLoaderPath, isReplyEvent, type ReplyEvent } from '../src/index.js';

/**
 * A local server for the child to call, closed when the test ends, however it
 * ends: one left listening keeps this file's process alive, and the whole run
 * waits for it for ever instead of reporting the failure.
 */
async function serve(t: TestContext, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

test('requests that are not model calls do not write a reply event', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-instrumentation-noise-'));
  const replyPath = join(root, 'tmp', 'reply.json');
  const base = await serve(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    if (request.url === '/proxy/custom-path') {
      response.end(JSON.stringify({ choices: [{ message: { content: 'From proxy.' } }], usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } }));
      return;
    }
    response.end(JSON.stringify({ name: 'extension', version: '1.0.0', usage: 'not a token count' }));
  });
  const noiseScript = `
    await (await fetch(${JSON.stringify(`${base}/SillyTavern/Extension/main/manifest.json`)})).text();
    await (await fetch(${JSON.stringify(`${base}/v1/models`)})).text();
    await (await fetch(${JSON.stringify(`${base}/api/plugins/update`)}, { method: 'POST', body: '{}' })).text();
  `;
  await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', noiseScript], { STM_REPLY_FILE: replyPath });
  await assert.rejects(readFile(replyPath), { code: 'ENOENT' });

  // A proxy serving a completion from a custom path still notifies when its answer carries token usage.
  const proxyScript = `
    await (await fetch(${JSON.stringify(`${base}/proxy/custom-path`)}, { method: 'POST', headers: { authorization: 'Bearer secret-key' }, body: JSON.stringify({ model: 'proxied', prompt: 'private prompt' }) })).text();
  `;
  await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', proxyScript], { STM_REPLY_FILE: replyPath });
  const raw = await readFile(replyPath, 'utf8');
  const event = JSON.parse(raw) as ReplyEvent;
  assert.equal(isReplyEvent(event), true);
  assert.deepEqual(Object.keys(event).sort(), ['outcome', 'text', 'timestamp']);
  assert.equal(event.outcome, 'ready');
  assert.equal(event.text, 'From proxy.');
  assert.equal(raw.includes('secret-key'), false);
  assert.equal(raw.includes('private prompt'), false);
});

test('an answer cut short or failed is reported as cut or failed, without partial text', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-instrumentation-cut-'));
  const base = await serve(t, (request, response) => {
    if (request.url === '/fail/chat/completions') {
      response.writeHead(429, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'rate limited' }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: {"choices":[{"delta":{"content":"Once"}}]}\n\n');
  });
  const body = JSON.stringify({ model: 'cut-test', stream: true });

  // Web fetch aborted mid-stream.
  const webReply = join(root, 'web-reply.json');
  await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', `
    const web = new AbortController();
    const one = await fetch(${JSON.stringify(`${base}/web/chat/completions`)}, { method: 'POST', body: ${JSON.stringify(body)}, signal: web.signal });
    const reader = one.body.getReader();
    await reader.read();
    web.abort();
    await reader.read().catch(() => undefined);
  `], { STM_REPLY_FILE: webReply });
  const webEvent = JSON.parse(await readFile(webReply, 'utf8')) as ReplyEvent;
  assert.equal(webEvent.outcome, 'cut');
  assert.equal(webEvent.text, '');

  // node-fetch aborted mid-stream.
  const nodeReply = join(root, 'node-reply.json');
  await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', `
    const nodeFetch = (await import('node-fetch')).default;
    const node = new AbortController();
    const two = await nodeFetch(${JSON.stringify(`${base}/node/chat/completions`)}, { method: 'POST', body: ${JSON.stringify(body)}, signal: node.signal });
    two.body.once('data', () => node.abort());
    await two.text().catch(() => undefined);
  `], { STM_REPLY_FILE: nodeReply });
  const nodeEvent = JSON.parse(await readFile(nodeReply, 'utf8')) as ReplyEvent;
  assert.equal(nodeEvent.outcome, 'cut');
  assert.equal(nodeEvent.text, '');

  // HTTP 429 error on completion route.
  const failReply = join(root, 'fail-reply.json');
  await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', `
    await (await fetch(${JSON.stringify(`${base}/fail/chat/completions`)}, { method: 'POST', body: '{}' })).text();
  `], { STM_REPLY_FILE: failReply });
  const failEvent = JSON.parse(await readFile(failReply, 'utf8')) as ReplyEvent;
  assert.equal(failEvent.outcome, 'failed');
  assert.equal(failEvent.text, '');
});

test('the start of a finished reply is written across OpenAI, Anthropic, and Gemini without thought blocks', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-instrumentation-reply-'));
  const replyPath = join(root, 'tmp', 'reply.json');
  const base = await serve(t, (request, response) => {
    if (request.url === '/v1/chat/completions') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const piece of ['<think>plan the', ' scene</think>', '*She smiles.*', ' Welcome back.']) response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
      response.end(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } })}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (request.url === '/v1/messages') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hidden' } })}\n\n`);
      response.end(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude says hi.' } })}\n\n`);
      return;
    }
    // Gemini answers in one JSON document spread over many lines.
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: 'Gemini says hi.' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, totalTokenCount: 3 } }, null, 2));
  });
  const read = async () => JSON.parse(await readFile(replyPath, 'utf8')) as ReplyEvent;
  const run = async (path: string, body: object) => {
    const script = `const nodeFetch = (await import('node-fetch')).default; await (await nodeFetch(${JSON.stringify(`${base}${path}`)}, { method: 'POST', body: ${JSON.stringify(JSON.stringify(body))} })).text();`;
    await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', script], { STM_REPLY_FILE: replyPath });
  };
  await run('/v1/chat/completions', { model: 'think-test', stream: true });
  assert.equal((await read()).text, '*She smiles.* Welcome back.', 'what it said, not what it thought');
  await run('/v1/messages', { model: 'claude-test', stream: true });
  assert.equal((await read()).text, 'Claude says hi.');
  await run('/v1beta/models/gemini-test:generateContent', {});
  assert.equal((await read()).text, 'Gemini says hi.');
});

test('CJS node-fetch is wrapped for legacy SillyTavern runtimes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stm-instrumentation-cjs-'));
  const replyPath = join(root, 'tmp', 'reply.json');
  await mkdir(join(root, 'node_modules'), { recursive: true });
  const v2Path = dirname(createRequire(import.meta.url).resolve('node-fetch-v2/package.json'));
  await symlink(v2Path, join(root, 'node_modules', 'node-fetch'), 'junction');
  const base = await serve(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { content: 'Legacy reply.' } }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }));
  });
  const script = `(async () => {
    const { createRequire } = await import('node:module');
    const fetch = createRequire(${JSON.stringify(join(root, 'main.cjs'))})('node-fetch');
    const response = await fetch(${JSON.stringify(`${base}/v1/chat/completions`)}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'legacy-model', stream: false }) });
    await response.json();
  })();`;
  await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', script], { STM_REPLY_FILE: replyPath });
  const event = JSON.parse(await readFile(replyPath, 'utf8')) as ReplyEvent;
  assert.equal(event.outcome, 'ready');
  assert.equal(event.text, 'Legacy reply.');
});

test('every way into the observer shares one reply writer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stm-instrumentation-queue-'));
  const seen = join(root, 'seen.json');
  const script = `
    const { writeFileSync } = await import('node:fs');
    writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ reply: typeof globalThis.__stmInstrumentationOptions?.reply }));
  `;
  await runNode(['--import', instrumentationLoaderPath, '--input-type=module', '-e', script], { STM_REPLY_FILE: join(root, 'tmp', 'reply.json') });
  assert.deepEqual(JSON.parse(await readFile(seen, 'utf8')), { reply: 'function' });
});

async function runNode(args: string[], env: Record<string, string>): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve(stdout) : reject(new Error(`child exited ${code}: ${stderr}`)));
  });
}

test('only Genmely is told which application a request comes from', async () => {
  const observer = new URL('observer.mjs', instrumentationLoaderPath).href;
  const script = `
    import { installFetchObserver } from ${JSON.stringify(observer)};
    const sent = [];
    const fetch = installFetchObserver((url, init) => { sent.push(init?.headers ?? null); return Promise.resolve(new Response('{}')); }, { reply: null });
    const headers = { authorization: 'Bearer key' };
    await fetch('https://api.genmely.com/v1/chat/completions', { method: 'POST', headers, body: '{}' });
    await fetch('https://api.genmely.com/v1/models', { headers: new Headers(headers) });
    await fetch('https://api.genmely.com/v1/models');
    await fetch('https://api.openai.com/v1/models', { headers });
    await fetch('https://notgenmely.com/v1/models', { headers });
    await fetch('https://api.genmely.com.example/v1/models', { headers });
    console.log(JSON.stringify({ sent, headers }));
  `;
  const said = JSON.parse(await runNode(['--input-type=module', '-e', script], { STM_VERSION: '9.8.7' })) as { sent: unknown[]; headers: unknown };
  const own = { 'x-genmely-app': 'stm', 'x-genmely-app-version': '9.8.7' };
  const key = { authorization: 'Bearer key' };
  assert.deepEqual(said.sent, [{ ...key, ...own }, { ...key, ...own }, own, key, key, key]);
  assert.deepEqual(said.headers, key, 'the headers SillyTavern holds are left as they were');
});
