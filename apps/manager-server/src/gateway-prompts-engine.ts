/**
 * The part of the prompt helper that only works on text; see gateway-prompts.ts.
 *
 * It runs in the browser, inside the script the door adds to SillyTavern's
 * page, and in the tests as it is. It touches neither the page nor the
 * network: whoever calls it hands it a `send` and a cache.
 *
 * Everything is done line by line. A prompt is cut into its lines, and in each
 * line into what is prose and what is not - macros, tags, code, addresses.
 * Only prose is sent, with a numbered stand-in where something else stood in
 * the middle of a sentence, and an answer is taken only when every stand-in
 * came back exactly once. So line n of a translation is always line n of the
 * original, which is what makes writing back safe: a line nobody touched is
 * put back as it was, to the byte, and only the lines that were changed are
 * translated.
 *
 * Plain JavaScript in a raw string: no template literals and no backticks in
 * it, or it would end this one.
 */
export const PROMPT_ENGINE = String.raw`function(){
'use strict';

/* ---- what is not prose ------------------------------------------------ */

var LETTER=/\p{L}/u;
var HAN=/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g,ONE_HAN=/[\u3400-\u4dbf\u4e00-\u9fff]/;
/* Where something that may have to be kept starts. */
var STARTS=/\{\{|<|-->|\x60|~~~|https?:\/\/|\/|\$\{|\[\[|&|[\ue000-\uf8ff]|“”|‘’|「」|『』|""|''|（）|\(\)|【】|《》|\[\]|\{\}/g;
/* Macros that set or note something rather than stand for words in a sentence. */
var QUIET_MACRO=/^\{\{\s*(?:\/\/|\/|#|else\b|(?:set|add|setglobal|addglobal|inc|dec|incglobal|decglobal)var\b|trim\b|noop\b|newline\b|comment\b|original\b)/i;
/* The two kinds of macro a whole prompt is often written inside of. */
var PROSE_MACRO=/^\{\{(?:\s*\/\/|\s*(?:set|add|setglobal|addglobal)var\s*::[^:{}]*::)/i;

function at(re,text,i){re.lastIndex=i;var m=re.exec(text);return m&&m.index===i?m[0]:''}
var COMMENT_MARK=/<!--/y,WHOLE_ELEMENT=/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/iy,TEMPLATE=/<%[\s\S]*?%>/y,SPECIAL=/<\|[^|>\n]{1,60}\|>/y;
var TAG=/<\/?[A-Za-z][\w:.-]*(?:\s[^<>]{0,600})?\/?>/y,WORD_TAG=/<\/?[\p{L}_][^<>\n]{0,120}>/uy;
var URL_RE=/https?:\/\/[^\s<>"'\x60{}|\\^\u0080-\uffff]*[^\s<>"'\x60{}|\\^\u0080-\uffff.,;:!?)\]]/y,INLINE_CODE=/(\x60{1,2})(?!\x60)[^\n]*?[^\x60\n]\1(?!\x60)/y;
var REGEX=/\/(?![\/*\s])(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^\/\\\n]){1,400}\/[dgimsuvy]*/y;
var DOLLAR=/\$\{[^{}\n]{1,200}\}/y,STANDIN=/\[\[\s*\d+\s*\]\]/y,ENTITY=/&(?:[a-z]{2,10}|#\d{1,6}|#x[\da-f]{1,6});/iy,EMPTY_PAIR=/“”|‘’|「」|『』|""|''|（）|\(\)|【】|《》|\[\]|\{\}/y;

/* Where the macro that opens at i ends, counting the ones inside it; -1 when it never does. */
function macroEnd(text,i){var depth=0,re=/\{\{|\}\}/g,m;re.lastIndex=i;while((m=re.exec(text))){depth+=m[0]==='{{'?1:-1;if(depth===0)return m.index+2}return -1}
/* Words somebody wrote to be read, as opposed to a switch or a number. */
function isProse(value){var plain=value.replace(/\{\{[^{}]*\}\}/g,' ');var han=(plain.match(HAN)||[]).length;if(han>=10)return true;var words=plain.trim().split(/\s+/).filter(function(w){return LETTER.test(w)});return words.length>=5}

/*
 * The whole text as pieces in order: {v} prose, {v,p:true} kept as it is.
 * A kept piece with inline:true stands for words in its sentence (a name, an
 * address), so it is never cut off the front of one.
 */
function scan(text){
var out=[],from=0,i=0;
function prose(end){if(end>from)out.push({v:text.slice(from,end),p:false,inline:false})}
function keep(start,end,inline){if(end<=start)return;prose(start);out.push({v:text.slice(start,end),p:true,inline:!!inline});from=end;i=end}
while(i<text.length){
STARTS.lastIndex=i;var found=STARTS.exec(text);if(!found)break;i=found.index;var mark=found[0],m='';
if(mark==='{{'){
var end=macroEnd(text,i);if(end===-1){keep(i,i+2,false);continue}
var whole=text.slice(i,end),head=PROSE_MACRO.exec(whole);
if(head&&isProse(whole.slice(head[0].length,-2))){keep(i,i+head[0].length,false);var inner=scan(text.slice(i,end-2));for(var k=0;k<inner.length;k++)out.push(inner[k]);from=i=end-2;keep(end-2,end,false);continue}
keep(i,end,!QUIET_MACRO.test(whole));continue}
if(mark==='-->'){keep(i,i+3,false);continue}
if(mark==='<'){
if((m=at(COMMENT_MARK,text,i))||(m=at(WHOLE_ELEMENT,text,i))||(m=at(TEMPLATE,text,i))||(m=at(SPECIAL,text,i))||(m=at(TAG,text,i))||(m=at(WORD_TAG,text,i)))keep(i,i+m.length,false);
else i+=1;continue}
if(mark==='\x60'||mark==='~~~'){
var fence=/(\x60{3,}|~{3,})/y;m=at(fence,text,i);
var lineStart=text.lastIndexOf('\n',i-1)+1;
if(m&&!/[^\s>]/.test(text.slice(lineStart,i))){var close=new RegExp('\\n[ \\t>]*'+m.replace(/[~\x60]/g,'\\$&')+'+[ \\t]*(?=\\r?\\n|$)','g');close.lastIndex=i;var c=close.exec(text);
if(c){keep(i,c.index+c[0].length,false);continue}
var eol=text.indexOf('\n',i);keep(i,eol===-1?text.length:eol,false);continue}
if((m=at(INLINE_CODE,text,i)))keep(i,i+m.length,true);else i+=mark.length;continue}
if(mark==='/'){var before=i===0?'':text[i-1];
if((before===''||/[\s"'“‘(（：:=,，\[]/.test(before)||ONE_HAN.test(before))&&(m=at(REGEX,text,i))&&(/\\[a-zA-Z.*+?()\[\]{}\/]/.test(m)||(/\/[dgimsuvy]+$/.test(m)&&/[\^$*+?()[\]|]/.test(m)))){keep(i,i+m.length,true);continue}
i+=1;continue}
if(mark==='https://'||mark==='http://'){m=at(URL_RE,text,i);if(m)keep(i,i+m.length,true);else i+=mark.length;continue}
if(mark==='\u0024{'){m=at(DOLLAR,text,i);if(m)keep(i,i+m.length,true);else i+=2;continue}
if(mark==='[['){m=at(STANDIN,text,i);if(m)keep(i,i+m.length,true);else i+=2;continue}
if(mark==='&'){m=at(ENTITY,text,i);if(m)keep(i,i+m.length,true);else i+=1;continue}
if((m=at(EMPTY_PAIR,text,i))){keep(i,i+m.length,true);continue}
/* A private-use character of the text's own, which is what stand-ins are made of here. */
keep(i,i+mark.length,true)}
prose(text.length);return out}

/* The pieces of each line of the text. A kept piece over several lines is kept in every one. */
function linesOf(text){var lines=[[]];scan(text).forEach(function(piece){piece.v.split('\n').forEach(function(v,n){if(n>0)lines.push([]);if(v)lines[lines.length-1].push({v:v,p:piece.p,inline:piece.inline})})});return lines}

/* ---- from a line to what is sent of it -------------------------------- */

/* Private-use characters there are to stand for what is kept, less some to spare. */
var PUA=0xe000,MAX_TOKENS=6000;
var BULLET=/^(?:[\s\u3000]*(?:(?:[-*+•·●○◆◇■□▪▶►]|#{1,6}|>|\d{1,3}[.)])(?=[\s\u3000])|\d{1,3}[、．]))*[\s\u3000]*/u;
var ORNAMENT_FRONT=/^(?:[=\-—–~_─━═┈┄•·☆★※|\s\u3000]{2,}|[\p{So}\p{Sk}\ufe0f\u200d\u20e3\s\u3000]+)+/u;
var ORNAMENT_BACK=/(?:[=\-—–~_─━═┈┄•·☆★※|\s\u3000]{2,}|[\p{So}\p{Sk}\ufe0f\u200d\u20e3\s\u3000]+)+$/u;
var EMPHASIS=/(\*{1,3}|__|~~)([^\s*](?:[^*\n]*?[^\s*])?)\1/g;

function weight(text){var n=0;for(var i=0;i<text.length;i++){var c=text.charCodeAt(i);n+=c<0x80?(/[\w.~!*'()-]/.test(text[i])?1:3):c<0x800?6:9}return n}
var MAX_WEIGHT=12000,MAX_CHARS=4000;
function tooLong(text){return text.length>MAX_CHARS||weight(text)>MAX_WEIGHT}

/* One long line as pieces that each fit, cut after a sentence where there is one. */
function cut(text){if(!tooLong(text))return[text];
var parts=text.match(/[^。！？!?；;.]*(?:[。！？!?；;]+["”’』」）)\]]*[\s\u3000]*|\.+(?=\s)\s*|\.|$)/g)||[text],out=[],held='';
parts.forEach(function(part){if(!part)return;if(held&&tooLong(held+part)){out.push(held);held=''}
while(tooLong(part)){var n=1200,comma=Math.max(part.lastIndexOf('，',n),part.lastIndexOf(', ',n),part.lastIndexOf('、',n),part.lastIndexOf(' ',n));n=comma>300?comma+1:n;var code=part.charCodeAt(n-1);if(code>=0xd800&&code<0xdc00)n-=1;if(held){out.push(held);held=''}out.push(part.slice(0,n));part=part.slice(n)}
held+=part});
if(held)out.push(held);return out}

/*
 * What is sent of a line, and what is put around it afterwards.
 * core holds one private-use character for each kept piece inside it.
 */
function unitsOf(pieces){
var tokens=[],body='',front='',back='';
/* A row of a table goes cell by cell; nothing else keeps its bars. */
var plain=pieces.map(function(p){return p.p?'\u0001':p.v}).join(''),table=/^\s*\|.*\|\s*$/.test(plain);
var list=pieces.slice();
function outside(p){return p.p?!p.inline:!/\S/.test(p.v)}
while(list.length&&outside(list[0]))front+=list.shift().v;
while(list.length&&outside(list[list.length-1]))back=list.pop().v+back;
if(!list.some(function(p){return!p.p&&LETTER.test(p.v)}))return{units:[],whole:pieces};
list.forEach(function(p){if(p.p){body+=String.fromCharCode(PUA+tokens.length);tokens.push({v:p.v,p:true})}else body+=p.v});
if(tokens.length>MAX_TOKENS)return{units:[],whole:pieces,left:true};
var units=[];
(table?body.split(/(\|)/):cut(body)).forEach(function(chunk){if(chunk)units.push(unit(chunk,tokens))});
if(units.length){units[0].lead=front;units[units.length-1].tail=back}
return{units:units,whole:pieces}}

function unit(chunk,all){
var front='',back='',m;
m=BULLET.exec(chunk);front+=m[0];chunk=chunk.slice(m[0].length);
m=ORNAMENT_FRONT.exec(chunk);if(m){front+=m[0];chunk=chunk.slice(m[0].length)}
m=ORNAMENT_BACK.exec(chunk);if(m){back=m[0];chunk=chunk.slice(0,chunk.length-m[0].length)}
/* Stand-ins are numbered from nought in every unit, so the same sentence is the same unit wherever it is. */
var tokens=[];
function own(token){tokens.push(token);return String.fromCharCode(PUA+tokens.length-1)}
var core=chunk.replace(/[\ue000-\uf8ff]/g,function(c){return own(all[c.charCodeAt(0)-PUA])});
core=core.replace(EMPHASIS,function(whole,mark,inside){if(tokens.length>MAX_TOKENS)return whole;var open=own({v:mark,pair:1});return open+inside+own({v:mark,pair:2,of:tokens.length-1})});
core=core.replace(/\*{2,}/g,function(mark){return own({v:mark})});
return{lead:'',front:front,core:core,tokens:tokens,back:back,tail:'',send:LETTER.test(core.replace(/[\ue000-\uf8ff]/g,''))}}

/* ---- what goes over the wire ------------------------------------------ */

function dress(u,style,core){return(core||u.core).replace(/[\ue000-\uf8ff]/g,function(c){var n=c.charCodeAt(0)-PUA,t=u.tokens[n];
if(t.pair===1)return style===0?'<b'+n+'>':'[['+n+']]';
if(t.pair===2)return style===0?'</b'+t.of+'>':'[['+n+']]';
return style===0?'[['+n+']]':'<x'+n+'/>'})}
/* The answer with its stand-ins taken back, or null when one is missing, twice there or out of its pair. */
function undress(u,style,answer){
var seen={},bad=false;
function take(n){if(n<0||n>=u.tokens.length||seen[n]){bad=true;return''}seen[n]=true;return String.fromCharCode(PUA+n)}
var partner={};u.tokens.forEach(function(t,n){if(t.pair===2)partner[t.of]=n});
var out=answer.replace(/[\[［【]{2}\s*(\d+)\s*[\]］】]{2}|<\s*(\/?)\s*([bx])\s*(\d+)\s*(\/?)\s*>/gi,function(whole,a,slash,letter,b){
if(a!==undefined)return take(Number(a));var n=Number(b);
if(letter.toLowerCase()==='x')return take(n);
return slash?take(partner[n]===undefined?-1:partner[n]):take(n)});
if(bad||/[\[［【]{2}\s*\d|<\s*\/?\s*[bx]\s*\d/i.test(out))return null;
for(var n=0;n<u.tokens.length;n++){if(!seen[n])return null;var t=u.tokens[n];if(t.pair===2&&out.indexOf(String.fromCharCode(PUA+t.of))>out.indexOf(String.fromCharCode(PUA+n)))return null}
/* Google likes a space inside the marks, where Markdown does not take one. */
u.tokens.forEach(function(t,n){if(!t.pair)return;var c=String.fromCharCode(PUA+n);out=t.pair===1?out.replace(new RegExp(c+'\\s+'),c):out.replace(new RegExp('\\s+'+c),c)});
return out.trim()}

/* ---- languages -------------------------------------------------------- */

var OLD_HAN=/[們說話這個時會對從與為無沒後當還讓寫應該須動詞語設輸點號應體學過種樣結關處實發現麼]/g,NEW_HAN=/[们说话这个时会对从与为无没后当还让写应该须动词语设输点号体学过种样结关处实发现么]/g;
var VIET=/[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi;
function count(text,re){return(text.match(re)||[]).length}
/* A guess at what the prose of a text is written in, as Google names it; '' when there is none. */
function detect(text){
var t=scan(String(text||'')).filter(function(p){return!p.p}).map(function(p){return p.v}).join(' ').normalize('NFC');
var letters=count(t,/\p{L}/gu);if(!letters)return'';
var han=count(t,HAN),kana=count(t,/[\u3040-\u30ff]/g),hangul=count(t,/[\uac00-\ud7af]/g),latin=count(t,/[A-Za-z\u00c0-\u024f\u1e00-\u1eff]+/g);
var best=[['cjk',han+kana],['ko',hangul],['ru',count(t,/[\u0400-\u04ff]/g)/3],['th',count(t,/[\u0e00-\u0e7f]/g)/2],['ar',count(t,/[\u0600-\u06ff]/g)/3],['hi',count(t,/[\u0900-\u097f]/g)/3],['latin',latin*1.5]].sort(function(a,b){return b[1]-a[1]})[0][0];
if(best==='cjk')return kana>han*0.15?'ja':count(t,OLD_HAN)>count(t,NEW_HAN)?'zh-TW':'zh-CN';
if(best==='latin')return count(t,VIET)>=Math.max(1,latin*0.12)?'vi':'en';
return best}
/* Already in the language asked for, for the languages that cannot be taken for another. */
function already(u,lang){var plain=u.core.replace(/[\ue000-\uf8ff]/g,' ');if(lang!=='vi'&&lang!=='ko'&&lang!=='th')return false;
if(count(plain,HAN)||count(plain,/[\u3040-\u30ff]/g)||lang!=='ko'&&count(plain,/[\uac00-\ud7af]/g))return false;
return detect(plain)===lang}
function spaced(lang){return!/^(zh|ja|th|lo|km|my)/.test(lang)}

/* ---- the cache's key --------------------------------------------------- */

function keyOf(lang,core){var a=0xdeadbeef^core.length,b=0x41c6ce57^core.length;for(var i=0;i<core.length;i++){var c=core.charCodeAt(i);a=Math.imul(a^c,2654435761);b=Math.imul(b^c,1597334677)}
a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909);b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909);
return lang+'|'+(4294967296*(2097151&b)+(a>>>0)).toString(36)+'|'+core.length.toString(36)}

/* ---- a text as a plan -------------------------------------------------- */

/* Everything there is to translate in a text, and how it goes back together. */
function plan(text){return linesOf(String(text||'').replace(/\r\n?/g,'\n')).map(unitsOf)}
/* The units of a plan still to be asked for. */
function missing(lines,lang,cache,only){var out=[];lines.forEach(function(line,n){if(only&&!only[n])return;line.units.forEach(function(u){if(u.send&&!already(u,lang)&&cache.get(keyOf(lang,u.core))===undefined)out.push(u)})});return out}
/*
 * The translation as lines of pieces ({v,p}), as far as it is known: a unit
 * not translated stays as it was, and is counted.
 */
function compose(lines,lang,cache){var left=0;
var out=lines.map(function(line){if(!line.units.length){if(line.left)left+=1;return line.whole}
var pieces=[];function add(v,p){if(!v)return;var last=pieces[pieces.length-1];if(last&&!last.p===!p)last.v+=v;else pieces.push({v:v,p:!!p})}
line.units.forEach(function(u,n){var known=u.send&&!already(u,lang)?cache.get(keyOf(lang,u.core)):u.core;if(known===undefined||known===null){left+=1;known=u.core}
add(u.lead,true);
/* Sentences that stood side by side in Chinese need a space between them elsewhere. */
if(n>0&&known!==u.core&&!u.front&&spaced(lang)&&pieces.length&&!/\s$/.test(pieces[pieces.length-1].v)&&pieces[pieces.length-1].v!=='|')add(' ',false);
add(u.front,false);var plain='';for(var i=0;i<known.length;i++){var code=known.charCodeAt(i);if(code>=0xe000&&code<=0xf8ff&&u.tokens[code-PUA]){add(plain,false);plain='';add(u.tokens[code-PUA].v,true)}else plain+=known[i]}
add(plain,false);add(u.back,false);add(u.tail,true)});return pieces});
return{lines:out,left:left,text:out.map(function(pieces){return pieces.map(function(p){return p.v}).join('')}).join('\n')}}

/* ---- asking ------------------------------------------------------------ */

/*
 * Translates the units given and puts them in the cache.
 *
 * send(text, lang) answers with the translation or throws {fatal} for what
 * asking again will not mend. A few batches are under way at once; one that
 * fails is asked for again after a wait, then in halves. A unit whose
 * stand-ins do not come back is asked for with others, and last of all in
 * pieces between them, which always fit back together.
 */
function translate(units,lang,o){
var cache=o.cache,wait=o.wait||function(ms){return new Promise(function(done){setTimeout(done,ms)})};
var seen={},todo=[];units.forEach(function(u){var key=keyOf(lang,u.core);if(seen[key]||cache.get(key)!==undefined)return;seen[key]=true;todo.push({u:u,key:key,style:0})});
var total=todo.length,done=0,failures=0,left=0;
function finish(item,value){if(value===null)left+=1;else cache.set(item.key,value);done+=1;if(o.progress)o.progress(done,total)}
var queue=[];
function pack(items){var held=[],size=0,chars=0;items.forEach(function(item){var text=dress(item.u,item.style),w=weight(text)+3;if(held.length&&(size+w>MAX_WEIGHT||chars+text.length>MAX_CHARS||held.length>=60)){queue.push({items:held,tries:0});held=[];size=0;chars=0}held.push(item);size+=w;chars+=text.length+1});if(held.length)queue.push({items:held,tries:0})}
pack(todo);if(o.progress)o.progress(0,total);
function stopped(){return o.stopped&&o.stopped()}
function pieces(item){var out=[],parts=item.u.core.split(/([\ue000-\uf8ff])/).map(function(v){if(!v)return null;var code=v.charCodeAt(0);if(v.length===1&&code>=0xe000&&code<=0xf8ff)return{kept:v};var one=unit(v,[]);if(one.send)out.push(one);return{one:one}}).filter(Boolean);
return translate(out,lang,{cache:cache,send:o.send,wait:wait,stopped:o.stopped,together:1}).then(function(){if(stopped())return;var text='',lost=false;parts.forEach(function(part){if(part.kept){var t=item.u.tokens[part.kept.charCodeAt(0)-PUA];if(spaced(lang)&&t.p&&/[\p{L}\p{N}]$/u.test(text))text+=' ';text+=part.kept;return}
var known=part.one.send?cache.get(keyOf(lang,part.one.core)):part.one.core;if(known===undefined){lost=true;return}
var joined=part.one.front+known+part.one.back,last=text.charCodeAt(text.length-1),after=last>=0xe000&&last<=0xf8ff?item.u.tokens[last-PUA]:null;if(spaced(lang)&&after&&after.p&&/^[\p{L}\p{N}]/u.test(joined))text+=' ';text+=joined});
finish(item,lost?null:text)})}
function run(batch){
if(stopped())return Promise.resolve();
var sent=batch.items.map(function(item){return dress(item.u,item.style)}).join('\n');
return Promise.resolve().then(function(){return o.send(sent,lang)}).then(function(answer){
failures=0;if(stopped())return;
var lines=String(answer).replace(/\r/g,'').replace(/^\n+|\n+$/g,'').split('\n');
if(batch.items.length===1)lines=[lines.join(' ')];
if(lines.length!==batch.items.length){var half=Math.ceil(batch.items.length/2);queue.push({items:batch.items.slice(0,half),tries:0},{items:batch.items.slice(half),tries:0});return}
var again=[],last=[];
batch.items.forEach(function(item,n){var value=undress(item.u,item.style,lines[n]);if(value!==null&&(value||!item.u.send))finish(item,value);else if(item.style===0&&item.u.tokens.length){item.style=1;again.push(item)}else if(item.u.tokens.length)last.push(item);else finish(item,null)});
if(again.length)pack(again);
return last.reduce(function(p,item){return p.then(function(){return pieces(item)})},Promise.resolve())
},function(error){
if(error&&error.fatal||stopped())throw error;
failures+=1;batch.tries+=1;if(failures>=6)throw error;
if(batch.tries<3){var ms=[1000,4000][batch.tries-1]*(0.8+Math.random()*0.4);return wait(ms).then(function(){return run(batch)})}
if(batch.items.length===1){if(total===1)throw error;finish(batch.items[0],null);return}
var mid=Math.ceil(batch.items.length/2);queue.push({items:batch.items.slice(0,mid),tries:1},{items:batch.items.slice(mid),tries:1})})}
var broken=null;
function worker(){if(broken||stopped())return Promise.resolve();var batch=queue.shift();if(!batch)return Promise.resolve();return run(batch).then(worker,function(error){broken=broken||error})}
function round(){var all=[];for(var i=0;i<Math.max(1,Math.min(o.together||3,queue.length));i++)all.push(worker());return Promise.all(all).then(function(){if(broken)throw broken;if(queue.length&&!stopped())return round()})}
return round().then(function(){return{total:total,left:left,stopped:!!stopped()}})}

/* ---- writing back ------------------------------------------------------ */

/* For each line of b the line of a it is, or -1 when it is in none of them. */
function align(a,b){var out=new Array(b.length),start=0,ea=a.length,eb=b.length;
while(start<ea&&start<eb&&a[start]===b[start]){out[start]=start;start++}
while(ea>start&&eb>start&&a[ea-1]===b[eb-1]){ea--;eb--;out[eb]=ea}
var n=ea-start,m=eb-start,i,j;for(j=start;j<eb;j++)out[j]=-1;
if(!n||!m||n*m>4000000)return out;
var w=m+1,t=new Uint16Array((n+1)*w);
for(i=n-1;i>=0;i--)for(j=m-1;j>=0;j--)t[i*w+j]=a[start+i]===b[start+j]?t[(i+1)*w+j+1]+1:Math.max(t[(i+1)*w+j],t[i*w+j+1]);
for(i=0,j=0;i<n&&j<m;){if(a[start+i]===b[start+j]){out[start+j]=start+i;i++;j++}else if(t[(i+1)*w+j]>=t[i*w+j+1])i++;else j++}
return out}
/*
 * What an edited translation changes in the prompt it came from.
 *
 * shown is the translation of original, line for line; edited is what became
 * of it. Lines left alone are put back from the original, and only the others
 * are asked for. With whole, every line is asked for - the prompt is moved to
 * another language - from the original where the line was left alone.
 */
function writeBack(original,shown,edited,whole){
var was=original.split('\n'),showed=shown.split('\n'),typed=edited.split('\n'),from=align(showed,typed),only={},changed=0;
var lines=plan(from.map(function(n,j){return n===-1?typed[j]:was[n]}).join('\n'));
from.forEach(function(n,j){if(n===-1)changed+=1;if(n===-1||whole)only[j]=true});
return{lines:lines,only:only,changed:changed,kept:from.length-changed,
/* The new prompt, and what is different in it for the reader to look over. */
build:function(lang,cache){var made=compose(lines,lang,cache),next=0,steps=[],fresh=0,left=0;
/* New lines stand in the place of as many old ones; only what is left over was taken out. */
function gone(end){for(;next<end;next++)if(showed[next].trim()){if(fresh>0)fresh-=1;else steps.push({gone:showed[next]})}fresh=0}
var out=from.map(function(n,j){var text=only[j]?made.lines[j].map(function(p){return p.v}).join(''):was[n];
if(only[j])lines[j].units.forEach(function(u){if(u.send&&!already(u,lang)&&cache.get(keyOf(lang,u.core))===undefined)left+=1});
if(n!==-1){gone(n);next=n+1}if(n===-1?text.trim():text!==was[n]){steps.push({typed:typed[j],text:text});if(n===-1)fresh+=1}return text});
gone(was.length);return{text:out.join('\n'),steps:steps,left:left}}}}

/* ---- searching --------------------------------------------------------- */

/* Lower case without accents, and for each character where it came from. */
function foldChar(c){var code=c.charCodeAt(0);if(code<0x80)return c.toLowerCase();if(c==='đ'||c==='Đ')return'd';if(code>=0x3400&&code<=0x9fff)return c;return c.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()}
function fold(text){var s='',map=[];for(var i=0;i<text.length;i++){var f=foldChar(text[i]);for(var k=0;k<f.length;k++)map.push(i);s+=f}map.push(text.length);return{s:s,map:map}}
function foldQuery(q){return fold(q.normalize('NFC')).s.replace(/\s+/g,' ').trim()}
/* Every place the query is in the text, as [start, end) of the text itself. */
function ranges(folded,query,max){var out=[];if(!query)return out;var from=0,n;while(out.length<(max||500)&&(n=folded.s.indexOf(query,from))!==-1){var end=folded.map[n+query.length-1]+1;out.push([folded.map[n],end]);from=n+query.length}return out}
/* A line of the text around the first match: [{v, hit}]. */
function snippet(text,folded,query){var found=ranges(folded,query,1)[0];if(!found)return null;
var start=Math.max(0,found[0]-24),end=Math.min(text.length,found[1]+60),line=text.lastIndexOf('\n',found[0]-1)+1,next=text.indexOf('\n',found[1]);if(line>start)start=line;if(next!==-1&&next<end)end=next;
return[{v:(start>line?'…':'')+text.slice(start,found[0]).replace(/^\s+/,''),hit:false},{v:text.slice(found[0],found[1]),hit:true},{v:text.slice(found[1],end).replace(/\s+$/,'')+(end<text.length&&text[end]!=='\n'?'…':''),hit:false}]}

return{scan:scan,plan:plan,missing:missing,compose:compose,translate:translate,writeBack:writeBack,align:align,detect:detect,keyOf:keyOf,fold:fold,foldQuery:foldQuery,ranges:ranges,snippet:snippet,cut:cut}}`;
