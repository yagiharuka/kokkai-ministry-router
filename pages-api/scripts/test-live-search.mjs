// Run the two published scripts together. No network, Worker or model calls.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const read=file=>readFile(new URL('../../dist/'+file,import.meta.url),'utf8');
const html=await read('index.html');
function element(hidden=false){
  return {hidden,children:[],listeners:{},innerHTML:'',value:'',
    setAttribute(k,v){this[k]=v},
    addEventListener(k,fn){(this.listeners[k]??=[]).push(fn)},
    append(child){this.children.push(child)},
    querySelectorAll(){return []},
    replaceChildren(){this.children=[]}};
}
const elements=new Map();
for(const [,id,attrs] of html.matchAll(/ id="([^"]+)"([^>]*)>/g)){
  assert(!elements.has(id),id);
  elements.set(id,element(attrs.includes('hidden')));
}
elements.set('list',element());
const el=id=>elements.get(id);
const calls=[];
let payload,now=0,modelReply={status:'unavailable'};
const sandbox=vm.createContext({
  document:{getElementById:el,createElement:()=>element()},
  Intl,AbortController,setTimeout,clearTimeout,URLSearchParams,
  Date:{now:()=>now+=4000},
  fetch:async (url, options)=>{
    calls.push(new URL(url));
    if (new URL(url).pathname==='/api/search-plan') {
      assert.equal(options.method,'POST');
      assert.equal(options.body,elements.get('question').value);
      return {ok:modelReply.status==='ready',json:async()=>modelReply};
    }
    return {ok:!!payload,status:503,json:async()=>payload};
  }
});
for(const file of ['app.js','search.js']){
  assert(html.includes('src="'+file+'?v='));
  vm.runInContext(await read(file),sandbox);
}
const event={preventDefault(){}};
for(const [query,expected] of [
  ['犬や猫を店で売るのをやめてほしい','犬 猫 販売'],
  ['米の値段を下げてほしい','米 値段'],
  ['研究開発税制をやめるべきでは','研究開発税制 廃止'],
  ['マンションの管理組合が充電器を置く際、住民の合意はどう得ればいいですか','マンション 管理組合 充電']
]){
  el('question').value=query;
  el('question').oninput();
  assert(el('preview').textContent.includes(expected), el('preview').textContent);
}
const question='学校給食を無料にしてほしい';
el('question').value=question;
el('question').oninput();
assert.equal(calls.length,0);
const ask=i=>({speechOrder:i,speaker:'質問者',speakerGroup:'会派',speech:'学校給食の無償化について伺います。'});
const reply=i=>({speechOrder:i,speaker:'答弁者',speakerPosition:'文部科学大臣',speech:'<test>必要な支援を行います。'});
const data=rows=>({numberOfRecords:1,meetingRecord:[{issueID:'121305254X00520240213',date:'2024-02-13',nameOfHouse:'衆議院',nameOfMeeting:'委員会',speechRecord:rows}]});
const search=()=>el('search').onsubmit(event);
payload={...data([ask(1),reply(2)]),numberOfRecords:9,nextRecordPosition:9};
await search();
assert.equal(calls.length,2);
assert.equal(calls[0].pathname,'/api/search-plan');
assert.equal(calls[1].searchParams.get('any'),'学校給食 無償化');
assert.match(el('list').innerHTML,/&lt;test&gt;/);
assert.match(el('list').innerHTML,/121305254X00520240213\/2/);
assert.equal(el('results').innerHTML,'');
el('show-analysis').onclick();
assert.equal(el('question').value,question);
assert.equal(el('question').form,'form');
assert(el('live-panel').hidden && !el('analysis-panel').hidden);
assert.equal(el('form').listeners.submit.length,2);
el('show-search').onclick();
assert.equal(el('question').form,'search');
assert.equal(calls.length,2);
payload=data(Array.from({length:80},(_,i)=>i%2?reply(i+1):ask(i+1)));
await el('actions').children.find(b=>b.textContent==='次の会議を調べる').onclick();
assert.equal(calls.at(-1).searchParams.get('startRecord'),'9');
assert.equal(el('list').innerHTML.split('<article>').length-1,24);
payload=data([ask(1),reply(3)]);
await search();
assert.match(el('list').innerHTML,/特定できません/);
assert.equal(calls.length,6);
payload=data([{...ask(1),speech:ask(1).speech+'別の議題について。'.repeat(120)},reply(2)]);
await search();
assert.match(el('list').innerHTML,/特定できません/);
payload=null;
await search();
assert.match(el('live-status').textContent,/503/);
assert.equal(el('retry').hidden,false);
const plans = calls.filter(u=>u.pathname==='/api/search-plan').length;
modelReply={status:'ready',queries:['学校給食費 無償化','給食費 無償化','<b>']};
payload=data([{...ask(1),speech:'学校給食費の無償化について伺います。'},{...reply(2),speech:'学校給食費の無償化を支援いたします。'}]);
await search();
assert.equal(calls.at(-2).pathname,'/api/search-plan');
assert.equal(calls.at(-1).searchParams.get('any'),'学校給食費 無償化');
assert.match(el('plan-note').textContent,/AIの検索語/);
assert(!el('plan-note').textContent.includes('<b>'));
assert(el('actions').children.some(b=>b.textContent==='「学校給食 無償化」で探す'));
await el('actions').children.find(b=>b.textContent==='「学校給食 無償化」で探す').onclick();
assert.equal(calls.filter(u=>u.pathname==='/api/search-plan').length,plans+1);
assert.equal(el('results').innerHTML,'');
// If the first AI wording has no close exchange, check the next AI
// wording and then the original terms. Never call the model again.
modelReply={status:'ready',queries:['無関係な造語','別の造語']};
payload=data([ask(1),reply(2)]);
const beforeFallback=calls.length;
await search();
assert.deepEqual(calls.slice(beforeFallback).map(u=>u.searchParams.get('any')),
  [null,'無関係な造語','別の造語','学校給食 無償化']);
// A pair can match in the question alone. Keep searching when the answer
// does not mention the requested issue, without spending another AI call.
modelReply={status:'ready',queries:['学校給食 無償化','給食費 無料化']};
payload=data([{...ask(1),speech:'学校給食の無償化と給食費の無料化について伺います。'},reply(2)]);
const beforeWeakAnswer=calls.length;
await search();
assert.deepEqual(calls.slice(beforeWeakAnswer).map(u=>u.searchParams.get('any')),
  [null,'学校給食 無償化','給食費 無料化']);
assert.match(el('stats').textContent,/答弁で論点を確認できず/);
assert.match(el('list').innerHTML,/121305254X00520240213\/2/);
modelReply={status:'quota_exhausted'};
await search();
assert.match(el('plan-note').textContent,/無料枠が上限/);
assert.equal(calls.at(-1).searchParams.get('any'),'学校給食 無償化');
console.log('Live transcript lookup, paging, cap, gap, escaping, error and mode isolation passed.');
