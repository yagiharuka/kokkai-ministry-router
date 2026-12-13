import assert from 'node:assert/strict';
import {reviewCompactAssignments} from '../worker/semantic-review.mjs';
const orders=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
const cases=Array.from({length:24},(_,i)=>({case_id:'fixture:'+i,ministry:'文部科学省',position:'文部科学大臣',url:'https://kokkai.ndl.go.jp/txt/test/'+i,meeting:'委員会',retrieval_score:1,question:'教師の負担をどう減らすか。事例'+i+'。',answer:'学校で業務支援員を配置します。案件'+i+'。'}));
 async function run(order,loss=-1,count=24){
  let cursor=0,peaks=0,active=0,checks=0,initial=0,extra=0;
  const env={CLOUDFLARE_WORKERS_PLAN:'free',AI:{run:async(_,p)=>{
   const rows=JSON.parse(p.messages[1].content).candidates;
   const scope=p.reasoning_effort==='low';
   peaks=Math.max(peaks,++active);
   if(!scope){
    const n=cursor++;initial+=rows.length;await new Promise(r=>setTimeout(r,5+order.indexOf(n)*12));
    if(n===loss){active--;return {choices:[{finish_reason:'length'}]}}
   } else {checks++;extra+=rows.length}
   active--;
   return {response:{reviews:rows.map(c=>({id:c.id,q:'q1',a:'v1a1',beneficiary:'教師',activity:'学校業務',relation:'same',comparison:'業務支援員を配置し勤務負担を軽減する',decision:'accept'}))}};
  }}};
  const d=await reviewCompactAssignments(loss<0?'教員の負担をどう減らすべきですか':'教師の負担をどう減らすべきですか',{review_candidates:cases.slice(0,count)},env,fetch,{spreadReview:true});
  assert.equal(initial,count);assert.ok(checks<=2&&extra<=8&&peaks<=3&&cursor<=3);
  if(loss>=0){assert.equal(d.reviewed_candidates,count-8);assert.equal(d.rejected_candidates,0);assert.equal(d.uncertain_candidates,8)}
  else assert.equal(d.pairs,8);
  return {accepted:d.evidence.map(x=>x.candidate_id),held:d.review_candidates.map(x=>x.candidate_id),initialCalls:cursor,scopeCalls:checks,peak:peaks};
 }
 const permutations=[];
 for(const order of orders)permutations.push({order,...await run(order)});
 const failures=await run(orders[0],0,20);
 const sets=new Set(permutations.map(r=>r.accepted.slice().sort().join(','))).size;
assert.equal(sets,1);
assert.equal(failures.held.filter(id=>Number(id.slice(1))<=8).length,3);
import {makePlan, reviewCandidates} from '../worker/routing-core.mjs';
import {retrieveFastAssignments} from '../worker/fast-retrieval.mjs';
const prompt='高校授業料無償化制度を継続するべきではないか';
const rows=reviewCandidates([{issueID:'fixture',date:'2026-10-20',nameOfMeeting:'委員会',speechRecord:[
 {speechID:'fixture_1',speechOrder:1,speakerGroup:'会派',speech:prompt+'。'},
 {speechID:'fixture_2',speechOrder:2,speakerPosition:'文部科学大臣・厚生労働大臣',
  speech:'高校授業料無償化制度の効果を検証して見直します。',speechURL:'https://kokkai.ndl.go.jp/txt/fixture/2'}
]}],makePlan(prompt));
assert.equal(rows.length,1);
assert.equal(rows[0].ministry_pending,true);
for (const ref of ['v1a1','v99a99']) {
 const mock={CLOUDFLARE_WORKERS_PLAN:'free',AI:{run:async()=>({response:{reviews:[{
  id:'c1',q:'q1',a:ref,beneficiary:'高校授業料無償化制度',activity:'就学支援',
  relation:'same',comparison:'制度の効果を検証して見直す方針',decision:'accept'
 }]}})}};
 const d=await reviewCompactAssignments(prompt,{review_candidates:rows},mock,fetch,{spreadReview:true});
 assert.deepEqual(d.shares,[]);
 assert.equal(d.pairs,0);
 assert.equal(d.attribution_pending?.length||0,ref==='v1a1'?1:0);
 assert.equal(d.reviewed_candidates,ref==='v1a1'?1:0);
}
const trace=[];
const plan=makePlan('マンションのEV充電設備の合意形成をどう支援するか');
await retrieveFastAssignments(plan,async(kind,args)=>{
 trace.push([kind,args]);
 if(trace.length===1)return {numberOfRecords:0,speechRecord:[]};
 if(trace.length===2)return {numberOfRecords:1,speechRecord:[{issueID:'m',speechID:'m_1',speechOrder:1,speakerGroup:'会派',nameOfMeeting:'委員会',date:'2023-03-09',speech:'EV充電設備の現状を伺います。'}]};
 return {meetingRecord:[]};
},undefined,{compactOnEmpty:true});
assert.equal(trace.length,3);
assert.equal(trace[2][0],'meeting');
assert.equal(trace[2][1].any,'マンション 充電設備 合意形成');
assert.equal(trace[2][1].nameOfMeeting,undefined);
assert.equal(trace[2][1].from,'2001-01-01');
console.log('Stable review order, output-limit isolation, attribution and focused retrieval passed offline.');


import {decisionSources} from '../worker/semantic-review.mjs';
const rejected = {...rows[0], screening:'reject',url:'https://kokkai.ndl.go.jp/txt/fixture/2'};
assert.equal(decisionSources(prompt, [rejected])[0].sentence,rejected.answer);
assert.equal(decisionSources(prompt, [{...rejected,screening:'uncertain'}]).length,0);
assert.equal(decisionSources(prompt, [{...rejected,url:'https://example.invalid/x'}]).length,0);
assert.equal(decisionSources(prompt, [{...rejected,answer:'別の措置を見直します。'}]).length,0);
assert.equal(decisionSources('高校授業料無償化制度の効果を教えてください',[rejected]).length,0);
const calls=[];
const allNo={CLOUDFLARE_WORKERS_PLAN:'free',AI:{run:async(_,p)=>{
  calls.push(p.messages[0].content);
  return {response:{reviews:[{id:'c1',beneficiary:'',activity:'',comparison:'制度の見直しを説明',relation:'different',decision:'reject',q:'',a:''}]}};
}}};
const audit=await reviewCompactAssignments(prompt,{review_candidates:rows},allNo,fetch,{spreadReview:true});
assert.ok(calls[0].includes('賛成・反対は不問'));
assert.equal(audit.rejected_candidates,1);
assert.equal(audit.decision_sources.length,1);
assert.equal(audit.accepted_candidates,0);
assert.deepEqual(audit.shares,[]);
assert.equal(calls.length,1);
console.log('Decision questions retain source references without overriding a negative judgment.');
