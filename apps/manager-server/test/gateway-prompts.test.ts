import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { test, type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { AccessGateway } from '../src/gateway.js';
import { PROMPT_ENGINE } from '../src/gateway-prompts-engine.js';
import { PROMPTS_SCRIPT, PROMPTS_SCRIPT_PATH, withPromptsScript } from '../src/gateway-prompts.js';
import type { GatewayReplies } from '../src/gateway-notify.js';
import { hashPassword } from '../src/password.js';

const PASSWORD = 'a-long-enough-password';

interface Piece { readonly v: string; readonly p: boolean }
interface Unit { readonly core: string }
interface Cache { get(key: string): string | undefined; set(key: string, value: string): unknown }
interface Step { readonly gone?: string; readonly typed?: string; readonly text?: string }
interface Engine {
  scan(text: string): Piece[];
  plan(text: string): unknown[];
  missing(lines: unknown[], lang: string, cache: Cache, only?: Record<number, boolean>): Unit[];
  compose(lines: unknown[], lang: string, cache: Cache): { text: string; left: number; lines: Piece[][] };
  translate(units: Unit[], lang: string, options: { cache: Cache; send: (text: string, lang: string) => Promise<string>; wait?: (ms: number) => Promise<void>; stopped?: () => boolean; progress?: (done: number, total: number) => void }): Promise<{ total: number; left: number; stopped: boolean }>;
  writeBack(original: string, shown: string, edited: string, whole?: boolean): { lines: unknown[]; only: Record<number, boolean>; changed: number; build(lang: string, cache: Cache): { text: string; steps: Step[]; left: number } };
  detect(text: string): string;
  cut(text: string): string[];
  fold(text: string): { s: string; map: number[] };
  foldQuery(query: string): string;
  ranges(folded: { s: string; map: number[] }, query: string): Array<[number, number]>;
  snippet(text: string, folded: { s: string; map: number[] }, query: string): Array<{ v: string; hit: boolean }> | null;
}
/** The very text the browser is given, run here. */
const engine = new Function(`return (${PROMPT_ENGINE})()`)() as Engine;
const noWait = async (): Promise<void> => undefined;

/** Every run of prose put in angle quotes, with what stands in for the rest left where it is. */
const mark = (text: string): string => text.split('\n').map((line) => `«${line}»`).join('\n');

async function translated(text: string, send: (text: string, lang: string) => Promise<string>, lang = 'vi', cache: Cache = new Map<string, string>()): Promise<{ text: string; left: number }> {
  const lines = engine.plan(text);
  const result = await engine.translate(engine.missing(lines, lang, cache), lang, { cache, send, wait: noWait });
  return { text: engine.compose(lines, lang, cache).text, left: result.left };
}
const kept = (text: string): string[] => engine.scan(text).filter((piece) => piece.p).map((piece) => piece.v);

const PROMPT = [
  '{{// 作者留言：请勿删除这条注释，否则变量会失效 }}',
  '{{setvar::len::800-1200}}<核心规则>',
  '# 最高指令',
  '当{{char}}与{{user}}对话时，{{char}}必须保持**角色一致**，参考 https://example.com/a?b=1&c=2。',
  '1. 使用<thinking>与</thinking>包裹思考，然后输出`status`。',
  '  - 天气：{{random::晴天::{{getvar::rain}}::大雪}}，对话用“”包裹。',
  '| 时间 | 用24小时制显示{{time}} |',
  '</核心规则><START>',
  '```yaml',
  '状态栏: {{getvar::place}}',
  '```',
  '{{setvar::guide::你是一位经验丰富的小说家，擅长描写人物。',
  '避免使用{{getvar::ban}}之类的陈词滥调。}}{{trim}}',
  '正则 /<thinking>[\\s\\S]*?<\\/thinking>/g 会删除思考内容。',
  '<div class="a" style="x: {{y}}">内容</div> &nbsp; <!-- 给使用者看的说明文字 -->',
  '',
  '如果 a < b，就停止。  ',
].join('\n');

test('what is not prose is cut out of a prompt whole', () => {
  const pieces = kept(PROMPT);
  for (const whole of ['{{setvar::len::800-1200}}', '<核心规则>', '{{char}}', '{{user}}', 'https://example.com/a?b=1&c=2', '<thinking>', '</thinking>', '`status`', '{{random::晴天::{{getvar::rain}}::大雪}}', '“”', '<START>', '```yaml\n状态栏: {{getvar::place}}\n```', '{{setvar::guide::', '{{getvar::ban}}', '}}', '{{trim}}', '/<thinking>[\\s\\S]*?<\\/thinking>/g', '<div class="a" style="x: {{y}}">', '&nbsp;', '<!--', '-->']) assert.ok(pieces.includes(whole), whole);
  assert.equal(engine.scan(PROMPT).map((piece) => piece.v).join(''), PROMPT, 'and nothing is lost in the cutting');
  assert.deepEqual(kept('a < b and c > d, 1/2/2020, and/or, {{never closed'), ['{{'], 'prose that only looks like code is prose');
});

test('a translation has the same lines and, to the byte, everything that is not prose', async () => {
  const asked: string[] = [];
  const made = await translated(PROMPT, async (text) => { asked.push(text); return mark(text); });
  assert.equal(made.left, 0);
  assert.equal(made.text.split('\n').length, PROMPT.split('\n').length);
  assert.deepEqual(kept(made.text), kept(PROMPT));
  assert.ok(made.text.includes('# «最高指令»'), 'a heading stays one');
  assert.ok(made.text.includes('**角色一致**'), 'and bold stays bold');
  assert.ok(made.text.includes('1. «使用<thinking>'), 'a number stays in front');
  assert.ok(made.text.endsWith('  '), 'and the spaces at the end where they were');
  const sent = asked.join('\n');
  for (const never of ['{{', 'status', 'https:', '状态栏', '[\\s', 'nbsp', '核心规则', '800-1200']) assert.ok(!sent.includes(never), `${never} is not sent`);
});

test('an answer that lost a stand-in is asked for another way, and put together from pieces at the last', async () => {
  const styles: string[] = [];
  const line = '当{{char}}与{{user}}对话时，必须**保持**一致。';
  const second = await translated(line, async (text) => { styles.push(text); return text.includes('[[0]]') ? text.replace('[[0]]', '') : mark(text); });
  assert.equal(styles.length, 2);
  assert.deepEqual(kept(second.text), ['{{char}}', '{{user}}']);
  const never = await translated(line, async (text) => mark(text.replace(/\[\[\d+\]\]|<\/?[bx]\d+\/?>/gu, '')));
  assert.equal(never.left, 0);
  assert.deepEqual(kept(never.text), ['{{char}}', '{{user}}']);
  assert.match(never.text, /\*\*«保持»\*\*/u);
  const doubled = await translated(line, async (text) => text.replace(/(\[\[\d+\]\]|<x\d+\/>)/gu, '$1$1'));
  assert.deepEqual(kept(doubled.text), ['{{char}}', '{{user}}'], 'twice is as wrong as not at all');
});

test('lines that do not come back as many as they went are asked for in halves', async () => {
  const text = Array.from({ length: 8 }, (_, index) => `第${String(index)}条规则`).join('\n');
  let asked = 0;
  const made = await translated(text, async (sent) => { asked += 1; return sent.includes('\n') ? sent.replace('\n', ' ') : mark(sent); });
  assert.equal(made.text, text.split('\n').map((line) => `«${line}»`).join('\n'));
  assert.ok(asked > 8);
});

test('a long prompt goes in pieces Google takes, the same sentence only once', async () => {
  const sentence = '他缓缓地走过长廊，看着{{user}}窗外的雨落在青石板上。';
  const text = `${sentence.repeat(300)}\n${Array.from({ length: 200 }, (_, index) => `第${String(index % 20)}条：${sentence}`).join('\n')}`;
  const sizes: number[] = [];
  let together = 0; let most = 0; const progress: number[] = [];
  const cache = new Map<string, string>(); const lines = engine.plan(text);
  const send = async (sent: string): Promise<string> => { together += 1; most = Math.max(most, together); sizes.push(encodeURIComponent(sent).length); await new Promise((resolve) => { setTimeout(resolve, 2); }); together -= 1; return sent; };
  await engine.translate(engine.missing(lines, 'en', cache), 'en', { cache, send, progress: (done, total) => progress.push(done / total) });
  assert.ok(Math.max(...sizes) <= 16_000, 'short enough for the address an older SillyTavern puts it in');
  assert.ok(most <= 3, 'a few at once');
  assert.equal(progress.at(-1), 1);
  assert.equal(engine.compose(lines, 'en', cache).text.replace(/ /gu, ''), text);
  assert.equal(engine.missing(engine.plan(text), 'en', cache).length, 0, 'and opening it again asks for nothing');
  assert.equal(engine.cut(text.split('\n')[0]!).join(''), text.split('\n')[0]);
});

test('a refusal is waited out, then given up with what was done kept; a missing endpoint is not asked twice', async () => {
  const cache = new Map<string, string>(); const waits: number[] = [];
  const units = engine.missing(engine.plan('第一条规则\n第二条规则'), 'vi', cache);
  let asked = 0;
  await engine.translate(units, 'vi', { cache, wait: async (ms) => { waits.push(ms); }, send: async (text) => { asked += 1; if (asked < 3) throw new Error('HTTP 500'); return mark(text); } });
  assert.equal(asked, 3);
  assert.ok(waits[1]! > waits[0]!, 'longer each time');
  asked = 0;
  await assert.rejects(engine.translate(units, 'ja', { cache, wait: noWait, send: async () => { asked += 1; throw new Error('HTTP 500'); } }), /500/u);
  assert.ok(asked <= 8, 'and not for ever');
  asked = 0;
  await assert.rejects(engine.translate(units, 'ja', { cache, wait: noWait, send: async () => { asked += 1; throw Object.assign(new Error('HTTP 404'), { fatal: true }); } }), /404/u);
  assert.equal(asked, 1);
});

test('stopping keeps what is done and asks for nothing more', async () => {
  const cache = new Map<string, string>(); let stopped = false; let asked = 0;
  const text = Array.from({ length: 400 }, (_, index) => `第${String(index)}条规则`).join('\n');
  const result = await engine.translate(engine.missing(engine.plan(text), 'vi', cache), 'vi', { cache, stopped: () => stopped, send: async (sent) => { asked += 1; stopped = true; return mark(sent); } });
  assert.equal(result.stopped, true);
  assert.ok(asked <= 3);
});

test('writing back translates only the lines that were changed', async () => {
  const cache = new Map<string, string>();
  const shown = engine.compose(engine.plan(PROMPT), 'vi', cache).text;
  const lines = shown.split('\n');
  const at = lines.indexOf('# 最高指令');
  lines[at] = '# Luật {{char}} phải theo';
  lines.splice(at + 2, 1);
  lines.push('Thêm một dòng <mới>.');
  const back = engine.writeBack(PROMPT, shown, lines.join('\n'));
  const sent: string[] = [];
  await engine.translate(engine.missing(back.lines, 'zh-CN', cache, back.only), 'zh-CN', { cache, wait: noWait, send: async (text) => { sent.push(text); return mark(text); } });
  assert.deepEqual(sent.join('\n').split('\n'), ['Luật [[0]] phải theo', 'Thêm một dòng [[0]].']);
  const made = back.build('zh-CN', cache); const was = PROMPT.split('\n');
  const expected = [...was.slice(0, at), '# «Luật {{char}} phải theo»', was[at + 1]!, ...was.slice(at + 3), '«Thêm một dòng <mới>.»'];
  assert.equal(made.text, expected.join('\n'), 'and every other line is the original, to the byte');
  assert.deepEqual(made.steps.map((step) => step.gone === undefined ? 'changed' : 'removed'), ['changed', 'removed', 'changed']);
  const same = engine.writeBack(PROMPT, shown, shown).build('zh-CN', cache);
  assert.deepEqual([same.text, same.steps.length], [PROMPT, 0], 'nothing changed is nothing to do');
});

test('a prompt moved to another language is translated from the original where it was left alone', async () => {
  const cache = new Map<string, string>(); const sent: string[] = [];
  const back = engine.writeBack('第一条规则\n第二条规则', 'Luật một\nLuật hai', 'Luật một\nLuật hai sửa', true);
  await engine.translate(engine.missing(back.lines, 'en', cache, back.only), 'en', { cache, wait: noWait, send: async (text) => { sent.push(text); return mark(text); } });
  assert.deepEqual(sent, ['第一条规则\nLuật hai sửa']);
  assert.equal(back.build('en', cache).text, '«第一条规则»\n«Luật hai sửa»');
});

test('the language of a prompt is told from its prose, not from its code', () => {
  assert.equal(engine.detect('{{char}} <thinking> 当角色说话时'), 'zh-CN');
  assert.equal(engine.detect('當角色說話時，請勿讓對方沒有選擇'), 'zh-TW');
  assert.equal(engine.detect('キャラクターの心理描写を細かく書く'), 'ja');
  assert.equal(engine.detect('캐릭터의 심리를 자세히 묘사한다'), 'ko');
  assert.equal(engine.detect('Luôn trả lời bằng tiếng Việt, đừng lặp lại.'), 'vi');
  assert.equal(engine.detect('Never repeat what the user just said.'), 'en');
  assert.equal(engine.detect('{{setvar::a::1}} 123'), '');
});

test('a search does not mind accents, case or width, and shows what it found in the text itself', () => {
  const find = (text: string, query: string): string[] => engine.ranges(engine.fold(text), engine.foldQuery(query)).map(([from, to]) => text.slice(from, to));
  assert.deepEqual(find('Nhân Vật phụ, NHÂN VẬT chính', 'nhan vat'), ['Nhân Vật', 'NHÂN VẬT']);
  assert.deepEqual(find('Đừng để', 'dung de'), ['Đừng để']);
  assert.deepEqual(find('Nhân vật'.normalize('NFD'), 'Nhân vật').map((found) => found.normalize('NFC')), ['Nhân vật']);
  assert.deepEqual(find('✅文风：古风', '文风'), ['文风']);
  assert.deepEqual(find('ＡＢＣ', 'abc'), ['ＡＢＣ']);
  assert.deepEqual(find('anything', '  '), []);
  const text = `${'x'.repeat(200)}\nMột dòng nói về phong cách viết.\n${'y'.repeat(200)}`;
  const snippet = engine.snippet(text, engine.fold(text), 'phong cach')!;
  assert.deepEqual(snippet.map((part) => part.v), ['Một dòng nói về ', 'phong cách', ' viết.']);
});

test('the script is one a browser can run, in two languages, and never writes HTML', () => {
  assert.doesNotThrow(() => new Function(PROMPTS_SCRIPT));
  assert.ok(PROMPTS_SCRIPT.includes('Tìm trong prompt') && PROMPTS_SCRIPT.includes('Search prompts'));
  assert.doesNotMatch(PROMPTS_SCRIPT, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/u);
  assert.equal(withPromptsScript('<div>{{welcome}}</div>'), null, 'a fragment is not a page');
  const page = withPromptsScript('<html><head><title>x</title></head><body></body></html>')!;
  assert.ok(page.includes(`<script src="${PROMPTS_SCRIPT_PATH}" defer></script></head>`));
  assert.equal(withPromptsScript(page), null, 'and it is put there once');
});

/* ---- behind the door --------------------------------------------------- */

const PAGE = '<!doctype html><html><head><title>SillyTavern</title></head><body></body></html>';

async function door(t: TestContext, options: { promptTools?: () => boolean; replies?: GatewayReplies }): Promise<{ base: string; cookie: string; seen: IncomingMessage[] }> {
  const seen: IncomingMessage[] = [];
  const upstream: Server = createServer((request, response) => { seen.push(request); response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', etag: '"theirs"' }); response.end(PAGE); });
  await new Promise<void>((resolve) => { upstream.listen(0, '127.0.0.1', resolve); });
  const address = upstream.address();
  const gateway = new AccessGateway({ port: 0, targetPort: address && typeof address !== 'string' ? address.port : 0, logger: () => undefined, ...options });
  gateway.setPassword(hashPassword(PASSWORD), false);
  const state = await gateway.start(false);
  t.after(async () => { await gateway.close(); await new Promise<void>((resolve) => { upstream.close(() => resolve()); upstream.closeAllConnections(); }); });
  const base = `http://127.0.0.1:${String(state.port)}`;
  const form = await fetch(`${base}/`, { headers: { accept: 'text/html' } });
  const token = /name="token" value="([^"]+)"/u.exec(await form.text())?.[1] ?? '';
  const signedIn = await fetch(`${base}/__stm/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: form.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ') }, body: new URLSearchParams({ password: PASSWORD, token }).toString() });
  const cookie = signedIn.headers.getSetCookie().map((line) => line.split(';')[0]!).filter((line) => line.startsWith('stm_access=') && line.length > 12).join('; ');
  assert.ok(cookie, 'signed in');
  return { base, cookie, seen };
}
const opening = (cookie: string): Record<string, string> => ({ cookie, accept: 'text/html', 'sec-fetch-dest': 'document', 'accept-encoding': 'gzip', 'if-none-match': '"old"' });

test('the helper is in the page and its script only behind the door', async (t) => {
  const { base, cookie, seen } = await door(t, { promptTools: () => true });
  assert.equal((await fetch(`${base}${PROMPTS_SCRIPT_PATH}`)).status, 401);
  const opened = await fetch(`${base}/`, { headers: opening(cookie) });
  const html = await opened.text();
  assert.ok(html.includes(`<script src="${PROMPTS_SCRIPT_PATH}" defer></script></head>`));
  assert.ok(!html.includes('/__stm/notify.js'), 'and nothing this door was not asked for');
  assert.equal(opened.headers.get('etag'), null);
  assert.equal(Number(opened.headers.get('content-length')), Buffer.byteLength(html));
  assert.equal(seen.at(-1)!.headers['accept-encoding'], undefined);
  assert.equal(seen.at(-1)!.headers['if-none-match'], undefined);
  const before = seen.length;
  const script = await fetch(`${base}${PROMPTS_SCRIPT_PATH}`, { headers: { cookie } });
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /javascript/u);
  assert.equal(await script.text(), PROMPTS_SCRIPT);
  const again = await fetch(`${base}${PROMPTS_SCRIPT_PATH}`, { headers: { cookie, 'if-none-match': script.headers.get('etag') ?? '' } });
  assert.equal(again.status, 304, 'a page opened again does not fetch it again');
  assert.equal((await fetch(`${base}${PROMPTS_SCRIPT_PATH}`, { method: 'POST', headers: { cookie } })).status, 405);
  assert.equal(seen.length, before, 'none of it is SillyTavern’s');
});

test('a door without the helper leaves the page and the path alone, and one with both has both', async (t) => {
  const bare = await door(t, {});
  assert.equal(await (await fetch(`${bare.base}/`, { headers: opening(bare.cookie) })).text(), PAGE);
  assert.equal(await (await fetch(`${bare.base}${PROMPTS_SCRIPT_PATH}`, { headers: { cookie: bare.cookie } })).text(), PAGE, 'it is SillyTavern’s to answer');
  const nothing = async (): Promise<void> => undefined;
  const replies: GatewayReplies = { presence: () => undefined, reply: nothing, expect: () => undefined, publicKey: async () => '', preview: async () => null, setPreview: async () => false, anyone: async () => false, subscribe: nothing, unsubscribe: nothing, revoked: () => undefined };
  const both = await door(t, { promptTools: () => true, replies });
  const html = await (await fetch(`${both.base}/`, { headers: opening(both.cookie) })).text();
  assert.ok(html.includes('/__stm/notify.js') && html.includes(PROMPTS_SCRIPT_PATH));
});

test('the helper waits for SillyTavern however long it takes to come up', () => {
  const node = (): Record<string, unknown> => ({ appendChild: () => undefined, style: {}, classList: { toggle: () => undefined } });
  let next: (() => void) | null = null;
  let waited = 0;
  let asked = 0;
  const page: Record<string, unknown> = {
    document: {
      createElement: node,
      documentElement: { ...node(), lang: 'vi' },
      head: node(),
      // The list is in the page from the start; SillyTavern is what comes late.
      getElementById: (id: string) => { if (id === 'completion_prompt_manager') asked += 1; return id === 'completion_prompt_manager' ? {} : null; },
      addEventListener: () => undefined,
    },
    navigator: { language: 'vi' },
    localStorage: { getItem: () => null, setItem: () => undefined },
    MutationObserver: class { observe(): void { /* nothing to see here */ } disconnect(): void { /* nothing to see here */ } },
    setTimeout: (run: () => void, ms: number) => { next = run; waited += ms; return 1; },
    clearTimeout: () => undefined,
    console,
  };
  page.window = page;
  runInNewContext(PROMPTS_SCRIPT, page);
  while (waited < 20 * 60_000) {
    const run: (() => void) | null = next;
    assert.ok(run, `it stopped looking after ${waited / 1000} s`);
    next = null;
    (run as () => void)();
  }
  const before = asked;
  page.SillyTavern = { getContext: () => ({}) };
  (next as unknown as () => void)();
  assert.ok(asked > before + 1, 'and puts its tools in once SillyTavern is there');
});

test('turned off, the helper is gone from the next page and back when turned on', async (t) => {
  let on = false;
  const { base, cookie } = await door(t, { promptTools: () => on });
  assert.equal(await (await fetch(`${base}/`, { headers: opening(cookie) })).text(), PAGE);
  on = true;
  assert.ok((await (await fetch(`${base}/`, { headers: opening(cookie) })).text()).includes(PROMPTS_SCRIPT_PATH));
});

test('window.stmPrompts exposes list, translate, parallel read, diff preview, and apply without auto-saving', async () => {
  const promptData = [
    { identifier: 'main', name: 'Main Prompt', content: 'Write next reply for {{char}}.', marker: false, enabled: true },
    { identifier: 'style', name: '文风', content: '注重感官细节。\n不要重复句式。', marker: false, enabled: true },
    { identifier: 'off1', name: 'Disabled One', content: 'Keep short.', marker: false, enabled: false },
  ];
  let editOpened = 0;
  let saveClicked = 0;
  let inputEvents = 0;
  const area = {
    value: '',
    disabled: false,
    dispatchEvent: (event: { type: string }) => { if (event.type === 'input') inputEvents += 1; return true; },
  };
  const saveBtn = {
    dataset: { pmPrompt: '' },
    click: () => { saveClicked += 1; },
  };
  const popup = {
    classList: { contains: (cls: string) => cls === 'openDrawer' && saveBtn.dataset.pmPrompt !== '' },
  };
  const makeRow = (id: string, enabled: boolean) => ({
    dataset: { pmIdentifier: id },
    classList: { contains: (cls: string) => cls === 'completion_prompt_manager_prompt_disabled' && !enabled },
    querySelector: (sel: string) => sel === '.prompt-manager-edit-action'
      ? {
        click: () => {
          editOpened += 1;
          const found = promptData.find((p) => p.identifier === id);
          area.value = found?.content ?? '';
          saveBtn.dataset.pmPrompt = id;
        },
      }
      : null,
  });
  const listEl = {
    querySelectorAll: () => promptData.map((p) => makeRow(p.identifier, p.enabled)),
  };
  const byId: Record<string, unknown> = {
    completion_prompt_manager_list: listEl,
    completion_prompt_manager_popup: popup,
    completion_prompt_manager_popup_entry_form_prompt: area,
    completion_prompt_manager_popup_entry_form_save: saveBtn,
  };
  const node = (): Record<string, unknown> => ({ appendChild: () => undefined, style: {}, classList: { toggle: () => undefined } });
  const fetched: Array<{ url: string; body: { text: string; lang: string } }> = [];
  const page: Record<string, unknown> = {
    document: {
      createElement: node,
      documentElement: { ...node(), lang: 'vi' },
      head: node(),
      getElementById: (id: string) => byId[id] ?? null,
      addEventListener: () => undefined,
    },
    navigator: { language: 'vi' },
    localStorage: { getItem: () => null, setItem: () => undefined },
    MutationObserver: class { observe(): void { /* stub */ } disconnect(): void { /* stub */ } },
    AbortController,
    Event,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    console,
    fetch: async (url: string, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? '{}') as { text: string; lang: string };
      fetched.push({ url, body });
      const out = body.text.split('\n').map((line) => `[${body.lang}] ${line}`).join('\n');
      return { ok: true, status: 200, text: async () => out };
    },
  };
  page.window = page;
  runInNewContext(PROMPTS_SCRIPT, page);

  interface StmPromptsApi {
    ready(): boolean;
    lang(): string;
    langs(): Array<{ code: string; name: string }>;
    open(): Promise<void>;
    list(opts?: { query?: string; filter?: string }): Array<{ id: string; name: string; nameTr: string; translated: boolean; on: boolean }>;
    read(id: string): { id: string; content: string; contentTr: string; translated: boolean; pairs: Array<{ original: string; translated: string }> } | null;
    translate(what: string, opts?: { id?: string }): { stop(): void; done: Promise<{ error?: string; left: number; total: number }> };
    previewEdit(id: string, opts: { base: string; shown: string; edited: string; targetLang?: string }): { stop(): void; done: Promise<{ ok: boolean; text?: string; steps?: unknown[]; unchanged?: boolean; stale?: boolean }> };
    applyEdit(id: string, opts: { base?: string; text: string }): { ok: boolean; previous?: string; stale?: boolean; unavailable?: boolean };
    restoreEdit(id: string, text: string): { ok: boolean };
  }
  const api = page.stmPrompts as StmPromptsApi;
  assert.ok(api, 'window.stmPrompts is exposed');
  assert.equal(api.ready(), false, 'not ready before SillyTavern loads');

  // Now SillyTavern comes up.
  page.SillyTavern = {
    getContext: () => ({
      chatCompletionSettings: { prompts: promptData },
      getRequestHeaders: () => ({ 'content-type': 'application/json' }),
    }),
  };
  assert.equal(api.ready(), true);
  assert.equal(api.lang(), 'vi');
  assert.ok(api.langs().some((l) => l.code === 'vi'));

  // Listing uses built-in translations and never sends anything to Google Translate.
  const listed = api.list();
  assert.equal(listed.length, 3);
  assert.equal(listed[0]?.nameTr, 'Prompt chính');
  assert.equal(listed[1]?.translated, false);
  assert.equal(fetched.length, 0, 'listing never triggers translation');
  assert.equal(api.list({ filter: 'off' }).length, 1);

  // Translating one prompt sends only on explicit press and populates read().
  const tr = await api.translate('one', { id: 'style' }).done;
  assert.equal(tr.error, undefined);
  assert.ok(fetched.length > 0 && fetched.every((item) => item.url === '/api/translate/google'));
  const read = api.read('style');
  assert.ok(read && read.translated);
  assert.equal(read.pairs.length, 2);
  assert.ok(read.contentTr.includes('[vi] 注重感官细节。'));
  assert.equal(api.list({ query: 'cam giac' }).length, 0);
  assert.equal(api.list({ query: '注重感官' }).length, 1);

  // Preview translates ONLY the edited line back; untouched lines stay byte-for-byte original.
  const callsBeforeEdit = fetched.length;
  const edited = `${read.pairs[0]!.translated}\nTránh lặp lại kiểu câu.`;
  const preview = await api.previewEdit('style', { base: read.content, shown: read.contentTr, edited, targetLang: 'zh-CN' }).done;
  assert.equal(preview.ok, true);
  assert.equal(fetched.length, callsBeforeEdit + 1);
  assert.equal(fetched.at(-1)?.body.text, 'Tránh lặp lại kiểu câu.');
  assert.equal(preview.text, '注重感官细节。\n[zh-CN] Tránh lặp lại kiểu câu.');
  assert.equal(promptData[1]!.content, '注重感官细节。\n不要重复句式。', 'preview never mutates preset');

  // Apply opens SillyTavern's edit form, writes into the box, dispatches input, and NEVER auto-saves.
  const applied = api.applyEdit('style', { base: read.content, text: preview.text! });
  assert.equal(applied.ok, true);
  assert.equal(editOpened, 1);
  assert.equal(area.value, preview.text);
  assert.equal(inputEvents, 1);
  assert.equal(saveClicked, 0, 'never clicks SillyTavern Save automatically');
  assert.equal(promptData[1]!.content, '注重感官细节。\n不要重复句式。', 'never mutates preset directly');

  // Undo restores previous value; stale base is refused.
  assert.equal(api.applyEdit('style', { base: 'something else', text: 'x' }).stale, true);
  assert.equal(api.restoreEdit('style', applied.previous!).ok, true);
  assert.equal(area.value, read.content);
});
