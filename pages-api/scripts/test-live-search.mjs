// Run the two published scripts together. No network, Worker or model calls.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {previewSearchApi, previewSearchVersion, productionSearchApi, searchCodeForPreview, searchPreviewTransport, searchSiteOrigin}
  from './search-preview-transport.mjs';

const preview = process.argv.includes('--preview');
const expectedWorker = new URL(preview ? previewSearchApi : productionSearchApi).origin;
if (preview) {
  const allowed = { 'Access-Control-Allow-Origin': searchSiteOrigin };
  const reply = (body, status = 200, headers = allowed) => Response.json(body, { status, headers });
  const ready = { search_plan_version: previewSearchVersion, model_ready: true, can_analyze: true, paid_fallback: false };
  const statusUrl = previewSearchApi + '/status', planUrl = previewSearchApi + '/search-plan';
  const sent = [];
  let status = ready, cors = allowed;
  const sender = async (url, init) => {
    sent.push(url);
    assert.equal(init.headers.get('Origin'), searchSiteOrigin);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    if (init.method === 'POST') assert.equal(init.headers.get('Content-Type'), 'text/plain;charset=UTF-8');
    return url === statusUrl ? reply(status, 200, cors) : reply({ status: 'quota_exhausted' }, 429);
  };
  const preflightOnly = searchPreviewTransport(sender);
  await preflightOnly(statusUrl);
  await assert.rejects(preflightOnly(planUrl, { method: 'POST' }), /No approved model calls/);
  await assert.rejects(preflightOnly(productionSearchApi + '/search-plan', { method: 'POST' }), /dedicated preview Worker/);
  assert.equal(sent.length, 1);
  const transport = searchPreviewTransport(sender, { approvedModelCalls: 2 });
  await assert.rejects(transport(planUrl, { method: 'POST' }), /status is not ready/);
  status = { ...ready, search_plan_version: previewSearchVersion - 1 };
  await assert.rejects(transport(statusUrl), /Unexpected preview search contract/);
  await assert.rejects(transport(planUrl, { method: 'POST' }), /status is not ready/);
  status = { ...ready, paid_fallback: true };
  await assert.rejects(transport(statusUrl), /Paid fallback/);
  status = ready;
  cors = { 'Access-Control-Allow-Origin': '*' };
  await assert.rejects(transport(statusUrl), /Unexpected preview CORS origin/);
  cors = allowed;
  status = { ...ready, can_analyze: false };
  await transport(statusUrl);
  await assert.rejects(transport(planUrl, { method: 'POST' }), /status is not ready/);
  status = ready;
  await transport(statusUrl);
  assert.equal((await transport(planUrl, { method: 'POST' })).status, 429);
  await assert.rejects(transport(previewSearchApi + '/search-pairs', { method: 'POST' }), /status is not ready/);
  assert.equal(sent.filter(url => url !== statusUrl).length, 1);
}

