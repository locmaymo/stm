import { createHash } from 'node:crypto';
import { PROMPT_ENGINE } from './gateway-prompts-engine.js';

/**
 * The prompt helper, from SillyTavern's side of the door.
 *
 * A community preset is fifty to two hundred prompts, often all in Chinese or
 * English, in a list a phone shows as a narrow column of cut-off names. The
 * door adds this script to the SillyTavern pages it serves, next to the reply
 * script and in the same way: nothing is installed into SillyTavern and no
 * file of it is changed.
 *
 * Over the list of prompts it puts a search that looks in the names and in
 * what the prompts say, and a button that translates both. A prompt can be
 * read with its translation beside it, and edited in the reader's own
 * language: only the lines that were changed are translated back, and they
 * land in SillyTavern's own box, where its own Save still has the last word.
 *
 * Two rules hold throughout. A translation is something shown: none is ever
 * put into a preset, or saved, by itself. And a prompt goes to Google only
 * when somebody presses translate, through SillyTavern's own endpoint for it.
 *
 * SillyTavern draws its list again and again, and other versions draw it
 * differently. What is added to it is added again after each drawing, and
 * where something expected is not there, nothing is added at all.
 *
 * The script sits in a raw template string, so it has no template literals
 * and no backticks of its own. Its text half is gateway-prompts-engine.ts.
 */

export const PROMPTS_SCRIPT_PATH = '/__stm/prompts.js';

/** The page with the helper in it, or null when it is not a page to put it in. */
export function withPromptsScript(html: string): string | null {
  const at = html.search(/<\/head\s*>/iu);
  if (at === -1 || html.includes(PROMPTS_SCRIPT_PATH)) return null;
  return `${html.slice(0, at)}<script src="${PROMPTS_SCRIPT_PATH}" defer></script>${html.slice(at)}`;
}

interface PromptsText {
  readonly search: string;
  readonly clear: string;
  readonly all: string;
  readonly on: string;
  readonly off: string;
  readonly found: string;
  readonly none: string;
  readonly translate: string;
  readonly into: string;
  readonly names: string;
  readonly contents: string;
  readonly showNames: string;
  readonly privacy: string;
  readonly turnOff: string;
  readonly turnOn: string;
  readonly stop: string;
  readonly progress: string;
  readonly read: string;
  readonly both: string;
  readonly translated: string;
  readonly original: string;
  readonly edit: string;
  readonly previous: string;
  readonly next: string;
  readonly close: string;
  readonly left: string;
  readonly failed: string;
  readonly unavailable: string;
  readonly editIn: string;
  readonly help: string;
  readonly helpText: string;
  readonly writeIn: string;
  readonly preview: string;
  readonly replace: string;
  readonly undo: string;
  readonly redo: string;
  readonly replaced: string;
  readonly unchanged: string;
  readonly changes: string;
  readonly removed: string;
  readonly stale: string;
}

const TEXT: Readonly<Record<'en' | 'vi', PromptsText>> = {
  en: {
    search: 'Search prompts',
    clear: 'Clear',
    all: 'All',
    on: 'On',
    off: 'Off',
    found: '{n} found',
    none: 'Nothing found',
    translate: 'Translate',
    into: 'Into',
    names: 'Translate names',
    contents: 'Translate contents',
    showNames: 'Show translated names',
    privacy: 'Prompts are sent to Google only when you press translate.',
    turnOff: 'Turn off prompt tools',
    turnOn: 'Prompt tools',
    stop: 'Stop',
    progress: 'Translating {n}%',
    read: 'Read',
    both: 'Both',
    translated: 'Translation',
    original: 'Original',
    edit: 'Edit',
    previous: 'Previous prompt',
    next: 'Next prompt',
    close: 'Close',
    left: '{n} line(s) could not be translated',
    failed: 'Google Translate did not answer. Try again in a moment.',
    unavailable: 'This SillyTavern version has no Google Translate.',
    editIn: 'Edit in {lang}',
    help: 'Help',
    helpText: 'Edit the translation, then preview. Only the lines you change are translated back; macros such as {{char}} and <tags> stay as they are.',
    writeIn: 'Write back in',
    preview: 'Preview',
    replace: 'Put into prompt',
    undo: 'Undo',
    redo: 'Redo',
    replaced: 'Done. Press SillyTavern’s Save to keep it.',
    unchanged: 'Nothing changed yet.',
    changes: '{n} changed, {k} kept as they were',
    removed: 'removed',
    stale: 'The prompt has changed. Translate it again.',
  },
  vi: {
    search: 'Tìm trong prompt',
    clear: 'Xoá',
    all: 'Tất cả',
    on: 'Bật',
    off: 'Tắt',
    found: '{n} kết quả',
    none: 'Không tìm thấy',
    translate: 'Dịch',
    into: 'Sang',
    names: 'Dịch tên',
    contents: 'Dịch nội dung',
    showNames: 'Hiện tên đã dịch',
    privacy: 'Prompt chỉ được gửi tới Google khi bạn bấm dịch.',
    turnOff: 'Tắt công cụ prompt',
    turnOn: 'Công cụ prompt',
    stop: 'Dừng',
    progress: 'Đang dịch {n}%',
    read: 'Đọc',
    both: 'Cả hai',
    translated: 'Bản dịch',
    original: 'Bản gốc',
    edit: 'Sửa',
    previous: 'Prompt trước',
    next: 'Prompt sau',
    close: 'Đóng',
    left: '{n} dòng chưa dịch được',
    failed: 'Google Translate không trả lời. Hãy thử lại sau ít phút.',
    unavailable: 'Phiên bản SillyTavern này không có Google Translate.',
    editIn: 'Sửa bằng {lang}',
    help: 'Trợ giúp',
    helpText: 'Sửa trên bản dịch rồi bấm Xem trước. Chỉ những dòng bạn sửa mới được dịch ngược; macro như {{char}} và <thẻ> được giữ nguyên.',
    writeIn: 'Viết lại bằng',
    preview: 'Xem trước',
    replace: 'Đưa vào prompt',
    undo: 'Hoàn tác',
    redo: 'Làm lại',
    replaced: 'Xong. Bấm nút Lưu của SillyTavern để giữ lại.',
    unchanged: 'Bạn chưa sửa gì.',
    changes: 'Đổi {n} dòng, giữ nguyên {k} dòng',
    removed: 'đã xoá',
    stale: 'Prompt gốc vừa thay đổi. Hãy dịch lại.',
  },
};

/** What SillyTavern's own prompts are, for names it gives in English only. */
const BUILT_IN_VI: Readonly<Record<string, string>> = {
  'Main Prompt': 'Prompt chính',
  'Auxiliary Prompt': 'Prompt phụ',
  'NSFW Prompt': 'Prompt NSFW',
  'Jailbreak Prompt': 'Prompt jailbreak',
  'Post-History Instructions': 'Chỉ dẫn sau lịch sử chat',
  'Enhance Definitions': 'Tăng cường mô tả nhân vật',
  'World Info (before)': 'World Info (trước nhân vật)',
  'World Info (after)': 'World Info (sau nhân vật)',
  'Persona Description': 'Mô tả persona của bạn',
  'Char Description': 'Mô tả nhân vật',
  'Char Personality': 'Tính cách nhân vật',
  Scenario: 'Bối cảnh',
  'Chat Examples': 'Ví dụ hội thoại',
  'Chat History': 'Lịch sử chat',
};

