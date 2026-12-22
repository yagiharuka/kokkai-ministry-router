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
for (const ref of ['a1','a99']) {
 const mock={CLOUDFLARE_WORKERS_PLAN:'free',AI:{run:async()=>({response:{reviews:[{
  id:'c1',q:'q1',a:ref,topic:'高校授業料無償化制度',comparison:'制度の効果を検証して見直す方針',response:'review'
 }]}})}};
 const d=await reviewCompactAssignments(prompt,{review_candidates:rows},mock,fetch,{spreadReview:true});
 assert.deepEqual(d.shares,[]);
 assert.equal(d.pairs,0);
 assert.equal(d.attribution_pending?.length||0,ref==='a1'?1:0);
 assert.equal(d.reviewed_candidates,ref==='a1'?1:0);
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
assert.equal(trace[2][1].any,'マンション EV 充電 設備 合意 形成');
assert.equal(trace[0][1].any,'マンション EV充電設備 合意形成');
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
  return {response:{reviews:[{id:'c1',topic:'授業料',comparison:'制度の見直しを説明',response:'other',q:'',a:''}]}};
}}};
const audit=await reviewCompactAssignments(prompt,{review_candidates:rows},allNo,fetch,{spreadReview:true});
assert.ok(calls[0].includes('賛成・反対は不問'));
assert.equal(audit.rejected_candidates,1);
assert.equal(audit.decision_sources.length,1);
assert.equal(audit.accepted_candidates,0);
assert.deepEqual(audit.shares,[]);
assert.equal(calls.length,1);
console.log('Decision questions retain source references without overriding a negative judgment.');

// Proposal replies use a separate, shorter output contract. Ensure reply
// selection, cached wire rows and assignment remain independent.
const question='地域交通助成制度を廃止すべきでは';
const record = {case_id:'fixture:10',question:'地域交通助成制度の利用件数は。地域交通助成制度をやめるべきでは。',
  answer:'先月は千人です。',position:'国土交通大臣',ministry:'国土交通省',
  url:'https://kokkai.ndl.go.jp/txt/fixture/20',meeting:'委員会'};
const later = {...record,answer:'地域交通助成制度も見直しの対象です。',url:'https://kokkai.ndl.go.jp/txt/fixture/22'};
const row = {id:'c1',topic:'地域交通助成制度',comparison:'助成の廃止提案を受けて見直しの対象と明言。',response:'review',q:'q2',a:'a2'};
async function stanceReview(reviews) {
 const requests=[];
 const env={CLOUDFLARE_WORKERS_PLAN:'free',AI:{run:async(_,payload)=>{
   requests.push(payload);
   return {response:{reviews}};
 }}};
 const result=await reviewCompactAssignments(question,{review_candidates:[record,later]},env,fetch,{spreadReview:true});
 assert.equal(requests.length,1);
 assert.ok(!requests[0].messages[0].content.includes('beneficiary'));
 const c=JSON.parse(requests[0].messages[1].content).candidates[0];
 assert.deepEqual(c.focus,{q:['q2'],a:['a2']});
 assert.equal(c.source_answer.a2,later.answer);
 return result;
}
for(const response of ['support','oppose','review']){
 const result=await stanceReview([{...row,response}]);
 assert.equal(result.evidence[0].url,later.url);
 assert.equal(result.evidence[0].answer_evidence,later.answer);
 assert.equal(result.evidence[0].question_evidence,'地域交通助成制度をやめるべきでは。');
 assert.equal(result.reviewed_candidates,1);
}
for(const response of ['other','unclear']){
 const result=await stanceReview([{...row,response,q:'',a:''}]);
 assert.equal(result.accepted_candidates,0);
 assert.equal(result.reviewed_candidates,1);
 assert.equal(result.rejected_candidates,Number(response==='other'));
}
for(const changes of [{q:'q9'},{a:'a3'},{a:'v1a1'},{q:'a2'},{q:''},{a:''},{topic:''},{response:'accept'},{q:2},{extra:'x'}]){
 const result=await stanceReview([{...row,...changes}]);
 assert.equal(result.accepted_candidates,0);
 assert.equal(result.reviewed_candidates,0);
 assert.equal(result.uncertain_candidates,1);
 assert.ok(result.assessment_partial);
}
assert.equal((await stanceReview([row,row])).accepted_candidates,0);
console.log('Proposal response classes, incorrect citations, duplicate IDs and later-answer ownership passed.');

assert.equal((await stanceReview([{id:'c1'},row])).accepted_candidates,0);
assert.equal((await stanceReview([row])).review_diagnostics[0].output_format,'proposal_v1');

for(const response of ['other','unclear','support','oppose','review']){
 const d=await stanceReview([{...row,response,comparison:'  '}]);
 assert.equal(d.reviewed_candidates,0);
 assert.equal(d.accepted_candidates,0);
 assert.equal(d.review_diagnostics[0].validation_failures.blank_comparison,1);
}