const read=file=>readFile(new URL('../../dist/'+file,import.meta.url),'utf8');
const html=await read('index.html');
assert(html.indexOf('id="content"')<html.indexOf('<details id="search-details">'));
assert(html.indexOf('id="stats"')>html.indexOf('<details id="search-details">'));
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
let payload,now=0,reviewBody,reviewReply,modelReply={status:'unavailable'},waitForPlan;
const sandbox=vm.createContext({
  document:{getElementById:el,createElement:()=>element()},
  Intl,AbortController,setTimeout,clearTimeout,URLSearchParams,
  Date:{now:()=>now+=4000},
  fetch:async (url, options)=>{
    const target=new URL(url);
    calls.push(target);
    assert.equal(target.origin,target.pathname==='/api/meeting'?'https://kokkai.ndl.go.jp':expectedWorker);
    if (target.pathname==='/api/search-plan') {
      assert.equal(options.method,'POST');
      assert.equal(options.body,elements.get('question').value);
      if(waitForPlan)await waitForPlan;
      return {ok:modelReply.status==='ready',json:async()=>modelReply};
    }
    if(target.pathname==='/api/search-pairs'){
      reviewBody=JSON.parse(options.body);
      const response=typeof reviewReply==='function'?await reviewReply():reviewReply;
      return {ok:response?.status==='ready',json:async()=>response??{status:'unavailable'}};
    }
    const result=typeof payload==='function'?payload(target.searchParams.get('any'),target):payload;
    return {ok:!!result,status:503,json:async()=>result};
  }
});
for(const file of ['app.js','search.js']){
  assert(html.includes('src="'+file+'?v='));
  const code=await read(file);
  vm.runInContext(preview&&file==='search.js'?searchCodeForPreview(code):code,sandbox);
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
const search=({reuse=false}={})=>{
 if(!reuse)now+=3*60*1000;
 return el('search').onsubmit(event);
};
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
modelReply={status:'ready',queries:['学校給食 無償化','給食費 無料化','<b>'],context:['給食費']};
payload=route=>route.startsWith('学校給食')?data([ask(1),reply(2)]):data([
  {...ask(3),speech:'給食費の無料化について伺います。'},
  {...reply(4),speech:'給食費の無料化に向け、学校給食の制度を見直します。'},
  {...ask(5),speech:'給食費の無料化はすでに実施していますか。'},
  {...reply(6),speech:'給食費の低減策を実施しています。'},
]);
reviewReply={status:'ready',decisions:{'1':'direct','2':'related','3':'reject'},checked:3};
const beforeReview=calls.length;
await search();
assert.deepEqual(calls.slice(beforeReview).map(u=>[u.pathname,u.searchParams.get('any')]),
  [['/api/search-plan',null],['/api/meeting','学校給食 無償化'],['/api/meeting','給食費 無料化'],['/api/search-pairs',null]]);
assert.equal(reviewBody.question,question);
assert.equal(reviewBody.candidates.length,3);
assert(reviewBody.candidates.some(p=>p.question.includes('伺います')&&p.answer.includes('制度を見直します')));
assert.match(el('content').innerHTML,/直接関連 1組 ／ 参考 1組/);
assert.equal(el('list').innerHTML.split('<article>').length-1,2);
assert(el('list').innerHTML.includes('121305254X00520240213/4'));
const callsBeforeInspection=calls.length;
el('actions').children.find(b=>b.textContent==='このページの全3組を見る').onclick();
assert.equal(el('list').innerHTML.split('<article>').length-1,3);
assert.match(el('list').innerHTML,/AIで除外/);
el('actions').children.find(b=>b.textContent==='AIの確認結果に戻る').onclick();
assert.equal(el('list').innerHTML.split('<article>').length-1,2);
assert.equal(calls.length,callsBeforeInspection);

assert.match(el('plan-note').textContent,/AIの検索語/);
assert(!el('plan-note').textContent.includes('<b>'));
assert.equal(calls.filter(u=>u.pathname==='/api/search-plan').length,plans+1);
assert.equal(el('results').innerHTML,'');
reviewReply={status:'unavailable'};
await search();
assert.match(el('content').innerHTML,/関連性未確認/);
assert.equal(el('list').innerHTML.split('<article>').length-1,3);
modelReply={status:'ready',queries:['無関係な造語','別の造語']};
payload=data([ask(1),reply(2)]);
const beforeFallback=calls.length;
await search();
assert.deepEqual(calls.slice(beforeFallback).map(u=>u.pathname),
  ['/api/search-plan','/api/meeting','/api/meeting','/api/meeting','/api/search-pairs']);
assert.equal(calls.at(-2).searchParams.get('any'),'学校給食 無償化');
modelReply={status:'quota_exhausted'};
await search();
assert.match(el('plan-note').textContent,/無料枠が上限/);
assert.equal(calls.at(-1).searchParams.get('any'),'学校給食 無償化');
// The API returned this committee for バイドール制度. Both of its
// speeches use the punctuated name and must keep their source linking.
el('question').value='バイドール制度をどう考えているか';
modelReply={status:'ready',queries:['バイドール制度 評価','バイドール制度','バイドール制度 考え方']};
payload=route=>route.includes('考え方')?{numberOfRecords:0}:data([
  {...ask(256),speaker:'櫻井祥子',speech:'日本版バイ・ドール制度は、研究開発の向上にどの程度寄与したのか伺います。'},
  {...reply(257),speaker:'赤澤亮正',speakerPosition:'経済産業大臣',speech:'日本版バイ・ドール制度は特許権等の活用を後押しし、一定の効果があったと考えています。'},
]);
let reviewStarted,finishReview;
const reviewing=new Promise(resolve=>{reviewStarted=resolve});
const pendingReview=new Promise(resolve=>{finishReview=resolve});
reviewReply=()=>{reviewStarted();return pendingReview};
const searching=search();
await reviewing;
assert(!el('live-results').hidden);
assert.match(el('content').innerHTML,/関連性は確認中/);
assert.match(el('list').innerHTML,/バイ・ドール制度/);
assert.match(el('list').innerHTML,/121305254X00520240213\/257/);
assert.equal(reviewBody.candidates.length,1);
assert.match(reviewBody.candidates[0].answer,/日本版バイ・ドール制度/);
finishReview({status:'ready',decisions:{'1':'direct'},checked:1});
await searching;
assert.match(el('content').innerHTML,/直接関連 1組/);

// A large first batch can be about the wrong topic. Run the remaining
// distinct wording even when four or more candidate answers already exist.
el('question').value=question;
modelReply={status:'ready',queries:['学校給食 無償化','給食費 無料化','学校給食費 減免']};
payload=route=>{
  if(route==='学校給食費 減免')return data([
    {...ask(21),speech:'学校給食費の減免について伺います。'},
    {...reply(22),speech:'学校給食費の減免を拡大します。'},
  ]);
  return data(Array.from({length:10},(_,i)=>i%2?reply(i+1):ask(i+1)));
};
reviewReply={status:'unavailable'};
const beforeExpansion=calls.length;
await search();
assert.deepEqual(calls.slice(beforeExpansion).map(u=>u.searchParams.get('any')),
  [null,'学校給食 無償化','給食費 無料化','学校給食費 減免',null]);
assert(reviewBody.candidates.some(p=>p.answer.includes('学校給食費の減免を拡大')));
assert.match(el('list').innerHTML,/121305254X00520240213\/22/);
// One alternate failing must not prevent source pairs already received
// from being checked or make a partial result look exhaustive.
const successfulPayload=payload;
payload=route=>route==='学校給食費 減免'?null:successfulPayload(route);
reviewReply={status:'ready',decisions:{'1':'direct'},checked:1};
await search();
assert.match(el('content').innerHTML,/直接関連 1組/);
assert.match(el('content').innerHTML,/一部の会議録を取得できませんでした/);
assert(!el('retry').hidden);
// A corpus search that lists only plenary meetings at the top should use
// its final request for committee evidence, keeping the deferred wording.
modelReply={status:'ready',queries:['学校給食 無償化','給食費 無料化','学校給食費 減免'],
  subject:'学校給食'};
const makeMeeting=(n,rows,name,date='2024-02-13')=>({
  ...data(rows).meetingRecord[0],issueID:'121305254X'+String(n).padStart(3,'0')+'20240213',
  nameOfMeeting:name,date,
});
const focused=[{...ask(1),speakerGroup:null,speech:'○佐藤委員 学校給食を無償化する措置について伺います。'},
  {...reply(2),speech:'学校給食の無償化について費用の支援を行います。'}];
payload=(route,url)=>{
  if(url.searchParams.has('nameOfMeeting'))return {numberOfRecords:1,meetingRecord:[makeMeeting(12,focused,'文教科学委員会')]};
  if(route==='学校給食費 減免')return {numberOfRecords:1,meetingRecord:[makeMeeting(11,payloadThird,'予算委員会')]};
  const seed=route==='学校給食 無償化'?1:5;
  return {numberOfRecords:12,nextRecordPosition:5,meetingRecord:Array.from({length:4},(_,i)=>
    makeMeeting(seed+i,seed===1?[ask(1),reply(2)]:[
      {...ask(1),speech:'給食費の無料化について伺います。'},
      {...reply(2),speech:'給食費の無料化について現在調べています。'},
    ],'本会議'))};
};
const payloadThird=[
  {...ask(1),speech:'学校給食費の減免をお願いします。'},
  {...reply(2),speech:'学校給食費の減免を実施します。'},
];
reviewReply={status:'unavailable'};
const beforeCommittee=calls.length;
await search();
assert.deepEqual(calls.slice(beforeCommittee).map(u=>[u.pathname,u.searchParams.get('any'),u.searchParams.get('nameOfMeeting')]),[
  ['/api/search-plan',null,null],['/api/meeting','学校給食 無償化',null],['/api/meeting','給食費 無料化',null],
  ['/api/meeting','学校給食 無償化','委員会'],['/api/search-pairs',null,null],
]);
assert(reviewBody.candidates.some(p=>p.question.includes('佐藤委員')&&p.answer.includes('費用の支援')));
await el('actions').children.find(b=>b.textContent==='次の会議を調べる').onclick();
assert.equal(calls.at(-2).searchParams.get('any'),'学校給食費 減免');
assert(el('actions').children.some(b=>b.textContent==='次の会議を調べる'),'Other search cursors survive pagination');
const beforeCursor=calls.length;
await el('actions').children.find(b=>b.textContent==='次の会議を調べる').onclick();
assert.equal(calls[beforeCursor].searchParams.get('any'),'学校給食 無償化');
assert.equal(calls[beforeCursor].searchParams.get('startRecord'),'5');
await el('actions').children.find(b=>b.textContent==='次の会議を調べる').onclick();
assert.equal(calls.at(-1).searchParams.get('any'),'給食費 無料化');
assert.equal(calls.at(-1).searchParams.get('startRecord'),'5');

// Retain all paired answers behind a bounded review page. Reading the
// already retrieved remainder must not trigger another request.
modelReply={status:'unavailable'};
payload=data(Array.from({length:66},(_,i)=>i%2?reply(i+1):ask(i+1)));
await search();
assert.equal(el('list').innerHTML.split('<article>').length-1,24);
const beforeRemainder=calls.length;
await el('actions').children.find(b=>b.textContent==='取得済みの次の質疑を見る').onclick();
assert.equal(el('list').innerHTML.split('<article>').length-1,9);
assert.match(el('content').innerHTML,/関連性は未確認/);
assert.equal(calls.length,beforeRemainder);

// An error on the first spelling must not block the other spellings.
modelReply={status:'ready',queries:['存在しない語','学校給食 無償化','学校給食費 減免']};
payload=route=>route==='存在しない語'?null:data([ask(1),reply(2)]);
await search();
assert.match(el('content').innerHTML,/一部の会議録を取得できませんでした/);
assert.match(el('list').innerHTML,/121305254X00520240213\/2/);
// A retry keeps the results and cursors of the successful searches. It
// requests only the failed page and appends new source pairs without AI.
const firstRoute='学校給食 無償化',secondRoute='給食費 無料化',lastRoute='学校給食費 減免';
modelReply={status:'ready',queries:[firstRoute,secondRoute,lastRoute]};
const firstMeeting=makeMeeting(20,[ask(1),reply(2)],'文部科学委員会');
const recoveredMeeting=makeMeeting(21,payloadThird,'文部科学委員会');
const noMeetings={numberOfRecords:0};
let recoverSecond=false,recoverLast=false;
payload=(route,url)=>{
  if(url.searchParams.get('startRecord')!=='1')return noMeetings;
  if(route===firstRoute)return {numberOfRecords:10,nextRecordPosition:2,meetingRecord:[firstMeeting]};
  if(route===secondRoute)return recoverSecond?
    {numberOfRecords:10,nextRecordPosition:3,meetingRecord:[firstMeeting,recoveredMeeting]}:null;
  return recoverLast?{numberOfRecords:1,meetingRecord:[firstMeeting]}:null;
};
const button=name=>el('actions').children.find(b=>b.textContent===name);
reviewReply={status:'ready',decisions:{'1':'direct'},checked:1};
await search();
assert(button('次の会議を調べる'));
assert.match(el('list').innerHTML,/121305254X02020240213\/2/);
const failedRetry=calls.length;
await el('retry').onclick();
assert.deepEqual(calls.slice(failedRetry).map(u=>[u.pathname,u.searchParams.get('any')]),[['/api/meeting',secondRoute]]);
assert(!el('retry').hidden);
assert(button('次の会議を調べる'));
assert.match(el('list').innerHTML,/121305254X02020240213\/2/);

recoverSecond=true;
const successfulRetry=calls.length;
await el('retry').onclick();
assert.deepEqual(calls.slice(successfulRetry).map(u=>[u.pathname,u.searchParams.get('any')]),[['/api/meeting',secondRoute]]);
assert(button('次の会議を調べる'));
assert(!el('retry').hidden,'The remaining failure can still be retried');
assert.match(el('content').innerHTML,/直接関連 1組.*未確認 1組/);
assert.match(el('list').innerHTML,/121305254X02020240213\/2/);
assert.match(el('list').innerHTML,/121305254X02120240213\/2/);
assert.match(el('list').innerHTML,/関連性未確認/);
assert.equal(el('list').innerHTML.split('<article>').length-1,2);

recoverLast=true;
const lastRetry=calls.length;
await el('retry').onclick();
assert.deepEqual(calls.slice(lastRetry).map(u=>[u.pathname,u.searchParams.get('any')]),[['/api/meeting',lastRoute]]);
assert(el('retry').hidden);
assert(button('次の会議を調べる'));
assert.equal(el('list').innerHTML.split('<article>').length-1,2,'Duplicate answer stays a single card');
assert.doesNotMatch(el('stats').textContent,/取得に失敗/);
await button('次の会議を調べる').onclick();
assert.equal(calls.at(-1).searchParams.get('any'),firstRoute);
assert.equal(calls.at(-1).searchParams.get('startRecord'),'2');
await button('次の会議を調べる').onclick();
assert.equal(calls.at(-1).searchParams.get('any'),secondRoute);
assert.equal(calls.at(-1).searchParams.get('startRecord'),'3');

// If the visible page is full, recover into the already-retrieved remainder.
let recoverFull=false;
payload=route=>route===firstRoute?{...data(Array.from({length:48},(_,i)=>i%2?reply(i+1):ask(i+1))),numberOfRecords:2,nextRecordPosition:2}:
  route===lastRoute?(recoverFull?{numberOfRecords:1,meetingRecord:[recoveredMeeting]}:null):noMeetings;
reviewReply={status:'ready',decisions:Object.fromEntries(Array.from({length:24},(_,i)=>[String(i+1),'direct'])),checked:24};
await search();
assert.equal(el('list').innerHTML.split('<article>').length-1,24);
recoverFull=true;
const overflowRetry=calls.length;
await el('retry').onclick();
assert.equal(calls.length,overflowRetry+1);
assert.equal(el('list').innerHTML.split('<article>').length-1,24);
await button('取得済みの次の質疑を見る').onclick();
assert.match(el('list').innerHTML,/121305254X02120240213\/2/);
assert.match(el('content').innerHTML,/関連性は未確認/);
assert.equal(calls.length,overflowRetry+1);
assert.doesNotMatch(el('stats').textContent,/関連性を確認した候補/,'A stored page starts with its own review status');
const storedReviewStart=calls.length;
reviewReply={status:'quota_exhausted'};
await button('このページの関連性を確認').onclick();
assert.match(el('content').innerHTML,/無料枠の上限/);
assert.match(el('list').innerHTML,/121305254X02120240213\/2/);
assert(button('未確認の質疑だけを判定'),'The same page stays reviewable after a failed attempt');

const storedButton=button('未確認の質疑だけを判定');
reviewReply=async()=>({status:'ready',decisions:{'1':'direct'},checked:1,evidence:{'1':[1,1]}});
await Promise.all([storedButton.onclick(),storedButton.onclick()]);
assert.deepEqual(calls.slice(storedReviewStart).map(u=>u.pathname),['/api/search-pairs','/api/search-pairs']);
assert.equal(reviewBody.candidates.length,1);
assert.match(el('content').innerHTML,/直接関連 1組/);
assert.doesNotMatch(el('content').innerHTML,/関連性は未確認/);
assert.match(el('list').innerHTML,/AIが参照した原文/);
assert.match(el('stats').textContent,/関連性を確認した候補　1 \/ 1組/);
assert(!button('このページの関連性を確認'));
await button('前の結果').onclick();
assert.match(el('content').innerHTML,/直接関連 24組/);
assert(button('次の会議を調べる'));

// With no AI search plan, retry only the failed fallback wording as well.
modelReply={status:'unavailable'};
let recoverFallback=false;
payload=route=>route===firstRoute?noMeetings:
  recoverFallback?{numberOfRecords:1,meetingRecord:[firstMeeting]}:null;
await search();
assert(!el('retry').hidden);
const fallbackWording=calls.at(-1).searchParams.get('any');
assert.notEqual(fallbackWording,firstRoute);
recoverFallback=true;
const fallbackRetry=calls.length;
await el('retry').onclick();
assert.deepEqual(calls.slice(fallbackRetry).map(u=>[u.pathname,u.searchParams.get('any')]),[['/api/meeting',fallbackWording]]);
assert.match(el('list').innerHTML,/121305254X02020240213\/2/);
// A named policy can show a real pair while the planning request is pending.
const named='バイドール制度';
const questionText='バイドール制度について伺います。'+
  '知的財産を事業化につなげる際に、大学と民間の協力が大切だと考えます。'.repeat(5)+'<条件>大学への支援についてお聞きします。';
const answerText='バイドール制度の利用を進めています。';
el('question').value=named+'について教えてください';
modelReply={status:'ready',queries:[named+' 活用','バイ・ドール制度',named+' 評価'],subject:named};
payload=route=>route===named?data([{...ask(1),speech:questionText},{...reply(2),speech:answerText}]):noMeetings;
reviewReply=()=>({status:'ready',decisions:{'1':'direct'},checked:1,evidence:{'1':[1,1]}});
let releasePlan;
waitForPlan=new Promise(resolve=>{releasePlan=resolve});
const firstParallel=calls.length;
const pendingSearch=search();
await new Promise(resolve=>setImmediate(resolve));
assert.deepEqual(calls.slice(firstParallel).map(u=>u.pathname),['/api/search-plan','/api/meeting']);
assert.match(el('list').innerHTML,/121305254X00520240213\/2/);
assert.match(el('content').innerHTML,/関連性は確認中/);
assert.doesNotMatch(el('list').innerHTML,/AIが参照した原文/);
releasePlan();
waitForPlan=null;
await pendingSearch;
assert.equal(calls.slice(firstParallel).filter(u=>u.pathname==='/api/meeting').length,3);
assert.equal(calls.slice(firstParallel).filter(u=>u.searchParams.get('any')===named||u.searchParams.get('any')==='バイ・ドール制度').length,1);
const citedCandidate=reviewBody.candidates[0];
const firstPassage=citedCandidate.question.slice(...citedCandidate.question_ranges[0]);
assert(questionText.includes(firstPassage));
assert.equal(citedCandidate.answer.slice(...citedCandidate.answer_ranges[0]),answerText);
assert(el('list').innerHTML.includes('<blockquote>'+firstPassage.trim()+'</blockquote>'));
assert.match(el('list').innerHTML,/AIが参照した原文/);
assert.match(el('list').innerHTML,/<blockquote>バイドール制度の利用を進めています。<\/blockquote>/);
assert.match(el('list').innerHTML,/直接関連/);

// Different wording consumes one of the three slots. The unused wording
// stays reachable through the recorded continuation.
modelReply={status:'ready',queries:[named+' 活用',named+' 知的財産',named+' 評価'],subject:named};
reviewReply={status:'ready',decisions:{'1':'related'},checked:1,evidence:{'1':[0,9]}};
const distinctStart=calls.length;
await search();
assert.equal(calls.slice(distinctStart).filter(u=>u.pathname==='/api/meeting').length,3);
assert.match(el('list').innerHTML,/参考/);
assert.doesNotMatch(el('list').innerHTML,/AIが参照した原文/);
await button('次の会議を調べる').onclick();
assert.equal(calls.at(-1).searchParams.get('any'),named+' 評価');

// The old Worker can return decisions without evidence. That response
// must never satisfy the preview check for numbered excerpts.
reviewReply={status:'ready',decisions:{'1':'direct'},checked:1};
await search();
assert.match(el('list').innerHTML,/直接関連/);
assert.match(el('list').innerHTML,/AIが参照した箇所は表示できません/);
assert.doesNotMatch(el('list').innerHTML,/<blockquote>/);

// Both sides of the initial search can be cancelled using their own signal.
el('question').value=named+'について教えてください';
modelReply={status:'unavailable'};
waitForPlan=new Promise(resolve=>{releasePlan=resolve});
let cancelledSignal;
payload=()=>null;
const initialFetch=sandbox.fetch;
sandbox.fetch=(url,options)=>{
 if(new URL(url).pathname==='/api/search-plan'){
  options.signal.addEventListener('abort',releasePlan,{once:true});
  return initialFetch(url,options);
 }
 cancelledSignal=options.signal;
 return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
};
const cancelled=search();
el('cancel').onclick();
await cancelled;
assert(cancelledSignal.aborted);
assert.match(el('live-status').textContent,/検索を中止/);
assert(!el('go').disabled);
sandbox.fetch=initialFetch;
waitForPlan=null;

console.log('Live transcript lookup, paging, cap, gap, escaping, error and mode isolation passed.');
console.log('Named-policy preview, deduplicated queries, deferred wording, evidence and parallel cancellation passed.');

// Topic words occur several times in the opening and middle. Save the actual
// condition and the answer's response even when these only occur late.
const housing='今あるマンションに電気自動車の充電器を付けるにはどうすればいいか';
el('question').value=housing;
modelReply={status:'ready',queries:['マンション 充電設備'],subject:'マンション',context:['既存の区分所有','電気自動車','充電設備','合意形成']};
const background='電気自動車の充電器や充電設備を、マンションや集合住宅に付ける事業について審議します。'.repeat(15);
const transitions='これまでの経緯を確認し、次の論点について説明します。'.repeat(50);
const speechWith=(clause)=>background+transitions+clause+transitions+background;
const lateQuestion='既存の区分所有マンションの場合、充電設備の設置に向けた合意形成が必要です。どのような支援がありますか。';
const lateAnswer='既存の区分所有マンションの充電設備を設置するには総会の決議が必要です。合意形成を支えるために管理組合向けの手引を用意しています。';
payload=route=>route==='マンション 充電設備'?data([{...ask(1),speech:speechWith(lateQuestion)},{...reply(2),speech:speechWith(lateAnswer)}]):noMeetings;
reviewReply={status:'ready',decisions:{'1':'direct'},checked:1};
await search();
const scopedCandidate=reviewBody.candidates[0];
assert(scopedCandidate.question.includes(lateQuestion.split('。')[0]+'。'));
assert(scopedCandidate.answer.includes(lateAnswer));
assert(scopedCandidate.question.length<=520 && scopedCandidate.answer.length<=580);
for(const [key,source] of [['question',speechWith(lateQuestion)],['answer',speechWith(lateAnswer)]]){
 for(const range of scopedCandidate[key+'_ranges']){
  assert(source.includes(scopedCandidate[key].slice(...range)));
 }
}
console.log('Stored-page review retries, known cursors and scope-bearing excerpts passed.');

// In a retrieved meeting the proposal can use the alternate name. The
// same name without the requested issue, or far from it, is insufficient.
el('question').value='既存マンションの電気自動車向け充電設備を整えてほしい';
const evRoute='電気自動車 充電設備';
modelReply={status:'ready',queries:[evRoute],subject:'電気自動車',aliases:['電動車','EV'],context:['充電設備','管理組合']};
payload=route=>route===evRoute?data([
 {...ask(1),speech:'既存の集合住宅の電動車用充電設備を設置するための支援を伺います。'},
 {...reply(2),speech:'集合住宅の管理組合の合意形成を支援します。'},
 {...ask(3),speech:'電動車産業の輸出について伺います。'},
 {...reply(4),speech:'輸出相談の窓口を設けています。'},
 {...ask(5),speech:'電動車について伺います。'+transitions+'充電設備について伺います。'},
 {...reply(6),speech:'設備の一般的な統計をまとめています。'},
 {...ask(7),speech:'国際会合の名称はRevenueです。充電設備について伺います。'},
 {...reply(8),speech:'国際会合の予定を整理しています。'},
 {...ask(9),speech:'電動車の充電設備が必要です。本日は建物の国際規格について伺います。'},
 {...reply(10),speech:'国際規格の策定を進めています。'},
]):noMeetings;
reviewReply={status:'ready',decisions:{'1':'direct'},checked:1,evidence:{'1':[1,1]}};
await search();
assert.equal(reviewBody.candidates.length,1);
assert.match(el('list').innerHTML,/121305254X00520240213\/2/);
assert.doesNotMatch(el('list').innerHTML,/121305254X00520240213\/(4|6|8|10)/);

// A missing model result stays separate from a deliberate hold. Retry
// only the missing row and preserve earlier evidence, rejects and cursors.
el('question').value=question;
modelReply={status:'ready',queries:[firstRoute],subject:'学校給食'};
const distinctSpeech=i=>({...reply(i*2),speech:'学校給食の無償化について答えます。資料'+i+'番を示します。'});
payload=route=>route===firstRoute?{...data([1,2,3,4].flatMap(i=>[ask(i*2-1),distinctSpeech(i)])),numberOfRecords:9,nextRecordPosition:9}:noMeetings;
reviewReply=()=>({status:'ready',decisions:{'1':'direct','2':'uncertain','3':'uncertain','4':'reject'},
 checked:3,pending:['3'],evidence:{'1':[1,1]}});
await search();
const missing=reviewBody.candidates[2].answer;
const initialCitation=el('list').innerHTML.match(/<blockquote>[^<]+<\/blockquote>/)[0];
assert.match(el('content').innerHTML,/直接関連 1組 ／ 参考 0組 ／ 保留 1組 ／ 未確認 1組/);
assert.match(el('list').innerHTML,/判断保留/);
assert.match(el('list').innerHTML,/関連性未確認/);
assert.match(el('stats').textContent,/3 \/ 4組/);
const beforePending=calls.length;
reviewReply={status:'ready',decisions:{'1':'related'},checked:1,evidence:{'1':[1,1]}};
await button('未確認の質疑だけを判定').onclick();
assert.deepEqual(calls.slice(beforePending).map(url=>url.pathname),['/api/search-pairs']);
assert.deepEqual(reviewBody.candidates.map(row=>row.answer),[missing]);
assert.match(el('content').innerHTML,/直接関連 1組 ／ 参考 1組 ／ 保留 1組/);
assert.match(el('stats').textContent,/4 \/ 4組/);
assert(el('list').innerHTML.includes(initialCitation));
assert(!button('未確認の質疑だけを判定'));
assert(button('次の会議を調べる'));

const aiCallsSince=(n)=>calls.slice(n).filter(url=>url.pathname==='/api/search-plan'||url.pathname==='/api/search-pairs');
reviewReply=()=>({status:'ready',decisions:Object.fromEntries(reviewBody.candidates.map(row=>[row.id,'direct'])),
 evidence:Object.fromEntries(reviewBody.candidates.map(row=>[row.id,[1,1]])),checked:reviewBody.candidates.length});
await search();
const repeatStart=calls.length;
await search({reuse:true});
assert.equal(aiCallsSince(repeatStart).length,0);
assert.match(el('plan-note').textContent,/前回の結果を使用/);
assert.match(el('content').innerHTML,/前回の判定/);
const changedSourceStart=calls.length;
payload=route=>route===firstRoute?data([ask(1),{...reply(2),speech:'学校給食の無償化に向け、新しい支援を始めます。'}]):noMeetings;
await search({reuse:true});
assert.deepEqual(aiCallsSince(changedSourceStart).map(url=>url.pathname),['/api/search-pairs']);
const expiredStart=calls.length;
await search();
assert.deepEqual(aiCallsSince(expiredStart).map(url=>url.pathname),['/api/search-plan','/api/search-pairs']);

console.log('Alternate names with scope, retry of omitted judgments and exact per-tab cache passed.');
if(preview)console.log('Preview host, Origin, no-paid v13 gate, quota stop and numbered quotation contract passed.');
for(const request of calls)assert.equal(request.origin,request.pathname==='/api/meeting'?'https://kokkai.ndl.go.jp':expectedWorker);
