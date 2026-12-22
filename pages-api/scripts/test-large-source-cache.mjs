import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const optional = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8')) : null;
let clock=Date.now(), liveFetch=0, body;
Date.now=()=>clock+=3100;
const stores=new Map();
globalThis.caches={default:{
  async match(key) { const value=stores.get(key);return value?new Response(value.json,{headers:value.headers}):undefined; },
  async put(key,res) { stores.set(key,{json:await res.text(),headers:[...res.headers]}); },
}};
const issueID='large-fixture';
const speech=(n,t,ask=false)=>({issueID,speechID:issueID+'_'+n,speechOrder:n,date:'2025-11-01',nameOfMeeting:'文教委員会',
  speech:t,speakerPosition:ask?'':'文部科学大臣',speakerGroup:ask?'会派':'',speechURL:'https://kokkai.ndl.go.jp/txt/large/'+n});
const hit=speech(1,'教員の長時間労働を是正するため支援員の配置はどうしますか。',true);
const reply=speech(2,'教員の長時間労働を減らすため支援員を配置します。');
globalThis.fetch=async url=>{
  const u=new URL(url);
  assert.equal(u.origin,'https://kokkai.ndl.go.jp');
  liveFetch++;
  return Response.json(u.pathname.endsWith('/meeting')?body:{speechRecord:[hit],numberOfRecords:1});
};
const env={CLOUDFLARE_WORKERS_PLAN:'free',AI:{async run(_,payload){
  const input=JSON.parse(payload.messages[1].content);
  assert.ok(input.candidates);
  return {response:{reviews:input.candidates.map(({id})=>({id,beneficiary:'',activity:'',relation:'unclear',decision:'uncertain',
    comparison:'評価用の模擬応答です。',q:'',a:''}))}};
}}};
const req=()=>new Request('https://test.invalid/api/cases?'+new URLSearchParams({question:'教員の長時間労働を是正するためにはどのような対策が必要ですか。'}));
for (const [test,raw,pad,eligible] of [
  ['within',optional,'国会'.repeat(755000),true],
  ['beyond',null,'国会'.repeat(900000),false],
]) {
  stores.clear();
  body={...(raw||{}),meetingRecord:[...(raw?.meetingRecord||[]),{issueID,date:hit.date,nameOfMeeting:hit.nameOfMeeting,speechRecord:[hit,reply]}],
    ...(!raw?{test_padding:pad}:{})};
  const exact=JSON.stringify(body);
  assert.ok(exact.length*2>2*1024*1024);
  assert.equal(Buffer.byteLength(exact)<=5*1024*1024,eligible);
  const first=(await import('../worker/model-api.js?first='+test)).default;
  const wait=[]; liveFetch=0;
  const a=await (await first.fetch(req(),env,{waitUntil(p){wait.push(p)}})).json();
  await Promise.all(wait);
  assert.equal(a.requests_used,3);
  assert.equal(liveFetch,3);
  const stored=[...stores.values()].find(x=>x.json.length===exact.length);
  assert.equal(!!stored,eligible);
  if (stored) assert.equal(stored.json,exact,'Cache payload must have every byte of the source');
  assert.ok([...stores.keys()].every(key=>!key.includes('__analysis_cache/')));
  const second=(await import('../worker/model-api.js?second='+test)).default;
  liveFetch=0;
  const b=await (await second.fetch(req(),env)).json();
  assert.equal(b.source_diagnostics.find(row=>row.resource==='meeting')?.cache,eligible?'edge':'miss');
  assert.equal(liveFetch,eligible?0:1);
  for (const k of ['searched_queries','retrieved_candidates','review_candidates','pairs','shares'])
    assert.deepEqual(b[k],a[k]);
  console.log(JSON.stringify({test, source_bytes:Buffer.byteLength(exact),cached:eligible,cold_fetches:3,warm_fetches:liveFetch,source_modes:b.source_diagnostics.map(d=>d.cache)}));
}