/*
 * The reading card is given its size outright: on a phone SillyTavern's page
 * is a transformed element of no height, and a box fixed to that has none
 * either.
 */
const PROMPTS_STYLE = String.raw`
.stm-p-bar{position:sticky;top:0;z-index:5;box-sizing:border-box;width:100%;margin:0 0 6px;padding:6px;border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.4));border-radius:10px;background:var(--SmartThemeBlurTintColor,#222);color:var(--SmartThemeBodyColor,#ddd);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);text-align:left}
.stm-p-bar[data-off]{position:static;border:0;padding:0;background:none;-webkit-backdrop-filter:none;backdrop-filter:none;text-align:right}
.stm-p-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.stm-p-row+.stm-p-row{margin-top:6px}
.stm-p-find{position:relative;flex:1 1 130px;min-width:0}
.stm-p-find input.text_pole{width:100%;margin:0;padding-right:34px;min-height:34px;box-sizing:border-box}
.stm-p-find input::-webkit-search-cancel-button{display:none}
.stm-p-find button{position:absolute;right:0;top:0;width:34px;height:100%;padding:0;border:0;background:none;color:inherit;opacity:.7;cursor:pointer}
.stm-p-b.menu_button{display:inline-flex;align-items:center;justify-content:center;gap:6px;width:auto;min-width:0;min-height:34px;height:auto;margin:0;padding:4px 10px;box-sizing:border-box;white-space:nowrap;font:inherit;font-size:.95em;color:inherit}
.stm-p-b.menu_button[disabled]{opacity:.45;pointer-events:none}
.stm-p-b.menu_button.stm-p-go{border-color:var(--SmartThemeQuoteColor,#e18a24)}
.stm-p-chips{display:inline-flex;border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.4));border-radius:8px;overflow:hidden}
.stm-p-chips button{min-height:28px;padding:2px 9px;border:0;background:none;color:inherit;font:inherit;font-size:.88em;opacity:.65;cursor:pointer;white-space:nowrap}
.stm-p-chips button+button{border-left:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.4))}
.stm-p-chips button[aria-pressed=true]{opacity:1;background:rgba(128,128,128,.35)}
.stm-p-say{flex:1 1 60px;min-width:0;text-align:right;font-size:.88em;opacity:.85}
.stm-p-menu{margin-top:6px;padding-top:6px;border-top:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.4));font-size:.95em}
.stm-p-menu label{display:flex;align-items:center;gap:8px;margin:0}
.stm-p-menu small{display:block;margin-top:6px;opacity:.7}
.stm-p-lang.text_pole{flex:1 1 110px;width:auto;min-width:0;max-width:220px;min-height:34px;margin:0}
.stm-p-link{padding:4px 0;border:0;background:none;color:inherit;font:inherit;font-size:.88em;opacity:.65;text-decoration:underline;cursor:pointer}
.stm-p-mark{background:var(--SmartThemeQuoteColor,#e18a24);color:#111;border-radius:2px}
html.stm-p #completion_prompt_manager #completion_prompt_manager_list li.completion_prompt_manager_prompt{grid-template-columns:minmax(0,1fr) auto minmax(34px,auto);column-gap:6px;min-height:40px;box-sizing:border-box}
html.stm-p #completion_prompt_manager #completion_prompt_manager_list li.completion_prompt_manager_prompt .completion_prompt_manager_prompt_name{white-space:normal;overflow-wrap:anywhere;line-height:1.3}
html.stm-p #completion_prompt_manager #completion_prompt_manager_list li.completion_prompt_manager_prompt .prompt_manager_prompt_controls{justify-content:flex-end;gap:3px}
html.stm-p #completion_prompt_manager .prompt_manager_prompt_controls>span:first-child:not([class*=prompt-manager]){display:none!important}
html.stm-p #completion_prompt_manager #completion_prompt_manager_list li.stm-p-title .completion_prompt_manager_prompt_name{font-weight:700;letter-spacing:.02em}
html.stm-p #completion_prompt_manager #completion_prompt_manager_list li.stm-p-hide{display:none}
html.stm-p-busy #completion_prompt_manager .drag-handle{visibility:hidden}
html.stm-p-busy #completion_prompt_manager #completion_prompt_manager_list .completion_prompt_manager_prompt_draggable{cursor:default}
.stm-p-tr{display:block;margin-top:1px;font-size:.92em;opacity:.75;color:var(--SmartThemeBodyColor,#ddd);font-weight:400}
.completion_prompt_manager_prompt_disabled .stm-p-tr{opacity:.4}
.stm-p-hit{grid-column:1/-1;margin-top:4px;padding:4px 6px;border-radius:6px;background:rgba(128,128,128,.14);font-size:.88em;line-height:1.4;overflow-wrap:anywhere;cursor:pointer;text-align:left}
@keyframes stm-p-flash{from{background:rgba(128,128,128,.45)}}
.stm-p-flash{animation:stm-p-flash 1.6s ease-out}
.stm-p-over{position:fixed;top:0;left:0;width:100vw;height:100vh;height:100dvh;z-index:4000;display:flex;align-items:center;justify-content:center;padding:calc(8px + env(safe-area-inset-top)) 8px calc(8px + env(safe-area-inset-bottom));box-sizing:border-box;background:rgba(0,0,0,.6);color:var(--SmartThemeBodyColor,#ddd)}
.stm-p-card{display:flex;flex-direction:column;box-sizing:border-box;width:min(1100px,100%);height:100%;max-height:960px;border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.4));border-radius:12px;background:var(--SmartThemeBlurTintColor,#222);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);overflow:hidden;text-align:left}
.stm-p-head{display:flex;align-items:center;gap:6px;padding:10px 10px 0 14px}
.stm-p-head h3{flex:1;min-width:0;margin:0;font-size:1.1em;line-height:1.3;overflow-wrap:anywhere}
.stm-p-head h3 small{display:block;font-weight:400;font-size:.82em;opacity:.7}
.stm-p-head .stm-p-b.menu_button{width:38px;min-height:38px;padding:0;flex:none}
.stm-p-tools{padding:8px 14px;border-bottom:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.4))}
.stm-p-text{flex:1;overflow:auto;padding:10px 14px 20px;line-height:1.55;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
.stm-p-text p{margin:0;min-height:.8em;white-space:pre-wrap;overflow-wrap:anywhere}
.stm-p-text code{padding:0;border:0;background:none;font:inherit;font-size:.93em;color:var(--SmartThemeQuoteColor,#e18a24);white-space:pre-wrap;overflow-wrap:anywhere}
.stm-p-pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:20px;padding:2px 0}
.stm-p-pair .stm-p-was{opacity:.7}
@media (max-width:760px){.stm-p-box textarea.text_pole{font-size:16px;min-height:max(200px,38vh)}.stm-p-pair{grid-template-columns:minmax(0,1fr);padding:5px 0}.stm-p-pair .stm-p-was{font-size:.88em;opacity:.6}.stm-p-lang.text_pole{max-width:none}}
.stm-p-ed{margin:4px 0}
.stm-p-ed small{display:block;margin-top:4px;opacity:.75}
.stm-p-box{display:flex;flex-direction:column;min-height:0}
.stm-p-box textarea.text_pole{flex:1;width:100%;min-height:200px;box-sizing:border-box}
.stm-p-after{margin:4px 0}
.stm-p-diff{max-height:40vh;overflow:auto;margin:6px 0;padding:6px 10px;border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.4));border-radius:8px;line-height:1.45}
.stm-p-diff p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.stm-p-diff div{padding:5px 0}.stm-p-diff div+div{border-top:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,.25))}
.stm-p-diff .stm-p-typed{font-size:.88em;opacity:.65}
.stm-p-diff s{opacity:.6}
#completion_prompt_manager_popup .completion_prompt_manager_popup_entry_form_control.stm-p-wide{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,1fr);grid-template-rows:auto;column-gap:10px;align-content:start}
.stm-p-wide>:not(textarea):not(.stm-p-box){grid-column:1/-1}
.stm-p-wide>textarea,.stm-p-wide>.stm-p-box{min-height:42vh!important}
.stm-p-in [hidden],.stm-p-in[hidden]{display:none!important}
`;

