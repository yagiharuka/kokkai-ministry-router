// Runs the public endpoint in-process. Source transport and AI are mocked.
import assert from 'node:assert/strict';
const nativeNow = Date.now;
let clock = nativeNow();
Date.now = () => clock += 3010;
const cache = new Map();
globalThis.caches = {default:{
  async match(key) { return cache.get(key)?.clone(); },
  async put(key, response) { cache.set(key,response.clone()); },
}};
const issue = 'pending-cache';
const row = (n, isQuestion, speech) => ({issueID: issue,speechID:issue+'_'+n,speechOrder:n,
  speakerGroup:isQuestion?'会派':'',speakerPosition:isQuestion?'':'文部科学大臣',
  speech, speechURL:'https://kokkai.ndl.go.jp/txt/'+issue+'/'+n});
const speeches = [
  row(1,true,'教員の長時間労働を是正する具体策について伺います。'),
  row(2,false,'教員の長時間労働を減らすため支援員を配置します。'),
  row(3,true,'教員の長時間労働を是正する追加策について伺います。'),
  row(4,false,'教員の長時間労働を減らすため校務を見直します。')
];
globalThis.fetch = async input => {
  const u=new URL(input);
  assert.equal(u.origin,'https://kokkai.ndl.go.jp');
  return Response.json(u.pathname.endsWith('/meeting') ? {meetingRecord:[
    {issueID:issue,date:'2026-05-10',nameOfMeeting:'文教委員会',speechRecord:speeches}
  ]} : {speechRecord:speeches});
};
let resolved=false, calls=0;
const env={ CLOUDFLARE_WORKERS_PLAN:'free', AI:{async run(_,payload) {
  calls++;
  const input=JSON.parse(payload.messages[1].content);
  return {response:{reviews:input.candidates.map(c=>{
    const pending=!resolved && Object.values(c.source_answer).join('').includes('校務を見直');
    const question=c.source_question||input.candidates.find(x=>x.id===c.source_question_ref).source_question;
    return {id:c.id,beneficiary:'教員',activity:'教員の長時間労働の是正',
      relation:pending?'unclear':'same',decision:pending?'uncertain':'accept',
      comparison:pending?'抜粋で手段を確認できないため保留':'教員の長時間労働を減らすための具体策に対応する答弁',
      q:pending?'':Object.keys(question)[0],a:pending?'':Object.keys(c.source_answer)[0]};
  })}};
}}};
const req=()=>new Request('https://test.invalid/api/cases?'+new URLSearchParams({question:'教員の長時間労働を是正するための具体策について伺います。'}));
const analyses=()=>[...cache.keys()].filter(key=>key.includes('__analysis_cache/'));
const first=(await import('../worker/model-api.js?pending-first')).default;
const a=await (await first.fetch(req(),env)).json();
assert.equal(a.assessment_status,'reviewed');
assert.equal(a.assessment_partial,undefined,'A valid uncertain result is not a transport error');
assert.equal(a.uncertain_candidates,1);
assert.equal(a.pairs,1);
assert.equal(calls,1);
assert.equal(analyses().length,0,'Do not store a 24h analysis while a reviewable candidate is pending');
const immediate=await (await first.fetch(req(),env)).json();
assert.equal(immediate.analysis_cache_hit,true,'Repeat clicks reuse a short memo');
assert.equal(calls,1,'No automatic retry or model spend on an immediate repeat');
clock+=360000;
resolved=true;
const second=(await import('../worker/model-api.js?pending-second')).default;
const b=await (await second.fetch(req(),env)).json();
assert.equal(b.analysis_cache_hit,undefined);
assert.equal(b.pairs,2);
assert.equal(b.uncertain_candidates,0);
assert.equal(calls,2);
assert.equal(analyses().length,1,'Fully decided analyses still benefit from the 24h cache');
const third=(await import('../worker/model-api.js?pending-third')).default;
assert.equal((await (await third.fetch(req(),env)).json()).analysis_cache_hit,true);
assert.equal(calls,2);
Date.now=nativeNow;
console.log('Unresolved semantic candidates do not freeze an analysis for 24 hours; resolved analyses still cache.');