export const PROMPTS_SCRIPT = String.raw`(function(){
'use strict';
if(window.__stmPrompts)return;window.__stmPrompts=true;
var E=(${PROMPT_ENGINE})();
var TEXT=${JSON.stringify(TEXT)},BUILT_IN=${JSON.stringify({ vi: BUILT_IN_VI })},STYLE=${JSON.stringify(PROMPTS_STYLE)};
var LANGS=['vi','en','zh-CN','zh-TW','ja','ko','id','th','tl','ru','uk','fr','de','es','pt','it','pl','tr','ar','hi'];
function $(id){return document.getElementById(id)}
function load(k){try{return localStorage.getItem(k)}catch(e){return null}}
function locale(){return String(load('language')||document.documentElement.lang||navigator.language||'en').toLowerCase()}
var UI=locale().indexOf('vi')===0?'vi':'en',T=TEXT[UI];
function ownLang(){var l=locale();if(l.indexOf('zh')===0)return/tw|hk|hant/.test(l)?'zh-TW':'zh-CN';var short=l.split(/[-_]/)[0];if(short==='fil')short='tl';return LANGS.indexOf(short)!==-1?short:'en'}
var saved={};try{saved=JSON.parse(load('stm-prompts')||'{}')||{}}catch(e){}
var S={off:saved.off===true,lang:LANGS.indexOf(saved.lang)!==-1?saved.lang:ownLang(),names:saved.names!==false,view:['both','translated','original'].indexOf(saved.view)!==-1?saved.view:'both',query:'',filter:'all'};
function save(){try{localStorage.setItem('stm-prompts',JSON.stringify({off:S.off,lang:S.lang,names:S.names,view:S.view}))}catch(e){}}
function fill(text,values){return text.replace(/\{([a-z]+)\}/g,function(whole,key){return values[key]===undefined?whole:String(values[key])})}
function langName(code){try{return new Intl.DisplayNames([UI],{type:'language'}).of({'zh-CN':'zh-Hans','zh-TW':'zh-Hant',tl:'fil'}[code]||code)}catch(e){return code}}

/* ---- small pieces of page ---------------------------------------------- */

function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
function button(label,icon,act,cls){var b=el('button','menu_button stm-p-b'+(cls?' '+cls:''));b.type='button';if(icon){var i=el('i','fa-solid '+icon);i.setAttribute('aria-hidden','true');b.appendChild(i)}if(label)b.appendChild(el('span','',label));b.addEventListener('click',function(e){e.preventDefault();act(b)});return b}
function iconButton(title,icon,act){var b=button('',icon,act);b.title=title;b.setAttribute('aria-label',title);return b}
function label(b,text){var s=b.querySelector('span');if(s)s.textContent=text}
function row(list){var r=el('div','stm-p-row');list.forEach(function(x){r.appendChild(x)});return r}
function languages(chosen,change){var s=el('select','text_pole stm-p-lang');LANGS.map(function(code){return{code:code,name:langName(code)}}).forEach(function(l){var o=el('option','',l.name);o.value=l.code;s.appendChild(o)});s.value=chosen;s.addEventListener('change',function(){change(s.value)});return s}
/* Text with every match of the search marked, as nodes: never as HTML. */
function marked(parent,text,query){var found=query?E.ranges(folded(text),query,200):[],from=0;found.forEach(function(r){if(r[0]<from)return;parent.appendChild(document.createTextNode(text.slice(from,r[0])));parent.appendChild(el('mark','stm-p-mark',text.slice(r[0],r[1])));from=r[1]});parent.appendChild(document.createTextNode(text.slice(from)))}

/* ---- what has been translated ------------------------------------------ */

/*
 * Kept in this browser, by a hash of the sentence and the language, so a
 * prompt opened again costs nothing. Bounded: the oldest go first.
 */
var MAX_KEPT=6000000,MAX_ENTRIES=12000;
var cache=(function(){var map=new Map(),size=0,db=null,dirty=[],timer=0,version=0,asked=null;
function store(mode){return db.transaction('t',mode).objectStore('t')}
function open(){if(asked)return asked;asked=new Promise(function(done){var r;try{r=indexedDB.open('stm-prompts',1)}catch(e){done();return}
r.onupgradeneeded=function(){r.result.createObjectStore('t')};r.onerror=function(){done()};r.onblocked=function(){done()};
r.onsuccess=function(){db=r.result;try{var all=[],q=store('readonly').openCursor();q.onsuccess=function(){var c=q.result;if(c){all.push([c.key,c.value]);c.continue();return}
all.sort(function(a,b){return a[1].a-b[1].a});all.forEach(function(x){if(!map.has(x[0])){map.set(x[0],x[1].v);size+=x[1].v.length}});version+=1;trim();done()};q.onerror=function(){done()}}catch(e){done()}}});return asked}
function trim(){var gone=[];map.forEach(function(v,k){if(size>MAX_KEPT||map.size-gone.length>MAX_ENTRIES){size-=v.length;gone.push(k)}});gone.forEach(function(k){map.delete(k)});if(db&&gone.length)try{var s=store('readwrite');gone.forEach(function(k){s.delete(k)})}catch(e){}}
function flush(){timer=0;var list=dirty;dirty=[];if(db)try{var s=store('readwrite'),now=Date.now();list.forEach(function(x){s.put({v:x[1],a:now},x[0])})}catch(e){}trim()}
return{open:open,get:function(k){return map.get(k)},set:function(k,v){if(!map.has(k))size+=v.length;map.set(k,v);version+=1;dirty.push([k,v]);if(!timer)timer=setTimeout(flush,400)},version:function(){return version}}})();

function memo(make,max){var map=new Map();return function(key,extra){var k=extra===undefined?key:extra+'\n'+key,v=map.get(k);if(v===undefined){if(map.size>=max)map.clear();v=make(key);map.set(k,v)}return v}}
var folded=memo(E.fold,3000),planned=memo(E.plan,1500);
var composed=memo(function(text){var lines=planned(text);return{missing:E.missing(lines,S.lang,cache).length,made:E.compose(lines,S.lang,cache)}},1500);
/* The translation of a text when all of it is known: {text, lines, left}, or null. */
function known(text){if(!text)return null;var c=composed(text,S.lang+cache.version());return c.missing?null:c.made}
function nameOf(prompt){var name=String(prompt.name||'');var own=BUILT_IN[S.lang]&&BUILT_IN[S.lang][name];if(own)return own;var k=known(name);if(!k||k.text===name)return'';return k.text.charAt(0).toUpperCase()+k.text.slice(1)}
function wantsName(prompt){return!(BUILT_IN[S.lang]&&BUILT_IN[S.lang][prompt.name])&&E.missing(planned(String(prompt.name||'')),S.lang,cache).length>0}
function contentOf(prompt){return prompt&&!prompt.marker&&typeof prompt.content==='string'?prompt.content:''}

/* Nothing while SillyTavern is still putting itself together, which it says by throwing. */
function context(){var t=window.SillyTavern;try{return t&&typeof t.getContext==='function'?t.getContext():null}catch(e){return null}}
/* One job: at most three questions under way, and a way to stop it. */
function job(units,lang,progress){
var stopper=new AbortController(),stopped=false;
function send(text,to){var ctx=context(),one=new AbortController(),timer=setTimeout(function(){one.abort()},60000);stopper.signal.addEventListener('abort',function(){one.abort()});
return fetch('/api/translate/google',{method:'POST',headers:ctx.getRequestHeaders(),body:JSON.stringify({text:text,lang:to}),signal:one.signal}).then(function(r){if(r.ok)return r.text();var e=new Error('HTTP '+r.status);e.fatal=r.status<500&&r.status!==429;e.unavailable=r.status===404;throw e}).finally(function(){clearTimeout(timer)})}
return{stop:function(){stopped=true;stopper.abort()},done:cache.open().then(function(){return E.translate(units,lang,{cache:cache,send:send,stopped:function(){return stopped},progress:function(n,of){progress(of?Math.floor(n*100/of):100)}})}).catch(function(e){if(stopped)return{stopped:true,left:0,total:0};return{error:e&&e.unavailable?T.unavailable:T.failed,left:0,total:0}})}}

/* ---- SillyTavern's prompts ---------------------------------------------- */

var settings=null,importing=false;
function source(){if(settings)return settings;var ctx=context();settings=ctx&&ctx.chatCompletionSettings||null;
/* Older versions do not hand their settings out, but the module has them. */
if(!settings&&ctx&&!importing){importing=true;import('/scripts/openai.js').then(function(m){settings=m.oai_settings||null;if(settings)decorate()},function(){})}
return settings}
function prompts(){var s=source(),map=new Map();if(s&&Array.isArray(s.prompts))s.prompts.forEach(function(p){if(p&&p.identifier!==undefined)map.set(String(p.identifier),p)});return map}
function rows(){var list=$('completion_prompt_manager_list');return list?Array.prototype.slice.call(list.querySelectorAll('li[data-pm-identifier]')):[]}
function isOn(li){return!li.classList.contains('completion_prompt_manager_prompt_disabled')}

/* ---- over the list ------------------------------------------------------ */

var bar=null,ready=false,ui={},running=null,lastSeen='',note='';
function build(){
bar=el('div','stm-p-bar stm-p-in');
var input=ui.input=el('input','text_pole');input.type='search';input.placeholder=T.search;input.setAttribute('aria-label',T.search);input.autocomplete='off';input.spellcheck=false;
var wait=0;input.addEventListener('input',function(){clearTimeout(wait);wait=setTimeout(function(){S.query=input.value;ui.clear.hidden=!input.value;decorate();toTop()},120)});
input.addEventListener('keydown',function(e){e.stopPropagation();if(e.key==='Enter'){e.preventDefault();input.blur()}if(e.key==='Escape'&&input.value){e.preventDefault();clear()}});
ui.clear=el('button','fa-solid fa-xmark');ui.clear.type='button';ui.clear.title=T.clear;ui.clear.setAttribute('aria-label',T.clear);ui.clear.hidden=true;ui.clear.addEventListener('click',clear);
var find=el('div','stm-p-find');find.appendChild(input);find.appendChild(ui.clear);
ui.open=button(T.translate,'fa-language',function(){ui.menu.hidden=!ui.menu.hidden;ui.open.setAttribute('aria-expanded',String(!ui.menu.hidden));note='';decorate()});ui.open.setAttribute('aria-expanded','false');
ui.chips={};var chips=el('div','stm-p-chips');['all','on','off'].forEach(function(f){var b=ui.chips[f]=el('button');b.type='button';b.addEventListener('click',function(){S.filter=f;decorate();toTop()});chips.appendChild(b)});
ui.say=el('div','stm-p-say');ui.say.setAttribute('role','status');
ui.menu=el('div','stm-p-menu');ui.menu.hidden=true;
var into=el('label','',T.into);into.style.flex='1 1 100%';ui.lang=languages(S.lang,function(v){S.lang=v;save();note='';decorate()});into.appendChild(ui.lang);
ui.names=button(T.names,'',function(){S.names=true;save();begin('names')},'stm-p-go');ui.contents=button(T.contents,'',function(){begin('contents')});ui.stop=button(T.stop,'fa-stop',function(){if(running)running.stop()});
var show=el('label'),box=ui.show=el('input');box.type='checkbox';box.checked=S.names;box.addEventListener('change',function(){S.names=box.checked;save();decorate()});show.appendChild(box);show.appendChild(el('span','',T.showNames));
var off=el('button','stm-p-link',T.turnOff);off.type='button';off.addEventListener('click',function(){S.off=true;S.query='';S.filter='all';input.value='';ui.menu.hidden=true;save();decorate()});
ui.menu.appendChild(row([into,ui.names,ui.contents,ui.stop]));ui.menu.appendChild(row([show]));ui.menu.appendChild(el('small','',T.privacy));ui.menu.appendChild(off);
ui.first=row([find,ui.open]);ui.second=row([chips,ui.say]);
ui.back=el('button','stm-p-link',T.turnOn);ui.back.type='button';ui.back.addEventListener('click',function(){S.off=false;save();decorate()});
[ui.first,ui.second,ui.menu,ui.back].forEach(function(x){bar.appendChild(x)})}
/* What was found starts at the top, not wherever the whole list was left. */
function toTop(){var first=rows().filter(function(li){return!li.classList.contains('stm-p-hide')})[0];if(first&&first.getBoundingClientRect().top<bar.getBoundingClientRect().bottom)bar.parentNode.scrollIntoView({block:'start'})}
function clear(){ui.input.value='';S.query='';ui.clear.hidden=true;decorate();var li=lastSeen&&rows().filter(function(r){return r.dataset.pmIdentifier===lastSeen})[0];if(li&&!li.classList.contains('stm-p-hide'))flash(li)}
function flash(li){li.scrollIntoView({block:'center'});li.classList.remove('stm-p-flash');void li.offsetWidth;li.classList.add('stm-p-flash')}

/* Names or contents of every prompt in the preset that are not translated yet. */
function begin(what){if(running)return;var units=[];note='';
cache.open().then(function(){prompts().forEach(function(p){if(what==='names'?wantsName(p):contentOf(p))units=units.concat(E.missing(planned(what==='names'?String(p.name||''):contentOf(p)),S.lang,cache))});
var mine=running=job(units,S.lang,function(n){ui.say.textContent=fill(T.progress,{n:n})});decorate();
mine.done.then(function(r){running=null;note=r.error||(r.left?fill(T.left,{n:r.left}):'');if(!r.error&&!r.stopped&&!r.left)ui.menu.hidden=true;decorate()})})}

/* What the search finds in one prompt: where, and the words to show; null for nothing. */
function match(p,query){var name=String(p&&p.name||''),content=contentOf(p),translated=S.names&&p?nameOf(p):'';
var inName=E.ranges(folded(name),query,1).length>0||translated&&E.ranges(folded(translated),query,1).length>0;
var other=content?known(content):null,hit=other?E.snippet(other.text,folded(other.text),query):null;if(!hit&&content)hit=E.snippet(content,folded(content),query);
return inName||hit?{hit:hit}:null}

var list=new MutationObserver(function(){decorate()});
function watch(){var c=$('completion_prompt_manager');if(c)list.observe(c,{childList:true,subtree:true})}
var ORNAMENT=/^[\s=\-—–~_─━═┈┄•·☆★※|◆◇■□▼▲↓↑#*]{2,}|[\s=\-—–~_─━═┈┄•·☆★※|◆◇■□▼▲↓↑#*]{2,}$/;

/*
 * Puts everything where it belongs, from what is true now. Called after each
 * drawing of the list and after each thing that changes it; the list is not
 * watched meanwhile, so this never answers itself.
 */
function decorate(){
var c=$('completion_prompt_manager'),list_=$('completion_prompt_manager_list');
list.disconnect();
try{
if(!c||!c.parentNode)return;
if(!bar)build();
if(bar.parentNode!==c.parentNode||bar.nextSibling!==c)c.parentNode.insertBefore(bar,c);
/* Halfway through a drawing the list is gone or empty. Hiding the search then
   would take the keyboard away from whoever is typing in it. */
if(ready&&(!list_||!rows().length))return;
var usable=!!source()&&!!list_;if(usable)ready=true;bar.style.display=usable?'':'none';
document.documentElement.classList.toggle('stm-p',usable&&!S.off);
[ui.first,ui.second].forEach(function(x){x.hidden=S.off});ui.back.hidden=!S.off;if(S.off){bar.setAttribute('data-off','');ui.menu.hidden=true}else bar.removeAttribute('data-off');
c.querySelectorAll('.stm-p-x').forEach(function(x){x.remove()});
var query=S.off?'':E.foldQuery(S.query),narrowed=!!query||S.filter!=='all'&&!S.off;
document.documentElement.classList.toggle('stm-p-busy',narrowed);
editorShown();
if(!usable)return;
var all=prompts(),on=0,offs=0,shown=0,untitled=0,unread=0,readable=0;
rows().forEach(function(li){
var p=all.get(li.dataset.pmIdentifier),name=li.querySelector('[data-pm-name]'),active=isOn(li);if(active)on+=1;else offs+=1;
li.classList.remove('stm-p-hide','stm-p-title');
var link=name&&name.querySelector('a.prompt-manager-inspect-action, span[title]:not([class])');
if(link&&link.querySelector('mark'))link.textContent=String(p&&p.name||'');
if(S.off||!name||!p)return;
var found=query?match(p,query):{hit:null},visible=!!found&&(S.filter==='all'||(S.filter==='on')===active);
if(!visible){li.classList.add('stm-p-hide');return}
shown+=1;
var title=String(p.name||''),content=contentOf(p);
if(link){link.title=title;if(query&&E.ranges(folded(title),query,1).length){link.textContent='';marked(link,title,query)}}
var translated=S.names?nameOf(p):'';if(translated&&translated!==title){var tr=el('span','stm-p-tr stm-p-x');marked(tr,translated,query);if(content.trim()){tr.style.cursor='pointer';tr.addEventListener('click',function(){openReader(li.dataset.pmIdentifier)})}name.appendChild(tr)}
if(!content.trim()&&!p.marker&&ORNAMENT.test(title))li.classList.add('stm-p-title');
var controls=li.querySelector('.prompt_manager_prompt_controls');
if(content.trim()&&controls){var read=el('span','stm-p-x fa-solid fa-book-open fa-xs');read.title=T.read;read.setAttribute('role','button');read.setAttribute('aria-label',T.read);read.addEventListener('click',function(e){e.stopPropagation();openReader(li.dataset.pmIdentifier)});controls.insertBefore(read,controls.children[1]||null)}
if(found.hit){var hit=el('div','stm-p-hit stm-p-x');found.hit.forEach(function(part){hit.appendChild(part.hit?el('mark','stm-p-mark',part.v):document.createTextNode(part.v.replace(/\s+/g,' ')))});hit.addEventListener('click',function(){openReader(li.dataset.pmIdentifier)});li.appendChild(hit)}
});
if(S.off)return;
[['all',on+offs],['on',on],['off',offs]].forEach(function(x){var b=ui.chips[x[0]];b.textContent=T[x[0]]+' '+x[1];b.setAttribute('aria-pressed',String(S.filter===x[0]))});
if(!ui.menu.hidden){all.forEach(function(p){if(wantsName(p))untitled+=1;if(contentOf(p).trim()){readable+=1;if(!known(contentOf(p)))unread+=1}});
label(ui.names,T.names+(untitled?' ('+untitled+')':' ✓'));label(ui.contents,T.contents+(unread?' ('+unread+')':' ✓'));ui.names.disabled=!untitled||!!running;ui.contents.disabled=!unread||!!running}
ui.stop.hidden=!running;ui.show.checked=S.names;ui.lang.value=S.lang;ui.lang.disabled=!!running;
if(!running)ui.say.textContent=note||(query?(shown?fill(T.found,{n:shown}):T.none):'');
}catch(e){/* Not the page this was made for: it is left as SillyTavern drew it. */if(window.console)console.debug('[stm] prompt tools',e)}
finally{watch()}}

/*
 * While some rows are hidden the list cannot be put in order by hand: where a
 * row lands between two that are not next to each other is anybody's guess. The
 * press is kept from SillyTavern's sortable; taps and scrolling are not.
 */
['mousedown','touchstart','pointerdown'].forEach(function(type){document.addEventListener(type,function(e){if(document.documentElement.classList.contains('stm-p-busy')&&e.target instanceof Element&&e.target.closest('#completion_prompt_manager_list li[data-pm-identifier]'))e.stopPropagation()},{capture:true,passive:true})});

/* ---- reading ------------------------------------------------------------ */

var reader=null;
function legible(){var all=prompts();return rows().filter(function(li){return!li.classList.contains('stm-p-hide')&&contentOf(all.get(li.dataset.pmIdentifier)).trim()}).map(function(li){return li.dataset.pmIdentifier})}
function closeReader(){if(!reader)return;if(reader.job)reader.job.stop();reader.over.remove();document.removeEventListener('keydown',reader.keys,true);var back=reader.back;reader=null;if(back&&back.isConnected&&back.focus)back.focus()}
function pieces(parent,list,query){list.forEach(function(p){var into=p.p?el('code'):parent;marked(into,p.v,query);if(p.p)parent.appendChild(into)})}
function openReader(id){cache.open().then(function(){
var p=prompts().get(id);if(!p)return;if(!reader)shell();if(reader.job){reader.job.stop();reader.job=null}reader.id=id;lastSeen=id;reader.note='';draw(true)})}
function shell(){
var over=el('div','stm-p-over stm-p-in'),card=el('div','stm-p-card');card.setAttribute('role','dialog');card.setAttribute('aria-modal','true');
var r=reader={over:over,id:'',job:null,note:'',back:document.activeElement};
r.title=el('h3');r.prev=iconButton(T.previous,'fa-chevron-left',function(){step(-1)});r.next=iconButton(T.next,'fa-chevron-right',function(){step(1)});r.close=iconButton(T.close,'fa-xmark',closeReader);
var head=el('div','stm-p-head');[r.title,r.prev,r.next,r.close].forEach(function(x){head.appendChild(x)});
r.views={};var chips=el('div','stm-p-chips');['both','translated','original'].forEach(function(v){var b=r.views[v]=el('button','',T[v]);b.type='button';b.addEventListener('click',function(){S.view=v;save();draw(false)});chips.appendChild(b)});
r.go=button(T.translate,'fa-language',function(){if(r.job){r.job.stop();return}read()},'stm-p-go');r.lang=languages(S.lang,function(v){S.lang=v;save();decorate();draw(false)});
r.edit=button(T.edit,'fa-pencil',function(){var id=r.id,li=rows().filter(function(x){return x.dataset.pmIdentifier===id})[0],pen=li&&li.querySelector('.prompt-manager-edit-action');if(!pen)return;closeReader();pen.click()});
r.say=el('div','stm-p-say');r.say.setAttribute('role','status');
var tools=el('div','stm-p-tools');tools.appendChild(row([chips,r.go,r.lang,r.edit,r.say]));
r.body=el('div','stm-p-text');r.body.tabIndex=0;
card.appendChild(head);card.appendChild(tools);card.appendChild(r.body);over.appendChild(card);
/* SillyTavern closes its panels at a press outside them, and this is outside. */
['mousedown','touchstart','pointerdown','click','keydown'].forEach(function(type){over.addEventListener(type,function(e){e.stopPropagation()},{passive:true})});
over.addEventListener('click',function(e){if(e.target===over)closeReader()});
r.keys=function(e){if(e.key==='Escape'){e.stopPropagation();e.preventDefault();closeReader()}};document.addEventListener('keydown',r.keys,true);
document.body.appendChild(over);r.close.focus()}
function step(by){var ids=legible(),n=ids.indexOf(reader.id)+by;if(ids[n])openReader(ids[n])}
function read(){var r=reader,id=r.id,text=contentOf(prompts().get(id));r.note='';
var mine=r.job=job(E.missing(planned(text),S.lang,cache).concat(wantsName(prompts().get(id))?E.missing(planned(String(prompts().get(id).name||'')),S.lang,cache):[]),S.lang,function(n){if(reader===r&&r.job===mine)r.say.textContent=fill(T.progress,{n:n})});draw(false);
mine.done.then(function(result){if(reader!==r||r.job!==mine)return;r.job=null;r.note=result.error||(result.left?fill(T.left,{n:result.left}):'');draw(false);decorate()})}
function draw(top){var r=reader,p=prompts().get(r.id);if(!p){closeReader();return}
var text=contentOf(p),made=known(text),partly=made||(r.note||r.job?composed(text,S.lang+cache.version()).made:null),view=made||r.note?S.view:'original',query=E.foldQuery(S.query);
var name=String(p.name||''),translated=S.names?nameOf(p):'';r.title.textContent=translated||name;if(translated&&translated!==name)r.title.appendChild(el('small','',name));
var ids=legible(),n=ids.indexOf(r.id);r.prev.disabled=n<=0;r.next.disabled=n===-1||n>=ids.length-1;
['both','translated','original'].forEach(function(v){r.views[v].setAttribute('aria-pressed',String(view===v));r.views[v].parentNode.hidden=!made&&!r.note});
r.go.hidden=!!made&&!r.job;label(r.go,r.job?T.stop:T.translate);r.lang.disabled=!!r.job;r.lang.value=S.lang;if(!r.job)r.say.textContent=r.note;
var li=rows().filter(function(x){return x.dataset.pmIdentifier===r.id})[0];r.edit.hidden=!li||!li.querySelector('.prompt-manager-edit-action');
r.body.textContent='';var was=planned(text),part=document.createDocumentFragment();
was.forEach(function(line,i){var a=null,b=null;if(view!=='translated'){a=el('p');pieces(a,line.whole,query)}
if(view!=='original'&&partly){b=el('p');pieces(b,partly.lines[i],query)}
if(view!=='both'){part.appendChild(b||a);return}
/* Beside each other where there is room, under each other where there is not;
   a line that is the same in both is shown once there. */
var same=a.textContent===b.textContent,pair=el('div','stm-p-pair');a.className='stm-p-was';pair.appendChild(b);if(!same||!narrow())pair.appendChild(a);part.appendChild(pair)});
r.body.appendChild(part);
if(top){r.body.scrollTop=0;var first=query&&r.body.querySelector('mark');if(first)first.scrollIntoView({block:'center'})}}
function narrow(){return!window.matchMedia('(min-width:761px)').matches}

/* ---- editing ------------------------------------------------------------ */

var P='completion_prompt_manager_popup_entry_form_',ed=null;
function buildEditor(){
var area=$(P+'prompt'),pop=$('completion_prompt_manager_popup');if(ed||!area||!pop||!area.parentNode)return;
ed={area:area,pop:pop,home:area.parentNode,base:null,shown:'',job:null,other:null,made:null};
ed.bar=el('div','stm-p-ed stm-p-in');ed.box=el('div','stm-p-box stm-p-in');ed.after=el('div','stm-p-after stm-p-in');
ed.go=button(T.translate,'fa-language',function(){if(ed.job){ed.job.stop();return}translateHere()});ed.undo=button(T.undo,'fa-rotate-left',undo);ed.say=el('div','stm-p-say');ed.say.setAttribute('role','status');
ed.q=iconButton(T.help,'fa-question',function(){ed.help.hidden=!ed.help.hidden});ed.help=el('small','',T.helpText+' '+T.privacy);ed.help.hidden=true;
ed.bar.appendChild(row([ed.go,ed.q,ed.undo,ed.say]));ed.bar.appendChild(ed.help);
ed.mine=el('textarea','text_pole');ed.mine.spellcheck=false;ed.mine.addEventListener('input',function(){drop()});ed.mine.addEventListener('keydown',function(e){e.stopPropagation()});ed.box.appendChild(ed.mine);
ed.lang=languages('en',function(){ed.picked=true;drop()});var back=el('label','stm-p-row',T.writeIn);back.style.margin='0';back.appendChild(ed.lang);
ed.look=button(T.preview,'fa-eye',look,'stm-p-go');ed.put=button(T.replace,'fa-check',put,'stm-p-go');ed.diff=el('div','stm-p-diff');ed.diff.setAttribute('aria-live','polite');
ed.after.appendChild(row([back,ed.look]));ed.after.appendChild(ed.diff);ed.after.appendChild(ed.put);
ed.home.insertBefore(ed.bar,area);ed.home.insertBefore(ed.box,area.nextSibling);ed.home.insertBefore(ed.after,ed.box.nextSibling);
/* Another prompt was put in the form: its Save button is told which. */
var save=$(P+'save');new MutationObserver(function(){var now=pop.classList.contains('openDrawer'),id=save?save.dataset.pmPrompt:'';if(now&&(!ed.was||ed.id!==id))resetEditor();ed.was=now;ed.id=id}).observe(pop,{attributes:true,attributeFilter:['class','data-pm-prompt'],subtree:true});
if(window.ResizeObserver)new ResizeObserver(wide).observe(pop);
resetEditor()}
/* Side by side where the form is wide enough; it has no width until it has slid open. */
function wide(){ed.home.classList.toggle('stm-p-wide',ed.base!==null&&!S.off&&!ed.area.disabled&&ed.pop.clientWidth>=700)}
function resetEditor(){if(ed.job)ed.job.stop();ed.job=null;ed.base=null;ed.shown='';ed.other=null;ed.picked=false;ed.mine.value='';ed.say.textContent='';ed.help.hidden=true;drop();editorShown();
var text=ed.area.value;if(text&&known(text)&&lastSeen&&$(P+'save')&&lastSeen===$(P+'save').dataset.pmPrompt&&known(text).text!==text)translateHere()}
function editorShown(){if(!S.off)buildEditor();if(!ed)return;var open=ed.base!==null&&!S.off;ed.bar.hidden=S.off||ed.area.disabled;ed.box.hidden=ed.after.hidden=!open||ed.area.disabled;
wide();label(ed.go,ed.job?T.stop:fill(T.editIn,{lang:langName(S.lang)}));ed.undo.hidden=ed.other===null;ed.put.hidden=!ed.made;ed.diff.hidden=!ed.made;ed.mine.disabled=!!ed.job;ed.look.disabled=!!ed.job;ed.lang.disabled=!!ed.job}
function drop(){ed.made=null;ed.diff.textContent='';editorShown()}
function working(units,lang,then){ed.say.textContent='';var mine=ed.job=job(units,lang,function(n){if(ed.job===mine)ed.say.textContent=fill(T.progress,{n:n})});editorShown();
mine.done.then(function(r){if(ed.job!==mine)return;ed.job=null;ed.say.textContent=r.error||'';if(!r.error&&!r.stopped)then(r);editorShown()})}
/* What most of the preset is written in, for a prompt that does not say. */
function presetLang(){var text='';prompts().forEach(function(p){if(text.length<20000)text+=contentOf(p).slice(0,400)+'\n'});return E.detect(text)||'en'}
function translateHere(){var text=ed.area.value.replace(/\r\n?/g,'\n');cache.open().then(function(){working(E.missing(E.plan(text),S.lang,cache),S.lang,function(r){
var made=E.compose(E.plan(text),S.lang,cache);ed.base=text;ed.shown=made.text;ed.mine.value=made.text;drop();if(r.left)ed.say.textContent=fill(T.left,{n:r.left});
if(!ed.picked){var from=E.detect(text);if(!from||from===S.lang)from=presetLang();ed.lang.value=LANGS.indexOf(from)!==-1?from:'en'}
ed.mine.scrollTop=0})})}
function look(){if(ed.area.value.replace(/\r\n?/g,'\n')!==ed.base){ed.say.textContent=T.stale;return}
var lang=ed.lang.value,from=E.detect(ed.base),whole=!!from&&from!==lang,back=E.writeBack(ed.base,ed.shown,ed.mine.value,whole),typed=ed.mine.value;
working(E.missing(back.lines,lang,cache,back.only),lang,function(r){var made=back.build(lang,cache);drop();if(!made.steps.length&&made.text===ed.base){ed.say.textContent=T.unchanged;return}
ed.made={text:made.text,typed:typed};var n=made.steps.length;ed.say.textContent=r.left||made.left?fill(T.left,{n:r.left||made.left}):'';
ed.diff.appendChild(el('small','',fill(T.changes,{n:n,k:Math.max(0,made.text.split('\n').length-made.steps.filter(function(s){return s.gone===undefined}).length)})));
made.steps.forEach(function(s){var d=el('div');if(s.gone!==undefined){var p=el('p');p.appendChild(el('s','',s.gone));p.appendChild(document.createTextNode(' ('+T.removed+')'));d.appendChild(p)}else{d.appendChild(el('p','stm-p-typed',s.typed));d.appendChild(el('p','',s.text))}ed.diff.appendChild(d)});
setTimeout(function(){ed.put.scrollIntoView({block:'nearest'})},0)})}
function write(text){ed.area.value=text;ed.area.dispatchEvent(new Event('input',{bubbles:true}))}
function put(){if(!ed.made)return;if(ed.area.value.replace(/\r\n?/g,'\n')!==ed.base){ed.say.textContent=T.stale;return}
ed.other={area:ed.area.value,base:ed.base,shown:ed.shown,mine:ed.mine.value};write(ed.made.text);ed.base=ed.made.text;ed.shown=ed.made.typed;drop();label(ed.undo,T.undo);ed.redo=false;ed.say.textContent=T.replaced}
/* Back to what the box held before, and forward again: nothing typed is lost either way. */
function undo(){var o=ed.other;if(!o)return;ed.other={area:ed.area.value,base:ed.base,shown:ed.shown,mine:ed.mine.value};write(o.area);ed.base=o.base;ed.shown=o.shown;ed.mine.value=o.mine;ed.redo=!ed.redo;label(ed.undo,ed.redo?T.redo:T.undo);drop();ed.say.textContent=''}

/* ---- API for the tools window ------------------------------------------- */

function orderedPrompts(){var all=prompts(),dom=rows(),out=[];
if(dom.length){dom.forEach(function(li){var id=String(li.dataset.pmIdentifier||''),p=all.get(id);if(p)out.push({id:id,p:p,on:isOn(li),editable:!!li.querySelector('.prompt-manager-edit-action')})})}
else{all.forEach(function(p,id){out.push({id:id,p:p,on:p.enabled!==false,editable:!!$(P+'prompt')})})}
return out}
function apiList(opts){opts=opts||{};var fq=opts.query?E.foldQuery(String(opts.query)):'',flt=opts.filter||'all',out=[];
orderedPrompts().forEach(function(entry){var p=entry.p,found=fq?match(p,fq):{hit:null};if(!found)return;if(flt==='on'&&!entry.on)return;if(flt==='off'&&entry.on)return;
var content=contentOf(p),made=known(content);
out.push({id:entry.id,name:String(p.name||''),nameTr:nameOf(p),content:content,contentTr:made?made.text:'',translated:!!made,on:entry.on,marker:!!p.marker,editable:entry.editable,hit:found.hit})});
return out}
function apiRead(id){var key=String(id||''),p=prompts().get(key);if(!p)return null;
var content=contentOf(p),made=known(content),partly=made||composed(content,S.lang+cache.version()).made,was=planned(content);
var pairs=was.map(function(line,i){return{original:line.whole.map(function(x){return x.v}).join(''),translated:partly?partly.lines[i].map(function(x){return x.v}).join(''):''}});
var from=E.detect(content);if(!from||from===S.lang)from=presetLang();var targetLang=LANGS.indexOf(from)!==-1?from:'en';
var li=rows().filter(function(x){return x.dataset.pmIdentifier===key})[0];
return{id:key,name:String(p.name||''),nameTr:nameOf(p),content:content,contentTr:made?made.text:'',translated:!!made,lang:S.lang,targetLang:targetLang,pairs:pairs,editable:!!((li&&li.querySelector('.prompt-manager-edit-action'))||$(P+'prompt'))}}
function apiTranslate(what,opts){opts=opts||{};var active=null,stopped=false,prog=typeof opts.onProgress==='function'?opts.onProgress:function(){};
var done=cache.open().then(function(){if(stopped)return{stopped:true,left:0,total:0};var units=[];
if(what==='one'){var p=prompts().get(String(opts.id||''));if(p){var c=contentOf(p);if(c)units=units.concat(E.missing(planned(c),S.lang,cache));if(wantsName(p))units=units.concat(E.missing(planned(String(p.name||'')),S.lang,cache))}}
else{if(what==='names'||what==='both')prompts().forEach(function(p){if(wantsName(p))units=units.concat(E.missing(planned(String(p.name||'')),S.lang,cache))});
if(what==='contents'||what==='both')prompts().forEach(function(p){var c=contentOf(p);if(c)units=units.concat(E.missing(planned(c),S.lang,cache))})}
active=job(units,S.lang,prog);return active.done.then(function(r){active=null;decorate();return r})});
return{stop:function(){stopped=true;if(active)active.stop()},done:done}}
function apiPreviewEdit(id,opts){opts=opts||{};var key=String(id||''),p=prompts().get(key),base=String(opts.base||'').replace(/\r\n?/g,'\n'),shown=String(opts.shown||'').replace(/\r\n?/g,'\n'),edited=String(opts.edited||'').replace(/\r\n?/g,'\n');
if(p&&contentOf(p).replace(/\r\n?/g,'\n')!==base)return{stop:function(){},done:Promise.resolve({ok:false,stale:true,error:T.stale})};
var from=E.detect(base),lang=opts.targetLang&&LANGS.indexOf(opts.targetLang)!==-1?opts.targetLang:(from&&from!==S.lang?from:presetLang());
var whole=!!from&&from!==lang,back=E.writeBack(base,shown,edited,whole),active=null,stopped=false,prog=typeof opts.onProgress==='function'?opts.onProgress:function(){};
var done=cache.open().then(function(){if(stopped)return{ok:false,stopped:true};
active=job(E.missing(back.lines,lang,cache,back.only),lang,prog);
return active.done.then(function(r){active=null;if(r.stopped)return{ok:false,stopped:true};if(r.error)return{ok:false,error:r.error};
var made=back.build(lang,cache);if(!made.steps.length&&made.text===base)return{ok:false,unchanged:true,error:T.unchanged};
return{ok:true,text:made.text,steps:made.steps,left:r.left||made.left||0,kept:Math.max(0,made.text.split('\n').length-made.steps.filter(function(s){return s.gone===undefined}).length)}})});
return{stop:function(){stopped=true;if(active)active.stop()},done:done}}
function apiApplyEdit(id,opts){opts=opts||{};var key=String(id||''),area=$(P+'prompt'),saveBtn=$(P+'save'),pop=$('completion_prompt_manager_popup');
if(!area)return{ok:false,unavailable:true};
var same=!!(pop&&pop.classList&&pop.classList.contains('openDrawer')&&saveBtn&&saveBtn.dataset&&saveBtn.dataset.pmPrompt===key);
if(!same){var li=rows().filter(function(x){return x.dataset.pmIdentifier===key})[0],pen=li&&li.querySelector('.prompt-manager-edit-action');if(pen)pen.click();else if(saveBtn&&saveBtn.dataset&&saveBtn.dataset.pmPrompt&&saveBtn.dataset.pmPrompt!==key)return{ok:false,unavailable:true}}
var current=String(area.value||'').replace(/\r\n?/g,'\n');
if(typeof opts.base==='string'&&current!==opts.base.replace(/\r\n?/g,'\n'))return{ok:false,stale:true,error:T.stale};
var previous=area.value;area.value=String(opts.text||'');area.dispatchEvent(new Event('input',{bubbles:true}));
return{ok:true,previous:previous}}
function apiRestoreEdit(id,text){var area=$(P+'prompt');if(!area)return{ok:false};area.value=String(text||'');area.dispatchEvent(new Event('input',{bubbles:true}));return{ok:true}}
window.stmPrompts={
ready:function(){return!!source()&&(rows().length>0||prompts().size>0)},
lang:function(){return S.lang},
langs:function(){return LANGS.map(function(code){return{code:code,name:langName(code)}})},
setLang:function(code){if(LANGS.indexOf(code)===-1)return S.lang;S.lang=code;save();note='';decorate();return S.lang},
open:function(){return cache.open()},
list:apiList,
read:apiRead,
translate:apiTranslate,
previewEdit:apiPreviewEdit,
applyEdit:apiApplyEdit,
restoreEdit:apiRestoreEdit
};

/* ---- start --------------------------------------------------------------- */

var style=el('style');style.textContent=STYLE;document.head.appendChild(style);
/* Until SillyTavern is up, however long that takes. The first opening after an
   install can take minutes on a phone, and the phone app keeps that one page:
   giving up here would leave it without any of this until the app is closed.
   What was translated before is read afterwards, so nothing waits for it. */
var tries=0;(function wait(){if($('completion_prompt_manager')&&context()){decorate();cache.open().then(decorate);return}setTimeout(wait,++tries<240?500:2000)})();
})();
`;

export const PROMPTS_SCRIPT_ETAG = `"${createHash('sha256').update(PROMPTS_SCRIPT).digest('base64url').slice(0, 22)}"`;
